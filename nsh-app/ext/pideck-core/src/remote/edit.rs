//! Mobile edits use an exact byte revision, independent of the lossy file preview.
use super::{ApiError, ApiResult, access::secret, transfer};
use crate::files;
use base64::prelude::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

#[cfg(test)]
mod tests;

const LIMIT: usize = 256 * 1024;
const BOM: &str = "\u{feff}";

fn conflict() -> ApiError {
    ApiError(409, "文件已变化，请返回并重新打开文件".into())
}
fn too_large() -> ApiError {
    ApiError(413, "只能编辑不超过 256 KiB 的文件".into())
}
fn unsupported() -> ApiError {
    ApiError(415, "只能编辑 UTF-8 普通文本文件".into())
}
fn failed(_: std::io::Error) -> ApiError {
    ApiError(409, "无法保存，请检查文件权限和磁盘空间".into())
}

fn validate(text: &str) -> ApiResult<()> {
    if text.len() > LIMIT {
        return Err(too_large());
    }
    if files::binary_format(text.trim_start_matches(BOM).as_bytes()).is_some()
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
    {
        return Err(unsupported());
    }
    Ok(())
}

fn snapshot(
    root: &Path,
    rel: &str,
    writing: bool,
) -> ApiResult<(PathBuf, String, fs::Permissions)> {
    let path = transfer::existing(root, rel)?;
    if !path.is_file() {
        return Err(unsupported());
    }
    // Replacement must not confer write access to a read-only file in a writable directory.
    let file = OpenOptions::new()
        .read(true)
        .write(writing)
        .open(&path)
        .map_err(failed)?;
    let meta = file.metadata().map_err(failed)?;
    if !meta.is_file() || !transfer::single_link(&path, &meta) {
        return Err(unsupported());
    }
    if writing && meta.permissions().readonly() {
        return Err(ApiError(409, "文件只读，无法保存".into()));
    }
    if meta.len() > LIMIT as u64 {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    file.take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    if bytes.len() > LIMIT {
        return Err(too_large());
    }
    let raw = String::from_utf8(bytes).map_err(|_| unsupported())?;
    validate(&raw)?;
    Ok((path, raw, meta.permissions()))
}

// A textarea always exposes LF. Retain the host's individual separators for mixed files.
fn normalize(raw: &str) -> (String, Vec<&'static str>) {
    let mut separators = Vec::new();
    let mut text = raw.strip_prefix(BOM).unwrap_or(raw);
    let mut content = String::with_capacity(text.len());
    while let Some(at) = text.find(['\r', '\n']) {
        let (line, rest) = text.split_at(at);
        let eol = if rest.starts_with("\r\n") {
            "\r\n"
        } else if rest.starts_with('\r') {
            "\r"
        } else {
            "\n"
        };
        separators.push(eol);
        content.push_str(line);
        content.push('\n');
        text = &rest[eol.len()..];
    }
    content.push_str(text);
    (content, separators)
}

// ReplaceFile preserves the target DACL. A plain rename on Windows inherits the temp file's ACL.
#[cfg(windows)]
fn replace(temp: &Path, path: &Path) -> std::io::Result<()> {
    use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn ReplaceFileW(
            target: *const u16,
            source: *const u16,
            backup: *const u16,
            flags: u32,
            exclude: *mut std::ffi::c_void,
            reserved: *mut std::ffi::c_void,
        ) -> i32;
    }
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (target, source) = (wide(path), wide(temp));
    // SAFETY: both paths are NUL-terminated and live through this synchronous call.
    let ok = unsafe {
        ReplaceFileW(
            target.as_ptr(),
            source.as_ptr(),
            null_mut(),
            0,
            null_mut(),
            null_mut(),
        )
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(unix)]
fn replace(temp: &Path, path: &Path) -> std::io::Result<()> {
    fs::rename(temp, path)
}

pub(super) fn run(
    root: &Path,
    op: &str,
    body: &Value,
    authorize: impl Fn() -> ApiResult<()>,
) -> ApiResult<Value> {
    let rel = body["path"].as_str().ok_or_else(ApiError::bad)?;
    if !matches!(op, "editRead" | "editSave")
        || rel.is_empty()
        || rel.split('/').any(|part| part.starts_with('.'))
        || rel.contains([
            '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}', '\u{202e}', '\u{2066}', '\u{2067}',
            '\u{2068}', '\u{2069}',
        ])
    {
        return Err(ApiError::bad());
    }
    authorize()?;
    let (path, raw, permissions) = snapshot(root, rel, op == "editSave")?;
    let version = BASE64_URL_SAFE_NO_PAD.encode(
        Sha256::new()
            .chain_update(rel)
            .chain_update([0])
            .chain_update(&raw)
            .finalize(),
    );
    let (content, separators) = normalize(&raw);
    let first = separators.first().copied().unwrap_or("\n");
    let mixed = separators.iter().any(|&s| s != first);
    let bom = raw.starts_with(BOM);
    if op == "editRead" {
        let eol = if mixed {
            "mixed"
        } else {
            match first {
                "\r\n" => "CRLF",
                "\r" => "CR",
                _ => "LF",
            }
        };
        return Ok(json!({"content":content,"version":version,"eol":eol,"bom":bom}));
    }
    if body["version"].as_str() != Some(&version) {
        return Err(conflict());
    }
    let draft = body["content"].as_str().ok_or_else(ApiError::bad)?;
    validate(draft)?;
    if draft.contains('\r') || (!bom && draft.starts_with(BOM)) {
        return Err(ApiError::bad());
    }
    if mixed && draft.matches('\n').count() != separators.len() {
        return Err(ApiError(
            409,
            "混合换行文件不能增删行，请在电脑上处理".into(),
        ));
    }
    let mut output = String::with_capacity(draft.len());
    if bom {
        output.push_str(BOM);
    }
    for (i, line) in draft.split('\n').enumerate() {
        if i > 0 {
            output.push_str(separators.get(i - 1).copied().unwrap_or(first));
        }
        output.push_str(line);
    }
    validate(&output)?;
    if output == raw {
        return Ok(json!({"ok":true}));
    }
    let temp = path.with_file_name(format!(".pideck-{}.tmp", secret()?));
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp).map_err(failed)?;
    let result = (|| {
        file.write_all(output.as_bytes()).map_err(failed)?;
        file.set_permissions(permissions.clone()).map_err(failed)?;
        file.sync_all().map_err(failed)?;
        drop(file);
        // Serialize the final check and replacement across all paired devices.
        static SAVES: Mutex<()> = Mutex::new(());
        let _guard = SAVES.lock().map_err(|_| conflict())?;
        authorize()?;
        let current = snapshot(root, rel, true).map_err(|_| conflict())?;
        if current != (path.clone(), raw, permissions) {
            return Err(conflict());
        }
        replace(&temp, &path).map_err(failed)?;
        Ok(json!({"ok":true}))
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
