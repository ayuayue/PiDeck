//! 仅解析应用生成的粘贴引用，普通 @项目路径仍由 Agent 处理。
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;

const MAX_BYTES: usize = 25 * 1024 * 1024;
const PREFIX: &str = "@paste-";
const ID_LEN: usize = 20;
const TOKEN_LEN: usize = PREFIX.len() + ID_LEN + ".txt".len();

fn valid_id(id: &str) -> bool {
    id.len() == ID_LEN && id.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn save(state: &Path, id: &str, text: &str) -> Result<String, String> {
    if !valid_id(id) || text.is_empty() || text.len() > MAX_BYTES {
        return Err("粘贴内容无效或超过 25 MiB".into());
    }
    let dir = state.join("paste-files");
    fs::create_dir_all(&dir).map_err(|_| "无法创建粘贴目录")?;
    let name = format!("paste-{id}.txt");
    let path = dir.join(&name);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&path).map_err(|_| "无法创建粘贴文件")?;
    if file.write_all(text.as_bytes()).is_err() {
        drop(file);
        let _ = fs::remove_file(path);
        return Err("写入粘贴文件失败".into());
    }
    Ok(name)
}

pub fn expand(state: &Path, message: &str) -> Result<Option<String>, String> {
    let mut result = String::new();
    let mut offset = 0;
    let mut remaining = MAX_BYTES;
    // 只扫描原消息，不递归展开日志里可能出现的引用。
    for (pos, _) in message.match_indices(PREFIX) {
        let Some(token) = message.get(pos..pos + TOKEN_LEN) else {
            continue;
        };
        let Some(id) = token[PREFIX.len()..].strip_suffix(".txt") else {
            continue;
        };
        if !valid_id(id)
            || message[..pos].ends_with(|c: char| !c.is_whitespace() && c != '(')
            || message[pos + TOKEN_LEN..].starts_with(|c: char| !c.is_whitespace() && c != ')')
        {
            continue;
        }
        let path = state.join("paste-files").join(&token[1..]);
        let error = "粘贴文件不可读，请重新粘贴后再发送";
        let meta = fs::symlink_metadata(&path).map_err(|_| error)?;
        if !meta.is_file() || meta.len() == 0 {
            return Err(error.into());
        }
        if meta.len() > remaining as u64 {
            return Err("粘贴文件合计不能超过 25 MiB".into());
        }
        result.push_str(&message[offset..pos]);
        let bytes = File::open(path)
            .map_err(|_| error)?
            .take(remaining as u64 + 1)
            .read_to_string(&mut result)
            .map_err(|_| error)?;
        if bytes as u64 != meta.len() {
            return Err(error.into());
        }
        remaining -= bytes;
        offset = pos + TOKEN_LEN;
    }
    if offset == 0 {
        return Ok(None);
    }
    result.push_str(&message[offset..]);
    Ok(Some(result))
}
