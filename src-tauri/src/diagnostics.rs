//! Built-in Provider Diagnostics runner for Handoff.
//! Tests installed CLI version, auth status, ACP `initialize` handshake (for ACP providers),
//! and sample NDJSON event parsing so upstream CLI updates are caught immediately.

use crate::acp::{build_initialize_request, parse_acp_line, AcpUpdate};
use crate::acp_pool::is_acp_provider;
use crate::agents::{
    check_account_auth, find_command_path, parse_line_events, provider_bin_name, silent_cmd,
    HandoffConfig,
};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::process::Stdio;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticCheck {
    pub name: String,
    pub ok: bool,
    pub detail: String,
    pub remediation: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderDiagnosticReport {
    pub provider: String,
    pub installed: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub healthy: bool,
    pub checks: Vec<DiagnosticCheck>,
}

fn sample_parser_check(provider: &str) -> DiagnosticCheck {
    let sample = match provider {
        "agy" => r#"{"event":"step_update","step_update":{"conversation_id":"diag-1","text_delta":"ok"}}"#,
        "opencode" => r#"{"type":"text","sessionID":"ses_diag","part":{"type":"text","text":"ok"}}"#,
        "claude" => r#"{"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}"#,
        "codex" => r#"{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}"#,
        _ => r#"{"text":"ok"}"#,
    };
    let events = parse_line_events("diag", sample);
    let ok = events.iter().any(|e| e.kind == "text" && e.content.contains("ok"));
    DiagnosticCheck {
        name: "Parser self-check".into(),
        ok,
        detail: if ok {
            format!("Parsed {} event(s) cleanly", events.len())
        } else {
            "Sample JSON frame did not produce a text event".into()
        },
        remediation: if ok {
            None
        } else {
            Some("Update Handoff parser for this provider's latest JSON schema.".into())
        },
    }
}

fn probe_acp_handshake(exe: &str) -> DiagnosticCheck {
    let start = Instant::now();
    let lower = exe.to_lowercase();
    let mut cmd = if lower.ends_with(".ps1") {
        let mut c = silent_cmd("powershell");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", exe, "acp"]);
        c
    } else if lower.ends_with(".cmd") || lower.ends_with(".bat") {
        if let Some((real_prog, prefix_args)) = crate::agents::resolve_cmd_shim(exe) {
            let mut c = silent_cmd(&real_prog);
            c.args(&prefix_args);
            c.arg("acp");
            c
        } else {
            let mut c = silent_cmd("cmd");
            c.args(["/C", exe, "acp"]);
            c
        }
    } else {
        let mut c = silent_cmd(exe);
        c.arg("acp");
        c
    };

    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let Ok(mut child) = cmd.spawn() else {
        return DiagnosticCheck {
            name: "ACP handshake".into(),
            ok: false,
            detail: "Failed to spawn `acp` subcommand".into(),
            remediation: Some("Verify CLI supports `acp` or rely on One-Shot fallback.".into()),
        };
    };

    let init_ok = if let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take())
    {
        let _ = stdin.write_all(build_initialize_request(1).as_bytes());
        let _ = stdin.flush();
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            let mut ok = false;
            for _ in 0..20 {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if matches!(parse_acp_line(&line), AcpUpdate::InitOk { .. }) {
                            ok = true;
                            break;
                        }
                    }
                }
            }
            let _ = tx.send(ok);
        });
        rx.recv_timeout(Duration::from_secs(6)).unwrap_or(false)
    } else {
        false
    };

    let _ = child.kill();
    let _ = child.wait();
    let ms = start.elapsed().as_millis();

    DiagnosticCheck {
        name: "ACP handshake".into(),
        ok: init_ok,
        detail: if init_ok {
            format!("initialize OK ({ms}ms)")
        } else {
            format!("No valid ACP initialize response ({ms}ms)")
        },
        remediation: if init_ok {
            None
        } else {
            Some("Handoff will automatically fall back to One-Shot mode for this CLI.".into())
        },
    }
}

pub fn diagnose_provider(provider: &str, cfg: &HandoffConfig) -> ProviderDiagnosticReport {
    let ov = cfg.binary_overrides.get(provider).map(String::as_str);
    let bin = provider_bin_name(provider);
    let resolved = find_command_path(bin, ov).or_else(|| {
        if provider == "cursor" {
            find_command_path("agent", None)
        } else {
            None
        }
    });

    let mut checks = Vec::new();
    let Some(exe) = resolved else {
        checks.push(DiagnosticCheck {
            name: "Binary".into(),
            ok: false,
            detail: format!("`{bin}` not found on PATH"),
            remediation: Some("Install the CLI or set a custom binary path in Settings.".into()),
        });
        return ProviderDiagnosticReport {
            provider: provider.into(),
            installed: false,
            resolved_path: None,
            version: None,
            healthy: false,
            checks,
        };
    };

    let version = silent_cmd(&exe)
        .arg("--version")
        .output()
        .ok()
        .map(|o| {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if s.is_empty() {
                String::from_utf8_lossy(&o.stderr).trim().to_string()
            } else {
                s
            }
        })
        .map(|s| s.lines().next().unwrap_or("").to_string())
        .filter(|s| !s.is_empty());

    checks.push(DiagnosticCheck {
        name: "Binary & version".into(),
        ok: version.is_some(),
        detail: version.clone().unwrap_or_else(|| "Version probe returned empty".into()),
        remediation: if version.is_some() {
            None
        } else {
            Some("Verify the executable runs cleanly from a terminal.".into())
        },
    });

    let auth = check_account_auth(provider, "", cfg);
    checks.push(DiagnosticCheck {
        name: "Auth status".into(),
        ok: auth.logged_in,
        detail: auth.detail,
        remediation: if auth.logged_in {
            None
        } else {
            Some("Click Sign In in Providers & Auth to authenticate this CLI.".into())
        },
    });

    if is_acp_provider(provider) {
        checks.push(probe_acp_handshake(&exe));
    }

    checks.push(sample_parser_check(provider));

    let healthy = checks.iter().all(|c| c.ok);
    ProviderDiagnosticReport {
        provider: provider.into(),
        installed: true,
        resolved_path: Some(exe),
        version,
        healthy,
        checks,
    }
}

pub fn diagnose_all_providers(cfg: &HandoffConfig) -> Vec<ProviderDiagnosticReport> {
    let providers = [
        "agy", "opencode", "claude", "codex", "gemini", "aider", "cursor", "copilot", "kiro",
    ];
    providers
        .iter()
        .map(|p| diagnose_provider(p, cfg))
        .collect()
}
