//! 原生 ACP 客户端：登记工具 → stdio JSON-RPC → 流式会话事件 → NSH 归档与目录。
//!
//! 结构与旧版 `AcpAgentManager` 同源但收口为 NSH 工作台需要的核心闭环：
//! initialize → session/new（或 session/load 恢复）→ session/prompt 流式更新 →
//! 审批代答 → 回合结算归档。进程即会话，切换会话时关闭旧进程。

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::settings::{self, AcpToolConfig};

const MAX_EVENT_BUFFER: usize = 4000;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(90);
const PROMPT_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const ACP_PROTOCOL_VERSION: u64 = 1;
const REGISTRY_FILE: &str = "nsh-acp-sessions.json";
const ARCHIVE_DIR: &str = "acp-sessions";

static ENGINE: OnceLock<Mutex<Option<Arc<AcpEngine>>>> = OnceLock::new();
static NEXT_ENGINE_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_RID: AtomicU64 = AtomicU64::new(1);
static NEXT_PERMISSION_ID: AtomicU64 = AtomicU64::new(1);
static PENDING_PERMISSIONS: OnceLock<Mutex<HashMap<String, PendingPermission>>> = OnceLock::new();

struct PendingPermission {
    request_id: Value,
    title: String,
    options: Vec<Value>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    shared: Arc<Mutex<AcpShared>>,
}

fn pending_permissions() -> &'static Mutex<HashMap<String, PendingPermission>> {
    PENDING_PERMISSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn clear_pending_permissions(stdin: &Arc<Mutex<Option<ChildStdin>>>) {
    pending_permissions().lock().unwrap().retain(|_, item| !Arc::ptr_eq(&item.stdin, stdin));
}

fn reject_pending_permissions(stdin: &Arc<Mutex<Option<ChildStdin>>>) {
    let keys: Vec<String> = pending_permissions()
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, item)| Arc::ptr_eq(&item.stdin, stdin))
        .map(|(key, _)| key.clone())
        .collect();
    for key in keys {
        let pending = pending_permissions().lock().unwrap().remove(&key);
        let Some(pending) = pending else { continue };
        let option_id = choose_permission_option(&pending.options, "read-only").or_else(|| {
            pending
                .options
                .iter()
                .find_map(|opt| opt.get("optionId").and_then(Value::as_str).map(str::to_owned))
        });
        if let Some(option_id) = option_id {
            let _ = write_line(
                &pending.stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": pending.request_id,
                    "result": { "outcome": { "outcome": "selected", "optionId": option_id } }
                }),
            );
            if let Ok(mut shared) = pending.shared.lock() {
                shared.push(json!({
                    "kind": "permission_resolved",
                    "id": key,
                    "optionId": option_id,
                }));
            }
        }
    }
}

fn engine_slot() -> &'static Mutex<Option<Arc<AcpEngine>>> {
    ENGINE.get_or_init(|| Mutex::new(None))
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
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

// ---------------------------------------------------------------------------
// 目录与归档
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionMeta {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub created_at: f64,
    pub updated_at: f64,
    pub tool_id: String,
    pub tool_name: String,
    pub acp_session_id: String,
    pub archive_path: String,
    #[serde(default)]
    pub model: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistryFile {
    #[serde(default)]
    sessions: Vec<AcpSessionMeta>,
}

fn registry_path(state_dir: &Path) -> PathBuf {
    state_dir.join(REGISTRY_FILE)
}

fn registry_load(state_dir: &Path) -> RegistryFile {
    std::fs::read_to_string(registry_path(state_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<RegistryFile>(&raw).ok())
        .unwrap_or_default()
}

fn registry_save(state_dir: &Path, registry: &RegistryFile) -> Result<(), String> {
    std::fs::create_dir_all(state_dir).map_err(|e| format!("创建 ACP 目录失败: {e}"))?;
    let tmp = state_dir.join(format!("{REGISTRY_FILE}.{}.tmp", std::process::id()));
    let raw = serde_json::to_string_pretty(registry).map_err(|e| format!("序列化 ACP 会话目录失败: {e}"))?;
    std::fs::write(&tmp, raw).map_err(|e| format!("写入 ACP 会话目录失败: {e}"))?;
    let target = registry_path(state_dir);
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    std::fs::rename(&tmp, &target).map_err(|e| format!("保存 ACP 会话目录失败: {e}"))?;
    Ok(())
}

pub fn archive_dir(state_dir: &Path) -> PathBuf {
    state_dir.join(ARCHIVE_DIR)
}

fn archive_path_for(state_dir: &Path, session_id: &str) -> PathBuf {
    let safe: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    archive_dir(state_dir).join(format!("{safe}.json"))
}

pub fn registry_sessions(state_dir: &Path) -> Vec<AcpSessionMeta> {
    registry_load(state_dir).sessions
}

pub fn archive_is_within_state(state_dir: &Path, archive_path: &str) -> bool {
    let target = Path::new(archive_path);
    let root = archive_dir(state_dir);
    match (target.canonicalize(), root.canonicalize()) {
        (Ok(a), Ok(b)) => a.starts_with(&b),
        _ => false,
    }
}

fn upsert_registry(state_dir: &Path, meta: AcpSessionMeta) {
    let mut registry = registry_load(state_dir);
    if let Some(existing) = registry.sessions.iter_mut().find(|item| item.id == meta.id) {
        *existing = meta;
    } else {
        registry.sessions.push(meta);
    }
    let _ = registry_save(state_dir, &registry);
}

/// 把当前归档消息写盘并登记到 NSH ACP 会话目录。
fn persist_archive(engine: &AcpEngine, shared: &AcpShared) -> Result<(), String> {
    let session_id = shared.session_id.clone().unwrap_or_default();
    if session_id.is_empty() || shared.messages.is_empty() {
        return Ok(());
    }
    let dir = archive_dir(&engine.state_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 ACP 归档目录失败: {e}"))?;
    let path = archive_path_for(&engine.state_dir, &session_id);
    let title = archive_title(shared);
    let updated_at = now_ms();
    let payload = json!({
        "version": 1,
        "pideckSessionId": session_id,
        "acpSessionId": shared.acp_session_id,
        "toolId": engine.tool.id,
        "toolName": engine.tool.name,
        "projectId": engine.project_id,
        "cwd": engine.cwd,
        "title": title,
        "createdAt": shared.created_at,
        "updatedAt": updated_at,
        "messages": shared.messages,
    });
    let tmp = dir.join(format!("{session_id}.{}.tmp", std::process::id()));
    std::fs::write(&tmp, serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_owned()))
        .map_err(|e| format!("写入 ACP 归档失败: {e}"))?;
    if path.exists() {
        let _ = std::fs::remove_file(&path);
    }
    std::fs::rename(&tmp, &path).map_err(|e| format!("保存 ACP 归档失败: {e}"))?;
    upsert_registry(
        &engine.state_dir,
        AcpSessionMeta {
            id: session_id,
            project_id: engine.project_id.clone(),
            title,
            created_at: shared.created_at,
            updated_at,
            tool_id: engine.tool.id.clone(),
            tool_name: engine.tool.name.clone(),
            acp_session_id: shared.acp_session_id.clone(),
            archive_path: path.to_string_lossy().into_owned(),
            model: shared
                .model
                .as_ref()
                .and_then(|m| m.get("name").or_else(|| m.get("id")))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
        },
    );
    Ok(())
}

fn archive_title(shared: &AcpShared) -> String {
    if let Some(title) = shared.title.as_deref().filter(|t| !t.trim().is_empty()) {
        return title.to_owned();
    }
    shared
        .messages
        .iter()
        .find(|m| m.get("role").and_then(Value::as_str) == Some("user"))
        .and_then(|m| m.get("text").and_then(Value::as_str))
        .map(compact_title)
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "新 ACP 会话".to_owned())
}

fn load_archive_meta(path: &str) -> Option<Value> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<Value>(&raw).ok()
}

