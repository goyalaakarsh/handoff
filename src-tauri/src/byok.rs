//! Zero-CLI OpenAI-compatible BYOK / Local (Ollama, LM Studio, OpenRouter, Groq, DeepSeek) runner.
//! Uses Windows built-in `curl.exe` with `CREATE_NO_WINDOW` (0 extra HTTP crates, tiny binary).

use crate::agents::{app_data_dir, silent_cmd, AgentStreamEvent};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ByokProvider {
    pub id: String,
    pub label: String,
    pub base_url: String, // e.g. "https://api.openai.com/v1" or "http://localhost:11434/v1"
    pub api_key: String,
    pub default_model: String,
    pub enabled: bool,
}

pub fn byok_path() -> PathBuf {
    app_data_dir().join("byok.json")
}

#[cfg(target_os = "windows")]
fn protect_secret(plain: &str) -> String {
    let trimmed = plain.trim();
    if trimmed.is_empty() || trimmed.starts_with("dpapi:") {
        return trimmed.to_string();
    }
    let escaped = trimmed.replace('\'', "''");
    let script = format!(
        "Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes('{escaped}'); $e=[Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'); [Convert]::ToBase64String($e)"
    );
    match silent_cmd("powershell")
        .args(["-NoProfile", "-Command", &script])
        .output()
    {
        Ok(o) if o.status.success() => {
            let b64 = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if b64.is_empty() {
                trimmed.to_string()
            } else {
                format!("dpapi:{b64}")
            }
        }
        _ => trimmed.to_string(),
    }
}

#[cfg(not(target_os = "windows"))]
fn protect_secret(plain: &str) -> String {
    plain.trim().to_string()
}

#[cfg(target_os = "windows")]
fn unprotect_secret(stored: &str) -> String {
    let trimmed = stored.trim();
    let Some(b64) = trimmed.strip_prefix("dpapi:") else {
        return trimmed.to_string();
    };
    let escaped = b64.replace('\'', "''");
    let script = format!(
        "Add-Type -AssemblyName System.Security; $e=[Convert]::FromBase64String('{escaped}'); $b=[Security.Cryptography.ProtectedData]::Unprotect($e,$null,'CurrentUser'); [Text.Encoding]::UTF8.GetString($b)"
    );
    match silent_cmd("powershell")
        .args(["-NoProfile", "-Command", &script])
        .output()
    {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_string(),
        _ => String::new(),
    }
}

#[cfg(not(target_os = "windows"))]
fn unprotect_secret(stored: &str) -> String {
    stored.trim().to_string()
}

pub fn load_byok_providers() -> Vec<ByokProvider> {
    let p = byok_path();
    let mut list: Vec<ByokProvider> = std::fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    for item in &mut list {
        item.api_key = unprotect_secret(&item.api_key);
    }
    list
}

