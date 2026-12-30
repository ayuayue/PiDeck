//! File transfer and bounded literal search share the desktop project's directory exclusions.
use super::{ApiError, ApiResult, gateway::safe_path};
use crate::files;
use base64::prelude::*;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const LIMIT: usize = 8 * 1024 * 1024;
const TEXT_LIMIT: usize = 512 * 1024;
fn unavailable() -> ApiError {
    ApiError(404, "项目文件不可访问，请刷新目录".into())
}
fn too_large() -> ApiError {
    ApiError(413, "单个文件不能超过 8 MiB".into())
}

// Reparse-point checks cannot detect NTFS hard links. FileStandardInfo exposes their count
// without reading the file or requiring write access.
#[cfg(windows)]
pub(super) fn single_link(path: &Path, _: &fs::Metadata) -> bool {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[repr(C)]
    #[derive(Default)]
    struct FileStandardInfo {
        allocation: i64,
        size: i64,
        links: u32,
        delete_pending: u8,
        directory: u8,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandleEx(
            handle: std::os::windows::io::RawHandle,
            class: i32,
            info: *mut FileStandardInfo,
            size: u32,
        ) -> i32;
    }
    let Ok(file) = fs::OpenOptions::new().access_mode(0).open(path) else {
        return false;
    };
    let mut info = FileStandardInfo::default();
    // SAFETY: class 1 is FILE_STANDARD_INFO. Both the handle and the output buffer live through this call.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            1,
            &mut info,
            size_of::<FileStandardInfo>() as u32,
        )
    };
    ok != 0 && info.links == 1
}

#[cfg(unix)]
pub(super) fn single_link(_: &Path, meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    meta.nlink() == 1
}

// Reject links, junctions and short-name aliases, including aliases of hidden repository metadata.
pub(super) fn existing(root: &Path, rel: &str) -> ApiResult<PathBuf> {
    if !safe_path(rel) || rel.len() > 4096 {
        return Err(ApiError::bad());
    }
    let root = root.canonicalize().map_err(|_| unavailable())?;
    let mut path = root.clone();
    for part in rel.split('/').filter(|p| !p.is_empty()) {
        if files::is_ignored(part) {
            return Err(ApiError::bad());
        }
        path.push(part);
        let info = path.symlink_metadata().map_err(|_| unavailable())?;
        if !info.is_dir() && (!info.is_file() || !single_link(&path, &info)) {
            return Err(unavailable());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if info.file_attributes() & 0x400 != 0 {
                return Err(unavailable());
            }
        }
    }
    if path.canonicalize().map_err(|_| unavailable())? != path {
        return Err(unavailable());
    }
    Ok(path)
}

pub(super) fn upload(
    root: &Path,
    body: &Value,
    authorize: impl Fn() -> ApiResult<()>,
) -> ApiResult<Value> {
    let rel = body["path"].as_str().ok_or_else(ApiError::bad)?;
    let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    if !safe_path(rel)
        || name.is_empty()
        || name.len() > 255
        || files::is_ignored(name)
        || name.contains(['<', '>', '"', '|', '?', '*'])
        || name.trim() != name
    {
        return Err(ApiError::bad());
    }
    let data = body["data"].as_str().ok_or_else(ApiError::bad)?;
    if data.len() > LIMIT.div_ceil(3) * 4 {
        return Err(too_large());
    }
    let bytes = BASE64_STANDARD.decode(data).map_err(|_| ApiError::bad())?;
    if bytes.len() > LIMIT {
        return Err(too_large());
    }
    authorize()?;
    let path = existing(root, parent)?.join(name);
    let mut file = File::create_new(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => ApiError(409, "同名文件已存在，请改名后再上传".into()),
        _ => ApiError(409, "无法创建文件，请检查文件名和目录权限".into()),
    })?;
    if file
        .write_all(&bytes)
        .and_then(|_| file.sync_all())
        .is_err()
    {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(ApiError(500, "写入失败，请检查磁盘空间并刷新目录".into()));
    }
    Ok(json!({"ok":true}))
}

fn bytes(path: &Path, limit: usize) -> ApiResult<Vec<u8>> {
    if !path.is_file() {
        return Err(unavailable());
    }
    let file = File::open(path).map_err(|_| unavailable())?;
    if file.metadata().map_err(|_| unavailable())?.len() > limit as u64 {
        return Err(too_large());
    }
    let mut data = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| unavailable())?;
    if data.len() > limit {
        return Err(too_large());
    }
    Ok(data)
}

pub(super) fn read(root: &Path, op: &str, body: &Value) -> ApiResult<Value> {
    let rel = body["path"].as_str().unwrap_or_default();
    let path = existing(root, rel)?;
    if op == "search" {
        let query = body["query"]
            .as_str()
            .map(str::trim)
            .filter(|q| !q.is_empty() && q.len() <= 256 && !q.contains(['\n', '\r', '\0']))
            .ok_or_else(ApiError::bad)?;
        if !path.is_dir() {
            return Err(unavailable());
        }
        return search(root, rel, query);
    }
    let data = bytes(&path, LIMIT)?;
    let mime = match files::binary_format(&data) {
        Some("PNG") => "image/png",
        Some("JPEG") => "image/jpeg",
        Some("WebP") => "image/webp",
        Some("GIF") => "image/gif",
        _ => "application/octet-stream",
    };
    Ok(
        json!({"name":path.file_name().and_then(|s| s.to_str()),"mime":mime,"data":BASE64_STANDARD.encode(data)}),
    )
}

fn search(root: &Path, rel: &str, query: &str) -> ApiResult<Value> {
    let until = Instant::now() + Duration::from_secs(4);
    let mut pending = vec![rel.to_owned()];
    let mut matches = Vec::new();
    let mut truncated = false;
    let mut scanned = 0;
    let mut size = 0;
    'scan: while let Some(dir) = pending.pop() {
        let folder = existing(root, &dir)?;
        for entry in fs::read_dir(folder).map_err(|_| unavailable())? {
            scanned += 1;
            if scanned > 12000 || size >= 32 * 1024 * 1024 || Instant::now() >= until {
                truncated = true;
                break 'scan;
            }
            let Ok(entry) = entry else {
                truncated = true;
                continue;
            };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if files::is_ignored(&name) || !safe_path(&name) {
                continue;
            }
            let child = if dir.is_empty() {
                name
            } else {
                format!("{dir}/{name}")
            };
            let Ok(path) = existing(root, &child) else {
                continue;
            };
            if path.is_dir() {
                if child.matches('/').count() < 24 {
                    pending.push(child);
                } else {
                    truncated = true;
                }
                continue;
            }
            let Ok(data) = bytes(&path, TEXT_LIMIT) else {
                truncated = true;
                continue;
            };
            size += data.len();
            if data.contains(&0) || files::binary_format(&data).is_some() {
                continue;
            }
            let Ok(text) = std::str::from_utf8(&data) else {
                continue;
            };
            for (i, line) in text.lines().enumerate() {
                if let Some(at) = line.find(query) {
                    if matches.len() == 100 {
                        truncated = true;
                        break 'scan;
                    }
                    let start = line.floor_char_boundary(at.saturating_sub(80));
                    let snippet: String = line[start..].chars().take(360).collect();
                    matches.push(json!({"path":child,"line":i+1,"text":snippet}));
                }
            }
        }
    }
    Ok(json!({"matches":matches,"truncated":truncated}))
}
