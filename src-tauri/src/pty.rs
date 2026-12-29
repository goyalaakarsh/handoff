//! Integrated ConPTY / PTY terminal manager powered by `portable-pty`.
//! Supports multiple tabs per workspace `cwd`, resize, write, clean tab close,
//! and guaranteed child cleanup on app exit.

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
pub struct PtyDataEvent {
    pub tab_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PtyExitEvent {
    pub tab_id: String,
}

struct PtyTab {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

#[derive(Clone, Default)]
pub struct PtyManager {
    tabs: Arc<Mutex<HashMap<String, PtyTab>>>,
}

impl PtyManager {
    pub fn spawn(
        &self,
        app: AppHandle,
        cwd: &str,
        cols: u16,
        rows: u16,
        initial_cmd: Option<&str>,
    ) -> Result<String, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.max(10),
                cols: cols.max(20),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to open PTY: {e}"))?;

        #[cfg(target_os = "windows")]
        let mut cmd = {
            let mut c = CommandBuilder::new("powershell.exe");
            c.arg("-NoLogo");
            c
        };
        #[cfg(not(target_os = "windows"))]
        let mut cmd = CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()));

        if !cwd.trim().is_empty() && std::path::Path::new(cwd).is_dir() {
            cmd.cwd(cwd);
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn shell in PTY: {e}"))?;
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to clone PTY reader: {e}"))?;
        let mut writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to open PTY writer: {e}"))?;

        if let Some(init) = initial_cmd.filter(|s| !s.trim().is_empty()) {
            let _ = writer.write_all(format!("{init}\r\n").as_bytes());
            let _ = writer.flush();
        }

        let tab_id = format!("pty-{}", uuid::Uuid::new_v4());
        self.tabs.lock().unwrap().insert(
            tab_id.clone(),
            PtyTab {
                master: pair.master,
                writer,
                child,
            },
        );

        let tid = tab_id.clone();
        let tabs_ref = self.tabs.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let text = String::from_utf8_lossy(&buf[..n]).to_string();
                        let _ = app.emit(
                            "handoff-pty-data",
                            PtyDataEvent {
                                tab_id: tid.clone(),
                                data: text,
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
            let _ = app.emit("handoff-pty-exit", PtyExitEvent { tab_id: tid.clone() });
            if let Ok(mut map) = tabs_ref.lock() {
                if let Some(mut tab) = map.remove(&tid) {
                    let _ = tab.child.kill();
                }
            }
        });

        Ok(tab_id)
    }

    pub fn write(&self, tab_id: &str, data: &str) -> Result<(), String> {
        let mut map = self.tabs.lock().map_err(|e| e.to_string())?;
        let tab = map
            .get_mut(tab_id)
            .ok_or_else(|| format!("Terminal tab `{tab_id}` not found"))?;
        tab.writer
            .write_all(data.as_bytes())
            .map_err(|e| e.to_string())?;
        tab.writer.flush().map_err(|e| e.to_string())
    }

    pub fn resize(&self, tab_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let map = self.tabs.lock().map_err(|e| e.to_string())?;
        let tab = map
            .get(tab_id)
            .ok_or_else(|| format!("Terminal tab `{tab_id}` not found"))?;
        tab.master
            .resize(PtySize {
                rows: rows.max(4),
                cols: cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())
    }

    pub fn kill(&self, tab_id: &str) -> Result<bool, String> {
        let mut map = self.tabs.lock().map_err(|e| e.to_string())?;
        if let Some(mut tab) = map.remove(tab_id) {
            let _ = tab.child.kill();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn shutdown_all(&self) {
        if let Ok(mut map) = self.tabs.lock() {
            for (_, mut tab) in map.drain() {
                let _ = tab.child.kill();
            }
        }
    }
}
