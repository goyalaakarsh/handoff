//! Unified Extensions Manager backend for Handoff:
//! - MCP servers across Claude (`~/.claude.json` / `.mcp.json`), OpenCode (`~/.config/opencode/opencode.json`), and Codex (`~/.codex/config.toml`)
//! - Skills (`SKILL.md`) across `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, and workspace skills
//! - Installed Plugins across `~/.claude/plugins`
//! - Workspace Rules (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`)
//! All writes create a `.bak` backup and use atomic temp-file replacement.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const EXT_CACHE_TTL: Duration = Duration::from_secs(15);
static EXT_CACHE: OnceLock<Mutex<HashMap<String, (Instant, ExtensionsSnapshot)>>> =
    OnceLock::new();

fn invalidate_extensions_cache() {
    if let Some(m) = EXT_CACHE.get() {
        if let Ok(mut g) = m.lock() {
            g.clear();
        }
    }
}

fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn write_with_backup(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if path.exists() {
        let bak = path.with_extension(format!(
            "{}.bak",
            path.extension().and_then(|e| e.to_str()).unwrap_or("cfg")
        ));
        let _ = std::fs::copy(path, bak);
    }
    let tmp = path.with_extension("handoff.tmp");
    std::fs::write(&tmp, content).map_err(|e| e.to_string())?;
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(path);
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerEntry {
    pub id: String,
    pub name: String,
    pub source: String, // "claude" | "opencode" | "codex" | "workspace"
    pub config_path: String,
    pub transport: String, // "stdio" | "remote"
    pub target: String,    // command or URL
    pub args: Vec<String>,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillEntry {
    pub name: String,
    pub description: String,
    pub source: String, // "agents" | "claude" | "codex" | "workspace"
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginEntry {
    pub name: String,
    pub version: String,
    pub source: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleFileEntry {
    pub name: String,
    pub path: String,
    pub exists: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionsSnapshot {
    pub mcp_servers: Vec<McpServerEntry>,
    pub skills: Vec<SkillEntry>,
    pub plugins: Vec<PluginEntry>,
    pub rule_files: Vec<RuleFileEntry>,
}

fn read_json_mcp_file(path: &Path, source: &str, key_name: &str) -> Vec<McpServerEntry> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(obj) = val.get(key_name).and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (name, cfg) in obj {
        let is_remote = cfg.get("url").is_some()
            || cfg.get("type").and_then(Value::as_str) == Some("remote")
            || cfg.get("type").and_then(Value::as_str) == Some("sse")
            || cfg.get("type").and_then(Value::as_str) == Some("http");
        let target = if is_remote {
            cfg.get("url").and_then(Value::as_str).unwrap_or("").to_string()
        } else {
            cfg.get("command")
                .map(|c| {
                    if let Some(arr) = c.as_array() {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join(" ")
                    } else {
                        c.as_str().unwrap_or("").to_string()
                    }
                })
                .unwrap_or_default()
        };
        let args = cfg
            .get("args")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        let enabled = !cfg
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && cfg.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        out.push(McpServerEntry {
            id: format!("{source}::{name}"),
            name: name.clone(),
            source: source.to_string(),
            config_path: path.to_string_lossy().to_string(),
            transport: if is_remote { "remote".into() } else { "stdio".into() },
            target,
            args,
            enabled,
        });
    }
    out
}

fn read_codex_mcp_toml(path: &Path) -> Vec<McpServerEntry> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut cur_name: Option<String> = None;
    let mut cur_cmd = String::new();
    let mut cur_url = String::new();
    let mut cur_enabled = true;

    let flush = |name: &mut Option<String>,
                 cmd: &mut String,
                 url: &mut String,
                 enabled: &mut bool,
                 out: &mut Vec<McpServerEntry>| {
        if let Some(n) = name.take() {
            let is_remote = !url.is_empty();
            out.push(McpServerEntry {
                id: format!("codex::{n}"),
                name: n,
                source: "codex".into(),
                config_path: path.to_string_lossy().to_string(),
                transport: if is_remote { "remote".into() } else { "stdio".into() },
                target: if is_remote { url.clone() } else { cmd.clone() },
                args: Vec::new(),
                enabled: *enabled,
            });
            cmd.clear();
            url.clear();
            *enabled = true;
        }
    };

    for line in raw.lines() {
        let t = line.trim();
        if t.starts_with('[') && t.ends_with(']') {
            flush(&mut cur_name, &mut cur_cmd, &mut cur_url, &mut cur_enabled, &mut out);
            let inner = &t[1..t.len() - 1];
            if let Some(rest) = inner.strip_prefix("mcp_servers.") {
                let n = rest.split('.').next().unwrap_or(rest).trim().trim_matches('"');
                if !n.is_empty() {
                    cur_name = Some(n.to_string());
                }
            }
            continue;
        }
        if cur_name.is_some() {
            if let Some(v) = t.strip_prefix("command").and_then(|s| s.trim_start().strip_prefix('=')) {
                cur_cmd = v.trim().trim_matches('"').trim_matches('\'').to_string();
            } else if let Some(v) = t.strip_prefix("url").and_then(|s| s.trim_start().strip_prefix('=')) {
                cur_url = v.trim().trim_matches('"').trim_matches('\'').to_string();
            } else if let Some(v) = t.strip_prefix("enabled").and_then(|s| s.trim_start().strip_prefix('=')) {
                cur_enabled = v.trim() != "false";
            }
        }
    }
    flush(&mut cur_name, &mut cur_cmd, &mut cur_url, &mut cur_enabled, &mut out);
    out
}

fn parse_skill_frontmatter(path: &Path) -> (String, String) {
    let fallback_name = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("skill")
        .to_string();
    let Ok(raw) = std::fs::read_to_string(path) else {
        return (fallback_name, String::new());
    };
    let mut name = fallback_name;
    let mut desc = String::new();
    let mut in_fm = false;
    for (idx, line) in raw.lines().enumerate() {
        let t = line.trim();
        if idx == 0 && t == "---" {
            in_fm = true;
            continue;
        }
        if in_fm {
            if t == "---" {
                break;
            }
            if let Some(v) = t.strip_prefix("name:") {
                let n = v.trim().trim_matches('"').trim_matches('\'');
                if !n.is_empty() {
                    name = n.to_string();
                }
            } else if let Some(v) = t.strip_prefix("description:") {
                desc = v.trim().trim_matches('"').trim_matches('\'').to_string();
            }
        }
    }
    (name, desc)
}

fn scan_skills_dir(dir: &Path, source: &str) -> Vec<SkillEntry> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let skill_md = p.join("SKILL.md");
        if skill_md.is_file() {
            let (name, description) = parse_skill_frontmatter(&skill_md);
            out.push(SkillEntry {
                name,
                description,
                source: source.to_string(),
                path: skill_md.to_string_lossy().to_string(),
            });
        }
    }
    out
}

fn scan_claude_plugins(home: &Path) -> Vec<PluginEntry> {
    let installed_path = home.join(".claude").join("plugins").join("installed_plugins.json");
    let Ok(raw) = std::fs::read_to_string(&installed_path) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(plugins) = val.get("plugins").and_then(Value::as_object) {
        for (key, v) in plugins {
            let version = v
                .as_array()
                .and_then(|a| a.first())
                .and_then(|item| item.get("version"))
                .and_then(Value::as_str)
                .unwrap_or("installed")
                .to_string();
            let path = v
                .as_array()
                .and_then(|a| a.first())
                .and_then(|item| item.get("installPath"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            out.push(PluginEntry {
                name: key.clone(),
                version,
                source: "claude".into(),
                path,
            });
        }
    }
    out
}

pub fn scan_extensions(workspace_cwd: Option<&str>) -> ExtensionsSnapshot {
    let cache_key = workspace_cwd.unwrap_or("").trim().to_lowercase();
    let cache = EXT_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(g) = cache.lock() {
        if let Some((ts, snap)) = g.get(&cache_key) {
            if ts.elapsed() < EXT_CACHE_TTL {
                return snap.clone();
            }
        }
    }
    let home = home_dir();
    let mut mcp_servers = Vec::new();

    // Global MCP configs
    mcp_servers.extend(read_json_mcp_file(&home.join(".claude.json"), "claude", "mcpServers"));
    mcp_servers.extend(read_json_mcp_file(
        &home.join(".config").join("opencode").join("opencode.json"),
        "opencode",
        "mcp",
    ));
    mcp_servers.extend(read_codex_mcp_toml(&home.join(".codex").join("config.toml")));

    // Workspace .mcp.json
    if let Some(cwd) = workspace_cwd.filter(|s| !s.trim().is_empty()) {
        mcp_servers.extend(read_json_mcp_file(&Path::new(cwd).join(".mcp.json"), "workspace", "mcpServers"));
    }

    // Skills
    let mut skills = Vec::new();
    skills.extend(scan_skills_dir(&home.join(".agents").join("skills"), "agents"));
    skills.extend(scan_skills_dir(&home.join(".claude").join("skills"), "claude"));
    skills.extend(scan_skills_dir(&home.join(".codex").join("skills"), "codex"));
    if let Some(cwd) = workspace_cwd.filter(|s| !s.trim().is_empty()) {
        skills.extend(scan_skills_dir(&Path::new(cwd).join(".claude").join("skills"), "workspace"));
        skills.extend(scan_skills_dir(&Path::new(cwd).join(".agents").join("skills"), "workspace"));
    }
    skills.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    // Plugins
    let plugins = scan_claude_plugins(&home);

    // Workspace Rule files
    let mut rule_files = Vec::new();
    if let Some(cwd) = workspace_cwd.filter(|s| !s.trim().is_empty()) {
        let root = Path::new(cwd);
        for fname in ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".cursorrules"] {
            let p = root.join(fname);
            let exists = p.is_file();
            let size = if exists {
                std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0)
            } else {
                0
            };
            rule_files.push(RuleFileEntry {
                name: fname.to_string(),
                path: p.to_string_lossy().to_string(),
                exists,
                size,
            });
        }
    }

    let snap = ExtensionsSnapshot {
        mcp_servers,
        skills,
        plugins,
        rule_files,
    };
    if let Ok(mut g) = cache.lock() {
        if g.len() > 8 {
            g.clear();
        }
        g.insert(cache_key, (Instant::now(), snap.clone()));
    }
    snap
}

fn codex_upsert_mcp_toml(
    path: &Path,
    name: &str,
    transport: &str,
    target: &str,
    args: &[String],
) -> Result<(), String> {
    let existing = if path.exists() {
        std::fs::read_to_string(path).map_err(|e| e.to_string())?
    } else {
        String::new()
    };
    let cleaned = codex_remove_mcp_section(&existing, name);
    let mut block = format!("\n[mcp_servers.{name}]\n");
    if transport == "remote" {
        block.push_str(&format!("url = \"{}\"\n", target.trim().replace('"', "\\\"")));
    } else {
        block.push_str(&format!("command = \"{}\"\n", target.trim().replace('"', "\\\"")));
        if !args.is_empty() {
            let quoted: Vec<String> = args
                .iter()
                .map(|a| format!("\"{}\"", a.replace('"', "\\\"")))
                .collect();
            block.push_str(&format!("args = [{}]\n", quoted.join(", ")));
        }
    }
    let updated = format!("{}\n{}", cleaned.trim_end(), block.trim_start());
    write_with_backup(path, &updated)
}

fn codex_remove_mcp_section(raw: &str, name: &str) -> String {
    let target_hdr = format!("[mcp_servers.{name}]");
    let target_sub = format!("[mcp_servers.{name}.");
    let mut out = Vec::new();
    let mut skip = false;
    for line in raw.lines() {
        let t = line.trim();
        if t.starts_with('[') && t.ends_with(']') {
            if t == target_hdr || t.starts_with(&target_sub) {
                skip = true;
                continue;
            }
            skip = false;
        }
        if !skip {
            out.push(line);
        }
    }
    out.join("\n")
}

pub fn upsert_mcp_server(
    source: &str,
    workspace_cwd: Option<&str>,
    name: &str,
    transport: &str,
    target: &str,
    args: Vec<String>,
) -> Result<(), String> {
    invalidate_extensions_cache();
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("MCP server name cannot be empty.".into());
    }
    let home = home_dir();
    if source == "codex" {
        let path = home.join(".codex").join("config.toml");
        return codex_upsert_mcp_toml(&path, clean_name, transport, target, &args);
    }
    let (path, root_key, is_opencode) = match source {
        "claude" => (home.join(".claude.json"), "mcpServers", false),
        "opencode" => (
            home.join(".config").join("opencode").join("opencode.json"),
            "mcp",
            true,
        ),
        "workspace" => {
            let cwd = workspace_cwd
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "Workspace path required.".to_string())?;
            (Path::new(cwd).join(".mcp.json"), "mcpServers", false)
        }
        other => return Err(format!("Writing MCP server for `{other}` is not supported yet.")),
    };

    let mut root: Value = if path.exists() {
        let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))?
    } else {
        json!({})
    };

    let entry = if is_opencode {
        if transport == "remote" {
            json!({ "type": "remote", "url": target.trim(), "enabled": true })
        } else {
            let mut cmd_arr = vec![Value::String(target.trim().to_string())];
            for a in args {
                cmd_arr.push(Value::String(a));
            }
            json!({ "type": "local", "command": cmd_arr, "enabled": true })
        }
    } else if transport == "remote" {
        json!({ "type": "http", "url": target.trim() })
    } else {
        json!({ "command": target.trim(), "args": args })
    };

    if root.get(root_key).and_then(Value::as_object).is_none() {
        root[root_key] = json!({});
    }
    root[root_key][clean_name] = entry;
    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    write_with_backup(&path, &pretty)
}

