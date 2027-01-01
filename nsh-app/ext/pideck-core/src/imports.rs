//! 外部 CLI / 桌面 Agent 会话导入：扫描 → 归一化 → NSH 自管 pi JSONL → 目录登记。
//!
//! 覆盖旧版 PiDeck 的全部导入源：Codex、Claude Code、Qoder、Cursor、OpenCode、ZCode、
//! WorkBuddy、CodeBuddy、Kimi Code、Kimi Work、MiniMax Code、豆包工作与 PiDeck 外置目录。
//! 导入产物写入 NSH 状态目录 `imported-sessions/`，不回写任何外部数据源。

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::paths::{home_dir, pi_sessions_dir};
use crate::settings;

const CATALOG_FILE: &str = "nsh-imports.json";
const IMPORT_DIR: &str = "imported-sessions";
const MAX_RESULTS: usize = 120;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub root: String,
    pub available: bool,
    pub note: &'static str,
    pub imported: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRecord {
    pub source: String,
    pub source_session_id: String,
    pub source_path: String,
    pub fingerprint: String,
    pub project_id: String,
    pub project_path: String,
    pub imported_session_id: String,
    pub target_path: String,
    pub title: String,
    pub updated_at: f64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportCatalog {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    records: Vec<ImportRecord>,
}

fn default_version() -> u32 {
    1
}

pub fn catalog_path(state_dir: &Path) -> PathBuf {
    state_dir.join(CATALOG_FILE)
}

fn load_catalog(state_dir: &Path) -> ImportCatalog {
    fs::read_to_string(catalog_path(state_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<ImportCatalog>(&raw).ok())
        .unwrap_or_default()
}

fn save_catalog(state_dir: &Path, catalog: &ImportCatalog) -> Result<(), String> {
    fs::create_dir_all(state_dir).map_err(|e| format!("创建导入目录失败: {e}"))?;
    let tmp = state_dir.join(format!("{CATALOG_FILE}.{}.tmp", std::process::id()));
    fs::write(
        &tmp,
        serde_json::to_string_pretty(catalog).map_err(|e| format!("序列化导入目录失败: {e}"))?,
    )
    .map_err(|e| format!("写入导入目录失败: {e}"))?;
    let target = catalog_path(state_dir);
    if target.exists() {
        let _ = fs::remove_file(&target);
    }
    fs::rename(&tmp, &target).map_err(|e| format!("保存导入目录失败: {e}"))?;
    Ok(())
}

#[derive(Debug, Clone)]
struct ParsedToolCall {
    id: String,
    name: String,
    args: Value,
}

#[derive(Debug, Clone)]
struct ParsedMessage {
    role: String,
    text: String,
    thinking: String,
    tool_calls: Vec<ParsedToolCall>,
    tool_call_id: String,
    tool_name: String,
    is_error: bool,
    timestamp: f64,
}

impl ParsedMessage {
    fn empty(role: &str, timestamp: f64) -> Self {
        Self {
            role: role.to_owned(),
            text: String::new(),
            thinking: String::new(),
            tool_calls: Vec::new(),
            tool_call_id: String::new(),
            tool_name: String::new(),
            is_error: false,
            timestamp,
        }
    }
}

#[derive(Debug, Clone)]
struct ParsedSession {
    source: String,
    source_id: String,
    source_path: String,
    title: String,
    cwd: String,
    updated_at: f64,
    fingerprint: String,
    messages: Vec<ParsedMessage>,
    raw_copy: Option<String>,
    extra: usize,
}

impl ParsedSession {
    fn new(source: &str, source_id: &str, source_path: &str, cwd: &str) -> Self {
        let updated_at = file_mtime_ms(Path::new(
            source_path.split('#').next().unwrap_or(source_path),
        ));
        Self {
            source: source.to_owned(),
            source_id: source_id.to_owned(),
            source_path: source_path.to_owned(),
            title: String::new(),
            cwd: cwd.to_owned(),
            updated_at,
            fingerprint: fingerprint_path(source_path),
            messages: Vec::new(),
            raw_copy: None,
            extra: 0,
        }
    }

    fn message_count(&self) -> usize {
        self.extra + self.messages.len()
    }
}

// ---------------------------------------------------------------------------
// 路径 / 指纹 / 时间工具
// ---------------------------------------------------------------------------

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn normalize_path(path: &str) -> String {
    path.trim()
        .trim_matches('"')
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn paths_equal(a: &str, b: &str) -> bool {
    !a.trim().is_empty() && normalize_path(a) == normalize_path(b)
}

fn file_mtime_ms(path: &Path) -> f64 {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn fingerprint_file(path: &Path) -> String {
    match fs::metadata(path) {
        Ok(meta) => format!(
            "{}:{}",
            meta.modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0),
            meta.len()
        ),
        Err(_) => "missing".to_owned(),
    }
}

fn fingerprint_path(source_path: &str) -> String {
    let (file, id) = match source_path.rsplit_once('#') {
        Some((left, right)) => (left, format!("#{right}")),
        None => (source_path, String::new()),
    };
    format!("{}{}", fingerprint_file(Path::new(file)), id)
}

fn short_hash(text: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in text.bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:08x}", hash as u32)
}

fn compact_title(text: &str) -> String {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= 48 {
        return collapsed;
    }
    let mut out: String = collapsed.chars().take(48).collect();
    out.push('…');
    out
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// 解析 ISO8601 时间戳为毫秒；失败返回 None。
fn iso_to_ms(text: &str) -> Option<f64> {
    let s = text.trim();
    if s.len() < 19 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || (bytes[10] != b'T' && bytes[10] != b' ')
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: i64 = s[5..7].parse().ok()?;
    let day: i64 = s[8..10].parse().ok()?;
    let hour: i64 = s[11..13].parse().ok()?;
    let minute: i64 = s[14..16].parse().ok()?;
    let sec: i64 = s[17..19].parse().ok()?;
    let mut rest = &s[19..];
    let mut millis = 0i64;
    if let Some(stripped) = rest.strip_prefix('.') {
        let digits: String = stripped
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if !digits.is_empty() {
            let padded = format!("{digits:0<3}");
            millis = padded[..3].parse().unwrap_or(0);
            rest = &stripped[digits.len()..];
        }
    }
    let mut offset_min = 0i64;
    if rest.starts_with('+') || rest.starts_with('-') {
        let sign = if rest.starts_with('-') { -1 } else { 1 };
        let t = &rest[1..];
        if t.len() >= 5 && t.as_bytes()[2] == b':' {
            let oh: i64 = t[0..2].parse().unwrap_or(0);
            let om: i64 = t[3..5].parse().unwrap_or(0);
            offset_min = sign * (oh * 60 + om);
        } else if t.len() >= 4 {
            let oh: i64 = t[0..2].parse().unwrap_or(0);
            let om: i64 = t[2..4].parse().unwrap_or(0);
            offset_min = sign * (oh * 60 + om);
        }
    }
    let days = days_from_civil(year, month, day);
    let secs = days * 86400 + hour * 3600 + minute * 60 + sec - offset_min * 60;
    Some((secs * 1000 + millis) as f64)
}

fn json_time_ms(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => {
            let raw = n.as_f64()?;
            if raw <= 0.0 {
                None
            } else if raw > 1e12 {
                Some(raw)
            } else if raw > 1e9 {
                Some(raw * 1000.0)
            } else {
                Some(raw)
            }
        }
        Value::String(s) => iso_to_ms(s).or_else(|| {
            s.parse::<f64>()
                .ok()
                .map(|n| if n > 1e12 { n } else { n * 1000.0 })
        }),
        _ => None,
    }
}

fn strip_system_tags(input: &str) -> String {
    let mut text = input.to_owned();
    for tag in ["system-reminder", "environment_context"] {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        loop {
            let Some(start) = text.find(&open) else { break };
            let Some(rel_end) = text[start..].find(&close) else {
                break;
            };
            let end = start + rel_end + close.len();
            text.replace_range(start..end, "");
        }
    }
    text.trim().to_owned()
}

fn walk_files(
    dir: &Path,
    depth: usize,
    max_depth: usize,
    predicate: &dyn Fn(&Path) -> bool,
    out: &mut Vec<PathBuf>,
) {
    if depth > max_depth {
        return;
    }
    let Ok(read) = fs::read_dir(dir) else { return };
    for entry in read.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk_files(&path, depth + 1, max_depth, predicate, out);
        } else if predicate(&path) {
            out.push(path);
        }
    }
}

fn home_join(parts: &[&str]) -> PathBuf {
    let mut path = home_dir();
    for part in parts {
        path.push(part);
    }
    path
}

fn normalize_slug(value: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in value.trim().to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    out.trim_matches('-').to_owned()
}

fn folder_matches_project(folder_name: &str, project_path: &str) -> bool {
    let slug = normalize_slug(project_path);
    let folder = normalize_slug(folder_name);
    !slug.is_empty() && folder == slug
}

// ---------------------------------------------------------------------------
// 通用消息块归一化
// ---------------------------------------------------------------------------

fn flatten_blocks(content: &Value) -> Vec<Value> {
    match content {
        Value::String(text) => vec![json!({ "type": "text", "text": text })],
        Value::Array(items) => items.clone(),
        Value::Object(_) => vec![content.clone()],
        _ => Vec::new(),
    }
}

