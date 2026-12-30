//! Lightweight context-aware chat title generation.
//! Strategy:
//!   1. If `mode` is `"byok:<id>"`, use that specific BYOK/local OpenAI-compatible provider.
//!   2. If `mode` is `"auto"`, prefer any enabled BYOK/local provider (zero CLI subscription quota),
//!      falling back to a short, silent, ephemeral CLI one-shot call on the session's provider.
//!   3. Returns `None` on timeout, error, or `"off"` so the caller keeps its instant fallback title.

use crate::agents::{
    app_data_dir, find_command_path, kill_process_tree, load_config, provider_bin_name,
    resolve_cmd_shim, silent_cmd, HandoffConfig,
};
use crate::byok::{load_byok_providers, ByokProvider};
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::{Duration, Instant};

const MAX_USER_CHARS: usize = 420;
const MAX_ASSISTANT_CHARS: usize = 520;
const MAX_TITLE_CHARS: usize = 56;
const CLI_TIMEOUT: Duration = Duration::from_secs(20);

pub fn truncate_chars(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let out: String = trimmed.chars().take(max_chars).collect();
    format!("{}…", out.trim_end())
}

pub fn build_title_prompt(user_msg: &str, assistant_msg: &str) -> String {
    let u = truncate_chars(user_msg, MAX_USER_CHARS);
    let a = truncate_chars(assistant_msg, MAX_ASSISTANT_CHARS);
    format!(
        "Write a concise 3 to 6 word title summarizing this conversation. Return ONLY the title text — no quotes, no trailing period, no markdown, no prefix like Title:.\n\nUser: {u}\n\nAssistant: {a}"
    )
}

pub fn clean_title(raw: &str) -> Option<String> {
    let mut candidate = String::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("```") {
            continue;
        }
        candidate = t.to_string();
        break;
    }
    if candidate.is_empty() {
        return None;
    }

    let mut s = candidate.trim().to_string();

    // Strip common model prefixes (case-insensitive)
    for prefix in ["title:", "chat title:", "summary:", "topic:"] {
        if s.len() > prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
            s = s[prefix.len()..].trim().to_string();
            break;
        }
    }

    // Strip leading bullets / markdown heading markers
    s = s
        .trim_start_matches(|c: char| matches!(c, '#' | '-' | '*' | '>' | ' '))
        .to_string();

    // Strip wrapping quotes/backticks/markdown bold/italic repeatedly
    loop {
        let trimmed = s
            .trim()
            .trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | '*' | '_' | '“' | '”' | '‘' | '’'))
            .trim()
            .to_string();
        if trimmed == s {
            break;
        }
        s = trimmed;
    }

    // Collapse internal whitespace
    s = s.split_whitespace().collect::<Vec<_>>().join(" ");

    // Strip trailing sentence punctuation
    s = s
        .trim_end_matches(|c: char| matches!(c, '.' | ':' | ';' | ',' | '!' | ' '))
        .to_string();

    if s.is_empty() {
        return None;
    }

    let lower = s.to_lowercase();
    if matches!(
        lower.as_str(),
        "new conversation" | "new chat" | "untitled" | "chat" | "conversation" | "n/a"
    ) {
        return None;
    }

    if s.chars().count() > MAX_TITLE_CHARS {
        let sliced: String = s.chars().take(MAX_TITLE_CHARS).collect();
        let word_safe = sliced
            .rfind(' ')
            .filter(|&i| i >= sliced.len() / 2)
            .map(|i| &sliced[..i])
            .unwrap_or(&sliced);
        s = format!("{}…", word_safe.trim_end());
    }

    Some(s)
}

fn generate_via_byok(provider: &ByokProvider, prompt: &str) -> Option<String> {
    let url = format!("{}/chat/completions", provider.base_url.trim_end_matches('/'));
    if url.trim().is_empty() || provider.default_model.trim().is_empty() {
        return None;
    }

    let body = json!({
        "model": provider.default_model,
        "messages": [
            {
                "role": "system",
                "content": "You generate short 3 to 6 word chat titles. Output only the title."
            },
            {
                "role": "user",
                "content": prompt
            }
        ],
        "max_tokens": 28,
        "temperature": 0.2,
        "stream": false
    });

    let payload_path = app_data_dir().join(format!("title_req_{}.json", uuid::Uuid::new_v4()));
    if let Some(parent) = payload_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&payload_path, body.to_string()).ok()?;

    let mut cmd = silent_cmd("curl.exe");
    cmd.args([
        "-sS",
        "--max-time",
        "15",
        "-X",
        "POST",
        &url,
        "-H",
        "Content-Type: application/json",
    ]);
    if !provider.api_key.trim().is_empty() {
        cmd.arg("-H")
            .arg(format!("Authorization: Bearer {}", provider.api_key.trim()));
    }
    cmd.arg("-d")
        .arg(format!("@{}", payload_path.to_string_lossy()))
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let output = cmd.output().ok();
    let _ = std::fs::remove_file(&payload_path);
    let output = output?;
    if !output.status.success() {
        return None;
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    let val: Value = serde_json::from_str(raw.trim()).ok()?;
    let text = val
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)?;
    clean_title(text)
}

