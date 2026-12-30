use super::AgentStreamEvent;
use serde::{Deserialize, Serialize};
use serde_json::Value;
pub fn normalize_effort_key(raw: &str) -> String {
    match raw.trim().to_lowercase().as_str() {
        "minimal" | "min" => "minimal".to_string(),
        "low" => "low".to_string(),
        "medium" | "med" => "medium".to_string(),
        "high" => "high".to_string(),
        "xhigh" | "extra high" | "extra-high" | "extra_high" => "xhigh".to_string(),
        "max" | "maximum" => "max".to_string(),
        other => other.replace(' ', "-"),
    }
}

pub fn effort_sort_rank(effort: &str) -> usize {
    match effort {
        "minimal" => 0,
        "low" => 1,
        "medium" => 2,
        "high" => 3,
        "xhigh" => 4,
        "max" => 5,
        _ => 10,
    }
}

/// Parses `agy models` TSV output (`<id>\t<Display Name (Effort)>`) into:
/// - deduplicated base model display names in discovery order
/// - exact supported effort keys per base model (canonically sorted)
/// - exact raw CLI/ACP model IDs per `(base model, effort key)`
pub fn parse_agy_models_tsv_detailed(
    raw: &str,
) -> (
    Vec<String>,
    std::collections::HashMap<String, Vec<String>>,
    std::collections::HashMap<String, std::collections::HashMap<String, String>>,
) {
    let mut seen = std::collections::HashSet::new();
    let mut discovered = Vec::new();
    let mut efforts_by_model: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let mut ids_by_model: std::collections::HashMap<String, std::collections::HashMap<String, String>> =
        std::collections::HashMap::new();

    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty()
            || t.to_lowercase().starts_with("available")
            || t.to_lowercase().starts_with("usage")
            || t.to_lowercase().starts_with("fetching")
        {
            continue;
        }
        // `agy models` outputs TSV: `<id>\t<Display Name (Effort)>`
        let (raw_id, display) = match t.split_once('\t') {
            Some((id, rest)) => (id.trim(), rest.rsplit('\t').next().unwrap_or(rest).trim()),
            None => ("", t),
        };
        let (base, effort_opt) = if let Some((b, rest)) = display.split_once(" (") {
            let eff = rest.trim_end_matches(')').trim();
            (b.trim().to_string(), (!eff.is_empty()).then(|| normalize_effort_key(eff)))
        } else {
            (display.trim().to_string(), None)
        };
        if base.is_empty() || base.contains(':') {
            continue;
        }
        if seen.insert(base.clone()) {
            discovered.push(base.clone());
        }
        let eff_list = efforts_by_model.entry(base.clone()).or_default();
        if let Some(eff) = effort_opt {
            if !eff_list.iter().any(|e| e == &eff) {
                eff_list.push(eff.clone());
            }
            if !raw_id.is_empty() {
                ids_by_model
                    .entry(base)
                    .or_default()
                    .insert(eff, raw_id.to_string());
            }
        } else if !raw_id.is_empty() {
            ids_by_model
                .entry(base)
                .or_default()
                .insert(String::new(), raw_id.to_string());
        }
    }

    for list in efforts_by_model.values_mut() {
        list.sort_by_key(|e| effort_sort_rank(e));
    }

    (discovered, efforts_by_model, ids_by_model)
}

#[cfg(test)]
pub fn parse_agy_models_tsv(raw: &str) -> Vec<String> {
    parse_agy_models_tsv_detailed(raw).0
}