fn parse_tool_call(value: &Value) -> Option<ParsedToolCall> {
    if let Some(func) = value.get("function") {
        let name = func
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("tool")
            .to_owned();
        let args = match func.get("arguments") {
            Some(Value::String(raw)) => {
                serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!({ "raw": raw }))
            }
            Some(other) if !other.is_null() => other.clone(),
            _ => json!({}),
        };
        let id = value
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        return Some(ParsedToolCall { id, name, args });
    }
    let name = value
        .get("name")
        .or_else(|| value.get("toolName"))
        .or_else(|| value.get("tool"))
        .and_then(Value::as_str)?;
    let args = value
        .get("arguments")
        .or_else(|| value.get("input"))
        .or_else(|| value.get("args"))
        .cloned()
        .map(|v| {
            if let Value::String(raw) = &v {
                serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!({ "raw": raw }))
            } else {
                v
            }
        })
        .unwrap_or_else(|| json!({}));
    let id = value
        .get("id")
        .or_else(|| value.get("toolCallId"))
        .or_else(|| value.get("call_id"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    Some(ParsedToolCall {
        id,
        name: name.to_owned(),
        args,
    })
}

/// 将一条含 content blocks 的消息拆成归一化消息（tool_result 会单独成 tool 消息）。
fn push_content_message(
    out: &mut Vec<ParsedMessage>,
    role: &str,
    content: &Value,
    extra_tool_calls: Option<&Value>,
    timestamp: f64,
) {
    let blocks = flatten_blocks(content);
    let mut text = String::new();
    let mut thinking = String::new();
    let mut tool_calls: Vec<ParsedToolCall> = Vec::new();
    let mut tool_results: Vec<ParsedMessage> = Vec::new();
    for block in &blocks {
        if let Value::String(raw) = block {
            if !raw.is_empty() {
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(raw);
            }
            continue;
        }
        let kind = block.get("type").and_then(Value::as_str).unwrap_or("text");
        match kind {
            "text" | "input_text" | "output_text" => {
                if let Some(t) = block.get("text").and_then(Value::as_str) {
                    if !t.is_empty() {
                        if !text.is_empty() {
                            text.push('\n');
                        }
                        text.push_str(t);
                    }
                }
            }
            "thinking" | "reasoning" | "redacted_thinking" => {
                let t = block
                    .get("thinking")
                    .or_else(|| block.get("text"))
                    .or_else(|| block.get("summary"))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !t.is_empty() {
                    if !thinking.is_empty() {
                        thinking.push('\n');
                    }
                    thinking.push_str(t);
                }
            }
            "tool_use" | "tool_call" | "toolCall" | "server_tool_use" | "custom_tool_call" => {
                if let Some(call) = parse_tool_call(block) {
                    tool_calls.push(call);
                }
            }
            "tool_result" | "toolResult" | "tool_result_block" => {
                let result_text = match block.get("content") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Array(items)) => items
                        .iter()
                        .filter_map(|item| {
                            item.as_str().map(str::to_owned).or_else(|| {
                                item.get("text").and_then(Value::as_str).map(str::to_owned)
                            })
                        })
                        .collect::<Vec<_>>()
                        .join("\n"),
                    Some(other) => other
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                    None => String::new(),
                };
                let mut msg = ParsedMessage::empty("tool", timestamp);
                msg.tool_call_id = block
                    .get("tool_use_id")
                    .or_else(|| block.get("tool_call_id"))
                    .or_else(|| block.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                msg.text = result_text;
                msg.is_error = block
                    .get("is_error")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                tool_results.push(msg);
            }
            "image" => {
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str("[图片]");
            }
            _ => {
                if let Some(t) = block.get("text").and_then(Value::as_str) {
                    if !t.is_empty() {
                        if !text.is_empty() {
                            text.push('\n');
                        }
                        text.push_str(t);
                    }
                }
            }
        }
    }
    if let Some(extra) = extra_tool_calls.and_then(Value::as_array) {
        for call in extra {
            if let Some(parsed) = parse_tool_call(call) {
                tool_calls.push(parsed);
            }
        }
    }
    let role_lower = role.to_ascii_lowercase();
    if role_lower == "tool" || role_lower == "toolresult" || role_lower == "function" {
        let mut msg = ParsedMessage::empty("tool", timestamp);
        msg.text = text;
        out.push(msg);
        return;
    }
    if role_lower == "assistant" {
        if !text.trim().is_empty() || !thinking.trim().is_empty() || !tool_calls.is_empty() {
            let mut msg = ParsedMessage::empty("assistant", timestamp);
            msg.text = text;
            msg.thinking = thinking;
            msg.tool_calls = tool_calls;
            out.push(msg);
        }
    } else if role_lower == "user" {
        let cleaned = strip_system_tags(&text);
        if !cleaned.is_empty() {
            let mut msg = ParsedMessage::empty("user", timestamp);
            msg.text = truncate_chars(&cleaned, 200_000);
            out.push(msg);
        }
    }
    out.extend(tool_results);
}

fn push_tool_envelope(
    out: &mut Vec<ParsedMessage>,
    text: String,
    call_id: String,
    tool_name: String,
    is_error: bool,
    timestamp: f64,
) {
    let mut msg = ParsedMessage::empty("tool", timestamp);
    msg.text = truncate_chars(&text, 20_000);
    msg.tool_call_id = call_id;
    msg.tool_name = tool_name;
    msg.is_error = is_error;
    out.push(msg);
}

// ---------------------------------------------------------------------------
// Claude / Qoder / CodeBuddy / WorkBuddy / Cursor 系列（JSONL）
// ---------------------------------------------------------------------------

fn quick_jsonl_cwd(path: &Path) -> String {
    let Ok(file) = File::open(path) else {
        return String::new();
    };
    let reader = BufReader::new(file);
    for line in reader.lines().take(160).map_while(Result::ok) {
        if line.len() > 2_000_000 {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        for candidate in [
            value.get("cwd"),
            value.get("workspace"),
            value.get("workingDirectory"),
            value.get("workspacePath"),
            value.get("payload").and_then(|p| p.get("cwd")),
            value.get("meta").and_then(|p| p.get("cwd")),
            value
                .get("snapshot")
                .and_then(|s| s.get("workingDirectory")),
            value
                .get("attachment")
                .and_then(|a| a.get("snapshot"))
                .and_then(|s| s.get("workingDirectory")),
        ] {
            if let Some(text) = candidate.and_then(Value::as_str) {
                if !text.trim().is_empty() {
                    return text.to_owned();
                }
            }
        }
    }
    String::new()
}

fn parse_claude_like_file(path: &Path, source: &str, project_hint: &str) -> Option<ParsedSession> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut session = ParsedSession::new(
        source,
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("session"),
        &path.to_string_lossy(),
        "",
    );
    let mut cwd = String::new();
    let mut session_id = String::new();
    let mut title = String::new();
    let mtime = session.updated_at;
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if cwd.is_empty() {
            if let Some(found) = value
                .get("cwd")
                .or_else(|| value.get("workspace"))
                .or_else(|| {
                    value
                        .get("attachment")
                        .and_then(|a| a.get("snapshot"))
                        .and_then(|s| s.get("workingDirectory"))
                })
                .or_else(|| {
                    value
                        .get("snapshot")
                        .and_then(|s| s.get("workingDirectory"))
                })
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                cwd = found.to_owned();
            }
        }
        if let Some(sid) = value
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            session_id = sid.to_owned();
        }
        if value
            .get("isSidechain")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            continue;
        }
        let kind = value
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !matches!(kind, "user" | "assistant" | "message") {
            continue;
        }
        let ts = json_time_ms(value.get("timestamp")).unwrap_or(mtime);
        let message_obj = value.get("message").filter(|v| v.is_object());
        let role = if kind == "message" {
            value
                .get("role")
                .or_else(|| message_obj.and_then(|m| m.get("role")))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        } else {
            kind.to_owned()
        };
        if !matches!(role.as_str(), "user" | "assistant") {
            continue;
        }
        if value
            .get("isMeta")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && role == "user"
        {
            continue;
        }
        let content = value
            .get("content")
            .or_else(|| value.get("rawContent"))
            .or_else(|| message_obj.and_then(|m| m.get("content")))
            .cloned()
            .unwrap_or(Value::Null);
        let tool_calls = value
            .get("toolCalls")
            .or_else(|| value.get("tool_calls"))
            .cloned();
        let before = session.messages.len();
        if role == "user" {
            // Claude 工具结果以 user 消息中的 tool_result 块出现，保留其 call id。
            if let Some(blocks) = content.as_array() {
                let mut plain = Vec::new();
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                        let result_text = match block.get("content") {
                            Some(Value::String(s)) => s.clone(),
                            Some(Value::Array(items)) => items
                                .iter()
                                .filter_map(|item| {
                                    item.as_str().map(str::to_owned).or_else(|| {
                                        item.get("text").and_then(Value::as_str).map(str::to_owned)
                                    })
                                })
                                .collect::<Vec<_>>()
                                .join("\n"),
                            Some(other) => other
                                .get("text")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_owned(),
                            None => String::new(),
                        };
                        push_tool_envelope(
                            &mut session.messages,
                            result_text,
                            block
                                .get("tool_use_id")
                                .or_else(|| block.get("tool_call_id"))
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_owned(),
                            String::new(),
                            block
                                .get("is_error")
                                .and_then(Value::as_bool)
                                .unwrap_or(false),
                            ts,
                        );
                    } else {
                        plain.push(block.clone());
                    }
                }
                if !plain.is_empty() {
                    push_content_message(
                        &mut session.messages,
                        "user",
                        &Value::Array(plain),
                        None,
                        ts,
                    );
                }
            } else {
                push_content_message(&mut session.messages, "user", &content, None, ts);
            }
            if before < session.messages.len() && title.is_empty() {
                if let Some(first_user) = session.messages[before..]
                    .iter()
                    .find(|m| m.role == "user" && !m.text.trim().is_empty())
                {
                    title = compact_title(&first_user.text);
                }
            }
        } else {
            push_content_message(
                &mut session.messages,
                "assistant",
                &content,
                tool_calls.as_ref(),
                ts,
            );
        }
    }
    if session.messages.is_empty() {
        return None;
    }
    if !cwd.is_empty() {
        session.cwd = cwd;
    } else if folder_matches_project(
        path.parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .unwrap_or_default(),
        project_hint,
    ) {
        session.cwd = project_hint.to_owned();
    }
    if !session_id.is_empty() {
        session.source_id = session_id;
    }
    session.title = if title.is_empty() {
        "导入的会话".to_owned()
    } else {
        title
    };
    Some(session)
}

fn scan_claude_like_dir(
    root: &Path,
    source: &str,
    project_path: &str,
    top_level_only: bool,
) -> Vec<ParsedSession> {
    let mut files = Vec::new();
    if top_level_only {
        let Ok(read) = fs::read_dir(root) else {
            return Vec::new();
        };
        for project_dir in read.flatten() {
            if !project_dir.path().is_dir() {
                continue;
            }
            let dir_name = project_dir.file_name().to_string_lossy().into_owned();
            let folder_match = folder_matches_project(&dir_name, project_path);
            let Ok(items) = fs::read_dir(project_dir.path()) else {
                continue;
            };
            for item in items.flatten() {
                let path = item.path();
                if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                    let cwd = quick_jsonl_cwd(&path);
                    if (!cwd.is_empty() && paths_equal(&cwd, project_path))
                        || (cwd.is_empty() && folder_match)
                    {
                        files.push(path);
                    }
                }
            }
        }
    } else {
        let mut all = Vec::new();
        walk_files(
            root,
            0,
            3,
            &|p| p.extension().and_then(|e| e.to_str()) == Some("jsonl"),
            &mut all,
        );
        for path in all {
            let cwd = quick_jsonl_cwd(&path);
            if paths_equal(&cwd, project_path) {
                files.push(path);
            } else if cwd.is_empty() {
                let dir_name = path
                    .parent()
                    .and_then(|p| p.file_name())
                    .and_then(|s| s.to_str())
                    .unwrap_or_default();
                if folder_matches_project(dir_name, project_path) {
                    files.push(path);
                }
            }
        }
    }
    let mut sessions = Vec::new();
    for path in files.into_iter().take(MAX_RESULTS) {
        if let Some(parsed) = parse_claude_like_file(&path, source, project_path) {
            sessions.push(parsed);
        }
    }
    sessions
}

