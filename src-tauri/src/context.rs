//! Rich context providers for Handoff composer (`@file`, `@folder`, `@diff`, `@git`, `@url`).
//! All subprocesses use `agents::silent_cmd` (`CREATE_NO_WINDOW`). Zero extra crates.

use crate::agents::silent_cmd;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    "__pycache__",
    ".venv",
    "venv",
    ".cache",
    "vendor",
    "coverage",
    ".svelte-kit",
    ".nuxt",
];

const MAX_WALK_ENTRIES: usize = 10_000;
const MAX_DIFF_BYTES: usize = 24_000;
const MAX_TREE_BYTES: usize = 14_000;
const MAX_URL_MD_BYTES: usize = 16_000;

pub fn estimate_tokens(byte_len: u64) -> u64 {
    (byte_len.saturating_add(3)) / 4
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> (String, bool) {
    if s.len() <= max_bytes {
        return (s.to_string(), false);
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    (s[..end].to_string(), true)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceFileHit {
    pub name: String,
    pub rel_path: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub est_tokens: u64,
}

fn should_skip_dir(name: &str) -> bool {
    SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(name))
}

fn fuzzy_score(haystack_lower: &str, name_lower: &str, needle: &str) -> Option<i32> {
    if needle.is_empty() {
        return Some(10);
    }
    if name_lower == needle {
        return Some(1000);
    }
    if name_lower.starts_with(needle) {
        return Some(800 - name_lower.len() as i32);
    }
    if let Some(pos) = name_lower.find(needle) {
        return Some(600 - (pos as i32 * 2) - name_lower.len() as i32);
    }
    if let Some(pos) = haystack_lower.find(needle) {
        return Some(400 - pos as i32 - haystack_lower.len() as i32);
    }
    // Simple subsequence match over path
    let mut it = needle.chars();
    let mut cur = it.next()?;
    let mut gaps = 0i32;
    let mut matched = false;
    for ch in haystack_lower.chars() {
        if ch == cur {
            matched = true;
            match it.next() {
                Some(next) => cur = next,
                None => return Some((200 - gaps).max(1)),
            }
        } else if matched {
            gaps += 1;
        }
    }
    None
}

pub fn search_workspace_files(cwd: &str, query: &str, limit: usize) -> Vec<WorkspaceFileHit> {
    let root = Path::new(cwd);
    if !root.is_dir() {
        return Vec::new();
    }
    let needle = query.trim().replace('\\', "/").to_lowercase();
    let mut visited = 0usize;
    let mut scored: Vec<(i32, WorkspaceFileHit)> = Vec::new();

    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        if visited >= MAX_WALK_ENTRIES || depth > 7 {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > MAX_WALK_ENTRIES {
                break;
            }
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let is_dir = ft.is_dir();
            if is_dir && should_skip_dir(&name) {
                continue;
            }
            let rel = p
                .strip_prefix(root)
                .map(|r| r.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| name.clone());
            let rel_lower = rel.to_lowercase();
            let name_lower = name.to_lowercase();

            if let Some(mut score) = fuzzy_score(&rel_lower, &name_lower, &needle) {
                if needle.is_empty() && !is_dir {
                    // Prefer shallower files when browsing without query
                    score -= depth as i32 * 5;
                }
                if !is_dir {
                    score += 5;
                }
                let size = if is_dir {
                    0
                } else {
                    entry.metadata().map(|m| m.len()).unwrap_or(0)
                };
                scored.push((
                    score,
                    WorkspaceFileHit {
                        name,
                        rel_path: rel,
                        path: p.to_string_lossy().to_string(),
                        is_dir,
                        size,
                        est_tokens: if is_dir { 0 } else { estimate_tokens(size) },
                    },
                ));
            }
            if is_dir && depth < 7 {
                stack.push((p, depth + 1));
            }
        }
    }

    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.rel_path.len().cmp(&b.1.rel_path.len()))
            .then_with(|| a.1.rel_path.cmp(&b.1.rel_path))
    });
    scored
        .into_iter()
        .take(limit.clamp(1, 50))
        .map(|(_, h)| h)
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContextSnippetResult {
    pub title: String,
    pub content: String,
    pub bytes: usize,
    pub est_tokens: u64,
    pub truncated: bool,
}

