//! Durable SQLite + FTS5 session store for Handoff (`%APPDATA%\Handoff\handoff.sqlite`).
//! Replaces the fragile 5 MB `localStorage` session dump with unlimited indexed storage.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

static DB_CONN: OnceLock<Mutex<Connection>> = OnceLock::new();

pub fn db_path() -> PathBuf {
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("Handoff").join("handoff.sqlite")
}

fn open_conn_at(path: &PathBuf) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open(path).map_err(|e| format!("SQLite open failed: {e}"))?;
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            provider TEXT NOT NULL,
            cwd TEXT NOT NULL,
            pinned INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            payload_json TEXT NOT NULL,
            search_text TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);
        CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
            id UNINDEXED,
            title,
            cwd,
            body
        );
        CREATE TABLE IF NOT EXISTS prompts (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            trigger TEXT NOT NULL DEFAULT '',
            text TEXT NOT NULL,
            tags_json TEXT NOT NULL DEFAULT '[]',
            pinned INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            last_used_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS saved_links (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            url TEXT NOT NULL,
            tags_json TEXT NOT NULL DEFAULT '[]',
            cached_md TEXT NOT NULL DEFAULT '',
            cached_at INTEGER NOT NULL DEFAULT 0,
            pinned INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        ",
    )
    .map_err(|e| format!("SQLite schema init failed: {e}"))?;
    Ok(conn)
}

fn with_conn<T>(f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    if let Some(m) = DB_CONN.get() {
        let guard = m.lock().map_err(|_| "SQLite mutex poisoned".to_string())?;
        return f(&guard);
    }
    let conn = open_conn_at(&db_path())?;
    let m = DB_CONN.get_or_init(|| Mutex::new(conn));
    let guard = m.lock().map_err(|_| "SQLite mutex poisoned".to_string())?;
    f(&guard)
}

fn extract_search_text(session: &Value) -> String {
    let mut parts = Vec::new();
    if let Some(msgs) = session.get("messages").and_then(Value::as_array) {
        for m in msgs {
            if let Some(t) = m.get("text").and_then(Value::as_str) {
                if !t.is_empty() {
                    parts.push(t);
                }
            }
        }
    }
    let joined = parts.join("\n");
    if joined.len() > 64_000 {
        joined.chars().take(64_000).collect()
    } else {
        joined
    }
}

pub fn upsert_session(session: &Value) -> Result<(), String> {
    with_conn(|conn| upsert_session_conn(conn, session))
}

fn upsert_session_conn(conn: &Connection, session: &Value) -> Result<(), String> {
    let id = session
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Session missing id".to_string())?;
    let title = session
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("New conversation");
    let provider = session
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("claude");
    let cwd = session.get("cwd").and_then(Value::as_str).unwrap_or("");
    let pinned = if session
        .get("pinned")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        1i64
    } else {
        0i64
    };
    let created_at = session
        .get("createdAt")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let updated_at = session
        .get("updatedAt")
        .and_then(Value::as_i64)
        .unwrap_or(created_at);
    let payload_json = serde_json::to_string(session).map_err(|e| e.to_string())?;
    let search_text = extract_search_text(session);

    conn.execute(
        "INSERT INTO sessions (id, title, provider, cwd, pinned, updated_at, created_at, payload_json, search_text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           provider = excluded.provider,
           cwd = excluded.cwd,
           pinned = excluded.pinned,
           updated_at = excluded.updated_at,
           payload_json = excluded.payload_json,
           search_text = excluded.search_text",
        params![id, title, provider, cwd, pinned, updated_at, created_at, payload_json, search_text],
    )
    .map_err(|e| format!("SQLite upsert failed: {e}"))?;

    let _ = conn.execute("DELETE FROM sessions_fts WHERE id = ?1", params![id]);
    let _ = conn.execute(
        "INSERT INTO sessions_fts (id, title, cwd, body) VALUES (?1, ?2, ?3, ?4)",
        params![id, title, cwd, search_text],
    );
    Ok(())
}