fn parse_cursor_file(path: &Path, project_path: &str) -> Option<ParsedSession> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let fallback_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("cursor-session");
    let mut session = ParsedSession::new("cursor", fallback_id, &path.to_string_lossy(), "");
    let mut title = String::new();
    let mtime = session.updated_at;
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(cwd) = value
            .get("cwd")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            session.cwd = cwd.to_owned();
        }
        let role = value
            .get("role")
            .or_else(|| value.get("message").and_then(|m| m.get("role")))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(role.as_str(), "user" | "assistant" | "tool") {
            continue;
        }
        let ts = json_time_ms(value.get("timestamp")).unwrap_or(mtime);
        let content = value
            .get("message")
            .and_then(|m| m.get("content").or_else(|| m.get("text")))
            .or_else(|| value.get("content"))
            .or_else(|| value.get("text"))
            .cloned()
            .unwrap_or(Value::Null);
        let before = session.messages.len();
        push_content_message(
            &mut session.messages,
            &role,
            &content,
            value.get("tool_calls"),
            ts,
        );
        if role == "user" && title.is_empty() {
            if let Some(first) = session.messages[before..]
                .iter()
                .find(|m| m.role == "user" && !m.text.trim().is_empty())
            {
                title = compact_title(&first.text);
            }
        }
    }
    if session.messages.is_empty() {
        return None;
    }
    if session.cwd.is_empty() {
        let folder = path
            .ancestors()
            .find(|p| {
                p.file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|n| n.to_lowercase().starts_with("agent-transcripts"))
            })
            .and_then(|p| p.parent())
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_owned();
        if folder_matches_project(&folder, project_path) {
            session.cwd = project_path.to_owned();
        }
    }
    session.title = if title.is_empty() {
        "Cursor 会话".to_owned()
    } else {
        title
    };
    Some(session)
}

fn scan_cursor(root: &Path, project_path: &str) -> Vec<ParsedSession> {
    let mut files = Vec::new();
    walk_files(
        root,
        0,
        5,
        &|p| p.extension().and_then(|e| e.to_str()) == Some("jsonl"),
        &mut files,
    );
    let mut sessions = Vec::new();
    for path in files {
        let cwd = quick_jsonl_cwd(&path);
        let folder_ok = path
            .components()
            .filter_map(|c| c.as_os_str().to_str())
            .any(|name| folder_matches_project(name, project_path));
        if (!cwd.is_empty() && paths_equal(&cwd, project_path)) || folder_ok {
            if let Some(parsed) = parse_cursor_file(&path, project_path) {
                sessions.push(parsed);
            }
        }
        if sessions.len() >= MAX_RESULTS {
            break;
        }
    }
    sessions
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

fn parse_codex_file(path: &Path, project_hint: &str) -> Option<ParsedSession> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut session = ParsedSession::new(
        "codex",
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("codex-session"),
        &path.to_string_lossy(),
        "",
    );
    let mut cwd = String::new();
    let mut title = String::new();
    let mut session_id = String::new();
    let mtime = session.updated_at;
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let kind = value
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let ts = json_time_ms(value.get("timestamp")).unwrap_or(mtime);
        if kind == "session_meta" {
            let payload = value.get("payload").unwrap_or(&Value::Null);
            if let Some(found) = payload.get("cwd").and_then(Value::as_str) {
                cwd = found.to_owned();
            }
            if let Some(id) = payload.get("id").and_then(Value::as_str) {
                session_id = id.to_owned();
            }
            continue;
        }
        if kind != "response_item" {
            continue;
        }
        let payload = value.get("payload").unwrap_or(&Value::Null);
        let ptype = payload
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match ptype {
            "message" => {
                let role = payload
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !matches!(role, "user" | "assistant") {
                    continue;
                }
                let content = payload.get("content").cloned().unwrap_or(Value::Null);
                let before = session.messages.len();
                push_content_message(&mut session.messages, role, &content, None, ts);
                // Codex 把 AGENTS.md / environment 注入也标成 user，需要过滤。
                let added: Vec<ParsedMessage> = session
                    .messages
                    .drain(before..)
                    .filter(|msg| {
                        let text = msg.text.trim();
                        !(role == "user"
                            && (text.starts_with("# AGENTS.md instructions")
                                || text.starts_with("<environment_context>")
                                || text.starts_with("<permissions instructions>")))
                    })
                    .collect();
                for msg in added {
                    let text = msg.text.trim();
                    if role == "user" && title.is_empty() && !text.is_empty() {
                        title = compact_title(text);
                    }
                    session.messages.push(msg);
                }
            }
            "function_call" | "custom_tool_call" => {
                if let Some(call) = parse_tool_call(payload) {
                    let mut msg = ParsedMessage::empty("assistant", ts);
                    msg.tool_calls.push(call);
                    session.messages.push(msg);
                }
            }
            "function_call_output" | "custom_tool_call_output" => {
                let call_id = payload
                    .get("call_id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                let output = match payload.get("output") {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                    None => String::new(),
                };
                push_tool_envelope(
                    &mut session.messages,
                    output,
                    call_id,
                    String::new(),
                    false,
                    ts,
                );
            }
            "reasoning" => {
                // 仅保留 summary 数组里的文本作为思考块。
                let summaries = payload
                    .get("summary")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let thinking = summaries
                    .iter()
                    .filter_map(|s| s.get("text").and_then(Value::as_str).map(str::to_owned))
                    .collect::<Vec<_>>()
                    .join("\n");
                if !thinking.trim().is_empty() {
                    let mut msg = ParsedMessage::empty("assistant", ts);
                    msg.thinking = thinking;
                    session.messages.push(msg);
                }
            }
            _ => {}
        }
    }
    if session.messages.is_empty() {
        return None;
    }
    if !cwd.is_empty() {
        session.cwd = cwd;
    } else if folder_matches_project(
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default(),
        project_hint,
    ) {
        session.cwd = project_hint.to_owned();
    }
    if !session_id.is_empty() {
        session.source_id = session_id;
    }
    session.title = if title.is_empty() {
        "Codex 会话".to_owned()
    } else {
        title
    };
    Some(session)
}

fn scan_codex(root: &Path, project_path: &str) -> Vec<ParsedSession> {
    let mut files = Vec::new();
    walk_files(
        root,
        0,
        5,
        &|p| p.extension().and_then(|e| e.to_str()) == Some("jsonl"),
        &mut files,
    );
    files.sort_by_key(|f| std::cmp::Reverse(fs::metadata(f).ok().and_then(|m| m.modified().ok())));
    let mut sessions = Vec::new();
    for path in files {
        if sessions.len() >= MAX_RESULTS {
            break;
        }
        let cwd = quick_jsonl_cwd(&path);
        if !cwd.is_empty() && !paths_equal(&cwd, project_path) {
            continue;
        }
        if cwd.is_empty() {
            // 无 cwd 的旧 Codex rollout：读首行 session_meta 判断。
            if let Some(parsed) = parse_codex_file(&path, project_path) {
                if paths_equal(&parsed.cwd, project_path) {
                    sessions.push(parsed);
                }
            }
            continue;
        }
        if let Some(parsed) = parse_codex_file(&path, project_path) {
            sessions.push(parsed);
        }
    }
    sessions
}

// ---------------------------------------------------------------------------
// Kimi Code / Kimi Work（wire.jsonl）
// ---------------------------------------------------------------------------

fn parse_kimi_wire(
    wire_path: &Path,
    source: &str,
    session_id: &str,
    cwd: &str,
) -> Option<ParsedSession> {
    let file = File::open(wire_path).ok()?;
    let reader = BufReader::new(file);
    let mut session = ParsedSession::new(source, session_id, &wire_path.to_string_lossy(), cwd);
    let mut title = String::new();
    let mtime = session.updated_at;
    let mut order: Vec<(String, bool, ParsedMessage)> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let rtype = record
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let (msg_value, appended) = match rtype {
            "context.append_message" => (record.get("message").cloned(), false),
            "agent.message.appended" => (
                record
                    .get("message")
                    .and_then(|m| m.get("message"))
                    .cloned(),
                true,
            ),
            _ => (None, false),
        };
        let Some(msg_value) = msg_value else { continue };
        let role = msg_value
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(role.as_str(), "user" | "assistant" | "tool") {
            continue;
        }
        if role == "user" {
            let origin = msg_value
                .get("origin")
                .and_then(|o| o.get("kind"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if matches!(origin, "injection" | "task" | "skill_activation") {
                continue;
            }
        }
        let ts = json_time_ms(record.get("time")).unwrap_or(mtime);
        let content = msg_value.get("content").cloned().unwrap_or(Value::Null);
        let tool_calls = msg_value
            .get("toolCalls")
            .or_else(|| msg_value.get("tool_calls"));
        let mut parsed = Vec::new();
        if role == "tool" {
            let text = flatten_blocks(&content)
                .iter()
                .filter_map(|b| {
                    b.as_str()
                        .map(str::to_owned)
                        .or_else(|| b.get("text").and_then(Value::as_str).map(str::to_owned))
                })
                .collect::<Vec<_>>()
                .join("\n");
            push_tool_envelope(
                &mut parsed,
                text,
                msg_value
                    .get("toolCallId")
                    .or_else(|| msg_value.get("tool_call_id"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                String::new(),
                false,
                ts,
            );
        } else {
            push_content_message(&mut parsed, &role, &content, tool_calls, ts);
        }
        let Some(msg) = parsed.into_iter().next() else {
            continue;
        };
        if role == "user" && title.is_empty() && !msg.text.trim().is_empty() {
            title = compact_title(&msg.text);
        }
        let id = msg_value
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let key = if !id.is_empty() {
            format!("id:{id}")
        } else {
            format!(
                "sig:{}:{}:{}",
                msg.role,
                msg.tool_call_id,
                short_hash(&format!("{}{}", msg.text, msg.thinking))
            )
        };
        if let Some(&pos) = index.get(&key) {
            if appended && !order[pos].1 {
                order[pos].1 = true;
                order[pos].2 = msg;
            }
        } else {
            index.insert(key.clone(), order.len());
            order.push((key, appended, msg));
        }
    }
    session.messages = order.into_iter().map(|(_, _, msg)| msg).collect();
    if session.messages.is_empty() {
        return None;
    }
    session.title = if title.is_empty() {
        "Kimi 会话".to_owned()
    } else {
        title
    };
    Some(session)
}

fn scan_kimi_code(root: &Path, project_path: &str) -> Vec<ParsedSession> {
    let mut sessions = Vec::new();
    let mut seen = HashSet::new();
    let index_path = root.join("session_index.jsonl");
    if let Ok(file) = File::open(&index_path) {
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            let Ok(row) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let work_dir = row
                .get("workDir")
                .or_else(|| row.get("workdir"))
                .or_else(|| row.get("cwd"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if !paths_equal(work_dir, project_path) {
                continue;
            }
            let session_dir_raw = row
                .get("sessionDir")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let session_dir = if Path::new(session_dir_raw).is_absolute() {
                PathBuf::from(session_dir_raw)
            } else {
                root.join(session_dir_raw)
            };
            let wire = session_dir.join("agents").join("main").join("wire.jsonl");
            if !wire.is_file() {
                continue;
            }
            let sid = row
                .get("sessionId")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    session_dir
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("kimi")
                        .to_owned()
                });
            seen.insert(wire.to_string_lossy().to_lowercase());
            if let Some(parsed) = parse_kimi_wire(&wire, "kimi", &sid, project_path) {
                sessions.push(parsed);
            }
            if sessions.len() >= MAX_RESULTS {
                break;
            }
        }
    }
    // 索引缺失/不完整时，按 state.json 的 workDir 递归补扫。
    let mut wires = Vec::new();
    walk_files(
        root,
        0,
        6,
        &|p| p.file_name().and_then(|s| s.to_str()) == Some("wire.jsonl"),
        &mut wires,
    );
    for wire in wires {
        if sessions.len() >= MAX_RESULTS {
            break;
        }
        if seen.contains(&wire.to_string_lossy().to_lowercase()) {
            continue;
        }
        let session_dir = wire
            .ancestors()
            .nth(3)
            .map(Path::to_path_buf)
            .unwrap_or_default();
        let state = fs::read_to_string(session_dir.join("state.json"))
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or(Value::Null);
        let cwd = state
            .get("workDir")
            .or_else(|| state.get("workingDirectory"))
            .or_else(|| state.get("cwd"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        if !paths_equal(&cwd, project_path) {
            continue;
        }
        let sid = session_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("kimi")
            .to_owned();
        if let Some(parsed) = parse_kimi_wire(&wire, "kimi", &sid, project_path) {
            sessions.push(parsed);
        }
    }
    sessions
}

fn kimi_work_share_roots(state_dir: &Path) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let settings_file = settings::load(state_dir);
    if !settings_file.kimi_work_share_root.trim().is_empty() {
        roots.push(PathBuf::from(settings_file.kimi_work_share_root.trim()));
    }
    let appdata = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join("AppData").join("Roaming"));
    let app_dir = appdata.join("kimi-desktop");
    if let Ok(raw) = fs::read_to_string(app_dir.join("daimon-storage.json")) {
        if let Ok(value) = serde_json::from_str::<Value>(&raw) {
            if let Some(share) = value
                .get("shareDir")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                let path = PathBuf::from(share);
                roots.push(if path.is_absolute() {
                    path
                } else {
                    app_dir.join(path)
                });
            }
        }
    }
    roots.push(app_dir.join("daimon-share"));
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        roots.push(
            PathBuf::from(local)
                .join("kimi-desktop")
                .join("daimon-share"),
        );
    }
    roots.push(home_dir().join(".daimon-share"));
    let mut unique = Vec::new();
    let mut seen = HashSet::new();
    for root in roots {
        let key = root.to_string_lossy().to_lowercase();
        if seen.insert(key) {
            unique.push(root);
        }
    }
    unique
}