pub fn get_git_context_snippet(cwd: &str, kind: &str) -> Result<ContextSnippetResult, String> {
    let root = Path::new(cwd);
    if !root.is_dir() {
        return Err("Workspace folder does not exist.".into());
    }

    match kind {
        "diff" => {
            let status_out = silent_cmd("git")
                .args(["status", "-sb"])
                .current_dir(root)
                .output()
                .map_err(|e| format!("git status failed: {e}"))?;
            let mut diff_out = silent_cmd("git")
                .args(["diff", "HEAD"])
                .current_dir(root)
                .output()
                .map_err(|e| format!("git diff failed: {e}"))?;
            if !diff_out.status.success() {
                // Fallback for unborn HEAD
                diff_out = silent_cmd("git")
                    .args(["diff"])
                    .current_dir(root)
                    .output()
                    .map_err(|e| format!("git diff failed: {e}"))?;
            }
            let status_txt = String::from_utf8_lossy(&status_out.stdout).trim().to_string();
            let diff_txt = String::from_utf8_lossy(&diff_out.stdout).to_string();

            let mut combined = String::new();
            if !status_txt.is_empty() {
                combined.push_str("### git status -sb\n```\n");
                combined.push_str(&status_txt);
                combined.push_str("\n```\n\n");
            }
            if diff_txt.trim().is_empty() {
                combined.push_str("(No tracked diff changes against HEAD.)");
            } else {
                combined.push_str("### git diff\n```diff\n");
                combined.push_str(diff_txt.trim_end());
                combined.push_str("\n```");
            }
            let (content, truncated) = truncate_utf8_bytes(&combined, MAX_DIFF_BYTES);
            let final_content = if truncated {
                format!("{content}\n\n[Truncated to ~{} KB]", MAX_DIFF_BYTES / 1000)
            } else {
                content
            };
            let bytes = final_content.len();
            Ok(ContextSnippetResult {
                title: "Git Diff (HEAD)".into(),
                content: final_content,
                bytes,
                est_tokens: estimate_tokens(bytes as u64),
                truncated,
            })
        }
        "git" => {
            let status_out = silent_cmd("git")
                .args(["status", "-sb"])
                .current_dir(root)
                .output()
                .map_err(|e| format!("git status failed: {e}"))?;
            let log_out = silent_cmd("git")
                .args(["log", "-n", "15", "--oneline", "--decorate"])
                .current_dir(root)
                .output()
                .map_err(|e| format!("git log failed: {e}"))?;
            let status_txt = String::from_utf8_lossy(&status_out.stdout).trim().to_string();
            let log_txt = String::from_utf8_lossy(&log_out.stdout).trim().to_string();
            let mut combined = String::new();
            combined.push_str("### Status\n```\n");
            combined.push_str(if status_txt.is_empty() {
                "(clean or not a git repo)"
            } else {
                &status_txt
            });
            combined.push_str("\n```\n\n### Recent Commits\n```\n");
            combined.push_str(if log_txt.is_empty() {
                "(no commits)"
            } else {
                &log_txt
            });
            combined.push_str("\n```");
            let (content, truncated) = truncate_utf8_bytes(&combined, MAX_DIFF_BYTES);
            let bytes = content.len();
            Ok(ContextSnippetResult {
                title: "Git Status & Log".into(),
                content,
                bytes,
                est_tokens: estimate_tokens(bytes as u64),
                truncated,
            })
        }
        _ => Err(format!("Unknown git context kind: {kind}")),
    }
}

fn build_tree(
    dir: &Path,
    prefix: &str,
    depth: usize,
    max_depth: usize,
    out: &mut String,
    count: &mut usize,
) {
    if depth > max_depth || *count >= 250 || out.len() >= MAX_TREE_BYTES {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(String, PathBuf, bool)> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let p = e.path();
            let is_dir = e.file_type().ok()?.is_dir();
            if is_dir && should_skip_dir(&name) {
                return None;
            }
            Some((name, p, is_dir))
        })
        .collect();
    entries.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase())));

    let total = entries.len();
    for (idx, (name, path, is_dir)) in entries.into_iter().enumerate() {
        if *count >= 250 || out.len() >= MAX_TREE_BYTES {
            out.push_str(&format!("{prefix}... (truncated)\n"));
            return;
        }
        let is_last = idx + 1 == total;
        let branch = if is_last { "└── " } else { "├── " };
        let next_prefix = format!("{prefix}{}", if is_last { "    " } else { "│   " });
        out.push_str(&format!("{prefix}{branch}{name}{}\n", if is_dir { "/" } else { "" }));
        *count += 1;
        if is_dir && depth < max_depth {
            build_tree(&path, &next_prefix, depth + 1, max_depth, out, count);
        }
    }
}

