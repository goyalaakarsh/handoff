use super::{app_data_dir, config_path, HandoffConfig};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

type CachedDataUrl = (u64, Option<SystemTime>, String);
static DATA_URL_CACHE: OnceLock<Mutex<HashMap<String, CachedDataUrl>>> = OnceLock::new();
const MAX_DATA_URL_ENTRIES: usize = 8;
const MAX_DATA_URL_CACHE_BYTES: usize = 24 * 1024 * 1024;
const DEFAULT_MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024; // 2 MB inline editor cap
const HARD_MAX_PREVIEW_BYTES: usize = 5 * 1024 * 1024; // 5 MB max read if forced
const HEX_DUMP_BYTES: usize = 4096;

pub fn is_path_within_allowed(target: &str, allowed_roots: &[PathBuf]) -> bool {
    let Ok(canon_target) = std::fs::canonicalize(target) else {
        // Fallback for non-existent paths: normalize parent
        let Some(parent) = Path::new(target).parent() else {
            return false;
        };
        let Ok(canon_parent) = std::fs::canonicalize(parent) else {
            return false;
        };
        return allowed_roots.iter().any(|root| {
            std::fs::canonicalize(root)
                .map(|r| canon_parent.starts_with(&r))
                .unwrap_or(false)
        });
    };
    allowed_roots.iter().any(|root| {
        std::fs::canonicalize(root)
            .map(|r| canon_target.starts_with(&r))
            .unwrap_or(false)
    })
}

pub fn default_allowed_roots(cfg: &HandoffConfig) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = cfg.workspaces.iter().map(PathBuf::from).collect();
    roots.push(app_data_dir());
    if let Ok(up) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let u = PathBuf::from(up);
        roots.push(u.join(".agents"));
        roots.push(u.join(".claude"));
        roots.push(u.join(".codex"));
        roots.push(u.join(".config").join("opencode"));
        roots.push(u.join(".gemini"));
    }
    roots
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileInspectResult {
    pub content: String,
    pub size: u64,
    pub mtime_ms: u64,
    pub encoding: String,
    pub eol: String,
    pub is_binary: bool,
    pub truncated: bool,
    pub hex_preview: String,
}

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".next",
    ".turbo",
    "__pycache__",
    ".venv",
    ".cache",
];

pub fn list_dir(path: &str) -> Result<Vec<FileEntry>, String> {
    let entries = std::fs::read_dir(path).map_err(|e| format!("Cannot read directory: {e}"))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = p.is_dir();
        if is_dir && SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(&name)) {
            continue;
        }
        let size = if is_dir {
            0
        } else {
            entry.metadata().map(|m| m.len()).unwrap_or(0)
        };
        out.push(FileEntry {
            name,
            path: p.to_string_lossy().to_string(),
            is_dir,
            size,
        });
    }
    out.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(out)
}

fn system_time_to_ms(t: Option<SystemTime>) -> u64 {
    t.and_then(|st| st.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn get_file_mtime_ms(path: &str) -> Result<u64, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    Ok(system_time_to_ms(meta.modified().ok()))
}

fn format_hex_dump(bytes: &[u8]) -> String {
    let slice = &bytes[..bytes.len().min(HEX_DUMP_BYTES)];
    let mut out = String::with_capacity(slice.len() * 5);
    for (row_idx, chunk) in slice.chunks(16).enumerate() {
        let offset = row_idx * 16;
        out.push_str(&format!("{offset:08x}  "));
        for i in 0..16 {
            if i < chunk.len() {
                out.push_str(&format!("{:02x} ", chunk[i]));
            } else {
                out.push_str("   ");
            }
            if i == 7 {
                out.push(' ');
            }
        }
        out.push_str(" |");
        for &b in chunk {
            if (0x20..=0x7e).contains(&b) {
                out.push(b as char);
            } else {
                out.push('.');
            }
        }
        out.push_str("|\n");
    }
    out
}

fn detect_eol(text: &str) -> &'static str {
    if text.contains("\r\n") {
        "CRLF"
    } else if text.contains('\n') {
        "LF"
    } else {
        "LF"
    }
}

pub fn decode_bytes_smart(bytes: &[u8]) -> (String, &'static str, bool) {
    // Check UTF-16 BOMs first
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return (String::from_utf16_lossy(&u16s), "UTF-16 LE", false);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return (String::from_utf16_lossy(&u16s), "UTF-16 BE", false);
    }
    // Check binary heuristic (NUL byte in first 8 KB)
    let sample = &bytes[..bytes.len().min(8192)];
    if sample.contains(&0) {
        return (String::new(), "Binary", true);
    }
    // UTF-8 (strip BOM if present)
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(body) {
        let enc = if body.len() != bytes.len() {
            "UTF-8 BOM"
        } else {
            "UTF-8"
        };
        return (s.to_string(), enc, false);
    }
    // Fallback: lossy UTF-8 / Latin-1 indicator
    let non_ctrl = sample
        .iter()
        .filter(|&&b| b >= 0x20 || matches!(b, b'\n' | b'\r' | b'\t'))
        .count();
    let ratio = if sample.is_empty() {
        1.0
    } else {
        non_ctrl as f64 / sample.len() as f64
    };
    if ratio < 0.85 {
        return (String::new(), "Binary", true);
    }
    (
        String::from_utf8_lossy(body).into_owned(),
        "Windows-1252 / Lossy",
        false,
    )
}