pub fn remove_mcp_server(source: &str, config_path: &str, name: &str) -> Result<(), String> {
    invalidate_extensions_cache();
    let path = Path::new(config_path);
    if !path.exists() {
        return Err("Config file not found.".into());
    }
    if source == "codex" {
        let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        let updated = codex_remove_mcp_section(&raw, name);
        return write_with_backup(path, &updated);
    }
    let root_key = if source == "opencode" {
        "mcp"
    } else if source == "claude" || source == "workspace" {
        "mcpServers"
    } else {
        return Err(format!("Removing MCP server for `{source}` is not supported yet."));
    };
    let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut root: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    if let Some(map) = root.get_mut(root_key).and_then(Value::as_object_mut) {
        map.remove(name);
    }
    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    write_with_backup(path, &pretty)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpPingResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub detail: String,
}

pub fn toggle_mcp_server(
    source: &str,
    config_path: &str,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    invalidate_extensions_cache();
    let path = Path::new(config_path);
    if !path.exists() {
        return Err("Config file not found.".into());
    }
    let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    if source == "codex" {
        let target_hdr = format!("[mcp_servers.{name}]");
        let mut out = Vec::new();
        let mut in_sec = false;
        let mut wrote_enabled = false;
        for line in raw.lines() {
            let t = line.trim();
            if t.starts_with('[') && t.ends_with(']') {
                if in_sec && !wrote_enabled {
                    out.push(format!("enabled = {enabled}"));
                    wrote_enabled = true;
                }
                in_sec = t == target_hdr;
                out.push(line.to_string());
                continue;
            }
            if in_sec && t.starts_with("enabled") && t.contains('=') {
                out.push(format!("enabled = {enabled}"));
                wrote_enabled = true;
                continue;
            }
            out.push(line.to_string());
        }
        if in_sec && !wrote_enabled {
            out.push(format!("enabled = {enabled}"));
        }
        return write_with_backup(path, &out.join("\n"));
    }

    let root_key = if source == "opencode" {
        "mcp"
    } else {
        "mcpServers"
    };
    let mut root: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    if let Some(entry) = root
        .get_mut(root_key)
        .and_then(Value::as_object_mut)
        .and_then(|m| m.get_mut(name))
        .and_then(Value::as_object_mut)
    {
        if source == "opencode" {
            entry.insert("enabled".into(), Value::Bool(enabled));
        } else {
            entry.insert("disabled".into(), Value::Bool(!enabled));
        }
    }
    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    write_with_backup(path, &pretty)
}

