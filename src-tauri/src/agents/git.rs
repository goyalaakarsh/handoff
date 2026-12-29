use super::{read_file_text, silent_cmd};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const GIT_CACHE_TTL: Duration = Duration::from_millis(1200);

static NUMSTAT_CACHE: OnceLock<Mutex<HashMap<String, (Instant, Vec<FileDiffStat>)>>> =
    OnceLock::new();
static STATUS_CACHE: OnceLock<Mutex<HashMap<String, (Instant, Vec<String>)>>> = OnceLock::new();

fn invalidate_git_cache(cwd: &str) {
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
    let out = silent_cmd("git")
        .args(["status", "--porcelain"])
        .current_dir(cwd)
        .output();
    let res = match out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout)
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(String::from)
            .collect(),
        _ => Vec::new(),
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
}

pub fn git_file_numstat(cwd: &str) -> Vec<FileDiffStat> {
    use std::collections::BTreeMap;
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
    let mut map: BTreeMap<String, (u64, u64, String)> = BTreeMap::new();

    for line in git_changed_files(cwd) {
        if line.len() < 4 {
            continue;
        }
        let st = line[..2].trim().to_string();
        let raw_path = line[3..].trim();
        let p = raw_path
            .split(" -> ")
            .last()
            .unwrap_or(raw_path)
            .replace('\\', "/");
        if st == "??" {
            let full = Path::new(cwd).join(&p);
            let lines = read_file_text(&full.to_string_lossy())
                .map(|t| t.lines().count() as u64)
                .unwrap_or(0);
            map.insert(p, (lines, 0, "A".into()));
        } else {
            map.insert(p, (0, 0, if st.is_empty() { "M".into() } else { st }));
        }
    }

    for args in [&["diff", "--numstat"][..], &["diff", "--cached", "--numstat"][..]] {
        if let Ok(o) = silent_cmd("git").args(args).current_dir(cwd).output() {
            if o.status.success() {
                for line in String::from_utf8_lossy(&o.stdout).lines() {
                    let cols: Vec<&str> = line.split('\t').collect();
                    if cols.len() >= 3 {
                        let a = cols[0].parse::<u64>().unwrap_or(0);
                        let d = cols[1].parse::<u64>().unwrap_or(0);
                        let p = cols[2].trim().replace('\\', "/");
                        let entry = map.entry(p).or_insert((0, 0, "M".into()));
                        entry.0 += a;
                        entry.1 += d;
                    }
                }
            }
        }
    }

    let out: Vec<FileDiffStat> = map
        .into_iter()
        .map(|(path, (added, deleted, status))| FileDiffStat {
            path,
            added,
            deleted,
            status,
        })
        .collect();
    let cache = NUMSTAT_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut g) = cache.lock() {
        g.insert(key, (Instant::now(), out.clone()));
    }
    out
}

pub fn git_numstat(cwd: &str) -> DiffNumStat {
    let out = silent_cmd("git")
        .args(["diff", "--numstat"])
        .current_dir(cwd)
        .output();
    let Ok(o) = out else {
        return DiffNumStat { added: 0, deleted: 0 };
    };
    let mut added = 0u64;
    let mut deleted = 0u64;
    for line in String::from_utf8_lossy(&o.stdout).lines() {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() >= 2 {
            added += cols[0].parse::<u64>().unwrap_or(0);
            deleted += cols[1].parse::<u64>().unwrap_or(0);
        }
    }
    DiffNumStat { added, deleted }
}

pub fn git_diff_file(cwd: &str, file_path: &str) -> String {
    let clean = file_path.trim();
    if clean.is_empty() {
        return git_full_diff(cwd);
    }
    let out = silent_cmd("git")
        .args(["diff", "--", clean])
        .current_dir(cwd)
        .output();
    match out {
        Ok(o) if o.status.success() => {
            let txt = String::from_utf8_lossy(&o.stdout).to_string();
            if txt.trim().is_empty() {
                // Check staged diff
                let staged = silent_cmd("git")
                    .args(["diff", "--cached", "--", clean])
                    .current_dir(cwd)
                    .output();
                if let Ok(so) = staged {
                    let s = String::from_utf8_lossy(&so.stdout).to_string();
                    if !s.trim().is_empty() {
                        return s;
                    }
                }
                // Untracked / newly created file: synthesize a full green `+` preview diff!
                let full = Path::new(cwd).join(clean);
                if full.is_file() {
                    if let Ok(content) = read_file_text(&full.to_string_lossy()) {
                        let lines: Vec<&str> = content.lines().take(200).collect();
                        let mut synth = format!("--- /dev/null\n+++ b/{clean}\n@@ -0,0 +1,{} @@\n", lines.len());
                        for ln in lines {
                            synth.push('+');
                            synth.push_str(ln);
                            synth.push('\n');
                        }
                        return synth;
                    }
                }
                String::new()
            } else {
                txt
            }
        }
        _ => String::new(),
    }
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

pub fn git_stage_file(cwd: &str, file_path: &str) -> Result<(), String> {
    invalidate_git_cache(cwd);
    let out = silent_cmd("git")
        .args(["add", "--", file_path.trim()])
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("git add failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn git_unstage_file(cwd: &str, file_path: &str) -> Result<(), String> {
    invalidate_git_cache(cwd);
    let out = silent_cmd("git")
        .args(["reset", "HEAD", "--", file_path.trim()])
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("git reset failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn git_discard_file(cwd: &str, file_path: &str) -> Result<(), String> {
    invalidate_git_cache(cwd);
    let clean = file_path.trim();
    let full = Path::new(cwd).join(clean);
    let out = silent_cmd("git")
        .args(["checkout", "--", clean])
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("git checkout failed: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        // Untracked file: move safely to Recycle Bin via `trash`
        if full.exists() {
            trash::delete(&full).map_err(|e| format!("Failed to trash untracked file: {e}"))?;
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }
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


