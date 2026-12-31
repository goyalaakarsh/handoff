// Focused follow-up: output encoding, exit status, master-drop EOF.
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn main() {
    let sys = native_pty_system();
    let pair = sys
        .openpty(PtySize { rows: 30, cols: 120, pixel_width: 0, pixel_height: 0 })
        .unwrap();
    let mut cmd = CommandBuilder::new("powershell.exe");
    cmd.arg("-NoLogo");
    let mut child = pair.slave.spawn_command(cmd).unwrap();
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().unwrap();
    let mut writer = pair.master.take_writer().unwrap();
    let done = Arc::new(AtomicBool::new(false));
    let buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let d2 = done.clone();
    let b2 = buf.clone();
    std::thread::spawn(move || {
        let mut rb = [0u8; 4096];
        loop {
            match reader.read(&mut rb) {
                Ok(0) => break,
                Ok(n) => b2.lock().unwrap().extend_from_slice(&rb[..n]),
                Err(_) => break,
            }
        }
        d2.store(true, Ordering::SeqCst);
    });

    // Report console code page + output encoding, then emit unicode via char codes,
    // with a sentinel built from char codes so its literal never appears in the echoed command.
    let script = "chcp; [Console]::OutputEncoding.WebName; $u = [string]([char]0x65E5 + [char]0x672C + [char]::ConvertFromUtf32(0x1F680)); $s = -join ([char[]](90,90,69,78,68)); Write-Output (\"PAYLOAD:\" + $u + \":\" + $s)\r\n";
    writer.write_all(script.as_bytes()).unwrap();
    writer.flush().unwrap();

    let start = Instant::now();
    let mut captured: Option<Vec<u8>> = None;
    while start.elapsed() < Duration::from_secs(12) {
        let b = buf.lock().unwrap();
        if let Some(pos) = b.windows(5).rposition(|w| w == b"ZZEND") {
            // find the PAYLOAD marker before the last sentinel
            if let Some(p) = b[..pos].windows(8).rposition(|w| w == b"PAYLOAD:") {
                captured = Some(b[p..pos + 5].to_vec());
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    let all = buf.lock().unwrap().clone();
    let text = String::from_utf8_lossy(&all);
    for line in text.lines() {
        let l = line.trim();
        if l.contains("Active code page") || l.contains("utf-8") || l.contains("IBM") || l.contains("PAYLOAD") {
            println!("LINE: {l}");
        }
    }
    match captured {
        Some(c) => {
            println!("PAYLOAD BYTES: {:02x?}", &c[..c.len().min(60)]);
            println!("PAYLOAD LOSSY: {}", String::from_utf8_lossy(&c));
            let has_utf8_cjk = c.windows(6).any(|w| w == [0xe6, 0x97, 0xa5, 0xe6, 0x9c, 0xac]);
            let has_utf8_emoji = c.windows(4).any(|w| w == [0xf0, 0x9f, 0x9a, 0x80]);
            // GBK encoding of 日本 = c8 d5 b1 be
            let has_gbk_cjk = c.windows(4).any(|w| w == [0xc8, 0xd5, 0xb1, 0xbe]);
            println!("UTF-8 CJK: {has_utf8_cjk}  UTF-8 emoji: {has_utf8_emoji}  GBK CJK: {has_gbk_cjk}");
        }
        None => println!("payload not captured; tail:\n{}", String::from_utf8_lossy(&all[all.len().saturating_sub(600)..])),
    }

    // Exit status after natural `exit`
    writer.write_all(b"exit\r\n").ok();
    writer.flush().ok();
    std::thread::sleep(Duration::from_secs(3));
    match child.try_wait() {
        Ok(Some(st)) => println!("try_wait after exit: Some(exit code {})", st.exit_code()),
        Ok(None) => println!("try_wait after exit: None (still active)"),
        Err(e) => println!("try_wait err: {e}"),
    }
    println!("reader done while master held: {}", done.load(Ordering::SeqCst));

    // Now drop master and see if reader unblocks
    drop(writer);
    drop(pair.master);
    let t = Instant::now();
    while !done.load(Ordering::SeqCst) && t.elapsed() < Duration::from_secs(4) {
        std::thread::sleep(Duration::from_millis(50));
    }
    println!("reader done after master drop: {}", done.load(Ordering::SeqCst));
    let _ = child.kill();
}