// ---------------------------------------------------------------------------
// 进程命令
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn quote_cmd_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_owned();
    }
    if arg.contains(' ') || arg.contains('\t') || arg.contains('"') || arg.contains('&') || arg.contains('|') || arg.contains('<') || arg.contains('>') || arg.contains('^') {
        let escaped = arg.replace('"', "\\\"");
        format!("\"{escaped}\"")
    } else {
        arg.to_owned()
    }
}

fn build_process(tool: &AcpToolConfig, cwd: &Path) -> Result<Command, String> {
    let resolved = settings::resolve_executable(&tool.command);
    let mut cmd = {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            if let Some(path) = resolved.as_ref() {
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(str::to_ascii_lowercase)
                    .unwrap_or_default();
                if ext == "cmd" || ext == "bat" {
                    let mut line = quote_cmd_arg(&path.to_string_lossy());
                    for arg in &tool.args {
                        line.push(' ');
                        line.push_str(&quote_cmd_arg(arg));
                    }
                    let mut c = Command::new("cmd");
                    c.arg("/D").arg("/S").arg("/C");
                    c.raw_arg(line);
                    c
                } else {
                    let mut c = Command::new(path);
                    c.args(&tool.args);
                    c
                }
            } else {
                let mut c = Command::new(&tool.command);
                c.args(&tool.args);
                c
            }
        }
        #[cfg(not(windows))]
        {
            let program = resolved
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| tool.command.clone());
            let mut c = Command::new(program);
            c.args(&tool.args);
            c
        }
    };
    cmd.current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1");
    for (key, value) in &tool.env {
        if !key.trim().is_empty() {
            cmd.env(key.trim(), value);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    Ok(cmd)
}

// ---------------------------------------------------------------------------
// 引擎
// ---------------------------------------------------------------------------

struct AcpShared {
    cursor: u64,
    events: VecDeque<Value>,
    status: String,
    streaming: bool,
    error: Option<String>,
    session_id: Option<String>,
    acp_session_id: String,
    archive_path: String,
    model: Option<Value>,
    updated_at: f64,
    messages: Vec<Value>,
    turn_blocks: Vec<Value>,
    assistant_id: String,
    title: Option<String>,
    created_at: f64,
}

impl AcpShared {
    fn new() -> Self {
        Self {
            cursor: 0,
            events: VecDeque::new(),
            status: "starting".to_owned(),
            streaming: false,
            error: None,
            session_id: None,
            acp_session_id: String::new(),
            archive_path: String::new(),
            model: None,
            updated_at: now_ms(),
            messages: Vec::new(),
            turn_blocks: Vec::new(),
            assistant_id: String::new(),
            title: None,
            created_at: now_ms(),
        }
    }

    fn push(&mut self, event: Value) {
        match event.get("kind").and_then(Value::as_str) {
            Some("agent_start") | Some("assistant_start") => {
                self.streaming = true;
                self.status = "streaming".to_owned();
                self.error = None;
            }
            Some("settled") => {
                self.streaming = false;
                self.status = "ready".to_owned();
            }
            _ => {}
        }
        self.cursor += 1;
        self.events.push_back(event);
        while self.events.len() > MAX_EVENT_BUFFER {
            self.events.pop_front();
        }
        self.updated_at = now_ms();
    }

    fn to_json(&self) -> Value {
        json!({
            "status": self.status,
            "streaming": self.streaming,
            "error": self.error,
            "sessionFile": Value::Null,
            "sessionId": self.session_id,
            "model": self.model,
            "thinkingLevel": Value::Null,
            "retry": Value::Null,
            "updatedAt": self.updated_at,
        })
    }
}

struct AcpEngine {
    id: u64,
    project_id: String,
    cwd: String,
    session_key: String,
    tool: AcpToolConfig,
    state_dir: PathBuf,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    child: Mutex<Child>,
    pending: Arc<Mutex<HashMap<u64, Sender<Value>>>>,
    shared: Arc<Mutex<AcpShared>>,
    closed: Arc<AtomicBool>,
    models: Mutex<Vec<Value>>,
    capabilities: Mutex<Value>,
}

impl AcpEngine {
    fn alive(&self) -> bool {
        let mut child = self.child.lock().unwrap();
        matches!(child.try_wait(), Ok(None))
    }

    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = NEXT_RID.fetch_add(1, Ordering::Relaxed);
        let payload = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let (tx, rx) = mpsc::channel::<Value>();
        self.pending.lock().unwrap().insert(id, tx);
        if let Err(err) = write_line(&self.stdin, &payload) {
            self.pending.lock().unwrap().remove(&id);
            return Err(err);
        }
        match rx.recv_timeout(timeout) {
            Ok(response) => {
                if let Some(error) = response.get("error") {
                    let message = error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("未知 ACP 错误")
                        .to_owned();
                    let code = error.get("code").and_then(Value::as_i64).unwrap_or(0);
                    Err(format!("{method} 失败（{code}）：{message}"))
                } else {
                    Ok(response.get("result").cloned().unwrap_or(Value::Null))
                }
            }
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(format!("{method} 响应超时"))
            }
        }
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        write_line(&self.stdin, &json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    fn state_json(&self) -> Value {
        self.shared.lock().unwrap().to_json()
    }

    fn stop(&self) {
        self.closed.store(true, Ordering::SeqCst);
        {
            let shared = self.shared.lock().unwrap();
            if !shared.turn_blocks.is_empty() || !shared.messages.is_empty() {
                let _ = persist_archive(self, &shared);
            }
        }
        clear_pending_permissions(&self.stdin);
        let mut stdin_guard = self.stdin.lock().unwrap();
        stdin_guard.take();
        drop(stdin_guard);
        {
            let mut s = self.shared.lock().unwrap();
            if s.status != "error" {
                s.status = "stopped".to_owned();
            }
            s.streaming = false;
        }
        let mut child = self.child.lock().unwrap();
        let deadline = Instant::now() + Duration::from_millis(800);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(40)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
            }
        }
    }
}

fn write_line(stdin: &Arc<Mutex<Option<ChildStdin>>>, value: &Value) -> Result<(), String> {
    let mut line = serde_json::to_string(value).map_err(|e| format!("序列化 ACP 消息失败: {e}"))?;
    line.push('\n');
    let mut guard = stdin.lock().unwrap();
    let Some(handle) = guard.as_mut() else {
        return Err("ACP 进程已关闭".to_owned());
    };
    handle.write_all(line.as_bytes()).map_err(|e| format!("写入 ACP stdin 失败: {e}"))?;
    handle.flush().map_err(|e| format!("刷新 ACP stdin 失败: {e}"))?;
    Ok(())
}

