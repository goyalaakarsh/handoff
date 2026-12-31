//! Integrated ConPTY / PTY terminal manager powered by `portable-pty`.
//!
//! Hardening notes (see `docs/terminal-qa-audit-2026-12-31.md`):
//! * **UTF-8** — output is decoded with a pending-tail buffer so multibyte
//!   characters split across reads are never corrupted.
//! * **Backpressure / batching** — chunks are coalesced (~16 ms or 32 KB)
//!   before being emitted and the channel is bounded, so a 195 KB build log
//!   costs ~60 IPC events instead of ~19 000.
//! * **Exit detection** — a dedicated waiter polls the child and emits
//!   `handoff-pty-exit` *with the exit code*, then drops the master so the
//!   reader unblocks (previously the tab became a zombie and the reader
//!   thread leaked until the tab was closed by hand).
//! * **Tree kill** — closing a tab / quitting runs `taskkill /T /F` so
//!   `npm run dev` style grandchildren do not survive.
//! * **Shell profiles** — pwsh 7 is preferred over Windows PowerShell 5.1,
//!   which rejects `&&`, and the choice is shared with the external terminal
//!   opener (`agents::open_target`).

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// How long a burst of output may accumulate before it is flushed.
const COALESCE: Duration = Duration::from_millis(16);
/// Hard cap on a single emitted chunk.
const MAX_BATCH: usize = 32 * 1024;
/// Reader read size.
const READER_BUF: usize = 16 * 1024;
/// Bound on queued-but-unflushed chunks (backpressure to the PTY).
const CHANNEL_DEPTH: usize = 256;
/// How often the waiter polls `try_wait`.
const WAIT_POLL: Duration = Duration::from_millis(100);
/// Grace period so the shell's final output lands before we close the master.
const DRAIN_GRACE: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Serialize)]
pub struct PtyDataEvent {
    pub tab_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PtyExitEvent {
    pub tab_id: String,
    /// `None` when the exit status could not be determined.
    pub code: Option<u32>,
    /// `exited` | `error`
    pub reason: String,
    pub success: bool,
}

/// Returned by `pty_spawn` so the UI can label the tab and show a status line.
#[derive(Debug, Clone, Serialize)]
pub struct PtySpawnResult {
    pub tab_id: String,
    /// The shell that was actually launched.
    pub shell: ShellProfile,
    /// Directory the shell was started in (requested cwd, or the process cwd).
    pub cwd: String,
    pub pid: u32,
}

/// One selectable shell. Serialized to the frontend by `pty_list_shells`.
#[derive(Debug, Clone, Serialize)]
pub struct ShellProfile {
    /// `pwsh` | `powershell` | `cmd` | `bash` | `wsl` | `sh`
    pub id: String,
    /// Human readable name, e.g. `PowerShell 7 · pwsh`.
    pub label: String,
    pub program: String,
    pub args: Vec<String>,
    /// True when the shell speaks POSIX syntax (`&&`, `export`, `mkdir -p`…).
    pub is_posix: bool,
}

struct PtyTab {
    master: Box<dyn MasterPty + Send>,
    /// Per-tab writer lock: a stuck shell must not block other tabs.
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Arc<Mutex<Box<dyn portable_pty::Child + Send + Sync>>>,
    pid: u32,
}

enum OutMsg {
    Data(String),
    Exit(Option<u32>),
}

#[derive(Clone, Default)]
pub struct PtyManager {
    tabs: Arc<Mutex<HashMap<String, PtyTab>>>,
}

// ---------------------------------------------------------------------------
// UTF-8 streaming decoder
// ---------------------------------------------------------------------------

/// Incremental UTF-8 decoder that keeps an incomplete trailing sequence
/// between reads instead of emitting U+FFFD for it.
#[derive(Default)]
struct Utf8Decoder {
    pending: Vec<u8>,
}

impl Utf8Decoder {
    fn feed(&mut self, chunk: &[u8]) -> String {
        self.pending.extend_from_slice(chunk);
        let mut out = String::with_capacity(self.pending.len());
        let mut consumed = 0usize;
        loop {
            let rest = &self.pending[consumed..];
            match std::str::from_utf8(rest) {
                Ok(s) => {
                    out.push_str(s);
                    consumed = self.pending.len();
                    break;
                }
                Err(e) => {
                    let valid = e.valid_up_to();
                    if valid > 0 {
                        // `from_utf8` already proved these bytes are valid.
                        out.push_str(&String::from_utf8_lossy(&rest[..valid]));
                        consumed += valid;
                    }
                    match e.error_len() {
                        Some(n) => {
                            out.push('\u{FFFD}');
                            consumed += n;
                        }
                        // Incomplete tail: keep it for the next read.
                        None => break,
                    }
                }
            }
        }
        self.pending.drain(..consumed);
        // Defensive: an incomplete sequence can never exceed 3 bytes.
        if self.pending.len() > 8 {
            out.push_str(&String::from_utf8_lossy(&self.pending));
            self.pending.clear();
        }
        out
    }
}

// ---------------------------------------------------------------------------
// Shell profiles
// ---------------------------------------------------------------------------

fn which(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(exe);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn program_dirs() -> Vec<String> {
    ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .collect()
}

fn pwsh_path() -> Option<PathBuf> {
    if let Some(p) = which("pwsh.exe") {
        return Some(p);
    }
    for base in program_dirs() {
        let root = Path::new(&base).join("PowerShell");
        let Ok(rd) = std::fs::read_dir(&root) else { continue };
        let mut versions: Vec<_> = rd.filter_map(|e| e.ok()).map(|e| e.path()).collect();
        versions.sort();
        for v in versions.into_iter().rev() {
            let c = v.join("pwsh.exe");
            if c.is_file() {
                return Some(c);
            }
        }
    }
    None
}

fn bash_path() -> Option<PathBuf> {
    for base in program_dirs() {
        for rel in ["Git/bin/bash.exe", "Git/usr/bin/bash.exe", "Git/bin/sh.exe"] {
            let c = Path::new(&base).join(rel);
            if c.is_file() {
                return Some(c);
            }
        }
    }
    which("bash.exe")
}

fn profile(
    id: &str,
    path: Option<PathBuf>,
    args: &[&str],
    label: &str,
    is_posix: bool,
) -> Option<ShellProfile> {
    path.map(|p| ShellProfile {
        id: id.to_string(),
        label: label.to_string(),
        program: p.to_string_lossy().into_owned(),
        args: args.iter().map(|s| s.to_string()).collect(),
        is_posix,
    })
}

/// Every **available** shell we know how to drive, best-first.
pub fn detect_shells() -> Vec<ShellProfile> {
    [
        profile("pwsh", pwsh_path(), &["-NoLogo"], "PowerShell 7 · pwsh", false),
        profile(
            "powershell",
            which("powershell.exe"),
            &["-NoLogo"],
            "Windows PowerShell 5.1",
            false,
        ),
        profile("cmd", which("cmd.exe"), &[], "Command Prompt", false),
        profile("bash", bash_path(), &["--login"], "Git Bash", true),
        profile("wsl", which("wsl.exe"), &[], "WSL", true),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Resolve a requested shell id, or the best available default.
pub fn resolve_shell_profile(id: Option<&str>) -> ShellProfile {
    let all = detect_shells();
    if let Some(want) = id {
        if let Some(s) = all.iter().find(|s| s.id == want) {
            return s.clone();
        }
    }
    if let Some(s) = all.first() {
        return s.clone();
    }
    ShellProfile {
        id: "sh".to_string(),
        label: "Default shell".to_string(),
        program: std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()),
        args: Vec::new(),
        is_posix: true,
    }
}

/// Clamp a requested size to something a ConPTY / shell can actually use.
fn clamp_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(4, 400),
        cols: cols.clamp(10, 500),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn emit_data(app: &AppHandle, tab_id: &str, data: String) {
    let _ = app.emit(
        "handoff-pty-data",
        PtyDataEvent {
            tab_id: tab_id.to_string(),
            data,
        },
    );
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

impl PtyManager {
    #[allow(clippy::too_many_arguments)]
    pub fn spawn(
        &self,
        app: AppHandle,
        cwd: &str,
        cols: u16,
        rows: u16,
        initial_cmd: Option<&str>,
        shell_id: Option<&str>,
    ) -> Result<PtySpawnResult, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(clamp_size(cols, rows))
            .map_err(|e| format!("Failed to open PTY: {e}"))?;

        let shell = resolve_shell_profile(shell_id);
        let mut cmd = CommandBuilder::new(&shell.program);
        for a in &shell.args {
            cmd.arg(a);
        }
        let start_cwd = if !cwd.trim().is_empty() && Path::new(cwd).is_dir() {
            Some(cwd.to_string())
        } else {
            None
        };
        if let Some(c) = &start_cwd {
            cmd.cwd(c);
        }
        let reported_cwd = start_cwd.clone().unwrap_or_else(|| {
            std::env::current_dir()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|_| cwd.to_string())
        });

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn shell in PTY: {e}"))?;
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to clone PTY reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to open PTY writer: {e}"))?;
        let writer = Arc::new(Mutex::new(writer));
        let pid = child.process_id().unwrap_or(0);
        let child = Arc::new(Mutex::new(child));

        let tab_id = format!("pty-{}", uuid::Uuid::new_v4());
        {
            let mut map = self.tabs.lock().map_err(|e| e.to_string())?;
            map.insert(
                tab_id.clone(),
                PtyTab {
                    master: pair.master,
                    writer: writer.clone(),
                    child: child.clone(),
                    pid,
                },
            );
        }

        if let Some(init) = initial_cmd.filter(|s| !s.trim().is_empty()) {
            // Best effort: the shell may already be gone.
            let _ = self.write(&tab_id, &format!("{init}\r\n"));
        }

        let (tx, rx) = mpsc::sync_channel::<OutMsg>(CHANNEL_DEPTH);
        let reader_eof = Arc::new(AtomicBool::new(false));

        // --- reader: decode UTF-8 and forward chunks --------------------
        {
            let tx = tx.clone();
            let eof = reader_eof.clone();
            std::thread::spawn(move || {
                let mut decoder = Utf8Decoder::default();
                let mut buf = [0u8; READER_BUF];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let text = decoder.feed(&buf[..n]);
                            if !text.is_empty() && tx.send(OutMsg::Data(text)).is_err() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                eof.store(true, Ordering::SeqCst);
            });
        }

        // --- flusher: coalesce and emit --------------------------------
        {
            let app = app.clone();
            let tid = tab_id.clone();
            std::thread::spawn(move || {
                let mut pending = String::new();
                let mut first: Option<Instant> = None;
                loop {
                    match rx.recv_timeout(COALESCE) {
                        Ok(OutMsg::Data(s)) => {
                            if first.is_none() {
                                first = Some(Instant::now());
                            }
                            pending.push_str(&s);
                            let burst_full = first.map(|t| t.elapsed() >= COALESCE).unwrap_or(false);
                            if pending.len() >= MAX_BATCH || burst_full {
                                emit_data(&app, &tid, std::mem::take(&mut pending));
                                first = None;
                            }
                        }
                        Ok(OutMsg::Exit(code)) => {
                            if !pending.is_empty() {
                                emit_data(&app, &tid, std::mem::take(&mut pending));
                            }
                            let _ = app.emit(
                                "handoff-pty-exit",
                                PtyExitEvent {
                                    tab_id: tid.clone(),
                                    code,
                                    reason: if code.is_some() {
                                        "exited".to_string()
                                    } else {
                                        "error".to_string()
                                    },
                                    success: code == Some(0),
                                },
                            );
                            break;
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            if !pending.is_empty() {
                                emit_data(&app, &tid, std::mem::take(&mut pending));
                            }
                            first = None;
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            if !pending.is_empty() {
                                emit_data(&app, &tid, std::mem::take(&mut pending));
                            }
                            break;
                        }
                    }
                }
            });
        }

        // --- waiter: detect the real exit, then release the PTY ---------
        {
            let tid = tab_id.clone();
            let tabs_ref = self.tabs.clone();
            let eof = reader_eof.clone();
            std::thread::spawn(move || {
                let code: Option<u32> = loop {
                    let mut guard = match child.lock() {
                        Ok(g) => g,
                        Err(_) => break None,
                    };
                    match guard.try_wait() {
                        Ok(Some(status)) => break Some(status.exit_code()),
                        Ok(None) => {
                            drop(guard);
                            std::thread::sleep(WAIT_POLL);
                        }
                        Err(_) => break None,
                    }
                };
                // Let the shell's final output reach the reader first.
                std::thread::sleep(DRAIN_GRACE);
                // Dropping the master closes ConPTY and unblocks the reader.
                if let Ok(mut map) = tabs_ref.lock() {
                    map.remove(&tid);
                }
                let deadline = Instant::now() + Duration::from_millis(500);
                while !eof.load(Ordering::SeqCst) && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(5));
                }
                let _ = tx.send(OutMsg::Exit(code));
            });
        }

        Ok(PtySpawnResult {
            tab_id,
            shell,
            cwd: reported_cwd,
            pid,
        })
    }

