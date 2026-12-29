#![allow(dead_code)]
//! Clean, zero-dependency Agent Client Protocol (ACP) JSON-RPC 2.0 framing & parser.
//! Used for warm persistent bidirectional sessions with `agy acp`, `opencode acp`, `kimi acp`, and `kiro-cli`.

use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcpUpdate {
    Text(String),
    Thought(String),
    ToolCall { name: String, input: String },
    PermissionRequest { id: Value, description: String },
    Done { stop_reason: String },
    SessionId(String),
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

/// Build an ACP `session/prompt` JSON-RPC 2.0 request line.
pub fn build_prompt_request(id: u64, session_id: &str, text: &str) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/prompt",
        "params": {
            "sessionId": session_id,
            "prompt": [{ "type": "text", "text": text }]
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

/// Parse one NDJSON line received from an ACP server's stdout.
pub fn parse_acp_line(line: &str) -> AcpUpdate {
    let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
        return AcpUpdate::Unknown;
    };

    // Server -> Client permission prompt request
    if v.get("method").and_then(Value::as_str) == Some("session/request_permission") {
        let id = v.get("id").cloned().unwrap_or(Value::Null);
        let desc = v
            .get("params")
            .and_then(|p| p.get("toolCall"))
            .and_then(|t| t.get("title"))
            .and_then(Value::as_str)
            .unwrap_or("Permission requested")
            .to_string();
        return AcpUpdate::PermissionRequest { id, description: desc };
    }

    // session/update streaming notification
    if v.get("method").and_then(Value::as_str) == Some("session/update") {
        if let Some(update) = v.get("params").and_then(|p| p.get("update")) {
            let kind = update.get("sessionUpdate").and_then(Value::as_str).unwrap_or("");
            if kind == "agent_message_chunk" {
                if let Some(t) = update
                    .get("content")
                    .and_then(|c| c.get("text"))
                    .and_then(Value::as_str)
                {
                    return AcpUpdate::Text(t.to_string());
                }
            } else if kind == "agent_thought_chunk" {
                if let Some(t) = update
                    .get("content")
                    .and_then(|c| c.get("text"))
                    .and_then(Value::as_str)
                {
                    return AcpUpdate::Thought(t.to_string());
                }
            } else if kind == "tool_call" {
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
                return AcpUpdate::ToolCall { name, input };
            }
        }
    }

    // Response envelope with sessionId or stopReason
    if let Some(res) = v.get("result") {
        if let Some(sid) = res.get("sessionId").and_then(Value::as_str) {
            return AcpUpdate::SessionId(sid.to_string());
        }
        if let Some(reason) = res.get("stopReason").and_then(Value::as_str) {
            return AcpUpdate::Done {
                stop_reason: reason.to_string(),
            };
        }
    }

    AcpUpdate::Unknown
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_initialize_and_session_new_requests() {
        let init_line = build_initialize_request(1);
        let init: Value = serde_json::from_str(init_line.trim()).unwrap();
        assert_eq!(init["jsonrpc"], "2.0");
        assert_eq!(init["method"], "initialize");
        assert_eq!(init["params"]["clientInfo"]["name"], "Handoff");

        let sn_line = build_session_new_request(2, "E:\\Projects");
        let sn: Value = serde_json::from_str(sn_line.trim()).unwrap();
        assert_eq!(sn["method"], "session/new");
        assert_eq!(sn["params"]["cwd"], "E:\\Projects");
    }

    #[test]
    fn builds_valid_prompt_request() {
        let p_line = build_prompt_request(3, "sess-1", "hello");
        let p: Value = serde_json::from_str(p_line.trim()).unwrap();
        assert_eq!(p["method"], "session/prompt");
        assert_eq!(p["params"]["sessionId"], "sess-1");
        assert_eq!(p["params"]["prompt"][0]["text"], "hello");
    }

    #[test]
    fn parses_streaming_acp_updates() {
        let msg = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Hi!"}}}}"#;
        assert_eq!(parse_acp_line(msg), AcpUpdate::Text("Hi!".into()));

        let th = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Thinking..."}}}}"#;
        assert_eq!(parse_acp_line(th), AcpUpdate::Thought("Thinking...".into()));

        let tc = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"tool_call","title":"Read file","rawInput":{"path":"a.ts"}}}}"#;
        assert_eq!(
            parse_acp_line(tc),
            AcpUpdate::ToolCall {
                name: "Read file".into(),
                input: r#"{"path":"a.ts"}"#.into()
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
    fn parses_permission_request() {
        let req = r#"{"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"toolCall":{"title":"Run npm test"}}}"#;
        assert_eq!(
            parse_acp_line(req),
            AcpUpdate::PermissionRequest {
                id: json!(99),
                description: "Run npm test".into()
            }
        );
    }
}
