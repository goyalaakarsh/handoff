use super::{app_data_dir, config_path, HandoffConfig};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

type CachedDataUrl = (u64, Option<SystemTime>, String);
static DATA_URL_CACHE: OnceLock<Mutex<HashMap<String, CachedDataUrl>>> = OnceLock::new();
const MAX_DATA_URL_ENTRIES: usize = 8;
const MAX_DATA_URL_CACHE_BYTES: usize = 24 * 1024 * 1024;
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

/// Compute isolated environment variable overrides for a given provider + config_dir.
/// OpenCode stores auth tokens/DB under XDG_DATA_HOME/opencode and config under XDG_CONFIG_HOME/opencode.

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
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

pub fn read_file_text(path: &str) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > 1_048_576 {
        return Err("File is larger than 1 MB â€” open in an external editor.".into());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|_| "Binary file â€” cannot display as text.".into())
}

pub fn save_pasted_file(name: &str, bytes: Vec<u8>) -> Result<String, String> {
    let dir = config_path()
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("pasted");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create attachments dir: {e}"))?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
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
    if meta.len() > 8 * 1024 * 1024 {
        return Err("Image too large for inline preview (>8 MB)".into());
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

pub fn read_file_data_url(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    let len = meta.len();
    if len > 25 * 1024 * 1024 {
        return Err("File too large for inline preview (>25 MB). Open externally.".into());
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
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => return Err("Unsupported binary format for inline preview.".into()),
    };
    let encoded = format!("data:{mime};base64,{}", encode_base64(&bytes));
    if encoded.len() <= 10 * 1024 * 1024 {
        if let Ok(mut g) = cache.lock() {
            let total_bytes: usize = g.values().map(|v| v.2.len()).sum();
            if g.len() >= MAX_DATA_URL_ENTRIES || total_bytes + encoded.len() > MAX_DATA_URL_CACHE_BYTES {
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