pub fn list_sessions(limit: usize) -> Result<Vec<Value>, String> {
    with_conn(|conn| list_sessions_conn(conn, limit))
}

fn list_sessions_conn(conn: &Connection, limit: usize) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare("SELECT payload_json FROM sessions ORDER BY pinned DESC, updated_at DESC LIMIT ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit as i64], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows.flatten() {
        if let Ok(mut v) = serde_json::from_str::<Value>(&row) {
            // Never resurrect a stale "running" status across app restarts
            if v.get("status").and_then(Value::as_str) == Some("running") {
                v["status"] = Value::String("idle".into());
            }
            out.push(v);
        }
    }
    Ok(out)
}

pub fn delete_session(id: &str) -> Result<(), String> {
    with_conn(|conn| delete_session_conn(conn, id))
}

fn delete_session_conn(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM sessions WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    let _ = conn.execute("DELETE FROM sessions_fts WHERE id = ?1", params![id]);
    Ok(())
}

pub fn clear_sessions() -> Result<(), String> {
    with_conn(|conn| {
        conn.execute("DELETE FROM sessions", [])
            .map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM sessions_fts", []);
        Ok(())
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub id: String,
    pub title: String,
    pub provider: String,
    pub cwd: String,
    pub snippet: String,
}

fn sanitize_fts_query(raw: &str) -> Option<String> {
    let terms: Vec<String> = raw
        .split_whitespace()
        .map(|t| {
            t.chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                .collect::<String>()
        })
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{t}\"*"))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" AND "))
    }
}

pub fn search_sessions(query: &str, limit: usize) -> Result<Vec<SearchHit>, String> {
    with_conn(|conn| search_sessions_conn(conn, query, limit))
}