fn tool_content_text(content: &Value) -> String {
    match content {
        Value::Array(items) => items
            .iter()
            .filter_map(|item| {
                let wrapper = item;
                let inner = if wrapper.get("type").and_then(Value::as_str) == Some("content") {
                    wrapper.get("content").unwrap_or(&Value::Null)
                } else {
                    wrapper
                };
                match inner.get("type").and_then(Value::as_str) {
                    Some("text") => inner.get("text").and_then(Value::as_str).map(str::to_owned),
                    Some("diff") => inner.get("path").and_then(Value::as_str).map(|p| format!("[diff] {p}")),
                    Some("terminal") => inner.get("terminalId").and_then(Value::as_str).map(|t| format!("[terminal] {t}")),
                    _ => inner.get("text").and_then(Value::as_str).map(str::to_owned),
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::String(text) => text.clone(),
        other if other.is_object() => other
            .get("text")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| other.to_string()),
        _ => String::new(),
    }
}

fn tool_summary(name: &str, args: &Value) -> String {
    if let Some(obj) = args.as_object() {
        for key in ["command", "cmd", "path", "file_path", "filePath", "pattern", "query", "url", "title"] {
            if let Some(text) = obj.get(key).and_then(Value::as_str) {
                if !text.trim().is_empty() {
                    return truncate_chars(text.trim(), 86);
                }
            }
        }
    }
    truncate_chars(name, 86)
}

fn handle_tool_call(shared: &mut AcpShared, update: &Value) -> Option<String> {
    let id = update
        .get("toolCallId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?
        .to_owned();
    let title = update
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("tool")
        .to_owned();
    let kind = update.get("kind").and_then(Value::as_str).unwrap_or("other");
    let name = update
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| kind.to_owned());
    let args = update
        .get("rawInput")
        .filter(|v| !v.is_null())
        .cloned()
        .unwrap_or_else(|| json!({ "title": title }));
    let summary = tool_summary(&name, &args);
    let status = update.get("status").and_then(Value::as_str).unwrap_or("in_progress");
    let done = matches!(status, "completed" | "failed");
    let is_error = status == "failed";
    let result = update
        .get("rawOutput")
        .map(tool_content_text)
        .filter(|s| !s.is_empty())
        .or_else(|| update.get("content").map(tool_content_text).filter(|s| !s.is_empty()))
        .unwrap_or_default();
    let block = json!({
        "type": "tool",
        "id": id,
        "name": name,
        "args": args,
        "summary": summary,
        "done": done,
        "isError": is_error,
        "result": truncate_chars(&result, 4000),
        "durationMs": Value::Null,
    });
    if let Some(existing) = shared.turn_blocks.iter_mut().find(|b| b.get("type").and_then(Value::as_str) == Some("tool") && b.get("id").and_then(Value::as_str) == Some(id.as_str())) {
        *existing = block;
    } else {
        shared.turn_blocks.push(block);
    }
    Some(id)
}

fn handle_tool_update(shared: &mut AcpShared, update: &Value) -> Option<(String, Value)> {
    let id = update
        .get("toolCallId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?
        .to_owned();
    let status = update.get("status").and_then(Value::as_str);
    let result = update
        .get("rawOutput")
        .map(tool_content_text)
        .filter(|s| !s.is_empty())
        .or_else(|| update.get("content").map(tool_content_text).filter(|s| !s.is_empty()))
        .unwrap_or_default();
    let title_update = update
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let raw_input = update.get("rawInput").filter(|v| !v.is_null()).cloned();
    let mut tool_name = String::new();
    let mut summary = String::new();
    let mut done = false;
    let mut is_error = false;
    let mut preview = String::new();
    let mut event = Value::Null;
    let mut found = false;
    if let Some(block) = shared.turn_blocks.iter_mut().find(|b| b.get("type").and_then(Value::as_str) == Some("tool") && b.get("id").and_then(Value::as_str) == Some(id.as_str())) {
        found = true;
        if let Some(name) = title_update.as_ref() {
            block["name"] = json!(name);
        }
        if let Some(args) = raw_input.as_ref() {
            block["args"] = args.clone();
            block["summary"] = json!(tool_summary(block.get("name").and_then(Value::as_str).unwrap_or("tool"), args));
        }
        if !result.is_empty() {
            block["result"] = json!(truncate_chars(&result, 4000));
        }
        if let Some(status) = status {
            if matches!(status, "completed" | "failed") {
                block["done"] = json!(true);
                block["isError"] = json!(status == "failed");
            }
        }
        tool_name = block.get("name").and_then(Value::as_str).unwrap_or("tool").to_owned();
        summary = block.get("summary").and_then(Value::as_str).unwrap_or_default().to_owned();
        done = block.get("done").and_then(Value::as_bool).unwrap_or(false);
        is_error = block.get("isError").and_then(Value::as_bool).unwrap_or(false);
        preview = block.get("result").and_then(Value::as_str).unwrap_or_default().to_owned();
    }
    if !found {
        // 未先收到 tool_call 的补丁：补建一个工具块，避免只显示结束事件而丢失上下文。
        let name = title_update.unwrap_or_else(|| "tool".to_owned());
        let args = raw_input.unwrap_or_else(|| json!({}));
        let summary_value = tool_summary(&name, &args);
        let done_now = matches!(status, Some("completed") | Some("failed"));
        shared.turn_blocks.push(json!({
            "type": "tool",
            "id": id,
            "name": name,
            "args": args,
            "summary": summary_value,
            "done": done_now,
            "isError": status == Some("failed"),
            "result": truncate_chars(&result, 4000),
            "durationMs": Value::Null,
        }));
        tool_name = name;
        summary = summary_value;
        done = done_now;
        is_error = status == Some("failed");
        preview = truncate_chars(&result, 4000);
    }
    if done {
        event = json!({
            "kind": "tool_end",
            "toolCallId": id,
            "toolName": tool_name,
            "isError": is_error,
            "durationMs": Value::Null,
            "preview": truncate_chars(&preview, 4000),
        });
    } else if !preview.is_empty() || !summary.is_empty() {
        event = json!({
            "kind": "tool_update",
            "toolCallId": id,
            "preview": truncate_chars(&preview, 1200),
        });
    }
    Some((id, event))
}

fn handle_session_update(shared: &Arc<Mutex<AcpShared>>, params: &Value) {
    let Some(update) = params.get("update") else { return };
    let kind = update.get("sessionUpdate").and_then(Value::as_str).unwrap_or_default();
    let mut s = shared.lock().unwrap();
    // 握手 / session/load 重放阶段不进入实时回合；历史由 NSH 归档负责展示。
    if !s.streaming && s.events.iter().rev().take(4).all(|e| e.get("kind").and_then(Value::as_str) != Some("agent_start")) && s.status != "streaming" {
        return;
    }
    match kind {
        "agent_message_chunk" => {
            let text = update
                .get("content")
                .and_then(|c| c.get("text"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if text.is_empty() {
                return;
            }
            if let Some(last) = s.turn_blocks.last_mut() {
                if last.get("type").and_then(Value::as_str) == Some("text") {
                    let merged = format!("{}{}", last.get("text").and_then(Value::as_str).unwrap_or_default(), text);
                    last["text"] = json!(merged);
                    s.push(json!({ "kind": "text_delta", "delta": text }));
                    return;
                }
            }
            s.turn_blocks.push(json!({ "type": "text", "text": text }));
            s.push(json!({ "kind": "text_delta", "delta": text }));
        }
        "agent_thought_chunk" => {
            let text = update
                .get("content")
                .and_then(|c| c.get("text"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if text.is_empty() {
                return;
            }
            if let Some(last) = s.turn_blocks.last_mut() {
                if last.get("type").and_then(Value::as_str) == Some("thinking") {
                    let merged = format!("{}{}", last.get("text").and_then(Value::as_str).unwrap_or_default(), text);
                    last["text"] = json!(merged);
                    s.push(json!({ "kind": "thinking_delta", "delta": text }));
                    return;
                }
            }
            s.turn_blocks.push(json!({ "type": "thinking", "text": text }));
            s.push(json!({ "kind": "thinking_delta", "delta": text }));
        }
        "tool_call" => {
            if let Some(id) = handle_tool_call(&mut s, update) {
                let block = s
                    .turn_blocks
                    .iter()
                    .find(|b| b.get("type").and_then(Value::as_str) == Some("tool") && b.get("id").and_then(Value::as_str) == Some(id.as_str()))
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let event = json!({
                    "kind": "toolcall",
                    "id": id,
                    "name": block.get("name").cloned().unwrap_or(json!("tool")),
                    "args": block.get("args").cloned().unwrap_or(json!({})),
                    "summary": block.get("summary").cloned().unwrap_or(Value::Null),
                });
                s.push(event);
            }
        }
        "tool_call_update" => {
            if let Some((_, event)) = handle_tool_update(&mut s, update) {
                if !event.is_null() {
                    s.push(event);
                }
            }
        }
        "current_mode_update" => {
            if let Some(mode) = update.get("currentModeId").and_then(Value::as_str) {
                s.push(json!({ "kind": "notice", "tone": "muted", "text": format!("ACP 会话模式：{mode}") }));
            }
        }
        "config_option_update" => {}
        "available_commands_update" => {}
        _ => {}
    }
}

fn choose_permission_option(options: &[Value], level: &str) -> Option<String> {
    let kind_of = |opt: &Value| opt.get("kind").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
    let id_of = |opt: &Value| opt.get("optionId").and_then(Value::as_str).map(str::to_owned);
    if level == "read-only" {
        return options
            .iter()
            .find(|opt| kind_of(opt).contains("reject"))
            .and_then(id_of)
            .or_else(|| options.last().and_then(id_of));
    }
    let wanted: &[&str] = if level == "bypass" { &["allow_always", "allow_once"] } else { &["allow_once", "allow_always"] };
    for want in wanted {
        if let Some(found) = options
            .iter()
            .find(|opt| kind_of(opt).replace('-', "_") == *want || kind_of(opt).contains(want))
            .and_then(id_of)
        {
            return Some(found);
        }
    }
    options
        .iter()
        .find(|opt| {
            let kind = kind_of(opt);
            kind.contains("allow") || kind.contains("approve")
        })
        .and_then(id_of)
        .or_else(|| options.first().and_then(id_of))
}

fn handle_agent_request(engine_tool: &AcpToolConfig, shared: &Arc<Mutex<AcpShared>>, stdin: &Arc<Mutex<Option<ChildStdin>>>, message: &Value) {
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    let method = message.get("method").and_then(Value::as_str).unwrap_or_default();
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    match method {
        "session/request_permission" => {
            let options = params.get("options").and_then(Value::as_array).cloned().unwrap_or_default();
            let level = engine_tool.permission_level.as_str();
            if level != "bypass" && level != "read-only" {
                if options.is_empty() {
                    let _ = write_line(
                        stdin,
                        &json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32603, "message": "no permission option available" }
                        }),
                    );
                    return;
                }
                let title = params
                    .get("toolCall")
                    .and_then(|t| t.get("title"))
                    .and_then(Value::as_str)
                    .unwrap_or("工具调用")
                    .to_owned();
                let internal_id = format!("perm-{}", NEXT_PERMISSION_ID.fetch_add(1, Ordering::Relaxed));
                let public_options: Vec<Value> = options
                    .iter()
                    .map(|opt| {
                        json!({
                            "optionId": opt.get("optionId").cloned().unwrap_or(Value::Null),
                            "name": opt.get("name").cloned().unwrap_or(Value::Null),
                            "kind": opt.get("kind").cloned().unwrap_or(Value::Null),
                        })
                    })
                    .collect();
                pending_permissions().lock().unwrap().insert(
                    internal_id.clone(),
                    PendingPermission {
                        request_id: id.clone(),
                        title: title.clone(),
                        options: options.clone(),
                        stdin: stdin.clone(),
                        shared: shared.clone(),
                    },
                );
                let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
                shared.lock().unwrap().push(json!({
                    "kind": "permission_request",
                    "id": internal_id,
                    "title": title,
                    "toolCall": tool_call,
                    "options": public_options,
                }));
                return;
            }
            let chosen = choose_permission_option(&options, level);
            if let Some(option_id) = chosen {
                let _ = write_line(
                    stdin,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "outcome": { "outcome": "selected", "optionId": option_id } }
                    }),
                );
                if engine_tool.permission_level == "read-only" {
                    let title = params
                        .get("toolCall")
                        .and_then(|t| t.get("title"))
                        .and_then(Value::as_str)
                        .unwrap_or("工具调用");
                    shared
                        .lock()
                        .unwrap()
                        .push(json!({ "kind": "notice", "tone": "warning", "text": format!("只读模式已拒绝：{title}") }));
                }
            } else {
                let _ = write_line(
                    stdin,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32603, "message": "no permission option available" }
                    }),
                );
            }
        }
        "fs/read_text_file" | "fs/write_text_file" => {
            let _ = write_line(
                stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": "PiDeck NSH 未声明 fs 能力，请使用 agent 自带文件工具" }
                }),
            );
        }
        _ => {
            let _ = write_line(
                stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("Unsupported client method: {method}") }
                }),
            );
        }
    }
}