    pub fn write(&self, tab_id: &str, data: &str) -> Result<(), String> {
        // Only hold the global map lock long enough to clone the handle.
        let writer = {
            let map = self.tabs.lock().map_err(|e| e.to_string())?;
            map.get(tab_id)
                .ok_or_else(|| format!("Terminal tab `{tab_id}` not found"))?
                .writer
                .clone()
        };
        let mut w = writer.lock().map_err(|e| e.to_string())?;
        w.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
        w.flush().map_err(|e| e.to_string())
    }

    pub fn resize(&self, tab_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let map = self.tabs.lock().map_err(|e| e.to_string())?;
        let tab = map
            .get(tab_id)
            .ok_or_else(|| format!("Terminal tab `{tab_id}` not found"))?;
        tab.master
            .resize(clamp_size(cols, rows))
            .map_err(|e| e.to_string())
    }

    /// Kill a tab **and its whole process tree**.
    pub fn kill(&self, tab_id: &str) -> Result<bool, String> {
        let removed = {
            let mut map = self.tabs.lock().map_err(|e| e.to_string())?;
            map.remove(tab_id)
        };
        match removed {
            Some(tab) => {
                kill_tree(tab.pid);
                if let Ok(mut c) = tab.child.lock() {
                    let _ = c.kill();
                }
                // Dropping master/writer releases the PTY and unblocks the reader.
                drop(tab.master);
                drop(tab.writer);
                Ok(true)
            }
            None => Ok(false),
        }
    }