pub fn ping_mcp_server(transport: &str, target: &str) -> McpPingResult {
    let start = std::time::Instant::now();
    let t = target.trim();
    if t.is_empty() {
        return McpPingResult {
            ok: false,
            latency_ms: 0,
            detail: "Empty target".into(),
        };
    }
    if transport == "remote" {
        let out = crate::agents::silent_cmd("curl.exe")
            .args(["-sS", "-I", "--max-time", "4", "-o", "NUL", "-w", "%{http_code}", t])
            .output();
        let ms = start.elapsed().as_millis() as u64;
        return match out {
            Ok(o) => {
                let code = String::from_utf8_lossy(&o.stdout).trim().to_string();
                let ok = !code.is_empty() && code != "000";
                McpPingResult {
                    ok,
                    latency_ms: ms,
                    detail: if ok {
                        format!("HTTP {code} ({ms} ms)")
                    } else {
                        "Unreachable".into()
                    },
                }
            }
            Err(e) => McpPingResult {
                ok: false,
                latency_ms: ms,
                detail: e.to_string(),
            },
        };
    }
    let cmd_bin = t.split_whitespace().next().unwrap_or(t);
    let exists_fs = Path::new(cmd_bin).exists();
    let found = if exists_fs {
        true
    } else {
        crate::agents::silent_cmd("where.exe")
            .arg(cmd_bin)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    };
    let ms = start.elapsed().as_millis() as u64;
    McpPingResult {
        ok: found,
        latency_ms: ms,
        detail: if found {
            format!("Found `{cmd_bin}` ({ms} ms)")
        } else {
            format!("Missing `{cmd_bin}`")
        },
    }
}