fn read_conversation_meta(db_path: &Path) -> HashMap<String, (String, String, f64)> {
    let mut map = HashMap::new();
    let Ok(conn) = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return map;
    };
    let Ok(mut pragma) = conn.prepare("PRAGMA table_info(conversations)") else {
        return map;
    };
    let Ok(cols) = pragma.query_map([], |row| row.get::<_, String>(1)) else {
        return map;
    };
    let cols: Vec<String> = cols.flatten().collect();
    if cols.is_empty() {
        return map;
    }
    let id_col = cols.iter().find(|c| {
        c.eq_ignore_ascii_case("id")
            || c.to_lowercase().contains("conversation_id")
            || c.to_lowercase() == "session_id"
    });
    let title_col = cols.iter().find(|c| c.to_lowercase().contains("title"));
    let ws_col = cols.iter().find(|c| c.to_lowercase().contains("workspace"));
    let time_col = cols
        .iter()
        .find(|c| c.to_lowercase().contains("updated") || c.to_lowercase().contains("time"));
    let Some(id_col) = id_col else { return map };
    let mut select = format!("SELECT \"{id_col}\"");
    select.push_str(&format!(
        ", \"{}\"",
        title_col.map(String::as_str).unwrap_or(id_col)
    ));
    select.push_str(&format!(
        ", \"{}\"",
        ws_col.map(String::as_str).unwrap_or(id_col)
    ));
    select.push_str(&format!(
        ", \"{}\"",
        time_col.map(String::as_str).unwrap_or(id_col)
    ));
    select.push_str(" FROM conversations");
    let Ok(mut stmt) = conn.prepare(&select) else {
        return map;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        let id: String = row.get::<_, Option<String>>(0)?.unwrap_or_default();
        let title: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        let workspace: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
        let time: f64 = row.get::<_, Option<f64>>(3)?.unwrap_or(0.0);
        Ok((id, title, workspace, time))
    }) else {
        return map;
    };
    for (id, title, workspace, time) in rows.flatten() {
        if !id.is_empty() {
            let ts = if time > 1e12 { time } else { time * 1000.0 };
            map.insert(id, (title, workspace, ts));
        }
    }
    map
}

fn scan_kimi_work(state_dir: &Path, project_path: &str) -> Vec<ParsedSession> {
    let project_name = Path::new(project_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_lowercase();
    let mut sessions = Vec::new();
    for root in kimi_work_share_roots(state_dir) {
        let sessions_dir = root
            .join("daimon")
            .join("runtime")
            .join("kimi-code")
            .join("home")
            .join("sessions");
        if !sessions_dir.is_dir() {
            continue;
        }
        let meta = read_conversation_meta(
            &root
                .join("daimon")
                .join("agents")
                .join("main")
                .join("sessions")
                .join("hosted-logical")
                .join("conversations.sqlite"),
        );
        let mut wires = Vec::new();
        walk_files(
            &sessions_dir,
            0,
            6,
            &|p| p.file_name().and_then(|s| s.to_str()) == Some("wire.jsonl"),
            &mut wires,
        );
        for wire in wires {
            if sessions.len() >= MAX_RESULTS {
                return sessions;
            }
            let conv_dir = wire
                .ancestors()
                .nth(3)
                .map(Path::to_path_buf)
                .unwrap_or_default();
            let conv_id = conv_dir
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_owned();
            let wd_marker = conv_dir
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            let (title, workspace, updated) = meta.get(&conv_id).cloned().unwrap_or_default();
            let cwd = if !workspace.is_empty() {
                workspace
            } else {
                let marker_name = wd_marker
                    .strip_prefix("wd_")
                    .and_then(|s| s.rsplit_once('_').map(|(name, _)| name))
                    .unwrap_or_default()
                    .to_lowercase();
                if !marker_name.is_empty() && marker_name == project_name {
                    project_path.to_owned()
                } else {
                    continue;
                }
            };
            if !paths_equal(&cwd, project_path) {
                continue;
            }
            if let Some(mut parsed) = parse_kimi_wire(&wire, "kimiwork", &conv_id, &cwd) {
                if !title.trim().is_empty() {
                    parsed.title = compact_title(&title);
                }
                if updated > 0.0 {
                    parsed.updated_at = updated;
                }
                sessions.push(parsed);
            }
        }
    }
    sessions
}

// ---------------------------------------------------------------------------
// SQLite：OpenCode / ZCode
// ---------------------------------------------------------------------------

fn sqlite_sessions(db_path: &Path) -> Vec<(String, String, String, f64)> {
    let Ok(conn) = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for query in [
        "SELECT id, directory, title, time_updated FROM session",
        "SELECT id, workspace_path, title, updated_at FROM session",
    ] {
        if let Ok(mut stmt) = conn.prepare(query) {
            if let Ok(rows) = stmt.query_map([], |row| {
                let id: String = row.get::<_, Option<String>>(0)?.unwrap_or_default();
                let directory: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
                let title: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
                let updated: f64 = row.get::<_, Option<f64>>(3)?.unwrap_or(0.0);
                Ok((id, directory, title, updated))
            }) {
                out = rows.flatten().collect();
                if !out.is_empty() {
                    return out;
                }
            }
        }
    }
    out
}

fn parse_sqlite_session(
    db_path: &Path,
    source: &str,
    session_id: &str,
) -> Option<(ParsedSession, String, String, f64)> {
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let row = sqlite_sessions(db_path)
        .into_iter()
        .find(|(id, _, _, _)| id == session_id)?;
    let (_, directory, title, updated) = row;
    let mut session = ParsedSession::new(
        source,
        session_id,
        &format!("{}#{}", db_path.display(), session_id),
        &directory,
    );
    session.updated_at = if updated > 0.0 {
        if updated > 1e12 {
            updated
        } else {
            updated * 1000.0
        }
    } else {
        file_mtime_ms(db_path)
    };
    let mut msg_rows: Vec<(String, String, String, f64)> = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT m.id, m.data, COALESCE(p.data, ''), m.time_created FROM message m LEFT JOIN part p ON p.message_id = m.id WHERE m.session_id = ?1 ORDER BY m.time_created, p.time_created",
    ) {
        if let Ok(rows) = stmt.query_map([session_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<f64>>(3)?.unwrap_or(0.0),
            ))
        }) {
            msg_rows = rows.flatten().collect();
        }
    }
    if !msg_rows.is_empty() {
        let mut last_id = String::new();
        let mut current: Option<ParsedMessage> = None;
        let flush = |current: &mut Option<ParsedMessage>, out: &mut Vec<ParsedMessage>| {
            if let Some(msg) = current.take() {
                if !msg.text.is_empty()
                    || msg.thinking.is_empty() && msg.tool_calls.is_empty()
                    || !msg.tool_calls.is_empty()
                {
                    out.push(msg);
                }
            }
        };
        for (mid, mdata, pdata, mtime) in msg_rows {
            let ts = if mtime > 0.0 {
                if mtime > 1e12 { mtime } else { mtime * 1000.0 }
            } else {
                session.updated_at
            };
            if mid != last_id {
                flush(&mut current, &mut session.messages);
                let info: Value = serde_json::from_str(&mdata).unwrap_or(Value::Null);
                let role = info
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("user")
                    .to_ascii_lowercase();
                let role = if role == "tool" {
                    "tool"
                } else if role == "assistant" {
                    "assistant"
                } else {
                    "user"
                };
                current = Some(ParsedMessage::empty(role, ts));
                last_id = mid;
            }
            if pdata.is_empty() {
                continue;
            }
            let part: Value = serde_json::from_str(&pdata).unwrap_or(Value::Null);
            let ptype = part.get("type").and_then(Value::as_str).unwrap_or_default();
            let Some(msg) = current.as_mut() else {
                continue;
            };
            match ptype {
                "text" => {
                    if let Some(t) = part.get("text").and_then(Value::as_str) {
                        if !t.is_empty() {
                            if !msg.text.is_empty() {
                                msg.text.push('\n');
                            }
                            msg.text.push_str(t);
                        }
                    }
                }
                "reasoning" => {
                    if let Some(t) = part.get("text").and_then(Value::as_str) {
                        if !msg.thinking.is_empty() {
                            msg.thinking.push('\n');
                        }
                        msg.thinking.push_str(t);
                    }
                }
                "tool" => {
                    let name = part
                        .get("tool")
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_owned();
                    let call_id = part
                        .get("callID")
                        .or_else(|| part.get("callId"))
                        .or_else(|| part.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_owned();
                    let state = part.get("state").cloned().unwrap_or(Value::Null);
                    let args = state.get("input").cloned().unwrap_or_else(|| json!({}));
                    msg.tool_calls.push(ParsedToolCall {
                        id: call_id.clone(),
                        name: name.clone(),
                        args,
                    });
                    let output = state
                        .get("output")
                        .map(|v| {
                            v.as_str()
                                .map(str::to_owned)
                                .unwrap_or_else(|| v.to_string())
                        })
                        .or_else(|| {
                            state.get("error").map(|v| {
                                v.as_str()
                                    .map(str::to_owned)
                                    .unwrap_or_else(|| v.to_string())
                            })
                        });
                    let status = state
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("completed");
                    if let Some(out) = output
                        .filter(|s| !s.is_empty() && status != "pending" && status != "running")
                    {
                        let is_error = status == "error" || state.get("error").is_some();
                        let mut tool_msg = ParsedMessage::empty("tool", ts);
                        tool_msg.text = truncate_chars(&out, 20_000);
                        tool_msg.tool_call_id = call_id;
                        tool_msg.tool_name = name;
                        tool_msg.is_error = is_error;
                        session.messages.push(tool_msg);
                    }
                }
                _ => {}
            }
            let _ = mid;
        }
        flush(&mut current, &mut session.messages);
    }
    if session.messages.is_empty() {
        // v2 表格：session_message(id, session_id, type, time_created, data)
        if let Ok(mut stmt) = conn.prepare("SELECT type, data, time_created FROM session_message WHERE session_id = ?1 ORDER BY time_created") {
            if let Ok(rows) = stmt.query_map([session_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, f64>(2)?))
            }) {
                for (kind, data, time) in rows.flatten() {
                    let ts = if time > 1e12 { time } else { time * 1000.0 };
                    let value: Value = serde_json::from_str(&data).unwrap_or(Value::Null);
                    let role = value
                        .get("role")
                        .or_else(|| value.get("message").and_then(|m| m.get("role")))
                        .and_then(Value::as_str)
                        .unwrap_or(if kind == "assistant" { "assistant" } else { "user" });
                    let content = value
                        .get("content")
                        .or_else(|| value.get("text"))
                        .or_else(|| value.get("message").and_then(|m| m.get("content")))
                        .cloned()
                        .unwrap_or(Value::Null);
                    push_content_message(&mut session.messages, role, &content, value.get("toolCalls"), ts);
                }
            }
        }
    }
    // 用户文本作为标题
    let title = if !title.trim().is_empty() {
        compact_title(&title)
    } else {
        session
            .messages
            .iter()
            .find(|m| m.role == "user" && !m.text.trim().is_empty())
            .map(|m| compact_title(&m.text))
            .unwrap_or_else(|| "导入的 SQLite 会话".to_owned())
    };
    session.title = title;
    if session.messages.is_empty() {
        return None;
    }
    let updated_at = session.updated_at;
    Some((session, String::new(), String::new(), updated_at))
}

