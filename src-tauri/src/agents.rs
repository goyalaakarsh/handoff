use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as TokioCommand;
use tokio::sync::Mutex;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn silent_cmd(program: &str) -> Command {
    let mut c = Command::new(program);
    #[cfg(target_os = "windows")]
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

pub fn silent_tokio_cmd(program: &str) -> TokioCommand {
    let mut c = TokioCommand::new(program);
    #[cfg(target_os = "windows")]
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentStatus {
    pub id: String,
    pub name: String,
    pub command: String,
    pub installed: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub protocol: String,
    pub supports_images: bool,
    pub install_hint: String,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountProfile {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub email_or_user: String,
    pub plan: String,
    pub config_dir: String,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HandoffConfig {
    pub workspaces: Vec<String>,
    pub accounts: Vec<AccountProfile>,
    pub binary_overrides: HashMap<String, String>,
    pub default_provider: String,
    pub default_permission: String,
    pub default_effort: String,
}

impl Default for HandoffConfig {
    fn default() -> Self {
        let mut ws = Vec::new();
        if Path::new("E:\\Projects").exists() {
            ws.push("E:\\Projects".to_string());
        }
        Self {
            workspaces: ws,
            accounts: vec![
                AccountProfile {
                    id: "claude-default".into(),
                    provider: "claude".into(),
                    label: "Primary Claude".into(),
                    email_or_user: "Local CLI login".into(),
                    plan: "Subscription".into(),
                    config_dir: "".into(),
                    active: true,
                },
                AccountProfile {
                    id: "opencode-default".into(),
                    provider: "opencode".into(),
                    label: "Primary OpenCode".into(),
                    email_or_user: "Local CLI login".into(),
                    plan: "Multi-provider".into(),
                    config_dir: "".into(),
                    active: true,
                },
                AccountProfile {
                    id: "agy-default".into(),
                    provider: "agy".into(),
                    label: "Primary Antigravity".into(),
                    email_or_user: "Google Sign-In".into(),
                    plan: "Antigravity".into(),
                    config_dir: "".into(),
                    active: true,
                },
                AccountProfile {
                    id: "codex-default".into(),
                    provider: "codex".into(),
                    label: "Primary Codex".into(),
                    email_or_user: "OpenAI CLI login".into(),
                    plan: "ChatGPT / API".into(),
                    config_dir: "".into(),
                    active: true,
                },
            ],
            binary_overrides: HashMap::new(),
            default_provider: "claude".into(),
            default_permission: "ask".into(),
            default_effort: "medium".into(),
        }
    }
}

pub fn config_path() -> PathBuf {
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("Handoff").join("config.json")
}

pub fn load_config() -> HandoffConfig {
    let p = config_path();
    std::fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_config(cfg: &HandoffConfig) -> Result<(), String> {
    let p = config_path();
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(&p, json).map_err(|e| e.to_string())
}

fn resolve_windows_shim(path: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        let p = Path::new(path);
        if p.extension().is_none() {
            for ext in ["exe", "cmd", "bat", "ps1"] {
                let candidate = format!("{path}.{ext}");
                if Path::new(&candidate).exists() {
                    return candidate;
                }
            }
        }
    }
    path.to_string()
}

fn find_command_path(cmd: &str, override_path: Option<&str>) -> Option<String> {
    if let Some(ov) = override_path.filter(|s| !s.trim().is_empty()) {
        if Path::new(ov.trim()).exists() {
            return Some(resolve_windows_shim(ov.trim()));
        }
    }
    if let Ok(out) = silent_cmd("where.exe").arg(cmd).output() {
        if out.status.success() {
            let candidates: Vec<String> = String::from_utf8_lossy(&out.stdout)
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(String::from)
                .collect();
            if !candidates.is_empty() {
                // On Windows, prefer runnable executables/scripts over extensionless POSIX shims
                for ext in [".exe", ".cmd", ".bat", ".ps1"] {
                    if let Some(found) = candidates.iter().find(|c| c.to_lowercase().ends_with(ext)) {
                        return Some(found.clone());
                    }
                }
                return Some(resolve_windows_shim(&candidates[0]));
            }
        }
    }
    // Auto-probe common Windows install folders when CLI is not on PATH
    #[cfg(target_os = "windows")]
    {
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Ok(up) = std::env::var("USERPROFILE") {
            let u = PathBuf::from(up);
            dirs.push(u.join(".local").join("bin"));
            dirs.push(u.join(".antigravity").join("bin"));
            dirs.push(u.join(".cargo").join("bin"));
        }
        if let Ok(ad) = std::env::var("APPDATA") {
            dirs.push(PathBuf::from(ad).join("npm"));
        }
        if let Ok(la) = std::env::var("LOCALAPPDATA") {
            let l = PathBuf::from(la);
            dirs.push(l.join("Programs").join(cmd));
            dirs.push(l.join("Programs").join(cmd).join("bin"));
            dirs.push(l.join("Programs").join("antigravity").join("bin"));
        }
        dirs.push(PathBuf::from("C:\\nvm4w\\nodejs"));

        for dir in dirs {
            for ext in ["exe", "cmd", "bat", "ps1"] {
                let candidate = dir.join(format!("{cmd}.{ext}"));
                if candidate.exists() {
                    return Some(candidate.to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

fn probe_version(exe: &str) -> Option<String> {
    let mut c = if exe.to_lowercase().ends_with(".ps1") {
        let mut pc = silent_cmd("powershell");
        pc.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", exe, "--version"]);
        pc
    } else if exe.to_lowercase().ends_with(".cmd") || exe.to_lowercase().ends_with(".bat") {
        let mut cc = silent_cmd("cmd");
        cc.args(["/C", exe, "--version"]);
        cc
    } else {
        let mut ec = silent_cmd(exe);
        ec.arg("--version");
        ec
    };
    let out = c.output().ok()?;
    let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if txt.is_empty() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if err.is_empty() {
            None
        } else {
            Some(err.lines().next().unwrap_or("").to_string())
        }
    } else {
        Some(txt.lines().next().unwrap_or("").to_string())
    }
}

pub fn detect_agents(cfg: &HandoffConfig) -> Vec<AgentStatus> {
    let defs = [
        (
            "agy",
            "Antigravity",
            "agy",
            "ACP (agy acp) + stream-json",
            "irm https://antigravity.google/cli/install.ps1 | iex",
            vec![
                "Gemini Helium",
                "Gemini Hydrogen",
                "Gemini Carbon",
                "Gemini Neon",
                "Claude Opus 5.5",
                "Claude Sonnet 5.5",
            ],
        ),
        (
            "claude",
            "Claude Code",
            "claude",
            "stream-json / ACP adapter",
            "npm i -g @anthropic-ai/claude-code && claude login",
            vec!["sonnet", "opus", "fable", "haiku"],
        ),
        (
            "codex",
            "Codex CLI",
            "codex",
            "exec --json / ACP adapter",
            "npm i -g @openai/codex && codex login",
            vec!["gpt-5-codex", "gpt-5", "o3", "o4-mini"],
        ),
        (
            "opencode",
            "OpenCode",
            "opencode",
            "ACP (opencode acp) + JSON",
            "npm i -g opencode-ai && opencode",
            vec!["default"],
        ),
    ];

    defs.into_iter()
        .map(|(id, name, cmd, protocol, hint, default_models)| {
            let ov = cfg.binary_overrides.get(id).map(String::as_str);
            let resolved = find_command_path(cmd, ov);
            let version = resolved.as_deref().and_then(probe_version);
            let mut models: Vec<String> = default_models.into_iter().map(String::from).collect();
            // Dynamically query real available models from `opencode models` when installed
            if id == "opencode" {
                if let Some(exe) = resolved.as_deref() {
                    let lower = exe.to_lowercase();
                    let out = if lower.ends_with(".ps1") {
                        silent_cmd("powershell")
                            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", exe, "models"])
                            .output()
                            .ok()
                    } else if lower.ends_with(".cmd") || lower.ends_with(".bat") {
                        silent_cmd("cmd")
                            .args(["/C", exe, "models"])
                            .output()
                            .ok()
                    } else {
                        silent_cmd(exe).arg("models").output().ok()
                    };
                    if let Some(o) = out {
                        let parsed: Vec<String> = String::from_utf8_lossy(&o.stdout)
                            .lines()
                            .map(str::trim)
                            .filter(|l| !l.is_empty() && l.contains('/'))
                            .take(200)
                            .map(String::from)
                            .collect();
                        if !parsed.is_empty() {
                            models = parsed;
                        }
                    }
                }
            }
            AgentStatus {
                id: id.into(),
                name: name.into(),
                command: cmd.into(),
                installed: resolved.is_some(),
                resolved_path: resolved,
                version,
                protocol: protocol.into(),
                supports_images: true,
                install_hint: hint.into(),
                models,
            }
        })
        .collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentStreamEvent {
    pub session_id: String,
    pub kind: String, // "text" | "thought" | "tool" | "usage" | "error" | "done" | "status"
    pub content: String,
    pub tool_name: Option<String>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub duration_ms: Option<u64>,
}

#[derive(Default)]
pub struct RunningProcesses {
    pub children: Arc<Mutex<HashMap<String, tokio::process::Child>>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PromptRequest {
    pub session_id: String,
    pub provider: String,
    pub cwd: String,
    pub prompt: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission: Option<String>,
    pub config_dir: Option<String>,
    pub attachments: Vec<String>,
}

pub async fn run_agent_prompt(
    app: AppHandle,
    state: Arc<Mutex<HashMap<String, tokio::process::Child>>>,
    req: PromptRequest,
    cfg: HandoffConfig,
) -> Result<(), String> {
    let start = std::time::Instant::now();
    let sid = req.session_id.clone();

    let ov = cfg.binary_overrides.get(&req.provider).map(String::as_str);
    let exe = find_command_path(&req.provider, ov).ok_or_else(|| {
        format!(
            "CLI `{}` not found on PATH. Open Accounts & Usage to install or set a custom binary path.",
            req.provider
        )
    })?;

    // Build augmented prompt referencing attached file/image paths cleanly
    let mut full_prompt = req.prompt.clone();
    if !req.attachments.is_empty() && req.provider != "codex" && req.provider != "opencode" {
        full_prompt.push_str("\n\nAttached files:\n");
        for a in &req.attachments {
            full_prompt.push_str(&format!("- @{a}\n"));
        }
    }

    let mut args: Vec<String> = Vec::new();
    let is_ps1 = exe.to_lowercase().ends_with(".ps1");
    let is_cmd = exe.to_lowercase().ends_with(".cmd") || exe.to_lowercase().ends_with(".bat");

    match req.provider.as_str() {
        "claude" => {
            args.extend(["-p".into(), "--output-format".into(), "stream-json".into(), "--verbose".into()]);
            if let Some(m) = req.model.as_deref().filter(|s| !s.is_empty() && *s != "default") {
                args.extend(["--model".into(), m.into()]);
            }
            if let Some(ef) = req.effort.as_deref().filter(|s| !s.is_empty()) {
                args.extend(["--effort".into(), ef.into()]);
            }
            if req.permission.as_deref() == Some("full-auto") {
                args.push("--dangerously-skip-permissions".into());
            } else if req.permission.as_deref() == Some("auto-edit") {
                args.extend(["--permission-mode".into(), "acceptEdits".into()]);
            }
            args.push(full_prompt);
        }
        "opencode" => {
            args.extend(["run".into(), "--format".into(), "json".into(), "--thinking".into()]);
            if let Some(m) = req.model.as_deref().filter(|s| !s.is_empty() && *s != "default") {
                args.extend(["--model".into(), m.into()]);
            }
            if matches!(req.permission.as_deref(), Some("full-auto") | Some("auto-edit")) {
                args.push("--auto".into());
            }
            for a in &req.attachments {
                args.extend(["--file".into(), a.into()]);
            }
            args.push(full_prompt);
        }
        "agy" => {
            args.extend(["-p".into(), full_prompt, "--output-format".into(), "stream-json".into()]);
            if let Some(m) = req.model.as_deref().filter(|s| !s.is_empty() && *s != "default") {
                args.extend(["--model".into(), m.into()]);
            }
        }
        "codex" => {
            args.extend(["exec".into(), "--json".into()]);
            if let Some(m) = req.model.as_deref().filter(|s| !s.is_empty() && *s != "default") {
                args.extend(["--model".into(), m.into()]);
            }
            for a in &req.attachments {
                let lower = a.to_lowercase();
                if lower.ends_with(".png")
                    || lower.ends_with(".jpg")
                    || lower.ends_with(".jpeg")
                    || lower.ends_with(".webp")
                {
                    args.extend(["--image".into(), a.into()]);
                }
            }
            args.push(full_prompt);
        }
        _ => return Err(format!("Unsupported provider: {}", req.provider)),
    }

    let mut cmd = if is_ps1 {
        let mut c = silent_tokio_cmd("powershell");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", &exe]);
        c.args(&args);
        c
    } else if is_cmd {
        let mut c = silent_tokio_cmd("cmd");
        c.args(["/C", &exe]);
        c.args(&args);
        c
    } else {
        let mut c = silent_tokio_cmd(&exe);
        c.args(&args);
        c
    };

    cmd.current_dir(&req.cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    // Isolated multi-account config directory override when set
    if let Some(dir) = req.config_dir.as_deref().filter(|s| !s.trim().is_empty()) {
        match req.provider.as_str() {
            "claude" => {
                cmd.env("CLAUDE_CONFIG_DIR", dir.trim());
            }
            "codex" => {
                cmd.env("CODEX_HOME", dir.trim());
            }
            "opencode" => {
                cmd.env("OPENCODE_CONFIG_DIR", dir.trim());
            }
            _ => {
                cmd.env("HOME", dir.trim());
            }
        }
    }

    let _ = app.emit(
        "handoff-event",
        AgentStreamEvent {
            session_id: sid.clone(),
            kind: "status".into(),
            content: format!("Running {}…", req.provider),
            tool_name: None,
            input_tokens: None,
            output_tokens: None,
            duration_ms: None,
        },
    );

    let mut child = cmd.spawn().map_err(|e| format!("Failed to spawn {}: {e}", req.provider))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    state.lock().await.insert(sid.clone(), child);

    let app_out = app.clone();
    let sid_out = sid.clone();
    let out_task = tokio::spawn(async move {
        if let Some(out) = stdout {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                emit_parsed_line(&app_out, &sid_out, &line);
            }
        }
    });

    let app_err = app.clone();
    let sid_err = sid.clone();
    let err_task = tokio::spawn(async move {
        if let Some(err) = stderr {
            let mut lines = BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let t = line.trim();
                if t.is_empty() {
                    continue;
                }
                let _ = app_err.emit(
                    "handoff-event",
                    AgentStreamEvent {
                        session_id: sid_err.clone(),
                        kind: "error".into(),
                        content: t.to_string(),
                        tool_name: None,
                        input_tokens: None,
                        output_tokens: None,
                        duration_ms: None,
                    },
                );
            }
        }
    });

    // Wait for exit
    let mut exit_ok = true;
    loop {
        let done = {
            let mut map = state.lock().await;
            if let Some(ch) = map.get_mut(&sid) {
                match ch.try_wait() {
                    Ok(Some(st)) => {
                        exit_ok = st.success();
                        map.remove(&sid);
                        true
                    }
                    Ok(None) => false,
                    Err(_) => {
                        map.remove(&sid);
                        exit_ok = false;
                        true
                    }
                }
            } else {
                true
            }
        };
        if done {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    }

    let _ = out_task.await;
    let _ = err_task.await;

    let _ = app.emit(
        "handoff-event",
        AgentStreamEvent {
            session_id: sid,
            kind: "done".into(),
            content: if exit_ok { "Completed".into() } else { "Exited with error".into() },
            tool_name: None,
            input_tokens: None,
            output_tokens: None,
            duration_ms: Some(start.elapsed().as_millis() as u64),
        },
    );

    Ok(())
}

fn emit_parsed_line(app: &AppHandle, sid: &str, line: &str) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }

    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        let ty = v.get("type").and_then(Value::as_str).unwrap_or("");

        // Silently swallow noisy init/metadata frames (never dump giant JSON blobs!)
        if matches!(
            ty,
            "system" | "rate_limit_event" | "stream_event" | "user" | "step_start" | "step_finish"
        ) {
            // Check for auth/session errors embedded in system frames
            if let Some(err) = v.get("error").and_then(Value::as_str) {
                let lower = err.to_lowercase();
                let kind = if lower.contains("oauth") || lower.contains("authenticate") || lower.contains("login") {
                    "auth_error"
                } else {
                    "error"
                };
                let _ = app.emit(
                    "handoff-event",
                    AgentStreamEvent {
                        session_id: sid.into(),
                        kind: kind.into(),
                        content: err.into(),
                        tool_name: None,
                        input_tokens: None,
                        output_tokens: None,
                        duration_ms: None,
                    },
                );
            }
            return;
        }

        // Claude stream-json assistant text / thinking / tool_use
        if ty == "assistant" {
            if let Some(arr) = v
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(Value::as_array)
            {
                for item in arr {
                    let it = item.get("type").and_then(Value::as_str).unwrap_or("");
                    if it == "text" {
                        if let Some(t) = item.get("text").and_then(Value::as_str) {
                            let lower = t.to_lowercase();
                            let kind = if lower.contains("failed to authenticate")
                                || lower.contains("oauth session expired")
                            {
                                "auth_error"
                            } else {
                                "text"
                            };
                            let _ = app.emit(
                                "handoff-event",
                                AgentStreamEvent {
                                    session_id: sid.into(),
                                    kind: kind.into(),
                                    content: t.into(),
                                    tool_name: None,
                                    input_tokens: None,
                                    output_tokens: None,
                                    duration_ms: None,
                                },
                            );
                        }
                    } else if it == "thinking" {
                        if let Some(t) = item.get("thinking").and_then(Value::as_str) {
                            let _ = app.emit(
                                "handoff-event",
                                AgentStreamEvent {
                                    session_id: sid.into(),
                                    kind: "thought".into(),
                                    content: t.into(),
                                    tool_name: None,
                                    input_tokens: None,
                                    output_tokens: None,
                                    duration_ms: None,
                                },
                            );
                        }
                    } else if it == "tool_use" {
                        let name = item.get("name").and_then(Value::as_str).unwrap_or("tool");
                        let input = item.get("input").map(|x| x.to_string()).unwrap_or_default();
                        let _ = app.emit(
                            "handoff-event",
                            AgentStreamEvent {
                                session_id: sid.into(),
                                kind: "tool".into(),
                                content: input,
                                tool_name: Some(name.into()),
                                input_tokens: None,
                                output_tokens: None,
                                duration_ms: None,
                            },
                        );
                    }
                }
            }
            return;
        }

        // Usage / result frame
        if ty == "result" {
            let in_tok = v.get("usage").and_then(|u| u.get("input_tokens")).and_then(Value::as_u64);
            let out_tok = v.get("usage").and_then(|u| u.get("output_tokens")).and_then(Value::as_u64);
            let _ = app.emit(
                "handoff-event",
                AgentStreamEvent {
                    session_id: sid.into(),
                    kind: "usage".into(),
                    content: "".into(),
                    tool_name: None,
                    input_tokens: in_tok,
                    output_tokens: out_tok,
                    duration_ms: None,
                },
            );
            if v.get("is_error").and_then(Value::as_bool) == Some(true) {
                if let Some(res_txt) = v.get("result").and_then(Value::as_str) {
                    let lower = res_txt.to_lowercase();
                    let kind = if lower.contains("authenticate") || lower.contains("oauth") {
                        "auth_error"
                    } else {
                        "error"
                    };
                    let _ = app.emit(
                        "handoff-event",
                        AgentStreamEvent {
                            session_id: sid.into(),
                            kind: kind.into(),
                            content: res_txt.into(),
                            tool_name: None,
                            input_tokens: None,
                            output_tokens: None,
                            duration_ms: None,
                        },
                    );
                }
            }
            return;
        }

        // OpenCode / Codex / agy structured chunks
        if let Some(part) = v.get("part") {
            let pty = part.get("type").and_then(Value::as_str).unwrap_or("");
            if pty == "tool" {
                let name = part.get("tool").and_then(Value::as_str).unwrap_or("tool");
                let state_str = part.get("state").map(|s| s.to_string()).unwrap_or_default();
                let _ = app.emit(
                    "handoff-event",
                    AgentStreamEvent {
                        session_id: sid.into(),
                        kind: "tool".into(),
                        content: state_str,
                        tool_name: Some(name.into()),
                        input_tokens: None,
                        output_tokens: None,
                        duration_ms: None,
                    },
                );
                return;
            }
            if let Some(txt) = part.get("text").and_then(Value::as_str) {
                if !txt.is_empty() {
                    let kind = if pty.contains("reason") || pty.contains("thought") {
                        "thought"
                    } else {
                        "text"
                    };
                    let _ = app.emit(
                        "handoff-event",
                        AgentStreamEvent {
                            session_id: sid.into(),
                            kind: kind.into(),
                            content: txt.into(),
                            tool_name: None,
                            input_tokens: None,
                            output_tokens: None,
                            duration_ms: None,
                        },
                    );
                }
                return;
            }
        }

        if let Some(txt) = v.get("text").or_else(|| v.get("content")).and_then(Value::as_str) {
            if !txt.is_empty() {
                let kind = if ty.contains("thought") || ty.contains("reason") {
                    "thought"
                } else {
                    "text"
                };
                let _ = app.emit(
                    "handoff-event",
                    AgentStreamEvent {
                        session_id: sid.into(),
                        kind: kind.into(),
                        content: txt.into(),
                        tool_name: None,
                        input_tokens: None,
                        output_tokens: None,
                        duration_ms: None,
                    },
                );
            }
            return;
        }

        // Unknown JSON frame — drop silently so raw JSON never pollutes chat!
        return;
    }

    // Plain-text fallback
    let lower = trimmed.to_lowercase();
    let kind = if lower.contains("failed to authenticate") || lower.contains("oauth session expired") {
        "auth_error"
    } else {
        "text"
    };
    let _ = app.emit(
        "handoff-event",
        AgentStreamEvent {
            session_id: sid.into(),
            kind: kind.into(),
            content: if kind == "auth_error" {
                trimmed.to_string()
            } else {
                format!("{trimmed}\n")
            },
            tool_name: None,
            input_tokens: None,
            output_tokens: None,
            duration_ms: None,
        },
    );
}

pub fn launch_login(provider: &str) -> Result<(), String> {
    let script = match provider {
        "claude" => "claude login",
        "codex" => "codex login",
        "opencode" => "opencode auth login",
        "agy" => "agy",
        _ => return Err(format!("Unknown provider: {provider}")),
    };
    Command::new("powershell")
        .args(["-NoExit", "-Command", script])
        .spawn()
        .map_err(|e| format!("Failed to open login terminal: {e}"))?;
    Ok(())
}

pub fn install_agent(provider: &str) -> Result<(), String> {
    let script = match provider {
        "claude" => "Write-Host 'Installing Claude Code CLI...' -ForegroundColor Green; npm i -g @anthropic-ai/claude-code; if ($LASTEXITCODE -eq 0) { Write-Host 'Installed! Starting login...' -ForegroundColor Green; claude login } else { Write-Host 'Install failed.' -ForegroundColor Red }",
        "codex" => "Write-Host 'Installing OpenAI Codex CLI...' -ForegroundColor Green; npm i -g @openai/codex; if ($LASTEXITCODE -eq 0) { Write-Host 'Installed! Starting login...' -ForegroundColor Green; codex login } else { Write-Host 'Install failed.' -ForegroundColor Red }",
        "opencode" => "Write-Host 'Installing OpenCode CLI...' -ForegroundColor Green; npm i -g opencode-ai; if ($LASTEXITCODE -eq 0) { Write-Host 'Installed! Starting login...' -ForegroundColor Green; opencode auth login } else { Write-Host 'Install failed.' -ForegroundColor Red }",
        "agy" => "Write-Host 'Installing Antigravity CLI (agy)...' -ForegroundColor Green; irm https://antigravity.google/cli/install.ps1 | iex; if ($LASTEXITCODE -eq 0) { Write-Host 'Installed! Click Re-detect in Handoff or run agy to sign in.' -ForegroundColor Green } else { Write-Host 'Install finished. Click Re-detect in Handoff.' -ForegroundColor Cyan }",
        _ => return Err(format!("Unknown provider: {provider}")),
    };
    Command::new("powershell")
        .args(["-NoExit", "-Command", script])
        .spawn()
        .map_err(|e| format!("Failed to launch installer: {e}"))?;
    Ok(())
}

pub fn git_changed_files(cwd: &str) -> Vec<String> {
    let out = silent_cmd("git")
        .args(["status", "--porcelain"])
        .current_dir(cwd)
        .output();
    match out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout)
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(String::from)
            .collect(),
        _ => Vec::new(),
    }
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
        .args([
            "worktree",
            "add",
            "-b",
            &clean,
            &wt_dir.to_string_lossy(),
        ])
        .current_dir(repo_path)
        .output()
        .map_err(|e| format!("git worktree add: {e}"))?;
    if out.status.success() {
        Ok(wt_dir.to_string_lossy().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn open_target(target: &str, kind: &str) -> Result<(), String> {
    match kind {
        "pushpull" => {
            let pp = Path::new("E:\\Projects\\built-apps\\PushPull.exe");
            if pp.exists() {
                silent_cmd(&pp.to_string_lossy())
                    .spawn()
                    .map_err(|e| e.to_string())?;
                Ok(())
            } else {
                Err("PushPull.exe not found at E:\\Projects\\built-apps\\PushPull.exe".into())
            }
        }
        "explorer" => {
            silent_cmd("explorer")
                .arg(target)
                .spawn()
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        "terminal" => {
            silent_cmd("powershell")
                .args(["-NoExit", "-Command", &format!("Set-Location '{}'", target.replace('\'', "''"))])
                .spawn()
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        "browser" => {
            silent_cmd("rundll32")
                .args(["url.dll,FileProtocolHandler", target])
                .spawn()
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        _ => Err(format!("Unknown open kind: {kind}")),
    }
}
