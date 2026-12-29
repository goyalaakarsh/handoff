use serde::{Deserialize, Serialize};
use serde_json::Value;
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
    pub install_hint: String,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountProfile {
    pub id: string_type::StringAlias,
    pub provider: String,
    pub label: String,
    pub email_or_user: String,
    pub plan: String,
    pub config_dir: String,
    pub active: bool,
}

mod string_type {
    pub type StringAlias = String;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountAuthStatus {
    pub logged_in: bool,
    pub method: String,
    pub detail: String,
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

pub fn parse_agy_models_tsv(raw: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut discovered = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty()
            || t.to_lowercase().starts_with("available")
            || t.to_lowercase().starts_with("usage")
        {
            continue;
        }
        // `agy models` outputs TSV: `<id>\t<Display Name (Effort)>`
        let display = t.split('\t').last().unwrap_or(t).trim();
        let base = display
            .split(" (")
            .next()
            .unwrap_or(display)
            .trim()
            .to_string();
        if !base.is_empty() && !base.contains(':') && seen.insert(base.clone()) {
            discovered.push(base);
        }
    }
    discovered
}

fn provider_bin_name(provider: &str) -> &str {
    match provider {
        "cursor" => "cursor-agent",
        "kiro" => "kiro-cli",
        other => other,
    }
}

pub fn is_path_within_allowed(target: &str, allowed_roots: &[PathBuf]) -> bool {
    let Ok(canon_target) = std::fs::canonicalize(target) else {
        // Fallback for non-existent paths: normalize parent
        let Some(parent) = Path::new(target).parent() else {
            return false;
        };
        let Ok(canon_parent) = std::fs::canonicalize(parent) else {
            return false;
        };
        return allowed_roots.iter().any(|root| {
            std::fs::canonicalize(root)
                .map(|r| canon_parent.starts_with(&r))
                .unwrap_or(false)
        });
    };
    allowed_roots.iter().any(|root| {
        std::fs::canonicalize(root)
            .map(|r| canon_target.starts_with(&r))
            .unwrap_or(false)
    })
}

pub fn default_allowed_roots(cfg: &HandoffConfig) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = cfg.workspaces.iter().map(PathBuf::from).collect();
    roots.push(app_data_dir());
    if let Ok(up) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let u = PathBuf::from(up);
        roots.push(u.join(".agents"));
        roots.push(u.join(".claude"));
        roots.push(u.join(".codex"));
        roots.push(u.join(".config").join("opencode"));
        roots.push(u.join(".gemini"));
    }
    roots
}