fn scan_opencode(db_path: &Path, source: &str, project_path: &str) -> Vec<ParsedSession> {
    let mut sessions = Vec::new();
    for (id, directory, _, _) in sqlite_sessions(db_path) {
        if !paths_equal(&directory, project_path) {
            continue;
        }
        if let Some((mut parsed, _, _, _)) = parse_sqlite_session(db_path, source, &id) {
            parsed.updated_at = file_mtime_ms(db_path).max(parsed.updated_at);
            sessions.push(parsed);
        }
        if sessions.len() >= MAX_RESULTS {
            break;
        }
    }
    sessions
}

// ---------------------------------------------------------------------------
// MiniMax Code
// ---------------------------------------------------------------------------

fn minimax_sqlite_meta(root: &Path) -> HashMap<String, (String, String)> {
    let mut map = HashMap::new();
    let db = root
        .parent()
        .unwrap_or(root)
        .join("sqlite")
        .join("runtime-state.sqlite");
    let Ok(conn) = Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return map;
    };
    if let Ok(mut stmt) =
        conn.prepare("SELECT session_id, title, workspace_dir FROM local_runtime_sessions")
    {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
            ))
        }) {
            for (id, title, workspace) in rows.flatten() {
                if !id.is_empty() {
                    map.insert(id, (title, workspace));
                }
            }
        }
    }
    map
}

fn minimax_cwd(dir: &Path) -> String {
    let Ok(mut file) = File::open(dir.join("llm-call.json")) else {
        return String::new();
    };
    let mut buf = vec![0u8; 512 * 1024];
    let Ok(n) = file.read(&mut buf) else {
        return String::new();
    };
    let raw = String::from_utf8_lossy(&buf[..n]);
    for marker in [
        "Primary working directory:",
        "working directory:",
        "Working directory:",
    ] {
        if let Some(pos) = raw.find(marker) {
            let rest = raw[pos + marker.len()..].trim_start();
            let line = rest.split(['\n', '\r']).next().unwrap_or_default();
            let line = line.split("\\n").next().unwrap_or(line);
            let clean = line
                .split(" - ")
                .next()
                .unwrap_or(line)
                .trim()
                .trim_matches('"')
                .trim_matches('`');
            if !clean.is_empty() && (clean.contains('/') || clean.contains('\\')) {
                return clean.to_owned();
            }
        }
    }
    String::new()
}

fn parse_minimax_messages(messages_path: &Path, session: &mut ParsedSession) {
    let Ok(file) = File::open(messages_path) else {
        return;
    };
    let reader = BufReader::new(file);
    let mtime = file_mtime_ms(messages_path);
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(row) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(msg) = row.get("message").or_else(|| Some(&row)) else {
            continue;
        };
        let role = msg
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(role.as_str(), "user" | "assistant" | "tool") {
            continue;
        }
        let ts = json_time_ms(msg.get("timestamp"))
            .or_else(|| json_time_ms(row.get("timestamp")))
            .unwrap_or(mtime);
        let content = msg.get("content").cloned().unwrap_or(Value::Null);
        if role == "user" {
            if let Some(blocks) = content.as_array() {
                let mut plain = Vec::new();
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                        let result_text = match block.get("content") {
                            Some(Value::String(s)) => s.clone(),
                            Some(Value::Array(items)) => items
                                .iter()
                                .filter_map(|item| {
                                    item.as_str().map(str::to_owned).or_else(|| {
                                        item.get("text").and_then(Value::as_str).map(str::to_owned)
                                    })
                                })
                                .collect::<Vec<_>>()
                                .join("\n"),
                            other => other
                                .and_then(|o| o.get("text"))
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_owned(),
                        };
                        push_tool_envelope(
                            &mut session.messages,
                            result_text,
                            block
                                .get("tool_use_id")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_owned(),
                            String::new(),
                            block
                                .get("is_error")
                                .and_then(Value::as_bool)
                                .unwrap_or(false),
                            ts,
                        );
                    } else {
                        plain.push(block.clone());
                    }
                }
                if !plain.is_empty() {
                    push_content_message(
                        &mut session.messages,
                        "user",
                        &Value::Array(plain),
                        None,
                        ts,
                    );
                }
            } else {
                push_content_message(&mut session.messages, "user", &content, None, ts);
            }
        } else {
            push_content_message(
                &mut session.messages,
                &role,
                &content,
                msg.get("toolCalls"),
                ts,
            );
        }
    }
}

fn scan_minimax(root: &Path, project_path: &str) -> Vec<ParsedSession> {
    let meta = minimax_sqlite_meta(root);
    let mut catalogs = Vec::new();
    walk_files(
        root,
        0,
        6,
        &|p| p.file_name().and_then(|s| s.to_str()) == Some("manifest.json"),
        &mut catalogs,
    );
    catalogs.sort_by(|a, b| {
        file_mtime_ms(b)
            .partial_cmp(&file_mtime_ms(a))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut sessions = Vec::new();
    for manifest_path in catalogs {
        if sessions.len() >= MAX_RESULTS {
            break;
        }
        let dir = manifest_path.parent().unwrap_or(root);
        let manifest: Value = fs::read_to_string(&manifest_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or(Value::Null);
        let session_id = manifest
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| {
                dir.file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("minimax")
                    .to_owned()
            });
        let entry = meta.get(&session_id);
        let cwd = {
            let from_call = minimax_cwd(dir);
            if !from_call.is_empty() {
                from_call
            } else {
                entry.map(|e| e.1.clone()).unwrap_or_default()
            }
        };
        if !paths_equal(&cwd, project_path) {
            continue;
        }
        let messages_path = dir.join("messages.jsonl");
        if !messages_path.is_file() {
            continue;
        }
        let mut parsed = ParsedSession::new(
            "minimax",
            &session_id,
            &messages_path.to_string_lossy(),
            &cwd,
        );
        let updated = manifest
            .get("updatedAtMs")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        if updated > 0.0 {
            parsed.updated_at = updated;
        }
        parse_minimax_messages(&messages_path, &mut parsed);
        if parsed.messages.is_empty() {
            continue;
        }
        if let Some((title, _)) = entry {
            if !title.trim().is_empty() {
                parsed.title = compact_title(title);
            }
        }
        if parsed.title.is_empty() {
            parsed.title = parsed
                .messages
                .iter()
                .find(|m| m.role == "user" && !m.text.trim().is_empty())
                .map(|m| compact_title(&m.text))
                .unwrap_or_else(|| "MiniMax 会话".to_owned());
        }
        sessions.push(parsed);
    }
    sessions
}

// ---------------------------------------------------------------------------
// 豆包工作
// ---------------------------------------------------------------------------

fn doubao_sessions_root() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let candidate = PathBuf::from(local)
            .join("DoubaoWork")
            .join("User Data")
            .join("Default")
            .join(".doubaowork")
            .join("agent_mode")
            .join("workspace")
            .join(".sessions");
        if candidate.is_dir() {
            return candidate;
        }
    }
    home_dir()
        .join("AppData")
        .join("Local")
        .join("DoubaoWork")
        .join("User Data")
        .join("Default")
        .join(".doubaowork")
        .join("agent_mode")
        .join("workspace")
        .join(".sessions")
}

fn doubao_pick_trajectory(session_dir: &Path) -> Option<PathBuf> {
    let agents_dir = session_dir.join("agents");
    let mut main_trajectory: Option<(f64, PathBuf)> = None;
    let mut fallback: Option<(f64, PathBuf)> = None;
    let Ok(read) = fs::read_dir(&agents_dir) else {
        return None;
    };
    for agent in read.flatten() {
        let system_dir = agent.path().join("system");
        let trajectory = system_dir.join("trajectory.jsonl");
        if !trajectory.is_file() {
            continue;
        }
        let role = fs::read_to_string(system_dir.join("assignment.md"))
            .ok()
            .and_then(|raw| {
                raw.lines().take(12).find_map(|line| {
                    line.trim()
                        .strip_prefix("- Role:")
                        .map(|r| r.trim().to_owned())
                })
            })
            .unwrap_or_default();
        let mtime = file_mtime_ms(&trajectory);
        if role == "main" {
            if main_trajectory.as_ref().is_none_or(|(t, _)| mtime > *t) {
                main_trajectory = Some((mtime, trajectory));
            }
        } else if role.is_empty() || role == "main" {
            if fallback.as_ref().is_none_or(|(t, _)| mtime > *t) {
                fallback = Some((mtime, trajectory));
            }
        }
    }
    main_trajectory.or(fallback).map(|(_, path)| path)
}

