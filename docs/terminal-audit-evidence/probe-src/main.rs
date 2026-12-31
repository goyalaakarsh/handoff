// Empirical behavior probe for the exact patterns used by handoff/src-tauri/src/pty.rs
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

struct Tab {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    done: Arc<AtomicBool>,
    buf: Arc<Mutex<Vec<u8>>>,
    chunks: Arc<Mutex<Vec<usize>>>,
}

fn spawn_tab(init: Option<&str>, cols: u16, rows: u16) -> Tab {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .expect("openpty");

    let mut cmd = CommandBuilder::new("powershell.exe");
    cmd.arg("-NoLogo");
    cmd.cwd(std::env::temp_dir());

    let child = pair.slave.spawn_command(cmd).expect("spawn");
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().expect("reader");
    let mut writer = pair.master.take_writer().expect("writer");

    // pty.rs writes initial_cmd BEFORE spawning the reader thread:
    if let Some(init) = init {
        writer.write_all(init.as_bytes()).ok();
        writer.flush().ok();
    }

    let done = Arc::new(AtomicBool::new(false));
    let buf = Arc::new(Mutex::new(Vec::new()));
    let chunks = Arc::new(Mutex::new(Vec::new()));
    let d2 = done.clone();
    let b2 = buf.clone();
    let c2 = chunks.clone();
    std::thread::spawn(move || {
        let mut rb = [0u8; 4096];
        loop {
            match reader.read(&mut rb) {
                Ok(0) => break,
                Ok(n) => {
                    b2.lock().unwrap().extend_from_slice(&rb[..n]);
                    c2.lock().unwrap().push(n);
                }
                Err(_) => break,
            }
        }
        d2.store(true, Ordering::SeqCst);
    });

    Tab { master: pair.master, writer, child, done, buf, chunks }
}

fn buf_text(t: &Tab) -> String {
    let b = t.buf.lock().unwrap();
    String::from_utf8_lossy(&b).to_string()
}

