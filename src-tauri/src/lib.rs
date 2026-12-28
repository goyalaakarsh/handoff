mod agents;

use agents::{AgentStatus, HandoffConfig, PromptRequest, RunningProcesses};
use tauri::{AppHandle, Manager, State};

#[tauri::command]
fn show_main_window(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn load_config() -> HandoffConfig {
    agents::load_config()
}

#[tauri::command]
fn save_config(cfg: HandoffConfig) -> Result<(), String> {
    agents::save_config(&cfg)
}

#[tauri::command]
fn detect_agents() -> Vec<AgentStatus> {
    let cfg = agents::load_config();
    agents::detect_agents(&cfg)
}

#[tauri::command]
async fn send_prompt(
    app: AppHandle,
    procs: State<'_, RunningProcesses>,
    req: PromptRequest,
) -> Result<(), String> {
    let cfg = agents::load_config();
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
fn git_changed_files(cwd: String) -> Vec<String> {
    agents::git_changed_files(&cwd)
}

#[tauri::command]
fn git_diff_summary(cwd: String) -> String {
    agents::git_diff_summary(&cwd)
}

#[tauri::command]
fn create_worktree(repo_path: String, branch_name: String) -> Result<String, String> {
    agents::create_worktree(&repo_path, &branch_name)
}

#[tauri::command]
fn open_target(target: String, kind: String) -> Result<(), String> {
    agents::open_target(&target, &kind)
}

#[tauri::command]
fn launch_login(provider: String) -> Result<(), String> {
    agents::launch_login(&provider)
}

#[tauri::command]
fn install_agent(provider: String) -> Result<(), String> {
    agents::install_agent(&provider)
}

#[tauri::command]
fn pick_binary_file(title: String) -> Option<String> {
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
}

#[tauri::command]
fn pick_folder(title: String) -> Option<String> {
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
}

#[tauri::command]
fn pick_files() -> Vec<String> {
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
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(RunningProcesses::default())
        .invoke_handler(tauri::generate_handler![
            show_main_window,
            load_config,
            save_config,
            detect_agents,
            send_prompt,
            stop_session,
            git_changed_files,
            git_diff_summary,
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