fn parse_doubao_trajectory(path: &Path, session_id: &str) -> Option<ParsedSession> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut session = ParsedSession::new("doubaowork", session_id, &path.to_string_lossy(), "");
    let mtime = session.updated_at;
    let mut title = String::new();
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let role = value
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(role.as_str(), "user" | "assistant" | "tool") {
            continue;
        }
        let ts = json_time_ms(value.get("timestamp")).unwrap_or(mtime);
        if role == "tool" {
            let content = match value.get("content") {
                Some(Value::String(s)) => s.clone(),
                Some(other) => other.to_string(),
                None => String::new(),
            };
            push_tool_envelope(
                &mut session.messages,
                content,
                value
                    .get("tool_call_id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                value
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                false,
                ts,
            );
            continue;
        }
        let content = value.get("content").cloned().unwrap_or(Value::Null);
        let before = session.messages.len();
        push_content_message(
            &mut session.messages,
            &role,
            &content,
            value.get("tool_calls"),
            ts,
        );
        if role == "user" && title.is_empty() {
            if let Some(first) = session.messages[before..]
                .iter()
                .find(|m| m.role == "user" && !m.text.trim().is_empty())
            {
                title = compact_title(&first.text);
            }
        }
    }
    if session.messages.is_empty() {
        return None;
    }
    session.title = if title.is_empty() {
        "豆包工作会话".to_owned()
    } else {
        title
    };
    Some(session)
}

fn scan_doubao(root: &Path, include_unscoped: bool) -> Vec<ParsedSession> {
    if !include_unscoped {
        return Vec::new();
    }
    let Ok(read) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut dirs: Vec<(f64, PathBuf)> = read
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| {
            let mtime = file_mtime_ms(&e.path().join("board.md")).max(file_mtime_ms(&e.path()));
            (mtime, e.path())
        })
        .collect();
    dirs.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut sessions = Vec::new();
    for (_, dir) in dirs {
        if sessions.len() >= MAX_RESULTS {
            break;
        }
        let Some(trajectory) = doubao_pick_trajectory(&dir) else {
            continue;
        };
        let session_id = dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("doubao")
            .to_owned();
        if let Some(parsed) = parse_doubao_trajectory(&trajectory, &session_id) {
            sessions.push(parsed);
        }
    }
    sessions
}

// ---------------------------------------------------------------------------
// PiDeck 外置目录（已有 pi JSONL）
// ---------------------------------------------------------------------------

fn scan_pi_directory(state_dir: &Path, project_path: &str) -> Vec<ParsedSession> {
    let mut roots = vec![pi_sessions_dir()];
    let settings_file = settings::load(state_dir);
    if !settings_file.custom_pi_session_dir.trim().is_empty() {
        roots.push(PathBuf::from(settings_file.custom_pi_session_dir.trim()));
    }
    let mut seen = HashSet::new();
    let mut sessions = Vec::new();
    for root in roots {
        let mut files = Vec::new();
        walk_files(
            &root,
            0,
            3,
            &|p| p.extension().and_then(|e| e.to_str()) == Some("jsonl"),
            &mut files,
        );
        files.sort_by(|a, b| {
            file_mtime_ms(b)
                .partial_cmp(&file_mtime_ms(a))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        for file in files.into_iter().take(MAX_RESULTS) {
            if !seen.insert(file.to_string_lossy().to_lowercase()) {
                continue;
            }
            let Ok(mut handle) = File::open(&file) else {
                continue;
            };
            let mut buf = vec![0u8; 64 * 1024];
            let Ok(n) = handle.read(&mut buf) else {
                continue;
            };
            let head = String::from_utf8_lossy(&buf[..n]);
            let mut lines = head.lines();
            let Some(header) = lines
                .next()
                .and_then(|l| serde_json::from_str::<Value>(l).ok())
            else {
                continue;
            };
            if header.get("type").and_then(Value::as_str) != Some("session") {
                continue;
            }
            let cwd = header
                .get("cwd")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if !paths_equal(cwd, project_path) {
                continue;
            }
            let id = header
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    file.file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("pi-session")
                        .to_owned()
                });
            let mut parsed = ParsedSession::new("pi-directory", &id, &file.to_string_lossy(), cwd);
            let mut title = String::new();
            for line in lines {
                let Ok(value) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                if value.get("type").and_then(Value::as_str) == Some("message") {
                    let role = value
                        .get("message")
                        .and_then(|m| m.get("role"))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if role == "user" && title.is_empty() {
                        if let Some(text) = value
                            .get("message")
                            .and_then(|m| m.get("content"))
                            .and_then(|c| c.as_array())
                            .and_then(|items| {
                                items
                                    .iter()
                                    .find_map(|b| b.get("text").and_then(Value::as_str))
                            })
                        {
                            title = compact_title(text);
                        }
                    }
                }
            }
            parsed.title = if title.is_empty() {
                "PiDeck 会话".to_owned()
            } else {
                title
            };
            parsed.raw_copy = Some(file.to_string_lossy().into_owned());
            parsed
                .messages
                .push(ParsedMessage::empty("user", parsed.updated_at));
            sessions.push(parsed);
            if sessions.len() >= MAX_RESULTS {
                return sessions;
            }
        }
    }
    sessions
}

// ---------------------------------------------------------------------------
// 导入源总览 / 扫描 / 导入
// ---------------------------------------------------------------------------

fn source_roots(state_dir: &Path) -> Vec<SourceInfo> {
    let catalog = load_catalog(state_dir);
    let count = |source: &str| {
        catalog
            .records
            .iter()
            .filter(|r| r.source == source)
            .count()
    };
    let codex = home_join(&[".codex", "sessions"]);
    let claude = home_join(&[".claude", "projects"]);
    let qoder = home_join(&[".qoder-cn", "projects"]);
    let cursor = home_join(&[".cursor", "projects"]);
    let opencode = home_join(&[".local", "share", "opencode", "opencode.db"]);
    let zcode = home_join(&[".zcode", "cli", "db", "db.sqlite"]);
    let workbuddy = home_join(&[".workbuddy", "projects"]);
    let codebuddy = home_join(&[".codebuddy", "projects"]);
    let kimi = home_join(&[".kimi-code"]);
    let kimiwork = kimi_work_share_roots(state_dir)
        .into_iter()
        .find(|p| p.is_dir())
        .unwrap_or_else(|| home_join(&["AppData", "Roaming", "kimi-desktop", "daimon-share"]));
    let minimax = home_join(&[".minimax", "v2", "sessions"]);
    let doubao = doubao_sessions_root();
    let pi_root = pi_sessions_dir();
    vec![
        SourceInfo {
            id: "codex",
            name: "Codex CLI",
            description: "OpenAI Codex CLI 会话（~/.codex/sessions）",
            root: codex.to_string_lossy().into_owned(),
            available: codex.is_dir(),
            note: "按 session_meta.cwd 归属项目",
            imported: count("codex"),
        },
        SourceInfo {
            id: "claude",
            name: "Claude Code",
            description: "Claude Code 项目转录（~/.claude/projects）",
            root: claude.to_string_lossy().into_owned(),
            available: claude.is_dir(),
            note: "保留文本、思考与工具调用",
            imported: count("claude"),
        },
        SourceInfo {
            id: "qoder",
            name: "Qoder",
            description: "Qoder 国内版会话（~/.qoder-cn/projects）",
            root: qoder.to_string_lossy().into_owned(),
            available: qoder.is_dir(),
            note: "与 Claude 转录同构，仅项目顶层",
            imported: count("qoder"),
        },
        SourceInfo {
            id: "cursor",
            name: "Cursor Agent",
            description: "Cursor Agent 转录（~/.cursor/projects）",
            root: cursor.to_string_lossy().into_owned(),
            available: cursor.is_dir(),
            note: "扫描 agent-transcripts",
            imported: count("cursor"),
        },
        SourceInfo {
            id: "opencode",
            name: "OpenCode",
            description: "OpenCode SQLite 会话库",
            root: opencode.to_string_lossy().into_owned(),
            available: opencode.is_file(),
            note: "只读打开 SQLite，不修改原库",
            imported: count("opencode"),
        },
        SourceInfo {
            id: "zcode",
            name: "ZCode",
            description: "ZCode CLI 会话库（~/.zcode/cli/db/db.sqlite）",
            root: zcode.to_string_lossy().into_owned(),
            available: zcode.is_file(),
            note: "只读打开 SQLite",
            imported: count("zcode"),
        },
        SourceInfo {
            id: "workbuddy",
            name: "WorkBuddy",
            description: "WorkBuddy 项目转录（~/.workbuddy/projects）",
            root: workbuddy.to_string_lossy().into_owned(),
            available: workbuddy.is_dir(),
            note: "与 CodeBuddy 同构",
            imported: count("workbuddy"),
        },
        SourceInfo {
            id: "codebuddy",
            name: "CodeBuddy",
            description: "CodeBuddy 项目转录（~/.codebuddy/projects）",
            root: codebuddy.to_string_lossy().into_owned(),
            available: codebuddy.is_dir(),
            note: "与 WorkBuddy 同构",
            imported: count("codebuddy"),
        },
        SourceInfo {
            id: "kimi",
            name: "Kimi Code",
            description: "Kimi Code CLI 会话（~/.kimi-code）",
            root: kimi.to_string_lossy().into_owned(),
            available: kimi.is_dir(),
            note: "读取 session_index 与 wire.jsonl",
            imported: count("kimi"),
        },
        SourceInfo {
            id: "kimiwork",
            name: "Kimi Work",
            description: "Kimi 桌面端 daimon-share 会话",
            root: kimiwork.to_string_lossy().into_owned(),
            available: kimiwork.is_dir(),
            note: "探测 daimon-storage.json 自定义目录",
            imported: count("kimiwork"),
        },
        SourceInfo {
            id: "minimax",
            name: "MiniMax Code",
            description: "MiniMax Code 会话（~/.minimax/v2/sessions）",
            root: minimax.to_string_lossy().into_owned(),
            available: minimax.is_dir(),
            note: "cwd 取自 llm-call.json 或 SQLite 索引",
            imported: count("minimax"),
        },
        SourceInfo {
            id: "doubaowork",
            name: "豆包工作",
            description: "豆包工作桌面端 trajectory.jsonl",
            root: doubao.to_string_lossy().into_owned(),
            available: doubao.is_dir(),
            note: "未记录项目归属，仅在 Chat 项目中列出全部",
            imported: count("doubaowork"),
        },
        SourceInfo {
            id: "pi-directory",
            name: "PiDeck 外置目录",
            description: "pi 会话目录与自定义目录中的 JSONL 会话",
            root: pi_root.to_string_lossy().into_owned(),
            available: pi_root.is_dir(),
            note: "复制原始 JSONL，不改动源文件",
            imported: count("pi-directory"),
        },
    ]
}