fn wait_for(t: &Tab, needle: &str, timeout_ms: u64) -> bool {
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(timeout_ms) {
        if buf_text(t).contains(needle) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

fn wait_done(t: &Tab, timeout_ms: u64) -> bool {
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(timeout_ms) {
        if t.done.load(Ordering::SeqCst) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    t.done.load(Ordering::SeqCst)
}

fn ps_alive(pid: u32) -> bool {
    let out = std::process::Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
        .creation_flags(0x0800_0000)
        .output();
    match out {
        Ok(o) => {
            let s = String::from_utf8_lossy(&o.stdout);
            s.contains(&pid.to_string())
        }
        Err(_) => false,
    }
}

fn main() {
    println!("=== HANDOFF PTY LAYER PROBE (portable-pty 0.8.1, Windows ConPTY) ===\n");

    // ---------- TEST 1: initial command race (cold "Run in terminal") ----------
    print!("[T1] initial_cmd written immediately at spawn ... ");
    let marker = format!("PROBE_INIT_{}", std::process::id());
    let init = format!("echo {marker}\r\n");
    let mut t1 = spawn_tab(Some(&init), 100, 14);
    let t0 = Instant::now();
    let found = wait_for(&t1, &marker, 10_000);
    println!(
        "{} ({} ms){}",
        if found { "MARKER SEEN" } else { "MARKER MISSING" },
        t0.elapsed().as_millis(),
        if found { "" } else { "  <-- initial command lost/raced" }
    );
    // show first 300 bytes for prompt/ordering diagnosis
    let preview = buf_text(&t1).replace("\r", "\\r").replace("\n", "\\n\n");
    let cut: String = preview.chars().take(400).collect();
    println!("    preview: {cut}\n");

    // ---------- TEST 2: natural `exit` -> reader EOF while master alive ----------
    print!("[T2] type exit; does reader reach EOF while master still held? ... ");
    let _ = t1.writer.write_all(b"exit\r\n");
    let _ = t1.writer.flush();
    let eof = wait_done(&t1, 6_000);
    println!(
        "{}{}",
        if eof { "EOF/ERR observed" } else { "NO EOF (reader blocked)" },
        if eof { "" } else { "  <-- handoff-pty-exit never fires on natural exit; exit badge dead" }
    );
    println!();

    // ---------- TEST 3: UTF-8 multibyte split across 4096-byte reads ----------
    println!("[T3] per-read String::from_utf8_lossy corruption on split multibyte:");
    let sample = "日本語🚀┌─┐ café".as_bytes();
    let mut worst = 0usize;
    let mut example = String::new();
    for cut in 1..sample.len() {
        // emulate arbitrary chunking at every boundary, two chunks
        let mut out = String::new();
        out.push_str(&String::from_utf8_lossy(&sample[..cut]));
        out.push_str(&String::from_utf8_lossy(&sample[cut..]));
        let repl = out.matches('\u{FFFD}').count();
        if repl > worst {
            worst = repl;
            example = out.clone();
        }
    }
    println!(
        "    naive lossy-per-chunk: worst replacement chars = {worst} (e.g. {:?})",
        example
    );
    // correct decoder with pending tail
    // proper streaming split at each boundary:
    let mut bad_cuts = 0;
    for cut in 1..sample.len() {
        let mut dec_pending: Vec<u8> = Vec::new();
        let mut dec_out = String::new();
        for chunk in [&sample[..cut], &sample[cut..]] {
            dec_pending.extend_from_slice(chunk);
            match std::str::from_utf8(&dec_pending) {
                Ok(s) => {
                    dec_out.push_str(s);
                    dec_pending.clear();
                }
                Err(e) => {
                    let v = e.valid_up_to();
                    dec_out.push_str(&String::from_utf8_lossy(&dec_pending[..v]));
                    dec_pending.drain(..v);
                }
            }
        }
        if dec_out != "日本語🚀┌─┐ café" {
            bad_cuts += 1;
        }
    }
    println!("    pending-tail decoder: bad splits = {bad_cuts}/{} (0 = correct)", sample.len() - 1);
    println!();

    // ---------- TEST 4: kill direct child leaves grandchild ----------
    println!("[T4] tab close -> child.kill() (TerminateProcess on powershell only):");
    let pidfile = std::env::temp_dir().join(format!("pty_probe_gc_{}.txt", std::process::id()));
    let _ = std::fs::remove_file(&pidfile);
    let mut t4 = spawn_tab(None, 100, 14);
    let ps_cmd = format!(
        "$p = Start-Process -FilePath ping.exe -ArgumentList '-n','120','127.0.0.1' -WindowStyle Hidden -PassThru; Set-Content -Path '{}' -Value $p.Id\r\n",
        pidfile.to_string_lossy()
    );
    let _ = t4.writer.write_all(ps_cmd.as_bytes());
    let _ = t4.writer.flush();
    let mut gc_pid: Option<u32> = None;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(10) {
        if let Ok(s) = std::fs::read_to_string(&pidfile) {
            if let Ok(p) = s.trim().parse::<u32>() {
                gc_pid = Some(p);
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    match gc_pid {
        Some(pid) => {
            println!("    grandchild ping.exe PID={pid} spawned; alive before kill: {}", ps_alive(pid));
            // replicate pty.rs kill(): remove tab -> child.kill(), then drop master/writer/child
            let mut child = t4.child;
            let _ = child.kill();
            drop(t4.writer);
            drop(t4.master);
            drop(child);
            std::thread::sleep(Duration::from_millis(2500));
            let alive = ps_alive(pid);
            println!(
                "    after child.kill()+drop master: grandchild alive = {alive}{}",
                if alive { "  <-- ORPHANED PROCESS (tree not killed)" } else { "" }
            );
            // cleanup
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/F", "/T"])
                .creation_flags(0x0800_0000)
                .status();
        }
        None => println!("    could not obtain grandchild PID (test inconclusive)"),
    }
    let _ = std::fs::remove_file(&pidfile);
    println!();

    // ---------- TEST 5: large output -> chunk/event flood ----------
    print!("[T5] 20k-line output throughput ... ");
    let mut t5 = spawn_tab(None, 200, 50);
    let cmd = "for($i=0;$i -lt 20000;$i++){ Write-Output (\"line {0}\" -f $i) }\r\n";
    let _ = t5.writer.write_all(cmd.as_bytes());
    let _ = t5.writer.flush();
    let start = Instant::now();
    let mut last_len = 0usize;
    let mut stable_since = Instant::now();
    while start.elapsed() < Duration::from_secs(40) {
        let len = t5.buf.lock().unwrap().len();
        if len != last_len {
            last_len = len;
            stable_since = Instant::now();
        } else if stable_since.elapsed() > Duration::from_millis(1200) && last_len > 100_000 {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let elapsed = start.elapsed().as_secs_f64();
    let bytes = t5.buf.lock().unwrap().len();
    let nchunks = t5.chunks.lock().unwrap().len();
    let maxc = t5.chunks.lock().unwrap().iter().copied().max().unwrap_or(0);
    println!(
        "\n    bytes={bytes} ({:.1} KB), reader chunks={nchunks} (max {maxc} B), drain ~{elapsed:.1}s",
        bytes as f64 / 1024.0
    );
    println!("    => in app, each chunk = 1 Tauri event + 1 xterm.write; ~{nchunks} IPC events for one command");
    let _ = t5.child.kill();
    drop(t5.master);

    // ---------- TEST 6: ConPTY output encoding for CJK/emoji ----------
    println!("\n[T6] raw bytes for CJK/emoji output through ConPTY:");
    let mut t6 = spawn_tab(None, 120, 30);
    // Build the string entirely inside PowerShell so input codepage is irrelevant:
    let cmd6 = "Write-Output (\"ZQ\" + [char]0x65E5 + [char]0x672C + [char]::ConvertFromUtf32(0x1F680) + \"ZQ\")\r\n";
    let _ = t6.writer.write_all(cmd6.as_bytes());
    let _ = t6.writer.flush();
    let mut got6 = false;
    let start6 = Instant::now();
    while start6.elapsed() < Duration::from_secs(8) {
        let b = t6.buf.lock().unwrap();
        if b.windows(2).any(|w| w == b"ZQ") {
            // wait for second marker
            let count = b.windows(2).filter(|w| w == b"ZQ").count();
            if count >= 2 {
                let all = b.clone();
                drop(b);
                if let Some(p1) = all.windows(2).position(|w| w == b"ZQ") {
                    let after = p1 + 2;
                    if let Some(rel) = all[after..].windows(2).position(|w| w == b"ZQ") {
                        let slice = &all[after..after + rel];
                        println!("    raw payload bytes: {:02x?}", slice);
                        println!("    valid UTF-8 decode: {:?}", std::str::from_utf8(slice).ok());
                        println!("    lossy decode: {:?}", String::from_utf8_lossy(slice));
                        let utf8_cjk = [0xe6, 0x97, 0xa5, 0xe6, 0x9c, 0xac];
                        let utf8_emoji = [0xf0, 0x9f, 0x9a, 0x80];
                        println!(
                            "    UTF-8 CJK seq present: {} ; UTF-8 emoji seq present: {}",
                            slice.windows(6).any(|w| w == utf8_cjk),
                            slice.windows(4).any(|w| w == utf8_emoji)
                        );
                        got6 = true;
                        break;
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    if !got6 {
        let b = t6.buf.lock().unwrap();
        println!("    markers not captured; total bytes {}; tail: {:?}", b.len(), String::from_utf8_lossy(&b[b.len().saturating_sub(200)..]));
    }
    let _ = t6.child.kill();
    drop(t6.master);

    println!("\n=== PROBE COMPLETE ===");
}
