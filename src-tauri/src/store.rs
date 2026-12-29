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

        drop(conn);
        let _ = std::fs::remove_file(&tmp);
    }
}