fn generate_via_cli(provider: &str, cfg: &HandoffConfig, prompt: &str) -> Option<String> {
    let base_provider = provider.strip_prefix("byok:").unwrap_or(provider);
    if provider.starts_with("byok:") {
        return None;
    }

    let args: Vec<&str> = match base_provider {
        "claude" => vec!["-p", "--model", "haiku", "--no-session-persistence", prompt],
        "opencode" => vec!["run", prompt],
        "codex" => vec!["exec", "--skip-git-repo-check", prompt],
        "gemini" => vec!["-p", prompt],
        "agy" => vec!["-p", prompt],
        _ => return None,
    };

    let bin = provider_bin_name(base_provider);
    let override_path = cfg.binary_overrides.get(base_provider).map(String::as_str);
    let resolved = find_command_path(bin, override_path)?;

    let mut cmd = if let Some((runner, mut prefix_args)) = resolve_cmd_shim(&resolved) {
        let mut c = silent_cmd(&runner);
        prefix_args.extend(args.iter().copied().map(String::from));
        c.args(prefix_args);
        c
    } else {
        let mut c = silent_cmd(&resolved);
        c.args(&args);
        c
    };

    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd.spawn().ok()?;
    let pid = child.id();
    let deadline = Instant::now() + CLI_TIMEOUT;

    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_process_tree(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(_) => {
                kill_process_tree(pid);
                let _ = child.kill();
                return None;
            }
        }
    };

    if !status.success() {
        return None;
    }

    let mut buf = Vec::new();
    if let Some(mut stdout) = child.stdout.take() {
        use std::io::Read;
        let _ = stdout.read_to_end(&mut buf);
    }
    let text = String::from_utf8_lossy(&buf);
    clean_title(&text)
}

pub fn generate_session_title(
    provider: &str,
    user_message: &str,
    assistant_message: &str,
    mode: &str,
) -> Option<String> {
    if mode == "off" {
        return None;
    }
    if user_message.trim().is_empty() || assistant_message.trim().is_empty() {
        return None;
    }

    let prompt = build_title_prompt(user_message, assistant_message);
    let byok_list = load_byok_providers();

    // Explicit BYOK choice from Settings
    if let Some(target_id) = mode.strip_prefix("byok:") {
        let prov = byok_list
            .iter()
            .find(|p| p.id == target_id && p.enabled)?;
        return generate_via_byok(prov, &prompt);
    }

    // Active session itself is a BYOK provider → always prefer it
    if let Some(target_id) = provider.strip_prefix("byok:") {
        if let Some(prov) = byok_list.iter().find(|p| p.id == target_id && p.enabled) {
            if let Some(t) = generate_via_byok(prov, &prompt) {
                return Some(t);
            }
        }
    }

    // In auto mode, prefer any enabled BYOK / local provider (Ollama, Groq, OpenRouter, etc.)
    // so we avoid spending a CLI subscription request when a cheap/local model is configured.
    if mode == "auto" {
        if let Some(prov) = byok_list
            .iter()
            .find(|p| p.enabled && !p.base_url.trim().is_empty() && !p.default_model.trim().is_empty())
        {
            if let Some(t) = generate_via_byok(prov, &prompt) {
                return Some(t);
            }
        }
    }

    // Fallback: silent, ephemeral one-shot CLI call on the active provider
    let cfg = load_config();
    generate_via_cli(provider, &cfg, &prompt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_common_model_title_outputs() {
        assert_eq!(
            clean_title("\"Fix login redirect loop.\"").as_deref(),
            Some("Fix login redirect loop")
        );
        assert_eq!(
            clean_title("Title: **Refactor auth middleware**").as_deref(),
            Some("Refactor auth middleware")
        );
        assert_eq!(
            clean_title("```\nAdd auto chat titles\n```").as_deref(),
            Some("Add auto chat titles")
        );
        assert_eq!(clean_title("New conversation"), None);
        assert_eq!(clean_title("   "), None);
    }

    #[test]
    fn truncates_utf8_safely_and_caps_long_titles() {
        let s = "héllo wörld 🚀 this is a very long conversation title that definitely exceeds fifty six characters";
        let truncated = truncate_chars(s, 12);
        assert!(truncated.ends_with('…'));

        let cleaned = clean_title(s).unwrap();
        assert!(cleaned.chars().count() <= MAX_TITLE_CHARS + 1);
        assert!(cleaned.ends_with('…'));
    }

    #[test]
    fn builds_compact_prompt_with_both_turns() {
        let p = build_title_prompt("How do I fix CORS?", "Add Access-Control-Allow-Origin headers.");
        assert!(p.contains("User: How do I fix CORS?"));
        assert!(p.contains("Assistant: Add Access-Control-Allow-Origin headers."));
        assert!(p.contains("3 to 6 word title"));
    }
}