pub fn compatible_resume_id<'a>(provider: &str, raw: Option<&'a str>) -> Option<&'a str> {
    let rid = raw.map(str::trim).filter(|s| !s.is_empty())?;
    match provider {
        "opencode" => rid.starts_with("ses").then_some(rid),
        // OpenCode session IDs always start with `ses_`; never feed them to other CLIs
        _ => (!rid.starts_with("ses_")).then_some(rid),
    }
}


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
                if stype == "subagent" && (state == "RUNNING" || state == "STARTED" || state == "DONE" || state == "ERROR") {
                    let info = su.get("subagent_info").or_else(|| su.get("tool_info"));
                    let name = su
                        .get("tool_name")
                        .or_else(|| su.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("Subagent");
                    let role = info
                        .and_then(|i| {
                            i.get("role")
                                .or_else(|| i.get("Role"))
                                .or_else(|| i.get("name"))
                        })
                        .and_then(Value::as_str)
                        .map(String::from);
                    let id = su
                        .get("step_id")
                        .or_else(|| su.get("id"))
                        .and_then(Value::as_str)
                        .map(String::from);
                    let payload = info.map(|x| x.to_string()).unwrap_or_default();
                    let mut ev = AgentStreamEvent::simple(
                        sid,
                        if state == "RUNNING" || state == "STARTED" { "tool" } else { "tool" },
                        payload,
                    );
                    ev.tool_name = Some(name.into());
                    ev.tool_id = id;
                    ev.tool_status = Some(match state {
                        "DONE" => "done".into(),
                        "ERROR" => "error".into(),
                        _ => "running".into(),
                    });
                    ev.is_subagent = Some(true);
                    ev.subagent_role = role;
                    events.push(ev);
                } else if (stype == "tool" || stype == "tool_call") && state == "DONE" {
                    let name = su
                        .get("tool_name")
                        .or_else(|| su.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(stype);
                    let input = su
                        .get("tool_info")
                        .and_then(|ti| ti.get("parameters"))
                        .or_else(|| su.get("tool_input"))
                        .or_else(|| su.get("input"))
                        .map(|x| x.to_string())
                        .unwrap_or_default();
                    let mut ev = AgentStreamEvent::simple(sid, "tool", input);
                    ev.tool_name = Some(name.into());
                    ev.tool_status = Some("done".into());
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
                        let inp_val = item.get("input");
                        let input = inp_val.map(|x| x.to_string()).unwrap_or_default();
                        let lower_name = name.to_lowercase();
                        let is_sub = matches!(
                            lower_name.as_str(),
                            "task" | "agent" | "subagent" | "invoke_subagent"
                        );
                        let mut ev = AgentStreamEvent::simple(sid, "tool", input);
                        ev.tool_name = Some(name.into());
                        ev.tool_id = item.get("id").and_then(Value::as_str).map(String::from);
                        if is_sub {
                            ev.is_subagent = Some(true);
                            ev.subagent_role = inp_val
                                .and_then(|o| {
                                    o.get("subagent_type")
                                        .or_else(|| o.get("role"))
                                        .or_else(|| o.get("Role"))
                                        .or_else(|| o.get("description"))
                                })
                                .and_then(Value::as_str)
                                .map(String::from);
                        }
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
                let state_obj = part.get("state");
                let state_str = state_obj.map(|s| s.to_string()).unwrap_or_default();
                let lower_name = name.to_lowercase();
                let is_sub = matches!(lower_name.as_str(), "task" | "agent" | "subagent")
                    || lower_name.contains("subagent");
                let mut ev = AgentStreamEvent::simple(sid, "tool", state_str);
                ev.tool_name = Some(name.into());
                ev.tool_status = state_obj
                    .and_then(|s| s.get("status"))
                    .and_then(Value::as_str)
                    .map(|st| match st {
                        "completed" | "done" => "done".into(),
                        "error" | "failed" => "error".into(),
                        _ => "running".into(),
                    });
                if is_sub {
                    ev.is_subagent = Some(true);
                    ev.subagent_role = state_obj
                        .and_then(|s| s.get("input"))
                        .and_then(|i| {
                            i.get("subagent_type")
                                .or_else(|| i.get("role"))
                                .or_else(|| i.get("description"))
                        })
                        .and_then(Value::as_str)
                        .map(String::from);
                }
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