fn spawn_reader(
    engine_tool: AcpToolConfig,
    stdout: std::process::ChildStdout,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    pending: Arc<Mutex<HashMap<u64, Sender<Value>>>>,
    shared: Arc<Mutex<AcpShared>>,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
    closed: Arc<AtomicBool>,
) {
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let line = line.trim_end_matches('\r').trim();
            if line.is_empty() {
                continue;
            }
            let Ok(message) = serde_json::from_str::<Value>(line) else { continue };
            let has_method = message.get("method").and_then(Value::as_str).is_some();
            if has_method {
                if message.get("id").is_some() {
                    handle_agent_request(&engine_tool, &shared, &stdin, &message);
                } else {
                    let method = message.get("method").and_then(Value::as_str).unwrap_or_default();
                    if method == "session/update" {
                        handle_session_update(&shared, message.get("params").unwrap_or(&Value::Null));
                    }
                }
                continue;
            }
            if let Some(id) = message.get("id").and_then(Value::as_u64) {
                if let Some(tx) = pending.lock().unwrap().remove(&id) {
                    let _ = tx.send(message);
                }
            }
        }
        clear_pending_permissions(&stdin);
        if !closed.load(Ordering::SeqCst) {
            let tail = stderr_tail_text(&stderr_tail);
            let mut s = shared.lock().unwrap();
            s.streaming = false;
            if s.status != "stopped" && s.status != "error" {
                s.status = "error".to_owned();
                let text = if tail.trim().is_empty() {
                    "ACP 进程已意外退出".to_owned()
                } else {
                    format!("ACP 进程已退出：{tail}")
                };
                s.error = Some(text.clone());
                s.push(json!({ "kind": "notice", "tone": "danger", "text": text }));
                s.push(json!({ "kind": "settled", "aborted": false }));
            }
        }
    });
}

fn stderr_tail_text(tail: &Arc<Mutex<VecDeque<String>>>) -> String {
    let lines = tail.lock().unwrap();
    lines.iter().rev().take(8).rev().cloned().collect::<Vec<_>>().join("\n")
}

fn new_session_id() -> String {
    let millis = now_ms() as u64;
    let mut value = millis;
    let mut encoded = String::new();
    let alphabet = b"0123456789abcdefghijklmnopqrstuvwxyz";
    while value > 0 {
        encoded.insert(0, alphabet[(value % 36) as usize] as char);
        value /= 36;
    }
    let suffix = NEXT_RID.fetch_add(1, Ordering::Relaxed) % 1296;
    format!("acp-{encoded}-{:02x}", suffix)
}