pub fn get_folder_tree_snippet(
    cwd: &str,
    subdir: Option<&str>,
    max_depth: usize,
) -> Result<ContextSnippetResult, String> {
    let base = Path::new(cwd);
    let target = match subdir.map(str::trim).filter(|s| !s.is_empty()) {
        Some(sub) => {
            let p = Path::new(sub);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                base.join(p)
            }
        }
        None => base.to_path_buf(),
    };
    if !target.is_dir() {
        return Err("Folder does not exist.".into());
    }
    let label = target
        .strip_prefix(base)
        .ok()
        .and_then(|r| {
            let s = r.to_string_lossy().replace('\\', "/");
            if s.is_empty() { None } else { Some(s) }
        })
        .unwrap_or_else(|| {
            target
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| cwd.to_string())
        });

    let mut body = format!("{label}/\n");
    let mut count = 0usize;
    build_tree(&target, "", 1, max_depth.clamp(1, 5), &mut body, &mut count);
    let (trimmed, truncated) = truncate_utf8_bytes(&body, MAX_TREE_BYTES);
    let content = format!("```\n{}```", trimmed);
    let bytes = content.len();
    Ok(ContextSnippetResult {
        title: format!("Folder: {label}"),
        content,
        bytes,
        est_tokens: estimate_tokens(bytes as u64),
        truncated,
    })
}

pub fn validate_http_url(raw: &str) -> Result<String, String> {
    let u = raw.trim();
    if u.is_empty() {
        return Err("URL cannot be empty.".into());
    }
    let lower = u.to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("Only http:// and https:// URLs are supported.".into());
    }
    if u.contains('\n') || u.contains('\r') || u.chars().any(|c| c.is_control()) {
        return Err("URL contains invalid control characters.".into());
    }
    Ok(u.to_string())
}

fn strip_blocks_ci(html: &str, tag: &str) -> String {
    let lower = html.to_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0usize;

    while let Some(rel_start) = lower[cursor..].find(&open) {
        let start = cursor + rel_start;
        // Make sure tag boundary matches (whitespace, >, or /)
        let after = lower.as_bytes().get(start + open.len()).copied();
        if !matches!(after, Some(b'>' | b' ' | b'\t' | b'\n' | b'\r' | b'/')) {
            out.push_str(&html[cursor..start + open.len()]);
            cursor = start + open.len();
            continue;
        }
        out.push_str(&html[cursor..start]);
        if let Some(rel_end) = lower[start..].find(&close) {
            cursor = start + rel_end + close.len();
        } else {
            cursor = html.len();
            break;
        }
    }
    if cursor < html.len() {
        out.push_str(&html[cursor..]);
    }
    out
}

fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_lowercase();
    let start = lower.find("<title")?;
    let gt = lower[start..].find('>')? + start + 1;
    let end = lower[gt..].find("</title>")? + gt;
    let raw = decode_entities(html[gt..end].trim());
    let cleaned = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn decode_entities(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

pub fn html_to_markdown(html: &str) -> (Option<String>, String) {
    let title = extract_html_title(html);
    let mut s = strip_blocks_ci(html, "script");
    s = strip_blocks_ci(&s, "style");
    s = strip_blocks_ci(&s, "noscript");
    s = strip_blocks_ci(&s, "svg");
    s = strip_blocks_ci(&s, "nav");
    s = strip_blocks_ci(&s, "footer");

    let mut out = String::with_capacity(s.len() / 2);
    let mut in_pre = false;
    let bytes = s.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == b'<' {
            let Some(rel_gt) = s[i..].find('>') else {
                break;
            };
            let tag_raw = &s[i + 1..i + rel_gt];
            i += rel_gt + 1;
            let trimmed = tag_raw.trim();
            if trimmed.starts_with("!--") {
                continue;
            }
            let is_close = trimmed.starts_with('/');
            let name_part = if is_close { &trimmed[1..] } else { trimmed };
            let tag_name = name_part
                .split(|c: char| c.is_whitespace() || c == '/')
                .next()
                .unwrap_or("")
                .to_lowercase();

            match tag_name.as_str() {
                "h1" if !is_close => out.push_str("\n\n# "),
                "h2" if !is_close => out.push_str("\n\n## "),
                "h3" if !is_close => out.push_str("\n\n### "),
                "h4" if !is_close => out.push_str("\n\n#### "),
                "h1" | "h2" | "h3" | "h4" if is_close => out.push_str("\n\n"),
                "p" | "div" | "section" | "article" | "main" | "header" | "tr" => {
                    out.push('\n');
                }
                "br" => out.push('\n'),
                "li" if !is_close => out.push_str("\n- "),
                "pre" if !is_close => {
                    in_pre = true;
                    out.push_str("\n```\n");
                }
                "pre" if is_close => {
                    in_pre = false;
                    out.push_str("\n```\n");
                }
                "code" if !in_pre => out.push('`'),
                "td" | "th" if !is_close => out.push_str(" | "),
                _ => {}
            }
        } else {
            let next_lt = s[i..].find('<').map(|rel| i + rel).unwrap_or(bytes.len());
            let chunk = &s[i..next_lt];
            i = next_lt;
            if in_pre {
                out.push_str(&decode_entities(chunk));
            } else {
                let decoded = decode_entities(chunk);
                let mut prev_space = out.ends_with(' ') || out.ends_with('\n') || out.is_empty();
                for ch in decoded.chars() {
                    if ch.is_whitespace() {
                        if !prev_space {
                            out.push(' ');
                            prev_space = true;
                        }
                    } else {
                        out.push(ch);
                        prev_space = false;
                    }
                }
            }
        }
    }

    // Collapse excessive blank lines
    let mut lines: Vec<&str> = Vec::new();
    let mut blank_run = 0usize;
    for line in out.lines() {
        let trimmed = line.trim_end();
        if trimmed.trim().is_empty() {
            blank_run += 1;
            if blank_run <= 1 {
                lines.push("");
            }
        } else {
            blank_run = 0;
            lines.push(trimmed);
        }
    }
    (title, lines.join("\n").trim().to_string())
}

