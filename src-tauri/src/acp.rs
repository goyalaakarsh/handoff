//! Clean, zero-dependency Agent Client Protocol (ACP) JSON-RPC 2.0 framing & parser.
//! Used for warm persistent bidirectional sessions with `agy acp`, `opencode acp`, and `kiro-cli`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcpPermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AcpUpdate {
    InitOk {
        capabilities: Value,
    },
    SessionId(String),
    Text(String),
    Thought(String),
    ToolCall {
        id: String,
        name: String,
        input: String,
        kind: String,
    },
    ToolCallUpdate {
        id: String,
        status: String,
        output: String,
        exit_code: Option<i32>,
        diff: Option<String>,
    },
    Usage {
        input_tokens: Option<u64>,
        output_tokens: Option<u64>,
        cached_tokens: Option<u64>,
        thinking_tokens: Option<u64>,
    },
    Plan(String),
    PermissionRequest {
        id: Value,
        description: String,
        options: Vec<AcpPermissionOption>,
        raw_input: String,
        kind: String,
    },
    QuestionRequest {
        id: Value,
        question: String,
        options: Vec<String>,
    },
    Done {
        stop_reason: String,
    },
    Error {
        id: Option<Value>,
        code: i64,
        message: String,
    },
    Unknown,
}

/// Build an ACP `initialize` JSON-RPC 2.0 request line.
pub fn build_initialize_request(id: u64) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "initialize",
        "params": {
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": { "readTextFile": true, "writeTextFile": true },
                "terminal": true
            },
            "clientInfo": {
                "name": "Handoff",
                "version": env!("CARGO_PKG_VERSION")
            }
        }
    });
    format!("{payload}\n")
}

/// Build an ACP `session/new` JSON-RPC 2.0 request line.
pub fn build_session_new_request(id: u64, cwd: &str) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/new",
        "params": {
            "cwd": cwd,
            "mcpServers": []
        }
    });
    format!("{payload}\n")
}

/// Build an ACP `session/load` JSON-RPC 2.0 request line to resume an existing session.
pub fn build_session_load_request(id: u64, session_id: &str, cwd: &str) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/load",
        "params": {
            "sessionId": session_id,
            "cwd": cwd,
            "mcpServers": []
        }
    });
    format!("{payload}\n")
}

/// Build an ACP `session/set_mode` JSON-RPC 2.0 request line.
pub fn build_set_mode_request(id: u64, session_id: &str, mode_id: &str) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/set_mode",
        "params": {
            "sessionId": session_id,
            "modeId": mode_id
        }
    });
    format!("{payload}\n")
}

/// Build an ACP `session/set_model` JSON-RPC 2.0 request line.
pub fn build_set_model_request(id: u64, session_id: &str, model_id: &str) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/set_model",
        "params": {
            "sessionId": session_id,
            "modelId": model_id
        }
    });
    format!("{payload}\n")
}

/// Build an ACP `session/prompt` JSON-RPC 2.0 request line.
pub fn build_prompt_request(id: u64, session_id: &str, text: &str) -> String {
    build_prompt_request_with_blocks(id, session_id, vec![json!({ "type": "text", "text": text })])
}

/// Build an ACP `session/prompt` request with arbitrary content blocks (text, image, resource).
pub fn build_prompt_request_with_blocks(id: u64, session_id: &str, blocks: Vec<Value>) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/prompt",
        "params": {
            "sessionId": session_id,
            "prompt": blocks
        }
    });
    format!("{payload}\n")
}

/// Build an ACP `session/request_permission` JSON-RPC 2.0 response line.
pub fn build_permission_response(id: &Value, option_id: &str) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "outcome": {
                "outcome": "selected",
                "optionId": option_id
            }
        }
    });
    format!("{payload}\n")
}

/// Build an ACP `session/request_permission` cancelled response line.
pub fn build_permission_cancelled_response(id: &Value) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "outcome": {
                "outcome": "cancelled"
            }
        }
    });
    format!("{payload}\n")
}

