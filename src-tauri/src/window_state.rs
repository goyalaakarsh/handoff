//! Reliable Windows window geometry & maximized state persistence for Tauri v2.
//! Never saves on `WindowEvent::Destroyed` (which fires after HWND unmaximize on Windows).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WindowEvent};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WindowState {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: 1240,
            height: 740,
            x: 0,
            y: 0,
            maximized: false,
        }
    }
}

fn state_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("window.json"))
}

fn load_state(app: &AppHandle) -> Option<WindowState> {
    let p = state_path(app)?;
    let raw = std::fs::read_to_string(p).ok()?;
    serde_json::from_str::<WindowState>(&raw).ok()
}

fn save_state_atomic(app: &AppHandle, st: &WindowState) {
    let Some(p) = state_path(app) else { return };
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(json) = serde_json::to_string_pretty(st) else {
        return;
    };
    let tmp = p.with_extension("json.tmp");
    if std::fs::write(&tmp, json).is_ok() {
        let _ = std::fs::rename(&tmp, &p);
    }
}

pub fn restore_and_track(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };

    let saved = load_state(app);
    let initial = saved.clone().unwrap_or_else(|| {
        let sz = win
            .outer_size()
            .unwrap_or(PhysicalSize::new(1240, 740));
        let pos = win
            .outer_position()
            .unwrap_or(PhysicalPosition::new(0, 0));
        WindowState {
            width: sz.width.max(960),
            height: sz.height.max(580),
            x: pos.x,
            y: pos.y,
            maximized: false,
        }
    });

    if let Some(saved) = saved {
        if saved.width >= 960 && saved.height >= 580 {
            let _ = win.set_size(PhysicalSize::new(saved.width, saved.height));
        }
        if saved.x > -10_000 && saved.y > -10_000 && saved.x < 10_000 && saved.y < 10_000 {
            if saved.x != 0 || saved.y != 0 {
                let _ = win.set_position(PhysicalPosition::new(saved.x, saved.y));
            }
        }
        if saved.maximized {
            let _ = win.maximize();
        }
    }

    let state = Arc::new(Mutex::new(initial));
    let handle = app.clone();
    let win_clone = win.clone();

    win.on_window_event(move |event| {
        if !matches!(
            event,
            WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::CloseRequested { .. }
        ) {
            return;
        }
        if win_clone.is_minimized().unwrap_or(false) {
            return;
        }
        let is_max = win_clone.is_maximized().unwrap_or(false);
        let mut guard = match state.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let prev_max = guard.maximized;
        guard.maximized = is_max;

        match event {
            WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                if !win_clone.is_visible().unwrap_or(false) {
                    return;
                }
                if !is_max {
                    if let Ok(sz) = win_clone.outer_size() {
                        if sz.width >= 960 && sz.height >= 580 {
                            guard.width = sz.width;
                            guard.height = sz.height;
                        }
                    }
                    if let Ok(pos) = win_clone.outer_position() {
                        guard.x = pos.x;
                        guard.y = pos.y;
                    }
                }
                if prev_max != is_max {
                    save_state_atomic(&handle, &guard);
                }
            }
            WindowEvent::CloseRequested { .. } => {
                save_state_atomic(&handle, &guard);
            }
            _ => {}
        }
    });
}