pub fn fetch_url_markdown(raw_url: &str) -> Result<ContextSnippetResult, String> {
    let url = validate_http_url(raw_url)?;
    let out = silent_cmd("curl.exe")
        .args([
            "--location",
            "--max-time",
            "12",
            "--max-filesize",
            "2097152",
            "--silent",
            "--show-error",
            "-A",
            "Mozilla/5.0 (compatible; Handoff/1.0)",
            &url,
        ])
        .output()
        .map_err(|e| format!("Failed to fetch URL via curl.exe: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("Fetch failed ({})", out.status)
        } else {
            err
        });
    }

    let raw = String::from_utf8_lossy(&out.stdout).to_string();
    let looks_html = {
        let head: String = raw.chars().take(512).collect::<String>().to_lowercase();
        head.contains("<html") || head.contains("<!doctype") || head.contains("<body") || head.contains("<head")
    };

    let (title, md) = if looks_html {
        html_to_markdown(&raw)
    } else {
        (None, raw.trim().to_string())
    };

    let header = match &title {
        Some(t) => format!("# {t}\nSource: {url}\n\n"),
        None => format!("Source: {url}\n\n"),
    };
    let full = format!("{header}{md}");
    let (body, truncated) = truncate_utf8_bytes(&full, MAX_URL_MD_BYTES);
    let content = if truncated {
        format!("{body}\n\n[Truncated to ~{} KB]", MAX_URL_MD_BYTES / 1000)
    } else {
        body
    };
    let bytes = content.len();
    Ok(ContextSnippetResult {
        title: title.unwrap_or_else(|| {
            url.trim_start_matches("https://")
                .trim_start_matches("http://")
                .chars()
                .take(48)
                .collect()
        }),
        content,
        bytes,
        est_tokens: estimate_tokens(bytes as u64),
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_http_urls_only() {
        assert!(validate_http_url("https://example.com/docs").is_ok());
        assert!(validate_http_url("http://localhost:3000").is_ok());
        assert!(validate_http_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert!(validate_http_url("   ").is_err());
    }

    #[test]
    fn converts_html_to_clean_markdown() {
        let html = r#"
            <html><head><title>Test Docs</title><style>.x{color:red}</style></head>
            <body>
                <nav>Ignore me</nav>
                <script>alert('hi')</script>
                <h1>Hello World</h1>
                <p>Use <code>foo()</code> &amp; bar.</p>
                <ul><li>One</li><li>Two</li></ul>
                <pre>let x = 1;</pre>
                <footer>Bye</footer>
            </body></html>
        "#;
        let (title, md) = html_to_markdown(html);
        assert_eq!(title.as_deref(), Some("Test Docs"));
        assert!(md.contains("# Hello World"));
        assert!(md.contains("`foo()` & bar."));
        assert!(md.contains("- One"));
        assert!(md.contains("let x = 1;"));
        assert!(!md.contains("Ignore me"));
        assert!(!md.contains("alert("));
        assert!(!md.contains("color:red"));
        assert!(!md.contains("Bye"));
    }

    #[test]
    fn fuzzy_ranks_exact_and_prefix_first() {
        assert!(fuzzy_score("src/app.tsx", "app.tsx", "app.tsx").unwrap()
            > fuzzy_score("src/components/appbar.tsx", "appbar.tsx", "app").unwrap());
        assert!(fuzzy_score("src/components/composer.tsx", "composer.tsx", "cmpsr").is_some());
        assert!(fuzzy_score("src/index.css", "index.css", "zzzz").is_none());
    }
}
