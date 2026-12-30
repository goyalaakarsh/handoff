use super::{encode_base64, mime_from_ext, read_file_text, silent_cmd};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const GIT_CACHE_TTL: Duration = Duration::from_millis(1200);
const UNTRACKED_DIFF_LINE_CAP: usize = 500;

static NUMSTAT_CACHE: OnceLock<Mutex<HashMap<String, (Instant, Vec<FileDiffStat>)>>> =
    OnceLock::new();
static STATUS_CACHE: OnceLock<Mutex<HashMap<String, (Instant, Vec<String>)>>> = OnceLock::new();

pub fn invalidate_git_cache(cwd: &str) {
    let key = cwd.trim().to_lowercase();
    if let Some(m) = NUMSTAT_CACHE.get() {
        if let Ok(mut g) = m.lock() {
            g.remove(&key);
        }
    }
    if let Some(m) = STATUS_CACHE.get() {
        if let Ok(mut g) = m.lock() {
            g.remove(&key);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PorcelainEntry {
    pub x: char,
    pub y: char,
    pub path: String,
    pub orig_path: Option<String>,
}

/// Parse `git status --porcelain=v1 -z -uall` output robustly.
/// Handles spaces, quotes, Unicode filenames, renames (`R`/`C`), and conflicts.
pub fn parse_porcelain_z(raw: &[u8]) -> Vec<PorcelainEntry> {
    let mut entries = Vec::new();
    let mut parts = raw.split(|&b| b == 0).filter(|p| !p.is_empty());
    while let Some(part) = parts.next() {
        if part.len() < 4 {
            continue;
        }
        let s = String::from_utf8_lossy(part);
        let mut chars = s.chars();
        let x = chars.next().unwrap_or(' ');
        let y = chars.next().unwrap_or(' ');
        let _space = chars.next();
        let path = chars.as_str().replace('\\', "/");
        if path.is_empty() {
            continue;
        }
        let orig_path = if matches!(x, 'R' | 'C') {
            parts.next().map(|op| String::from_utf8_lossy(op).replace('\\', "/"))
        } else {
            None
        };
        entries.push(PorcelainEntry {
            x,
            y,
            path,
            orig_path,
        });
    }
    entries
}

fn is_git_repo(cwd: &str) -> bool {
    let mut cur = Some(Path::new(cwd));
    while let Some(p) = cur {
        if p.join(".git").exists() {
            return true;
        }
        cur = p.parent();
    }
    false
}

fn resolve_git_target(cwd: &str, file_path: &str) -> (String, String) {
    let clean = file_path.trim().replace('\\', "/");
    if is_git_repo(cwd) || clean.is_empty() {
        return (cwd.to_string(), clean);
    }
    if let Some((first, rest)) = clean.split_once('/') {
        let child = Path::new(cwd).join(first);
        if child.join(".git").exists() {
            return (child.to_string_lossy().to_string(), rest.to_string());
        }
    }
    (cwd.to_string(), clean)
}

/// Return git diff stats for ONLY the specified session file paths, resolving each
/// file to its own enclosing git repo (so parent folders like `E:\Projects` work
/// without pulling in unrelated repos).
pub fn git_stats_for_files(cwd: &str, paths: &[String]) -> Vec<FileDiffStat> {
    let mut by_repo: HashMap<String, Vec<(String, String)>> = HashMap::new();
    for raw in paths {
        let display_rel = raw.trim().replace('\\', "/");
        if display_rel.is_empty() {
            continue;
        }
        let (repo_cwd, repo_rel) = resolve_git_target(cwd, &display_rel);
        if !is_git_repo(&repo_cwd) {
            continue;
        }
        by_repo
            .entry(repo_cwd)
            .or_default()
            .push((display_rel, repo_rel));
    }
    let mut out = Vec::new();
    for (repo_cwd, items) in by_repo {
        let repo_stats = git_file_numstat(&repo_cwd);
        let lookup: HashMap<String, FileDiffStat> = repo_stats
            .into_iter()
            .map(|st| (st.path.replace('\\', "/").to_lowercase(), st))
            .collect();
        for (display_rel, repo_rel) in items {
            if let Some(mut st) = lookup.get(&repo_rel.to_lowercase()).cloned() {
                st.path = display_rel;
                out.push(st);
            }
        }
    }
    out
}

pub fn git_changed_entries(cwd: &str) -> Vec<PorcelainEntry> {
    let out = silent_cmd("git")
        .args(["status", "--porcelain=v1", "-z", "-uall"])
        .current_dir(cwd)
        .output();
    match out {
        Ok(o) if o.status.success() => parse_porcelain_z(&o.stdout),
        _ => Vec::new(),
    }
}

pub fn git_changed_files(cwd: &str) -> Vec<String> {
    let key = cwd.trim().to_lowercase();
    if let Some(m) = STATUS_CACHE.get() {
        if let Ok(g) = m.lock() {
            if let Some((ts, cached)) = g.get(&key) {
                if ts.elapsed() < GIT_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
    }
    let res: Vec<String> = if !is_git_repo(cwd) {
        Vec::new()
    } else {
        git_changed_entries(cwd)
            .into_iter()
            .map(|e| format!("{}{} {}", e.x, e.y, e.path))
            .collect()
    };
    let map = STATUS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut g) = map.lock() {
        g.insert(key, (Instant::now(), res.clone()));
    }
    res
}

pub fn git_diff_summary(cwd: &str) -> String {
    let out = silent_cmd("git")
        .args(["diff", "--stat"])
        .current_dir(cwd)
        .output();
    match out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
        _ => String::new(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffNumStat {
    pub added: u64,
    pub deleted: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileDiffStat {
    pub path: String,
    pub added: u64,
    pub deleted: u64,
    pub status: String,
    pub staged: bool,
    pub is_binary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileDiffInfo {
    pub diff: String,
    pub is_untracked: bool,
    pub is_binary: bool,
    pub total_lines: usize,
    pub truncated: bool,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageDiffResult {
    pub old_url: Option<String>,
    pub new_url: Option<String>,
    pub ext: String,
}

/// Parse `git diff --numstat -z` output cleanly into `(added, deleted, is_binary, path)`.
pub fn parse_numstat_z(raw: &[u8]) -> Vec<(u64, u64, bool, String)> {
    let mut out = Vec::new();
    let mut parts = raw.split(|&b| b == 0).filter(|p| !p.is_empty());
    while let Some(part) = parts.next() {
        let s = String::from_utf8_lossy(part);
        let cols: Vec<&str> = s.splitn(3, '\t').collect();
        if cols.len() < 3 {
            continue;
        }
        let is_binary = cols[0] == "-" || cols[1] == "-";
        let added = cols[0].parse::<u64>().unwrap_or(0);
        let deleted = cols[1].parse::<u64>().unwrap_or(0);
        // For renames in `-z` mode, cols[2] is empty and the next two NUL entries are old\0new
        let path = if cols[2].is_empty() {
            let _old = parts.next();
            parts
                .next()
                .map(|p| String::from_utf8_lossy(p).replace('\\', "/"))
                .unwrap_or_default()
        } else {
            cols[2].replace('\\', "/")
        };
        if !path.is_empty() {
            out.push((added, deleted, is_binary, path));
        }
    }
    out
}

fn has_git_head(cwd: &str) -> bool {
    silent_cmd("git")
        .args(["rev-parse", "--verify", "HEAD"])
        .current_dir(cwd)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub fn git_file_numstat(cwd: &str) -> Vec<FileDiffStat> {
    let key = cwd.trim().to_lowercase();
    if let Some(m) = NUMSTAT_CACHE.get() {
        if let Ok(g) = m.lock() {
            if let Some((ts, cached)) = g.get(&key) {
                if ts.elapsed() < GIT_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
    }
    if !is_git_repo(cwd) {
        return Vec::new();
    }

    let mut map: BTreeMap<String, (u64, u64, String, bool, bool)> = BTreeMap::new();
    // tuple: (added, deleted, status, staged, is_binary)

    for e in git_changed_entries(cwd) {
        let is_untracked = e.x == '?' && e.y == '?';
        let is_conflict = matches!((e.x, e.y), ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D'));
        let staged = e.x != ' ' && e.x != '?' && !is_conflict;
        let status = if is_conflict {
            "U".to_string()
        } else if is_untracked {
            "A".to_string()
        } else {
            let st = format!("{}{}", e.x, e.y).trim().to_string();
            if st.is_empty() { "M".into() } else { st }
        };

        if is_untracked {
            let full = Path::new(cwd).join(&e.path);
            let (lines, is_bin) = if full.is_file() {
                match read_file_text(&full.to_string_lossy()) {
                    Ok(t) => (t.lines().count() as u64, false),
                    Err(msg) if msg.contains("Binary") => (0, true),
                    Err(_) => (0, false),
                }
            } else {
                (0, false)
            };
            map.insert(e.path, (lines, 0, status, false, is_bin));
        } else {
            map.insert(e.path, (0, 0, status, staged, false));
        }
    }

    // Diff tracked files against HEAD so staged+unstaged changes are NOT double-counted!
    let stat_args: &[&[&str]] = if has_git_head(cwd) {
        &[&["diff", "HEAD", "--numstat", "-z"]]
    } else {
        &[&["diff", "--cached", "--numstat", "-z"], &["diff", "--numstat", "-z"]]
    };

    for args in stat_args {
        if let Ok(o) = silent_cmd("git").args(*args).current_dir(cwd).output() {
            if o.status.success() {
                for (a, d, is_bin, p) in parse_numstat_z(&o.stdout) {
                    let entry = map.entry(p).or_insert((0, 0, "M".into(), false, false));
                    if stat_args.len() == 1 {
                        entry.0 = a;
                        entry.1 = d;
                    } else {
                        entry.0 += a;
                        entry.1 += d;
                    }
                    if is_bin {
                        entry.4 = true;
                    }
                }
            }
        }
    }

    let out: Vec<FileDiffStat> = map
        .into_iter()
        .map(|(path, (added, deleted, status, staged, is_binary))| FileDiffStat {
            path,
            added,
            deleted,
            status,
            staged,
            is_binary,
        })
        .collect();
    let cache = NUMSTAT_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut g) = cache.lock() {
        g.insert(key, (Instant::now(), out.clone()));
    }
    out
}

pub fn git_numstat(cwd: &str) -> DiffNumStat {
    let mut added = 0u64;
    let mut deleted = 0u64;
    for st in git_file_numstat(cwd) {
        added += st.added;
        deleted += st.deleted;
    }
    DiffNumStat { added, deleted }
}

pub fn git_diff_file_info(cwd: &str, file_path: &str, mode: Option<&str>) -> FileDiffInfo {
    let (repo_cwd, clean) = resolve_git_target(cwd, file_path);
    let cwd = repo_cwd.as_str();
    if clean.is_empty() {
        let diff = git_full_diff(cwd);
        let total = diff.lines().count();
        return FileDiffInfo {
            diff,
            is_untracked: false,
            is_binary: false,
            total_lines: total,
            truncated: false,
            status: "M".into(),
        };
    }

    let m = mode.unwrap_or("auto");
    let args: Vec<&str> = match m {
        "staged" => vec!["diff", "--cached", "--", &clean],
        "head" => {
            if has_git_head(cwd) {
                vec!["diff", "HEAD", "--", &clean]
            } else {
                vec!["diff", "--", &clean]
            }
        }
        "unstaged" => vec!["diff", "--", &clean],
        _ => vec!["diff", "--", &clean],
    };

    if let Ok(o) = silent_cmd("git").args(&args).current_dir(cwd).output() {
        if o.status.success() {
            let txt = String::from_utf8_lossy(&o.stdout).to_string();
            if !txt.trim().is_empty() {
                let is_bin = txt.contains("Binary files ") && txt.contains(" differ");
                let total = txt.lines().count();
                return FileDiffInfo {
                    diff: txt,
                    is_untracked: false,
                    is_binary: is_bin,
                    total_lines: total,
                    truncated: false,
                    status: "M".into(),
                };
            }
        }
    }

    // In auto mode, also check staged diff if unstaged is empty
    if m == "auto" {
        if let Ok(so) = silent_cmd("git")
            .args(["diff", "--cached", "--", &clean])
            .current_dir(cwd)
            .output()
        {
            if so.status.success() {
                let s = String::from_utf8_lossy(&so.stdout).to_string();
                if !s.trim().is_empty() {
                    let is_bin = s.contains("Binary files ") && s.contains(" differ");
                    let total = s.lines().count();
                    return FileDiffInfo {
                        diff: s,
                        is_untracked: false,
                        is_binary: is_bin,
                        total_lines: total,
                        truncated: false,
                        status: "M".into(),
                    };
                }
            }
        }
    }

    // Untracked / newly created file: synthesize a full green `+` preview diff with real metadata
    let full = Path::new(cwd).join(&clean);
    if full.is_file() && m != "staged" {
        match read_file_text(&full.to_string_lossy()) {
            Ok(content) => {
                let all_lines: Vec<&str> = content.lines().collect();
                let total = all_lines.len();
                let shown = total.min(UNTRACKED_DIFF_LINE_CAP);
                let mut synth = format!(
                    "--- /dev/null\n+++ b/{clean}\n@@ -0,0 +1,{shown} @@\n"
                );
                for ln in all_lines.iter().take(shown) {
                    synth.push('+');
                    synth.push_str(ln);
                    synth.push('\n');
                }
                return FileDiffInfo {
                    diff: synth,
                    is_untracked: true,
                    is_binary: false,
                    total_lines: total,
                    truncated: total > shown,
                    status: "A".into(),
                };
            }
            Err(msg) if msg.contains("Binary") => {
                return FileDiffInfo {
                    diff: String::new(),
                    is_untracked: true,
                    is_binary: true,
                    total_lines: 0,
                    truncated: false,
                    status: "A".into(),
                };
            }
            _ => {}
        }
    }

    FileDiffInfo {
        diff: String::new(),
        is_untracked: false,
        is_binary: false,
        total_lines: 0,
        truncated: false,
        status: "M".into(),
    }
}

pub fn git_diff_file(cwd: &str, file_path: &str) -> String {
    git_diff_file_info(cwd, file_path, None).diff
}

pub fn git_full_diff(cwd: &str) -> String {
    let out = silent_cmd("git")
        .args(["diff"])
        .current_dir(cwd)
        .output();
    match out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
        _ => String::new(),
    }
}

/// Get HEAD content of a file (for live git gutter markers in CodeMirror).
pub fn git_file_head_content(cwd: &str, file_path: &str) -> Option<String> {
    let (repo_cwd, rel) = resolve_git_target(cwd, file_path);
    if rel.is_empty() || !is_git_repo(&repo_cwd) {
        return None;
    }
    let spec = format!("HEAD:{rel}");
    let out = silent_cmd("git")
        .args(["show", &spec])
        .current_dir(&repo_cwd)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}

/// Return base64 data URLs for old (HEAD) and new (working tree) image versions.
pub fn git_image_diff_data_urls(cwd: &str, file_path: &str) -> Result<ImageDiffResult, String> {
    let rel = file_path.trim().replace('\\', "/");
    let ext = Path::new(&rel)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let mime = mime_from_ext(&ext).unwrap_or("image/png");

    let old_url = silent_cmd("git")
        .args(["show", &format!("HEAD:{rel}")])
        .current_dir(cwd)
        .output()
        .ok()
        .filter(|o| o.status.success() && !o.stdout.is_empty() && o.stdout.len() <= 10 * 1024 * 1024)
        .map(|o| format!("data:{mime};base64,{}", encode_base64(&o.stdout)));

    let full = Path::new(cwd).join(&rel);
    let new_url = std::fs::metadata(&full)
        .ok()
        .filter(|m| m.is_file() && m.len() <= 10 * 1024 * 1024)
        .and_then(|_| std::fs::read(&full).ok())
        .map(|bytes| format!("data:{mime};base64,{}", encode_base64(&bytes)));

    Ok(ImageDiffResult {
        old_url,
        new_url,
        ext,
    })
}

fn run_git_apply_patch(cwd: &str, args: &[&str], patch: &str) -> Result<(), String> {
    invalidate_git_cache(cwd);
    let mut child = silent_cmd("git")
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("git apply failed to start: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(patch.as_bytes())
            .map_err(|e| format!("Failed writing patch to git apply: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("git apply failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn git_stage_hunk(cwd: &str, patch: &str) -> Result<(), String> {
    run_git_apply_patch(cwd, &["apply", "--cached", "--unidiff-zero"], patch)
}

pub fn git_unstage_hunk(cwd: &str, patch: &str) -> Result<(), String> {
    run_git_apply_patch(cwd, &["apply", "--cached", "-R", "--unidiff-zero"], patch)
}

pub fn git_discard_hunk(cwd: &str, patch: &str) -> Result<(), String> {
    run_git_apply_patch(cwd, &["apply", "-R", "--unidiff-zero"], patch)
}

pub fn git_stage_file(cwd: &str, file_path: &str) -> Result<(), String> {
    let (repo_cwd, rel) = resolve_git_target(cwd, file_path);
    invalidate_git_cache(cwd);
    invalidate_git_cache(&repo_cwd);
    let out = silent_cmd("git")
        .args(["add", "--", rel.trim()])
        .current_dir(&repo_cwd)
        .output()
        .map_err(|e| format!("git add failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn git_stage_all(cwd: &str) -> Result<(), String> {
    invalidate_git_cache(cwd);
    if !is_git_repo(cwd) {
        return Err("Not a git repository".into());
    }
    let out = silent_cmd("git")
        .args(["add", "-A"])
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("git add -A failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn git_unstage_file(cwd: &str, file_path: &str) -> Result<(), String> {
    let (repo_cwd, rel) = resolve_git_target(cwd, file_path);
    invalidate_git_cache(cwd);
    invalidate_git_cache(&repo_cwd);
    let clean = rel.trim();
    let args = if has_git_head(&repo_cwd) {
        vec!["reset", "HEAD", "--", clean]
    } else {
        vec!["rm", "--cached", "--", clean]
    };
    let out = silent_cmd("git")
        .args(&args)
        .current_dir(&repo_cwd)
        .output()
        .map_err(|e| format!("git reset failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn git_discard_file(cwd: &str, file_path: &str) -> Result<(), String> {
    let (repo_cwd, rel) = resolve_git_target(cwd, file_path);
    invalidate_git_cache(cwd);
    invalidate_git_cache(&repo_cwd);
    let clean = rel.trim();
    let full = Path::new(&repo_cwd).join(clean);
    let out = silent_cmd("git")
        .args(["checkout", "--", clean])
        .current_dir(&repo_cwd)
        .output()
        .map_err(|e| format!("git checkout failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else if full.exists() {
        // Untracked file: move safely to Recycle Bin via `trash`
        trash::delete(&full).map_err(|e| format!("Failed to trash untracked file: {e}"))?;
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn git_discard_all(cwd: &str) -> Result<(), String> {
    invalidate_git_cache(cwd);
    let entries = git_changed_entries(cwd);
    for e in entries {
        if e.x == '?' && e.y == '?' {
            let full = Path::new(cwd).join(&e.path);
            if full.exists() {
                trash::delete(&full)
                    .map_err(|err| format!("Failed to trash {}: {err}", e.path))?;
            }
        }
    }
    if has_git_head(cwd) {
        let out = silent_cmd("git")
            .args(["checkout", "HEAD", "--", "."])
            .current_dir(cwd)
            .output()
            .map_err(|e| format!("git checkout failed: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
    }
    Ok(())
}

pub fn git_commit(cwd: &str, message: &str) -> Result<String, String> {
    invalidate_git_cache(cwd);
    let msg = message.trim();
    if msg.is_empty() {
        return Err("Commit message cannot be empty.".into());
    }
    let out = silent_cmd("git")
        .args(["commit", "-m", msg])
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("git commit failed: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeEntry {
    pub path: String,
    pub head: String,
    pub branch: String,
}

pub fn git_list_worktrees(repo_path: &str) -> Vec<WorktreeEntry> {
    let out = silent_cmd("git")
        .args(["worktree", "list", "--porcelain"])
        .current_dir(repo_path)
        .output();
    let Ok(o) = out else { return Vec::new() };
    if !o.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&o.stdout);
    let mut entries = Vec::new();
    let mut path = String::new();
    let mut head = String::new();
    let mut branch = String::new();

    for line in text.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            if !path.is_empty() {
                entries.push(WorktreeEntry {
                    path: path.clone(),
                    head: head.clone(),
                    branch: branch.clone(),
                });
                head.clear();
                branch.clear();
            }
            path = p.trim().to_string();
        } else if let Some(h) = line.strip_prefix("HEAD ") {
            head = h.trim().chars().take(8).collect();
        } else if let Some(b) = line.strip_prefix("branch ") {
            branch = b
                .trim()
                .strip_prefix("refs/heads/")
                .unwrap_or(b.trim())
                .to_string();
        }
    }
    if !path.is_empty() {
        entries.push(WorktreeEntry { path, head, branch });
    }
    entries
}

pub fn git_remove_worktree(repo_path: &str, wt_path: &str) -> Result<(), String> {
    let out = silent_cmd("git")
        .args(["worktree", "remove", "--force", wt_path])
        .current_dir(repo_path)
        .output()
        .map_err(|e| format!("git worktree remove failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn git_merge_branch(repo_path: &str, branch_name: &str) -> Result<String, String> {
    let out = silent_cmd("git")
        .args(["merge", "--no-ff", branch_name.trim()])
        .current_dir(repo_path)
        .output()
        .map_err(|e| format!("git merge failed: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn create_worktree(repo_path: &str, branch_name: &str) -> Result<String, String> {
    let clean = branch_name.trim().replace(' ', "-");
    if clean.is_empty() || clean.starts_with('-') {
        return Err("Invalid branch name".into());
    }
    let parent = Path::new(repo_path)
        .parent()
        .unwrap_or_else(|| Path::new(repo_path));
    let wt_dir = parent.join(format!("handoff-wt-{clean}"));
    let out = silent_cmd("git")
        .args(["worktree", "add", "-b", &clean, &wt_dir.to_string_lossy()])
        .current_dir(repo_path)
        .output()
        .map_err(|e| format!("git worktree add: {e}"))?;
    if out.status.success() {
        Ok(wt_dir.to_string_lossy().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_z_spaces_renames_and_conflicts() {
        let raw = b" M src/my file.ts\0R  new name.rs\0old name.rs\0UU conflict.md\0?? notes/caf\xc3\xa9.txt\0";
        let entries = parse_porcelain_z(raw);
        assert_eq!(entries.len(), 4);
        assert_eq!(entries[0].path, "src/my file.ts");
        assert_eq!(entries[0].y, 'M');
        assert_eq!(entries[1].x, 'R');
        assert_eq!(entries[1].path, "new name.rs");
        assert_eq!(entries[1].orig_path.as_deref(), Some("old name.rs"));
        assert_eq!(entries[2].x, 'U');
        assert_eq!(entries[2].y, 'U');
        assert_eq!(entries[3].path, "notes/café.txt");
    }

    #[test]
    fn parses_numstat_z_including_binary_and_renames() {
        let raw = b"12\t3\tsrc/app.ts\0-\t-\tassets/logo.png\05\t1\t\0old.rs\0new.rs\0";
        let rows = parse_numstat_z(raw);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0], (12, 3, false, "src/app.ts".into()));
        assert_eq!(rows[1], (0, 0, true, "assets/logo.png".into()));
        assert_eq!(rows[2], (5, 1, false, "new.rs".into()));
    }
}
