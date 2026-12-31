//! Warm persistent bidirectional ACP session pool for Handoff.
//! Keeps ACP child processes (`agy acp`, `opencode acp`, `kiro-cli acp`) alive across turns
//! keyed by `(session_id, provider, account_id, cwd)` with clean cancel, restart, idle timeout,
//! crash recovery, and zero orphan process leaks on Windows.

use crate::acp::{
    build_cancel_notification, build_initialize_request, build_permission_cancelled_response,
    build_permission_response, build_prompt_request_with_blocks, build_question_response,
    build_session_load_request, build_session_new_request, build_set_mode_request,
    build_set_model_request, parse_acp_line, AcpPermissionOption, AcpUpdate,
};
use crate::agents::{
    account_env_pairs, encode_base64, kill_process_tree, resolve_cmd_shim, silent_tokio_cmd,
    AgentStreamEvent, HandoffConfig, PermissionPromptEvent, PromptRequest, QuestionItem,
    QuestionPromptEvent,
};
use std::collections::{HashMap, HashSet};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::ChildStdin;
use tokio::sync::{oneshot, Mutex};

const IDLE_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const INIT_TIMEOUT: Duration = Duration::from_secs(12);
const SESSION_TIMEOUT: Duration = Duration::from_secs(12);

/// Returns true for providers that support bidirectional ACP stdio mode.
pub fn is_acp_provider(provider: &str) -> bool {
    matches!(provider, "agy" | "opencode" | "kiro")
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AcpKey {
    pub session_id: String,
    pub provider: String,
    pub account_id: String,
    pub cwd: String,
}

struct TurnState {
    started_at: Instant,
    prompt_req_id: Option<u64>,
    done_tx: Option<oneshot::Sender<Result<(), String>>>,
    cancelled: bool,
}

struct AcpWorker {
    key: AcpKey,
    pid: Option<u32>,
    stdin: Arc<Mutex<ChildStdin>>,
    acp_session_id: Arc<Mutex<String>>,
    next_id: AtomicU64,
    alive: Arc<AtomicBool>,
    last_used: Arc<Mutex<Instant>>,
    init_waiter: Arc<Mutex<Option<oneshot::Sender<Result<(), String>>>>>,
    session_waiter: Arc<Mutex<Option<oneshot::Sender<Result<String, String>>>>>,
    active_turn: Arc<Mutex<Option<TurnState>>>,
    best_effort_ids: Arc<Mutex<HashSet<u64>>>,
    session_allow_rules: Arc<Mutex<HashSet<String>>>,
}

/// Map Handoff's human-friendly model name + effort level to the CLI's real ACP model ID.
/// Uses the exact discovered `agy models` variant map first so we never invent unsupported slugs.
pub fn resolve_acp_model_id(provider: &str, model: &str, effort: &str) -> Option<String> {
    let m = model.trim();
    if m.is_empty() || m.eq_ignore_ascii_case("default") {
        return None;
    }
    if provider == "agy" {
        // Already a slug ID like "gemini-helium-low"
        if !m.contains(' ') && m.contains('-') {
            return Some(m.to_string());
        }
        // Exact lookup from discovered `agy models` output
        if let Some(exact_id) = crate::agents::lookup_agy_variant_id(m, effort) {
            return Some(exact_id);
        }
        // Fallback when discovery cache isn't populated yet (e.g. cold start / unit tests)
        let eff = match effort.trim().to_lowercase().as_str() {
            "low" => "low",
            "high" => "high",
            "xhigh" | "max" => "xhigh",
            _ => "medium",
        };
        let lower = m.to_lowercase();
        if lower.starts_with("gemini helium") {
            return Some(format!("gemini-helium-{eff}"));
        }
        if lower.starts_with("gemini hydrogen") {
            return Some(format!("gemini-4-hydrogen-{eff}"));
        }
        // Generic fallback: skip sending display names that contain spaces so agy doesn't reject them
        if m.contains(' ') {
            return None;
        }
    }
    Some(m.to_string())
}

/// Map Handoff's permission mode to a safe ACP `session/set_mode` ID per provider.
/// Returns `None` when the provider handles permissions differently or rejects unknown IDs.
pub fn resolve_acp_mode_id(provider: &str, permission: &str) -> Option<&'static str> {
    match provider {
        "agy" => match permission {
            "full-auto" => Some("auto"),
            "auto-edit" => Some("accept-edits"),
            "ask" => Some("default"),
            _ => None,
        },
        "opencode" => match permission {
            "full-auto" => Some("build"),
            "auto-edit" => Some("build"),
            _ => None,
        },
        _ => None,
    }
}

impl AcpWorker {
    fn next_req_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::SeqCst)
    }

    async fn write_line(&self, line: &str) -> Result<(), String> {
        let mut stdin = self.stdin.lock().await;
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("ACP stdin write failed: {e}"))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("ACP stdin flush failed: {e}"))?;
        *self.last_used.lock().await = Instant::now();
        Ok(())
    }

    fn kill_tree(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Some(pid) = self.pid {
            kill_process_tree(pid);
        }
    }
}

#[derive(Clone, Default)]
pub struct AcpPool {
    workers: Arc<Mutex<HashMap<String, Arc<AcpWorker>>>>,
}

pub enum AcpRunOutcome {
    RanViaAcp,
    InitFailed(String),
}