/// Build an ACP response line for a server-to-client question / elicitation request.
pub fn build_question_response(id: &Value, answer: &str) -> String {
    let trimmed = answer.trim();
    let payload = if trimmed.is_empty() {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "action": "cancel",
                "cancelled": true,
                "answer": ""
            }
        })
    } else {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "action": "accept",
                "cancelled": false,
                "answer": trimmed,
                "content": { "answer": trimmed }
            }
        })
    };
    format!("{payload}\n")
}

/// Build an ACP `session/cancel` JSON-RPC 2.0 notification line.
pub fn build_cancel_notification(session_id: &str) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "method": "session/cancel",
        "params": {
            "sessionId": session_id
        }
    });
    format!("{payload}\n")
}

fn extract_content_text(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        return s.to_string();
    }
    if let Some(s) = v.get("text").and_then(Value::as_str) {
        return s.to_string();
    }
    if let Some(arr) = v.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(t) = item
                .get("content")
                .and_then(|c| c.get("text"))
                .and_then(Value::as_str)
            {
                parts.push(t.to_string());
            } else if let Some(t) = item.get("text").and_then(Value::as_str) {
                parts.push(t.to_string());
            }
        }
        return parts.join("\n");
    }
    String::new()
}

fn extract_diff(update: &Value) -> Option<String> {
    if let Some(d) = update.get("diff").and_then(Value::as_str) {
        if !d.trim().is_empty() {
            return Some(d.to_string());
        }
    }
    if let Some(arr) = update.get("content").and_then(Value::as_array) {
        for item in arr {
            if item.get("type").and_then(Value::as_str) == Some("diff") {
                let path = item.get("path").and_then(Value::as_str).unwrap_or("file");
                let old_t = item.get("oldText").and_then(Value::as_str).unwrap_or("");
                let new_t = item.get("newText").and_then(Value::as_str).unwrap_or("");
                let mut diff = format!("--- a/{path}\n+++ b/{path}\n@@ -1 +1 @@\n");
                for l in old_t.lines().take(200) {
                    diff.push('-');
                    diff.push_str(l);
                    diff.push('\n');
                }
                for l in new_t.lines().take(200) {
                    diff.push('+');
                    diff.push_str(l);
                    diff.push('\n');
                }
                return Some(diff);
            }
        }
    }
    None
}

