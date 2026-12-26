use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use serde_json::{Value, json};

const MAX_ITEMS: usize = 240;
const TOOL_PREVIEW_CHARS: usize = 4000;

fn text_of_content(content: &Value, markers: bool) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|block| match block.get("type").and_then(Value::as_str) {
                Some("text") => block.get("text").and_then(Value::as_str).map(str::to_owned),
                Some("image") if markers => Some("[图片]".to_owned()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

fn normalize_args(value: Option<&Value>) -> Value {
    match value {
        Some(Value::String(raw)) => serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!({ "raw": raw })),
        Some(other) if !other.is_null() => other.clone(),
        _ => json!({}),
    }
}

fn normalize_assistant_blocks(message: &Value) -> Vec<Value> {
    let mut blocks = Vec::new();
    match message.get("content") {
        Some(Value::String(text)) => {
            if !text.is_empty() {
                blocks.push(json!({ "type": "text", "text": text }));
            }
        }
        Some(Value::Array(items)) => {
            for item in items {
                match item.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        let text = item.get("text").and_then(Value::as_str).unwrap_or_default();
                        if !text.is_empty() {
                            blocks.push(json!({ "type": "text", "text": text }));
                        }
                    }
                    Some("thinking") => {
                        let text = item.get("thinking").and_then(Value::as_str).unwrap_or_default();
                        if !text.is_empty() {
                            blocks.push(json!({ "type": "thinking", "text": text }));
                        }
                    }
                    Some("toolCall") => {
                        blocks.push(json!({
                            "type": "tool",
                            "id": item.get("id").and_then(Value::as_str).unwrap_or_default(),
                            "name": item.get("name").and_then(Value::as_str).unwrap_or("tool"),
                            "args": normalize_args(item.get("arguments")),
                        }));
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
    blocks
}

struct SessionBranch {
    session_id: String,
    cwd: String,
    messages: Vec<Value>,
}

/// 按绝对索引从活动分支中切出一页：`before_index` 为空时取最后一页，
/// 否则取该索引之前的最近一页。返回 `(items, start, has_more)`。
fn page_items(items: Vec<Value>, max_items: Option<usize>, before_index: Option<usize>) -> (Vec<Value>, usize, bool) {
    let total = items.len();
    let limit = max_items.unwrap_or(MAX_ITEMS).clamp(1, 1000);
    let end = before_index.map(|index| index.min(total)).unwrap_or(total);
    let start = end.saturating_sub(limit);
    let has_more = start > 0;
    (items[start..end].to_vec(), start, has_more)
}

// 普通分页只留图片块类型；显式点开才为指定消息保留数据。两条路径共用分支和编辑投影。
fn read_branch(file_path: &str, image_target: Option<&str>) -> Result<SessionBranch, String> {
    let path = Path::new(file_path);
    if file_path.trim().is_empty() || !path.is_file() {
        return Err(format!("会话文件不存在：{file_path}"));
    }
    let file = std::fs::File::open(path).map_err(|e| format!("读取会话文件失败：{e}"))?;
    let mut reader = BufReader::new(file);
    let mut session_id = String::new();
    let mut cwd = String::new();
    let mut entries = HashMap::new();
    let mut leaf = None;
    let mut line = Vec::new();
    const LINE_LIMIT: u64 = 64 * 1024 * 1024;
    loop {
        line.clear();
        let size = reader.by_ref().take(LINE_LIMIT + 1).read_until(b'\n', &mut line)
            .map_err(|e| format!("读取会话文件失败：{e}"))?;
        if size == 0 { break; }
        if size as u64 > LINE_LIMIT { return Err("会话单行超过 64 MiB，无法安全读取".into()); }
        let Ok(mut value) = serde_json::from_slice::<Value>(&line) else { continue };
        let Some(id) = value["id"].as_str().map(str::to_owned) else { continue };
        if value["type"] == "session" {
            session_id = id;
            cwd = value["cwd"].as_str().unwrap_or_default().to_owned();
            continue;
        }
        let edit = value["type"] == "context_edit";
        let target = if edit { value["targetId"].as_str() } else { Some(id.as_str()) };
        if image_target.is_none() || target != image_target {
            let field = if edit { "replacement" } else { "message" };
            if let Some(blocks) = value.get_mut(field).and_then(|v| v.get_mut("content")).and_then(Value::as_array_mut) {
                for block in blocks.iter_mut().filter(|b| b["type"] == "image") {
                    *block = json!({"type":"image"});
                }
            }
        }
        leaf = Some(id.clone());
        entries.insert(id, value);
    }

    // 倒序只采纳最近一次有效编辑。逐条移出索引也避免坏文件的 parentId 环重复显示。
    let mut messages = Vec::new();
    let mut edits = HashMap::new();
    while let Some(mut entry) = leaf.and_then(|id| entries.remove(&id)) {
        leaf = entry["parentId"].as_str().map(str::to_owned);
        match entry["type"].as_str() {
            Some("context_edit") => {
                let Some(target) = entry["targetId"].as_str().map(str::to_owned) else { continue };
                match entry.get_mut("replacement") {
                    Some(Value::Null) => { edits.entry(target).or_insert(None); }
                    Some(replacement) if replacement["content"].is_array() || replacement["content"].is_string() => {
                        edits.entry(target).or_insert_with(|| Some(replacement["content"].take()));
                    }
                    _ => {}
                }
            }
            Some("message") => {
                if let Some(edit) = edits.remove(entry["id"].as_str().unwrap_or_default()) {
                    let Some(content) = edit else { continue };
                    if !entry["message"].is_object() { continue; }
                    entry["message"]["content"] = content;
                }
                messages.push(entry);
            }
            Some("compaction") => messages.push(entry),
            _ => {}
        }
    }
    messages.reverse();
    Ok(SessionBranch { session_id, cwd, messages })
}

fn image_blocks(content: &Value) -> impl Iterator<Item = &Value> {
    content.as_array().into_iter().flatten().filter(|block| block["type"] == "image")
}

pub fn read_message_images(file_path: &str, message_id: &str) -> Result<Vec<Value>, String> {
    if message_id.trim().is_empty() { return Err("缺少 messageId".into()); }
    let branch = read_branch(file_path, Some(message_id))?;
    let entry = branch.messages.iter().find(|entry| {
        entry["id"] == message_id && entry["type"] == "message" && entry["message"]["role"] == "user"
    }).ok_or("当前分支未找到该用户消息")?;
    let images = crate::chat::checked_images(image_blocks(&entry["message"]["content"]))?;
    if images.is_empty() { return Err("消息中没有可读取的图片".into()); }
    Ok(images)
}

/// 读取 pi 会话 JSONL，沿 parentId 链还原当前活动分支并投影为界面时间线。
pub fn read_session_history(
    file_path: &str,
    max_items: Option<usize>,
    before_index: Option<usize>,
) -> Result<Value, String> {
    let SessionBranch { session_id, cwd, messages } = read_branch(file_path, None)?;
    let mut items: Vec<Value> = Vec::new();
    let mut assistant_tool_index: Vec<(String, usize)> = Vec::new();

    for value in &messages {
        match value.get("type").and_then(Value::as_str) {
            Some("message") => {
                let Some(message) = value.get("message") else { continue };
                let role = message.get("role").and_then(Value::as_str).unwrap_or_default();
                let timestamp = value.get("timestamp").cloned().unwrap_or(Value::Null);
                match role {
                    "user" => {
                        let content = &message["content"];
                        let text = text_of_content(content, false);
                        let image_count = image_blocks(content).count();
                        if image_count == 0 && text.trim().is_empty() {
                            continue;
                        }
                        items.push(json!({
                            "kind": "user",
                            "id": value["id"],
                            "imageCount": image_count,
                            "text": text,
                            "timestamp": timestamp,
                        }));
                    }
                    "assistant" => {
                        let blocks = normalize_assistant_blocks(message);
                        let index = items.len();
                        for block in &blocks {
                            if block.get("type").and_then(Value::as_str) == Some("tool") {
                                if let Some(id) = block.get("id").and_then(Value::as_str) {
                                    if !id.is_empty() {
                                        assistant_tool_index.push((id.to_owned(), index));
                                    }
                                }
                            }
                        }
                        items.push(json!({
                            "kind": "assistant",
                            "id": value["id"],
                            "blocks": blocks,
                            "timestamp": timestamp,
                            "stopReason": message.get("stopReason").cloned().unwrap_or(Value::Null),
                            "errorMessage": message.get("errorMessage").cloned().unwrap_or(Value::Null),
                            "model": message.get("model").and_then(Value::as_str).unwrap_or_default(),
                        }));
                    }
                    "toolResult" => {
                        let tool_call_id = message.get("toolCallId").and_then(Value::as_str).unwrap_or_default();
                        let preview = truncate_chars(&text_of_content(&message["content"], true), TOOL_PREVIEW_CHARS);
                        let is_error = message.get("isError").and_then(Value::as_bool).unwrap_or(false);
                        if let Some((_, index)) = assistant_tool_index.iter().rev().find(|(id, _)| id == tool_call_id) {
                            if let Some(blocks) = items[*index].get_mut("blocks").and_then(Value::as_array_mut) {
                                for block in blocks.iter_mut() {
                                    if block.get("type").and_then(Value::as_str) == Some("tool")
                                        && block.get("id").and_then(Value::as_str) == Some(tool_call_id)
                                    {
                                        block["done"] = json!(true);
                                        block["isError"] = json!(is_error);
                                        block["result"] = json!(preview);
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Some("compaction") => {
                items.push(json!({
                    "kind": "notice",
                    "id": value["id"],
                    "text": "上下文已压缩",
                    "timestamp": value.get("timestamp").cloned().unwrap_or(Value::Null),
                }));
            }
            _ => {}
        }
    }

    // 没有配对到 toolResult 的工具调用（例如运行中被中止）：标记为结束，避免 UI 一直转圈。
    for item in &mut items {
        if let Some(blocks) = item.get_mut("blocks").and_then(Value::as_array_mut) {
            for block in blocks.iter_mut() {
                if block.get("type").and_then(Value::as_str) == Some("tool") && block.get("done").is_none() {
                    block["done"] = json!(true);
                    block["isError"] = json!(false);
                }
            }
        }
    }

    let total = items.len();
    let (items, start, has_more) = page_items(items, max_items, before_index);

    Ok(json!({
        "sessionId": session_id,
        "cwd": cwd,
        "items": items,
        "total": total,
        "start": start,
        "hasMore": has_more,
    }))
}

/// 读取旧 PiDeck 写下的 ACP 归档会话（`%APPDATA%/PiDeck/acp-sessions/<sha1>.json`）。
/// 归档消息是扁平结构：assistant 带 `thinking`/`text`，工具调用单独占一条 `role: "tool"`，
/// 这里把它折成与 pi JSONL 相同的 Timeline `items` 形状，供第一版只读浏览。
pub fn read_acp_archive(
    archive_path: &str,
    max_items: Option<usize>,
    before_index: Option<usize>,
) -> Result<Value, String> {
    let path = Path::new(archive_path);
    if archive_path.trim().is_empty() || !path.is_file() {
        return Err(format!("会话归档不存在：{archive_path}"));
    }
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取会话归档失败：{e}"))?;
    let payload: Value = serde_json::from_str(&raw).map_err(|e| format!("解析会话归档失败：{e}"))?;
    let messages = payload.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
    let session_id = payload.get("acpSessionId").and_then(Value::as_str).unwrap_or_default().to_owned();

    let mut items: Vec<Value> = Vec::new();
    for (idx, message) in messages.iter().enumerate() {
        let role = message.get("role").and_then(Value::as_str).unwrap_or_default();
        let id = message
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("acp-{idx}"));
        let timestamp = message.get("timestamp").cloned().unwrap_or(Value::Null);
        match role {
            "user" => {
                let mut text = message.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
                let image_count = message.get("images").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
                if image_count > 0 {
                    let marker = format!("[图片 ×{image_count}]");
                    text = if text.is_empty() { marker } else { format!("{text}\n{marker}") };
                }
                if text.is_empty() {
                    continue;
                }
                items.push(json!({ "kind": "user", "id": id, "text": text, "timestamp": timestamp }));
            }
            "assistant" => {
                let mut blocks: Vec<Value> = Vec::new();
                let thinking = message.get("thinking").and_then(Value::as_str).unwrap_or_default();
                if !thinking.trim().is_empty() {
                    blocks.push(json!({ "type": "thinking", "text": thinking }));
                }
                let text = message.get("text").and_then(Value::as_str).unwrap_or_default();
                if !text.trim().is_empty() {
                    blocks.push(json!({ "type": "text", "text": text }));
                }
                if blocks.is_empty() {
                    continue;
                }
                items.push(json!({ "kind": "assistant", "id": id, "blocks": blocks, "timestamp": timestamp }));
            }
            "tool" => {
                let meta = message.get("meta").cloned().unwrap_or(Value::Null);
                let kind = meta.get("kind").and_then(Value::as_str).unwrap_or_default();
                let raw_name = meta
                    .get("toolName")
                    .and_then(Value::as_str)
                    .or_else(|| message.get("text").and_then(Value::as_str))
                    .unwrap_or_default();
                let name = if matches!(kind, "search" | "read" | "edit" | "execute") {
                    kind.to_owned()
                } else if raw_name.is_empty() {
                    "tool".to_owned()
                } else {
                    raw_name.split_whitespace().next().unwrap_or("tool").to_owned()
                };
                let result_text = meta
                    .get("fullText")
                    .and_then(Value::as_str)
                    .filter(|t| !t.trim().is_empty())
                    .or_else(|| meta.get("result").and_then(|r| r.get("text")).and_then(Value::as_str))
                    .or_else(|| meta.get("detailText").and_then(Value::as_str))
                    .unwrap_or_default();
                let block = json!({
                    "type": "tool",
                    "id": meta.get("toolCallId").and_then(Value::as_str).unwrap_or(id.as_str()),
                    "name": name,
                    "args": normalize_args(meta.get("args")),
                    "done": true,
                    "isError": meta.get("isError").and_then(Value::as_bool).unwrap_or(false),
                    "result": truncate_chars(result_text, TOOL_PREVIEW_CHARS),
                });
                let attached = items
                    .last_mut()
                    .filter(|item| item.get("kind").and_then(Value::as_str) == Some("assistant"))
                    .and_then(|item| item.get_mut("blocks").and_then(Value::as_array_mut));
                if let Some(blocks) = attached {
                    blocks.push(block);
                } else {
                    items.push(json!({
                        "kind": "assistant",
                        "id": id,
                        "blocks": [block],
                        "timestamp": timestamp,
                    }));
                }
            }
            "system" | "error" => {
                let text = message.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
                if text.is_empty() {
                    continue;
                }
                items.push(json!({
                    "kind": "notice",
                    "id": id,
                    "text": text,
                    "tone": if role == "error" { "danger" } else { "muted" },
                    "timestamp": timestamp,
                }));
            }
            _ => {}
        }
    }

    let total = items.len();
    let (items, start, has_more) = page_items(items, max_items, before_index);

    Ok(json!({
        "sessionId": session_id,
        "cwd": "",
        "items": items,
        "total": total,
        "start": start,
        "hasMore": has_more,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_file(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pideck-history-test-{}-{}", std::process::id(), name));
        fs::create_dir_all(&dir).unwrap();
        dir.join("session.jsonl")
    }

    #[test]
    fn history_images_follow_visible_edits_and_never_enter_pages() {
        let file = temp_file("images");
        let path = file.to_str().unwrap();
        let data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=";
        let image = json!({"type":"image","mimeType":"image/png","data":data});
        let user = |id: &str, parent: &str| json!({"type":"message","id":id,"parentId":parent,
            "message":{"role":"user","content":[image]}});
        let lines = [
            user("first", ""), user("side", "first"), user("removed", "first"), user("edited", "removed"),
            json!({"type":"context_edit","id":"delete","parentId":"edited","targetId":"removed","replacement":null}),
            json!({"type":"context_edit","id":"edit","parentId":"delete","targetId":"edited",
                "replacement":{"content":[{"type":"text","text":"保留 [图片]"},image,image]}}),
            json!({"type":"message","id":"bad","parentId":"edit","message":{"role":"user",
                "content":[{"type":"image","mimeType":"image/png","data":"bad"}]}}),
        ];
        fs::write(&file, lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).unwrap();
        let page = read_session_history(path, Some(2), Some(2)).unwrap();
        assert_eq!(page["total"], 3);
        assert!(!page.to_string().contains(data));
        assert_eq!(page["items"][0]["text"], "");
        assert_eq!(page["items"][0]["imageCount"], 1);
        assert_eq!(page["items"][1]["text"], "保留 [图片]");
        assert_eq!(page["items"][1]["imageCount"], 2);
        assert_eq!(read_message_images(path, "edited").unwrap(), vec![image.clone(), image]);
        for id in ["side", "removed", "bad", "missing", ""] {
            assert!(read_message_images(path, id).is_err());
        }
    }

    #[test]
    fn follows_active_branch_and_attaches_tool_results() {
        let file = temp_file("branch");
        let lines = [
            r#"{"type":"session","id":"s1","cwd":"C:\\work"}"#,
            r#"{"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"你好"}]}}"#,
            r#"{"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[{"type":"thinking","thinking":"想一下"},{"type":"toolCall","id":"t1","name":"read","arguments":{"path":"a.txt"}}]}}"#,
            r#"{"type":"message","id":"r1","parentId":"a1","message":{"role":"toolResult","toolCallId":"t1","toolName":"read","content":[{"type":"text","text":"file-body"}],"isError":false}}"#,
            r#"{"type":"message","id":"u2","parentId":"r1","message":{"role":"user","content":"第二轮"}}"#,
            // 非活动分支（父链仍在 u1 下），不应出现
            r#"{"type":"message","id":"x1","parentId":"u1","message":{"role":"user","content":"废弃分支"}}"#,
            // 活动叶子在最后
            r#"{"type":"message","id":"a2","parentId":"u2","message":{"role":"assistant","content":[{"type":"text","text":"完成"}]}}"#,
        ];
        fs::write(&file, lines.join("\n")).unwrap();
        let value = read_session_history(file.to_str().unwrap(), None, None).unwrap();
        assert_eq!(value["sessionId"], json!("s1"));
        assert_eq!(value["cwd"], json!("C:\\work"));
        assert_eq!(value["start"], json!(0));
        let items = value["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["text"], json!("你好"));
        assert_eq!(items[1]["blocks"][0]["type"], json!("thinking"));
        assert_eq!(items[1]["blocks"][1]["result"], json!("file-body"));
        assert_eq!(items[1]["blocks"][1]["done"], json!(true));
        assert_eq!(items[3]["blocks"][0]["text"], json!("完成"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn truncates_to_last_items() {
        let file = temp_file("limit");
        let mut lines = vec![r#"{"type":"session","id":"s2"}"#.to_owned()];
        let mut parent = "null".to_owned();
        for i in 0..6 {
            let id = format!("u{i}");
            lines.push(format!(
                r#"{{"type":"message","id":"{id}","parentId":{parent},"message":{{"role":"user","content":"m{i}"}}}}"#
            ));
            parent = format!("\"{id}\"");
        }
        fs::write(&file, lines.join("\n")).unwrap();
        let value = read_session_history(file.to_str().unwrap(), Some(2), None).unwrap();
        assert_eq!(value["total"], json!(6));
        assert_eq!(value["start"], json!(4));
        assert_eq!(value["hasMore"], json!(true));
        let items = value["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["text"], json!("m4"));

        // 用上一页的 start 作为 beforeIndex，继续向前翻页且不重复。
        let page = read_session_history(file.to_str().unwrap(), Some(2), Some(4)).unwrap();
        assert_eq!(page["start"], json!(2));
        assert_eq!(page["hasMore"], json!(true));
        let page_items = page["items"].as_array().unwrap();
        assert_eq!(page_items[0]["text"], json!("m2"));
        assert_eq!(page_items[1]["text"], json!("m3"));

        let first = read_session_history(file.to_str().unwrap(), Some(2), Some(2)).unwrap();
        assert_eq!(first["start"], json!(0));
        assert_eq!(first["hasMore"], json!(false));
        assert_eq!(first["items"].as_array().unwrap()[0]["text"], json!("m0"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn reads_acp_archive_into_timeline_items() {
        let dir = std::env::temp_dir().join(format!("pideck-history-test-{}-acp", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("acp.json");
        let payload = json!({
            "version": 1,
            "acpSessionId": "acp-1",
            "updatedAt": 1000,
            "messages": [
                { "id": "u1", "role": "user", "text": "改一下样式", "images": [{ "type": "image" }], "timestamp": 1000 },
                { "id": "a1", "role": "assistant", "text": "", "thinking": "先看看文件", "timestamp": 1001 },
                { "id": "t1", "role": "tool", "text": "grep", "timestamp": 1002, "meta": {
                    "toolCallId": "call-1", "kind": "search", "toolName": "grep foo", "args": { "pattern": "foo" },
                    "isError": false, "fullText": "src\\a.ts"
                } },
                { "id": "a2", "role": "assistant", "text": "改好了", "timestamp": 1003 },
                { "id": "s1", "role": "system", "text": "已重试", "timestamp": 1004 }
            ]
        });
        fs::write(&file, payload.to_string()).unwrap();
        let value = read_acp_archive(file.to_str().unwrap(), None, None).unwrap();
        assert_eq!(value["sessionId"], json!("acp-1"));
        let items = value["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["text"], json!("改一下样式\n[图片 ×1]"));
        assert_eq!(items[1]["blocks"][0]["type"], json!("thinking"));
        assert_eq!(items[1]["blocks"][1]["type"], json!("tool"));
        assert_eq!(items[1]["blocks"][1]["name"], json!("search"));
        assert_eq!(items[1]["blocks"][1]["result"], json!("src\\a.ts"));
        assert_eq!(items[1]["blocks"][1]["args"]["pattern"], json!("foo"));
        assert_eq!(items[2]["blocks"][0]["text"], json!("改好了"));
        assert_eq!(items[3]["kind"], json!("notice"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}