fn scan_source(
    state_dir: &Path,
    source: &str,
    project_path: &str,
    include_unscoped: bool,
) -> Vec<ParsedSession> {
    match source {
        "codex" => scan_codex(&home_join(&[".codex", "sessions"]), project_path),
        "claude" => scan_claude_like_dir(
            &home_join(&[".claude", "projects"]),
            "claude",
            project_path,
            false,
        ),
        "qoder" => scan_claude_like_dir(
            &home_join(&[".qoder-cn", "projects"]),
            "qoder",
            project_path,
            true,
        ),
        "cursor" => scan_cursor(&home_join(&[".cursor", "projects"]), project_path),
        "opencode" => scan_opencode(
            &home_join(&[".local", "share", "opencode", "opencode.db"]),
            "opencode",
            project_path,
        ),
        "zcode" => scan_opencode(
            &home_join(&[".zcode", "cli", "db", "db.sqlite"]),
            "zcode",
            project_path,
        ),
        "workbuddy" => scan_claude_like_dir(
            &home_join(&[".workbuddy", "projects"]),
            "workbuddy",
            project_path,
            false,
        ),
        "codebuddy" => scan_claude_like_dir(
            &home_join(&[".codebuddy", "projects"]),
            "codebuddy",
            project_path,
            false,
        ),
        "kimi" => scan_kimi_code(&home_join(&[".kimi-code"]), project_path),
        "kimiwork" => scan_kimi_work(state_dir, project_path),
        "minimax" => scan_minimax(&home_join(&[".minimax", "v2", "sessions"]), project_path),
        "doubaowork" => scan_doubao(&doubao_sessions_root(), include_unscoped),
        "pi-directory" => scan_pi_directory(state_dir, project_path),
        _ => Vec::new(),
    }
}

pub fn sources_payload(state_dir: &Path) -> Value {
    let sources = source_roots(state_dir);
    let catalog = load_catalog(state_dir);
    let imported_sessions = catalog.records.len();
    json!({
        "sources": sources,
        "importedSessions": imported_sessions,
        "catalogFile": catalog_path(state_dir).to_string_lossy(),
        "importDir": state_dir.join(IMPORT_DIR).to_string_lossy(),
    })
}

fn find_record<'a>(
    catalog: &'a ImportCatalog,
    project_id: &str,
    source: &str,
    session_id: &str,
    source_path: &str,
) -> Option<&'a ImportRecord> {
    catalog.records.iter().find(|r| {
        r.project_id == project_id
            && r.source == source
            && (r.source_session_id == session_id || r.source_path == source_path)
    })
}

fn import_state(record: Option<&ImportRecord>, fingerprint: &str) -> &'static str {
    match record {
        None => "new",
        Some(rec) if rec.fingerprint == fingerprint => "current",
        Some(_) => "outdated",
    }
}