// ---------------------------------------------------------------------------
// 打开 / 关闭 / 会话操作
// ---------------------------------------------------------------------------

fn shutdown_current() {
    let taken = engine_slot().lock().unwrap().take();
    if let Some(engine) = taken {
        engine.stop();
    }
}

fn key_of(session_id: Option<&str>) -> String {
    session_id.unwrap_or("").trim().to_lowercase()
}

fn find_tool(state_dir: &Path, tool_id: &str) -> Result<AcpToolConfig, String> {
    let settings = settings::load(state_dir);
    if !settings.acp_enabled {
        return Err("ACP 已在设置中关闭".to_owned());
    }
    settings
        .acp_tools
        .into_iter()
        .find(|tool| tool.id == tool_id)
        .ok_or_else(|| format!("未找到 ACP 工具：{tool_id}"))
        .and_then(|tool| {
            if !tool.enabled {
                Err(format!("ACP 工具「{}」已停用", tool.name))
            } else if tool.protocol == "codex-app-server" {
                Err(format!("「{}」使用 codex-app-server 原生协议，当前 NSH 版本仅支持标准 ACP 工具", tool.name))
            } else {
                Ok(tool)
            }
        })
}

fn extract_models(session_result: &Value, tool_name: &str) -> Vec<Value> {
    let mut models = Vec::new();
    if let Some(list) = session_result
        .get("models")
        .and_then(|m| m.get("availableModels"))
        .and_then(Value::as_array)
    {
        for item in list {
            let id = item
                .get("modelId")
                .or_else(|| item.get("id"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let name = item.get("name").and_then(Value::as_str).unwrap_or(id);
            models.push(json!({
                "provider": tool_name,
                "id": id,
                "name": name,
                "reasoning": false,
            }));
        }
    }
    if models.is_empty() {
        if let Some(options) = session_result.get("configOptions").and_then(Value::as_array) {
            for option in options {
                let id = option.get("id").and_then(Value::as_str).unwrap_or_default();
                if id != "model" {
                    continue;
                }
                let mut push_values = |values: &[Value]| {
                    for item in values {
                        if let Some(inner) = item.get("options").and_then(Value::as_array) {
                            for v in inner {
                                let value = v.get("value").and_then(Value::as_str).unwrap_or_default();
                                if value.is_empty() {
                                    continue;
                                }
                                let name = v.get("name").and_then(Value::as_str).unwrap_or(value);
                                models.push(json!({ "provider": tool_name, "id": value, "name": name, "reasoning": false }));
                            }
                        } else {
                            let value = item.get("value").and_then(Value::as_str).unwrap_or_default();
                            if value.is_empty() {
                                continue;
                            }
                            let name = item.get("name").and_then(Value::as_str).unwrap_or(value);
                            models.push(json!({ "provider": tool_name, "id": value, "name": name, "reasoning": false }));
                        }
                    }
                };
                if let Some(values) = option.get("options").and_then(Value::as_array) {
                    push_values(values);
                }
            }
        }
    }
    models
}

fn spawn_engine(
    project_id: &str,
    cwd: &str,
    tool: AcpToolConfig,
    resume: Option<AcpSessionMeta>,
    state_dir: &Path,
) -> Result<Arc<AcpEngine>, String> {
    let cwd_path = Path::new(cwd);
    if !cwd_path.is_dir() {
        return Err(format!("项目目录不存在：{cwd}"));
    }
    let mut cmd = build_process(&tool, cwd_path)?;
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 ACP 工具「{}」（{}）：{e}", tool.name, tool.command))?;
    let stdin_raw = child.stdin.take().ok_or_else(|| "无法连接 ACP stdin".to_owned())?;
    let stdout = child.stdout.take().ok_or_else(|| "无法连接 ACP stdout".to_owned())?;
    let stderr = child.stderr.take().ok_or_else(|| "无法连接 ACP stderr".to_owned())?;

    let stdin = Arc::new(Mutex::new(Some(stdin_raw)));
    let pending: Arc<Mutex<HashMap<u64, Sender<Value>>>> = Arc::new(Mutex::new(HashMap::new()));
    let shared = Arc::new(Mutex::new(AcpShared::new()));
    let closed = Arc::new(AtomicBool::new(false));
    let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));

    if let Some(meta) = resume.as_ref() {
        let mut s = shared.lock().unwrap();
        s.session_id = Some(meta.id.clone());
        s.acp_session_id = meta.acp_session_id.clone();
        s.archive_path = meta.archive_path.clone();
        s.title = Some(meta.title.clone());
        s.created_at = meta.created_at;
    } else {
        let mut s = shared.lock().unwrap();
        s.session_id = Some(new_session_id());
        s.created_at = now_ms();
        s.archive_path = String::new();
    }

    spawn_reader(tool.clone(), stdout, stdin.clone(), pending.clone(), shared.clone(), stderr_tail.clone(), closed.clone());
    {
        let stderr_tail = stderr_tail.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let line = line.trim().to_owned();
                if line.is_empty() {
                    continue;
                }
                let mut tail = stderr_tail.lock().unwrap();
                tail.push_back(line);
                while tail.len() > 30 {
                    tail.pop_front();
                }
            }
        });
    }

    let engine = Arc::new(AcpEngine {
        id: NEXT_ENGINE_ID.fetch_add(1, Ordering::Relaxed),
        project_id: project_id.to_owned(),
        cwd: cwd.to_owned(),
        session_key: key_of(resume.as_ref().map(|m| m.id.as_str())),
        tool: tool.clone(),
        state_dir: state_dir.to_path_buf(),
        stdin,
        child: Mutex::new(child),
        pending,
        shared: shared.clone(),
        closed,
        models: Mutex::new(Vec::new()),
        capabilities: Mutex::new(Value::Null),
    });

    // 握手：initialize → session/new | session/load
    let init = engine
        .request(
            "initialize",
            json!({
                "protocolVersion": ACP_PROTOCOL_VERSION,
                "clientCapabilities": {
                    "fs": { "readTextFile": false, "writeTextFile": false },
                    "terminal": false
                },
                "clientInfo": { "name": "PiDeck", "version": "0.1.0" }
            }),
            HANDSHAKE_TIMEOUT,
        )
        .map_err(|err| {
            let tail = stderr_tail_text(&stderr_tail);
            engine.stop();
            let suffix = if tail.trim().is_empty() { String::new() } else { format!("\n{tail}") };
            format!("ACP 握手失败：{err}{suffix}")
        })?;
    let protocol = init.get("protocolVersion").and_then(Value::as_u64).unwrap_or(0);
    if protocol != ACP_PROTOCOL_VERSION {
        engine.stop();
        return Err(format!("不支持的 ACP 协议版本：{protocol}"));
    }
    let caps = init.get("agentCapabilities").cloned().unwrap_or_else(|| json!({}));
    let load_supported = caps.get("loadSession").and_then(Value::as_bool).unwrap_or(false);

    let mut resumed = false;
    let mut setup_result = Value::Null;
    let mut fallback_notice = false;
    if let Some(meta) = resume.as_ref() {
        // 无论 session/load 是否受支持，先把本地归档消息载入内存：
        // 恢复成功后继续追加，回退到新会话时也不会丢掉旧归档内容。
        if let Some(payload) = load_archive_meta(&meta.archive_path) {
            let messages = payload.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
            shared.lock().unwrap().messages = messages;
        }
        if load_supported {
            match engine.request(
                "session/load",
                json!({ "sessionId": meta.acp_session_id, "cwd": cwd, "mcpServers": [] }),
                HANDSHAKE_TIMEOUT,
            ) {
                Ok(result) => {
                    resumed = true;
                    setup_result = result;
                    // 归档里保存的会话消息继续作为展示历史；load 重放通知在握手阶段被忽略。
                }
                Err(_) => {
                    fallback_notice = true;
                }
            }
        } else {
            fallback_notice = true;
        }
    }
    if !resumed {
        let result = engine
            .request(
                "session/new",
                json!({ "cwd": cwd, "mcpServers": [] }),
                HANDSHAKE_TIMEOUT,
            )
            .map_err(|err| {
                engine.stop();
                format!("ACP 创建会话失败：{err}")
            })?;
        let new_acp_id = result
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                engine.stop();
                "ACP session/new 未返回 sessionId".to_owned()
            })?
            .to_owned();
        setup_result = result;
        let mut s = shared.lock().unwrap();
        s.acp_session_id = new_acp_id;
        if let Some(meta) = resume.as_ref() {
            s.archive_path = meta.archive_path.clone();
        }
    }

    let models = extract_models(&setup_result, &tool.name);
    {
        let mut s = shared.lock().unwrap();
        s.status = "ready".to_owned();
        s.updated_at = now_ms();
        if let Some(first) = models.first() {
            s.model = Some(first.clone());
        }
        s.archive_path = archive_path_for(state_dir, s.session_id.as_deref().unwrap_or_default())
            .to_string_lossy()
            .into_owned();
        if fallback_notice {
            s.push(json!({
                "kind": "notice",
                "tone": "warning",
                "text": "当前 ACP 工具不支持恢复原会话，已开启新的 ACP 会话（本地归档仍保留）"
            }));
        }
    }

    *engine.capabilities.lock().unwrap() = caps;
    *engine.models.lock().unwrap() = models;
    Ok(engine)
}

