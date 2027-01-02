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
    write_new(&path, text)?;
    Ok(name)
}

fn write_new(path: &Path, text: &str) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|_| "无法创建粘贴文件")?;
    if file.write_all(text.as_bytes()).is_err() {
        drop(file);
        let _ = fs::remove_file(path);
        return Err("写入粘贴文件失败".into());
    }
    Ok(())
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
    remember(state, message, &result);
    Ok(Some(result))
}

// 只缓存显示用的短消息，不改写 pi JSONL、ACP 归档或发给模型的内容。
// 运行时回显与落盘消息的 ID 不一定相同，按正文定位，兼容换行和首尾空白差异。
fn display_path(state: &Path, text: &str) -> std::path::PathBuf {
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    let mut lines = text.trim().split("\r\n");
    digest.update(lines.next().unwrap_or_default());
    for line in lines {
        digest.update(b"\n");
        digest.update(line);
    }
    let key: String = digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    state.join("paste-files").join("references").join(key)
}

const MAX_DISPLAY_BYTES: usize = 64 * 1024;

fn remember(state: &Path, original: &str, expanded: &str) {
    if original.len() >= expanded.len() || original.len() > MAX_DISPLAY_BYTES {
        return;
    }
    let path = display_path(state, expanded);
    if fs::create_dir_all(path.parent().unwrap()).is_err() {
        return;
    }
    let _ = write_new(&path, original);
}

fn display_text(state: &Path, text: &str) -> Option<String> {
    if text.len() < TOKEN_LEN {
        return None;
    }
    let path = display_path(state, text);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_DISPLAY_BYTES as u64 {
        return None;
    }
    let mut original = String::new();
    File::open(path)
        .ok()?
        .take(MAX_DISPLAY_BYTES as u64 + 1)
        .read_to_string(&mut original)
        .ok()?;
    if original.len() != meta.len() as usize || !original.contains(PREFIX) {
        return None;
    }
    Some(original)
}

pub fn restore(state: &Path, response: &mut serde_json::Value) {
    for field in ["items", "events", "liveMessages"] {
        if let Some(rows) = response
            .get_mut(field)
            .and_then(serde_json::Value::as_array_mut)
        {
            for row in rows {
                if matches!(row["kind"].as_str(), Some("user" | "user_message"))
                    && let Some(text) = row["text"].as_str()
                    && let Some(original) = display_text(state, text)
                {
                    row["text"] = original.into();
                }
            }
        }
    }
    if let Some(history) = response.get_mut("history") {
        restore(state, history);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn paste_references_survive_echo_and_history_without_changing_model_input() {
        let state = std::env::temp_dir().join(format!(
            "pideck-paste-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let text = "日志😀\r\n".repeat(1500);
        let name = save(&state, "1234567890abcdef1234", &text).unwrap();
        let other = save(&state, "abcdef0123456789abcd", &"b".repeat(5000)).unwrap();
        let original = format!("分析 @{name} @src/main.ts @{other} 结束");
        let expanded = expand(&state, &original).unwrap().unwrap();
        assert_eq!(
            expanded,
            format!("分析 {text} @src/main.ts {} 结束", "b".repeat(5000))
        );
        let mut poll = json!({"events":[{"kind":"user_message", "text":expanded}, {"kind":"assistant", "text":expanded}],
            "history":{"items":[{"kind":"user", "text":expanded.replace("\r\n", "\n"), "imageCount":1}]}});
        restore(&state, &mut poll);
        assert_eq!(poll["events"][0]["text"], original);
        assert_eq!(poll["events"][1]["text"], expanded);
        assert_eq!(poll["history"]["items"][0]["text"], original);
        assert_eq!(poll["history"]["items"][0]["imageCount"], 1);
        assert_eq!(display_text(&state, &text), None);
        assert_eq!(
            fs::read_to_string(state.join("paste-files").join(&name)).unwrap(),
            text
        );
        fs::remove_dir_all(state).unwrap();
    }
}