    pub fn shutdown_all(&self) {
        let tabs: Vec<PtyTab> = match self.tabs.lock() {
            Ok(mut map) => map.drain().map(|(_, t)| t).collect(),
            Err(_) => return,
        };
        for tab in tabs {
            kill_tree(tab.pid);
            if let Ok(mut c) = tab.child.lock() {
                let _ = c.kill();
            }
        }
        // `tabs` dropped here → every master/writer is released.
    }
}

/// Terminate a process and every descendant of it.
pub fn kill_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(target_os = "windows")]
    crate::agents::kill_process_tree(pid);
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every possible split point of a multibyte-heavy string must round-trip.
    #[test]
    fn utf8_decoder_survives_every_split_point() {
        let src = "日本語🚀┌─┐ café ÄÖÜ ÿ";
        let bytes = src.as_bytes();
        for split in 0..=bytes.len() {
            let mut d = Utf8Decoder::default();
            let mut out = String::new();
            out.push_str(&d.feed(&bytes[..split]));
            out.push_str(&d.feed(&bytes[split..]));
            out.push_str(&d.feed(b""));
            assert_eq!(out, src, "split at byte {split}");
            assert!(d.pending.is_empty(), "no residue at split {split}");
        }
    }

    #[test]
    fn utf8_decoder_handles_byte_at_a_time() {
        let src = "aé你🚀z";
        let mut d = Utf8Decoder::default();
        let mut out = String::new();
        for b in src.as_bytes() {
            out.push_str(&d.feed(&[*b]));
        }
        assert_eq!(out, src);
        assert!(d.pending.is_empty());
    }

    #[test]
    fn utf8_decoder_replaces_invalid_bytes() {
        let mut d = Utf8Decoder::default();
        // The lone continuation byte is invalid; the truncated 3-byte sequence
        // after it is a *valid prefix* and must be held, not flushed as garbage.
        let out = d.feed(&[0x80, 0xE6, 0x97]);
        assert_eq!(out, "\u{FFFD}");
        assert_eq!(d.pending, vec![0xE6, 0x97]);
        // Completing the sequence yields the real character.
        assert_eq!(d.feed(&[0xA5]), "日");
        assert!(d.pending.is_empty());
        // A genuinely broken sequence must degrade to U+FFFD and, crucially,
        // must never be parked in `pending` (that would stall the stream).
        let mut d2 = Utf8Decoder::default();
        let out = d2.feed(&[0xE6, 0x28, 0xA1]);
        assert!(out.chars().any(|c| c == '\u{FFFD}'), "expected U+FFFD in {out:?}");
        assert!(d2.pending.is_empty(), "invalid bytes must not be held as pending");
    }

    #[test]
    fn utf8_decoder_holds_truncated_lead_bytes() {
        let mut d = Utf8Decoder::default();
        let out = d.feed(&[0xF0, 0x9F]);
        assert_eq!(out, "");
        assert_eq!(d.pending.len(), 2);
        assert_eq!(d.feed(&[0x9A, 0x80]), "🚀");
        assert!(d.pending.is_empty());
    }

    #[test]
    fn size_is_clamped() {
        assert_eq!(clamp_size(0, 0).cols, 10);
        assert_eq!(clamp_size(0, 0).rows, 4);
        assert_eq!(clamp_size(5000, 5000).cols, 500);
        assert_eq!(clamp_size(5000, 5000).rows, 400);
        assert_eq!(clamp_size(120, 30).cols, 120);
        assert_eq!(clamp_size(120, 30).rows, 30);
    }

    #[test]
    fn shell_catalog_is_ordered_best_first() {
        let shells = detect_shells();
        let ids: Vec<&str> = shells.iter().map(|s| s.id.as_str()).collect();
        let expected = ["pwsh", "powershell", "cmd", "bash", "wsl"];
        let filtered: Vec<&str> = expected
            .iter()
            .copied()
            .filter(|id| ids.contains(id))
            .collect();
        assert_eq!(ids, filtered, "available shells must stay best-first");
        // PowerShell 5.1 must never outrank pwsh when both exist.
        if let (Some(a), Some(b)) = (
            shells.iter().position(|s| s.id == "pwsh"),
            shells.iter().position(|s| s.id == "powershell"),
        ) {
            assert!(a < b);
        }
    }

    #[test]
    fn shell_resolution_prefers_default_when_id_unknown() {
        let resolved = resolve_shell_profile(Some("does-not-exist"));
        assert!(!resolved.program.is_empty());
        let fallback = resolve_shell_profile(None);
        assert_eq!(fallback.id, resolved.id);
        // An explicit, available id must be honoured.
        let shells = detect_shells();
        if let Some(first) = shells.first() {
            assert_eq!(resolve_shell_profile(Some(&first.id)).id, first.id);
        }
    }

    #[test]
    fn posix_flag_matches_shell_family() {
        for s in detect_shells() {
            let expect_posix = matches!(s.id.as_str(), "bash" | "wsl" | "sh");
            assert_eq!(s.is_posix, expect_posix, "shell {}", s.id);
            assert!(!s.label.is_empty());
            assert!(!s.program.is_empty());
        }
    }

    #[test]
    fn manager_defaults_to_empty() {
        let m = PtyManager::default();
        assert!(m.tabs.lock().unwrap().is_empty());
        assert!(!m.kill("nope").unwrap());
        m.shutdown_all();
    }
}
