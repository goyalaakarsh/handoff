use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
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
    pub capabilities: crate::capabilities::ProviderCapabilities,
    pub install_hint: String,
    pub models: Vec<String>,
    #[serde(default)]
    pub model_efforts: HashMap<String, Vec<String>>,
}

static AGY_MODEL_VARIANTS: std::sync::OnceLock<
    std::sync::RwLock<HashMap<String, HashMap<String, String>>>,
> = std::sync::OnceLock::new();

fn agy_variants_cache() -> &'static std::sync::RwLock<HashMap<String, HashMap<String, String>>> {
    AGY_MODEL_VARIANTS.get_or_init(|| std::sync::RwLock::new(HashMap::new()))
}

fn record_agy_model_variants(map: HashMap<String, HashMap<String, String>>) {
    if let Ok(mut guard) = agy_variants_cache().write() {
        *guard = map;
    }
}

/// Exact lookup of the discovered `agy models` CLI/ACP model ID for `(base_model, effort)`.
/// Falls back to `medium` (or the first discovered variant) only if the requested effort isn't
/// offered by that model, never inventing a nonexistent slug.
pub fn lookup_agy_variant_id(model: &str, effort: &str) -> Option<String> {
    let guard = agy_variants_cache().read().ok()?;
    let lower = model.trim().to_lowercase();
    let variants = guard
        .iter()
        .find(|(k, _)| k.to_lowercase() == lower)
        .map(|(_, v)| v)?;
    let key = normalize_effort_key(effort);
    if let Some(id) = variants.get(&key) {
        return Some(id.clone());
    }
    if let Some(id) = variants.get("") {
        return Some(id.clone());
    }
    if let Some(id) = variants.get("medium") {
        return Some(id.clone());
    }
    let mut keys: Vec<&String> = variants.keys().collect();
    keys.sort_by_key(|k| effort_sort_rank(k));
    keys.first().and_then(|k| variants.get(*k).cloned())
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

pub fn app_data_dir() -> PathBuf {
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("Handoff")
}

pub fn config_path() -> PathBuf {
    app_data_dir().join("config.json")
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
    let tmp = p.with_extension("json.tmp");
    let bak = p.with_extension("json.bak");
    std::fs::write(&tmp, &json).map_err(|e| e.to_string())?;
    if p.exists() {
        let _ = std::fs::copy(&p, &bak);
    }
    if std::fs::rename(&tmp, &p).is_err() {
        // Fallback when AV/indexer briefly holds handle on Windows
        let _ = std::fs::remove_file(&p);
        std::fs::rename(&tmp, &p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Kill a process and all its descendant subprocesses on Windows (`taskkill /T /F /PID`).
pub fn kill_process_tree(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = silent_cmd("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = silent_cmd("kill").args(["-9", &pid.to_string()]).output();
    }
}

/// On Windows, npm creates `.cmd` wrappers pointing to a `.js` entry script or real `.exe`.
/// Resolving the wrapper directly avoids `cmd.exe`'s 8,191-char limit and metacharacter corruption.
pub fn resolve_cmd_shim(exe: &str) -> Option<(String, Vec<String>)> {
    let lower = exe.to_lowercase();
    if !lower.ends_with(".cmd") && !lower.ends_with(".bat") {
        return None;
    }
    let p = Path::new(exe);
    let dir = p.parent()?;
    let raw = std::fs::read_to_string(p).ok()?;

    // Pattern 1: npm shim `"%dp0%\node_modules\pkg\bin\entry.js" %*`
    for line in raw.lines() {
        let t = line.trim();
        if !t.contains("%dp0%") || t.starts_with('@') || t.to_lowercase().starts_with("if ") {
            continue;
        }
        // Extract quoted target ending in .js / .mjs / .cjs / .exe
        let parts: Vec<&str> = t.split('"').collect();
        for part in parts {
            if part.contains("%dp0%") {
                let rel = part
                    .replace("%dp0%\\", "")
                    .replace("%dp0%/", "")
                    .replace("%dp0%", "");
                let candidate = dir.join(rel.trim());
                let clower = candidate.to_string_lossy().to_lowercase();
                if candidate.is_file() {
                    if clower.ends_with(".exe") {
                        return Some((candidate.to_string_lossy().to_string(), Vec::new()));
                    }
                    if clower.ends_with(".js") || clower.ends_with(".mjs") || clower.ends_with(".cjs") {
                        let node = find_command_path("node", None).unwrap_or_else(|| "node".into());
                        return Some((node, vec![candidate.to_string_lossy().to_string()]));
                    }
                }
            }
        }
    }
    None
}

pub fn provider_bin_name(provider: &str) -> &str {
    match provider {
        "cursor" => "cursor-agent",
        "kiro" => "kiro-cli",
        other => other,
    }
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

pub fn find_command_path(cmd: &str, override_path: Option<&str>) -> Option<String> {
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
                for ext in [".exe", ".cmd", ".bat", ".ps1"] {
                    if let Some(found) = candidates.iter().find(|c| c.to_lowercase().ends_with(ext)) {
                        return Some(found.clone());
                    }
                }
                return Some(resolve_windows_shim(&candidates[0]));
            }
        }
    }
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

            // Codex Desktop bundles codex.exe under %LOCALAPPDATA%\OpenAI\Codex\bin\<hash>\codex.exe
            if cmd == "codex" {
                let codex_bin = l.join("OpenAI").join("Codex").join("bin");
                if let Ok(entries) = std::fs::read_dir(&codex_bin) {
                    let mut found: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
                    for entry in entries.flatten() {
                        let p = entry.path();
                        let direct = if p.is_dir() { p.join("codex.exe") } else { p.clone() };
                        if direct.is_file()
                            && direct
                                .file_name()
                                .and_then(|n| n.to_str())
                                .map(|n| n.eq_ignore_ascii_case("codex.exe"))
                                .unwrap_or(false)
                        {
                            let mtime = std::fs::metadata(&direct)
                                .and_then(|m| m.modified())
                                .unwrap_or(std::time::UNIX_EPOCH);
                            found.push((mtime, direct));
                        }
                    }
                    found.sort_by(|a, b| b.0.cmp(&a.0));
                    if let Some((_, best)) = found.into_iter().next() {
                        return Some(best.to_string_lossy().to_string());
                    }
                }
            }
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

pub(super) fn build_cli_cmd(exe: &str, args: &[&str]) -> Command {
    let lower = exe.to_lowercase();
    if lower.ends_with(".ps1") {
        let mut c = silent_cmd("powershell");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", exe]);
        c.args(args);
        c
    } else if lower.ends_with(".cmd") || lower.ends_with(".bat") {
        if let Some((real_prog, prefix_args)) = resolve_cmd_shim(exe) {
            let mut c = silent_cmd(&real_prog);
            c.args(&prefix_args);
            c.args(args);
            c
        } else {
            let mut c = silent_cmd("cmd");
            c.args(["/C", exe]);
            c.args(args);
            c
        }
    } else {
        let mut c = silent_cmd(exe);
        c.args(args);
        c
    }
}

fn probe_version(exe: &str) -> Option<String> {
    let out = build_cli_cmd(exe, &["--version"]).output().ok()?;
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
            vec!["Gemini Helium", "Gemini Hydrogen"],
        ),
        (
            "claude",
            "Claude Code",
            "claude",
            "stream-json + --resume",
            "npm i -g @anthropic-ai/claude-code && claude auth login",
            vec!["sonnet", "opus", "haiku"],
        ),
        (
            "codex",
            "Codex CLI",
            "codex",
            "exec --json + resume",
            "npm i -g @openai/codex && codex login",
            vec!["default", "gpt-5.3-codex", "gpt-5.2-codex", "gpt-5.1-codex", "gpt-5"],
        ),
        (
            "opencode",
            "OpenCode",
            "opencode",
            "run --format json + --session",
            "npm i -g opencode-ai && opencode auth login",
            vec!["default"],
        ),
        (
            "gemini",
            "Gemini CLI",
            "gemini",
            "headless json + --resume",
            "npm i -g @google/gemini-cli && gemini",
            vec!["gemini-2.5-pro", "gemini-2.5-flash"],
        ),
        (
            "aider",
            "Aider",
            "aider",
            "--message headless + --yes-always",
            "pip install aider-install && aider-install",
            vec!["default", "sonnet", "gpt-5", "deepseek"],
        ),
        (
            "cursor",
            "Cursor",
            "cursor-agent",
            "-p --output-format stream-json",
            "irm 'https://cursor.com/install?win32=true' | iex",
            vec!["default", "sonnet-4.5", "composer-2.5-fast"],
        ),
        (
            "copilot",
            "GitHub Copilot",
            "copilot",
            "copilot -p headless",
            "npm i -g @github/copilot && copilot",
            vec!["default"],
        ),
        (
            "kiro",
            "Kiro",
            "kiro-cli",
            "chat --no-interactive + ACP",
            "irm https://kiro.dev/install.ps1 | iex",
            vec!["default"],
        ),
    ];

    std::thread::scope(|scope| {
        let handles: Vec<_> = defs
            .into_iter()
            .map(|(id, name, cmd, protocol, hint, default_models)| {
                scope.spawn(move || {
                    let ov = cfg.binary_overrides.get(id).map(String::as_str);
                    let resolved = find_command_path(cmd, ov).or_else(|| {
                        if id == "cursor" {
                            find_command_path("agent", None)
                        } else {
                            None
                        }
                    });
                    let version = resolved.as_deref().and_then(probe_version);
                    // Windows ships a stub `copilot` shim that prints "was not found" when @github/copilot isn't installed
                    let is_stub = id == "copilot"
                        && version
                            .as_deref()
                            .map(|v| {
                                let l = v.to_lowercase();
                                l.contains("was not found") || l.contains("install-copilot-cli")
                            })
                            .unwrap_or(false);
                    let installed = resolved.is_some() && !is_stub;
                    let mut models: Vec<String> = default_models.into_iter().map(String::from).collect();
                    let mut model_efforts: HashMap<String, Vec<String>> = HashMap::new();
                    if id == "opencode" {
                        if let Some(exe) = resolved.as_deref() {
                            if let Ok(o) = build_cli_cmd(exe, &["models"]).output() {
                                let parsed: Vec<String> = String::from_utf8_lossy(&o.stdout)
                                    .lines()
                                    .map(str::trim)
                                    .filter(|l| !l.is_empty() && l.contains('/'))
                                    .map(String::from)
                                    .collect();
                                if !parsed.is_empty() {
                                    models = parsed;
                                }
                            }
                        }
                    } else if id == "agy" {
                        if let Some(exe) = resolved.as_deref() {
                            if let Ok(o) = build_cli_cmd(exe, &["models"]).output() {
                                if o.status.success() {
                                    let (discovered, efforts_map, ids_map) =
                                        parse_agy_models_tsv_detailed(&String::from_utf8_lossy(&o.stdout));
                                    if !discovered.is_empty() {
                                        models = discovered;
                                        model_efforts = efforts_map;
                                        record_agy_model_variants(ids_map);
                                    }
                                }
                            }
                        }
                    } else if id == "claude" {
                        let claude_efforts = vec![
                            "low".into(),
                            "medium".into(),
                            "high".into(),
                            "xhigh".into(),
                            "max".into(),
                        ];
                        for m in &models {
                            model_efforts.insert(m.clone(), claude_efforts.clone());
                        }
                    }
                    let caps = crate::capabilities::capabilities_for(id);
                    AgentStatus {
                        id: id.into(),
                        name: name.into(),
                        command: cmd.into(),
                        installed,
                        resolved_path: if installed { resolved } else { None },
                        version: if installed { version } else { None },
                        protocol: protocol.into(),
                        supports_images: caps.supports_images,
                        capabilities: caps,
                        install_hint: hint.into(),
                        models,
                        model_efforts,
                    }
                })
            })
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentStreamEvent {
    pub session_id: String,
    pub kind: String, // "text" | "thought" | "tool" | "tool_update" | "usage" | "error" | "auth_error" | "done" | "status" | "session" | "mode"
    pub content: String,
    pub tool_name: Option<String>,
    pub tool_id: Option<String>,
    pub tool_status: Option<String>,
    pub exit_code: Option<i32>,
    pub diff: Option<String>,
    pub is_subagent: Option<bool>,
    pub subagent_role: Option<String>,
    pub runtime_mode: Option<String>,
    pub runtime_note: Option<String>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_tokens: Option<u64>,
    pub thinking_tokens: Option<u64>,
    pub usage_is_cumulative: Option<bool>,
    pub duration_ms: Option<u64>,
    pub provider_session_id: Option<String>,
}

impl AgentStreamEvent {
    pub fn simple(session_id: impl Into<String>, kind: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            kind: kind.into(),
            content: content.into(),
            tool_name: None,
            tool_id: None,
            tool_status: None,
            exit_code: None,
            diff: None,
            is_subagent: None,
            subagent_role: None,
            runtime_mode: None,
            runtime_note: None,
            input_tokens: None,
            output_tokens: None,
            cached_tokens: None,
            thinking_tokens: None,
            usage_is_cumulative: None,
            duration_ms: None,
            provider_session_id: None,
        }
    }
}

pub struct RunningSession {
    pub child: tokio::process::Child,
    pub pid: Option<u32>,
    pub cancelled: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuestionItem {
    pub question: String,
    pub options: Vec<String>,
    #[serde(default)]
    pub is_multi_select: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuestionPromptEvent {
    pub session_id: String,
    pub request_id: String,
    pub question: String,
    pub options: Vec<String>,
    #[serde(default)]
    pub questions: Vec<QuestionItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermissionPromptEvent {
    pub session_id: String,
    pub request_id: String,
    pub description: String,
    pub tool_kind: Option<String>,
    pub raw_input: Option<String>,
    pub risk_level: Option<String>,
    pub risk_reason: Option<String>,
    pub options: Option<Vec<crate::acp::AcpPermissionOption>>,
}

#[derive(Default)]
pub struct AcpPermissionBus {
    pub waiters: Arc<Mutex<HashMap<String, tokio::sync::oneshot::Sender<String>>>>,
}

/// Spawn a live bidirectional ACP session (`agy acp`, `opencode acp`, `kiro-cli`)
/// with interactive `handoff-permission` approval round-trips over stdin/stdout.
pub async fn run_acp_prompt_live(
    app: AppHandle,
    perm_bus: Arc<Mutex<HashMap<String, tokio::sync::oneshot::Sender<String>>>>,
    exe: &str,
    sid: &str,
    cwd: &str,
    prompt: &str,
    cancelled: Arc<AtomicBool>,
) -> Result<(), String> {
    use crate::acp::{
        build_cancel_notification, build_initialize_request, build_permission_response,
        build_prompt_request, build_session_new_request, parse_acp_line, AcpUpdate,
    };
    use tokio::io::AsyncWriteExt;

    let mut child = silent_tokio_cmd(exe)
        .arg("acp")
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn ACP server: {e}"))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "ACP stdin unavailable".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "ACP stdout unavailable".to_string())?;
    let mut lines = BufReader::new(stdout).lines();

    stdin
        .write_all(build_initialize_request(1).as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stdin
        .write_all(build_session_new_request(2, cwd).as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stdin.flush().await.map_err(|e| e.to_string())?;

    let mut acp_sid = String::new();
    let start = std::time::Instant::now();

    while let Ok(Some(line)) = lines.next_line().await {
        if cancelled.load(Ordering::SeqCst) {
            if !acp_sid.is_empty() {
                let _ = stdin
                    .write_all(build_cancel_notification(&acp_sid).as_bytes())
                    .await;
                let _ = stdin.flush().await;
            }
            if let Some(pid) = child.id() {
                kill_process_tree(pid);
            }
            let _ = app.emit(
                "handoff-event",
                AgentStreamEvent::simple(sid, "cancelled", "Stopped by user"),
            );
            return Ok(());
        }
        match parse_acp_line(&line) {
            AcpUpdate::SessionId(new_sid) => {
                acp_sid = new_sid.clone();
                let mut ev = AgentStreamEvent::simple(sid, "session", "");
                ev.provider_session_id = Some(new_sid);
                let _ = app.emit("handoff-event", ev);
                stdin
                    .write_all(build_prompt_request(3, &acp_sid, prompt).as_bytes())
                    .await
                    .map_err(|e| e.to_string())?;
                stdin.flush().await.map_err(|e| e.to_string())?;
            }
            AcpUpdate::Text(t) => {
                let _ = app.emit("handoff-event", AgentStreamEvent::simple(sid, "text", t));
            }
            AcpUpdate::Thought(th) => {
                let _ = app.emit("handoff-event", AgentStreamEvent::simple(sid, "thought", th));
            }
            AcpUpdate::ToolCall { name, input, .. } => {
                let mut ev = AgentStreamEvent::simple(sid, "tool", input);
                ev.tool_name = Some(name);
                let _ = app.emit("handoff-event", ev);
            }
            AcpUpdate::PermissionRequest { id, description, .. } => {
                let req_key = format!("{sid}-{}", uuid::Uuid::new_v4());
                let (tx, rx) = tokio::sync::oneshot::channel();
                perm_bus.lock().await.insert(req_key.clone(), tx);
                        let _ = app.emit(
                            "handoff-permission",
                            PermissionPromptEvent {
                                session_id: sid.to_string(),
                                request_id: req_key,
                                description,
                                tool_kind: None,
                                raw_input: None,
                                risk_level: None,
                                risk_reason: None,
                                options: None,
                            },
                        );
                let choice = rx.await.unwrap_or_else(|_| "reject_once".to_string());
                let _ = stdin
                    .write_all(build_permission_response(&id, &choice).as_bytes())
                    .await;
                let _ = stdin.flush().await;
            }
            AcpUpdate::Done { .. } => {
                let mut ev = AgentStreamEvent::simple(sid, "done", "Completed");
                ev.duration_ms = Some(start.elapsed().as_millis() as u64);
                let _ = app.emit("handoff-event", ev);
                break;
            }
            _ => {}
        }
    }
    let _ = child.kill().await;
    Ok(())
}
#[derive(Default)]
pub struct RunningProcesses {
    pub children: Arc<Mutex<HashMap<String, RunningSession>>>,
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
    pub resume_session_id: Option<String>,
    pub attachments: Vec<String>,
}

/// Defense-in-depth guard: never pass one provider's session ID to a different CLI.

pub async fn run_agent_prompt(
    app: AppHandle,
    state: Arc<Mutex<HashMap<String, RunningSession>>>,
    req: PromptRequest,
    cfg: HandoffConfig,
) -> Result<(), String> {
    let start = std::time::Instant::now();
    let sid = req.session_id.clone();

    let ov = cfg.binary_overrides.get(&req.provider).map(String::as_str);
    let bin_name = provider_bin_name(&req.provider);
    let exe = find_command_path(bin_name, ov)
        .or_else(|| {
            if req.provider == "cursor" {
                find_command_path("agent", None)
            } else {
                None
            }
        })
        .ok_or_else(|| {
            format!(
                "CLI `{}` not found on PATH. Open Accounts to install or set a custom binary path.",
                req.provider
            )
        })?;

    let mut full_prompt = req.prompt.clone();
    // Codex accepts --image for images; append non-image attachments so they are never silently dropped
    let mut non_image_codex_files: Vec<&String> = Vec::new();
    if req.provider == "codex" {
        for a in &req.attachments {
            let lower = a.to_lowercase();
            let is_img = lower.ends_with(".png")
                || lower.ends_with(".jpg")
                || lower.ends_with(".jpeg")
                || lower.ends_with(".webp");
            if !is_img {
                non_image_codex_files.push(a);
            }
        }
    }
    if !req.attachments.is_empty() && req.provider != "opencode" {
        let to_append: Vec<&String> = if req.provider == "codex" {
            non_image_codex_files
        } else {
            req.attachments.iter().collect()
        };
        if !to_append.is_empty() {
            full_prompt.push_str("\n\nAttached files:\n");
            for a in to_append {
                full_prompt.push_str(&format!("- @{a}\n"));
            }
        }
    }

    let resume_id = compatible_resume_id(&req.provider, req.resume_session_id.as_deref());

    let mut args: Vec<String> = Vec::new();
    let is_ps1 = exe.to_lowercase().ends_with(".ps1");
    let is_cmd = exe.to_lowercase().ends_with(".cmd") || exe.to_lowercase().ends_with(".bat");

    match req.provider.as_str() {
        "claude" => {
            args.extend([
                "-p".into(),
                "--output-format".into(),
                "stream-json".into(),
                "--verbose".into(),
            ]);
            if let Some(rid) = resume_id {
                args.extend(["--resume".into(), rid.into()]);
            }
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
            if let Some(rid) = resume_id {
                args.extend(["--session".into(), rid.into()]);
            }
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
            args.extend([
                "-p".into(),
                full_prompt,
                "--output-format".into(),
                "stream-json".into(),
            ]);
            if let Some(rid) = resume_id {
                args.extend(["--conversation".into(), rid.into()]);
            }
            if let Some(m) = req.model.as_deref().filter(|s| !s.is_empty() && *s != "default") {
                // `agy` encodes effort in the model slug/name (NOT via `--effort`).
                // Prefer the exact ID discovered by `agy models`.
                let req_eff = req.effort.as_deref().unwrap_or("medium");
                let model_arg = if let Some(exact_id) = lookup_agy_variant_id(m, req_eff) {
                    exact_id
                } else if m.contains('(') || (!m.contains(' ') && m.contains('-')) {
                    m.to_string()
                } else if m.starts_with("Gemini ") {
                    let eff_label = match normalize_effort_key(req_eff).as_str() {
                        "minimal" => "Minimal",
                        "low" => "Low",
                        "high" => "High",
                        "xhigh" | "max" => "XHigh",
                        _ => "Medium",
                    };
                    format!("{m} ({eff_label})")
                } else {
                    m.to_string()
                };
                args.extend(["--model".into(), model_arg]);
            }
            match req.permission.as_deref() {
                Some("full-auto") => args.push("--dangerously-skip-permissions".into()),
                Some("auto-edit") => args.extend(["--mode".into(), "accept-edits".into()]),
                _ => {}
            }
        }
        "codex" => {
            args.push("exec".into());
            if let Some(rid) = resume_id {
                args.extend(["resume".into(), rid.into()]);
            }
            args.extend(["--json".into(), "--skip-git-repo-check".into()]);
            match req.permission.as_deref() {
                Some("full-auto") => args.push("--dangerously-bypass-approvals-and-sandbox".into()),
                Some("auto-edit") => args.push("--full-auto".into()),
                _ => {}
            }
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
        "gemini" => {
            args.extend(["-p".into(), full_prompt, "--output-format".into(), "json".into()]);
            if let Some(rid) = resume_id {
                args.extend(["--resume".into(), rid.into()]);
            }
            if let Some(m) = req.model.as_deref().filter(|s| !s.is_empty() && *s != "default") {
                args.extend(["--model".into(), m.into()]);
            }
            if req.permission.as_deref() == Some("full-auto") {
                args.push("--yolo".into());
            }
        }
        "aider" => {
            args.extend([
                "--message".into(),
                full_prompt,
                "--no-pretty".into(),
                "--no-auto-commits".into(),
            ]);
            if matches!(req.permission.as_deref(), Some("full-auto") | Some("auto-edit")) {
                args.push("--yes-always".into());
            }
            if let Some(m) = req.model.as_deref().filter(|s| !s.is_empty() && *s != "default") {
                args.extend(["--model".into(), m.into()]);
            }
        }
        "cursor" => {
            args.extend(["-p".into(), "--output-format".into(), "stream-json".into()]);
            if matches!(req.permission.as_deref(), Some("full-auto") | Some("auto-edit")) {
                args.push("--force".into());
            }
            if let Some(m) = req.model.as_deref().filter(|s| !s.is_empty() && *s != "default") {
                args.extend(["--model".into(), m.into()]);
            }
            args.push(full_prompt);
        }
        "copilot" => {
            args.extend(["-p".into(), full_prompt]);
            if matches!(req.permission.as_deref(), Some("full-auto") | Some("auto-edit")) {
                args.push("--allow-all-tools".into());
            }
        }
        "kiro" => {
            args.extend(["chat".into(), "--no-interactive".into()]);
            if matches!(req.permission.as_deref(), Some("full-auto") | Some("auto-edit")) {
                args.push("--trust-all-tools".into());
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
        if let Some((real_prog, prefix_args)) = resolve_cmd_shim(&exe) {
            let mut c = silent_tokio_cmd(&real_prog);
            c.args(&prefix_args);
            c.args(&args);
            c
        } else {
            let mut c = silent_tokio_cmd("cmd");
            c.args(["/C", &exe]);
            c.args(&args);
            c
        }
    } else {
        let mut c = silent_tokio_cmd(&exe);
        c.args(&args);
        c
    };

    cmd.current_dir(&req.cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    if let Some(dir) = req.config_dir.as_deref().filter(|s| !s.trim().is_empty()) {
        for (k, v) in account_env_pairs(&req.provider, dir) {
            cmd.env(k, v);
        }
    }

    let _ = app.emit(
        "handoff-event",
        AgentStreamEvent::simple(sid.clone(), "status", format!("Running {}Ã¢â‚¬Â¦", req.provider)),
    );

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn {}: {e}", req.provider))?;
    let pid = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let cancelled = Arc::new(AtomicBool::new(false));

    state.lock().await.insert(
        sid.clone(),
        RunningSession {
            child,
            pid,
            cancelled: cancelled.clone(),
        },
    );

    let app_out = app.clone();
    let sid_out = sid.clone();
    let log_provider = req.provider.clone();
    let out_task = tokio::spawn(async move {
        let log_path = config_path().with_file_name(format!("last_{log_provider}_stdout.log"));
        let mut raw_log = String::new();
        if let Some(out) = stdout {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                if raw_log.len() < 128_000 {
                    raw_log.push_str(&line);
                    raw_log.push('\n');
                }
                emit_parsed_line(&app_out, &sid_out, &line);
            }
        }
        if let Some(parent) = log_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&log_path, raw_log);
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
                let lower = t.to_lowercase();
                // Ignore noisy/non-fatal MCP server startup logs & Codex non-interactive notices
                if lower.contains("rmcp::transport")
                    || lower.contains("codex_mcp_startup")
                    || lower.contains("mcp server unavailable")
                    || lower.contains("reading additional input from stdin")
                    || lower.contains("this thread is configured to ask a human for approval")
                    || lower.starts_with("- to review requests yourself")
                    || lower.starts_with("- to change the thread's saved reviewer")
                    || lower.starts_with("- to disable approval prompts")
                {
                    continue;
                }
                let kind = if (lower.contains("oauth session expired")
                    || lower.contains("failed to authenticate")
                    || lower.contains("not logged in")
                    || lower.contains("please sign in")
                    || lower.contains("please set an auth method"))
                    && !lower.contains("mcp server")
                {
                    "auth_error"
                } else {
                    "error"
                };
                let _ = app_err.emit(
                    "handoff-event",
                    AgentStreamEvent::simple(sid_err.clone(), kind, t),
                );
            }
        }
    });

    let mut exit_ok = true;
    loop {
        let done = {
            let mut map = state.lock().await;
            if let Some(rs) = map.get_mut(&sid) {
                match rs.child.try_wait() {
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
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    }

    let _ = out_task.await;
    let _ = err_task.await;

    let was_cancelled = cancelled.load(Ordering::SeqCst);
    let mut done_ev = if was_cancelled {
        AgentStreamEvent::simple(sid, "cancelled", "Stopped by user")
    } else {
        AgentStreamEvent::simple(
            sid,
            "done",
            if exit_ok { "Completed" } else { "Exited with error" },
        )
    };
    done_ev.duration_ms = Some(start.elapsed().as_millis() as u64);
    let _ = app.emit("handoff-event", done_ev);

    Ok(())
}

/// Pure, testable NDJSON line parser used by `run_agent_prompt`.
/// Extracts streaming text, thoughts, tools, usage, session IDs, quota errors, and runtime metadata.

fn emit_parsed_line(app: &AppHandle, sid: &str, line: &str) {
    for ev in parse_line_events(sid, line) {
        let _ = app.emit("handoff-event", ev);
    }
}

/// Launch interactive login in a visible PowerShell window, honoring account config_dir isolation.

pub fn get_agy_usage(cfg: &HandoffConfig) -> Vec<QuotaItem> {
    let ov = cfg.binary_overrides.get("agy").map(String::as_str);
    let Some(exe) = find_command_path("agy", ov) else {
        return Vec::new();
    };
    let Ok(out) = build_cli_cmd(&exe, &["usage"]).output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    parse_agy_usage_tsv(&String::from_utf8_lossy(&out.stdout))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderQuotaOverview {
    pub id: String,
    pub installed: bool,
    pub signed_in: bool,
    pub auth_method: String,
    pub auth_detail: String,
    pub quota_mode: String, // "live" | "cli_command" | "account_managed" | "signed_out" | "not_installed"
    pub cli_hint: String,
    pub cli_summary: Option<String>,
    pub limits: Vec<QuotaItem>,
    pub checked_at_ms: u64,
}

fn unix_secs_to_iso8601(secs: i64) -> String {
    if secs <= 0 {
        return String::new();
    }
    // Howard Hinnant civil_from_days algorithm (zero extra crates)
    let z = secs.div_euclid(86_400) + 719_468;
    let rem = secs.rem_euclid(86_400);
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    let h = rem / 3600;
    let min = (rem % 3600) / 60;
    let s = rem % 60;
    format!("{year:04}-{m:02}-{d:02}T{h:02}:{min:02}:{s:02}Z")
}

fn window_label_from_mins(mins: Option<i64>, fallback: &str) -> String {
    match mins {
        Some(m) if m >= 10_000 => "Weekly Limit Remaining".into(),
        Some(m) if m >= 1_400 => "Daily Limit Remaining".into(),
        Some(m) if m >= 280 && m <= 320 => "Five Hour Limit Remaining".into(),
        Some(m) if m > 0 && m % 60 == 0 => format!("{}h Limit Remaining", m / 60),
        Some(m) if m > 0 => format!("{m}m Limit Remaining"),
        _ => fallback.into(),
    }
}

pub fn parse_codex_rate_limits_json(line: &str) -> (Vec<QuotaItem>, Option<String>) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return (Vec::new(), None);
    };
    let rl = v
        .pointer("/result/rateLimits")
        .or_else(|| v.pointer("/result/rate_limits"))
        .or_else(|| v.get("rateLimits"))
        .or_else(|| v.get("rate_limits"));
    let Some(rl) = rl else {
        return (Vec::new(), None);
    };
    let plan = rl
        .get("planType")
        .or_else(|| rl.get("plan_type"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());

    let mut out = Vec::new();
    for (key, fallback_label, group) in [
        ("primary", "Five Hour Limit Remaining", "primary"),
        ("secondary", "Weekly Limit Remaining", "secondary"),
    ] {
        if let Some(bucket) = rl.get(key).filter(|b| b.is_object()) {
            let used = bucket
                .get("usedPercent")
                .or_else(|| bucket.get("used_percent"))
                .and_then(|x| x.as_f64());
            if let Some(used_pct) = used {
                let remaining = (100.0 - used_pct).round().clamp(0.0, 100.0) as u32;
                let mins = bucket
                    .get("windowDurationMins")
                    .or_else(|| bucket.get("window_duration_mins"))
                    .and_then(|x| x.as_i64());
                let resets_at = bucket
                    .get("resetsAt")
                    .or_else(|| bucket.get("resets_at"))
                    .and_then(|x| x.as_i64())
                    .map(unix_secs_to_iso8601)
                    .unwrap_or_default();
                out.push(QuotaItem {
                    group: group.into(),
                    label: window_label_from_mins(mins, fallback_label),
                    remaining_pct: remaining,
                    resets_at,
                });
            }
        }
    }
    (out, plan)
}

pub fn get_codex_usage(cfg: &HandoffConfig) -> (Vec<QuotaItem>, Option<String>) {
    use std::io::{BufRead, BufReader, Write};
    use std::process::Stdio;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    let ov = cfg.binary_overrides.get("codex").map(String::as_str);
    let Some(exe) = find_command_path("codex", ov) else {
        return (Vec::new(), None);
    };
    let mut child = match build_cli_cmd(&exe, &["app-server"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(_) => return (Vec::new(), None),
    };

    if let Some(mut stdin) = child.stdin.take() {
        let init_msg = "{\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"handoff\",\"version\":\"0.1.0\"}}}\n";
        let rl_msg = "{\"id\":2,\"method\":\"account/rateLimits/read\",\"params\":{}}\n";
        let _ = stdin.write_all(init_msg.as_bytes());
        let _ = stdin.write_all(rl_msg.as_bytes());
        let _ = stdin.flush();
        // Drop stdin shortly after reading or keep alive briefly via thread
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(7));
            drop(stdin);
        });
    }

    let (tx, rx) = mpsc::channel::<String>();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().flatten() {
                if line.contains("\"rateLimits\"") || line.contains("\"rate_limits\"") || line.contains("\"id\":2") {
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            }
        });
    }

    let deadline = Instant::now() + Duration::from_secs(8);
    let mut parsed = (Vec::new(), None);
    while Instant::now() < deadline {
        let remain = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(remain.min(Duration::from_millis(500))) {
            Ok(line) => {
                let res = parse_codex_rate_limits_json(&line);
                if !res.0.is_empty() {
                    parsed = res;
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    parsed
}

fn get_opencode_cli_summary(cfg: &HandoffConfig) -> Option<String> {
    let ov = cfg.binary_overrides.get("opencode").map(String::as_str);
    let exe = find_command_path("opencode", ov)?;
    let out = build_cli_cmd(&exe, &["stats", "--days", "30", "--cost", "--json"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let v = serde_json::from_str::<serde_json::Value>(raw.trim()).ok()?;
    let sessions = v
        .get("sessions")
        .or_else(|| v.pointer("/totals/sessions"))
        .and_then(|x| x.as_u64());
    let cost = v
        .get("cost")
        .or_else(|| v.get("totalCost"))
        .or_else(|| v.pointer("/totals/cost"))
        .and_then(|x| x.as_f64());
    let mut parts = Vec::new();
    if let Some(s) = sessions {
        parts.push(format!("{s} sessions"));
    }
    if let Some(c) = cost {
        parts.push(format!("${c:.2}"));
    }
    if parts.is_empty() {
        None
    } else {
        Some(format!("30d CLI: {}", parts.join(" · ")))
    }
}

pub fn get_provider_quota_overview(cfg: &HandoffConfig) -> Vec<ProviderQuotaOverview> {
    let all: [(&str, &str); 9] = [
        ("agy", "agy usage"),
        ("claude", "/usage"),
        ("codex", "codex app-server"),
        ("opencode", "opencode stats --days 30"),
        ("gemini", "/stats model"),
        ("aider", "Provider API dashboard"),
        ("cursor", "Cursor account settings"),
        ("copilot", "GitHub Copilot settings"),
        ("kiro", "Kiro account settings"),
    ];
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    std::thread::scope(|scope| {
        let handles: Vec<_> = all
            .iter()
            .map(|(pid, hint)| {
                let pid = *pid;
                let hint = *hint;
                scope.spawn(move || {
                    let ov = cfg.binary_overrides.get(pid).map(String::as_str);
                    let bin = provider_bin_name(pid);
                    let installed = find_command_path(bin, ov)
                        .or_else(|| {
                            if pid == "cursor" {
                                find_command_path("agent", None)
                            } else {
                                None
                            }
                        })
                        .is_some();

                    if !installed {
                        return ProviderQuotaOverview {
                            id: pid.into(),
                            installed: false,
                            signed_in: false,
                            auth_method: "missing".into(),
                            auth_detail: "CLI not installed".into(),
                            quota_mode: "not_installed".into(),
                            cli_hint: hint.into(),
                            cli_summary: None,
                            limits: Vec::new(),
                            checked_at_ms: now_ms,
                        };
                    }

                    let auth = check_account_auth(pid, "", cfg);
                    let mut cli_summary: Option<String> = None;
                    let limits = match pid {
                        "agy" => get_agy_usage(cfg),
                        "codex" if auth.logged_in => {
                            let (l, plan) = get_codex_usage(cfg);
                            if let Some(p) = plan {
                                cli_summary = Some(format!("Plan: {p}"));
                            }
                            l
                        }
                        "opencode" => {
                            cli_summary = get_opencode_cli_summary(cfg);
                            Vec::new()
                        }
                        _ => Vec::new(),
                    };

                    let quota_mode = if !limits.is_empty() {
                        "live"
                    } else if !auth.logged_in {
                        "signed_out"
                    } else if matches!(pid, "claude" | "codex" | "gemini" | "opencode" | "agy") {
                        "cli_command"
                    } else {
                        "account_managed"
                    };

                    ProviderQuotaOverview {
                        id: pid.into(),
                        installed: true,
                        signed_in: auth.logged_in,
                        auth_method: auth.method,
                        auth_detail: auth.detail,
                        quota_mode: quota_mode.into(),
                        cli_hint: hint.into(),
                        cli_summary,
                        limits,
                        checked_at_ms: now_ms,
                    }
                })
            })
            .collect();

        handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .collect()
    })
}

pub fn read_last_provider_log(provider: &str) -> Result<String, String> {
    let safe: String = provider
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let p = app_data_dir().join(format!("last_{safe}_stdout.log"));
    if !p.exists() {
        return Ok(String::new());
    }
    let raw = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    if raw.len() > 24_000 {
        let start = raw.len() - 24_000;
        Ok(raw[raw.floor_char_boundary(start)..].to_string())
    } else {
        Ok(raw)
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
        "reveal" => {
            silent_cmd("explorer")
                .arg(format!("/select,{target}"))
                .spawn()
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        "terminal" => {
            let shell = crate::pty::resolve_shell_profile(None);
            let escaped = target.replace('\'', "''");
            if shell.id == "pwsh" || shell.id == "powershell" {
                silent_cmd(&shell.program)
                    .args([
                        "-NoLogo",
                        "-NoExit",
                        "-Command",
                        &format!("Set-Location -LiteralPath '{escaped}'"),
                    ])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            } else if shell.id == "cmd" {
                silent_cmd(&shell.program)
                    .args(["/K", &format!("cd /d \"{target}\"")])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            } else {
                silent_cmd(&shell.program)
                    .current_dir(target)
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        }
        "browser" | "default" => {
            silent_cmd("rundll32")
                .args(["url.dll,FileProtocolHandler", target])
                .spawn()
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        _ => Err(format!("Unknown open kind: {kind}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_base64_correctly() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"Hello"), "SGVsbG8=");
    }

    #[test]
    fn opencode_account_env_isolates_xdg_and_config() {
        let tmp = std::env::temp_dir().join("handoff_test_oc_iso");
        let pairs = account_env_pairs("opencode", &tmp.to_string_lossy());
        let keys: Vec<&str> = pairs.iter().map(|(k, _)| k.as_str()).collect();
        assert!(keys.contains(&"XDG_CONFIG_HOME"));
        assert!(keys.contains(&"XDG_DATA_HOME"));
        assert!(keys.contains(&"OPENCODE_CONFIG_DIR"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn claude_and_codex_account_env_vars_match() {
        let cl = account_env_pairs("claude", "C:\\tmp\\cl");
        assert_eq!(cl[0].0, "CLAUDE_CONFIG_DIR");
        let cx = account_env_pairs("codex", "C:\\tmp\\cx");
        assert_eq!(cx[0].0, "CODEX_HOME");
    }

    #[test]
    fn parses_agy_and_codex_via_production_parser() {
        let agy_raw = r#"{"conversation_id":"6f9289d2","status":"SUCCESS","response":"Hey!","usage":{"input_tokens":18546,"output_tokens":92,"thinking_tokens":65,"cache_read_tokens":13916}}"#;
        let evs = parse_line_events("s1", agy_raw);
        assert!(evs.iter().any(|e| e.kind == "session" && e.provider_session_id.as_deref() == Some("6f9289d2")));
        assert!(evs.iter().any(|e| e.kind == "usage" && e.cached_tokens == Some(13916) && e.usage_is_cumulative == Some(true)));
        assert!(evs.iter().any(|e| e.kind == "text" && e.content == "Hey!"));

        let codex_raw = r#"{"type":"turn.completed","usage":{"input_tokens":44840,"cached_input_tokens":37246,"output_tokens":32,"reasoning_output_tokens":0}}"#;
        let cevs = parse_line_events("s2", codex_raw);
        assert_eq!(cevs.len(), 1);
        assert_eq!(cevs[0].kind, "usage");
        assert_eq!(cevs[0].cached_tokens, Some(37246));
        assert_eq!(cevs[0].usage_is_cumulative, Some(true));
    }

    #[test]
    fn parses_claude_init_meta_and_opencode_quota_error() {
        let claude_init = r#"{"type":"system","subtype":"init","session_id":"c1","mcp_servers":[{"name":"figma","status":"connected"}],"plugins":[{"name":"vercel"}],"skills":["brainstorming"]}"#;
        let evs = parse_line_events("s1", claude_init);
        assert!(evs.iter().any(|e| e.kind == "session" && e.provider_session_id.as_deref() == Some("c1")));
        let meta = evs.iter().find(|e| e.kind == "meta").expect("expected meta event");
        assert!(meta.content.contains("figma"));
        assert!(meta.content.contains("brainstorming"));

        let oc_err = r#"{"type":"error","sessionID":"ses_1","error":{"type":"provider.free-limit","status":429,"message":"Free usage limit reached."}}"#;
        let oevs = parse_line_events("s2", oc_err);
        assert!(oevs.iter().any(|e| e.kind == "quota_error" && e.content.contains("Free usage limit")));
    }

    #[test]
    fn save_pasted_file_sanitizes_and_writes() {
        let path = save_pasted_file("my weird:file?.txt", b"hello".to_vec()).unwrap();
        let p = Path::new(&path);
        assert!(p.exists());
        assert_eq!(std::fs::read_to_string(p).unwrap(), "hello");
        assert!(!p.file_name().unwrap().to_string_lossy().contains('?'));
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn git_commit_rejects_empty_message() {
        assert!(git_commit(".", "   ").is_err());
    }

    #[test]
    fn list_dir_skips_heavy_dirs_and_sorts() {
        let tmp = std::env::temp_dir().join("handoff_test_listdir");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("node_modules")).unwrap();
        std::fs::create_dir_all(tmp.join("src")).unwrap();
        std::fs::write(tmp.join("b.txt"), "b").unwrap();
        std::fs::write(tmp.join("a.txt"), "a").unwrap();
        let entries = list_dir(&tmp.to_string_lossy()).unwrap();
        let names: Vec<String> = entries.into_iter().map(|e| e.name).collect();
        assert_eq!(names, vec!["src", "a.txt", "b.txt"]);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn agy_models_tsv_dedup_extracts_clean_base_names() {
        let raw = "gemini-helium-high\tGemini Helium (High)\ngemini-helium-low\tGemini Helium (Low)\ngemini-hydrogen-medium\tGemini Hydrogen (Medium)\n";
        assert_eq!(parse_agy_models_tsv(raw), vec!["Gemini Helium", "Gemini Hydrogen"]);
    }

    #[test]
    fn parses_subagent_events_from_agy_claude_and_opencode() {
        // Antigravity subagent done frame
        let agy_sub = r#"{"event":"step_update","step_update":{"step_type":"subagent","state":"DONE","name":"invoke_subagent","subagent_info":{"role":"Codebase Researcher","summary":"Found 3 files"}}}"#;
        let aevs = parse_line_events("s1", agy_sub);
        assert!(aevs.iter().any(|e| {
            e.kind == "tool"
                && e.is_subagent == Some(true)
                && e.subagent_role.as_deref() == Some("Codebase Researcher")
        }));

        // Claude Code Task/Agent tool_use
        let cl_sub = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu_1","name":"Task","input":{"subagent_type":"research","description":"Survey auth module"}}]}}"#;
        let cevs = parse_line_events("s2", cl_sub);
        assert!(cevs.iter().any(|e| {
            e.kind == "tool"
                && e.is_subagent == Some(true)
                && e.subagent_role.as_deref() == Some("research")
        }));

        // OpenCode subagent tool part
        let oc_sub = r#"{"type":"tool_use","part":{"type":"tool","tool":"task","state":{"status":"completed","input":{"description":"Run audit","subagent_type":"general"},"output":"Done"}}}"#;
        let oevs = parse_line_events("s3", oc_sub);
        assert!(oevs.iter().any(|e| {
            e.kind == "tool"
                && e.is_subagent == Some(true)
                && e.subagent_role.as_deref() == Some("general")
        }));
    }

    #[test]
    fn parses_agy_stream_json_events() {
        let delta = r#"{"event":"step_update","step_update":{"conversation_id":"99c8","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"Hi! How can I help?"}}"#;
        let evs = parse_line_events("s1", delta);
        assert!(evs.iter().any(|e| e.kind == "session" && e.provider_session_id.as_deref() == Some("99c8")));
        assert!(evs.iter().any(|e| e.kind == "text" && e.content == "Hi! How can I help?"));

        let tool_done = r#"{"event":"step_update","step_update":{"conversation_id":"99c8","step_index":4,"state":"DONE","step_type":"tool","tool_name":"write_file","tool_info":{"name":"write_file","parameters":{"Path":"E:\\Documents\\index.html"}}}}"#;
        let tevs = parse_line_events("s1", tool_done);
        assert!(tevs.iter().any(|e| e.kind == "tool" && e.tool_name.as_deref() == Some("write_file") && e.content.contains("index.html")));

        let res = r#"{"event":"result","result":{"conversation_id":"99c8","status":"SUCCESS","response":"Hi!","usage":{"input_tokens":14450,"output_tokens":35,"thinking_tokens":25,"cache_read_tokens":0}}}"#;
        let revs = parse_line_events("s1", res);
        assert!(revs.iter().any(|e| e.kind == "usage" && e.input_tokens == Some(14450) && e.thinking_tokens == Some(25)));
        assert!(!revs.iter().any(|e| e.kind == "text"));
    }

    #[test]
    fn compatible_resume_id_blocks_cross_provider_leaks() {
        assert_eq!(compatible_resume_id("opencode", Some("ses_abc123")), Some("ses_abc123"));
        assert_eq!(compatible_resume_id("opencode", Some("99c83644-5fdf")), None);
        assert_eq!(compatible_resume_id("agy", Some("ses_abc123")), None);
        assert_eq!(compatible_resume_id("codex", Some("ses_abc123")), None);
        assert_eq!(compatible_resume_id("claude", Some("ses_abc123")), None);
        assert_eq!(compatible_resume_id("agy", Some("99c83644-5fdf")), Some("99c83644-5fdf"));
    }

    #[test]
    fn parses_agy_usage_tsv_correctly() {
        let raw = "Gemini Models\tWeekly Limit Remaining\t91%\t2027-01-04T06:57:10Z\nGemini Models\tFive Hour Limit Remaining\t65%\t2026-12-29T09:40:57Z\n";
        let items = parse_agy_usage_tsv(raw);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].remaining_pct, 91);
        assert_eq!(items[1].remaining_pct, 65);
        assert!(items[1].label.contains("Five Hour"));
    }
}

pub mod accounts;
pub mod files;
pub mod git;
pub mod parsers;

pub use accounts::*;
pub use files::*;
pub use git::*;
pub use parsers::*;