/// Parse one NDJSON line received from an ACP server's stdout.
pub fn parse_acp_line(line: &str) -> AcpUpdate {
    let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
        return AcpUpdate::Unknown;
    };

    // JSON-RPC error envelope
    if let Some(err) = v.get("error") {
        let code = err.get("code").and_then(Value::as_i64).unwrap_or(-32000);
        let message = err
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("ACP error")
            .to_string();
        return AcpUpdate::Error {
            id: v.get("id").cloned(),
            code,
            message,
        };
    }

    // Server -> Client permission prompt request
    if v.get("method").and_then(Value::as_str) == Some("session/request_permission") {
        let id = v.get("id").cloned().unwrap_or(Value::Null);
        let params = v.get("params");
        let tc = params.and_then(|p| p.get("toolCall"));
        let desc = tc
            .and_then(|t| t.get("title").or_else(|| t.get("name")))
            .and_then(Value::as_str)
            .unwrap_or("Permission requested")
            .to_string();
        let kind = tc
            .and_then(|t| t.get("kind"))
            .and_then(Value::as_str)
            .unwrap_or("other")
            .to_string();
        let raw_input = tc
            .and_then(|t| t.get("rawInput"))
            .map(|x| x.to_string())
            .unwrap_or_default();
        let options = params
            .and_then(|p| p.get("options"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|o| {
                        let option_id = o.get("optionId").and_then(Value::as_str)?.to_string();
                        let name = o
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or(&option_id)
                            .to_string();
                        let opt_kind = o
                            .get("kind")
                            .and_then(Value::as_str)
                            .unwrap_or("allow_once")
                            .to_string();
                        Some(AcpPermissionOption {
                            option_id,
                            name,
                            kind: opt_kind,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        return AcpUpdate::PermissionRequest {
            id,
            description: desc,
            options,
            raw_input,
            kind,
        };
    }

    // Server -> Client question / clarification / elicitation request
    if let Some(method) = v.get("method").and_then(Value::as_str) {
        if matches!(
            method,
            "session/request_question"
                | "client/ask_question"
                | "ask_question"
                | "elicitation/create"
        ) {
            let id = v.get("id").cloned().unwrap_or(Value::Null);
            let params = v.get("params");
            let question = params
                .and_then(|p| {
                    p.get("question")
                        .or_else(|| p.get("message"))
                        .or_else(|| p.get("prompt"))
                        .or_else(|| p.get("title"))
                })
                .and_then(Value::as_str)
                .unwrap_or("Clarification requested")
                .to_string();
            let options = params
                .and_then(|p| p.get("options"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|o| {
                            if let Some(s) = o.as_str() {
                                Some(s.to_string())
                            } else {
                                o.get("label")
                                    .or_else(|| o.get("name"))
                                    .or_else(|| o.get("value"))
                                    .and_then(Value::as_str)
                                    .map(String::from)
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            return AcpUpdate::QuestionRequest {
                id,
                question,
                options,
            };
        }
    }

    // session/update streaming notification
    if v.get("method").and_then(Value::as_str) == Some("session/update") {
        if let Some(update) = v.get("params").and_then(|p| p.get("update")) {
            let kind = update
                .get("sessionUpdate")
                .and_then(Value::as_str)
                .unwrap_or("");
            match kind {
                "agent_message_chunk" => {
                    let t = update
                        .get("content")
                        .map(extract_content_text)
                        .unwrap_or_default();
                    if !t.is_empty() {
                        return AcpUpdate::Text(t);
                    }
                }
                "agent_thought_chunk" => {
                    let t = update
                        .get("content")
                        .map(extract_content_text)
                        .unwrap_or_default();
                    if !t.is_empty() {
                        return AcpUpdate::Thought(t);
                    }
                }
                "tool_call" => {
                    let id = update
                        .get("toolCallId")
                        .or_else(|| update.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let tc_kind = update
                        .get("kind")
                        .and_then(Value::as_str)
                        .unwrap_or("other")
                        .to_string();
                    let name = update
                        .get("title")
                        .or_else(|| update.get("kind"))
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_string();
                    let input = update
                        .get("rawInput")
                        .map(|x| x.to_string())
                        .unwrap_or_default();
                    return AcpUpdate::ToolCall {
                        id,
                        name,
                        input,
                        kind: tc_kind,
                    };
                }
                "tool_call_update" => {
                    let id = update
                        .get("toolCallId")
                        .or_else(|| update.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let status = update
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("pending")
                        .to_string();
                    let raw_out = update
                        .get("rawOutput")
                        .map(|x| {
                            if let Some(s) = x.as_str() {
                                s.to_string()
                            } else if let Some(s) = x.get("output").and_then(Value::as_str) {
                                s.to_string()
                            } else if let Some(s) = x.get("stdout").and_then(Value::as_str) {
                                s.to_string()
                            } else {
                                x.to_string()
                            }
                        })
                        .unwrap_or_default();
                    let content_out = update
                        .get("content")
                        .map(extract_content_text)
                        .unwrap_or_default();
                    let output = if !raw_out.is_empty() {
                        raw_out
                    } else {
                        content_out
                    };
                    let exit_code = update
                        .get("rawOutput")
                        .and_then(|x| x.get("exitCode").or_else(|| x.get("exit_code")))
                        .and_then(Value::as_i64)
                        .map(|n| n as i32);
                    let diff = extract_diff(update);
                    return AcpUpdate::ToolCallUpdate {
                        id,
                        status,
                        output,
                        exit_code,
                        diff,
                    };
                }
                "plan" => {
                    let text = update
                        .get("entries")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|e| {
                                    let c = e.get("content").and_then(Value::as_str)?;
                                    let st = e.get("status").and_then(Value::as_str).unwrap_or("pending");
                                    Some(format!("- [{st}] {c}"))
                                })
                                .collect::<Vec<_>>()
                                .join("\n")
                        })
                        .unwrap_or_default();
                    if !text.is_empty() {
                        return AcpUpdate::Plan(text);
                    }
                }
                "usage_update" | "usage" => {
                    let u = update.get("usage").unwrap_or(update);
                    let input_tokens = u
                        .get("inputTokens")
                        .or_else(|| u.get("input_tokens"))
                        .or_else(|| u.get("used"))
                        .and_then(Value::as_u64);
                    let output_tokens = u
                        .get("outputTokens")
                        .or_else(|| u.get("output_tokens"))
                        .and_then(Value::as_u64);
                    let cached_tokens = u
                        .get("cachedTokens")
                        .or_else(|| u.get("cache_read_tokens"))
                        .and_then(Value::as_u64);
                    let thinking_tokens = u
                        .get("thinkingTokens")
                        .or_else(|| u.get("thinking_tokens"))
                        .and_then(Value::as_u64);
                    if input_tokens.is_some()
                        || output_tokens.is_some()
                        || cached_tokens.is_some()
                        || thinking_tokens.is_some()
                    {
                        return AcpUpdate::Usage {
                            input_tokens,
                            output_tokens,
                            cached_tokens,
                            thinking_tokens,
                        };
                    }
                }
                _ => {}
            }
        }
    }

    // Response envelope
    if let Some(res) = v.get("result") {
        if res.get("protocolVersion").is_some() || res.get("agentCapabilities").is_some() {
            let capabilities = res
                .get("agentCapabilities")
                .cloned()
                .unwrap_or(Value::Object(Default::default()));
            return AcpUpdate::InitOk { capabilities };
        }
        if let Some(sid) = res.get("sessionId").and_then(Value::as_str) {
            return AcpUpdate::SessionId(sid.to_string());
        }
        if let Some(reason) = res.get("stopReason").and_then(Value::as_str) {
            return AcpUpdate::Done {
                stop_reason: reason.to_string(),
            };
        }
        // Usage embedded in prompt result
        if let Some(u) = res.get("usage") {
            return AcpUpdate::Usage {
                input_tokens: u
                    .get("inputTokens")
                    .or_else(|| u.get("input_tokens"))
                    .and_then(Value::as_u64),
                output_tokens: u
                    .get("outputTokens")
                    .or_else(|| u.get("output_tokens"))
                    .and_then(Value::as_u64),
                cached_tokens: u
                    .get("cachedTokens")
                    .or_else(|| u.get("cache_read_tokens"))
                    .and_then(Value::as_u64),
                thinking_tokens: u
                    .get("thinkingTokens")
                    .or_else(|| u.get("thinking_tokens"))
                    .and_then(Value::as_u64),
            };
        }
    }

    AcpUpdate::Unknown
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_initialize_and_session_requests() {
        let init_line = build_initialize_request(1);
        let init: Value = serde_json::from_str(init_line.trim()).unwrap();
        assert_eq!(init["jsonrpc"], "2.0");
        assert_eq!(init["method"], "initialize");
        assert_eq!(init["params"]["clientInfo"]["name"], "Handoff");

        let sn_line = build_session_new_request(2, "E:\\Projects");
        let sn: Value = serde_json::from_str(sn_line.trim()).unwrap();
        assert_eq!(sn["method"], "session/new");
        assert_eq!(sn["params"]["cwd"], "E:\\Projects");

        let sl_line = build_session_load_request(3, "s-old", "E:\\Projects");
        let sl: Value = serde_json::from_str(sl_line.trim()).unwrap();
        assert_eq!(sl["method"], "session/load");
        assert_eq!(sl["params"]["sessionId"], "s-old");
    }

    #[test]
    fn builds_valid_prompt_and_mode_requests() {
        let p_line = build_prompt_request(3, "sess-1", "hello");
        let p: Value = serde_json::from_str(p_line.trim()).unwrap();
        assert_eq!(p["method"], "session/prompt");
        assert_eq!(p["params"]["sessionId"], "sess-1");
        assert_eq!(p["params"]["prompt"][0]["text"], "hello");

        let m_line = build_set_model_request(4, "sess-1", "claude-sonnet");
        let m: Value = serde_json::from_str(m_line.trim()).unwrap();
        assert_eq!(m["method"], "session/set_model");
        assert_eq!(m["params"]["modelId"], "claude-sonnet");
    }

    #[test]
    fn parses_streaming_acp_updates_and_tool_updates() {
        let init = r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}"#;
        assert!(matches!(parse_acp_line(init), AcpUpdate::InitOk { .. }));

        let msg = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Hi!"}}}}"#;
        assert_eq!(parse_acp_line(msg), AcpUpdate::Text("Hi!".into()));

        let th = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Thinking..."}}}}"#;
        assert_eq!(parse_acp_line(th), AcpUpdate::Thought("Thinking...".into()));

        let tc = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"tool_call","toolCallId":"t1","kind":"read","title":"Read file","rawInput":{"path":"a.ts"}}}}"#;
        assert_eq!(
            parse_acp_line(tc),
            AcpUpdate::ToolCall {
                id: "t1".into(),
                name: "Read file".into(),
                input: r#"{"path":"a.ts"}"#.into(),
                kind: "read".into(),
            }
        );

        let tcu = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"tool_call_update","toolCallId":"t1","status":"completed","rawOutput":{"stdout":"ok","exitCode":0}}}}"#;
        assert_eq!(
            parse_acp_line(tcu),
            AcpUpdate::ToolCallUpdate {
                id: "t1".into(),
                status: "completed".into(),
                output: "ok".into(),
                exit_code: Some(0),
                diff: None,
            }
        );

        let sid = r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"abc-123"}}"#;
        assert_eq!(parse_acp_line(sid), AcpUpdate::SessionId("abc-123".into()));

        let done = r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#;
        assert_eq!(
            parse_acp_line(done),
            AcpUpdate::Done {
                stop_reason: "end_turn".into()
            }
        );
    }

    #[test]
    fn parses_permission_request_with_options() {
        let req = r#"{"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"toolCall":{"title":"Run npm test","kind":"execute","rawInput":{"command":"npm test"}},"options":[{"optionId":"allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"allow_always","name":"Allow session","kind":"allow_always"},{"optionId":"reject_once","name":"Deny","kind":"reject_once"}]}}"#;
        match parse_acp_line(req) {
            AcpUpdate::PermissionRequest {
                id,
                description,
                options,
                kind,
                ..
            } => {
                assert_eq!(id, json!(99));
                assert_eq!(description, "Run npm test");
                assert_eq!(kind, "execute");
                assert_eq!(options.len(), 3);
                assert_eq!(options[1].option_id, "allow_always");
            }
            other => panic!("unexpected parse result: {other:?}"),
        }
    }

    #[test]
    fn parses_json_rpc_error_envelope() {
        let err = r#"{"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"Method not found"}}"#;
        assert_eq!(
            parse_acp_line(err),
            AcpUpdate::Error {
                id: Some(json!(2)),
                code: -32601,
                message: "Method not found".into(),
            }
        );
    }

    #[test]
    fn parses_question_request_and_builds_response() {
        let q = r#"{"jsonrpc":"2.0","id":77,"method":"session/request_question","params":{"question":"Which database?","options":["SQLite","Postgres"]}}"#;
        match parse_acp_line(q) {
            AcpUpdate::QuestionRequest {
                id,
                question,
                options,
            } => {
                assert_eq!(id, json!(77));
                assert_eq!(question, "Which database?");
                assert_eq!(options, vec!["SQLite", "Postgres"]);
                let resp: Value =
                    serde_json::from_str(build_question_response(&id, "SQLite").trim()).unwrap();
                assert_eq!(resp["id"], json!(77));
                assert_eq!(resp["result"]["answer"], "SQLite");
                assert_eq!(resp["result"]["cancelled"], false);

                let cancel: Value =
                    serde_json::from_str(build_question_response(&id, "").trim()).unwrap();
                assert_eq!(cancel["result"]["cancelled"], true);
            }
            other => panic!("unexpected parse result: {other:?}"),
        }
    }
}