pub fn inspect_file_text(path: &str, max_bytes: Option<u64>) -> Result<FileInspectResult, String> {
    use std::io::Read;
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let size = meta.len();
    let mtime_ms = system_time_to_ms(meta.modified().ok());
    let cap = max_bytes
        .unwrap_or(DEFAULT_MAX_TEXT_BYTES)
        .min(HARD_MAX_PREVIEW_BYTES as u64) as usize;

    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity(size.min(cap as u64) as usize);
    let truncated = size > cap as u64;
    (&mut file)
        .take(cap as u64)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;

    let (content, encoding, is_binary) = decode_bytes_smart(&buf);
    if is_binary {
        return Ok(FileInspectResult {
            content: String::new(),
            size,
            mtime_ms,
            encoding: encoding.to_string(),
            eol: "—".to_string(),
            is_binary: true,
            truncated,
            hex_preview: format_hex_dump(&buf),
        });
    }

    let eol = detect_eol(&content).to_string();
    Ok(FileInspectResult {
        content,
        size,
        mtime_ms,
        encoding: encoding.to_string(),
        eol,
        is_binary: false,
        truncated,
        hex_preview: String::new(),
    })
}

pub fn read_file_text(path: &str) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > DEFAULT_MAX_TEXT_BYTES {
        return Err(
            "File is larger than 2 MB — use preview mode or open in an external editor.".into(),
        );
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let (content, _enc, is_binary) = decode_bytes_smart(&bytes);
    if is_binary {
        return Err("Binary file — cannot display as text.".into());
    }
    Ok(content)
}

pub fn save_pasted_file(name: &str, bytes: Vec<u8>) -> Result<String, String> {
    let dir = config_path()
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("pasted");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create attachments dir: {e}"))?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let safe_name: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let final_name = if safe_name.is_empty() {
        format!("file-{ts}.bin")
    } else {
        format!("{ts}-{safe_name}")
    };
    let path = dir.join(final_name);
    std::fs::write(&path, bytes).map_err(|e| format!("Cannot save attachment: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

pub fn read_image_data_url(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    if meta.len() > 12 * 1024 * 1024 {
        return Err("Image too large for inline preview (>12 MB).".into());
    }
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => "image/png",
    };
    Ok(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

pub(crate) fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn mime_from_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        "woff" => Some("font/woff"),
        "woff2" => Some("font/woff2"),
        "pdf" => Some("application/pdf"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "ogg" => Some("audio/ogg"),
        "m4a" => Some("audio/mp4"),
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "xls" => Some("application/vnd.ms-excel"),
        "csv" => Some("text/csv"),
        _ => None,
    }
}

pub fn read_file_bytes_base64(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    if meta.len() > 30 * 1024 * 1024 {
        return Err("File too large for inline preview (>30 MB). Open externally.".into());
    }
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    Ok(encode_base64(&bytes))
}

pub fn read_file_data_url(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    let len = meta.len();
    if len > 30 * 1024 * 1024 {
        return Err("File too large for inline preview (>30 MB). Open externally.".into());
    }
    let mtime = meta.modified().ok();
    let key = path.to_string();
    let cache = DATA_URL_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(g) = cache.lock() {
        if let Some((clen, cmtime, url)) = g.get(&key) {
            if *clen == len && *cmtime == mtime {
                return Ok(url.clone());
            }
        }
    }
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mime = mime_from_ext(&ext)
        .ok_or_else(|| "Unsupported binary format for inline preview.".to_string())?;
    let encoded = format!("data:{mime};base64,{}", encode_base64(&bytes));
    if encoded.len() <= 12 * 1024 * 1024 {
        if let Ok(mut g) = cache.lock() {
            let total_bytes: usize = g.values().map(|v| v.2.len()).sum();
            if g.len() >= MAX_DATA_URL_ENTRIES
                || total_bytes + encoded.len() > MAX_DATA_URL_CACHE_BYTES
            {
                g.clear();
            }
            g.insert(key, (len, mtime, encoded.clone()));
        }
    }
    Ok(encoded)
}

pub fn save_pasted_image(bytes: Vec<u8>, ext: &str) -> Result<String, String> {
    let clean_ext = match ext.to_lowercase().trim_start_matches('.') {
        "png" | "jpg" | "jpeg" | "webp" | "gif" => {
            ext.to_lowercase().trim_start_matches('.').to_string()
        }
        _ => "png".to_string(),
    };
    save_pasted_file(&format!("paste.{clean_ext}"), bytes)
}

pub fn write_file_text(path: &str, content: &str) -> Result<(), String> {
    std::fs::write(path, content).map_err(|e| format!("Failed to save file: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_bytes_detects_utf8_utf16_and_binary() {
        let (s, enc, bin) = decode_bytes_smart("hello — world".as_bytes());
        assert_eq!(s, "hello — world");
        assert_eq!(enc, "UTF-8");
        assert!(!bin);

        let mut u16_bytes = vec![0xFF, 0xFE];
        for c in "hi".encode_utf16() {
            u16_bytes.extend_from_slice(&c.to_le_bytes());
        }
        let (s16, enc16, bin16) = decode_bytes_smart(&u16_bytes);
        assert_eq!(s16, "hi");
        assert_eq!(enc16, "UTF-16 LE");
        assert!(!bin16);

        let (_, encb, isb) = decode_bytes_smart(&[0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
        assert!(isb);
        assert_eq!(encb, "Binary");
    }

    #[test]
    fn hex_dump_formats_cleanly() {
        let dump = format_hex_dump(b"Hello World!");
        assert!(dump.contains("00000000"));
        assert!(dump.contains("48 65 6c 6c"));
        assert!(dump.contains("|Hello World!|"));
    }

    #[test]
    fn path_allowlist_blocks_outside_roots() {
        let roots = vec![std::env::temp_dir()];
        let inside = std::env::temp_dir().to_string_lossy().to_string();
        assert!(is_path_within_allowed(&inside, &roots));
        assert!(!is_path_within_allowed("C:\\Windows\\System32\\cmd.exe", &roots));
    }
}
