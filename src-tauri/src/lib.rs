mod acp;
mod agents;

use agents::{AccountAuthStatus, AgentStatus, FileEntry, HandoffConfig, PromptRequest, RunningProcesses};
use tauri::{AppHandle, Manager, State};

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

#[tauri::command]
async fn send_prompt(
    app: AppHandle,
    procs: State<'_, RunningProcesses>,
    req: PromptRequest,
) -> Result<(), String> {
    let cfg = tauri::async_runtime::spawn_blocking(agents::load_config)
        .await
        .unwrap_or_default();
    let children = procs.children.clone();
    agents::run_agent_prompt(app, children, req, cfg).await
}

#[tauri::command]
async fn stop_session(
    procs: State<'_, RunningProcesses>,
    session_id: String,
) -> Result<(), String> {
    let mut map = procs.children.lock().await;
    if let Some(mut child) = map.remove(&session_id) {
        let _ = child.kill().await;
    }
    Ok(())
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
    tauri::async_runtime::spawn_blocking(move || agents::list_dir(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_file_text(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agents::read_file_text(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn write_file_text(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agents::write_file_text(&path, &content))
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
async fn read_image_data_url(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agents::read_image_data_url(&path))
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

#[tauri::command]
async fn pick_folder(title: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '{}'; if ($d.ShowDialog() -eq 'OK') {{ $d.SelectedPath }}",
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
    tauri::Builder::default()
        .manage(RunningProcesses::default())
        .setup(|app| {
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
            stop_session,
            git_changed_files,
            git_diff_summary,
            git_diff_file,
            git_full_diff,
            git_stage_file,
            git_unstage_file,
            git_discard_file,
            git_commit,
            list_dir,
            read_file_text,
            write_file_text,
            save_pasted_image,
            save_pasted_file,
            read_image_data_url,
            create_worktree,
            open_target,
            launch_login,
            install_agent,
            pick_binary_file,
            pick_folder,
            pick_files,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Handoff");
}
