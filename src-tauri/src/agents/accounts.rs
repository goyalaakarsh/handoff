use super::{build_cli_cmd, find_command_path, provider_bin_name, HandoffConfig};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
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