fn load_resume_meta(state_dir: &Path, session_id: &str) -> Result<AcpSessionMeta, String> {
    registry_sessions(state_dir)
        .into_iter()
        .find(|meta| meta.id == session_id)
        .ok_or_else(|| format!("未找到 ACP 会话：{session_id}"))
}

/// 打开（或复用）一个 ACP 会话。返回结构与 pi 的 chat.open 对齐。
pub fn open(body: &Value) -> Result<Value, String> {
    let cwd = body.get("cwd").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
    let project_id = body.get("projectId").and_then(Value::as_str).unwrap_or_default().to_owned();
    if cwd.is_empty() {
        return Err("缺少项目工作目录".to_owned());
    }
    let state_dir = crate::paths::nsh_state_dir();
    let session_id = body
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let wanted_key = key_of(session_id.as_deref());

    {
        let guard = engine_slot().lock().unwrap();
        if let Some(engine) = guard.as_ref() {
            if engine.alive() && engine.cwd.eq_ignore_ascii_case(&cwd) && engine.project_id == project_id && engine.session_key == wanted_key {
                let shared = engine.shared.lock().unwrap();
                return Ok(json!({
                    "reused": true,
                    "backend": "acp",
                    "engineId": engine.id,
                    "cursor": shared.cursor,
                    "events": [],
                    "state": shared.to_json(),
                    "models": engine.models.lock().unwrap().clone(),
                }));
            }
        }
    }

    let settings_file = settings::load(&state_dir);
    let resume = match session_id.as_deref() {
        Some(id) => Some(load_resume_meta(&state_dir, id)?),
        None => None,
    };
    let tool_id = if let Some(meta) = resume.as_ref() {
        if !meta.tool_id.is_empty() {
            meta.tool_id.clone()
        } else {
            body.get("acpToolId").and_then(Value::as_str).unwrap_or_default().to_owned()
        }
    } else {
        body.get("acpToolId")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| settings_file.default_acp_tool_id.clone())
    };
    if tool_id.trim().is_empty() {
        return Err("还没有配置默认 ACP 工具，请到设置 → ACP 工具添加并设为默认".to_owned());
    }
    let tool = find_tool(&state_dir, &tool_id)?;

    shutdown_current();
    let engine = spawn_engine(&project_id, &cwd, tool, resume, &state_dir)?;
    let (cursor, state) = {
        let shared = engine.shared.lock().unwrap();
        (shared.cursor, shared.to_json())
    };
    let models = engine.models.lock().unwrap().clone();
    let engine_id = engine.id;
    *engine_slot().lock().unwrap() = Some(engine);
    Ok(json!({
        "reused": false,
        "backend": "acp",
        "engineId": engine_id,
        "cursor": cursor,
        "events": [],
        "state": state,
        "models": models,
    }))
}

pub fn poll(body: &Value) -> Result<Value, String> {
    let since = body.get("since").and_then(Value::as_u64).unwrap_or(0);
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Ok(json!({ "cursor": since, "events": [], "state": { "status": "idle", "streaming": false }, "models": [] }));
    };
    let shared = engine.shared.lock().unwrap();
    let first_cursor = shared.cursor.saturating_sub(shared.events.len() as u64);
    let skipped = since < first_cursor;
    let events: Vec<Value> = shared
        .events
        .iter()
        .enumerate()
        .filter_map(|(idx, event)| {
            let cursor = first_cursor + idx as u64 + 1;
            if cursor > since { Some(event.clone()) } else { None }
        })
        .collect();
    Ok(json!({
        "cursor": shared.cursor,
        "events": events,
        "skipped": skipped,
        "state": shared.to_json(),
        "models": engine.models.lock().unwrap().clone(),
    }))
}

pub fn state() -> Result<Value, String> {
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Ok(json!({ "state": { "status": "idle", "streaming": false }, "models": [] }));
    };
    let shared = engine.shared.lock().unwrap();
    Ok(json!({ "cursor": shared.cursor, "state": shared.to_json(), "models": engine.models.lock().unwrap().clone() }))
}