/// Extract all questions + options from an `ask_question` tool_call's JSON input
/// (used by `agy acp`, which sends `ask_question` as a `tool_call` followed by `end_turn`).
pub fn extract_ask_questions_from_input(raw: &str) -> Vec<QuestionItem> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let parse_opts = |node: &serde_json::Value| -> Vec<String> {
        node.get("options")
            .and_then(serde_json::Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|o| {
                        o.as_str()
                            .map(String::from)
                            .or_else(|| {
                                o.get("label")
                                    .or_else(|| o.get("name"))
                                    .and_then(serde_json::Value::as_str)
                                    .map(String::from)
                            })
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    if let Some(arr) = v.get("questions").and_then(serde_json::Value::as_array) {
        let items: Vec<QuestionItem> = arr
            .iter()
            .filter_map(|item| {
                let q = item.get("question").and_then(serde_json::Value::as_str)?.trim();
                if q.is_empty() {
                    return None;
                }
                let is_multi = item
                    .get("is_multi_select")
                    .or_else(|| item.get("isMultiSelect"))
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false);
                Some(QuestionItem {
                    question: q.to_string(),
                    options: parse_opts(item),
                    is_multi_select: is_multi,
                })
            })
            .collect();
        if !items.is_empty() {
            return items;
        }
    }
    if let Some(q) = v.get("question").and_then(serde_json::Value::as_str) {
        let trimmed = q.trim();
        if !trimmed.is_empty() {
            let is_multi = v
                .get("is_multi_select")
                .or_else(|| v.get("isMultiSelect"))
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            return vec![QuestionItem {
                question: trimmed.to_string(),
                options: parse_opts(&v),
                is_multi_select: is_multi,
            }];
        }
    }
    Vec::new()
}

/// Extract the first question + options from an `ask_question` tool_call's JSON input.
#[cfg(test)]
pub fn extract_ask_question_from_input(raw: &str) -> Option<(String, Vec<String>)> {
    extract_ask_questions_from_input(raw)
        .into_iter()
        .next()
        .map(|item| (item.question, item.options))
}

/// Returns true when an ACP tool call represents a subagent / delegation step.
pub fn is_subagent_tool(kind: &str, name: &str) -> bool {
    let lower = name.to_lowercase();
    kind.eq_ignore_ascii_case("subagent")
        || lower.contains("invoke_subagent")
        || lower.contains("subagent")
        || matches!(lower.as_str(), "task" | "agent")
}

/// Ensure non-high-risk permission prompts always expose an "Allow for session" option
/// even when the CLI only advertises single-allow / deny options.
pub fn ensure_session_allow_option(
    options: Vec<AcpPermissionOption>,
    risk_level: &str,
) -> Vec<AcpPermissionOption> {
    if options.is_empty() {
        let mut defaults = vec![AcpPermissionOption {
            option_id: "allow_once".into(),
            name: "Allow once".into(),
            kind: "allow_once".into(),
        }];
        if risk_level != "high" {
            defaults.push(AcpPermissionOption {
                option_id: "allow_session".into(),
                name: "Allow for session".into(),
                kind: "allow_always".into(),
            });
        }
        defaults.push(AcpPermissionOption {
            option_id: "reject_once".into(),
            name: "Deny".into(),
            kind: "reject_once".into(),
        });
        return defaults;
    }
    let has_session = options
        .iter()
        .any(|o| o.kind.contains("always") || o.option_id.contains("session"));
    if has_session || risk_level == "high" {
        return options;
    }
    let mut out = options;
    let session_opt = AcpPermissionOption {
        option_id: "allow_session".into(),
        name: "Allow for session".into(),
        kind: "allow_always".into(),
    };
    if let Some(pos) = out
        .iter()
        .position(|o| o.kind.contains("reject") || o.option_id.contains("reject"))
    {
        out.insert(pos, session_opt);
    } else {
        out.push(session_opt);
    }
    out
}

fn find_single_allow_option_id(options: &[AcpPermissionOption]) -> &str {
    options
        .iter()
        .find(|o| o.kind.contains("allow_once") || (o.kind.contains("allow") && !o.option_id.contains("session")))
        .or_else(|| options.iter().find(|o| o.kind.contains("allow")))
        .map(|o| o.option_id.as_str())
        .unwrap_or("allow_once")
}

/// Evaluate basic risk level for an ACP permission request.
pub fn assess_permission_risk(kind: &str, description: &str, raw_input: &str, cwd: &str) -> (&'static str, Option<String>) {
    let combined = format!("{description}\n{raw_input}").to_lowercase();
    let destructive = [
        "rm -rf",
        "rm -r ",
        "git reset --hard",
        "git clean -fd",
        "git push --force",
        "git push -f",
        "drop table",
        "drop database",
        "truncate table",
        "format ",
        "del /s",
        "rmdir /s",
        "remove-item",
    ];
    if destructive.iter().any(|p| combined.contains(p)) {
        return ("high", Some("Potentially destructive command".into()));
    }
    let is_write = matches!(kind.to_lowercase().as_str(), "edit" | "delete" | "write")
        || combined.contains("write_file")
        || combined.contains("edit_file");
    if is_write && !cwd.trim().is_empty() {
        let norm_cwd = cwd.replace('/', "\\").trim_end_matches('\\').to_lowercase();
        let norm_in = raw_input
            .replace("\\\\", "\\")
            .replace('/', "\\")
            .to_lowercase();
        // Flag absolute Windows drive paths outside the active workspace
        if norm_in.contains(":\\") && !norm_in.contains(&norm_cwd) {
            return ("high", Some("Targets path outside active workspace".into()));
        }
    }
    if kind.eq_ignore_ascii_case("execute") {
        return ("medium", Some("Executes a shell command".into()));
    }
    ("low", None)
}

fn spawn_acp_command(exe: &str, cwd: &str, provider: &str, config_dir: Option<&str>) -> tokio::process::Command {
    let lower = exe.to_lowercase();
    let mut cmd = if lower.ends_with(".ps1") {
        let mut c = silent_tokio_cmd("powershell");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", exe, "acp"]);
        c
    } else if lower.ends_with(".cmd") || lower.ends_with(".bat") {
        if let Some((real_prog, prefix_args)) = resolve_cmd_shim(exe) {
            let mut c = silent_tokio_cmd(&real_prog);
            c.args(&prefix_args);
            c.arg("acp");
            c
        } else {
            let mut c = silent_tokio_cmd("cmd");
            c.args(["/C", exe, "acp"]);
            c
        }
    } else {
        let mut c = silent_tokio_cmd(exe);
        c.arg("acp");
        c
    };

    cmd.current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Some(dir) = config_dir.filter(|s| !s.trim().is_empty()) {
        for (k, v) in account_env_pairs(provider, dir) {
            cmd.env(k, v);
        }
    }
    cmd
}

/// Returns true only when an active, non-cancelled turn is running.
/// Drops ACP `session/load` history replay chunks and post-cancel trailing events.
fn should_forward_turn_state(has_active_turn: bool, cancelled: bool) -> bool {
    has_active_turn && !cancelled
}

fn should_skip_for_inactive_turn(update: &AcpUpdate) -> bool {
    matches!(
        update,
        AcpUpdate::Text(_)
            | AcpUpdate::Thought(_)
            | AcpUpdate::Plan(_)
            | AcpUpdate::ToolCall { .. }
            | AcpUpdate::ToolCallUpdate { .. }
            | AcpUpdate::Usage { .. }
            | AcpUpdate::PermissionRequest { .. }
            | AcpUpdate::QuestionRequest { .. }
    )
}

impl AcpPool {
    /// Start a lightweight background task that reaps idle ACP workers.
    pub fn start_idle_reaper(&self) {
        let pool = self.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                pool.reap_idle().await;
            }
        });
    }

    pub async fn reap_idle(&self) {
        let mut stale = Vec::new();
        {
            let mut map = self.workers.lock().await;
            let now = Instant::now();
            let keys: Vec<String> = map.keys().cloned().collect();
            for k in keys {
                if let Some(w) = map.get(&k) {
                    let is_alive = w.alive.load(Ordering::SeqCst);
                    let active = w.active_turn.lock().await.is_some();
                    let idle = now.duration_since(*w.last_used.lock().await);
                    if !is_alive || (!active && idle > IDLE_TIMEOUT) {
                        if let Some(removed) = map.remove(&k) {
                            stale.push(removed);
                        }
                    }
                }
            }
        }
        for w in stale {
            w.kill_tree();
        }
    }

    async fn spawn_and_init(
        &self,
        app: AppHandle,
        perm_bus: Arc<Mutex<HashMap<String, oneshot::Sender<String>>>>,
        question_bus: Arc<Mutex<HashMap<String, oneshot::Sender<String>>>>,
        key: AcpKey,
        exe: &str,
        config_dir: Option<&str>,
        resume_session_id: Option<&str>,
    ) -> Result<Arc<AcpWorker>, String> {
        let mut cmd = spawn_acp_command(exe, &key.cwd, &key.provider, config_dir);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn `{} acp`: {e}", key.provider))?;
        let pid = child.id();
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "ACP stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "ACP stdout unavailable".to_string())?;
        let stderr = child.stderr.take();

        let worker = Arc::new(AcpWorker {
            key: key.clone(),
            pid,
            stdin: Arc::new(Mutex::new(stdin)),
            acp_session_id: Arc::new(Mutex::new(String::new())),
            next_id: AtomicU64::new(1),
            alive: Arc::new(AtomicBool::new(true)),
            last_used: Arc::new(Mutex::new(Instant::now())),
            init_waiter: Arc::new(Mutex::new(None)),
            session_waiter: Arc::new(Mutex::new(None)),
            active_turn: Arc::new(Mutex::new(None)),
            best_effort_ids: Arc::new(Mutex::new(HashSet::new())),
            session_allow_rules: Arc::new(Mutex::new(HashSet::new())),
        });

        // Stdout reader task
        let w_out = worker.clone();
        let app_out = app.clone();
        let perm_bus_out = perm_bus.clone();
        let q_bus_out = question_bus.clone();
        let pool_out = self.clone();
        tokio::spawn(async move {
            let sid = w_out.key.session_id.clone();
            let log_path = crate::agents::config_path()
                .with_file_name(format!("last_{}_acp.log", w_out.key.provider));
            let mut raw_log = String::new();
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                if raw_log.len() > 128_000 {
                    // Keep the most recent tail instead of freezing the log!
                    let keep = raw_log.len().saturating_sub(64_000);
                    let boundary = raw_log[keep..].find('\n').map(|i| keep + i + 1).unwrap_or(keep);
                    raw_log.drain(..boundary);
                }
                raw_log.push_str(&line);
                raw_log.push('\n');
                let _ = std::fs::write(&log_path, &raw_log);
                *w_out.last_used.lock().await = Instant::now();
                let parsed = parse_acp_line(&line);
                if should_skip_for_inactive_turn(&parsed) {
                    let turn_live = {
                        let g = w_out.active_turn.lock().await;
                        should_forward_turn_state(
                            g.is_some(),
                            g.as_ref().is_some_and(|t| t.cancelled),
                        )
                    };
                    if !turn_live {
                        // Answer blocked RPC requests immediately so server never hangs on replay.
                        match parsed {
                            AcpUpdate::PermissionRequest { id, .. } => {
                                let _ = w_out
                                    .write_line(&build_permission_cancelled_response(&id))
                                    .await;
                            }
                            AcpUpdate::QuestionRequest { id, .. } => {
                                let _ = w_out.write_line(&build_question_response(&id, "")).await;
                            }
                            _ => {}
                        }
                        continue;
                    }
                }
                match parsed {
                    AcpUpdate::InitOk { .. } => {
                        if let Some(tx) = w_out.init_waiter.lock().await.take() {
                            let _ = tx.send(Ok(()));
                        }
                    }
                    AcpUpdate::SessionId(new_sid) => {
                        *w_out.acp_session_id.lock().await = new_sid.clone();
                        let mut ev = AgentStreamEvent::simple(&sid, "session", "");
                        ev.provider_session_id = Some(new_sid.clone());
                        let _ = app_out.emit("handoff-event", ev);
                        if let Some(tx) = w_out.session_waiter.lock().await.take() {
                            let _ = tx.send(Ok(new_sid));
                        }
                    }
                    AcpUpdate::Text(t) => {
                        let _ = app_out.emit("handoff-event", AgentStreamEvent::simple(&sid, "text", t));
                    }
                    AcpUpdate::Thought(th) => {
                        let _ = app_out.emit("handoff-event", AgentStreamEvent::simple(&sid, "thought", th));
                    }
                    AcpUpdate::Plan(plan) => {
                        let _ = app_out.emit(
                            "handoff-event",
                            AgentStreamEvent::simple(&sid, "thought", format!("Plan:\n{plan}")),
                        );
                    }
                    AcpUpdate::ToolCall { id, name, input, kind } => {
                        let lower_name = name.to_lowercase();
                        // `agy acp` emits `ask_question` as a `tool_call` followed by `end_turn`;
                        // surface it directly as an interactive AskQuestionCard whose reply sends the next turn!
                        if lower_name.contains("ask_question") {
                            let items = extract_ask_questions_from_input(&input);
                            if let Some(first) = items.first() {
                                let _ = app_out.emit(
                                    "handoff-question",
                                    QuestionPromptEvent {
                                        session_id: sid.clone(),
                                        request_id: format!("followup::{sid}"),
                                        question: first.question.clone(),
                                        options: first.options.clone(),
                                        questions: items,
                                    },
                                );
                            }
                        }
                        let is_sub = is_subagent_tool(&kind, &name);
                        let mut ev = AgentStreamEvent::simple(&sid, "tool", &input);
                        ev.tool_name = Some(name);
                        ev.tool_id = if id.is_empty() { None } else { Some(id) };
                        ev.tool_status = Some("running".into());
                        if is_sub {
                            ev.is_subagent = Some(true);
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&input) {
                                ev.subagent_role = v
                                    .get("subagent_type")
                                    .or_else(|| v.get("role"))
                                    .or_else(|| v.get("Role"))
                                    .or_else(|| v.get("description"))
                                    .and_then(serde_json::Value::as_str)
                                    .map(String::from);
                            }
                        }
                        let _ = app_out.emit("handoff-event", ev);
                    }
                    AcpUpdate::ToolCallUpdate {
                        id,
                        status,
                        output,
                        exit_code,
                        diff,
                    } => {
                        let mut ev = AgentStreamEvent::simple(&sid, "tool_update", output);
                        ev.tool_id = if id.is_empty() { None } else { Some(id) };
                        ev.tool_status = Some(status);
                        ev.exit_code = exit_code;
                        ev.diff = diff;
                        let _ = app_out.emit("handoff-event", ev);
                    }
                    AcpUpdate::Usage {
                        input_tokens,
                        output_tokens,
                        cached_tokens,
                        thinking_tokens,
                    } => {
                        let mut ev = AgentStreamEvent::simple(&sid, "usage", "");
                        ev.input_tokens = input_tokens;
                        ev.output_tokens = output_tokens;
                        ev.cached_tokens = cached_tokens;
                        ev.thinking_tokens = thinking_tokens;
                        ev.usage_is_cumulative = Some(false);
                        let _ = app_out.emit("handoff-event", ev);
                    }
                    AcpUpdate::PermissionRequest {
                        id,
                        description,
                        options,
                        raw_input,
                        kind,
                    } => {
                        let (risk_level, risk_reason) =
                            assess_permission_risk(&kind, &description, &raw_input, &w_out.key.cwd);
                        let rule_key = format!("{kind}:{description}");
                        let already_allowed = risk_level != "high"
                            && w_out.session_allow_rules.lock().await.contains(&rule_key);
                        if already_allowed {
                            let allow_id = find_single_allow_option_id(&options);
                            let _ = w_out.write_line(&build_permission_response(&id, allow_id)).await;
                            continue;
                        }
                        let single_allow_id = find_single_allow_option_id(&options).to_string();
                        let req_key = format!("{sid}-{}", uuid::Uuid::new_v4());
                        let (tx, rx) = oneshot::channel();
                        perm_bus_out.lock().await.insert(req_key.clone(), tx);
                        let normalized_opts = ensure_session_allow_option(options, risk_level);
                        let _ = app_out.emit(
                            "handoff-permission",
                            PermissionPromptEvent {
                                session_id: sid.clone(),
                                request_id: req_key.clone(),
                                description,
                                tool_kind: Some(kind),
                                raw_input: if raw_input.is_empty() { None } else { Some(raw_input) },
                                risk_level: Some(risk_level.into()),
                                risk_reason,
                                options: Some(normalized_opts),
                            },
                        );
                        let choice = match tokio::time::timeout(Duration::from_secs(300), rx).await {
                            Ok(Ok(c)) => c,
                            _ => {
                                perm_bus_out.lock().await.remove(&req_key);
                                "cancelled".to_string()
                            }
                        };
                        if choice == "allow_session" {
                            if risk_level != "high" {
                                w_out.session_allow_rules.lock().await.insert(rule_key);
                            }
                            let _ = w_out
                                .write_line(&build_permission_response(&id, &single_allow_id))
                                .await;
                        } else if choice == "cancelled" {
                            let _ = w_out.write_line(&build_permission_cancelled_response(&id)).await;
                        } else {
                            let _ = w_out.write_line(&build_permission_response(&id, &choice)).await;
                        }
                    }
                    AcpUpdate::QuestionRequest {
                        id,
                        question,
                        options,
                    } => {
                        let req_key = format!("{sid}-q-{}", uuid::Uuid::new_v4());
                        let (tx, rx) = oneshot::channel();
                        q_bus_out.lock().await.insert(req_key.clone(), tx);
                        let _ = app_out.emit(
                            "handoff-question",
                            QuestionPromptEvent {
                                session_id: sid.clone(),
                                request_id: req_key.clone(),
                                question: question.clone(),
                                options: options.clone(),
                                questions: vec![QuestionItem {
                                    question,
                                    options,
                                    is_multi_select: false,
                                }],
                            },
                        );
                        let answer = match tokio::time::timeout(Duration::from_secs(300), rx).await {
                            Ok(Ok(a)) => a,
                            _ => {
                                q_bus_out.lock().await.remove(&req_key);
                                String::new()
                            }
                        };
                        let _ = w_out.write_line(&build_question_response(&id, &answer)).await;
                    }
                    AcpUpdate::Done { .. } => {
                        let turn = w_out.active_turn.lock().await.take();
                        if let Some(t) = turn {
                            let mut ev = if t.cancelled {
                                AgentStreamEvent::simple(&sid, "cancelled", "Stopped by user")
                            } else {
                                AgentStreamEvent::simple(&sid, "done", "Completed")
                            };
                            ev.duration_ms = Some(t.started_at.elapsed().as_millis() as u64);
                            let _ = app_out.emit("handoff-event", ev);
                            if let Some(tx) = t.done_tx {
                                let _ = tx.send(Ok(()));
                            }
                        }
                    }
                    AcpUpdate::Error { id, message, .. } => {
                        // Ignore errors from best-effort `session/set_model` or `session/set_mode` calls
                        if let Some(err_id) = id.as_ref().and_then(serde_json::Value::as_u64) {
                            if w_out.best_effort_ids.lock().await.remove(&err_id) {
                                continue;
                            }
                        }
                        if let Some(tx) = w_out.init_waiter.lock().await.take() {
                            let _ = tx.send(Err(message.clone()));
                        } else if let Some(tx) = w_out.session_waiter.lock().await.take() {
                            let _ = tx.send(Err(message.clone()));
                        } else {
                            let lower = message.to_lowercase();
                            // Non-fatal background-task idle notices from `agy acp` should not turn
                            // a completed response into a red error box or abort the turn.
                            if lower.contains("root agent idle; waiting for")
                                || lower.contains("waiting for background task")
                            {
                                let _ = app_out.emit(
                                    "handoff-event",
                                    AgentStreamEvent::simple(&sid, "status", &message),
                                );
                                continue;
                            }
                            let kind = if lower.contains("rate limit")
                                || lower.contains("quota")
                                || lower.contains("429")
                            {
                                "quota_error"
                            } else if lower.contains("auth")
                                || lower.contains("login")
                                || lower.contains("sign in")
                            {
                                "auth_error"
                            } else {
                                "error"
                            };
                            let _ = app_out.emit("handoff-event", AgentStreamEvent::simple(&sid, kind, &message));
                            if let Some(t) = w_out.active_turn.lock().await.as_ref() {
                                let matches_prompt = match (id.as_ref().and_then(serde_json::Value::as_u64), t.prompt_req_id) {
                                    (Some(eid), Some(pid)) => eid == pid,
                                    (None, _) => true,
                                    _ => false,
                                };
                                if !matches_prompt {
                                    continue;
                                }
                            }
                            if let Some(t) = w_out.active_turn.lock().await.take() {
                                let mut ev = AgentStreamEvent::simple(&sid, "done", "Exited with error");
                                ev.duration_ms = Some(t.started_at.elapsed().as_millis() as u64);
                                let _ = app_out.emit("handoff-event", ev);
                                if let Some(tx) = t.done_tx {
                                    let _ = tx.send(Ok(()));
                                }
                            }
                        }
                    }
                    AcpUpdate::Unknown => {}
                }
            }

            // EOF: process exited
            w_out.alive.store(false, Ordering::SeqCst);
            if let Some(tx) = w_out.init_waiter.lock().await.take() {
                let _ = tx.send(Err("ACP process exited before initialize".into()));
            }
            if let Some(tx) = w_out.session_waiter.lock().await.take() {
                let _ = tx.send(Err("ACP process exited before session/new".into()));
            }
            if let Some(t) = w_out.active_turn.lock().await.take() {
                if !t.cancelled {
                    let _ = app_out.emit(
                        "handoff-event",
                        AgentStreamEvent::simple(
                            &sid,
                            "error",
                            "Agent process exited unexpectedly before completing the turn. Check Logs tab for details.",
                        ),
                    );
                }
                let mut ev = if t.cancelled {
                    AgentStreamEvent::simple(&sid, "cancelled", "Stopped by user")
                } else {
                    AgentStreamEvent::simple(&sid, "done", "ACP process exited")
                };
                ev.duration_ms = Some(t.started_at.elapsed().as_millis() as u64);
                let _ = app_out.emit("handoff-event", ev);
                if let Some(tx) = t.done_tx {
                    let _ = tx.send(Ok(()));
                }
            }
            // Reap child and remove stale entry if still pointing to us
            let _ = child.wait().await;
            let mut map = pool_out.workers.lock().await;
            if let Some(cur) = map.get(&sid) {
                if Arc::ptr_eq(cur, &w_out) {
                    map.remove(&sid);
                }
            }
        });

        // Stderr reader task
        if let Some(err) = stderr {
            let sid = key.session_id.clone();
            let app_err = app.clone();
            let w_err = worker.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let t = line.trim();
                    if t.is_empty() {
                        continue;
                    }
                    let lower = t.to_lowercase();
                    if lower.contains("rmcp::transport") || lower.contains("mcp server unavailable") {
                        continue;
                    }
                    // Only emit stderr errors when a turn is actively running (don't pollute fallback init)
                    if w_err.active_turn.lock().await.is_none() {
                        continue;
                    }
                    let kind = if lower.contains("not logged in") || lower.contains("please sign in") {
                        "auth_error"
                    } else if lower.contains("rate limit") || lower.contains("quota") {
                        "quota_error"
                    } else {
                        continue;
                    };
                    let _ = app_err.emit("handoff-event", AgentStreamEvent::simple(&sid, kind, t));
                }
            });
        }

        // 1. Handshake: initialize
        let (init_tx, init_rx) = oneshot::channel();
        *worker.init_waiter.lock().await = Some(init_tx);
        let init_id = worker.next_req_id();
        if let Err(e) = worker.write_line(&build_initialize_request(init_id)).await {
            worker.kill_tree();
            return Err(e);
        }
        match tokio::time::timeout(INIT_TIMEOUT, init_rx).await {
            Ok(Ok(Ok(()))) => {}
            Ok(Ok(Err(e))) => {
                worker.kill_tree();
                return Err(e);
            }
            Ok(Err(_)) => {
                worker.kill_tree();
                return Err("ACP initialize channel dropped".into());
            }
            Err(_) => {
                worker.kill_tree();
                return Err("ACP initialize timed out".into());
            }
        }

        // 2. Open or resume session
        let (sess_tx, sess_rx) = oneshot::channel();
        *worker.session_waiter.lock().await = Some(sess_tx);
        let sess_id = worker.next_req_id();
        let opened = if let Some(rid) = resume_session_id.filter(|s| !s.trim().is_empty()) {
            worker
                .write_line(&build_session_load_request(sess_id, rid, &key.cwd))
                .await
        } else {
            worker
                .write_line(&build_session_new_request(sess_id, &key.cwd))
                .await
        };
        if let Err(e) = opened {
            worker.kill_tree();
            return Err(e);
        }
        match tokio::time::timeout(SESSION_TIMEOUT, sess_rx).await {
            Ok(Ok(Ok(_))) => {}
            Ok(Ok(Err(_))) if resume_session_id.is_some() => {
                // Retry fresh session/new if session/load failed
                let (retry_tx, retry_rx) = oneshot::channel();
                *worker.session_waiter.lock().await = Some(retry_tx);
                let retry_id = worker.next_req_id();
                worker
                    .write_line(&build_session_new_request(retry_id, &key.cwd))
                    .await?;
                match tokio::time::timeout(SESSION_TIMEOUT, retry_rx).await {
                    Ok(Ok(Ok(_))) => {}
                    Ok(Ok(Err(e))) => {
                        worker.kill_tree();
                        return Err(e);
                    }
                    _ => {
                        worker.kill_tree();
                        return Err("ACP session/new timed out".into());
                    }
                }
            }
            Ok(Ok(Err(e))) => {
                worker.kill_tree();
                return Err(e);
            }
            _ => {
                worker.kill_tree();
                return Err("ACP session/new timed out".into());
            }
        }

        Ok(worker)
    }

    /// Run a prompt using a warm persistent ACP worker if available, spawning one if needed.
    /// Returns `AcpRunOutcome::InitFailed(reason)` if ACP cannot start, so caller can fall back to one-shot.
    pub async fn run_prompt(
        &self,
        app: AppHandle,
        perm_bus: Arc<Mutex<HashMap<String, oneshot::Sender<String>>>>,
        question_bus: Arc<Mutex<HashMap<String, oneshot::Sender<String>>>>,
        req: &PromptRequest,
        _cfg: &HandoffConfig,
        exe: &str,
    ) -> Result<AcpRunOutcome, String> {
        let key = AcpKey {
            session_id: req.session_id.clone(),
            provider: req.provider.clone(),
            account_id: req.config_dir.clone().unwrap_or_default(),
            cwd: req.cwd.clone(),
        };

        // Reuse existing warm worker if key matches & process is still alive
        let existing = {
            let mut map = self.workers.lock().await;
            match map.get(&key.session_id) {
                Some(w) if w.key == key && w.alive.load(Ordering::SeqCst) => Some(w.clone()),
                Some(_) => {
                    if let Some(old) = map.remove(&key.session_id) {
                        old.kill_tree();
                    }
                    None
                }
                None => None,
            }
        };

        let worker = match existing {
            Some(w) => w,
            None => match self
                .spawn_and_init(
                    app.clone(),
                    perm_bus,
                    question_bus,
                    key.clone(),
                    exe,
                    req.config_dir.as_deref(),
                    req.resume_session_id.as_deref(),
                )
                .await
            {
                Ok(w) => {
                    self.workers
                        .lock()
                        .await
                        .insert(key.session_id.clone(), w.clone());
                    w
                }
                Err(reason) => return Ok(AcpRunOutcome::InitFailed(reason)),
            },
        };

        let acp_sid = worker.acp_session_id.lock().await.clone();
        if acp_sid.is_empty() {
            return Ok(AcpRunOutcome::InitFailed("Missing ACP sessionId".into()));
        }

        // Notify UI we are running on Live ACP
        let mut mode_ev = AgentStreamEvent::simple(&req.session_id, "mode", "Live ACP");
        mode_ev.runtime_mode = Some("acp".into());
        let _ = app.emit("handoff-event", mode_ev);

        // Best-effort model & permission mode hints (errors never abort the user's turn)
        let effort = req.effort.as_deref().unwrap_or("medium");
        if let Some(raw_model) = req.model.as_deref() {
            if let Some(model_id) = resolve_acp_model_id(&req.provider, raw_model, effort) {
                let mid = worker.next_req_id();
                worker.best_effort_ids.lock().await.insert(mid);
                let _ = worker
                    .write_line(&build_set_model_request(mid, &acp_sid, &model_id))
                    .await;
            }
        }
        if let Some(perm) = req.permission.as_deref() {
            if let Some(mode_id) = resolve_acp_mode_id(&req.provider, perm) {
                let mid = worker.next_req_id();
                worker.best_effort_ids.lock().await.insert(mid);
                let _ = worker
                    .write_line(&build_set_mode_request(mid, &acp_sid, mode_id))
                    .await;
            }
        }

        let pid = worker.next_req_id();
        let (done_tx, done_rx) = oneshot::channel();
        *worker.active_turn.lock().await = Some(TurnState {
            started_at: Instant::now(),
            prompt_req_id: Some(pid),
            done_tx: Some(done_tx),
            cancelled: false,
        });

        // Build ACP multimodal content blocks for ALL attachment types (images, audio, text/code, PDF, Office/binary)
        let mut prompt_text = req.prompt.clone();
        let mut blocks: Vec<serde_json::Value> = Vec::new();
        let mut file_notes: Vec<String> = Vec::new();
        for a in &req.attachments {
            let p = std::path::Path::new(a);
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            let image_mime = match ext.as_str() {
                "png" => Some("image/png"),
                "jpg" | "jpeg" => Some("image/jpeg"),
                "webp" => Some("image/webp"),
                "gif" => Some("image/gif"),
                "bmp" => Some("image/bmp"),
                _ => None,
            };
            let audio_mime = match ext.as_str() {
                "mp3" => Some("audio/mpeg"),
                "wav" => Some("audio/wav"),
                "ogg" => Some("audio/ogg"),
                "m4a" => Some("audio/mp4"),
                "flac" => Some("audio/flac"),
                "aac" => Some("audio/aac"),
                "opus" => Some("audio/opus"),
                _ => None,
            };
            let text_mime = match ext.as_str() {
                "txt" | "log" | "env" => Some("text/plain"),
                "md" | "mdx" | "markdown" => Some("text/markdown"),
                "csv" => Some("text/csv"),
                "json" => Some("application/json"),
                "xml" | "svg" => Some("text/xml"),
                "html" | "htm" => Some("text/html"),
                "css" | "scss" => Some("text/css"),
                "js" | "jsx" | "mjs" | "cjs" => Some("text/javascript"),
                "ts" | "tsx" => Some("text/typescript"),
                "py" => Some("text/x-python"),
                "rs" => Some("text/x-rust"),
                "go" | "java" | "c" | "cpp" | "h" | "hpp" | "cs" | "rb" | "php"
                | "sh" | "ps1" | "bat" | "sql" | "yaml" | "yml" | "toml" | "ini" => Some("text/plain"),
                _ => None,
            };
            if let Some(mime_type) = image_mime {
                if let Ok(bytes) = std::fs::read(p) {
                    if bytes.len() <= 15 * 1024 * 1024 {
                        blocks.push(serde_json::json!({
                            "type": "image",
                            "mimeType": mime_type,
                            "data": encode_base64(&bytes),
                        }));
                    }
                }
                file_notes.push(format!("- {a}"));
            } else if let Some(mime_type) = audio_mime {
                if let Ok(bytes) = std::fs::read(p) {
                    if bytes.len() <= 15 * 1024 * 1024 {
                        blocks.push(serde_json::json!({
                            "type": "audio",
                            "mimeType": mime_type,
                            "data": encode_base64(&bytes),
                        }));
                    }
                }
                file_notes.push(format!("- {a}"));
            } else if let Some(mime_type) = text_mime {
                let uri = format!("file:///{}", a.replace('\\', "/").trim_start_matches('/'));
                if let Ok(bytes) = std::fs::read(p) {
                    if bytes.len() <= 512 * 1024 {
                        if let Ok(txt) = String::from_utf8(bytes) {
                            blocks.push(serde_json::json!({
                                "type": "resource",
                                "resource": {
                                    "uri": uri,
                                    "mimeType": mime_type,
                                    "text": txt,
                                }
                            }));
                        }
                    }
                }
                file_notes.push(format!("- @{a}"));
            } else if ext == "pdf" {
                let uri = format!("file:///{}", a.replace('\\', "/").trim_start_matches('/'));
                if let Ok(bytes) = std::fs::read(p) {
                    if bytes.len() <= 10 * 1024 * 1024 {
                        blocks.push(serde_json::json!({
                            "type": "resource",
                            "resource": {
                                "uri": uri,
                                "mimeType": "application/pdf",
                                "blob": encode_base64(&bytes),
                            }
                        }));
                    }
                }
                file_notes.push(format!("- @{a} (PDF document — inspect directly if needed)"));
            } else {
                // PPT/PPTX, DOC/DOCX, XLS/XLSX, video, zip, or any other format:
                // pass full absolute path so the agent opens/parses it with its tools.
                file_notes.push(format!("- @{a} (attached file — read/inspect with your tools)"));
            }
        }
        if !file_notes.is_empty() {
            prompt_text.push_str("\n\nAttached files:\n");
            prompt_text.push_str(&file_notes.join("\n"));
            prompt_text.push('\n');
        }
        blocks.insert(0, serde_json::json!({ "type": "text", "text": prompt_text }));

        if let Err(e) = worker
            .write_line(&build_prompt_request_with_blocks(pid, &acp_sid, blocks))
            .await
        {
            worker.kill_tree();
            return Ok(AcpRunOutcome::InitFailed(e));
        }

        let _ = done_rx.await;
        Ok(AcpRunOutcome::RanViaAcp)
    }

    /// Cancel an active warm ACP turn (sends `session/cancel` first, force-kills if stuck).
    pub async fn cancel(&self, session_id: &str) -> bool {
        let worker = {
            let map = self.workers.lock().await;
            map.get(session_id).cloned()
        };
        let Some(w) = worker else {
            return false;
        };
        let has_active = {
            let mut turn = w.active_turn.lock().await;
            if let Some(t) = turn.as_mut() {
                t.cancelled = true;
                true
            } else {
                false
            }
        };
        if !has_active {
            return false;
        }
        let acp_sid = w.acp_session_id.lock().await.clone();
        if !acp_sid.is_empty() {
            let _ = w.write_line(&build_cancel_notification(&acp_sid)).await;
        }
        // Grace period for clean ACP cancellation before killing the process tree
        let w_clone = w.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            if w_clone.active_turn.lock().await.is_some() {
                w_clone.kill_tree();
            }
        });
        true
    }

    /// Force-restart the warm ACP process for a session.
    pub async fn restart(&self, session_id: &str) -> bool {
        let removed = self.workers.lock().await.remove(session_id);
        if let Some(w) = removed {
            w.kill_tree();
            true
        } else {
            false
        }
    }

    /// Kill all warm ACP processes cleanly on app exit.
    pub fn shutdown_all_blocking(&self) {
        if let Ok(mut map) = self.workers.try_lock() {
            for (_, w) in map.drain() {
                w.kill_tree();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acp_provider_detection_matches_supported_clis() {
        assert!(is_acp_provider("agy"));
        assert!(is_acp_provider("opencode"));
        assert!(is_acp_provider("kiro"));
        assert!(!is_acp_provider("claude"));
        assert!(!is_acp_provider("codex"));
        assert!(!is_acp_provider("aider"));
    }

    #[test]
    fn risk_scoring_flags_destructive_and_outside_workspace() {
        let (lvl, _) = assess_permission_risk("execute", "Run rm -rf /tmp/foo", "{}", "E:\\Projects");
        assert_eq!(lvl, "high");

        let (lvl2, reason2) = assess_permission_risk(
            "edit",
            "Write file",
            r#"{"path":"C:\\Windows\\System32\\hosts"}"#,
            "E:\\Projects\\handoff",
        );
        assert_eq!(lvl2, "high");
        assert!(reason2.unwrap().contains("outside"));

        let (lvl3, _) = assess_permission_risk("read", "Read file", r#"{"path":"E:\\Projects\\handoff\\README.md"}"#, "E:\\Projects\\handoff");
        assert_eq!(lvl3, "low");

        let (lvl4, reason4) = assess_permission_risk(
            "edit",
            "File stress_v2/cli.js",
            r#"{"Path":"E:\\Documents\\stress_v2\\cli.js"}"#,
            "E:\\Documents",
        );
        assert_eq!(lvl4, "low");
        assert!(reason4.is_none());
    }

    #[test]
    fn resolves_agy_display_model_names_and_effort_to_slug_ids() {
        assert_eq!(
            resolve_acp_model_id("agy", "Gemini Helium", "low").as_deref(),
            Some("gemini-helium-low")
        );
        assert_eq!(
            resolve_acp_model_id("agy", "Gemini Hydrogen", "high").as_deref(),
            Some("gemini-4-hydrogen-high")
        );
        assert_eq!(
            resolve_acp_model_id("agy", "gemini-helium-medium", "low").as_deref(),
            Some("gemini-helium-medium")
        );
        assert_eq!(resolve_acp_model_id("agy", "Unknown Future Model", "medium"), None);
        assert_eq!(
            resolve_acp_model_id("opencode", "anthropic/claude-sonnet-4", "medium").as_deref(),
            Some("anthropic/claude-sonnet-4")
        );
    }

    #[test]
    fn extracts_agy_acp_ask_question_tool_call_payload() {
        let raw = r#"{"questions":[{"is_multi_select":false,"options":["(Recommended) alpha","beta","gamma"],"question":"Which test theme name should I use for the stress_run/ artifacts?"}]}"#;
        let (q, opts) = extract_ask_question_from_input(raw).expect("should parse question");
        assert_eq!(q, "Which test theme name should I use for the stress_run/ artifacts?");
        assert_eq!(opts, vec!["(Recommended) alpha", "beta", "gamma"]);
    }

    #[test]
    fn extracts_multiple_ask_questions_with_multi_select() {
        let raw = r#"{"questions":[{"is_multi_select":false,"options":["(Recommended) json","ndjson"],"question":"Storage format?"},{"is_multi_select":true,"options":["normal","p2"],"question":"Default priority?"}]}"#;
        let items = extract_ask_questions_from_input(raw);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].question, "Storage format?");
        assert!(!items[0].is_multi_select);
        assert_eq!(items[0].options, vec!["(Recommended) json", "ndjson"]);
        assert_eq!(items[1].question, "Default priority?");
        assert!(items[1].is_multi_select);
        assert_eq!(items[1].options, vec!["normal", "p2"]);
    }

    #[test]
    fn resolves_acp_mode_ids_safely_per_provider() {
        assert_eq!(resolve_acp_mode_id("agy", "full-auto"), Some("auto"));
        assert_eq!(resolve_acp_mode_id("agy", "auto-edit"), Some("accept-edits"));
        assert_eq!(resolve_acp_mode_id("agy", "ask"), Some("default"));
        assert_eq!(resolve_acp_mode_id("opencode", "ask"), None);
        assert_eq!(resolve_acp_mode_id("claude", "full-auto"), None);
    }

    #[test]
    fn detects_prefixed_subagent_tool_names() {
        assert!(is_subagent_tool("other", "Run invoke_subagent"));
        assert!(is_subagent_tool("subagent", "Test Inspector"));
        assert!(is_subagent_tool("other", "Task"));
        assert!(!is_subagent_tool("read", "File stress_run/math_utils.js"));
    }

    #[test]
    fn injects_allow_for_session_except_high_risk() {
        let base = vec![
            AcpPermissionOption {
                option_id: "approve_once".into(),
                name: "Allow".into(),
                kind: "allow_once".into(),
            },
            AcpPermissionOption {
                option_id: "deny".into(),
                name: "Deny".into(),
                kind: "reject_once".into(),
            },
        ];
        let low = ensure_session_allow_option(base.clone(), "low");
        assert!(low.iter().any(|o| o.option_id == "allow_session"));
        assert_eq!(low[1].option_id, "allow_session");
        assert_eq!(find_single_allow_option_id(&low), "approve_once");

        let high = ensure_session_allow_option(base, "high");
        assert!(!high.iter().any(|o| o.option_id == "allow_session"));
    }

    #[test]
    fn acp_key_equality_isolates_account_and_cwd() {
        let a = AcpKey {
            session_id: "s1".into(),
            provider: "opencode".into(),
            account_id: "acc1".into(),
            cwd: "E:\\Projects\\a".into(),
        };
        let b = AcpKey {
            account_id: "acc2".into(),
            ..a.clone()
        };
        assert_ne!(a, b);
    }

    #[test]
    fn drops_replay_and_cancelled_turn_updates() {
        assert!(!should_forward_turn_state(false, false));
        assert!(!should_forward_turn_state(false, true));
        assert!(!should_forward_turn_state(true, true));
        assert!(should_forward_turn_state(true, false));

        assert!(should_skip_for_inactive_turn(&AcpUpdate::Text("hi".into())));
        assert!(should_skip_for_inactive_turn(&AcpUpdate::Thought("hmm".into())));
        assert!(should_skip_for_inactive_turn(&AcpUpdate::Plan("step 1".into())));
        assert!(should_skip_for_inactive_turn(&AcpUpdate::Usage {
            input_tokens: Some(10),
            output_tokens: Some(5),
            cached_tokens: None,
            thinking_tokens: None,
        }));
        assert!(!should_skip_for_inactive_turn(&AcpUpdate::SessionId("s1".into())));
        assert!(!should_skip_for_inactive_turn(&AcpUpdate::Done { stop_reason: "end_turn".into() }));
    }
}
