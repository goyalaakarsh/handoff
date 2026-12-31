mod acp;
mod acp_pool;
mod agents;
mod byok;
mod capabilities;
mod context;
mod diagnostics;
mod extensions;
mod pty;
mod store;
mod title;
mod window_state;

use acp_pool::{is_acp_provider, AcpPool, AcpRunOutcome};
use agents::{
    AccountAuthStatus, AcpPermissionBus, AgentStatus, AgentStreamEvent, DiffNumStat, FileEntry,
    HandoffConfig, PromptRequest, ProviderQuotaOverview, QuotaItem, RunningProcesses, WorktreeEntry,
};
use byok::{ByokMessage, ByokProvider};
use diagnostics::ProviderDiagnosticReport;
use extensions::{ExtensionsSnapshot, McpPingResult};
use pty::{PtyManager, PtySpawnResult, ShellProfile};
use serde_json::Value;
use std::sync::atomic::Ordering;
use store::{ParrotImportResult, PromptPreset, SavedLink, SearchHit};
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
fn show_main_window(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
async fn load_config() -> HandoffConfig {
    tauri::async_runtime::spawn_blocking(agents::load_config)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn save_config(cfg: HandoffConfig) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::save_config(&cfg))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn detect_agents() -> Vec<AgentStatus> {
    tauri::async_runtime::spawn_blocking(|| {
        let cfg = agents::load_config();
        agents::detect_agents(&cfg)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn check_account_auth(
    provider: String,
    config_dir: Option<String>,
) -> AccountAuthStatus {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        agents::check_account_auth(&provider, config_dir.as_deref().unwrap_or(""), &cfg)
    })
    .await
    .unwrap_or_else(|e| AccountAuthStatus {
        logged_in: false,
        method: "error".into(),
        detail: e.to_string(),
    })
}

#[derive(Default)]
pub struct AskQuestionBus {
    pub waiters: std::sync::Arc<
        tokio::sync::Mutex<std::collections::HashMap<String, tokio::sync::oneshot::Sender<String>>>,
    >,
}

#[tauri::command]
async fn respond_question(
    bus: State<'_, AskQuestionBus>,
    request_id: String,
    answer: String,
) -> Result<bool, String> {
    let tx = bus.waiters.lock().await.remove(&request_id);
    if let Some(sender) = tx {
        let _ = sender.send(answer);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
async fn respond_permission(
    bus: State<'_, AcpPermissionBus>,
    request_id: String,
    option_id: String,
) -> Result<bool, String> {
    let tx = bus.waiters.lock().await.remove(&request_id);
    if let Some(sender) = tx {
        let _ = sender.send(option_id);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
async fn send_acp_prompt(
    app: AppHandle,
    bus: State<'_, AcpPermissionBus>,
    session_id: String,
    provider: String,
    cwd: String,
    prompt: String,
) -> Result<(), String> {
    let cfg = tauri::async_runtime::spawn_blocking(agents::load_config)
        .await
        .unwrap_or_default();
    let exe = agents::detect_agents(&cfg)
        .into_iter()
        .find(|a| a.id == provider)
        .and_then(|a| a.resolved_path)
        .ok_or_else(|| format!("CLI `{provider}` not found."))?;
    let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    agents::run_acp_prompt_live(
        app,
        bus.waiters.clone(),
        &exe,
        &session_id,
        &cwd,
        &prompt,
        cancelled,
    )
    .await
}

#[tauri::command]
async fn git_merge_branch(repo_path: String, branch_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_merge_branch(&repo_path, &branch_name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn send_prompt(
    app: AppHandle,
    procs: State<'_, RunningProcesses>,
    acp_pool: State<'_, AcpPool>,
    bus: State<'_, AcpPermissionBus>,
    q_bus: State<'_, AskQuestionBus>,
    req: PromptRequest,
) -> Result<(), String> {
    let cfg = tauri::async_runtime::spawn_blocking(agents::load_config)
        .await
        .unwrap_or_default();

    // Phase 1: Prefer warm persistent bidirectional ACP for ACP-capable providers
    if is_acp_provider(&req.provider) {
        let ov = cfg.binary_overrides.get(&req.provider).map(String::as_str);
        let bin = agents::provider_bin_name(&req.provider);
        if let Some(exe) = agents::find_command_path(bin, ov) {
            match acp_pool
                .run_prompt(
                    app.clone(),
                    bus.waiters.clone(),
                    q_bus.waiters.clone(),
                    &req,
                    &cfg,
                    &exe,
                )
                .await?
            {
                AcpRunOutcome::RanViaAcp => return Ok(()),
                AcpRunOutcome::InitFailed(reason) => {
                    let mut ev = AgentStreamEvent::simple(&req.session_id, "mode", "One-Shot");
                    ev.runtime_mode = Some("oneshot".into());
                    ev.runtime_note = Some(format!("ACP fallback: {reason}"));
                    let _ = app.emit("handoff-event", ev);
                }
            }
        }
    } else {
        let mut ev = AgentStreamEvent::simple(&req.session_id, "mode", "One-Shot");
        ev.runtime_mode = Some("oneshot".into());
        let _ = app.emit("handoff-event", ev);
    }

    let children = procs.children.clone();
    agents::run_agent_prompt(app, children, req, cfg).await
}

#[tauri::command]
async fn diagnose_provider(provider: String) -> ProviderDiagnosticReport {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        diagnostics::diagnose_provider(&provider, &cfg)
    })
    .await
    .unwrap_or_else(|e| ProviderDiagnosticReport {
        provider: String::new(),
        installed: false,
        resolved_path: None,
        version: None,
        healthy: false,
        checks: vec![diagnostics::DiagnosticCheck {
            name: "Task".into(),
            ok: false,
            detail: e.to_string(),
            remediation: None,
        }],
    })
}

#[tauri::command]
async fn diagnose_all_providers() -> Vec<ProviderDiagnosticReport> {
    tauri::async_runtime::spawn_blocking(|| {
        let cfg = agents::load_config();
        diagnostics::diagnose_all_providers(&cfg)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn pty_list_shells() -> Vec<ShellProfile> {
    tauri::async_runtime::spawn_blocking(pty::detect_shells)
        .await
        .unwrap_or_default()
}

#[tauri::command]
fn pty_path_exists(path: String) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return false;
    }
    std::path::Path::new(trimmed).exists()
}

#[tauri::command]
async fn pty_spawn(
    app: AppHandle,
    pty: State<'_, PtyManager>,
    cwd: String,
    cols: u16,
    rows: u16,
    initial_cmd: Option<String>,
    shell_id: Option<String>,
) -> Result<PtySpawnResult, String> {
    let mgr = pty.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        mgr.spawn(
            app,
            &cwd,
            cols,
            rows,
            initial_cmd.as_deref(),
            shell_id.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pty_write(
    pty: State<'_, PtyManager>,
    tab_id: String,
    data: String,
) -> Result<(), String> {
    let mgr = pty.inner().clone();
    tauri::async_runtime::spawn_blocking(move || mgr.write(&tab_id, &data))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pty_resize(
    pty: State<'_, PtyManager>,
    tab_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let mgr = pty.inner().clone();
    tauri::async_runtime::spawn_blocking(move || mgr.resize(&tab_id, cols, rows))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pty_kill(pty: State<'_, PtyManager>, tab_id: String) -> Result<bool, String> {
    let mgr = pty.inner().clone();
    tauri::async_runtime::spawn_blocking(move || mgr.kill(&tab_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn restart_acp_session(
    acp_pool: State<'_, AcpPool>,
    session_id: String,
) -> Result<bool, String> {
    Ok(acp_pool.restart(&session_id).await)
}

#[tauri::command]
async fn stop_session(
    procs: State<'_, RunningProcesses>,
    acp_pool: State<'_, AcpPool>,
    session_id: String,
) -> Result<(), String> {
    let acp_cancelled = acp_pool.cancel(&session_id).await;
    let entry = {
        let mut map = procs.children.lock().await;
        map.remove(&session_id)
    };
    if let Some(mut rs) = entry {
        rs.cancelled.store(true, Ordering::SeqCst);
        if let Some(pid) = rs.pid {
            let _ = tauri::async_runtime::spawn_blocking(move || agents::kill_process_tree(pid)).await;
        }
        let _ = rs.child.kill().await;
    } else if !acp_cancelled {
        // Ensure no stale ACP worker lingers
        let _ = acp_pool.restart(&session_id).await;
    }
    Ok(())
}

#[tauri::command]
async fn db_list_sessions(limit: Option<usize>) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || store::list_sessions(limit.unwrap_or(100)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_save_session(session: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || store::upsert_session(&session))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_delete_session(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || store::delete_session(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_clear_sessions() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(store::clear_sessions)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_search_sessions(query: String, limit: Option<usize>) -> Result<Vec<SearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || store::search_sessions(&query, limit.unwrap_or(30)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_list_prompts() -> Result<Vec<PromptPreset>, String> {
    tauri::async_runtime::spawn_blocking(store::list_prompts)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_upsert_prompt(prompt: PromptPreset) -> Result<PromptPreset, String> {
    tauri::async_runtime::spawn_blocking(move || store::upsert_prompt(prompt))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_delete_prompt(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || store::delete_prompt(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_mark_prompt_used(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || store::mark_prompt_used(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_parrot_prompts() -> Result<ParrotImportResult, String> {
    tauri::async_runtime::spawn_blocking(store::import_parrot_prompts)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_list_saved_links() -> Result<Vec<SavedLink>, String> {
    tauri::async_runtime::spawn_blocking(store::list_saved_links)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_upsert_saved_link(link: SavedLink) -> Result<SavedLink, String> {
    tauri::async_runtime::spawn_blocking(move || store::upsert_saved_link(link))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn db_delete_saved_link(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || store::delete_saved_link(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn search_workspace_files(
    cwd: String,
    query: String,
    limit: Option<usize>,
) -> Vec<context::WorkspaceFileHit> {
    tauri::async_runtime::spawn_blocking(move || {
        context::search_workspace_files(&cwd, &query, limit.unwrap_or(18))
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn get_git_context_snippet(
    cwd: String,
    kind: String,
) -> Result<context::ContextSnippetResult, String> {
    tauri::async_runtime::spawn_blocking(move || context::get_git_context_snippet(&cwd, &kind))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_folder_tree_snippet(
    cwd: String,
    subdir: Option<String>,
    max_depth: Option<usize>,
) -> Result<context::ContextSnippetResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        context::get_folder_tree_snippet(&cwd, subdir.as_deref(), max_depth.unwrap_or(3))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fetch_url_markdown(url: String) -> Result<context::ContextSnippetResult, String> {
    tauri::async_runtime::spawn_blocking(move || context::fetch_url_markdown(&url))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_session_context_snippet(
    id: String,
) -> Result<context::ContextSnippetResult, String> {
    tauri::async_runtime::spawn_blocking(move || store::export_session_context_snippet(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_app_data_dir() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = agents::app_data_dir();
        let _ = std::fs::create_dir_all(&dir);
        agents::open_target(&dir.to_string_lossy(), "explorer")
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_extensions(workspace_cwd: Option<String>) -> ExtensionsSnapshot {
    tauri::async_runtime::spawn_blocking(move || {
        extensions::scan_extensions(workspace_cwd.as_deref())
    })
    .await
    .unwrap_or(ExtensionsSnapshot {
        mcp_servers: Vec::new(),
        skills: Vec::new(),
        plugins: Vec::new(),
        rule_files: Vec::new(),
    })
}

#[tauri::command]
async fn upsert_mcp_server(
    source: String,
    workspace_cwd: Option<String>,
    name: String,
    transport: String,
    target: String,
    args: Vec<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        extensions::upsert_mcp_server(
            &source,
            workspace_cwd.as_deref(),
            &name,
            &transport,
            &target,
            args,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn remove_mcp_server(
    source: String,
    config_path: String,
    name: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        extensions::remove_mcp_server(&source, &config_path, &name)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn toggle_mcp_server(
    source: String,
    config_path: String,
    name: String,
    enabled: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        extensions::toggle_mcp_server(&source, &config_path, &name, enabled)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ping_mcp_server(transport: String, target: String) -> McpPingResult {
    tauri::async_runtime::spawn_blocking(move || extensions::ping_mcp_server(&transport, &target))
        .await
        .unwrap_or(McpPingResult {
            ok: false,
            latency_ms: 0,
            detail: "Ping task failed".into(),
        })
}

#[tauri::command]
async fn sync_rules_files(workspace_cwd: String, source_name: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        extensions::sync_rules_files(&workspace_cwd, &source_name)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn load_byok_providers() -> Vec<ByokProvider> {
    tauri::async_runtime::spawn_blocking(byok::load_byok_providers)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn save_byok_providers(providers: Vec<ByokProvider>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || byok::save_byok_providers(&providers))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_agy_usage() -> Vec<QuotaItem> {
    tauri::async_runtime::spawn_blocking(|| {
        let cfg = agents::load_config();
        agents::get_agy_usage(&cfg)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn get_provider_quota_overview() -> Vec<ProviderQuotaOverview> {
    tauri::async_runtime::spawn_blocking(|| {
        let cfg = agents::load_config();
        agents::get_provider_quota_overview(&cfg)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn generate_session_title(
    provider: String,
    user_message: String,
    assistant_message: String,
    mode: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        title::generate_session_title(&provider, &user_message, &assistant_message, &mode)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn run_byok_prompt(
    app: AppHandle,
    session_id: String,
    provider_id: String,
    model: String,
    prompt: String,
    history: Option<Vec<ByokMessage>>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let list = byok::load_byok_providers();
        let prov = list
            .iter()
            .find(|p| p.id == provider_id)
            .ok_or_else(|| format!("BYOK provider `{provider_id}` not found."))?;
        let hist = history.unwrap_or_default();
        byok::run_byok_prompt(&app, &session_id, prov, &model, &prompt, &hist)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_changed_files(cwd: String) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_changed_files(&cwd))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn git_diff_summary(cwd: String) -> String {
    tauri::async_runtime::spawn_blocking(move || agents::git_diff_summary(&cwd))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn git_diff_file(cwd: String, file_path: String) -> String {
    tauri::async_runtime::spawn_blocking(move || agents::git_diff_file(&cwd, &file_path))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn git_numstat(cwd: String) -> DiffNumStat {
    tauri::async_runtime::spawn_blocking(move || agents::git_numstat(&cwd))
        .await
        .unwrap_or(DiffNumStat { added: 0, deleted: 0 })
}

#[tauri::command]
async fn git_file_numstat(cwd: String) -> Vec<agents::FileDiffStat> {
    tauri::async_runtime::spawn_blocking(move || agents::git_file_numstat(&cwd))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn git_stats_for_files(cwd: String, paths: Vec<String>) -> Vec<agents::FileDiffStat> {
    tauri::async_runtime::spawn_blocking(move || agents::git_stats_for_files(&cwd, &paths))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn export_db_backup() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let src = store::db_path();
        if !src.exists() {
            return Err("Database does not exist yet.".into());
        }
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let dst = agents::app_data_dir().join(format!("handoff-backup-{ts}.sqlite"));
        std::fs::copy(&src, &dst).map_err(|e| e.to_string())?;
        Ok(dst.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_diff_file_info(
    cwd: String,
    file_path: String,
    mode: Option<String>,
) -> agents::FileDiffInfo {
    tauri::async_runtime::spawn_blocking(move || {
        agents::git_diff_file_info(&cwd, &file_path, mode.as_deref())
    })
    .await
    .unwrap_or_else(|_| agents::FileDiffInfo {
        diff: String::new(),
        is_untracked: false,
        is_binary: false,
        total_lines: 0,
        truncated: false,
        status: "M".into(),
    })
}

#[tauri::command]
async fn git_file_head_content(cwd: String, file_path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_file_head_content(&cwd, &file_path))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn git_image_diff_data_urls(
    cwd: String,
    file_path: String,
) -> Result<agents::ImageDiffResult, String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_image_diff_data_urls(&cwd, &file_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_stage_hunk(cwd: String, patch: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_stage_hunk(&cwd, &patch))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_unstage_hunk(cwd: String, patch: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_unstage_hunk(&cwd, &patch))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_discard_hunk(cwd: String, patch: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_discard_hunk(&cwd, &patch))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_stage_all(cwd: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_stage_all(&cwd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_discard_all(cwd: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_discard_all(&cwd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_full_diff(cwd: String) -> String {
    tauri::async_runtime::spawn_blocking(move || agents::git_full_diff(&cwd))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn git_stage_file(cwd: String, file_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_stage_file(&cwd, &file_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_unstage_file(cwd: String, file_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_unstage_file(&cwd, &file_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_discard_file(cwd: String, file_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_discard_file(&cwd, &file_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_commit(cwd: String, message: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_commit(&cwd, &message))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_dir(path: String) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        let allowed = agents::default_allowed_roots(&cfg);
        if !agents::is_path_within_allowed(&path, &allowed) {
            return Err("Access denied: path is outside configured workspaces.".into());
        }
        agents::list_dir(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_file_text(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        let allowed = agents::default_allowed_roots(&cfg);
        if !agents::is_path_within_allowed(&path, &allowed) {
            return Err("Access denied: file is outside configured workspaces.".into());
        }
        agents::read_file_text(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn write_file_text(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        let allowed = agents::default_allowed_roots(&cfg);
        if !agents::is_path_within_allowed(&path, &allowed) {
            return Err("Access denied: file is outside configured workspaces.".into());
        }
        agents::write_file_text(&path, &content)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_pasted_image(bytes: Vec<u8>, ext: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agents::save_pasted_image(bytes, &ext))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_pasted_file(name: String, bytes: Vec<u8>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agents::save_pasted_file(&name, bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn inspect_file_text(
    path: String,
    max_bytes: Option<u64>,
) -> Result<agents::FileInspectResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        let allowed = agents::default_allowed_roots(&cfg);
        if !agents::is_path_within_allowed(&path, &allowed) {
            return Err("Access denied: file is outside configured workspaces.".into());
        }
        agents::inspect_file_text(&path, max_bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_file_mtime_ms(path: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        let allowed = agents::default_allowed_roots(&cfg);
        if !agents::is_path_within_allowed(&path, &allowed) {
            return Err("Access denied: file is outside configured workspaces.".into());
        }
        agents::get_file_mtime_ms(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_file_bytes_base64(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        let allowed = agents::default_allowed_roots(&cfg);
        if !agents::is_path_within_allowed(&path, &allowed) {
            return Err("Access denied: file is outside configured workspaces.".into());
        }
        agents::read_file_bytes_base64(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_image_data_url(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        let allowed = agents::default_allowed_roots(&cfg);
        if !agents::is_path_within_allowed(&path, &allowed) {
            return Err("Access denied: file is outside configured workspaces.".into());
        }
        agents::read_image_data_url(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_file_data_url(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = agents::load_config();
        let allowed = agents::default_allowed_roots(&cfg);
        if !agents::is_path_within_allowed(&path, &allowed) {
            return Err("Access denied: file is outside configured workspaces.".into());
        }
        agents::read_file_data_url(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn create_worktree(repo_path: String, branch_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agents::create_worktree(&repo_path, &branch_name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_list_worktrees(repo_path: String) -> Vec<WorktreeEntry> {
    tauri::async_runtime::spawn_blocking(move || agents::git_list_worktrees(&repo_path))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn git_remove_worktree(repo_path: String, wt_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::git_remove_worktree(&repo_path, &wt_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_last_provider_log(provider: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agents::read_last_provider_log(&provider))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_target(target: String, kind: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::open_target(&target, &kind))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn launch_login(provider: String, config_dir: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        agents::launch_login(&provider, config_dir.as_deref().unwrap_or(""))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn install_agent(provider: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::install_agent(&provider))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pick_binary_file(title: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = '{}'; $d.Filter = 'Executables & Scripts (*.exe;*.cmd;*.bat;*.ps1)|*.exe;*.cmd;*.bat;*.ps1|All files (*.*)|*.*'; if ($d.ShowDialog() -eq 'OK') {{ $d.FileName }}",
            title.replace('\'', "''")
        );
        let out = agents::silent_cmd("powershell")
            .args(["-NoProfile", "-STA", "-Command", &script])
            .output()
            .ok()?;
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if p.is_empty() { None } else { Some(p) }
    })
    .await
    .ok()
    .flatten()
}

#[cfg(windows)]
fn pick_folder_windows(title: &str, owner_hwnd: Option<isize>) -> Option<String> {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS,
        SIGDN_FILESYSPATH,
    };

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let _guard = ComGuard(hr.is_ok());

        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let opts = dialog.GetOptions().ok()?;
        dialog
            .SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)
            .ok()?;

        let wide_title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        let _ = dialog.SetTitle(PCWSTR(wide_title.as_ptr()));

        let owner = owner_hwnd.map(|h| HWND(h as *mut core::ffi::c_void));
        if dialog.Show(owner).is_err() {
            return None;
        }

        let item = dialog.GetResult().ok()?;
        let display: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let path = display.to_string().ok();
        CoTaskMemFree(Some(display.0 as *const core::ffi::c_void));
        path.filter(|p| !p.trim().is_empty())
    }
}

#[tauri::command]
async fn pick_folder(window: tauri::Window, title: String) -> Option<String> {
    #[cfg(windows)]
    {
        let owner_hwnd = window.hwnd().ok().map(|h| h.0 as isize);
        // Dedicated OS thread so STA COM init never conflicts with Tokio pool threads.
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let _ = tx.send(pick_folder_windows(&title, owner_hwnd));
        });
        rx.await.ok().flatten()
    }
    #[cfg(not(windows))]
    {
        let _ = (window, title);
        None
    }
}

#[tauri::command]
async fn pick_files() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let script = "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Multiselect = $true; $d.Title = 'Attach Images or Files'; if ($d.ShowDialog() -eq 'OK') { $d.FileNames -join \"`n\" }";
        let out = agents::silent_cmd("powershell")
            .args(["-NoProfile", "-STA", "-Command", script])
            .output();
        match out {
            Ok(o) => String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(String::from)
                .collect(),
            Err(_) => Vec::new(),
        }
    })
    .await
    .unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(RunningProcesses::default())
        .manage(AcpPool::default())
        .manage(AcpPermissionBus::default())
        .manage(AskQuestionBus::default())
        .manage(PtyManager::default())
        .setup(|app| {
            window_state::restore_and_track(app.handle());
            app.state::<AcpPool>().start_idle_reaper();
            // Safety fallback: never leave main window hidden if JS throws before show_main_window
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(900));
                if let Some(w) = handle.get_webview_window("main") {
                    if let Ok(false) = w.is_visible() {
                        let _ = w.show();
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            show_main_window,
            load_config,
            save_config,
            detect_agents,
            check_account_auth,
            send_prompt,
            send_acp_prompt,
            restart_acp_session,
            git_merge_branch,
            respond_permission,
            respond_question,
            diagnose_provider,
            diagnose_all_providers,
            pty_list_shells,
            pty_path_exists,
            pty_spawn,
            pty_write,
            pty_resize,
            pty_kill,
            stop_session,
            db_list_sessions,
            db_save_session,
            db_delete_session,
            db_clear_sessions,
            db_search_sessions,
            db_list_prompts,
            db_upsert_prompt,
            db_delete_prompt,
            db_mark_prompt_used,
            import_parrot_prompts,
            db_list_saved_links,
            db_upsert_saved_link,
            db_delete_saved_link,
            search_workspace_files,
            get_git_context_snippet,
            get_folder_tree_snippet,
            fetch_url_markdown,
            export_session_context_snippet,
            open_app_data_dir,
            scan_extensions,
            upsert_mcp_server,
            remove_mcp_server,
            toggle_mcp_server,
            ping_mcp_server,
            sync_rules_files,
            load_byok_providers,
            save_byok_providers,
            run_byok_prompt,
            generate_session_title,
            git_changed_files,
            git_diff_summary,
            git_diff_file,
            git_diff_file_info,
            git_file_head_content,
            git_image_diff_data_urls,
            git_stage_hunk,
            git_unstage_hunk,
            git_discard_hunk,
            git_stage_all,
            git_discard_all,
            git_numstat,
            git_file_numstat,
            git_stats_for_files,
            export_db_backup,
            git_full_diff,
            git_stage_file,
            git_unstage_file,
            git_discard_file,
            git_commit,
            list_dir,
            read_file_text,
            inspect_file_text,
            get_file_mtime_ms,
            read_file_bytes_base64,
            write_file_text,
            save_pasted_image,
            save_pasted_file,
            read_image_data_url,
            read_file_data_url,
            create_worktree,
            git_list_worktrees,
            git_remove_worktree,
            read_last_provider_log,
            get_agy_usage,
            get_provider_quota_overview,
            open_target,
            launch_login,
            install_agent,
            pick_binary_file,
            pick_folder,
            pick_files,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Handoff");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            app_handle.state::<AcpPool>().shutdown_all_blocking();
            app_handle.state::<PtyManager>().shutdown_all();
            if let Ok(mut map) = app_handle.state::<RunningProcesses>().children.try_lock() {
                for (_, rs) in map.drain() {
                    rs.cancelled.store(true, Ordering::SeqCst);
                    if let Some(pid) = rs.pid {
                        agents::kill_process_tree(pid);
                    }
                }
            }
        }
    });
}