fn search_sessions_conn(conn: &Connection, query: &str, limit: usize) -> Result<Vec<SearchHit>, String> {
    let Some(fts_q) = sanitize_fts_query(query) else {
        return Ok(Vec::new());
    };
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.title, s.provider, s.cwd, snippet(sessions_fts, 3, '[', ']', '…', 14)
             FROM sessions_fts
             JOIN sessions s ON s.id = sessions_fts.id
             WHERE sessions_fts MATCH ?1
             ORDER BY rank
             LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![fts_q, limit as i64], |r| {
            Ok(SearchHit {
                id: r.get(0)?,
                title: r.get(1)?,
                provider: r.get(2)?,
                cwd: r.get(3)?,
                snippet: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

// ── Prompt Presets (Parrot-compatible) ─────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PromptPreset {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub trigger: String,
    pub text: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub last_used_at: i64,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn normalize_trigger(raw: &str, title: &str) -> String {
    let base = if raw.trim().is_empty() { title } else { raw };
    let slug: String = base
        .trim()
        .trim_start_matches('/')
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    slug.split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .chars()
        .take(32)
        .collect()
}

pub fn list_prompts() -> Result<Vec<PromptPreset>, String> {
    with_conn(list_prompts_conn)
}

fn list_prompts_conn(conn: &Connection) -> Result<Vec<PromptPreset>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, trigger, text, tags_json, pinned, created_at, last_used_at
             FROM prompts
             ORDER BY pinned DESC, last_used_at DESC, created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let tags_raw: String = r.get(4)?;
            let tags: Vec<String> = serde_json::from_str(&tags_raw).unwrap_or_default();
            Ok(PromptPreset {
                id: r.get(0)?,
                title: r.get(1)?,
                trigger: r.get(2)?,
                text: r.get(3)?,
                tags,
                pinned: r.get::<_, i64>(5)? != 0,
                created_at: r.get(6)?,
                last_used_at: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

pub fn upsert_prompt(mut prompt: PromptPreset) -> Result<PromptPreset, String> {
    with_conn(|conn| upsert_prompt_conn(conn, &mut prompt))?;
    Ok(prompt)
}

fn upsert_prompt_conn(conn: &Connection, prompt: &mut PromptPreset) -> Result<(), String> {
    if prompt.id.trim().is_empty() {
        prompt.id = format!("p-{}", uuid::Uuid::new_v4().simple());
    }
    prompt.title = prompt.title.trim().to_string();
    if prompt.title.is_empty() {
        return Err("Prompt title cannot be empty.".into());
    }
    prompt.trigger = normalize_trigger(&prompt.trigger, &prompt.title);
    if prompt.created_at == 0 {
        prompt.created_at = now_ms();
    }
    let tags_json = serde_json::to_string(&prompt.tags).unwrap_or_else(|_| "[]".into());
    conn.execute(
        "INSERT INTO prompts (id, title, trigger, text, tags_json, pinned, created_at, last_used_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           trigger = excluded.trigger,
           text = excluded.text,
           tags_json = excluded.tags_json,
           pinned = excluded.pinned,
           last_used_at = excluded.last_used_at",
        params![
            prompt.id,
            prompt.title,
            prompt.trigger,
            prompt.text,
            tags_json,
            if prompt.pinned { 1i64 } else { 0i64 },
            prompt.created_at,
            prompt.last_used_at
        ],
    )
    .map_err(|e| format!("SQLite upsert prompt failed: {e}"))?;
    Ok(())
}

pub fn delete_prompt(id: &str) -> Result<(), String> {
    with_conn(|conn| {
        conn.execute("DELETE FROM prompts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn mark_prompt_used(id: &str) -> Result<(), String> {
    with_conn(|conn| {
        conn.execute(
            "UPDATE prompts SET last_used_at = ?1 WHERE id = ?2",
            params![now_ms(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[derive(Debug, Clone, Deserialize)]
struct ParrotPromptRaw {
    id: Option<String>,
    title: String,
    text: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    pinned: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ParrotImportResult {
    pub imported: usize,
    pub skipped: usize,
    pub source_path: String,
}

fn find_parrot_prompts_path() -> Option<PathBuf> {
    let appdata = std::env::var("APPDATA").ok().map(PathBuf::from)?;
    let candidates = [
        appdata.join("com.parrot.desktop").join("prompts.json"),
        appdata.join("Parrot").join("prompts.json"),
        appdata.join("parrot").join("prompts.json"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

pub fn import_parrot_prompts() -> Result<ParrotImportResult, String> {
    let path = find_parrot_prompts_path().ok_or_else(|| {
        "No Parrot prompts.json found in %APPDATA%\\com.parrot.desktop.".to_string()
    })?;
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let items: Vec<ParrotPromptRaw> = serde_json::from_str(&raw)
        .map_err(|e| format!("Failed to parse Parrot prompts.json: {e}"))?;

    let (imported, skipped) = with_conn(|conn| import_parrot_items_conn(conn, items))?;
    Ok(ParrotImportResult {
        imported,
        skipped,
        source_path: path.to_string_lossy().to_string(),
    })
}

fn import_parrot_items_conn(
    conn: &Connection,
    items: Vec<ParrotPromptRaw>,
) -> Result<(usize, usize), String> {
    let existing = list_prompts_conn(conn)?;
    let existing_texts: std::collections::HashSet<String> = existing
        .iter()
        .map(|p| p.text.trim().to_lowercase())
        .collect();
    let mut imported = 0usize;
    let mut skipped = 0usize;
    for item in items {
        let key = item.text.trim().to_lowercase();
        if key.is_empty() || existing_texts.contains(&key) {
            skipped += 1;
            continue;
        }
        let id = match item.id.filter(|s| !s.trim().is_empty()) {
            Some(old) => format!("parrot-{old}"),
            None => format!("p-{}", uuid::Uuid::new_v4().simple()),
        };
        let mut p = PromptPreset {
            id,
            title: item.title.clone(),
            trigger: normalize_trigger("", &item.title),
            text: item.text,
            tags: item.tags,
            pinned: item.pinned,
            created_at: now_ms(),
            last_used_at: 0,
        };
        upsert_prompt_conn(conn, &mut p)?;
        imported += 1;
    }
    Ok((imported, skipped))
}

// ── Saved Doc / Web Links ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedLink {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub cached_md: String,
    #[serde(default)]
    pub cached_at: i64,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub created_at: i64,
}

pub fn list_saved_links() -> Result<Vec<SavedLink>, String> {
    with_conn(list_saved_links_conn)
}

fn list_saved_links_conn(conn: &Connection) -> Result<Vec<SavedLink>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, url, tags_json, cached_md, cached_at, pinned, created_at
             FROM saved_links
             ORDER BY pinned DESC, cached_at DESC, created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let tags_raw: String = r.get(3)?;
            let tags: Vec<String> = serde_json::from_str(&tags_raw).unwrap_or_default();
            Ok(SavedLink {
                id: r.get(0)?,
                title: r.get(1)?,
                url: r.get(2)?,
                tags,
                cached_md: r.get(4)?,
                cached_at: r.get(5)?,
                pinned: r.get::<_, i64>(6)? != 0,
                created_at: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

pub fn upsert_saved_link(mut link: SavedLink) -> Result<SavedLink, String> {
    with_conn(|conn| upsert_saved_link_conn(conn, &mut link))?;
    Ok(link)
}

fn upsert_saved_link_conn(conn: &Connection, link: &mut SavedLink) -> Result<(), String> {
    if link.id.trim().is_empty() {
        link.id = format!("l-{}", uuid::Uuid::new_v4().simple());
    }
    link.url = crate::context::validate_http_url(&link.url)?;
    link.title = link.title.trim().to_string();
    if link.title.is_empty() {
        link.title = link
            .url
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .chars()
            .take(48)
            .collect();
    }
    if link.created_at == 0 {
        link.created_at = now_ms();
    }
    let tags_json = serde_json::to_string(&link.tags).unwrap_or_else(|_| "[]".into());
    conn.execute(
        "INSERT INTO saved_links (id, title, url, tags_json, cached_md, cached_at, pinned, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           url = excluded.url,
           tags_json = excluded.tags_json,
           cached_md = excluded.cached_md,
           cached_at = excluded.cached_at,
           pinned = excluded.pinned",
        params![
            link.id,
            link.title,
            link.url,
            tags_json,
            link.cached_md,
            link.cached_at,
            if link.pinned { 1i64 } else { 0i64 },
            link.created_at
        ],
    )
    .map_err(|e| format!("SQLite upsert saved_link failed: {e}"))?;
    Ok(())
}

pub fn delete_saved_link(id: &str) -> Result<(), String> {
    with_conn(|conn| {
        conn.execute("DELETE FROM saved_links WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn export_session_context_snippet(id: &str) -> Result<crate::context::ContextSnippetResult, String> {
    with_conn(|conn| {
        let raw: String = conn
            .query_row(
                "SELECT payload_json FROM sessions WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .map_err(|_| "Session not found.".to_string())?;
        let val: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let title = val
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Session")
            .to_string();
        let cwd = val.get("cwd").and_then(Value::as_str).unwrap_or("");
        let mut lines = vec![format!("### Referenced Session: {title}")];
        if !cwd.is_empty() {
            lines.push(format!("Workspace: `{cwd}`"));
        }
        if let Some(msgs) = val.get("messages").and_then(Value::as_array) {
            let start = msgs.len().saturating_sub(12);
            for m in &msgs[start..] {
                let role = m.get("role").and_then(Value::as_str).unwrap_or("user");
                let text = m.get("text").and_then(Value::as_str).unwrap_or("").trim();
                if text.is_empty() {
                    continue;
                }
                let clipped: String = text.chars().take(1200).collect();
                let ellipsis = if text.chars().count() > 1200 { "…" } else { "" };
                let label = if role == "assistant" { "Assistant" } else { "User" };
                lines.push(format!("\n**{label}:**\n{clipped}{ellipsis}"));
            }
        }
        let content = lines.join("\n");
        let bytes = content.len();
        Ok(crate::context::ContextSnippetResult {
            title: format!("Session: {title}"),
            content,
            bytes,
            est_tokens: crate::context::estimate_tokens(bytes as u64),
            truncated: false,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sqlite_crud_and_fts_search_work() {
        let tmp = std::env::temp_dir().join(format!("handoff_store_test_{}.sqlite", uuid::Uuid::new_v4()));
        let conn = open_conn_at(&tmp).unwrap();

        let s1 = json!({
            "id": "s1",
            "title": "Refactor auth middleware",
            "provider": "claude",
            "cwd": "E:\\Projects\\handoff",
            "status": "running",
            "pinned": true,
            "createdAt": 1000,
            "updatedAt": 2000,
            "messages": [
                { "role": "user", "text": "Fix JWT token expiry check" },
                { "role": "assistant", "text": "Updated <= comparison in middleware." }
            ]
        });
        let s2 = json!({
            "id": "s2",
            "title": "CSS polish",
            "provider": "codex",
            "cwd": "E:\\Projects\\pushpull",
            "status": "idle",
            "pinned": false,
            "createdAt": 1500,
            "updatedAt": 3000,
            "messages": [
                { "role": "user", "text": "Fix sidebar spacing" }
            ]
        });

        upsert_session_conn(&conn, &s1).unwrap();
        upsert_session_conn(&conn, &s2).unwrap();

        let list = list_sessions_conn(&conn, 50).unwrap();
        assert_eq!(list.len(), 2);
        // Pinned s1 comes first, and stale "running" status resets to "idle"
        assert_eq!(list[0]["id"], "s1");
        assert_eq!(list[0]["status"], "idle");

        // FTS search finds body text
        let hits = search_sessions_conn(&conn, "JWT expiry", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "s1");

        // Punctuation-only query never crashes FTS5
        let empty = search_sessions_conn(&conn, "??? !!!", 10).unwrap();
        assert!(empty.is_empty());

        delete_session_conn(&conn, "s1").unwrap();
        assert_eq!(list_sessions_conn(&conn, 50).unwrap().len(), 1);

        // Prompt presets CRUD + Parrot dedup import
        let mut p1 = PromptPreset {
            id: String::new(),
            title: "Code Review".into(),
            trigger: String::new(),
            text: "Review {diff} carefully".into(),
            tags: vec!["dev".into()],
            pinned: true,
            created_at: 0,
            last_used_at: 0,
        };
        upsert_prompt_conn(&conn, &mut p1).unwrap();
        assert_eq!(p1.trigger, "code-review");
        let (imp, skip) = import_parrot_items_conn(
            &conn,
            vec![
                ParrotPromptRaw {
                    id: Some("1".into()),
                    title: "Dup".into(),
                    text: "Review {diff} carefully".into(),
                    tags: vec![],
                    pinned: false,
                },
                ParrotPromptRaw {
                    id: Some("2".into()),
                    title: "Bug Hunt".into(),
                    text: "Find bugs in {clipboard}".into(),
                    tags: vec!["qa".into()],
                    pinned: false,
                },
            ],
        )
        .unwrap();
        assert_eq!(imp, 1);
        assert_eq!(skip, 1);
        assert_eq!(list_prompts_conn(&conn).unwrap().len(), 2);

        // Saved links CRUD
        let mut l1 = SavedLink {
            id: String::new(),
            title: "Tauri Docs".into(),
            url: "https://v2.tauri.app".into(),
            tags: vec!["tauri".into()],
            cached_md: "# Tauri v2".into(),
            cached_at: 1000,
            pinned: true,
            created_at: 0,
        };
        upsert_saved_link_conn(&conn, &mut l1).unwrap();
        assert_eq!(list_saved_links_conn(&conn).unwrap().len(), 1);

        drop(conn);
        let _ = std::fs::remove_file(&tmp);
    }
}