fn finish_prompt(engine: &AcpEngine, response: Result<Value, String>) {
    let mut shared = engine.shared.lock().unwrap();
    if !shared.streaming && shared.turn_blocks.is_empty() && shared.events.iter().rev().take(3).all(|e| e.get("kind").and_then(Value::as_str) != Some("assistant_start")) {
        return;
    }
    let assistant_id = shared.assistant_id.clone();
    let blocks = shared.turn_blocks.clone();
    let (stop_reason, error_text) = match response {
        Ok(result) => {
            let reason = result.get("stopReason").and_then(Value::as_str).unwrap_or("end_turn").to_owned();
            (reason, None)
        }
        Err(err) => ("error".to_owned(), Some(err)),
    };
    let aborted = stop_reason == "cancelled";
    shared.push(json!({
        "kind": "assistant_end",
        "id": assistant_id,
        "blocks": blocks,
        "stopReason": stop_reason,
        "errorMessage": error_text,
    }));
    if let Some(err) = error_text.as_ref() {
        shared.push(json!({ "kind": "notice", "tone": "danger", "text": format!("ACP 回合失败：{err}") }));
        shared.error = Some(err.clone());
    }
    shared.push(json!({ "kind": "settled", "aborted": aborted }));

    // 归档：把本轮块序列拆成旧版归档兼容的扁平消息（assistant 文本/思考段 + tool 条目）。
    let ts = now_ms();
    let mut arch_messages: Vec<Value> = Vec::new();
    let mut text_acc = String::new();
    let mut thinking_acc = String::new();
    let mut seg = 0usize;
    let flush_assistant = |arch: &mut Vec<Value>, text: &mut String, thinking: &mut String, seg: &mut usize| {
        if text.trim().is_empty() && thinking.trim().is_empty() {
            text.clear();
            thinking.clear();
            return;
        }
        let id = format!("{assistant_id}-{seg}");
        *seg += 1;
        arch.push(json!({
            "id": id,
            "role": "assistant",
            "text": text.clone(),
            "thinking": thinking.clone(),
            "timestamp": ts,
            "stopReason": stop_reason,
        }));
        text.clear();
        thinking.clear();
    };
    for block in &blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                if !text_acc.is_empty() && !thinking_acc.is_empty() {
                    // 文本接在思考之后，保持单段内顺序自然。
                }
                text_acc.push_str(block.get("text").and_then(Value::as_str).unwrap_or_default());
            }
            Some("thinking") => {
                if !thinking_acc.is_empty() {
                    thinking_acc.push('\n');
                }
                thinking_acc.push_str(block.get("text").and_then(Value::as_str).unwrap_or_default());
            }
            Some("tool") => {
                flush_assistant(&mut arch_messages, &mut text_acc, &mut thinking_acc, &mut seg);
                let tool_id = block.get("id").and_then(Value::as_str).unwrap_or("tool");
                arch_messages.push(json!({
                    "id": format!("{assistant_id}-{tool_id}"),
                    "role": "tool",
                    "text": "",
                    "timestamp": ts,
                    "meta": {
                        "toolCallId": tool_id,
                        "toolName": block.get("name").cloned().unwrap_or(json!("tool")),
                        "kind": "other",
                        "args": block.get("args").cloned().unwrap_or(json!({})),
                        "isError": block.get("isError").and_then(Value::as_bool).unwrap_or(false),
                        "fullText": block.get("result").and_then(Value::as_str).unwrap_or_default(),
                        "status": if block.get("isError").and_then(Value::as_bool).unwrap_or(false) { "failed" } else { "completed" },
                    }
                }));
            }
            _ => {}
        }
    }
    flush_assistant(&mut arch_messages, &mut text_acc, &mut thinking_acc, &mut seg);
    shared.messages.extend(arch_messages);
    shared.turn_blocks.clear();
    if let Some(title) = shared.title.clone() {
        let _ = title;
    }
    let snapshot = AcpShared {
        cursor: shared.cursor,
        events: VecDeque::new(),
        status: shared.status.clone(),
        streaming: shared.streaming,
        error: shared.error.clone(),
        session_id: shared.session_id.clone(),
        acp_session_id: shared.acp_session_id.clone(),
        archive_path: shared.archive_path.clone(),
        model: shared.model.clone(),
        updated_at: shared.updated_at,
        messages: shared.messages.clone(),
        turn_blocks: Vec::new(),
        assistant_id: shared.assistant_id.clone(),
        title: shared.title.clone(),
        created_at: shared.created_at,
    };
    drop(shared);
    let _ = persist_archive(engine, &snapshot);
}

pub fn send(body: &Value) -> Result<Value, String> {
    let message = body.get("message").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
    if message.is_empty() {
        return Err("消息不能为空".to_owned());
    }
    let engine = {
        let guard = engine_slot().lock().unwrap();
        guard.as_ref().cloned().ok_or_else(|| "还没有打开 ACP 会话".to_owned())?
    };
    let acp_session_id = {
        let mut shared = engine.shared.lock().unwrap();
        if shared.streaming {
            return Err("当前回复尚未结束".to_owned());
        }
        if shared.acp_session_id.is_empty() {
            return Err("ACP 会话尚未就绪".to_owned());
        }
        shared.error = None;
        shared.streaming = true;
        shared.status = "streaming".to_owned();
        shared.turn_blocks.clear();
        shared.assistant_id = format!("acp-assistant-{}", NEXT_RID.fetch_add(1, Ordering::Relaxed));
        shared.push(json!({ "kind": "agent_start" }));
        let assistant_id = shared.assistant_id.clone();
        shared.push(json!({ "kind": "assistant_start", "id": assistant_id }));
        shared.messages.push(json!({
            "id": format!("acp-user-{}", NEXT_RID.fetch_add(1, Ordering::Relaxed)),
            "role": "user",
            "text": message,
            "timestamp": now_ms(),
        }));
        if shared.title.is_none() {
            shared.title = Some(compact_title(&message));
        }
        shared.acp_session_id.clone()
    };

    let id = NEXT_RID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<Value>();
    engine.pending.lock().unwrap().insert(id, tx);
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/prompt",
        "params": {
            "sessionId": acp_session_id,
            "prompt": [{ "type": "text", "text": message }],
        }
    });
    if let Err(err) = write_line(&engine.stdin, &payload) {
        engine.pending.lock().unwrap().remove(&id);
        let mut shared = engine.shared.lock().unwrap();
        shared.streaming = false;
        shared.status = "ready".to_owned();
        return Err(err);
    }
    let waiter_engine = engine.clone();
    std::thread::spawn(move || {
        let response = match rx.recv_timeout(PROMPT_TIMEOUT) {
            Ok(value) => {
                if let Some(error) = value.get("error") {
                    Err(error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("session/prompt 失败")
                        .to_owned())
                } else {
                    Ok(value.get("result").cloned().unwrap_or_else(|| json!({})))
                }
            }
            Err(_) => {
                let _ = write_line(
                    &waiter_engine.stdin,
                    &json!({
                        "jsonrpc": "2.0",
                        "method": "session/cancel",
                        "params": { "sessionId": waiter_engine.shared.lock().unwrap().acp_session_id, "reason": "turn_timeout" }
                    }),
                );
                Err("ACP 回合响应超时".to_owned())
            }
        };
        finish_prompt(&waiter_engine, response);
    });
    Ok(json!({ "ok": true, "disposition": Value::Null }))
}

pub fn respond_permission(body: &Value) -> Result<Value, String> {
    let id = body
        .get("id")
        .and_then(|v| v.as_str().map(str::to_owned).or_else(|| v.as_u64().map(|n| n.to_string())))
        .ok_or_else(|| "缺少权限请求 id".to_owned())?;
    let option_id = body
        .get("optionId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    if option_id.is_empty() {
        return Err("缺少权限选项 optionId".to_owned());
    }
    let pending = pending_permissions().lock().unwrap().remove(&id).ok_or_else(|| "权限请求已结束或不存在".to_owned())?;
    let option = pending
        .options
        .iter()
        .find(|opt| opt.get("optionId").and_then(Value::as_str) == Some(option_id.as_str()))
        .cloned();
    let Some(option) = option else {
        pending_permissions().lock().unwrap().insert(id, pending);
        return Err("该 ACP 代理未提供这个审批选项".to_owned());
    };
    if let Err(err) = write_line(
        &pending.stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": pending.request_id,
            "result": { "outcome": { "outcome": "selected", "optionId": option_id } }
        }),
    ) {
        return Err(err);
    }
    let kind = option.get("kind").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
    let rejected = kind.contains("reject") || kind.contains("deny");
    if let Ok(mut shared) = pending.shared.lock() {
        shared.push(json!({
            "kind": "permission_resolved",
            "id": id,
            "optionId": option_id,
        }));
        shared.push(json!({
            "kind": "notice",
            "tone": if rejected { "warning" } else { "muted" },
            "text": format!("{}：{}", if rejected { "已拒绝" } else { "已允许" }, pending.title),
        }));
    }
    Ok(json!({ "ok": true }))
}

pub fn abort() -> Result<Value, String> {
    let engine = { engine_slot().lock().unwrap().as_ref().cloned() };
    let Some(engine) = engine else { return Ok(json!({ "ok": true })) };
    reject_pending_permissions(&engine.stdin);
    let acp_session_id = engine.shared.lock().unwrap().acp_session_id.clone();
    if !acp_session_id.is_empty() {
        let _ = engine.notify("session/cancel", json!({ "sessionId": acp_session_id, "reason": "user_stop" }));
    }
    Ok(json!({ "ok": true }))
}