pub fn scan(state_dir: &Path, body: &Value) -> Result<Value, String> {
    let source = body
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim();
    if source.is_empty() {
        return Err("缺少 source".to_owned());
    }
    let project_id = body
        .get("projectId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let project_path = body
        .get("projectPath")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    if project_path.is_empty() {
        return Err("缺少项目目录".to_owned());
    }
    let include_unscoped = body
        .get("includeUnscoped")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut sessions = scan_source(state_dir, source, &project_path, include_unscoped);
    sessions.sort_by(|a, b| {
        b.updated_at
            .partial_cmp(&a.updated_at)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let catalog = load_catalog(state_dir);
    let items: Vec<Value> = sessions
        .iter()
        .map(|session| {
            let record = find_record(
                &catalog,
                &project_id,
                source,
                &session.source_id,
                &session.source_path,
            );
            let preview = session
                .messages
                .iter()
                .filter(|m| m.role == "user" && !m.text.trim().is_empty())
                .nth(1)
                .or_else(|| {
                    session
                        .messages
                        .iter()
                        .find(|m| m.role == "user" && !m.text.trim().is_empty())
                })
                .map(|m| truncate_chars(m.text.trim(), 140))
                .unwrap_or_default();
            json!({
                "source": source,
                "sessionId": session.source_id,
                "sourcePath": session.source_path,
                "title": session.title,
                "preview": preview,
                "cwd": session.cwd,
                "updatedAt": session.updated_at,
                "messageCount": session.message_count(),
                "status": import_state(record, &session.fingerprint),
                "importedSessionId": record.map(|r| r.imported_session_id.clone()),
            })
        })
        .collect();
    let total = items.len();
    Ok(json!({ "source": source, "projectId": project_id, "total": total, "sessions": items }))
}

fn build_pi_jsonl(parsed: &ParsedSession, project_path: &str, imported_id: &str) -> String {
    let mut lines = Vec::new();
    let created = if parsed.updated_at > 0.0 {
        parsed.updated_at
    } else {
        now_ms()
    };
    lines.push(json!({
        "type": "session",
        "version": 3,
        "id": imported_id,
        "timestamp": created,
        "cwd": project_path,
        "source": parsed.source,
        "sourceSessionId": parsed.source_id,
    }));
    let mut prev_id: Value = Value::Null;
    let mut count = 0usize;
    for msg in &parsed.messages {
        if msg.role == "user" && msg.text.trim().is_empty() {
            continue;
        }
        if msg.role == "assistant"
            && msg.text.trim().is_empty()
            && msg.thinking.trim().is_empty()
            && msg.tool_calls.is_empty()
        {
            continue;
        }
        if msg.role == "tool" && msg.text.is_empty() {
            continue;
        }
        count += 1;
        let id = format!("{imported_id}-m{count}");
        let ts = if msg.timestamp > 0.0 {
            msg.timestamp
        } else {
            created
        };
        let message = match msg.role.as_str() {
            "assistant" => {
                let mut content = Vec::new();
                if !msg.thinking.trim().is_empty() {
                    content.push(json!({ "type": "thinking", "thinking": msg.thinking }));
                }
                if !msg.text.trim().is_empty() {
                    content.push(json!({ "type": "text", "text": msg.text }));
                }
                for (idx, call) in msg.tool_calls.iter().enumerate() {
                    let call_id = if call.id.is_empty() {
                        format!("import-tool-{count}-{idx}")
                    } else {
                        call.id.clone()
                    };
                    content.push(json!({
                        "type": "toolCall",
                        "id": call_id,
                        "name": call.name,
                        "arguments": call.args,
                    }));
                }
                json!({ "role": "assistant", "content": content, "provider": parsed.source, "model": "imported", "timestamp": ts })
            }
            "tool" => {
                let call_id = if msg.tool_call_id.is_empty() {
                    // 无 id 的工具结果：挂到上一条带 toolCall 的 assistant 消息的最后一个调用上，避免孤立。
                    String::new()
                } else {
                    msg.tool_call_id.clone()
                };
                json!({
                    "role": "toolResult",
                    "toolCallId": call_id,
                    "toolName": msg.tool_name,
                    "content": [{ "type": "text", "text": if msg.text.is_empty() { "(无输出)" } else { &msg.text } }],
                    "isError": msg.is_error,
                    "timestamp": ts,
                })
            }
            _ => json!({
                "role": "user",
                "content": [{ "type": "text", "text": msg.text }],
                "timestamp": ts,
            }),
        };
        lines.push(json!({ "type": "message", "id": id, "parentId": prev_id, "timestamp": ts, "message": message }));
        prev_id = Value::String(id);
    }
    let mut out = lines
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    out.push('\n');
    out
}

fn safe_file_token(text: &str) -> String {
    let cleaned: String = text
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    let out: String = trimmed.chars().take(48).collect();
    if out.is_empty() {
        "session".to_owned()
    } else {
        out
    }
}

fn write_atomic(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建 {} 失败: {e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&tmp, content).map_err(|e| format!("写入 {} 失败: {e}", tmp.display()))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| format!("保存 {} 失败: {e}", path.display()))?;
    Ok(())
}

pub fn import(state_dir: &Path, body: &Value) -> Result<Value, String> {
    let source = body
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    if source.is_empty() {
        return Err("缺少 source".to_owned());
    }
    let project_id = body
        .get("projectId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let project_path = body
        .get("projectPath")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    if project_path.is_empty() {
        return Err("缺少项目目录".to_owned());
    }
    let include_unscoped = body
        .get("includeUnscoped")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let requested_paths: HashSet<String> = body
        .get("sourcePaths")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let mut sessions = scan_source(state_dir, &source, &project_path, include_unscoped);
    if !requested_paths.is_empty() {
        sessions.retain(|s| requested_paths.contains(&s.source_path));
    }
    let mut catalog = load_catalog(state_dir);
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut failed: Vec<Value> = Vec::new();
    let mut results: Vec<Value> = Vec::new();
    let import_dir = state_dir.join(IMPORT_DIR);
    for parsed in sessions {
        let existing = find_record(
            &catalog,
            &project_id,
            &source,
            &parsed.source_id,
            &parsed.source_path,
        )
        .cloned();
        if requested_paths.is_empty() {
            if let Some(rec) = existing.as_ref() {
                if rec.fingerprint == parsed.fingerprint && Path::new(&rec.target_path).is_file() {
                    skipped += 1;
                    continue;
                }
            }
        }
        let imported_id = existing
            .as_ref()
            .map(|r| r.imported_session_id.clone())
            .unwrap_or_else(|| {
                format!(
                    "imp-{}-{}-{}",
                    safe_file_token(&source),
                    safe_file_token(&parsed.source_id),
                    short_hash(&format!("{}|{}", project_id, project_path))
                )
            });
        let target = import_dir.join(format!("{imported_id}.jsonl"));
        let bytes = if let Some(raw_path) = parsed.raw_copy.as_ref() {
            match fs::read(raw_path) {
                Ok(bytes) => bytes,
                Err(err) => {
                    failed.push(json!({ "sourcePath": parsed.source_path, "title": parsed.title, "error": err.to_string() }));
                    continue;
                }
            }
        } else {
            build_pi_jsonl(&parsed, &project_path, &imported_id).into_bytes()
        };
        if bytes.is_empty() {
            skipped += 1;
            continue;
        }
        if let Err(err) = write_atomic(&target, &bytes) {
            failed.push(
                json!({ "sourcePath": parsed.source_path, "title": parsed.title, "error": err }),
            );
            continue;
        }
        let record = ImportRecord {
            source: source.clone(),
            source_session_id: parsed.source_id.clone(),
            source_path: parsed.source_path.clone(),
            fingerprint: parsed.fingerprint.clone(),
            project_id: project_id.clone(),
            project_path: project_path.clone(),
            imported_session_id: imported_id.clone(),
            target_path: target.to_string_lossy().into_owned(),
            title: parsed.title.clone(),
            updated_at: parsed.updated_at,
        };
        if let Some(slot) = catalog.records.iter_mut().find(|r| {
            r.project_id == project_id
                && r.source == source
                && r.source_session_id == parsed.source_id
        }) {
            *slot = record;
        } else {
            catalog.records.push(record);
        }
        imported += 1;
        results.push(json!({
            "sourceSessionId": parsed.source_id,
            "importedSessionId": imported_id,
            "title": parsed.title,
            "messageCount": parsed.message_count(),
        }));
    }
    catalog.version = 1;
    save_catalog(state_dir, &catalog)?;
    Ok(json!({ "imported": imported, "skipped": skipped, "failed": failed, "results": results }))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSessionView {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub updated_at: f64,
    pub model: String,
    pub file_path: String,
    pub source: String,
    pub status: String,
}

/// 供 store 合并进会话列表的导入会话视图。
pub fn session_views(state_dir: &Path) -> Vec<ImportedSessionView> {
    load_catalog(state_dir)
        .records
        .into_iter()
        .filter(|record| !record.target_path.is_empty() && Path::new(&record.target_path).is_file())
        .map(|record| ImportedSessionView {
            id: record.imported_session_id,
            project_id: record.project_id,
            title: record.title,
            updated_at: record.updated_at,
            model: format!("imported · {}", record.source),
            file_path: record.target_path,
            source: record.source,
            status: "active".to_owned(),
        })
        .collect()
}

/// 删除某个项目下的全部导入记录与导入文件（不触碰外部源）。
#[allow(dead_code)]
pub fn clear_project(state_dir: &Path, project_id: &str) -> Result<usize, String> {
    let mut catalog = load_catalog(state_dir);
    let mut removed = 0usize;
    let mut keep = Vec::new();
    for record in catalog.records {
        if record.project_id == project_id {
            let _ = fs::remove_file(&record.target_path);
            removed += 1;
        } else {
            keep.push(record);
        }
    }
    catalog.records = keep;
    save_catalog(state_dir, &catalog)?;
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pideck-imports-{tag}-{}-{}",
            std::process::id(),
            short_hash(&format!("{:?}", SystemTime::now()))
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn iso_timestamps_parse_to_epoch_ms() {
        assert_eq!(iso_to_ms("1970-01-01T00:00:00Z"), Some(0.0));
        assert_eq!(iso_to_ms("2026-03-02T12:59:12.155Z"), Some(1772456352155.0));
        assert_eq!(iso_to_ms("not-a-date"), None);
    }

    #[test]
    fn claude_like_import_builds_pi_jsonl_and_history_reads_it() {
        let dir = temp_dir("claude");
        let project = dir.join("project");
        fs::create_dir_all(&project).unwrap();
        let src_dir = dir.join("src");
        fs::create_dir_all(&src_dir).unwrap();
        let src = src_dir.join("sess-1.jsonl");
        let lines = [
            json!({ "type": "user", "cwd": project.to_string_lossy(), "sessionId": "claude-1", "timestamp": "2026-03-02T12:59:12.155Z", "message": { "role": "user", "content": "你好，导入测试" } }),
            json!({ "type": "assistant", "timestamp": "2026-03-02T12:59:13.155Z", "message": { "role": "assistant", "content": [ { "type": "text", "text": "已收到" } ] } }),
        ]
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
        fs::write(&src, lines).unwrap();
        let parsed = parse_claude_like_file(&src, "claude", &project.to_string_lossy()).unwrap();
        assert_eq!(parsed.title, "你好，导入测试");
        assert_eq!(parsed.messages.len(), 2);
        let out = build_pi_jsonl(&parsed, &project.to_string_lossy(), "imp-claude-1");
        let target = dir.join("imported.jsonl");
        fs::write(&target, out).unwrap();
        let history =
            crate::history::read_session_history(&target.to_string_lossy(), None, None).unwrap();
        assert_eq!(history["total"], 2);
        assert_eq!(history["items"][0]["text"], "你好，导入测试");
        assert_eq!(history["items"][1]["blocks"][0]["text"], "已收到");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn records_report_import_statuses() {
        let dir = temp_dir("status");
        let catalog = ImportCatalog {
            version: 1,
            records: vec![ImportRecord {
                source: "codex".into(),
                source_session_id: "s1".into(),
                source_path: "C:\\x.jsonl".into(),
                fingerprint: "1:2".into(),
                project_id: "p1".into(),
                project_path: "C:\\work".into(),
                imported_session_id: "imp-codex-s1".into(),
                target_path: "C:\\out.jsonl".into(),
                title: "t".into(),
                updated_at: 1.0,
            }],
        };
        assert_eq!(
            import_state(find_record(&catalog, "p1", "codex", "s1", ""), "1:2"),
            "current"
        );
        assert_eq!(
            import_state(find_record(&catalog, "p1", "codex", "s1", ""), "1:3"),
            "outdated"
        );
        assert_eq!(
            import_state(find_record(&catalog, "p1", "codex", "s2", ""), "1:2"),
            "new"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn scans_and_imports_real_sources_smoke() {
        let state = temp_dir("real-sources");
        let project = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)
            .unwrap()
            .to_path_buf();
        let sources = [
            "codex",
            "claude",
            "qoder",
            "cursor",
            "opencode",
            "zcode",
            "workbuddy",
            "codebuddy",
            "kimi",
            "kimiwork",
            "minimax",
            "doubaowork",
            "pi-directory",
        ];
        for source in sources {
            let body = json!({ "source": source, "projectId": "p1", "projectPath": project.to_string_lossy(), "includeUnscoped": false });
            match scan(&state, &body) {
                Ok(value) => {
                    let total = value["total"].as_u64().unwrap_or(0);
                    let first = value["sessions"]
                        .as_array()
                        .and_then(|a| a.first())
                        .map(|s| {
                            format!(
                                "{} | {} | msgs={} | status={}",
                                s["title"].as_str().unwrap_or(""),
                                s["cwd"].as_str().unwrap_or(""),
                                s["messageCount"],
                                s["status"].as_str().unwrap_or("")
                            )
                        })
                        .unwrap_or_default();
                    eprintln!("[scan] {source}: total={total} {first}");
                    if total > 0 {
                        let list: Vec<String> = value["sessions"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .take(2)
                            .filter_map(|s| s["sourcePath"].as_str().map(str::to_owned))
                            .collect();
                        let import_body = json!({ "source": source, "projectId": "p1", "projectPath": project.to_string_lossy(), "sourcePaths": list });
                        match import(&state, &import_body) {
                            Ok(report) => {
                                eprintln!(
                                    "  [import] imported={} skipped={} failed={}",
                                    report["imported"], report["skipped"], report["failed"]
                                );
                                if let Some(results) = report["results"].as_array() {
                                    for r in results.iter().take(2) {
                                        let sid =
                                            r["importedSessionId"].as_str().unwrap_or_default();
                                        let target =
                                            state.join(IMPORT_DIR).join(format!("{sid}.jsonl"));
                                        match crate::history::read_session_history(
                                            &target.to_string_lossy(),
                                            None,
                                            None,
                                        ) {
                                            Ok(h) => eprintln!(
                                                "    [history] {sid} total={} items={}",
                                                h["total"],
                                                h["items"].as_array().map(|a| a.len()).unwrap_or(0)
                                            ),
                                            Err(e) => eprintln!("    [history ERROR] {sid}: {e}"),
                                        }
                                    }
                                }
                            }
                            Err(e) => eprintln!("  [import ERROR] {e}"),
                        }
                    }
                }
                Err(e) => eprintln!("[scan ERROR] {source}: {e}"),
            }
        }
        let real_cases = [
            ("codex", "C:\\Users\\14012\\Downloads"),
            ("codex", "d:\\project\\github\\script\\python"),
            ("claude", "C:\\Users\\14012\\pi-desktop-dev"),
            ("claude", "D:\\project\\github\\ds2api"),
            ("opencode", "D:\\project\\github\\ds2api"),
            (
                "codebuddy",
                "C:\\Users\\14012\\AppData\\Roaming\\dev.nsgo.pideckv2-chat",
            ),
            ("minimax", "C:\\Users\\14012\\pi-desktop-dev"),
            ("doubaowork", "C:\\Users\\14012"),
        ];
        for (source, project_path) in real_cases {
            let body = json!({ "source": source, "projectId": "p1", "projectPath": project_path, "includeUnscoped": false });
            match scan(&state, &body) {
                Ok(value) => {
                    let total = value["total"].as_u64().unwrap_or(0);
                    eprintln!("[case] {source} @ {project_path}: total={total}");
                    if let Some(first) = value["sessions"].as_array().and_then(|a| a.first()) {
                        eprintln!(
                            "  first: {} | {} | msgs={} | cwd={}",
                            first["title"].as_str().unwrap_or(""),
                            first["sessionId"].as_str().unwrap_or(""),
                            first["messageCount"],
                            first["cwd"].as_str().unwrap_or("")
                        );
                        let list: Vec<String> = value["sessions"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .take(1)
                            .filter_map(|s| s["sourcePath"].as_str().map(str::to_owned))
                            .collect();
                        let import_body = json!({ "source": source, "projectId": "p1", "projectPath": project_path, "sourcePaths": list });
                        match import(&state, &import_body) {
                            Ok(report) => {
                                eprintln!(
                                    "  [import case] imported={} failed={}",
                                    report["imported"], report["failed"]
                                );
                                if let Some(r) =
                                    report["results"].as_array().and_then(|a| a.first())
                                {
                                    let sid = r["importedSessionId"].as_str().unwrap_or_default();
                                    let target =
                                        state.join(IMPORT_DIR).join(format!("{sid}.jsonl"));
                                    match crate::history::read_session_history(
                                        &target.to_string_lossy(),
                                        None,
                                        None,
                                    ) {
                                        Ok(h) => eprintln!(
                                            "    [history case] {sid} total={} items={} firstKind={}",
                                            h["total"],
                                            h["items"].as_array().map(|a| a.len()).unwrap_or(0),
                                            h["items"][0]["kind"]
                                        ),
                                        Err(e) => eprintln!("    [history case ERROR] {sid}: {e}"),
                                    }
                                }
                            }
                            Err(e) => eprintln!("  [import case ERROR] {e}"),
                        }
                    }
                }
                Err(e) => eprintln!("[case ERROR] {source} @ {project_path}: {e}"),
            }
        }
        let chat = json!({ "source": "doubaowork", "projectId": "chat", "projectPath": project.to_string_lossy(), "includeUnscoped": true });
        match scan(&state, &chat) {
            Ok(value) => {
                let total = value["total"].as_u64().unwrap_or(0);
                eprintln!("[scan chat] doubaowork total={total}");
                let list: Vec<String> = value["sessions"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .take(2)
                    .filter_map(|s| s["sourcePath"].as_str().map(str::to_owned))
                    .collect();
                let import_body = json!({ "source": "doubaowork", "projectId": "chat", "projectPath": project.to_string_lossy(), "includeUnscoped": true, "sourcePaths": list });
                match import(&state, &import_body) {
                    Ok(report) => {
                        eprintln!(
                            "  [import chat] imported={} skipped={} failed={}",
                            report["imported"], report["skipped"], report["failed"]
                        );
                        for r in report["results"]
                            .as_array()
                            .map(|a| a.as_slice())
                            .unwrap_or(&[])
                            .iter()
                            .take(2)
                        {
                            let sid = r["importedSessionId"].as_str().unwrap_or_default();
                            let target = state.join(IMPORT_DIR).join(format!("{sid}.jsonl"));
                            match crate::history::read_session_history(
                                &target.to_string_lossy(),
                                None,
                                None,
                            ) {
                                Ok(h) => eprintln!(
                                    "    [history chat] {sid} title={} total={} items={}",
                                    h["items"][0]["text"],
                                    h["total"],
                                    h["items"].as_array().map(|a| a.len()).unwrap_or(0)
                                ),
                                Err(e) => eprintln!("    [history chat ERROR] {sid}: {e}"),
                            }
                        }
                    }
                    Err(e) => eprintln!("  [import chat ERROR] {e}"),
                }
            }
            Err(e) => eprintln!("[scan chat ERROR] {e}"),
        }
        let pi_dir = json!({ "source": "pi-directory", "projectId": "p1", "projectPath": std::env::var("USERPROFILE").unwrap_or_default(), "includeUnscoped": false });
        if let Ok(value) = scan(&state, &pi_dir) {
            eprintln!("[scan userprofile] pi-directory total={}", value["total"]);
        }
        let _ = fs::remove_dir_all(&state);
    }
}