/// Compute isolated environment variable overrides for a given provider + config_dir.
/// OpenCode stores auth tokens/DB under XDG_DATA_HOME/opencode and config under XDG_CONFIG_HOME/opencode.
pub fn account_env_pairs(provider: &str, config_dir: &str) -> Vec<(String, String)> {
    let dir = config_dir.trim();
    if dir.is_empty() {
        return Vec::new();
    }
    let root = PathBuf::from(dir);
    let _ = std::fs::create_dir_all(&root);

    match provider {
        "claude" => vec![("CLAUDE_CONFIG_DIR".into(), dir.to_string())],
        "codex" => vec![("CODEX_HOME".into(), dir.to_string())],
        "opencode" => {
            let xdg_cfg = root.join("config");
            let xdg_data = root.join("data");
            let oc_cfg = xdg_cfg.join("opencode");
            let oc_data = xdg_data.join("opencode");
            let _ = std::fs::create_dir_all(&oc_cfg);
            let _ = std::fs::create_dir_all(&oc_data);
            vec![
                ("XDG_CONFIG_HOME".into(), xdg_cfg.to_string_lossy().to_string()),
                ("XDG_DATA_HOME".into(), xdg_data.to_string_lossy().to_string()),
                ("OPENCODE_CONFIG_DIR".into(), oc_cfg.to_string_lossy().to_string()),
            ]
        }
        "gemini" => vec![("GEMINI_CLI_HOME".into(), dir.to_string())],
        "aider" => vec![("HOME".into(), dir.to_string())],
        "copilot" => vec![("HOME".into(), dir.to_string())],
        "cursor" => vec![("HOME".into(), dir.to_string())],
        "kiro" => vec![("HOME".into(), dir.to_string())],
        _ => vec![
            ("HOME".into(), dir.to_string()),
            ("USERPROFILE".into(), dir.to_string()),
        ],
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

fn build_cli_cmd(exe: &str, args: &[&str]) -> Command {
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

pub fn check_account_auth(provider: &str, config_dir: &str, cfg: &HandoffConfig) -> AccountAuthStatus {
    let ov = cfg.binary_overrides.get(provider).map(String::as_str);
    let bin = provider_bin_name(provider);
    let Some(exe) = find_command_path(bin, ov).or_else(|| {
        if provider == "cursor" {
            find_command_path("agent", None)
        } else {
            None
        }
    }) else {
        return AccountAuthStatus {
            logged_in: false,
            method: "missing".into(),
            detail: format!("CLI `{provider}` not installed"),
        };
    };

    let envs = account_env_pairs(provider, config_dir);

    match provider {
        "claude" => {
            let mut c = build_cli_cmd(&exe, &["auth", "status", "--json"]);
            for (k, v) in envs {
                c.env(k, v);
            }
            match c.output() {
                Ok(out) => {
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    if let Ok(v) = serde_json::from_str::<Value>(stdout.trim()) {
                        let logged_in = v.get("loggedIn").and_then(Value::as_bool).unwrap_or(false);
                        let method = v
                            .get("authMethod")
                            .and_then(Value::as_str)
                            .unwrap_or("none")
                            .to_string();
                        let email = v
                            .get("email")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        AccountAuthStatus {
                            logged_in,
                            method: method.clone(),
                            detail: if logged_in {
                                if !email.is_empty() {
                                    email
                                } else {
                                    format!("Signed in ({method})")
                                }
                            } else {
                                "Not signed in".into()
                            },
                        }
                    } else {
                        AccountAuthStatus {
                            logged_in: out.status.success(),
                            method: "unknown".into(),
                            detail: stdout.trim().lines().next().unwrap_or("Checked").to_string(),
                        }
                    }
                }
                Err(e) => AccountAuthStatus {
                    logged_in: false,
                    method: "error".into(),
                    detail: e.to_string(),
                },
            }
        }
        "codex" => {
            let mut c = build_cli_cmd(&exe, &["login", "status"]);
            for (k, v) in envs {
                c.env(k, v);
            }
            match c.output() {
                Ok(out) => {
                    let combined = format!(
                        "{}\n{}",
                        String::from_utf8_lossy(&out.stdout),
                        String::from_utf8_lossy(&out.stderr)
                    );
                    let lower = combined.to_lowercase();
                    let logged_in =
                        lower.contains("logged in") && !lower.contains("not logged in");
                    AccountAuthStatus {
                        logged_in,
                        method: if logged_in { "cli".into() } else { "none".into() },
                        detail: combined
                            .lines()
                            .find(|l| !l.trim().is_empty())
                            .unwrap_or("Not logged in")
                            .trim()
                            .to_string(),
                    }
                }
                Err(e) => AccountAuthStatus {
                    logged_in: false,
                    method: "error".into(),
                    detail: e.to_string(),
                },
            }
        }
        "opencode" => {
            let mut data_dir = if !config_dir.trim().is_empty() {
                PathBuf::from(config_dir.trim()).join("data").join("opencode")
            } else {
                let home = std::env::var("USERPROFILE")
                    .or_else(|_| std::env::var("HOME"))
                    .map(PathBuf::from)
                    .unwrap_or_else(|_| PathBuf::from("."));
                home.join(".local").join("share").join("opencode")
            };
            let has_auth_json = data_dir.join("auth.json").exists();
            let has_db = data_dir.join("opencode.db").exists();
            if has_auth_json || has_db {
                data_dir.push(if has_auth_json { "auth.json" } else { "opencode.db" });
                AccountAuthStatus {
                    logged_in: true,
                    method: "local".into(),
                    detail: format!(
                        "Found {}",
                        data_dir.file_name().unwrap_or_default().to_string_lossy()
                    ),
                }
            } else {
                AccountAuthStatus {
                    logged_in: false,
                    method: "none".into(),
                    detail: "No auth.json or opencode.db found".into(),
                }
            }
        }
        _ => AccountAuthStatus {
            logged_in: true,
            method: "local".into(),
            detail: "CLI installed".into(),
        },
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
                                    let discovered = parse_agy_models_tsv(&String::from_utf8_lossy(&o.stdout));
                                    if !discovered.is_empty() {
                                        models = discovered;
                                    }
                                }
                            }
                        }
                    }
                    AgentStatus {
                        id: id.into(),
                        name: name.into(),
                        command: cmd.into(),
                        installed,
                        resolved_path: if installed { resolved } else { None },
                        version: if installed { version } else { None },
                        protocol: protocol.into(),
                        supports_images: true,
                        install_hint: hint.into(),
                        models,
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
    pub kind: String, // "text" | "thought" | "tool" | "usage" | "error" | "auth_error" | "done" | "status" | "session"
    pub content: String,
    pub tool_name: Option<String>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_tokens: Option<u64>,
    pub thinking_tokens: Option<u64>,
    pub usage_is_cumulative: Option<bool>,
    pub duration_ms: Option<u64>,
    pub provider_session_id: Option<String>,
}

impl AgentStreamEvent {
    fn simple(session_id: impl Into<String>, kind: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            kind: kind.into(),
            content: content.into(),
            tool_name: None,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermissionPromptEvent {
    pub session_id: String,
    pub request_id: String,
    pub description: String,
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
            AcpUpdate::ToolCall { name, input } => {
                let mut ev = AgentStreamEvent::simple(sid, "tool", input);
                ev.tool_name = Some(name);
                let _ = app.emit("handoff-event", ev);
            }
            AcpUpdate::PermissionRequest { id, description } => {
                let req_key = format!("{sid}-{}", uuid::Uuid::new_v4());
                let (tx, rx) = tokio::sync::oneshot::channel();
                perm_bus.lock().await.insert(req_key.clone(), tx);
                let _ = app.emit(
                    "handoff-permission",
                    PermissionPromptEvent {
                        session_id: sid.to_string(),
                        request_id: req_key,
                        description,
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
            AcpUpdate::Unknown => {}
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
pub fn compatible_resume_id<'a>(provider: &str, raw: Option<&'a str>) -> Option<&'a str> {
    let rid = raw.map(str::trim).filter(|s| !s.is_empty())?;
    match provider {
        "opencode" => rid.starts_with("ses").then_some(rid),
        // OpenCode session IDs always start with `ses_`; never feed them to other CLIs
        _ => (!rid.starts_with("ses_")).then_some(rid),
    }
}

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
                // `agy` encodes effort in the model name (`Gemini Helium (Medium)`), NOT via `--effort`
                let model_arg = if m.contains('(') || !m.starts_with("Gemini ") {
                    m.to_string()
                } else {
                    let eff_label = match req.effort.as_deref().unwrap_or("medium") {
                        "low" => "Low",
                        "high" => "High",
                        "xhigh" | "max" => "XHigh",
                        _ => "Medium",
                    };
                    format!("{m} ({eff_label})")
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
        AgentStreamEvent::simple(sid.clone(), "status", format!("Running {}…", req.provider)),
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
pub fn parse_line_events(sid: &str, line: &str) -> Vec<AgentStreamEvent> {
    let mut events = Vec::new();
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return events;
    }

    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        let ty = v.get("type").and_then(Value::as_str).unwrap_or("");
        let ev_name = v.get("event").and_then(Value::as_str).unwrap_or("");

        // Antigravity (`agy --output-format stream-json`) frames use `"event"`
        if ev_name == "init" {
            if let Some(cid) = v.get("conversation_id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                let mut ev = AgentStreamEvent::simple(sid, "session", "");
                ev.provider_session_id = Some(cid.to_string());
                events.push(ev);
            }
            return events;
        }
        if ev_name == "step_update" {
            if let Some(su) = v.get("step_update") {
                if let Some(cid) = su.get("conversation_id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    let mut ev = AgentStreamEvent::simple(sid, "session", "");
                    ev.provider_session_id = Some(cid.to_string());
                    events.push(ev);
                }
                if let Some(delta) = su.get("text_delta").and_then(Value::as_str) {
                    if !delta.is_empty() {
                        events.push(AgentStreamEvent::simple(sid, "text", delta));
                    }
                }
                if let Some(th) = su.get("thinking_delta").and_then(Value::as_str) {
                    if !th.is_empty() {
                        events.push(AgentStreamEvent::simple(sid, "thought", th));
                    }
                }
                let stype = su.get("step_type").and_then(Value::as_str).unwrap_or("");
                let state = su.get("state").and_then(Value::as_str).unwrap_or("");
                if (stype == "tool" || stype == "tool_call" || stype == "subagent") && state == "DONE" {
                    let name = su
                        .get("tool_name")
                        .or_else(|| su.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(stype);
                    let input = su
                        .get("tool_info")
                        .and_then(|ti| ti.get("parameters"))
                        .or_else(|| su.get("subagent_info"))
                        .or_else(|| su.get("tool_input"))
                        .or_else(|| su.get("input"))
                        .map(|x| x.to_string())
                        .unwrap_or_default();
                    let mut ev = AgentStreamEvent::simple(sid, "tool", input);
                    ev.tool_name = Some(name.into());
                    events.push(ev);
                }
            }
            return events;
        }
        if ev_name == "result" {
            if let Some(r) = v.get("result") {
                if let Some(cid) = r.get("conversation_id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    let mut ev = AgentStreamEvent::simple(sid, "session", "");
                    ev.provider_session_id = Some(cid.to_string());
                    events.push(ev);
                }
                if let Some(u) = r.get("usage") {
                    let mut ev = AgentStreamEvent::simple(sid, "usage", "");
                    ev.input_tokens = u.get("input_tokens").and_then(Value::as_u64);
                    ev.output_tokens = u.get("output_tokens").and_then(Value::as_u64);
                    ev.cached_tokens = u.get("cache_read_tokens").and_then(Value::as_u64);
                    ev.thinking_tokens = u.get("thinking_tokens").and_then(Value::as_u64);
                    ev.usage_is_cumulative = Some(false);
                    events.push(ev);
                }
                if let Some(err) = r.get("error").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    events.push(AgentStreamEvent::simple(sid, "error", err));
                }
            }
            return events;
        }

        // Capture CLI session/conversation/thread id whenever present for multi-turn resume
        if let Some(psid) = v
            .get("session_id")
            .or_else(|| v.get("sessionID"))
            .or_else(|| v.get("conversation_id"))
            .or_else(|| v.get("thread_id"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            let mut ev = AgentStreamEvent::simple(sid, "session", "");
            ev.provider_session_id = Some(psid.to_string());
            events.push(ev);
        }

        // Claude Code `system/init` carries live MCP servers, plugins, skills, slash commands & subagents!
        if ty == "system" && v.get("subtype").and_then(Value::as_str) == Some("init") {
            let meta = serde_json::json!({
                "mcp_servers": v.get("mcp_servers").cloned().unwrap_or(Value::Array(vec![])),
                "plugins": v.get("plugins").cloned().unwrap_or(Value::Array(vec![])),
                "skills": v.get("skills").cloned().unwrap_or(Value::Array(vec![])),
                "slash_commands": v.get("slash_commands").cloned().unwrap_or(Value::Array(vec![])),
                "agents": v.get("agents").cloned().unwrap_or(Value::Array(vec![])),
                "model": v.get("model").cloned().unwrap_or(Value::Null),
            });
            events.push(AgentStreamEvent::simple(sid, "meta", meta.to_string()));
            return events;
        }

        // Antigravity (`agy`) JSON envelope: { response, status, usage, conversation_id }
        if v.get("response").is_some() {
            if let Some(u) = v.get("usage") {
                let in_tok = u.get("input_tokens").and_then(Value::as_u64);
                let out_tok = u.get("output_tokens").and_then(Value::as_u64);
                let cached = u.get("cache_read_tokens").and_then(Value::as_u64);
                let thinking = u.get("thinking_tokens").and_then(Value::as_u64);
                if in_tok.is_some() || out_tok.is_some() {
                    let mut ev = AgentStreamEvent::simple(sid, "usage", "");
                    ev.input_tokens = in_tok;
                    ev.output_tokens = out_tok;
                    ev.cached_tokens = cached;
                    ev.thinking_tokens = thinking;
                    ev.usage_is_cumulative = Some(true);
                    events.push(ev);
                }
            }
            if let Some(resp) = v.get("response").and_then(Value::as_str) {
                if !resp.is_empty() {
                    events.push(AgentStreamEvent::simple(sid, "text", resp));
                }
            }
            return events;
        }

        // OpenCode step_finish token usage
        if ty == "step_finish" {
            if let Some(tokens) = v.get("part").and_then(|p| p.get("tokens")) {
                let in_tok = tokens.get("input").and_then(Value::as_u64);
                let out_tok = tokens.get("output").and_then(Value::as_u64);
                let cached = tokens
                    .get("cache")
                    .and_then(|c| c.get("read"))
                    .and_then(Value::as_u64);
                let thinking = tokens.get("reasoning").and_then(Value::as_u64);
                if in_tok.is_some() || out_tok.is_some() {
                    let mut ev = AgentStreamEvent::simple(sid, "usage", "");
                    ev.input_tokens = in_tok;
                    ev.output_tokens = out_tok;
                    ev.cached_tokens = cached;
                    ev.thinking_tokens = thinking;
                    ev.usage_is_cumulative = Some(false);
                    events.push(ev);
                }
            }
            return events;
        }

        // Codex turn.completed usage (CUMULATIVE across the thread!)
        if ty == "turn.completed" {
            if let Some(u) = v.get("usage") {
                let mut ev = AgentStreamEvent::simple(sid, "usage", "");
                ev.input_tokens = u.get("input_tokens").and_then(Value::as_u64);
                ev.output_tokens = u.get("output_tokens").and_then(Value::as_u64);
                ev.cached_tokens = u.get("cached_input_tokens").and_then(Value::as_u64);
                ev.thinking_tokens = u.get("reasoning_output_tokens").and_then(Value::as_u64);
                ev.usage_is_cumulative = Some(true);
                events.push(ev);
            }
            return events;
        }

        // Codex / OpenCode top-level error / turn.failed frames (detect HTTP 429 & quota limits!)
        if ty == "error" || ty == "turn.failed" {
            let err_obj = v.get("error");
            let msg = v
                .get("message")
                .and_then(Value::as_str)
                .or_else(|| err_obj.and_then(|e| e.get("message")).and_then(Value::as_str))
                .or_else(|| err_obj.and_then(Value::as_str))
                .unwrap_or("");
            let err_type = err_obj
                .and_then(|e| e.get("type"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            let status = err_obj
                .and_then(|e| e.get("status"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let lower = msg.to_lowercase();
            let kind = if status == 429
                || err_type.contains("limit")
                || err_type.contains("quota")
                || err_type.contains("rate")
                || lower.contains("usage limit reached")
                || lower.contains("rate limit")
                || lower.contains("quota exceeded")
            {
                "quota_error"
            } else if lower.contains("oauth")
                || lower.contains("authenticate")
                || lower.contains("not logged in")
            {
                "auth_error"
            } else {
                "error"
            };
            if !msg.is_empty() {
                events.push(AgentStreamEvent::simple(sid, kind, msg));
            }
            return events;
        }

        // Codex item.completed
        if ty == "item.completed" {
            if let Some(item) = v.get("item") {
                let ity = item.get("type").and_then(Value::as_str).unwrap_or("");
                if ity == "agent_message" {
                    if let Some(t) = item.get("text").and_then(Value::as_str) {
                        events.push(AgentStreamEvent::simple(sid, "text", t));
                    }
                } else if ity == "reasoning" {
                    if let Some(t) = item.get("text").and_then(Value::as_str) {
                        events.push(AgentStreamEvent::simple(sid, "thought", t));
                    }
                } else if ity == "command_execution" {
                    let cmd = item.get("command").and_then(Value::as_str).unwrap_or("");
                    let mut ev = AgentStreamEvent::simple(sid, "tool", cmd.to_string());
                    ev.tool_name = Some("Shell".into());
                    events.push(ev);
                } else if ity == "file_change" {
                    let summary = item
                        .get("changes")
                        .map(|c| c.to_string())
                        .unwrap_or_default();
                    let mut ev = AgentStreamEvent::simple(sid, "tool", summary);
                    ev.tool_name = Some("Edit".into());
                    events.push(ev);
                }
            }
            return events;
        }

        // Silently swallow noisy init/metadata frames
        if matches!(
            ty,
            "system" | "rate_limit_event" | "stream_event" | "user" | "step_start" | "thread.started" | "turn.started"
        ) {
            if let Some(err) = v.get("error").and_then(Value::as_str) {
                let lower = err.to_lowercase();
                let kind = if lower.contains("oauth")
                    || lower.contains("authenticate")
                    || lower.contains("login")
                {
                    "auth_error"
                } else {
                    "error"
                };
                events.push(AgentStreamEvent::simple(sid, kind, err));
            }
            return events;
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
                            events.push(AgentStreamEvent::simple(sid, kind, t));
                        }
                    } else if it == "thinking" {
                        if let Some(t) = item.get("thinking").and_then(Value::as_str) {
                            events.push(AgentStreamEvent::simple(sid, "thought", t));
                        }
                    } else if it == "tool_use" {
                        let name = item.get("name").and_then(Value::as_str).unwrap_or("tool");
                        let input = item.get("input").map(|x| x.to_string()).unwrap_or_default();
                        let mut ev = AgentStreamEvent::simple(sid, "tool", input);
                        ev.tool_name = Some(name.into());
                        events.push(ev);
                    }
                }
            }
            return events;
        }

        // Usage / result frame
        if ty == "result" {
            let mut ev = AgentStreamEvent::simple(sid, "usage", "");
            ev.input_tokens = v.get("usage").and_then(|u| u.get("input_tokens")).and_then(Value::as_u64);
            ev.output_tokens = v.get("usage").and_then(|u| u.get("output_tokens")).and_then(Value::as_u64);
            ev.cached_tokens = v
                .get("usage")
                .and_then(|u| u.get("cache_read_input_tokens").or_else(|| u.get("cache_read_tokens")))
                .and_then(Value::as_u64);
            ev.thinking_tokens = v.get("usage").and_then(|u| u.get("thinking_tokens")).and_then(Value::as_u64);
            ev.usage_is_cumulative = Some(false);
            events.push(ev);
            if v.get("is_error").and_then(Value::as_bool) == Some(true) {
                if let Some(res_txt) = v.get("result").and_then(Value::as_str) {
                    let lower = res_txt.to_lowercase();
                    let kind = if lower.contains("authenticate")
                        || lower.contains("oauth")
                        || lower.contains("not logged in")
                    {
                        "auth_error"
                    } else if lower.contains("rate limit") || lower.contains("usage limit") {
                        "quota_error"
                    } else {
                        "error"
                    };
                    events.push(AgentStreamEvent::simple(sid, kind, res_txt));
                }
            }
            return events;
        }

        // OpenCode structured part frames
        if let Some(part) = v.get("part") {
            let pty = part.get("type").and_then(Value::as_str).unwrap_or("");
            if pty == "tool" {
                let name = part.get("tool").and_then(Value::as_str).unwrap_or("tool");
                let state_str = part.get("state").map(|s| s.to_string()).unwrap_or_default();
                let mut ev = AgentStreamEvent::simple(sid, "tool", state_str);
                ev.tool_name = Some(name.into());
                events.push(ev);
                return events;
            }
            if let Some(txt) = part.get("text").and_then(Value::as_str) {
                if !txt.is_empty() {
                    let kind = if pty.contains("reason") || pty.contains("thought") {
                        "thought"
                    } else {
                        "text"
                    };
                    events.push(AgentStreamEvent::simple(sid, kind, txt));
                }
                return events;
            }
        }

        if let Some(txt) = v
            .get("text")
            .or_else(|| v.get("content"))
            .and_then(Value::as_str)
        {
            if !txt.is_empty() {
                let kind = if ty.contains("thought") || ty.contains("reason") {
                    "thought"
                } else {
                    "text"
                };
                events.push(AgentStreamEvent::simple(sid, kind, txt));
            }
            return events;
        }

        return events;
    }

    // Plain-text fallback
    let lower = trimmed.to_lowercase();
    let kind = if lower.contains("failed to authenticate") || lower.contains("oauth session expired")
    {
        "auth_error"
    } else {
        "text"
    };
    let msg = if kind == "auth_error" {
        trimmed.to_string()
    } else {
        format!("{trimmed}\n")
    };
    events.push(AgentStreamEvent::simple(sid, kind, msg));
    events
}

fn emit_parsed_line(app: &AppHandle, sid: &str, line: &str) {
    for ev in parse_line_events(sid, line) {
        let _ = app.emit("handoff-event", ev);
    }
}

/// Launch interactive login in a visible PowerShell window, honoring account config_dir isolation.
pub fn launch_login(provider: &str, config_dir: &str) -> Result<(), String> {
    let mut env_prefix = String::new();
    for (k, v) in account_env_pairs(provider, config_dir) {
        env_prefix.push_str(&format!("$env:{k} = '{}'; ", v.replace('\'', "''")));
    }

    let login_cmd = match provider {
        "claude" => "$env:Path = \"$env:USERPROFILE\\.local\\bin;$env:Path\"; claude auth login",
        "codex" => "codex login",
        "opencode" => "opencode auth login",
        "agy" => "agy",
        "gemini" => "gemini",
        "aider" => "Write-Host 'Set OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY, then run aider.' -ForegroundColor Cyan; aider --version",
        "cursor" => "cursor-agent login",
        "copilot" => "copilot",
        "kiro" => "kiro-cli login",
        _ => return Err(format!("Unknown provider: {provider}")),
    };

    let script = format!("{env_prefix}{login_cmd}");
    Command::new("powershell")
        .args(["-NoExit", "-Command", &script])
        .spawn()
        .map_err(|e| format!("Failed to open login terminal: {e}"))?;
    Ok(())
}

pub fn install_agent(provider: &str) -> Result<(), String> {
    let refresh_path = "$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User') + ';' + \"$env:USERPROFILE\\.local\\bin;$env:APPDATA\\npm\"";
    let script = match provider {
        "claude" => format!("Write-Host 'Installing Claude Code CLI...' -ForegroundColor Green; npm i -g @anthropic-ai/claude-code; {refresh_path}; if ($LASTEXITCODE -eq 0) {{ Write-Host 'Installed! Starting sign-in...' -ForegroundColor Green; claude auth login }} else {{ Write-Host 'Install failed.' -ForegroundColor Red }}"),
        "codex" => format!("Write-Host 'Installing OpenAI Codex CLI...' -ForegroundColor Green; npm i -g @openai/codex; {refresh_path}; if ($LASTEXITCODE -eq 0) {{ Write-Host 'Installed! Starting sign-in...' -ForegroundColor Green; codex login }} else {{ Write-Host 'Install failed.' -ForegroundColor Red }}"),
        "opencode" => format!("Write-Host 'Installing OpenCode CLI...' -ForegroundColor Green; npm i -g opencode-ai; {refresh_path}; if ($LASTEXITCODE -eq 0) {{ Write-Host 'Installed! Starting sign-in...' -ForegroundColor Green; opencode auth login }} else {{ Write-Host 'Install failed.' -ForegroundColor Red }}"),
        "agy" => format!("Write-Host 'Installing Antigravity CLI (agy)...' -ForegroundColor Green; irm https://antigravity.google/cli/install.ps1 | iex; {refresh_path}; Write-Host 'Done! Starting sign-in...' -ForegroundColor Green; agy login"),
        "gemini" => format!("Write-Host 'Installing Google Gemini CLI...' -ForegroundColor Green; npm i -g @google/gemini-cli; {refresh_path}; if ($LASTEXITCODE -eq 0) {{ Write-Host 'Installed! Starting sign-in...' -ForegroundColor Green; gemini }} else {{ Write-Host 'Install failed.' -ForegroundColor Red }}"),
        "aider" => format!("Write-Host 'Installing Aider CLI...' -ForegroundColor Green; pip install aider-install; {refresh_path}; if ($LASTEXITCODE -eq 0) {{ aider-install }} else {{ Write-Host 'Install failed. Ensure Python/pip is installed.' -ForegroundColor Red }}"),
        "cursor" => format!("Write-Host 'Installing Cursor CLI...' -ForegroundColor Green; irm 'https://cursor.com/install?win32=true' | iex; {refresh_path}; cursor-agent login"),
        "copilot" => format!("Write-Host 'Installing GitHub Copilot CLI...' -ForegroundColor Green; npm i -g @github/copilot; {refresh_path}; copilot"),
        "kiro" => format!("Write-Host 'Installing Kiro CLI...' -ForegroundColor Green; irm https://kiro.dev/install.ps1 | iex; {refresh_path}; kiro-cli login"),
        _ => return Err(format!("Unknown provider: {provider}")),
    };
    Command::new("powershell")
        .args(["-NoExit", "-Command", &script])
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffNumStat {
    pub added: u64,
    pub deleted: u64,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuotaItem {
    pub group: String,
    pub label: String,
    pub remaining_pct: u32,
    pub resets_at: String,
}

pub fn parse_agy_usage_tsv(raw: &str) -> Vec<QuotaItem> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let cols: Vec<&str> = line.split('\t').map(str::trim).collect();
        if cols.len() >= 3 {
            let pct_num = cols[2].trim_end_matches('%').parse::<u32>().unwrap_or(0);
            out.push(QuotaItem {
                group: cols[0].to_string(),
                label: cols[1].to_string(),
                remaining_pct: pct_num.min(100),
                resets_at: cols.get(3).copied().unwrap_or("").to_string(),
            });
        }
    }
    out
}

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
                .args([
                    "-NoExit",
                    "-Command",
                    &format!("Set-Location '{}'", target.replace('\'', "''")),
                ])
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".next",
    ".turbo",
    "__pycache__",
    ".venv",
    ".cache",
];

pub fn list_dir(path: &str) -> Result<Vec<FileEntry>, String> {
    let entries = std::fs::read_dir(path).map_err(|e| format!("Cannot read directory: {e}"))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = p.is_dir();
        if is_dir && SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(&name)) {
            continue;
        }
        let size = if is_dir {
            0
        } else {
            entry.metadata().map(|m| m.len()).unwrap_or(0)
        };
        out.push(FileEntry {
            name,
            path: p.to_string_lossy().to_string(),
            is_dir,
            size,
        });
    }
    out.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(out)
}

pub fn read_file_text(path: &str) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > 1_048_576 {
        return Err("File is larger than 1 MB — open in an external editor.".into());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|_| "Binary file — cannot display as text.".into())
}

pub fn save_pasted_file(name: &str, bytes: Vec<u8>) -> Result<String, String> {
    let dir = config_path()
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("pasted");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create attachments dir: {e}"))?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let safe_name: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let final_name = if safe_name.is_empty() {
        format!("file-{ts}.bin")
    } else {
        format!("{ts}-{safe_name}")
    };
    let path = dir.join(final_name);
    std::fs::write(&path, bytes).map_err(|e| format!("Cannot save attachment: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

pub fn read_image_data_url(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    if meta.len() > 8 * 1024 * 1024 {
        return Err("Image too large for inline preview (>8 MB)".into());
    }
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        _ => "image/png",
    };
    Ok(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn save_pasted_image(bytes: Vec<u8>, ext: &str) -> Result<String, String> {
    let clean_ext = match ext.to_lowercase().trim_start_matches('.') {
        "png" | "jpg" | "jpeg" | "webp" | "gif" => {
            ext.to_lowercase().trim_start_matches('.').to_string()
        }
        _ => "png".to_string(),
    };
    save_pasted_file(&format!("paste.{clean_ext}"), bytes)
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

pub fn write_file_text(path: &str, content: &str) -> Result<(), String> {
    std::fs::write(path, content).map_err(|e| format!("Failed to save file: {e}"))
}