pub fn set_model(body: &Value) -> Result<Value, String> {
    let model_id = body.get("modelId").and_then(Value::as_str).unwrap_or_default().to_owned();
    if model_id.is_empty() {
        return Err("缺少 modelId".to_owned());
    }
    let engine = { engine_slot().lock().unwrap().as_ref().cloned() }.ok_or_else(|| "还没有打开 ACP 会话".to_owned())?;
    let acp_session_id = engine.shared.lock().unwrap().acp_session_id.clone();
    engine.request(
        "session/set_config_option",
        json!({ "sessionId": acp_session_id, "configId": "model", "value": model_id }),
        Duration::from_secs(15),
    )?;
    {
        let mut shared = engine.shared.lock().unwrap();
        shared.model = Some(json!({
            "provider": engine.tool.name,
            "id": model_id,
            "name": model_id,
            "reasoning": false,
        }));
        shared.updated_at = now_ms();
    }
    Ok(json!({ "ok": true, "state": engine.state_json() }))
}

pub fn set_thinking(body: &Value) -> Result<Value, String> {
    let level = body.get("level").and_then(Value::as_str).unwrap_or_default().to_owned();
    if level.is_empty() {
        return Err("缺少 thinking level".to_owned());
    }
    let engine = { engine_slot().lock().unwrap().as_ref().cloned() }.ok_or_else(|| "还没有打开 ACP 会话".to_owned())?;
    let acp_session_id = engine.shared.lock().unwrap().acp_session_id.clone();
    engine.request(
        "session/set_config_option",
        json!({ "sessionId": acp_session_id, "configId": "thought_level", "value": level }),
        Duration::from_secs(10),
    )?;
    Ok(json!({ "ok": true, "state": engine.state_json() }))
}

pub fn sync() -> Result<Value, String> {
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Ok(json!({ "state": { "status": "idle", "streaming": false } }));
    };
    Ok(json!({ "state": engine.state_json() }))
}

pub fn close() -> Result<Value, String> {
    shutdown_current();
    Ok(json!({ "ok": true }))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_permission_option_by_level() {
        let options = vec![
            json!({ "optionId": "allow", "kind": "allow_once" }),
            json!({ "optionId": "always", "kind": "allow_always" }),
            json!({ "optionId": "no", "kind": "reject_once" }),
        ];
        assert_eq!(choose_permission_option(&options, "read-only").as_deref(), Some("no"));
        assert_eq!(choose_permission_option(&options, "bypass").as_deref(), Some("always"));
        assert_eq!(choose_permission_option(&options, "ask").as_deref(), Some("allow"));
    }

    #[test]
    fn archive_paths_stay_inside_state_dir() {
        let dir = std::env::temp_dir().join(format!("pideck-acp-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(archive_dir(&dir));
        let inside = archive_path_for(&dir, "acp-demo");
        std::fs::write(&inside, "{}").unwrap();
        assert!(archive_is_within_state(&dir, inside.to_str().unwrap()));
        assert!(!archive_is_within_state(&dir, "C:\\Windows\\win.ini"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn acp_mock_roundtrip_smoke() {
        let dir = std::env::temp_dir().join(format!("pideck-acp-mock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let project = dir.join("project");
        let state = dir.join("state");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&state).unwrap();
        let script = dir.join("mock-acp.js");
        let source = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let pendingPerm = null;
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
    return;
  }
  if (m.method === 'session/new') {
    send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'mock-acp-1', models: { availableModels: [{ modelId: 'mock-model', name: 'Mock Model' }] } } });
    return;
  }
  if (m.method === 'session/load') {
    send({ jsonrpc: '2.0', id: m.id, result: { models: { availableModels: [{ modelId: 'mock-model', name: 'Mock Model' }] } } });
    return;
  }
  if (m.method === 'session/prompt') {
    const sid = m.params.sessionId;
    const upd = (u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });
    upd({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '思考中' } });
    upd({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read file', kind: 'read', rawInput: { path: 'README.md' }, status: 'in_progress' });
    send({ jsonrpc: '2.0', id: 9001, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 't1', title: 'Read file' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } });
    pendingPerm = () => {
      upd({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'file content' } }] });
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成：' } });
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已读取 README' } });
      send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
    };
    return;
  }
  if (m.id === 9001) { const f = pendingPerm; pendingPerm = null; if (f) f(); return; }
  if (m.method === 'session/set_config_option') { send({ jsonrpc: '2.0', id: m.id, result: {} }); return; }
});
"#;
        std::fs::write(&script, source).unwrap();
        let tool = AcpToolConfig {
            id: "mock".into(),
            name: "Mock ACP".into(),
            command: "node".into(),
            args: vec![script.to_string_lossy().into_owned()],
            protocol: "acp".into(),
            env: Default::default(),
            permission_level: "ask".into(),
            enabled: true,
            preset_id: None,
            homepage: None,
            created_at: now_ms(),
        };
        let engine = spawn_engine("p1", &project.to_string_lossy(), tool.clone(), None, &state).expect("handshake");
        assert_eq!(engine.shared.lock().unwrap().to_json()["status"], "ready");
        assert_eq!(engine.models.lock().unwrap().len(), 1);
        *engine_slot().lock().unwrap() = Some(engine);
        send(&json!({ "message": "你好" })).unwrap();
        let mut cursor = 0u64;
        let mut kinds: Vec<String> = Vec::new();
        for _ in 0..80 {
            let polled = poll(&json!({ "since": cursor })).unwrap();
            cursor = polled["cursor"].as_u64().unwrap_or(cursor);
            for ev in polled["events"].as_array().cloned().unwrap_or_default() {
                let kind = ev["kind"].as_str().unwrap_or_default().to_owned();
                if kind == "permission_request" {
                    let pid = ev["id"].as_str().unwrap_or_default().to_owned();
                    assert_eq!(ev["options"].as_array().map(|a| a.len()), Some(2));
                    respond_permission(&json!({ "id": pid, "optionId": "allow" })).expect("respond permission");
                }
                kinds.push(kind);
            }
            if kinds.iter().any(|k| k == "settled") {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        eprintln!("[acp mock] events: {kinds:?}");
        assert!(kinds.iter().any(|k| k == "permission_request"), "missing permission_request: {kinds:?}");
        assert!(kinds.iter().any(|k| k == "permission_resolved"), "missing permission_resolved: {kinds:?}");
        assert!(kinds.iter().any(|k| k == "toolcall"), "missing toolcall: {kinds:?}");
        assert!(kinds.iter().any(|k| k == "tool_end"), "missing tool_end: {kinds:?}");
        assert!(kinds.iter().any(|k| k == "text_delta"), "missing text_delta: {kinds:?}");
        assert!(kinds.iter().any(|k| k == "settled"), "missing settled: {kinds:?}");
        let metas = registry_sessions(&state);
        assert_eq!(metas.len(), 1, "registry should contain one session");
        assert_eq!(metas[0].acp_session_id, "mock-acp-1");
        let archive = load_archive_meta(&metas[0].archive_path).expect("archive json");
        eprintln!("[acp mock] archive messages: {}", archive["messages"]);
        let history = crate::history::read_acp_archive(&metas[0].archive_path, None, None).expect("archive history");
        assert!(history["items"].as_array().map(|a| a.len()).unwrap_or(0) >= 2, "history should have items: {history}");
        close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}