pub fn sync_rules_files(workspace_cwd: &str, source_name: &str) -> Result<Vec<String>, String> {
    invalidate_extensions_cache();
    let root = Path::new(workspace_cwd);
    let src = root.join(source_name);
    if !src.is_file() {
        return Err(format!("{source_name} does not exist in workspace."));
    }
    let content = std::fs::read_to_string(&src).map_err(|e| e.to_string())?;
    let mut updated = Vec::new();
    for target_name in ["AGENTS.md", "CLAUDE.md", "GEMINI.md"] {
        if target_name.eq_ignore_ascii_case(source_name) {
            continue;
        }
        let target = root.join(target_name);
        write_with_backup(&target, &content)?;
        updated.push(target_name.to_string());
    }
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_skill_frontmatter_and_mcp_json() {
        let tmp = std::env::temp_dir().join(format!("ho_ext_test_{}", uuid::Uuid::new_v4()));
        let sdir = tmp.join("my-skill");
        std::fs::create_dir_all(&sdir).unwrap();
        let md = sdir.join("SKILL.md");
        std::fs::write(&md, "---\nname: My Skill\ndescription: Does cool stuff\n---\n# Body").unwrap();
        let (n, d) = parse_skill_frontmatter(&md);
        assert_eq!(n, "My Skill");
        assert_eq!(d, "Does cool stuff");

        let mcp_path = tmp.join(".mcp.json");
        std::fs::write(&mcp_path, r#"{"mcpServers":{"fs":{"command":"npx","args":["-y","server"]}}}"#).unwrap();
        let list = read_json_mcp_file(&mcp_path, "workspace", "mcpServers");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "fs");
        assert_eq!(list[0].transport, "stdio");

        // Codex TOML upsert + remove roundtrip
        let toml_path = tmp.join("config.toml");
        std::fs::write(&toml_path, "[general]\nmodel = \"gpt-5\"\n").unwrap();
        codex_upsert_mcp_toml(&toml_path, "context7", "stdio", "npx", &["-y".into(), "ctx".into()]).unwrap();
        let parsed = read_codex_mcp_toml(&toml_path);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "context7");
        let after_rm = codex_remove_mcp_section(&std::fs::read_to_string(&toml_path).unwrap(), "context7");
        assert!(!after_rm.contains("[mcp_servers.context7]"));
        assert!(after_rm.contains("[general]"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