pub fn save_byok_providers(list: &[ByokProvider]) -> Result<(), String> {
    let p = byok_path();
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let encrypted: Vec<ByokProvider> = list
        .iter()
        .map(|item| {
            let mut copy = item.clone();
            copy.api_key = protect_secret(&copy.api_key);
            copy
        })
        .collect();
    let json = serde_json::to_string_pretty(&encrypted).map_err(|e| e.to_string())?;
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    if std::fs::rename(&tmp, &p).is_err() {
        let _ = std::fs::remove_file(&p);
        std::fs::rename(&tmp, &p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ByokMessage {
    pub role: String,
    pub content: String,
}

pub fn run_byok_prompt(
    app: &AppHandle,
    session_id: &str,
    provider: &ByokProvider,
    model: &str,
    prompt: &str,
    history: &[ByokMessage],
) -> Result<(), String> {
    let start = std::time::Instant::now();
    let url = format!("{}/chat/completions", provider.base_url.trim_end_matches('/'));
    let chosen_model = if model.trim().is_empty() || model == "default" {
        &provider.default_model
    } else {
        model
    };
    let mut msgs: Vec<Value> = history
        .iter()
        .filter(|m| !m.content.trim().is_empty())
        .map(|m| {
            json!({
                "role": if m.role == "assistant" { "assistant" } else { "user" },
                "content": m.content
            })
        })
        .collect();
    if msgs.is_empty() || msgs.last().and_then(|v| v.get("content")).and_then(Value::as_str) != Some(prompt) {
        msgs.push(json!({ "role": "user", "content": prompt }));
    }
    let body = json!({
        "model": chosen_model,
        "messages": msgs,
        "stream": false
    });
    let payload_path = app_data_dir().join(format!("byok_req_{}.json", uuid::Uuid::new_v4()));
    if let Some(parent) = payload_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&payload_path, body.to_string()).map_err(|e| e.to_string())?;

    let mut cmd = silent_cmd("curl.exe");
    cmd.args([
        "-sS",
        "--max-time",
        "120",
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
        .arg(format!("@{}", payload_path.to_string_lossy()));

    let out = cmd.output();
    let _ = std::fs::remove_file(&payload_path);

    let out = out.map_err(|e| format!("curl.exe failed: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("BYOK request failed: {}", stderr.trim()));
    }

    let val: Value = serde_json::from_str(stdout.trim())
        .map_err(|e| format!("Invalid JSON response: {e}"))?;
    if let Some(err_msg) = val
        .get("error")
        .and_then(|e| e.get("message").or(Some(e)))
        .and_then(Value::as_str)
    {
        let mut ev = AgentStreamEvent {
            session_id: session_id.into(),
            kind: if err_msg.to_lowercase().contains("rate limit")
                || err_msg.to_lowercase().contains("quota")
            {
                "quota_error".into()
            } else {
                "error".into()
            },
            content: err_msg.to_string(),
            tool_name: None,
            input_tokens: None,
            output_tokens: None,
            cached_tokens: None,
            thinking_tokens: None,
            usage_is_cumulative: None,
            duration_ms: None,
            provider_session_id: None,
        };
        let _ = app.emit("handoff-event", ev.clone());
        ev.kind = "done".into();
        ev.content = "Exited with error".into();
        ev.duration_ms = Some(start.elapsed().as_millis() as u64);
        let _ = app.emit("handoff-event", ev);
        return Ok(());
    }

    let text = val
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    if !text.is_empty() {
        let _ = app.emit(
            "handoff-event",
            AgentStreamEvent {
                session_id: session_id.into(),
                kind: "text".into(),
                content: text,
                tool_name: None,
                input_tokens: None,
                output_tokens: None,
                cached_tokens: None,
                thinking_tokens: None,
                usage_is_cumulative: None,
                duration_ms: None,
                provider_session_id: None,
            },
        );
    }

    if let Some(u) = val.get("usage") {
        let _ = app.emit(
            "handoff-event",
            AgentStreamEvent {
                session_id: session_id.into(),
                kind: "usage".into(),
                content: String::new(),
                tool_name: None,
                input_tokens: u.get("prompt_tokens").and_then(Value::as_u64),
                output_tokens: u.get("completion_tokens").and_then(Value::as_u64),
                cached_tokens: None,
                thinking_tokens: None,
                usage_is_cumulative: Some(false),
                duration_ms: None,
                provider_session_id: None,
            },
        );
    }

    let _ = app.emit(
        "handoff-event",
        AgentStreamEvent {
            session_id: session_id.into(),
            kind: "done".into(),
            content: "Completed".into(),
            tool_name: None,
            input_tokens: None,
            output_tokens: None,
            cached_tokens: None,
            thinking_tokens: None,
            usage_is_cumulative: None,
            duration_ms: Some(start.elapsed().as_millis() as u64),
            provider_session_id: None,
        },
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_byok_provider_json() {
        let p = ByokProvider {
            id: "ollama".into(),
            label: "Ollama Local".into(),
            base_url: "http://localhost:11434/v1".into(),
            api_key: "".into(),
            default_model: "qwen2.5-coder:7b".into(),
            enabled: true,
        };
        let raw = serde_json::to_string(&p).unwrap();
        let parsed: ByokProvider = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed.base_url, "http://localhost:11434/v1");
        assert_eq!(parsed.default_model, "qwen2.5-coder:7b");
    }
}
