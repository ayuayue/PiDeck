//! 原生 ACP 客户端：登记工具 → stdio JSON-RPC → 流式会话事件 → NSH 归档与目录。
//!
//! 结构与旧版 `AcpAgentManager` 同源但收口为 NSH 工作台需要的核心闭环：
//! initialize → session/new（或 session/load 恢复）→ session/prompt 流式更新 →
//! 审批代答 → 回合结算归档。进程即会话，桌面指针与远程租约独立。

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::settings::{self, AcpToolConfig};
use crate::store::compact_title;

const MAX_EVENT_BUFFER: usize = 4000;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(90);
const ACP_PROTOCOL_VERSION: u64 = 1;
const REGISTRY_FILE: &str = "nsh-acp-sessions.json";
const ARCHIVE_DIR: &str = "acp-sessions";

mod codex;
pub(crate) mod preview;
mod rates;
pub(crate) mod remote;
mod usage;
use remote::desktop;

static REGISTRY_WRITE: Mutex<()> = Mutex::new(());
static NEXT_ENGINE_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_RID: AtomicU64 = AtomicU64::new(1);
static NEXT_PERMISSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
struct PendingPermission {
    request_id: Value,
    event: Value,
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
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
    #[serde(default)]
    pub cwd: String,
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
    let raw = serde_json::to_string_pretty(registry)
        .map_err(|e| format!("序列化 ACP 会话目录失败: {e}"))?;
    std::fs::write(&tmp, raw).map_err(|e| format!("写入 ACP 会话目录失败: {e}"))?;
    let target = registry_path(state_dir);
    std::fs::rename(&tmp, &target).map_err(|e| format!("保存 ACP 会话目录失败: {e}"))?;
    Ok(())
}

pub fn archive_dir(state_dir: &Path) -> PathBuf {
    state_dir.join(ARCHIVE_DIR)
}

fn archive_path_for(state_dir: &Path, session_id: &str) -> PathBuf {
    let safe: String = session_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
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
    let _write = REGISTRY_WRITE.lock().unwrap();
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
    preview::remember(engine, shared);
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
        "cwd": engine.session_cwd,
        "title": title,
        "createdAt": shared.created_at,
        "updatedAt": updated_at,
        "model": shared.model,
        "thinkingLevel": shared.thinking_level,
        "configOptions": shared.config_options,
        "models": shared.models,
        "stats": shared.usage.to_json(),
        "messages": shared.messages,
    });
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(
        &tmp,
        serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_owned()),
    )
    .map_err(|e| format!("写入 ACP 归档失败: {e}"))?;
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
            cwd: engine.session_cwd.clone(),
        },
    );
    Ok(())
}

fn archive_title(shared: &AcpShared) -> String {
    if let Some(title) = shared
        .title
        .as_deref()
        .filter(|t| !crate::store::placeholder_title(t))
    {
        return title.to_owned();
    }
    shared
        .messages
        .iter()
        .filter(|m| m["role"] == "user")
        .filter_map(|m| m["text"].as_str())
        .map(compact_title)
        .find(|t| !crate::store::placeholder_title(t))
        .unwrap_or_else(|| "新 ACP 会话".to_owned())
}

fn load_archive_meta(path: &str) -> Option<Value> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<Value>(&raw).ok()
}

// ---------------------------------------------------------------------------
// 进程命令
// ---------------------------------------------------------------------------

fn build_process(tool: &AcpToolConfig, cwd: &Path) -> Command {
    let program =
        settings::resolve_executable(&tool.command).unwrap_or_else(|| PathBuf::from(&tool.command));
    // Rust 在 Windows 上自动为 .cmd/.bat 调用 cmd.exe，并处理含空格的路径和参数。
    let mut cmd = Command::new(program);
    cmd.args(&tool.args);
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
    cmd
}

// ---------------------------------------------------------------------------
// 引擎
// ---------------------------------------------------------------------------

#[derive(Default, Clone)]
struct ReplayState {
    active: bool,
    user: String,
    images: Vec<Value>,
    blocks: Vec<Value>,
    messages: Vec<Value>,
    counter: usize,
}

#[derive(Clone)]
struct AcpShared {
    notice: crate::turn_notice::TurnNotice,
    supports_images: bool,
    tool_name: String,
    permissions: Vec<PendingPermission>,
    cancelling: bool,
    cursor: u64,
    wake: Arc<Condvar>,
    events: VecDeque<Value>,
    status: String,
    streaming: bool,
    error: Option<String>,
    session_id: Option<String>,
    acp_session_id: String,
    archive_path: String,
    model: Option<Value>,
    thinking_level: Option<String>,
    models: Vec<Value>,
    commands: Vec<Value>,
    config_options: Vec<Value>,
    mode_uses_legacy: bool,
    setup_updates: VecDeque<Value>,
    permission_override: Option<(String, String)>,
    model_config_id: Option<String>,
    thought_config_id: Option<String>,
    updated_at: f64,
    messages: Vec<Value>,
    turn_blocks: Vec<Value>,
    assistant_id: String,
    title: Option<String>,
    created_at: f64,
    replay: ReplayState,
    task_clock: crate::model::TaskClock,
    usage: usage::AcpUsage,
}

impl AcpShared {
    fn attention(&self) -> Value {
        let request = self.permissions.first().map(|p| &p.event);
        self.notice
            .snapshot(self.streaming, request, self.error.as_deref(), self.cursor)
    }

    fn new() -> Self {
        Self {
            notice: Default::default(),
            supports_images: false,
            tool_name: String::new(),
            permissions: Vec::new(),
            cancelling: false,
            cursor: 0,
            wake: Arc::new(Condvar::new()),
            events: VecDeque::new(),
            status: "starting".to_owned(),
            streaming: false,
            error: None,
            session_id: None,
            acp_session_id: String::new(),
            archive_path: String::new(),
            model: None,
            thinking_level: None,
            models: Vec::new(),
            commands: Vec::new(),
            config_options: Vec::new(),
            mode_uses_legacy: false,
            setup_updates: VecDeque::new(),
            permission_override: None,
            model_config_id: None,
            thought_config_id: None,
            updated_at: now_ms(),
            messages: Vec::new(),
            turn_blocks: Vec::new(),
            assistant_id: String::new(),
            title: None,
            created_at: now_ms(),
            replay: ReplayState::default(),
            task_clock: Default::default(),
            usage: Default::default(),
        }
    }

    fn push(&mut self, event: Value) {
        self.notice.observe(&event, self.cursor + 1);
        match event.get("kind").and_then(Value::as_str) {
            Some("agent_start") | Some("assistant_start") => {
                self.streaming = true;
                self.status = "streaming".to_owned();
                self.error = None;
            }
            Some("settled") => {
                self.task_clock.finish();
                self.permissions.clear();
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
        self.wake.notify_all();
    }

    fn permission(&self, id: &str, option: &str) -> Result<(usize, &Value), String> {
        let index = self
            .permissions
            .iter()
            .position(|p| p.event["id"] == id)
            .ok_or("权限请求已结束或不存在")?;
        let choice = self.permissions[index].event["options"]
            .as_array()
            .and_then(|choices| choices.iter().find(|item| item["optionId"] == option))
            .ok_or("该 ACP 代理未提供这个审批选项")?;
        Ok((index, choice))
    }

    fn to_json(&self) -> Value {
        json!({
            "status": self.status,
            "streaming": self.streaming,
            "error": self.error,
            "sessionFile": Value::Null,
            "sessionId": self.session_id,
            "model": self.model,
            "thinkingLevel": self.thinking_level,
            "supportsImages": self.supports_images,
            "configOptions": self.config_options,
            "retry": Value::Null,
            "updatedAt": self.updated_at,
            "stats": self.usage.to_json(),
        })
    }
}

struct AcpEngine {
    network: crate::network::Snapshot,
    id: u64,
    project_id: String,
    cwd: String,
    session_cwd: String,
    tool: AcpToolConfig,
    state_dir: PathBuf,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    prompt_order: Mutex<()>,
    child: Mutex<Child>,
    pending: Arc<Mutex<HashMap<u64, Sender<Value>>>>,
    shared: Arc<Mutex<AcpShared>>,
    closed: Arc<AtomicBool>,
    capabilities: Mutex<Value>,
    synced_permission: Mutex<Option<String>>,
    codex: Option<Arc<codex::CodexShared>>,
}

impl AcpEngine {
    fn alive(&self) -> bool {
        if self.closed.load(Ordering::SeqCst) {
            return false;
        }
        let mut child = self.child.lock().unwrap();
        matches!(child.try_wait(), Ok(None))
    }

    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        if self.codex.is_some() {
            return codex::session_request(self, method, params, timeout);
        }
        self.wire_request(method, params, timeout)
    }

    fn wire_request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = NEXT_RID.fetch_add(1, Ordering::Relaxed);
        let payload = if self.codex.is_some() {
            json!({ "id": id, "method": method, "params": params })
        } else {
            json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
        };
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
                    let detail = error["data"]["details"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&message);
                    Err(format!("{method} 失败（{code}）：{detail}"))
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
        if self.codex.is_some() {
            return write_line(&self.stdin, &json!({ "method": method, "params": params }));
        }
        write_line(
            &self.stdin,
            &json!({ "jsonrpc": "2.0", "method": method, "params": params }),
        )
    }

    fn state_json(&self) -> Value {
        self.shared.lock().unwrap().to_json()
    }

    fn stop(&self) {
        if !self.closed.swap(true, Ordering::SeqCst) {
            self.finish_stop(None);
        }
    }

    fn finish_stop(&self, upstream_error: Option<String>) {
        let _prompt = self.prompt_order.lock().unwrap();
        if let Some(cx) = &self.codex {
            // 主动关闭时 reader 不会报告进程退出，必须唤醒等待 turn/completed 的线程。
            codex::fail_active_turn(cx, "Codex 连接已关闭");
        }
        {
            let mut shared = self.shared.lock().unwrap();
            shared.permissions.clear();
            if shared.streaming || !shared.turn_blocks.is_empty() {
                for block in &mut shared.turn_blocks {
                    if block["type"] == "tool" && block["done"] != true {
                        block["done"] = json!(true);
                        block["isError"] = json!(true);
                    }
                }
                if let Some(error) = upstream_error {
                    settle_prompt(self, &mut shared, Err(error), None);
                    shared.status = "error".into();
                } else {
                    let messages = archive_messages_from_blocks(
                        &shared.turn_blocks,
                        &shared.assistant_id,
                        now_ms(),
                        "cancelled",
                    );
                    shared.turn_blocks.clear();
                    shared.messages.extend(messages);
                    let _ = persist_archive(self, &shared);
                }
            }
        }
        let mut stdin_guard = self.stdin.lock().unwrap();
        stdin_guard.take();
        drop(stdin_guard);
        {
            let mut s = self.shared.lock().unwrap();
            s.wake.notify_all();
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
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(40))
                }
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
    handle
        .write_all(line.as_bytes())
        .map_err(|e| format!("写入 ACP stdin 失败: {e}"))?;
    handle
        .flush()
        .map_err(|e| format!("刷新 ACP stdin 失败: {e}"))?;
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
                    Some("diff") => inner
                        .get("path")
                        .and_then(Value::as_str)
                        .map(|p| format!("[diff] {p}")),
                    Some("terminal") => inner
                        .get("terminalId")
                        .and_then(Value::as_str)
                        .map(|t| format!("[terminal] {t}")),
                    _ => inner.get("text").and_then(Value::as_str).map(str::to_owned),
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::String(text) => text.clone(),
        other if other.is_object() => other
            .get("text")
            .and_then(Value::as_str)
            .or_else(|| other["output"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| other.to_string()),
        _ => String::new(),
    }
}

fn tool_summary(name: &str, args: &Value) -> String {
    if let Some(obj) = args.as_object() {
        for key in [
            "command",
            "cmd",
            "path",
            "file_path",
            "filePath",
            "pattern",
            "query",
            "url",
            "title",
            "subject",
            "description",
        ] {
            if let Some(text) = obj.get(key).and_then(Value::as_str) {
                if !text.trim().is_empty() {
                    return truncate_chars(text.trim(), 86);
                }
            }
        }
    }
    truncate_chars(name, 86)
}

// CodeBuddy 把 TodoWrite 转成标准 ACP plan，并省略工具结果。复用已开始的调用，
// 独立下发的计划则按出现顺序保留为快照，空 entries 表示清空。
fn plan_update(blocks: &[Value], update: &Value) -> Option<Value> {
    let entries = update["entries"].as_array()?;
    let mut todos = Vec::with_capacity(entries.len());
    for entry in entries {
        let content = entry["content"].as_str()?.trim();
        if content.is_empty() {
            return None;
        }
        let mut item = json!({"content": content, "status": entry["status"]});
        if let Some(id) = entry["_meta"].get("id").or_else(|| entry.get("id")) {
            item["id"] = id.clone();
        }
        todos.push(item);
    }
    let pending = blocks
        .iter()
        .rev()
        .find(|b| b["type"] == "tool" && b["name"] == "TodoWrite" && b["done"] == false);
    let id = update["toolCallId"]
        .as_str()
        .or_else(|| pending.and_then(|b| b["id"].as_str()))
        .map(str::to_owned)
        .unwrap_or_else(|| format!("acp-plan-{}", blocks.len()));
    Some(json!({
        "toolCallId": id, "title": "TodoWrite", "status": "completed", "rawInput": {"todos": todos}
    }))
}

fn tool_name<'a>(update: &'a Value, previous: &'a Value, has_diff: bool) -> &'a str {
    let meta = &update["_meta"];
    // title 可能是角色名、命令或文件路径，不能用它覆盖原始工具标识。
    let explicit = [
        &meta["codebuddy.ai/toolName"],
        &meta["codebuddy.ai"]["toolName"],
        &update["toolName"],
    ]
    .into_iter()
    .filter_map(Value::as_str)
    .map(str::trim)
    .find(|s| !s.is_empty());
    if let Some(name) = explicit {
        return name;
    }
    if meta["codebuddy.ai/isSubagent"] == true {
        return "Agent";
    }
    let title = update["title"].as_str().unwrap_or_default().trim();
    if let Some(
        name @ ("Agent" | "Task" | "TodoWrite" | "TaskCreate" | "TaskUpdate" | "TaskList"
        | "TaskGet" | "Write" | "Edit" | "MultiEdit"),
    ) = previous["name"].as_str()
    {
        return name;
    }
    if update["kind"] == "edit" || has_diff {
        return match title.split_whitespace().next() {
            Some("Write" | "write") => "Write",
            Some("MultiEdit") => "MultiEdit",
            _ => "edit",
        };
    }
    if !title.is_empty() {
        return title;
    }
    previous["name"]
        .as_str()
        .or_else(|| update["kind"].as_str())
        .unwrap_or("tool")
}

fn enrich_tool_args(name: &str, args: &mut Value, update: &Value, diffs: &[&Value]) {
    let Some(obj) = args.as_object_mut() else {
        return;
    };
    let meta = &update["_meta"];
    if name == "Agent" || name == "Task" {
        for (key, field) in [
            ("subagent_type", "codebuddy.ai/subagentType"),
            ("description", "codebuddy.ai/description"),
            ("name", "codebuddy.ai/memberName"),
            ("run_in_background", "codebuddy.ai/isBackground"),
        ] {
            if !meta[field].is_null() {
                obj.insert(key.into(), meta[field].clone());
            }
        }
    }
    if matches!(
        name,
        "TaskCreate" | "TaskUpdate" | "TaskList" | "TaskGet" | "TodoWrite"
    ) {
        let response = &meta["codebuddy.ai/rawResponse"];
        if let Some(todos) = response["todos"]
            .as_array()
            .or_else(|| update["rawOutput"]["todos"].as_array())
        {
            obj.insert("todos".into(), Value::Array(todos.clone()));
        }
        let task = if name == "TaskGet" {
            response
        } else {
            &response["task"]
        };
        for key in ["subject", "status", "id"] {
            if !task[key].is_null() {
                obj.insert(key.into(), task[key].clone());
            }
        }
    }
    if update["kind"] != "edit"
        && diffs.is_empty()
        && !matches!(name, "Edit" | "edit" | "MultiEdit" | "Write" | "write")
    {
        return;
    }
    // 优先保留原始局部替换，避免把 CodeBuddy 同时返回的整文件 diff 再存一份。
    if !["path", "filePath", "file_path"]
        .iter()
        .any(|&k| obj.get(k).is_some_and(Value::is_string))
    {
        if let Some(path) = diffs
            .first()
            .map(|d| &d["path"])
            .or_else(|| update["locations"][0].get("path"))
        {
            obj.insert("path".into(), path.clone());
        }
    }
    if diffs.len() > 1
        || (!diffs.is_empty()
            && ![
                "old_string",
                "new_string",
                "oldText",
                "newText",
                "content",
                "edits",
                "patch",
            ]
            .iter()
            .any(|&key| obj.contains_key(key)))
    {
        obj.insert("edits".into(), json!(diffs));
    }
}

// 实时事件与 session/load 重放共用同一套合并逻辑。ACP 更新可以省略任何未变的字段。
fn apply_tool_update<'a>(blocks: &'a mut Vec<Value>, update: &Value) -> Option<(&'a Value, bool)> {
    let plan;
    let update = if update["sessionUpdate"] == "plan" {
        plan = plan_update(blocks, update)?;
        &plan
    } else {
        update
    };
    let id = update["toolCallId"].as_str().filter(|s| !s.is_empty())?;
    let index = blocks
        .iter()
        .position(|b| b["type"] == "tool" && b["id"] == id)
        .unwrap_or(blocks.len());
    let new_call = index == blocks.len();
    if new_call {
        blocks.push(json!({
            "type": "tool", "id": id, "args": {}, "done": false, "isError": false,
            "result": "", "durationMs": null,
        }));
    }
    let block = &mut blocks[index];
    let diffs: Vec<_> = update["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| d["type"] == "diff" && d["path"].is_string())
        .collect();
    let name = tool_name(update, block, !diffs.is_empty()).to_owned();
    let meta = &update["_meta"];
    let input = [&update["rawInput"], &update["input"]]
        .into_iter()
        .find(|v| !v.is_null());
    let changed = new_call
        || block["name"] != name
        || input.is_some()
        || !diffs.is_empty()
        || update["locations"].is_array()
        || meta["codebuddy.ai/isSubagent"] == true
        || meta["codebuddy.ai/rawResponse"].is_object()
        || update["rawOutput"]["todos"].is_array();
    let args = &mut block["args"];
    if let Some(input) = input {
        let parsed = input
            .as_str()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let input = parsed.as_ref().filter(|v| v.is_object()).unwrap_or(input);
        if let (Some(fields), Some(patch)) = (args.as_object_mut(), input.as_object()) {
            fields.extend(patch.clone());
        } else {
            *args = input.clone();
        }
    }
    enrich_tool_args(&name, args, update, &diffs);
    let summary = tool_summary(&name, args);
    block["name"] = json!(name);
    block["summary"] = json!(summary);
    if let Some(status @ ("completed" | "failed" | "cancelled")) = update["status"].as_str() {
        block["done"] = json!(true);
        block["isError"] = json!(status != "completed");
    }
    // CodeBuddy 在参数流中把 JSON 片段放进 content。只合并参数，等完整快照再同步到界面。
    let partial = update["sessionUpdate"] == "tool_call_update"
        && meta["codebuddy.ai/toolName"].is_string()
        && update["rawInput"].is_object()
        && update["content"].is_array()
        && update["rawOutput"].is_null()
        && meta["codebuddy.ai/toolArgumentsComplete"] != true
        && update["status"].is_null()
        && diffs.is_empty();
    if partial && !new_call {
        return None;
    }
    if !partial
        && let Some(result) = ["rawOutput", "content"]
            .iter()
            .filter_map(|key| update.get(*key))
            .map(tool_content_text)
            .find(|s| !s.is_empty())
    {
        block["result"] = json!(truncate_chars(&result, 4000));
    }
    Some((block, changed))
}

fn publish_tool_update(shared: &mut AcpShared, update: &Value) {
    let Some((block, changed)) = apply_tool_update(&mut shared.turn_blocks, update) else {
        return;
    };
    let done = block["done"] == true;
    let preview = block["result"].as_str().unwrap_or_default();
    let call =
        (changed || (done && update["_meta"]["codebuddy.ai/toolName"].is_string())).then(|| {
            json!({
                "kind": "toolcall", "id": block["id"], "name": block["name"],
                "args": block["args"], "summary": block["summary"],
            })
        });
    let result = if done {
        Some(json!({
            "kind": "tool_end", "toolCallId": block["id"], "toolName": block["name"],
            "isError": block["isError"], "durationMs": null, "preview": preview,
        }))
    } else if !preview.is_empty() {
        Some(
            json!({"kind": "tool_update", "toolCallId": block["id"], "preview": truncate_chars(preview, 1200)}),
        )
    } else {
        None
    };
    if let Some(event) = call {
        shared.push(event);
    }
    if let Some(event) = result {
        shared.push(event);
    }
}

fn archive_messages_from_blocks(
    blocks: &[Value],
    base_id: &str,
    ts: f64,
    stop_reason: &str,
) -> Vec<Value> {
    let mut arch: Vec<Value> = Vec::new();
    let mut text_acc = String::new();
    let mut thinking_acc = String::new();
    let mut seg = 0usize;
    let flush =
        |arch: &mut Vec<Value>, text: &mut String, thinking: &mut String, seg: &mut usize| {
            if text.trim().is_empty() && thinking.trim().is_empty() {
                text.clear();
                thinking.clear();
                return;
            }
            let id = format!("{base_id}-{seg}");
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
    for block in blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                text_acc.push_str(
                    block
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                );
            }
            Some("thinking") => {
                if !thinking_acc.is_empty() {
                    thinking_acc.push('\n');
                }
                thinking_acc.push_str(
                    block
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                );
            }
            Some("tool") => {
                flush(&mut arch, &mut text_acc, &mut thinking_acc, &mut seg);
                let tool_id = block.get("id").and_then(Value::as_str).unwrap_or("tool");
                arch.push(json!({
                    "id": format!("{base_id}-{tool_id}"),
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
    flush(&mut arch, &mut text_acc, &mut thinking_acc, &mut seg);
    arch
}

fn update_content_text(update: &Value) -> &str {
    update
        .get("content")
        .and_then(|c| c.get("text"))
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn flush_replay_user(shared: &mut AcpShared, ts: f64) {
    let text = crate::memory::original(shared.replay.user.trim()).to_owned();
    let images = std::mem::take(&mut shared.replay.images);
    shared.replay.user.clear();
    if text.is_empty() && images.is_empty() {
        return;
    }
    shared.replay.counter += 1;
    let idx = shared.replay.counter;
    shared.replay.messages.push(json!({
        "id": format!("acp-replay-user-{idx}"),
        "role": "user",
        "text": text,
        "images": images,
        "timestamp": ts,
    }));
}

fn flush_replay_assistant(shared: &mut AcpShared, ts: f64) {
    if shared.replay.blocks.is_empty() {
        return;
    }
    shared.replay.counter += 1;
    let base = format!("acp-replay-{}", shared.replay.counter);
    let messages = archive_messages_from_blocks(&shared.replay.blocks, &base, ts, "end_turn");
    shared.replay.messages.extend(messages);
    shared.replay.blocks.clear();
}

fn push_replay_assistant_block(blocks: &mut Vec<Value>, kind: &str, text: &str) {
    if let Some(last) = blocks.last_mut() {
        if last.get("type").and_then(Value::as_str) == Some(kind) {
            let merged = format!(
                "{}{}",
                last.get("text").and_then(Value::as_str).unwrap_or_default(),
                text
            );
            last["text"] = json!(merged);
            return;
        }
    }
    blocks.push(json!({ "type": kind, "text": text }));
}

/// 在 `session/load` 握手期间累积 agent 重放的历史通知，转换成归档消息。
fn handle_replay_update(shared: &mut AcpShared, update: &Value) {
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let ts = now_ms();
    match kind {
        "user_message_chunk" => {
            let text = update_content_text(update);
            let image = &update["content"];
            let is_image = image["type"] == "image";
            if text.is_empty() && !is_image {
                return;
            }
            if !shared.replay.blocks.is_empty() {
                flush_replay_assistant(shared, ts);
            }
            if is_image {
                let mut images = shared.replay.images.clone();
                images.push(image.clone());
                if let Ok(images) = crate::chat::checked_images(images.iter()) {
                    shared.replay.images = images;
                }
            } else {
                shared.replay.user.push_str(text);
            }
        }
        "agent_thought_chunk" | "agent_message_chunk" => {
            let text = update_content_text(update);
            if text.is_empty() {
                return;
            }
            flush_replay_user(shared, ts);
            let block_kind = if kind == "agent_thought_chunk" {
                "thinking"
            } else {
                "text"
            };
            push_replay_assistant_block(&mut shared.replay.blocks, block_kind, text);
        }
        "tool_call" | "tool_call_update" | "plan" => {
            flush_replay_user(shared, ts);
            apply_tool_update(&mut shared.replay.blocks, update);
        }
        _ => {}
    }
}

fn handle_session_update(shared: &Arc<Mutex<AcpShared>>, params: &Value) {
    let Some(update) = params.get("update") else {
        return;
    };
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let mut s = shared.lock().unwrap();
    // 部分代理在 new/load 返回前就推送配置；先建立基线，再合并通知。
    if s.status == "starting" && matches!(kind, "config_option_update" | "current_mode_update") {
        if s.setup_updates.len() >= 256 {
            s.setup_updates.pop_front();
        }
        s.setup_updates.push_back(params.clone());
        return;
    }
    if params["sessionId"]
        .as_str()
        .is_some_and(|id| !s.acp_session_id.is_empty() && id != s.acp_session_id)
    {
        return;
    }
    // 元数据/配置更新可能在 session/load 重放期或空闲期推送，必须优先吸收。
    match kind {
        "config_option_update" => {
            apply_config_option_update(&mut s, update);
            return;
        }
        "current_mode_update" => {
            if let Some(mode) = update
                .get("currentModeId")
                .and_then(Value::as_str)
                .filter(|m| !m.is_empty())
            {
                apply_current_mode(&mut s, mode);
                if s.streaming {
                    s.push(json!({ "kind": "notice", "tone": "muted", "text": format!("ACP 会话模式：{mode}") }));
                }
            }
            return;
        }
        "available_commands_update" => {
            apply_available_commands(&mut s, update);
            return;
        }
        "usage_update" => {
            s.usage.apply_usage_update(update);
            s.updated_at = now_ms();
            return;
        }
        _ => {}
    }
    if s.replay.active {
        handle_replay_update(&mut s, update);
        return;
    }
    // 非会话重放阶段：仅在实时回合内处理更新，避免握手期杂散通知进入时间线。
    if !s.streaming
        && s.events
            .iter()
            .rev()
            .take(4)
            .all(|e| e.get("kind").and_then(Value::as_str) != Some("agent_start"))
        && s.status != "streaming"
    {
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
            s.usage.mark_first_text();
            if let Some(last) = s.turn_blocks.last_mut() {
                if last.get("type").and_then(Value::as_str) == Some("text") {
                    let merged = format!(
                        "{}{}",
                        last.get("text").and_then(Value::as_str).unwrap_or_default(),
                        text
                    );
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
            s.usage.mark_first_text();
            if let Some(last) = s.turn_blocks.last_mut() {
                if last.get("type").and_then(Value::as_str) == Some("thinking") {
                    let merged = format!(
                        "{}{}",
                        last.get("text").and_then(Value::as_str).unwrap_or_default(),
                        text
                    );
                    last["text"] = json!(merged);
                    s.push(json!({ "kind": "thinking_delta", "delta": text }));
                    return;
                }
            }
            s.turn_blocks
                .push(json!({ "type": "thinking", "text": text }));
            s.push(json!({ "kind": "thinking_delta", "delta": text }));
        }
        "tool_call" | "tool_call_update" | "plan" => publish_tool_update(&mut s, update),
        _ => {}
    }
}

fn choose_permission_option(options: &[Value], level: &str) -> Option<String> {
    // 优先单次授权，避免代理记住 allow_always 后，切回默认也无法再询问。
    let wanted = match level {
        "read-only" => ["reject_once", "reject_always"],
        "bypass" => ["allow_once", "allow_always"],
        _ => return None,
    };
    wanted.iter().find_map(|kind| {
        options.iter().find_map(|opt| {
            if !opt["kind"]
                .as_str()?
                .replace('-', "_")
                .eq_ignore_ascii_case(kind)
            {
                return None;
            }
            opt["optionId"]
                .as_str()
                .filter(|id| !id.is_empty())
                .map(str::to_owned)
        })
    })
}

fn handle_agent_request(
    level: &str,
    shared: &Arc<Mutex<AcpShared>>,
    stdin: &Arc<Mutex<Option<ChildStdin>>>,
    message: &Value,
) {
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    let method = message
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    match method {
        "session/request_permission" => {
            let options = params
                .get("options")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut state = shared.lock().unwrap();
            if !state.streaming
                || state.cancelling
                || params["sessionId"] != state.acp_session_id
                || state.permissions.len() >= 32
                || state.permissions.iter().any(|p| p.request_id == id)
            {
                drop(state);
                let _ = write_line(
                    stdin,
                    &json!({"jsonrpc":"2.0", "id":id, "result":{"outcome":{"outcome":"cancelled"}}}),
                );
                return;
            }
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
                let internal_id = format!(
                    "perm-{}",
                    NEXT_PERMISSION_ID.fetch_add(1, Ordering::Relaxed)
                );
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
                let event = json!({
                    "kind": "permission_request",
                    "id": internal_id,
                    "title": title,
                    "toolCall": params["toolCall"],
                    "options": public_options,
                });
                state.permissions.push(PendingPermission {
                    request_id: id,
                    event: event.clone(),
                });
                state.push(event);
                return;
            }
            drop(state);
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
                if level == "read-only" {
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
    policy: (PathBuf, AcpToolConfig),
    stdout: std::process::ChildStdout,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    pending: Arc<Mutex<HashMap<u64, Sender<Value>>>>,
    shared: Arc<Mutex<AcpShared>>,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
    closed: Arc<AtomicBool>,
    codex: Option<Arc<codex::CodexShared>>,
) {
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let line = line.trim_end_matches('\r').trim();
            if line.is_empty() {
                continue;
            }
            let Ok(message) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if let Some(cx) = &codex {
                if message.get("method").and_then(Value::as_str).is_some() {
                    let method = message["method"].as_str().unwrap_or_default();
                    if message.get("id").is_some() {
                        let (dir, original) = &policy;
                        let level = if codex::is_approval_method(method) {
                            saved_permission(dir, original)
                        } else {
                            None
                        };
                        codex::handle_server_request(
                            level.as_deref().unwrap_or("ask"),
                            &shared,
                            &stdin,
                            &message,
                        );
                    } else {
                        codex::handle_notification(&shared, &message, cx);
                    }
                } else if let Some(id) = message.get("id").and_then(Value::as_u64) {
                    if let Some(tx) = pending.lock().unwrap().remove(&id) {
                        let _ = tx.send(message);
                    }
                }
                continue;
            }
            let has_method = message.get("method").and_then(Value::as_str).is_some();
            if has_method {
                if message.get("id").is_some() {
                    // 预热/恢复后进程可长期复用。只为同一工具的新审批读取最新设置。
                    let (dir, original) = &policy;
                    let level = if message["method"] == "session/request_permission" {
                        saved_permission(dir, original).map(|base| {
                            match &shared.lock().unwrap().permission_override {
                                Some((prev, chosen)) if *prev == base => chosen.clone(),
                                _ => base,
                            }
                        })
                    } else {
                        None
                    };
                    handle_agent_request(
                        level.as_deref().unwrap_or("ask"),
                        &shared,
                        &stdin,
                        &message,
                    );
                } else {
                    let method = message
                        .get("method")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if method == "session/update" {
                        handle_session_update(
                            &shared,
                            message.get("params").unwrap_or(&Value::Null),
                        );
                    } else if method == "config_option_update" {
                        let mut update = message["params"].clone();
                        if update.is_object() {
                            update["sessionUpdate"] = json!(method);
                            handle_session_update(
                                &shared,
                                &json!({"sessionId": update["sessionId"], "update": update}),
                            );
                        }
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
        pending.lock().unwrap().clear();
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
            drop(s);
            if let Some(cx) = &codex {
                codex::fail_active_turn(cx, "ACP 进程已退出");
            }
        }
    });
}

fn stderr_tail_text(tail: &Arc<Mutex<VecDeque<String>>>) -> String {
    let lines = tail.lock().unwrap();
    lines
        .iter()
        .rev()
        .take(8)
        .rev()
        .cloned()
        .collect::<Vec<_>>()
        .join("\n")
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
    remote::set_desktop(None);
}

fn find_tool(state_dir: &Path, tool_id: &str) -> Result<AcpToolConfig, String> {
    let settings = settings::load(state_dir);
    if !settings.acp_enabled {
        return Err("ACP 已在设置中关闭".to_owned());
    }
    settings
        .acp_tool(tool_id)
        .ok_or_else(|| format!("未找到 ACP 工具：{tool_id}"))
        .and_then(|tool| {
            if !tool.enabled {
                Err(format!("ACP 工具「{}」已停用", tool.name))
            } else {
                Ok(tool)
            }
        })
}

fn infer_option_category(id: &str, raw_category: Option<&str>) -> String {
    if let Some(cat) = raw_category.map(str::trim).filter(|s| !s.is_empty()) {
        return cat.to_owned();
    }
    match id {
        "model" => "model".to_owned(),
        "thought_level" | "reasoning_effort" | "thinking_level" => "thought_level".to_owned(),
        "mode" => "mode".to_owned(),
        _ => String::new(),
    }
}

fn is_model_option(option: &Value) -> bool {
    let cat = option
        .get("category")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let id = option.get("id").and_then(Value::as_str).unwrap_or_default();
    cat == "model" || id == "model"
}

fn is_thought_option(option: &Value) -> bool {
    let cat = option
        .get("category")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let id = option.get("id").and_then(Value::as_str).unwrap_or_default();
    cat == "thought_level" || matches!(id, "thought_level" | "reasoning_effort" | "thinking_level")
}

fn is_mode_option(option: &Value) -> bool {
    let cat = option
        .get("category")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let id = option.get("id").and_then(Value::as_str).unwrap_or_default();
    cat == "mode" || id == "mode"
}

fn normalize_select_values(raw: &Value) -> Vec<Value> {
    let Some(list) = raw.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let push_entry = |out: &mut Vec<Value>, item: &Value, group: Option<&str>| {
        let value = item
            .get("value")
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        if value.is_empty() {
            return;
        }
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(value);
        let mut entry = json!({
            "value": value,
            "name": name,
        });
        if let Some(desc) = item
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            entry["description"] = json!(desc);
        }
        if let Some(group_name) = group.map(str::trim).filter(|s| !s.is_empty()) {
            entry["group"] = json!(group_name);
        }
        out.push(entry);
    };
    for item in list {
        if let Some(inner) = item.get("options").and_then(Value::as_array) {
            let group = item
                .get("name")
                .or_else(|| item.get("group"))
                .and_then(Value::as_str);
            for v in inner {
                push_entry(&mut out, v, group);
            }
        } else {
            push_entry(&mut out, item, item.get("group").and_then(Value::as_str));
        }
    }
    out
}

fn normalize_config_option(raw: &Value) -> Option<Value> {
    let id = raw
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let name = raw
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(id);
    let category = infer_option_category(id, raw.get("category").and_then(Value::as_str));
    let raw_type = raw.get("type").and_then(Value::as_str).unwrap_or_default();
    let is_boolean = raw_type == "boolean"
        || (raw_type.is_empty()
            && raw.get("options").is_none()
            && raw.get("currentValue").is_some_and(Value::is_boolean));
    let mut obj = if is_boolean {
        let current = raw
            .get("currentValue")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        json!({
            "id": id,
            "name": name,
            "category": category,
            "type": "boolean",
            "currentValue": current,
        })
    } else {
        let options = normalize_select_values(raw.get("options").unwrap_or(&Value::Null));
        let current = match raw.get("currentValue") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Bool(b)) => b.to_string(),
            Some(Value::Number(n)) => n.to_string(),
            _ => options
                .first()
                .and_then(|o| o.get("value"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
        };
        json!({
            "id": id,
            "name": name,
            "category": category,
            "type": "select",
            "currentValue": current,
            "options": options,
        })
    };
    if let Some(desc) = raw
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        obj["description"] = json!(desc);
    }
    if let Some(reason) = raw["_meta"]["codebuddy.ai/locked"]
        .as_str()
        .or_else(|| raw["lockedReason"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        obj["lockedReason"] = json!(reason);
    }
    if is_model_option(&obj) {
        rates::annotate_model_option(&mut obj);
    }
    Some(obj)
}

fn normalize_modes_option(setup: &Value) -> Option<Value> {
    let modes = setup.get("modes")?;
    let options = normalize_select_values(modes.get("availableModes").unwrap_or(modes));
    let current = modes
        .get("currentModeId")
        .or_else(|| setup.get("currentModeId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(options.first()?["value"].as_str()?);
    Some(json!({
        "id": "mode", "name": "模式", "category": "mode", "type": "select",
        "currentValue": current, "options": options,
    }))
}

fn extract_legacy_models(
    session_result: &Value,
    tool_name: &str,
    reasoning: bool,
) -> (Vec<Value>, Option<String>) {
    let mut models = Vec::new();
    let Some(models_obj) = session_result.get("models") else {
        return (models, None);
    };
    let current_id = models_obj
        .get("currentModelId")
        .or_else(|| models_obj.get("currentModel"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if let Some(list) = models_obj.get("availableModels").and_then(Value::as_array) {
        let catalogue = rates::catalogue();
        for item in list {
            let id = item
                .get("modelId")
                .or_else(|| item.get("id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(id);
            let mut entry = json!({
                "provider": tool_name,
                "id": id,
                "name": name,
                "reasoning": reasoning,
            });
            if let Some(desc) = item
                .get("description")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                entry["description"] = json!(desc);
            }
            if let Some(rate) = rates::rate_json_for(id, &catalogue) {
                entry["rate"] = rate;
            }
            models.push(entry);
        }
    }
    (models, current_id)
}

fn find_model_entry(models: &[Value], tool_name: &str, model_id: &str, reasoning: bool) -> Value {
    models
        .iter()
        .find(|m| m.get("id").and_then(Value::as_str) == Some(model_id))
        .cloned()
        .unwrap_or_else(|| {
            let mut entry = json!({
                "provider": tool_name,
                "id": model_id,
                "name": model_id,
                "reasoning": reasoning,
            });
            if let Some(rate) = rates::rate_for(model_id) {
                entry["rate"] = rate;
            }
            entry
        })
}

fn sync_derived_from_config(shared: &mut AcpShared) {
    let thought_opt = shared
        .config_options
        .iter()
        .find(|o| is_thought_option(o))
        .cloned();
    shared.thought_config_id = thought_opt
        .as_ref()
        .and_then(|o| o.get("id").and_then(Value::as_str))
        .map(str::to_owned);
    if let Some(thought) = thought_opt.as_ref() {
        let level = thought
            .get("currentValue")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        shared.thinking_level = level;
    }
    let has_reasoning = shared.thought_config_id.is_some();

    let model_opt = shared
        .config_options
        .iter()
        .find(|o| is_model_option(o))
        .cloned();
    shared.model_config_id = model_opt
        .as_ref()
        .and_then(|o| o.get("id").and_then(Value::as_str))
        .map(str::to_owned);
    if let Some(opt) = model_opt.as_ref() {
        let mut models = Vec::new();
        if let Some(values) = opt.get("options").and_then(Value::as_array) {
            for v in values {
                let id = v.get("value").and_then(Value::as_str).unwrap_or_default();
                if id.is_empty() {
                    continue;
                }
                let name = v.get("name").and_then(Value::as_str).unwrap_or(id);
                let mut entry = json!({
                    "provider": shared.tool_name,
                    "id": id,
                    "name": name,
                    "reasoning": has_reasoning,
                });
                if let Some(desc) = v
                    .get("description")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    entry["description"] = json!(desc);
                }
                if let Some(rate) = v.get("rate").filter(|rate| rate.is_object()) {
                    entry["rate"] = rate.clone();
                }
                models.push(entry);
            }
        }
        if !models.is_empty() {
            shared.models = models;
        }
        if let Some(current) = opt
            .get("currentValue")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            shared.model = Some(find_model_entry(
                &shared.models,
                &shared.tool_name,
                current,
                has_reasoning,
            ));
        }
    } else if has_reasoning {
        for m in &mut shared.models {
            m["reasoning"] = json!(true);
        }
        if let Some(m) = shared.model.as_mut() {
            m["reasoning"] = json!(true);
        }
    }
}

fn apply_setup_state(shared: &mut AcpShared, setup_result: &Value) {
    let mut options: Vec<Value> = setup_result
        .get("configOptions")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(normalize_config_option).collect())
        .unwrap_or_default();

    shared.mode_uses_legacy = false;
    if !options.iter().any(is_mode_option) {
        if let Some(mode_opt) = normalize_modes_option(setup_result) {
            options.push(mode_opt);
            shared.mode_uses_legacy = true;
        }
    }

    if !options.is_empty() {
        shared.config_options = options;
    } else if let Some(current_mode) = setup_result
        .get("modes")
        .and_then(|m| m.get("currentModeId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        apply_current_mode(shared, current_mode);
    }
    for params in std::mem::take(&mut shared.setup_updates) {
        if params["sessionId"]
            .as_str()
            .is_some_and(|id| id != shared.acp_session_id)
        {
            continue;
        }
        let update = &params["update"];
        if update["sessionUpdate"] == "config_option_update" {
            apply_config_option_update(shared, update);
        } else if let Some(mode) = update["currentModeId"].as_str() {
            apply_current_mode(shared, mode);
        }
    }

    sync_derived_from_config(shared);

    let has_reasoning = shared.thought_config_id.is_some();
    let (legacy_models, legacy_current_id) =
        extract_legacy_models(setup_result, &shared.tool_name, has_reasoning);
    if shared.model_config_id.is_none() {
        if !legacy_models.is_empty() {
            shared.models = legacy_models;
        }
        if let Some(current_id) = legacy_current_id {
            shared.model = Some(find_model_entry(
                &shared.models,
                &shared.tool_name,
                &current_id,
                has_reasoning,
            ));
        } else if shared.model.is_none() {
            shared.model = shared.models.first().cloned();
        }
    } else if shared.models.is_empty() && !legacy_models.is_empty() {
        shared.models = legacy_models;
    }
    shared.updated_at = now_ms();
}

fn apply_config_option_update(shared: &mut AcpShared, update: &Value) {
    if let Some(list) = update.get("configOptions").and_then(Value::as_array) {
        let mut next: Vec<Value> = list.iter().filter_map(normalize_config_option).collect();
        let incoming_has_mode = next.iter().any(is_mode_option);
        if incoming_has_mode {
            shared.mode_uses_legacy = false;
        } else if shared.mode_uses_legacy {
            if let Some(existing_mode) = shared
                .config_options
                .iter()
                .find(|o| is_mode_option(o))
                .cloned()
            {
                next.push(existing_mode);
            }
        }
        shared.config_options = next;
        sync_derived_from_config(shared);
        shared.updated_at = now_ms();
        return;
    }
    let single = update.get("configOption").unwrap_or(update);
    if let Some(opt) = normalize_config_option(single) {
        if is_mode_option(&opt) {
            shared.mode_uses_legacy = false;
        }
        let id = opt.get("id").and_then(Value::as_str).unwrap_or_default();
        if let Some(existing) = shared
            .config_options
            .iter_mut()
            .find(|o| o.get("id").and_then(Value::as_str) == Some(id))
        {
            *existing = opt;
        } else {
            shared.config_options.push(opt);
        }
        sync_derived_from_config(shared);
        shared.updated_at = now_ms();
    }
}

fn apply_current_mode(shared: &mut AcpShared, mode: &str) {
    if let Some(existing) = shared.config_options.iter_mut().find(|o| is_mode_option(o)) {
        existing["currentValue"] = json!(mode);
        shared.updated_at = now_ms();
    }
}

fn apply_available_commands(shared: &mut AcpShared, update: &Value) {
    let Some(list) = update.get("availableCommands").and_then(Value::as_array) else {
        return;
    };
    let commands: Vec<Value> = list
        .iter()
        .filter_map(|item| {
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let description = item
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Some(json!({
                "name": name,
                "description": description,
                "source": "acp",
            }))
        })
        .collect();
    shared.commands = commands;
    shared.updated_at = now_ms();
}

fn persist_archive_if_exists(engine: &AcpEngine, shared: &AcpShared) {
    preview::remember(engine, shared);
    if !shared.archive_path.is_empty() && Path::new(&shared.archive_path).is_file() {
        let _ = persist_archive(engine, shared);
    }
}

fn restore_session_config(engine: &AcpEngine, archive: &Value) -> Result<(), String> {
    let mut options: Vec<Value> = archive["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(normalize_config_option)
        .collect();
    if !options.iter().any(is_model_option) {
        if let Some(id) = archive["model"]["id"].as_str().filter(|id| !id.is_empty()) {
            options.push(json!({"id":"model", "category":"model", "currentValue":id}));
        }
    }
    if !options.iter().any(is_thought_option) {
        if let Some(level) = archive["thinkingLevel"]
            .as_str()
            .filter(|level| !level.is_empty())
        {
            options.push(
                json!({"id":"thought_level", "category":"thought_level", "currentValue":level}),
            );
        }
    }
    // 预设可能重置模型，模型可能重置思考档位，按依赖顺序恢复。
    options.sort_by_key(|opt| {
        if is_model_option(opt) {
            1
        } else if is_thought_option(opt) {
            2
        } else {
            0
        }
    });
    for saved in options {
        // 审批模式继续由工具的权限策略同步。
        if !permission_profile(&engine.tool).is_empty() && is_permission_mode(&saved) {
            continue;
        }
        let model = is_model_option(&saved);
        let thought = is_thought_option(&saved);
        let current = {
            let shared = engine.shared.lock().unwrap();
            shared
                .config_options
                .iter()
                .find(|opt| {
                    if model {
                        is_model_option(opt)
                    } else if thought {
                        is_thought_option(opt)
                    } else {
                        opt["id"] == saved["id"]
                    }
                })
                .cloned()
        };
        let value = &saved["currentValue"];
        let config_id = current
            .as_ref()
            .map(|opt| &opt["id"])
            .unwrap_or(&saved["id"]);
        if current
            .as_ref()
            .is_some_and(|opt| opt["currentValue"] == *value)
        {
            continue;
        }
        let result = if model {
            if engine
                .shared
                .lock()
                .unwrap()
                .model
                .as_ref()
                .is_some_and(|m| m["id"] == *value)
            {
                continue;
            }
            if let Some(reason) = current
                .as_ref()
                .and_then(|opt| opt["lockedReason"].as_str())
            {
                return Err(reason.to_owned());
            }
            model_for(engine, &json!({"modelId":value}))?
        } else if let Some(opt) = current.as_ref() {
            set_option(engine, &json!({"configId":opt["id"], "value":value}), false)?
        } else {
            continue;
        };
        let actual = if model {
            &result["state"]["model"]["id"]
        } else {
            result["state"]["configOptions"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|opt| opt["id"] == *config_id)
                .map(|opt| &opt["currentValue"])
                .unwrap_or(&Value::Null)
        };
        if actual != value {
            return Err(format!("代理未接受配置项 {} 的历史值 {value}", saved["id"]));
        }
    }
    Ok(())
}

fn initialize_params(tool: &AcpToolConfig) -> Value {
    let mut params = json!({
        "protocolVersion": ACP_PROTOCOL_VERSION,
        "clientCapabilities": {
            "fs": { "readTextFile": false, "writeTextFile": false },
            "terminal": false
        },
        "clientInfo": { "name": "PiDeck", "version": env!("CARGO_PKG_VERSION") }
    });
    if settings::preset_id(tool) == Some("codebuddy") {
        params["clientCapabilities"]["_meta"] = json!({
            "codebuddy.ai": { "mainAgentSupport": true, "modelCallMetrics": true }
        });
    }
    params
}

fn spawn_engine(
    project_id: &str,
    cwd: &str,
    tool: AcpToolConfig,
    resume: Option<AcpSessionMeta>,
    state_dir: &Path,
    require_resume: bool,
) -> Result<Arc<AcpEngine>, String> {
    let cwd_path = Path::new(cwd);
    if !cwd_path.is_dir() {
        return Err(format!("项目目录不存在：{cwd}"));
    }
    let mut cmd = build_process(&tool, cwd_path);
    let network =
        crate::network::load(state_dir)?.launch(&mut cmd, &format!("acp:{}", tool.id), false)?;
    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "无法启动 ACP 工具「{}」（{}）：{e}",
            tool.name, tool.command
        )
    })?;
    let stdin_raw = child
        .stdin
        .take()
        .ok_or_else(|| "无法连接 ACP stdin".to_owned())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法连接 ACP stdout".to_owned())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "无法连接 ACP stderr".to_owned())?;

    let stdin = Arc::new(Mutex::new(Some(stdin_raw)));
    let pending: Arc<Mutex<HashMap<u64, Sender<Value>>>> = Arc::new(Mutex::new(HashMap::new()));
    let shared = Arc::new(Mutex::new(AcpShared::new()));
    let closed = Arc::new(AtomicBool::new(false));
    let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));

    if let Some(meta) = resume.as_ref() {
        let mut s = shared.lock().unwrap();
        s.tool_name = tool.name.clone();
        s.session_id = Some(meta.id.clone());
        s.acp_session_id = meta.acp_session_id.clone();
        s.archive_path = meta.archive_path.clone();
        s.title = Some(meta.title.clone());
        s.created_at = meta.created_at;
    } else {
        let mut s = shared.lock().unwrap();
        s.tool_name = tool.name.clone();
        s.session_id = Some(new_session_id());
        s.created_at = now_ms();
        s.archive_path = String::new();
    }

    let codex_state = if codex::is_codex(&tool) {
        Some(Arc::new(codex::CodexShared::new()))
    } else {
        None
    };
    spawn_reader(
        (state_dir.to_path_buf(), tool.clone()),
        stdout,
        stdin.clone(),
        pending.clone(),
        shared.clone(),
        stderr_tail.clone(),
        closed.clone(),
        codex_state.clone(),
    );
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

    let session_cwd = resume
        .as_ref()
        .map(|meta| meta.cwd.trim().to_owned())
        .filter(|value| !value.is_empty() && (require_resume || Path::new(value).is_dir()))
        .unwrap_or_else(|| cwd.to_owned());

    let engine = Arc::new(AcpEngine {
        network,
        id: NEXT_ENGINE_ID.fetch_add(1, Ordering::Relaxed),
        project_id: project_id.to_owned(),
        cwd: cwd.to_owned(),
        session_cwd: session_cwd.clone(),
        tool: tool.clone(),
        state_dir: state_dir.to_path_buf(),
        stdin,
        prompt_order: Mutex::new(()),
        child: Mutex::new(child),
        pending,
        shared: shared.clone(),
        closed,
        capabilities: Mutex::new(Value::Null),
        synced_permission: Mutex::new(None),
        codex: codex_state,
    });

    // 握手：initialize → session/new | session/load
    let init = engine
        .request("initialize", initialize_params(&tool), HANDSHAKE_TIMEOUT)
        .map_err(|err| {
            let tail = stderr_tail_text(&stderr_tail);
            engine.stop();
            let suffix = if tail.trim().is_empty() {
                String::new()
            } else {
                format!("\n{tail}")
            };
            format!("ACP 握手失败：{err}{suffix}")
        })?;
    let protocol = init
        .get("protocolVersion")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if protocol != ACP_PROTOCOL_VERSION {
        engine.stop();
        return Err(format!("不支持的 ACP 协议版本：{protocol}"));
    }
    let caps = init
        .get("agentCapabilities")
        .cloned()
        .unwrap_or_else(|| json!({}));
    shared.lock().unwrap().supports_images = caps["promptCapabilities"]["image"] == true;
    let load_supported = caps
        .get("loadSession")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let mut resumed = false;
    let mut setup_result = Value::Null;
    let mut fallback_notice = false;
    let mut replay_updated = false;
    let mut saved_config = None;
    if let Some(meta) = resume.as_ref() {
        // 归档消息用于继续追加，配置留待握手取得实时状态后向代理恢复。
        if let Some(payload) = load_archive_meta(&meta.archive_path) {
            let messages = payload
                .get("messages")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut s = shared.lock().unwrap();
            s.messages = messages;
            if let Some(stats) = payload.get("stats") {
                s.usage.restore(stats);
            }
            saved_config = Some(payload);
        }
        if load_supported {
            shared.lock().unwrap().replay = ReplayState {
                active: true,
                ..Default::default()
            };
            let load_result = engine.request(
                "session/load",
                json!({ "sessionId": meta.acp_session_id, "cwd": session_cwd, "mcpServers": [] }),
                HANDSHAKE_TIMEOUT,
            );
            match load_result {
                Ok(result) => {
                    resumed = true;
                    setup_result = result;
                    let mut s = shared.lock().unwrap();
                    s.replay.active = false;
                    let ts = now_ms();
                    flush_replay_user(&mut s, ts);
                    flush_replay_assistant(&mut s, ts);
                    let replayed = std::mem::take(&mut s.replay.messages);
                    s.replay = ReplayState::default();
                    if !replayed.is_empty() {
                        // agent 在 session/load 期间重放的完整历史优先于旧本地归档。
                        s.messages = replayed;
                        replay_updated = true;
                    }
                }
                Err(err) if require_resume => {
                    engine.stop();
                    return Err(format!("ACP 原会话恢复失败：{err}"));
                }
                Err(_) => {
                    // 重放数据尚未并入 messages，丢弃这次重放即可保留预先加载的归档。
                    shared.lock().unwrap().replay = ReplayState::default();
                    fallback_notice = true;
                }
            }
        } else {
            fallback_notice = true;
        }
    }
    if fallback_notice && require_resume {
        engine.stop();
        return Err("原 ACP 工具不支持 session/load，无法恢复指定会话".into());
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

    {
        let mut s = shared.lock().unwrap();
        apply_setup_state(&mut s, &setup_result);
        s.status = "ready".to_owned();
        s.updated_at = now_ms();
        // 配置恢复完成前暂停归档写入，失败重试仍能读到上次的完整选择。
        s.archive_path.clear();
    }
    *engine.capabilities.lock().unwrap() = caps;
    if let Err(err) = sync_permission(&engine) {
        engine
            .shared
            .lock()
            .unwrap()
            .push(json!({"kind":"notice", "tone":"warning", "text":err}));
    }
    if let Some(archive) = saved_config {
        if let Err(err) = restore_session_config(&engine, &archive) {
            engine.stop();
            return Err(format!("恢复 ACP 会话配置失败：{err}"));
        }
    }
    let should_persist_archive = {
        let mut s = shared.lock().unwrap();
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
        replay_updated || (resume.is_some() && Path::new(&s.archive_path).is_file())
    };
    if should_persist_archive {
        let snapshot = shared.lock().unwrap().clone();
        let _ = persist_archive(&engine, &snapshot);
    }

    preview::remember(&engine, &shared.lock().unwrap());
    Ok(engine)
}

fn load_resume_meta(state_dir: &Path, session_id: &str) -> Result<AcpSessionMeta, String> {
    registry_sessions(state_dir)
        .into_iter()
        .find(|meta| meta.id == session_id)
        .ok_or_else(|| format!("未找到 ACP 会话：{session_id}"))
}

/// 打开（或复用）一个 ACP 会话。返回结构与 pi 的 chat.open 对齐。
pub fn open(body: &Value, state_dir: &Path, root: &Path) -> Result<Value, String> {
    remote::open_in(body, state_dir, Some(root))
}

fn prepare(
    body: &Value,
    state_dir: &Path,
    session_id: Option<&str>,
    catalog: Option<AcpSessionMeta>,
) -> Result<(AcpToolConfig, Option<AcpSessionMeta>), String> {
    let resume = match (session_id, catalog) {
        (Some(id), Some(mut meta)) => {
            if let Ok(saved) = load_resume_meta(state_dir, id) {
                if saved.project_id != meta.project_id
                    || saved.tool_id != meta.tool_id
                    || saved.acp_session_id != meta.acp_session_id
                {
                    return Err("ACP 归档与原会话身份不匹配".into());
                }
                if archive_is_within_state(state_dir, &saved.archive_path) {
                    meta.archive_path = saved.archive_path;
                }
            }
            Some(meta)
        }
        (Some(id), None) => Some(load_resume_meta(state_dir, id)?),
        (None, _) => None,
    };
    let tool_id = if let Some(meta) = resume.as_ref() {
        if !meta.tool_id.is_empty() {
            meta.tool_id.clone()
        } else {
            body.get("acpToolId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        }
    } else {
        body.get("acpToolId")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| settings::load(state_dir).default_acp_tool_id)
    };
    if tool_id.trim().is_empty() {
        return Err("还没有配置默认 ACP 工具，请到设置 → ACP 工具添加并设为默认".to_owned());
    }
    let tool = find_tool(state_dir, &tool_id)?;

    Ok((tool, resume))
}

/// ACP 桌面引擎独立于 pi 的运行时池，不能参与 pi 的回收或定向操作。
fn runtime_json(engine: &AcpEngine) -> Value {
    let alive = engine.alive();
    let s = engine.shared.lock().unwrap();
    json!({
        "runtimeId": engine.id, "backend": "acp", "projectId": engine.project_id, "alive": alive,
        "sessionId": s.session_id, "status": s.status, "streaming": s.streaming,
        "attention": s.attention(), "error": s.error, "updatedAt": s.updated_at,
    })
}

pub(super) fn notification_runtime() -> Option<Value> {
    let engine = desktop()?;
    Some(runtime_json(&engine))
}

/// 全部常驻桌面 ACP 引擎快照（含后台会话），供 tab / 侧栏按会话展示状态。
pub(crate) fn desktop_runtimes() -> Vec<Value> {
    remote::retained_desktop()
        .iter()
        .map(|e| runtime_json(e))
        .collect()
}

pub fn poll(body: &Value) -> Result<Value, String> {
    let Some(engine) = desktop() else {
        let since = body.get("since").and_then(Value::as_u64).unwrap_or(0);
        return Ok(
            json!({ "cursor": since, "events": [], "state": { "status": "idle", "streaming": false }, "models": [] }),
        );
    };
    poll_for(&engine, body)
}

fn poll_for(engine: &AcpEngine, body: &Value) -> Result<Value, String> {
    let since = body.get("since").and_then(Value::as_u64).unwrap_or(0);
    let shared = engine.shared.lock().unwrap();
    let first_cursor = shared.cursor.saturating_sub(shared.events.len() as u64);
    let skipped = since < first_cursor;
    let events: Vec<Value> = shared
        .events
        .iter()
        .enumerate()
        .filter_map(|(idx, event)| {
            let cursor = first_cursor + idx as u64 + 1;
            if cursor > since {
                Some(event.clone())
            } else {
                None
            }
        })
        .collect();
    Ok(json!({
        "cursor": shared.cursor,
        "events": events,
        "skipped": skipped,
        "state": shared.to_json(),
        "models": shared.models,
        "commands": shared.commands,
    }))
}

pub fn state() -> Result<Value, String> {
    let Some(engine) = desktop() else {
        return Ok(
            json!({ "state": { "status": "idle", "streaming": false }, "models": [], "commands": [] }),
        );
    };
    let shared = engine.shared.lock().unwrap();
    Ok(
        json!({ "cursor": shared.cursor, "state": shared.to_json(), "models": shared.models, "commands": shared.commands }),
    )
}

fn finish_prompt(
    engine: &AcpEngine,
    response: Result<Value, String>,
    learning: Option<crate::memory::Learning>,
) {
    let mut shared = engine.shared.lock().unwrap();
    if !shared.streaming
        && shared.turn_blocks.is_empty()
        && shared
            .events
            .iter()
            .rev()
            .take(3)
            .all(|e| e.get("kind").and_then(Value::as_str) != Some("assistant_start"))
    {
        return;
    }
    if engine.closed.load(Ordering::SeqCst) {
        return;
    }
    settle_prompt(engine, &mut shared, response, learning);
}

fn settle_prompt(
    engine: &AcpEngine,
    shared: &mut AcpShared,
    response: Result<Value, String>,
    learning: Option<crate::memory::Learning>,
) {
    shared.permissions.clear();
    if !shared.cancelling
        && response
            .as_ref()
            .is_ok_and(|v| v["stopReason"] == "end_turn")
        && let Some(learning) = learning
    {
        let _ = learning.commit(
            &format!("acp:{}", engine.tool.id),
            Some(&shared.acp_session_id),
        );
    }
    shared.cancelling = true;
    let succeeded = response
        .as_ref()
        .is_ok_and(|v| !matches!(v["stopReason"].as_str(), Some("cancelled" | "error")));
    shared.usage.finish_turn(response.as_ref().ok(), succeeded);
    let assistant_id = shared.assistant_id.clone();
    let blocks = shared.turn_blocks.clone();
    let (stop_reason, error_text) = match response {
        Ok(result) => {
            let reason = result
                .get("stopReason")
                .and_then(Value::as_str)
                .unwrap_or("end_turn")
                .to_owned();
            (reason, None)
        }
        Err(err) => ("error".to_owned(), Some(err)),
    };
    let aborted = stop_reason == "cancelled";
    // 先归档落盘再发 settled，确保前端收到结算后立刻刷新会话列表时就能认领到新会话。
    let ts = now_ms();
    let arch_messages = archive_messages_from_blocks(&blocks, &assistant_id, ts, &stop_reason);
    shared.messages.extend(arch_messages);
    shared.turn_blocks.clear();
    let _ = persist_archive(engine, shared);
    shared.push(json!({
        "kind": "assistant_end",
        "id": assistant_id,
        "blocks": blocks,
        "stopReason": stop_reason,
        "errorMessage": error_text,
    }));
    if let Some(err) = error_text.as_ref() {
        shared.push(
            json!({ "kind": "notice", "tone": "danger", "text": format!("ACP 回合失败：{err}") }),
        );
        shared.error = Some(err.clone());
    }
    shared.push(json!({ "kind": "settled", "aborted": aborted }));
}

pub fn send(body: &Value) -> Result<Value, String> {
    let engine = if let Some(id) = body["runtimeId"]
        .as_u64()
        .filter(|_| body["backend"] == "acp")
    {
        remote::desktop_by_id(id)
    } else {
        desktop()
    };
    send_for(engine.ok_or("原 ACP 会话已关闭，请重新打开")?, body)
}

// session/prompt 不设墙钟超时：长推理、长时间工具执行和等待人工审批都可能远超固定分钟数。
// 进程退出时 reader 会清空 pending 关闭通道；手动取消或关闭 Agent 负责主动终止卡住的回合。
fn send_for(engine: Arc<AcpEngine>, body: &Value) -> Result<Value, String> {
    let images = match body.get("images") {
        None => Vec::new(),
        Some(Value::Array(images)) => crate::chat::checked_images(images.iter())?,
        _ => return Err("每条消息最多添加 4 张图片".into()),
    };
    if !images.is_empty() {
        if !engine.shared.lock().unwrap().supports_images {
            return Err("当前 ACP 工具未声明支持图片，请切换支持图片的工具".into());
        }
        if body["message"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .starts_with('/')
        {
            return Err("斜杠命令不能携带图片".into());
        }
    }
    let message = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    if message.is_empty() && images.is_empty() {
        return Err("消息不能为空".to_owned());
    }
    if engine.shared.lock().unwrap().streaming {
        return Err("当前回复尚未结束".into());
    }
    if engine.network.stale(
        &crate::network::load(&engine.state_dir)?,
        &format!("acp:{}", engine.tool.id),
    ) {
        return Err("网络策略已变化，请重启 Agent 后再试".into());
    }
    sync_permission(&engine)?;
    let (wire, learning) = crate::memory::prepare(&engine.state_dir, &engine.project_id, &message);
    let learning = learning.filter(|_| body["expandedPaste"] != true && images.is_empty());
    // 独立锁约束 prompt/cancel 线序；管道写入不能持有 reader 处理通知所需的 shared 锁。
    let _prompt = engine.prompt_order.lock().unwrap();
    let mut shared = engine.shared.lock().unwrap();
    if engine.closed.load(Ordering::SeqCst) {
        return Err("ACP 会话已关闭，请重新打开".to_owned());
    }
    let acp_session_id = {
        if shared.streaming {
            return Err("当前回复尚未结束".to_owned());
        }
        shared.cancelling = false;
        if shared.acp_session_id.is_empty() {
            return Err("ACP 会话尚未就绪".to_owned());
        }
        shared.error = None;
        shared.streaming = true;
        shared.status = "streaming".to_owned();
        shared.task_clock.begin();
        shared.usage.begin_turn();
        shared.turn_blocks.clear();
        shared.assistant_id = format!("acp-assistant-{}", NEXT_RID.fetch_add(1, Ordering::Relaxed));
        shared.push(json!({ "kind": "agent_start" }));
        let assistant_id = shared.assistant_id.clone();
        shared.push(json!({ "kind": "assistant_start", "id": assistant_id }));
        shared.messages.push(json!({
            "id": format!("acp-user-{}", NEXT_RID.fetch_add(1, Ordering::Relaxed)),
            "role": "user",
            "text": message,
            "images": images,
            "timestamp": now_ms(),
        }));
        if shared.title.is_none() {
            shared.title = Some(if message.is_empty() {
                "图片消息".to_owned()
            } else {
                compact_title(&message)
            });
        }
        shared.acp_session_id.clone()
    };

    drop(shared);
    if let Some(cx) = engine.codex.clone() {
        // 持有 prompt_order 直到登记回合，避免紧随发送的停止找不到目标。
        {
            let snapshot = engine.shared.lock().unwrap();
            if snapshot.messages.len() == 1 {
                let _ = persist_archive(&engine, &snapshot);
            }
        }
        return codex::start_turn(
            engine.clone(),
            cx,
            wire.unwrap_or(message),
            images,
            learning,
        );
    }
    let id = NEXT_RID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<Value>();
    engine.pending.lock().unwrap().insert(id, tx);
    let mut prompt = Vec::new();
    let text = wire.unwrap_or(message);
    if !text.is_empty() {
        prompt.push(json!({ "type": "text", "text": text }));
    }
    prompt.extend(images);
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/prompt",
        "params": {
            "sessionId": acp_session_id,
            "prompt": prompt,
        }
    });
    if let Err(err) = write_line(&engine.stdin, &payload) {
        engine.pending.lock().unwrap().remove(&id);
        let mut shared = engine.shared.lock().unwrap();
        shared.streaming = false;
        shared.task_clock = Default::default();
        shared.usage.cancel_turn();
        shared.status = "ready".to_owned();
        return Err(err);
    }
    drop(_prompt);
    {
        // 首轮就可能等待审批；重连先按目录查历史，此时还没有 settled。
        let shared = engine.shared.lock().unwrap();
        if shared.messages.len() == 1 {
            let _ = persist_archive(&engine, &shared);
        }
    }
    let waiter_engine = engine.clone();
    std::thread::spawn(move || {
        let response = match rx.recv() {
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
                waiter_engine.pending.lock().unwrap().remove(&id);
                {
                    let mut shared = waiter_engine.shared.lock().unwrap();
                    if waiter_engine.closed.load(Ordering::SeqCst) {
                        return;
                    }
                    shared.cancelling = true;
                    shared.status = "error".to_owned();
                    if shared.error.is_none() {
                        shared.error = Some("ACP 进程已意外退出".to_owned());
                    }
                }
                // 尚未确认取消的进程不能复用：旧轮尾部通知没有回合 ID，可能混入下一轮。
                waiter_engine.stop();
                return;
            }
        };
        finish_prompt(&waiter_engine, response, learning);
    });
    Ok(json!({ "ok": true, "disposition": Value::Null }))
}

pub fn respond_permission(body: &Value) -> Result<Value, String> {
    permission_for(desktop().ok_or("还没有打开 ACP 会话")?.as_ref(), body)
}

fn permission_for(engine: &AcpEngine, body: &Value) -> Result<Value, String> {
    let id = body
        .get("id")
        .and_then(|v| {
            v.as_str()
                .map(str::to_owned)
                .or_else(|| v.as_u64().map(|n| n.to_string()))
        })
        .ok_or_else(|| "缺少权限请求 id".to_owned())?;
    let option_id = body
        .get("optionId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    if option_id.is_empty() {
        return Err("缺少权限选项 optionId".to_owned());
    }
    let mut shared = engine.shared.lock().unwrap();
    let (index, option) = shared.permission(&id, &option_id)?;
    let kind = option["kind"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let rejected = kind.contains("reject") || kind.contains("deny");
    let pending = &shared.permissions[index];
    if engine.codex.is_some() {
        codex::write_permission_reply(&engine.stdin, &pending.request_id, &option_id)?;
    } else {
        write_line(
            &engine.stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": pending.request_id,
                "result": { "outcome": { "outcome": "selected", "optionId": option_id } }
            }),
        )?;
    }
    let pending = shared.permissions.remove(index);
    shared.push(json!({ "kind": "permission_resolved", "id": id, "optionId": option_id }));
    shared.push(json!({
        "kind": "notice",
        "tone": if rejected { "warning" } else { "muted" },
        "text": format!("{}：{}", if rejected { "已拒绝" } else { "已允许" }, pending.event["title"].as_str().unwrap_or_default()),
    }));
    Ok(json!({ "ok": true }))
}

pub fn interrupt(id: u64) -> Result<Value, String> {
    let engine = remote::desktop_by_id(id).ok_or("原 ACP 会话已关闭，请重新打开")?;
    abort_for(&engine)
}

pub fn abort() -> Result<Value, String> {
    let Some(engine) = desktop() else {
        return Ok(json!({ "ok": true }));
    };
    abort_for(&engine)
}

fn abort_for(engine: &Arc<AcpEngine>) -> Result<Value, String> {
    let _prompt = engine.prompt_order.lock().unwrap();
    let (acp_session_id, requests) = {
        let mut shared = engine.shared.lock().unwrap();
        if engine.codex.is_some() && shared.streaming && !shared.cancelling {
            codex::watch_turn_end(engine.clone(), shared.assistant_id.clone(), None);
        }
        shared.cancelling = true;
        let requests = std::mem::take(&mut shared.permissions);
        for request in &requests {
            shared.push(
                json!({"kind":"permission_resolved", "id":request.event["id"], "optionId":null}),
            );
        }
        (shared.acp_session_id.clone(), requests)
    };
    if let Some(cx) = &engine.codex {
        for request in requests {
            let _ = codex::write_permission_reply(&engine.stdin, &request.request_id, "cancel");
        }
        return codex::interrupt_turn(engine, cx);
    }
    for request in requests {
        let _ = write_line(
            &engine.stdin,
            &json!({"jsonrpc":"2.0", "id":request.request_id,
            "result":{"outcome":{"outcome":"cancelled"}}}),
        );
    }
    if !acp_session_id.is_empty() {
        engine.notify(
            "session/cancel",
            json!({ "sessionId": acp_session_id, "reason": "user_stop" }),
        )?;
    }
    Ok(json!({ "ok": true }))
}

pub fn set_model(body: &Value) -> Result<Value, String> {
    model_for(desktop().ok_or("还没有打开 ACP 会话")?.as_ref(), body)
}

fn model_for(engine: &AcpEngine, body: &Value) -> Result<Value, String> {
    let model_id = body
        .get("modelId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    if model_id.is_empty() {
        return Err("缺少 modelId".to_owned());
    }
    let (acp_session_id, model_config_id) = {
        let shared = engine.shared.lock().unwrap();
        (
            shared.acp_session_id.clone(),
            shared.model_config_id.clone(),
        )
    };
    let result = if let Some(config_id) = model_config_id.as_deref() {
        match engine.request(
            "session/set_config_option",
            json!({ "sessionId": acp_session_id, "configId": config_id, "value": model_id }),
            Duration::from_secs(15),
        ) {
            Ok(res) => res,
            Err(err) if err.contains("（-32601）") => engine.request(
                "session/set_model",
                json!({ "sessionId": acp_session_id, "modelId": model_id }),
                Duration::from_secs(15),
            )?,
            Err(err) => return Err(err),
        }
    } else {
        match engine.request(
            "session/set_model",
            json!({ "sessionId": acp_session_id, "modelId": model_id }),
            Duration::from_secs(15),
        ) {
            Ok(res) => res,
            Err(err) if err.contains("（-32601）") => engine.request(
                "session/set_config_option",
                json!({ "sessionId": acp_session_id, "configId": "model", "value": model_id }),
                Duration::from_secs(15),
            )?,
            Err(err) => return Err(err),
        }
    };
    let snapshot = {
        let mut shared = engine.shared.lock().unwrap();
        if result.get("configOptions").is_some() {
            apply_config_option_update(&mut shared, &result);
        } else {
            let has_reasoning = shared.thought_config_id.is_some();
            if let Some(opt) = shared
                .config_options
                .iter_mut()
                .find(|o| is_model_option(o))
            {
                opt["currentValue"] = json!(model_id);
            }
            shared.model = Some(find_model_entry(
                &shared.models,
                &shared.tool_name,
                &model_id,
                has_reasoning,
            ));
            shared.updated_at = now_ms();
        }
        shared.clone()
    };
    persist_archive_if_exists(engine, &snapshot);
    Ok(json!({ "ok": true, "state": snapshot.to_json(), "models": snapshot.models }))
}

pub fn set_thinking(body: &Value) -> Result<Value, String> {
    thinking_for(desktop().ok_or("还没有打开 ACP 会话")?.as_ref(), body)
}

fn thinking_for(engine: &AcpEngine, body: &Value) -> Result<Value, String> {
    let level = body
        .get("level")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    if level.is_empty() {
        return Err("缺少 thinking level".to_owned());
    }
    let (acp_session_id, config_id) = {
        let shared = engine.shared.lock().unwrap();
        (
            shared.acp_session_id.clone(),
            shared
                .thought_config_id
                .clone()
                .unwrap_or_else(|| "thought_level".to_owned()),
        )
    };
    let result = engine.request(
        "session/set_config_option",
        json!({ "sessionId": acp_session_id, "configId": config_id, "value": level }),
        Duration::from_secs(10),
    )?;
    let snapshot = {
        let mut shared = engine.shared.lock().unwrap();
        if result.get("configOptions").is_some() {
            apply_config_option_update(&mut shared, &result);
        } else {
            if let Some(opt) = shared
                .config_options
                .iter_mut()
                .find(|o| is_thought_option(o))
            {
                opt["currentValue"] = json!(level);
            }
            shared.thinking_level = Some(level);
            shared.updated_at = now_ms();
        }
        shared.clone()
    };
    persist_archive_if_exists(engine, &snapshot);
    Ok(json!({ "ok": true, "state": snapshot.to_json(), "models": snapshot.models }))
}

pub fn set_config_option(body: &Value) -> Result<Value, String> {
    config_option_for(desktop().ok_or("还没有打开 ACP 会话")?.as_ref(), body)
}

fn saved_permission(dir: &Path, original: &AcpToolConfig) -> Option<String> {
    let tool = find_tool(dir, &original.id).ok()?;
    (tool.created_at == original.created_at
        && tool.command == original.command
        && tool.args == original.args
        && tool.env == original.env)
        .then_some(tool.permission_level)
}

fn permission_profile(tool: &AcpToolConfig) -> &'static [(&'static str, &'static str)] {
    match settings::preset_id(tool) {
        Some("codebuddy" | "claude-agent") => &[
            ("read-only", "plan"),
            ("ask", "default"),
            ("accept-edits", "acceptEdits"),
            ("auto", "auto"),
            ("bypass", "bypassPermissions"),
        ],
        Some("codex") => &[
            ("read-only", "read-only"),
            ("ask", "workspace-write"),
            ("auto", "agent"),
            ("bypass", "agent-full-access"),
        ],
        Some("antigravity") => &[
            ("read-only", "plan"),
            ("ask", "default"),
            ("accept-edits", "accept-edits"),
        ],
        _ => &[],
    }
}

fn is_permission_mode(opt: &Value) -> bool {
    matches!(
        opt["id"].as_str(),
        Some("mode" | "permission_mode" | "permissionMode")
    )
}

// 只同步代理明确提供的权限枚举；不能把任务、工具或沙箱配置当成审批档位。
fn sync_permission(engine: &AcpEngine) -> Result<(), String> {
    let profile = permission_profile(&engine.tool);
    if profile.is_empty() {
        return Ok(());
    }
    let mut synced = engine.synced_permission.lock().unwrap();
    let level = saved_permission(&engine.state_dir, &engine.tool).unwrap_or_else(|| "ask".into());
    let change = {
        let mut state = engine.shared.lock().unwrap();
        if state
            .permission_override
            .as_ref()
            .is_some_and(|(base, _)| base == &level)
        {
            return Ok(());
        }
        state.permission_override = None;
        if synced.as_ref() == Some(&level) {
            return Ok(());
        }
        // 部分代理在握手后才通知权限选项，不能提前记为已同步。
        let Some(opt) = state.config_options.iter().find(|o| is_permission_mode(o)) else {
            *synced = None;
            return Ok(());
        };
        // 没有原生跳过档的代理先退出只读等限制模式，再由客户端逐次代答。
        let Some((_, target)) = profile
            .iter()
            .find(|(key, _)| *key == level)
            .or_else(|| profile.iter().find(|(key, _)| *key == "ask"))
        else {
            return Ok(());
        };
        (opt["currentValue"] != *target
            && opt["options"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v["value"] == *target)))
        .then(|| json!({"configId":opt["id"], "value":target}))
    };
    if let Some(body) = change {
        if let Err(err) = set_option(engine, &body, false) {
            if level != "bypass" {
                return Err(format!("同步 ACP 审批策略失败：{err}"));
            }
            engine
                .shared
                .lock()
                .unwrap()
                .push(json!({"kind":"notice", "tone":"warning",
                "text":format!("代理未接受权限模式，将由 PiDeck 代答审批：{err}")}));
        }
    }
    *synced = Some(level);
    Ok(())
}

fn config_option_for(engine: &AcpEngine, body: &Value) -> Result<Value, String> {
    let _serial = engine.synced_permission.lock().unwrap();
    set_option(engine, body, true)
}

fn set_option(engine: &AcpEngine, body: &Value, manual: bool) -> Result<Value, String> {
    let config_id = body
        .get("configId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    if config_id.is_empty() {
        return Err("缺少 configId".to_owned());
    }
    let value = body.get("value").cloned().unwrap_or(Value::Null);
    if !value.is_string() && !value.is_boolean() {
        return Err("缺少有效的配置项值".to_owned());
    }
    let (acp_session_id, use_legacy_mode) = {
        let shared = engine.shared.lock().unwrap();
        let opt = shared
            .config_options
            .iter()
            .find(|o| o["id"] == config_id)
            .ok_or("当前代理没有此配置项")?;
        if let Some(reason) = opt["lockedReason"].as_str() {
            return Err(reason.to_owned());
        }
        if (opt["type"] == "boolean") != value.is_boolean()
            || value.is_string()
                && !opt["options"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v["value"] == value))
        {
            return Err("该代理不支持此配置值".into());
        }
        (
            shared.acp_session_id.clone(),
            shared.mode_uses_legacy && config_id == "mode",
        )
    };
    let result = if use_legacy_mode {
        let mode_id = value.as_str().ok_or("模式值必须是字符串")?;
        engine.request(
            "session/set_mode",
            json!({ "sessionId": acp_session_id, "modeId": mode_id }),
            Duration::from_secs(15),
        )?
    } else {
        let mut params =
            json!({ "sessionId": acp_session_id, "configId": config_id, "value": value });
        if value.is_boolean() {
            params["type"] = json!("boolean");
        }
        engine.request("session/set_config_option", params, Duration::from_secs(15))?
    };
    let snapshot = {
        let mut shared = engine.shared.lock().unwrap();
        if result.get("configOptions").is_some() {
            apply_config_option_update(&mut shared, &result);
        } else if use_legacy_mode {
            if let Some(mode) = result["currentModeId"].as_str().or_else(|| value.as_str()) {
                apply_current_mode(&mut shared, mode);
            }
        } else {
            if let Some(opt) = shared
                .config_options
                .iter_mut()
                .find(|o| o.get("id").and_then(Value::as_str) == Some(config_id.as_str()))
            {
                opt["currentValue"] = value;
            }
            sync_derived_from_config(&mut shared);
            shared.updated_at = now_ms();
        }
        if manual && !permission_profile(&engine.tool).is_empty() {
            if let Some(opt) = shared
                .config_options
                .iter()
                .find(|o| o["id"] == config_id && is_permission_mode(o))
            {
                let chosen = permission_profile(&engine.tool)
                    .iter()
                    .find(|(_, mode)| opt["currentValue"] == *mode)
                    .map(|(level, _)| *level)
                    .unwrap_or("ask");
                shared.permission_override = saved_permission(&engine.state_dir, &engine.tool)
                    .map(|base| (base, chosen.to_owned()));
            }
        }
        shared.clone()
    };
    persist_archive_if_exists(engine, &snapshot);
    Ok(json!({ "ok": true, "state": snapshot.to_json(), "models": snapshot.models }))
}

pub fn sync() -> Result<Value, String> {
    let Some(engine) = desktop() else {
        return Ok(json!({ "state": { "status": "idle", "streaming": false } }));
    };
    Ok(json!({ "state": engine.state_json() }))
}

pub fn close() -> Result<Value, String> {
    shutdown_current();
    Ok(json!({ "ok": true }))
}

pub fn close_target(body: &Value) -> Result<Value, String> {
    Ok(json!({ "ok": true, "closed": remote::close_desktop(body) }))
}

// ---------------------------------------------------------------------------
// 外部 ACP 会话发现（session/list）与导入
// ---------------------------------------------------------------------------

const DISCOVERY_MAX_PAGES: usize = 100;
const DISCOVERY_MAX_PAGE_SESSIONS: usize = 1000;
const DISCOVERY_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

fn path_form(text: &str) -> String {
    let mut value = text.trim().replace('\\', "/");
    if let Some(rest) = value.strip_prefix("//?/UNC/") {
        value = format!("//{rest}");
    } else if let Some(rest) = value.strip_prefix("//?/") {
        value = rest.to_owned();
    }
    while value.len() > 1 && value.ends_with('/') {
        value.pop();
    }
    #[cfg(windows)]
    {
        value = value.to_lowercase();
    }
    value
}

fn cwd_within_project(project: &str, cwd: &str) -> bool {
    let cwd = cwd.trim();
    if project.trim().is_empty() || cwd.is_empty() {
        return false;
    }
    if let (Ok(project_path), Ok(cwd_path)) = (
        Path::new(project).canonicalize(),
        Path::new(cwd).canonicalize(),
    ) {
        if cwd_path.starts_with(&project_path) {
            return true;
        }
    }
    matches_project_path(project, cwd)
}

/// 列表只做路径预筛，不逐条访问磁盘；实际恢复前还须核对规范路径。
pub(crate) fn matches_project_path(project: &str, cwd: &str) -> bool {
    let project_form = path_form(project);
    let cwd_form = path_form(cwd);
    !project_form.is_empty()
        && (cwd_form == project_form || cwd_form.starts_with(&format!("{project_form}/")))
}

fn days_from_civil(mut year: i64, month: i64, day: i64) -> i64 {
    year -= if month <= 2 { 1 } else { 0 };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let mp = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn parse_iso_ms(text: &str) -> Option<f64> {
    let text = text.trim();
    if text.len() < 19 || !text.is_ascii() {
        return None;
    }
    let bytes = text.as_bytes();
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || (bytes[10] != b'T' && bytes[10] != b' ')
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    let year: i64 = text.get(0..4)?.parse().ok()?;
    let month: i64 = text.get(5..7)?.parse().ok()?;
    let day: i64 = text.get(8..10)?.parse().ok()?;
    let hour: i64 = text.get(11..13)?.parse().ok()?;
    let minute: i64 = text.get(14..16)?.parse().ok()?;
    let second: i64 = text.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let mut idx = 19usize;
    let mut frac = 0.0f64;
    let mut scale = 0.1f64;
    if idx < bytes.len() && bytes[idx] == b'.' {
        idx += 1;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            frac += (bytes[idx] - b'0') as f64 * scale;
            scale *= 0.1;
            idx += 1;
        }
    }
    let mut offset_minutes = 0i64;
    if idx < bytes.len() {
        match bytes[idx] {
            b'Z' | b'z' => {}
            b'+' | b'-' => {
                if bytes.len() < idx + 6 || bytes[idx + 3] != b':' {
                    return None;
                }
                let oh: i64 = text.get(idx + 1..idx + 3)?.parse().ok()?;
                let om: i64 = text.get(idx + 4..idx + 6)?.parse().ok()?;
                let sign = if bytes[idx] == b'+' { 1 } else { -1 };
                offset_minutes = sign * (oh * 60 + om);
            }
            _ => return None,
        }
    }
    let days = days_from_civil(year, month, day);
    let local_seconds = days * 86_400 + hour * 3_600 + minute * 60 + second;
    let utc_ms = (local_seconds - offset_minutes * 60) as f64 * 1000.0 + (frac * 1000.0).round();
    Some(utc_ms)
}

fn timestamp_ms(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => {
            let raw = number.as_f64()?;
            if !raw.is_finite() || raw < 0.0 {
                return None;
            }
            Some(if raw < 100_000_000_000.0 {
                raw * 1000.0
            } else {
                raw
            })
        }
        Value::String(text) => parse_iso_ms(text),
        _ => None,
    }
}

fn stable_hash(tool_id: &str, session_id: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in tool_id
        .as_bytes()
        .iter()
        .chain([0u8].iter())
        .chain(session_id.as_bytes())
    {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

struct DiscoveryProc {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    next_id: u64,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
}

impl DiscoveryProc {
    fn spawn(tool: &AcpToolConfig, cwd: &Path, state_dir: &Path) -> Result<Self, String> {
        let mut cmd = build_process(tool, cwd);
        crate::network::load(state_dir)?.launch(&mut cmd, &format!("acp:{}", tool.id), false)?;
        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "无法启动 ACP 工具「{}」（{}）：{e}",
                tool.name, tool.command
            )
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法连接 ACP stdin".to_owned())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法连接 ACP stdout".to_owned())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "无法连接 ACP stderr".to_owned())?;
        let (tx, rx) = mpsc::channel::<Value>();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                if let Ok(value) = serde_json::from_str::<Value>(line) {
                    if tx.send(value).is_err() {
                        break;
                    }
                }
            }
        });
        let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
        {
            let stderr_tail = stderr_tail.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    let line = line.trim().to_owned();
                    if line.is_empty() {
                        continue;
                    }
                    let mut tail = stderr_tail.lock().unwrap();
                    tail.push_back(line);
                    while tail.len() > 20 {
                        tail.pop_front();
                    }
                }
            });
        }
        Ok(Self {
            child,
            stdin,
            rx,
            next_id: 1,
            stderr_tail,
        })
    }

    fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        self.request_with_protocol(method, params, timeout, true)
    }

    fn request_with_protocol(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
        jsonrpc: bool,
    ) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let payload = if jsonrpc {
            json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
        } else {
            json!({ "id": id, "method": method, "params": params })
        };
        let line =
            serde_json::to_string(&payload).map_err(|e| format!("序列化 ACP 请求失败：{e}"))?;
        writeln!(self.stdin, "{line}").map_err(|e| format!("写入 ACP stdin 失败：{e}"))?;
        self.stdin
            .flush()
            .map_err(|e| format!("刷新 ACP stdin 失败：{e}"))?;
        let deadline = Instant::now() + timeout;
        loop {
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return Err(format!("{method} 超时"));
            };
            if remaining.is_zero() {
                return Err(format!("{method} 超时"));
            }
            match self.rx.recv_timeout(remaining) {
                Ok(message) => {
                    if message.get("method").is_none() && message.get("id").and_then(Value::as_u64) == Some(id) {
                        if let Some(error) = message.get("error") {
                            let detail = error
                                .get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("未知错误");
                            return Err(format!("{method} 失败：{detail}"));
                        }
                        return Ok(message.get("result").cloned().unwrap_or(Value::Null));
                    }
                    if message.get("method").is_some() && message.get("id").is_some() {
                        let mut reply = if message["method"] == "session/request_permission" {
                            json!({"id":message["id"], "result":{"outcome":{"outcome":"cancelled"}}})
                        } else if message["method"].as_str().is_some_and(codex::is_approval_method) {
                            json!({"id":message["id"], "result":{"decision":"decline"}})
                        } else {
                            json!({"id":message["id"], "error":{"code":-32601,"message":"PiDeck 发现阶段不支持该方法"}})
                        };
                        if jsonrpc {
                            reply["jsonrpc"] = json!("2.0");
                        }
                        let _ = writeln!(self.stdin, "{}", reply);
                        let _ = self.stdin.flush();
                    }
                }
                Err(RecvTimeoutError::Timeout) => return Err(format!("{method} 超时")),
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(format!("{method} 失败：ACP 进程已退出"));
                }
            }
        }
    }

    fn stderr_text(&self) -> String {
        let tail = self.stderr_tail.lock().unwrap();
        tail.iter()
            .rev()
            .take(6)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn stop(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn discover_tool(
    state_dir: &Path,
    project_dir: &Path,
    tool: &AcpToolConfig,
) -> Result<Vec<Value>, String> {
    let mut proc = DiscoveryProc::spawn(tool, project_dir, state_dir)?;
    let result = (|| -> Result<Vec<Value>, String> {
        let init = proc.request("initialize", initialize_params(tool), HANDSHAKE_TIMEOUT)?;
        let version = init
            .get("protocolVersion")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        if version != ACP_PROTOCOL_VERSION {
            return Err(format!("不支持的 ACP 协议版本：{version}"));
        }
        let caps = init
            .get("agentCapabilities")
            .cloned()
            .unwrap_or(Value::Null);
        if caps.get("loadSession").and_then(Value::as_bool) != Some(true) {
            return Err("该工具不支持 session/load，导入后无法续聊".to_owned());
        }
        let list_capability = caps
            .get("sessionCapabilities")
            .and_then(|value| value.get("list"));
        if list_capability.is_none() || list_capability == Some(&Value::Null) {
            return Err("该工具未声明 session/list 能力，无法枚举外部会话".to_owned());
        }
        let project_text = project_dir.to_string_lossy().into_owned();
        let mut sessions: Vec<Value> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut cursors: HashSet<String> = HashSet::new();
        let mut cursor: Option<String> = None;
        for _page in 0..DISCOVERY_MAX_PAGES {
            let params = match cursor.as_ref() {
                Some(value) => json!({ "cursor": value }),
                None => json!({}),
            };
            let page = proc.request("session/list", params, DISCOVERY_REQUEST_TIMEOUT)?;
            let Some(items) = page.get("sessions").and_then(Value::as_array) else {
                return Err("session/list 返回缺少 sessions 数组".to_owned());
            };
            if items.len() > DISCOVERY_MAX_PAGE_SESSIONS {
                return Err("session/list 分页条目过多".to_owned());
            }
            for raw in items {
                let Some(session_id) = raw.get("sessionId").and_then(Value::as_str).map(str::trim)
                else {
                    continue;
                };
                let cwd = raw.get("cwd").and_then(Value::as_str).unwrap_or("").trim();
                if session_id.is_empty()
                    || session_id.len() > 1024
                    || !cwd_within_project(&project_text, cwd)
                {
                    continue;
                }
                if !seen.insert(session_id.to_owned()) {
                    continue;
                }
                let title: String = raw
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(500)
                    .collect();
                sessions.push(json!({
                    "sessionId": session_id,
                    "cwd": cwd,
                    "title": title,
                    "createdAt": raw.get("createdAt").and_then(timestamp_ms),
                    "updatedAt": raw.get("updatedAt").and_then(timestamp_ms),
                }));
            }
            match page.get("nextCursor") {
                None | Some(Value::Null) => return Ok(sessions),
                Some(Value::String(next))
                    if !next.is_empty() && next.len() <= 8192 && !cursors.contains(next) =>
                {
                    cursors.insert(next.clone());
                    cursor = Some(next.clone());
                }
                _ => return Err("session/list 返回了非法或重复的 cursor".to_owned()),
            }
        }
        Err(format!(
            "session/list 超过 {DISCOVERY_MAX_PAGES} 页上限，扫描不完整"
        ))
    })();
    let tail = proc.stderr_text();
    proc.stop();
    result.map_err(|err| {
        if tail.trim().is_empty() {
            err
        } else {
            format!("{err}\n{tail}")
        }
    })
}

/// 扫描项目目录下的外部 ACP 会话元数据（不写 registry）。
pub fn discover_sessions(
    state_dir: &Path,
    project_id: &str,
    project_cwd: &str,
    tool_id: Option<&str>,
) -> Result<Value, String> {
    let project_dir = Path::new(project_cwd);
    if project_cwd.trim().is_empty() || !project_dir.is_dir() {
        return Err(format!("项目目录不存在：{project_cwd}"));
    }
    let settings = settings::load_acp(state_dir);
    if !settings.acp_enabled {
        return Err("ACP 已在设置中关闭".to_owned());
    }
    let tools: Vec<AcpToolConfig> =
        if let Some(id) = tool_id.map(str::trim).filter(|value| !value.is_empty()) {
            vec![find_tool(state_dir, id)?]
        } else {
            settings
                .acp_tools
                .into_iter()
                .filter(|tool| tool.enabled && tool.protocol == "acp")
                .collect()
        };
    if tools.is_empty() {
        return Err("没有已启用的标准 ACP 工具，请先到设置 → ACP 工具添加".to_owned());
    }
    let registry = registry_load(state_dir);
    let mut sessions: Vec<Value> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();
    for tool in tools {
        match discover_tool(state_dir, project_dir, &tool) {
            Ok(found) => {
                for mut item in found {
                    let session_id = item
                        .get("sessionId")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let existing = registry
                        .sessions
                        .iter()
                        .find(|meta| meta.tool_id == tool.id && meta.acp_session_id == session_id);
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("toolId".to_owned(), json!(tool.id));
                        obj.insert("toolName".to_owned(), json!(tool.name));
                        obj.insert("imported".to_owned(), json!(existing.is_some()));
                        obj.insert(
                            "pideckId".to_owned(),
                            json!(existing.map(|meta| meta.id.clone()).unwrap_or_default()),
                        );
                    }
                    sessions.push(item);
                }
            }
            Err(message) => {
                errors.push(json!({ "toolId": tool.id, "toolName": tool.name, "message": message }))
            }
        }
    }
    sessions.sort_by(|left, right| {
        let left_time = left
            .get("updatedAt")
            .and_then(Value::as_f64)
            .or_else(|| left.get("createdAt").and_then(Value::as_f64))
            .unwrap_or(0.0);
        let right_time = right
            .get("updatedAt")
            .and_then(Value::as_f64)
            .or_else(|| right.get("createdAt").and_then(Value::as_f64))
            .unwrap_or(0.0);
        right_time
            .partial_cmp(&left_time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(json!({ "projectId": project_id, "sessions": sessions, "errors": errors }))
}

/// 把发现的外部 ACP 会话登记进 NSH 的 ACP registry（保留原生 session/load 续聊能力）。
pub fn import_sessions(
    state_dir: &Path,
    project_id: &str,
    project_cwd: &str,
    tool_id: &str,
    sessions: &[Value],
) -> Result<Value, String> {
    if project_id.trim().is_empty() {
        return Err("缺少目标项目".to_owned());
    }
    let project_dir = Path::new(project_cwd);
    if project_cwd.trim().is_empty() || !project_dir.is_dir() {
        return Err(format!("目标项目目录不存在：{project_cwd}"));
    }
    let tool = find_tool(state_dir, tool_id)?;
    let _write = REGISTRY_WRITE.lock().unwrap();
    let mut registry = registry_load(state_dir);
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut failed = 0usize;
    let mut errors: Vec<Value> = Vec::new();
    for raw in sessions {
        let session_id = raw
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if session_id.is_empty() {
            failed += 1;
            errors.push(json!({ "sessionId": "", "error": "缺少 sessionId" }));
            continue;
        }
        let cwd_raw = raw
            .get("cwd")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let cwd = if cwd_raw.is_empty() {
            project_cwd.to_owned()
        } else if cwd_within_project(project_cwd, cwd_raw) {
            cwd_raw.to_owned()
        } else {
            failed += 1;
            errors.push(json!({ "sessionId": session_id, "error": "会话工作目录不在目标项目内" }));
            continue;
        };
        let now = now_ms();
        let created_at = raw.get("createdAt").and_then(timestamp_ms).unwrap_or(now);
        let updated_at = raw
            .get("updatedAt")
            .and_then(timestamp_ms)
            .unwrap_or(created_at);
        let raw_title = raw
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let title = if raw_title.is_empty() {
            format!(
                "ACP 会话 {}",
                session_id.chars().take(8).collect::<String>()
            )
        } else {
            raw_title.chars().take(500).collect()
        };
        if let Some(existing) = registry
            .sessions
            .iter_mut()
            .find(|meta| meta.tool_id == tool_id && meta.acp_session_id == session_id)
        {
            if existing.title.trim().is_empty() || existing.title.starts_with("ACP 会话 ") {
                existing.title = title;
            }
            if existing.cwd.trim().is_empty() {
                existing.cwd = cwd;
            }
            existing.updated_at = existing.updated_at.max(updated_at);
            skipped += 1;
            continue;
        }
        let hash = stable_hash(tool_id, session_id);
        let mut id = format!("acp-ext-{hash:016x}");
        let mut suffix = 1u32;
        while registry.sessions.iter().any(|meta| meta.id == id) {
            id = format!("acp-ext-{hash:016x}-{suffix}");
            suffix += 1;
        }
        registry.sessions.push(AcpSessionMeta {
            id,
            project_id: project_id.to_owned(),
            title,
            created_at,
            updated_at,
            tool_id: tool_id.to_owned(),
            tool_name: tool.name.clone(),
            acp_session_id: session_id.to_owned(),
            archive_path: String::new(),
            model: String::new(),
            cwd,
        });
        imported += 1;
    }
    if imported > 0 {
        registry_save(state_dir, &registry)?;
    }
    Ok(
        json!({ "ok": true, "imported": imported, "skipped": skipped, "failed": failed, "errors": errors }),
    )
}

#[cfg(test)]
#[path = "acp/lifecycle_tests.rs"]
mod lifecycle_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_title_skips_restored_placeholders_and_empty_messages() {
        let mut state = AcpShared::new();
        state.title = Some("新 ACP 会话".into());
        state.messages = vec![
            json!({"role":"user", "text":""}),
            json!({"role":"assistant", "text":"不是标题"}),
            json!({"role":"user", "text":"检查  构建"}),
            json!({"role":"user", "text":"后续问题"}),
        ];
        assert_eq!(archive_title(&state), "检查 构建");
        state.title = Some("已有标题".into());
        assert_eq!(archive_title(&state), "已有标题");
    }

    #[test]
    fn memory_pi_to_acp_replay_preserves_input() {
        let dir = crate::memory::fixture();
        crate::memory::prepare(&dir, "p", "I prefer concise answers")
            .1
            .unwrap()
            .commit("pi", None)
            .unwrap();
        let mut shared = AcpShared::new();
        shared.replay.user = crate::memory::prepare(&dir, "p", "Explain this").0.unwrap();
        assert!(shared.replay.user.contains("concise"));
        flush_replay_user(&mut shared, 0.0);
        assert_eq!(shared.replay.messages[0]["text"], "Explain this");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn codebuddy_launches_npx_cmd_alongside_unix_shim() {
        let dir = std::env::temp_dir().join(format!("pideck acp npx {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let npx = dir.join("npx");
        std::fs::write(&npx, "#!/bin/sh\n").unwrap();
        std::fs::write(npx.with_extension("cmd"), "@echo %~1 %~2 %~3\r\n").unwrap();
        let mut tool = settings::preset_to_tool(settings::preset_by_id("codebuddy").unwrap());
        assert_eq!(tool.command, "npx");
        tool.command = npx.to_string_lossy().into_owned();
        let output = build_process(&tool, &dir).output();
        std::fs::remove_dir_all(&dir).unwrap();
        let output = output.unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "-y @tencent-ai/codebuddy-code --acp"
        );
    }

    #[test]
    fn picks_permission_option_by_level() {
        let options = vec![
            json!({ "optionId": "allow", "kind": "allow_once" }),
            json!({ "optionId": "always", "kind": "allow_always" }),
            json!({ "optionId": "no", "kind": "reject_once" }),
        ];
        assert_eq!(
            choose_permission_option(&options, "read-only").as_deref(),
            Some("no")
        );
        assert_eq!(
            choose_permission_option(&options, "bypass").as_deref(),
            Some("allow")
        );
        assert_eq!(
            choose_permission_option(&options[1..], "bypass").as_deref(),
            Some("always")
        );
        assert_eq!(choose_permission_option(&options[2..], "bypass"), None);
        assert_eq!(choose_permission_option(&options, "ask"), None);
    }

    #[test]
    fn live_permission_tracks_saved_tool() {
        let dir = std::env::temp_dir().join(format!("pideck-policy-{}", std::process::id()));
        let mut settings = settings::SettingsFile::default();
        let mut tool = settings::preset_to_tool(settings::preset_by_id("codebuddy").unwrap());
        tool.permission_level = "ask".into();
        tool.command = "node".into();
        tool.args = vec!["mock.cjs".into()];
        settings.acp_tools.push(tool.clone());
        settings::save(&dir, &settings).unwrap();
        std::fs::write(
            dir.join("mock.cjs"),
            r#"
const send = msg => console.log(JSON.stringify({jsonrpc:'2.0',...msg}));
let prompt;
require('readline').createInterface({input:process.stdin}).on('line', line => {
  const {method,id,result} = JSON.parse(line);
  if(method==='initialize') return send({id,result:{protocolVersion:1}});
  if(method==='session/new') return send({id,result:{sessionId:'test'}});
  if(method==='session/prompt') {
    prompt=id;
    return send({id:500,method:'session/request_permission',params:{sessionId:'test',options:[
      {kind:'reject_once',optionId:'no'},{kind:'allow_once',optionId:'yes'}]}});
  }
  if(id===500) send({id:prompt,result:{stopReason:result.outcome.optionId}});
});"#,
        )
        .unwrap();
        let engine = spawn_engine(
            "test",
            &dir.to_string_lossy(),
            tool.clone(),
            None,
            &dir,
            false,
        )
        .unwrap();
        for (level, expected) in [("bypass", "yes"), ("read-only", "no"), ("ask", "manual")] {
            settings::update_tool(&dir, &json!({"id":tool.id, "permissionLevel":level})).unwrap();
            send_for(engine.clone(), &json!({"message":"test"})).unwrap();
            let start = Instant::now();
            loop {
                let state = engine.shared.lock().unwrap().clone();
                if !state.permissions.is_empty() {
                    assert_eq!(expected, "manual", "unexpected confirmation for {level}");
                    assert_eq!(state.attention()["kind"], "permission");
                    assert_eq!(state.attention()["id"], state.permissions[0].event["id"]);
                    break;
                }
                if !state.streaming {
                    let end = state
                        .events
                        .iter()
                        .rev()
                        .find(|e| e["kind"] == "assistant_end")
                        .unwrap();
                    assert_eq!(end["stopReason"], expected);
                    assert_eq!(state.attention()["kind"], "completed");
                    break;
                }
                assert!(start.elapsed() < Duration::from_secs(4));
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        engine.stop();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn presets_use_declared_channels_and_keep_tasks_separate() {
        let dir = std::env::temp_dir().join(format!("pideck-presets-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("mock.cjs"), r#"
const agent = process.argv[2];
const send = msg => console.log(JSON.stringify({jsonrpc:'2.0',...msg}));
const select = (id, values) => ({id,type:'select',currentValue:values[0],options:values.map(value=>({value,name:value}))});
const sessionId = 's';
require('readline').createInterface({input:process.stdin}).on('line', line => {
  const {method,id,params} = JSON.parse(line);
  const reply = result => send({id,result});
  const fail = () => send({id,error:{code:-32602,message:'Invalid params',data:{details:'wrong channel'}}});
  if(method==='initialize') {
    if(!!params.clientCapabilities._meta?.['codebuddy.ai']?.mainAgentSupport !== (agent==='codebuddy')) return fail();
    return reply({protocolVersion:1,agentCapabilities:{multitaskSupport:true}});
  }
  if(method==='session/new') {
    const configOptions = [select('model',['m1','m2'])];
    if(agent==='codebuddy') {
      send({method:'session/update',params:{sessionId,update:{sessionUpdate:'config_option_update',configOptions:[
        ...configOptions,select('mode',['auto','default','acceptEdits','bypassPermissions']),select('agent',['cli','plan']),
        {id:'multitask',type:'boolean',currentValue:false},
        {...select('codeMode',['off','all']),_meta:{'codebuddy.ai/locked':'locked'}}]}}});
    } else if(agent==='codex') {
      configOptions.push(select('mode',['workspace-write','agent','agent-full-access']),select('task',['plan','execute']));
    } else {
      return reply({sessionId,configOptions,currentModeId:'plan',modes:[{id:'plan'},{id:'default'},{id:'accept-edits'}]});
    }
    return reply({sessionId,configOptions});
  }
  if(params.sessionId!==sessionId) return fail();
  if(agent==='antigravity') return method==='session/set_mode' ? reply({currentModeId:params.modeId}) : fail();
  if(method!=='session/set_config_option') return fail();
  if(params.configId==='multitask' && (params.type!=='boolean'||params.value!==true)) return fail();
  if(params.configId==='agent') return fail();
  reply({});
});"#).unwrap();
        for (agent, initial, manual) in [
            ("codebuddy", "bypassPermissions", "acceptEdits"),
            ("codex", "agent-full-access", "agent"),
            ("antigravity", "default", "accept-edits"),
        ] {
            let mut tool = settings::preset_to_tool(settings::preset_by_id(agent).unwrap());
            tool.command = "node".into();
            tool.args = vec!["mock.cjs".into(), agent.into()];
            let mut settings = settings::SettingsFile::default();
            settings.acp_tools.push(tool.clone());
            settings::save(&dir, &settings).unwrap();
            let engine = spawn_engine(
                "test",
                &dir.to_string_lossy(),
                tool.clone(),
                None,
                &dir,
                false,
            )
            .unwrap();
            let option = |id: &str| {
                engine
                    .shared
                    .lock()
                    .unwrap()
                    .config_options
                    .iter()
                    .find(|o| o["id"] == id)
                    .unwrap()["currentValue"]
                    .clone()
            };
            let set = |id: &str, value: Value| {
                config_option_for(&engine, &json!({"configId":id, "value":value}))
            };
            assert_eq!(option("mode"), initial, "{agent}");
            assert_eq!(option("model"), "m1");
            if agent == "codebuddy" {
                assert!(set("multitask", json!("true")).is_err());
                set("multitask", json!(true)).unwrap();
                assert_eq!(option("multitask"), true);
                assert!(
                    set("codeMode", json!("all"))
                        .unwrap_err()
                        .contains("locked")
                );
                assert!(
                    set("agent", json!("plan"))
                        .unwrap_err()
                        .contains("wrong channel")
                );
                assert_eq!(option("agent"), "cli");
            } else if agent == "codex" {
                assert_eq!(option("task"), "plan");
                set("task", json!("execute")).unwrap();
                assert_eq!(option("task"), "execute");
            }
            assert_eq!(option("mode"), initial);
            set("mode", json!(manual)).unwrap();
            sync_permission(&engine).unwrap();
            assert_eq!(option("mode"), manual);
            settings::update_tool(&dir, &json!({"id":tool.id, "permissionLevel":"ask"})).unwrap();
            sync_permission(&engine).unwrap();
            assert_eq!(
                option("mode"),
                if agent == "codex" {
                    "workspace-write"
                } else {
                    "default"
                }
            );
            assert!(engine.shared.lock().unwrap().permission_override.is_none());
            engine.stop();
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn parses_acp_timestamps_and_project_cwds() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00Z"), Some(0.0));
        assert_eq!(
            parse_iso_ms("2026-12-24T08:00:00+08:00"),
            parse_iso_ms("2026-12-24T00:00:00Z")
        );
        assert_eq!(
            parse_iso_ms("2026-12-24T00:00:00.500Z"),
            Some(parse_iso_ms("2026-12-24T00:00:00Z").unwrap() + 500.0)
        );
        assert!(parse_iso_ms("not-a-date").is_none());
        assert_eq!(
            timestamp_ms(&json!(1_760_000_000_000u64)),
            Some(1_760_000_000_000.0)
        );
        assert_eq!(
            timestamp_ms(&json!(1_760_000_000u64)),
            Some(1_760_000_000_000.0)
        );
        let root = std::env::temp_dir().join(format!("pideck-acp-cwd-{}", std::process::id()));
        let sub = root.join("packages").join("app");
        std::fs::create_dir_all(&sub).unwrap();
        assert!(cwd_within_project(
            &root.to_string_lossy(),
            &root.to_string_lossy()
        ));
        assert!(cwd_within_project(
            &root.to_string_lossy(),
            &sub.to_string_lossy()
        ));
        assert!(!cwd_within_project(
            &sub.to_string_lossy(),
            &root.to_string_lossy()
        ));
        let other =
            std::env::temp_dir().join(format!("pideck-acp-cwd-other-{}", std::process::id()));
        std::fs::create_dir_all(&other).unwrap();
        assert!(!cwd_within_project(
            &root.to_string_lossy(),
            &other.to_string_lossy()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&other);
    }

    #[test]
    fn imports_discovered_sessions_into_registry() {
        let dir = std::env::temp_dir().join(format!("pideck-acp-import-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let project = dir.join("project");
        let state = dir.join("state");
        let outside = dir.join("outside");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&state).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let tool = AcpToolConfig {
            id: "mock".into(),
            name: "Mock ACP".into(),
            command: "node".into(),
            default_model_id: String::new(),
            args: vec![],
            protocol: "acp".into(),
            env: Default::default(),
            permission_level: "ask".into(),
            enabled: true,
            preset_id: None,
            homepage: None,
            created_at: now_ms(),
        };
        let mut settings = settings::SettingsFile::default();
        settings.acp_tools.push(tool);
        settings.default_acp_tool_id = "mock".into();
        settings::save(&state, &settings).unwrap();

        let sessions = vec![
            json!({ "sessionId": "external-1", "cwd": project.to_string_lossy(), "title": "外部会话一", "createdAt": "2026-12-24T00:00:00Z", "updatedAt": 1_766_000_000_000u64 }),
            json!({ "sessionId": "external-2", "cwd": project.to_string_lossy(), "title": "", "createdAt": 1_766_000_000_000u64 }),
            json!({ "sessionId": "external-outside", "cwd": outside.to_string_lossy(), "title": "越界会话" }),
            json!({ "cwd": project.to_string_lossy(), "title": "缺少 ID" }),
        ];
        let first =
            import_sessions(&state, "p1", &project.to_string_lossy(), "mock", &sessions).unwrap();
        assert_eq!(first["imported"], 2);
        assert_eq!(first["failed"], 2);
        let metas = registry_sessions(&state);
        assert_eq!(metas.len(), 2);
        assert!(metas.iter().any(|meta| meta.acp_session_id == "external-1"
            && meta.title == "外部会话一"
            && meta.project_id == "p1"
            && meta.tool_id == "mock"
            && meta.cwd == project.to_string_lossy()));
        assert!(
            metas.iter().any(
                |meta| meta.acp_session_id == "external-2" && meta.title == "ACP 会话 external"
            )
        );
        assert!(
            metas
                .iter()
                .all(|meta| meta.archive_path.is_empty() && meta.id.starts_with("acp-ext-"))
        );

        let again = import_sessions(
            &state,
            "p1",
            &project.to_string_lossy(),
            "mock",
            &sessions[..2],
        )
        .unwrap();
        assert_eq!(again["imported"], 0);
        assert_eq!(again["skipped"], 2);
        assert_eq!(registry_sessions(&state).len(), 2);
        assert!(
            import_sessions(
                &state,
                "",
                &project.to_string_lossy(),
                "mock",
                &sessions[..1]
            )
            .is_err()
        );
        assert!(
            import_sessions(
                &state,
                "p1",
                &project.to_string_lossy(),
                "missing-tool",
                &sessions[..1]
            )
            .is_err()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn acp_discovery_mock_smoke() {
        let dir = std::env::temp_dir().join(format!("pideck-acp-discovery-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let project = dir.join("project");
        let state = dir.join("state");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&state).unwrap();
        let script = dir.join("mock-discovery.js");
        let source = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } }, authMethods: [] } });
    return;
  }
  if (m.method === 'session/list') {
    if (!m.params || !m.params.cursor) {
      send({ jsonrpc: '2.0', id: m.id, result: { sessions: [
        { sessionId: 'ext-1', cwd: process.env.MOCK_PROJECT || process.cwd(), title: '外部会话一', updatedAt: '2026-12-24T00:00:00Z' },
        { sessionId: 'outside', cwd: 'C:\\Windows', title: '外部目录' }
      ], nextCursor: 'page-2' } });
    } else if (m.params.cursor === 'page-2') {
      send({ jsonrpc: '2.0', id: m.id, result: { sessions: [
        { sessionId: 'ext-2', cwd: process.env.MOCK_PROJECT || process.cwd(), title: '外部会话二', createdAt: '2026-12-23T00:00:00Z' }
      ] } });
    } else {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'bad cursor' } });
    }
    return;
  }
});
"#;
        std::fs::write(&script, source).unwrap();
        let tool = AcpToolConfig {
            default_model_id: String::new(),
            id: "mock-disc".into(),
            name: "Mock Discovery".into(),
            command: "node".into(),
            args: vec![script.to_string_lossy().into_owned()],
            protocol: "acp".into(),
            env: [(
                "MOCK_PROJECT".to_owned(),
                project.to_string_lossy().into_owned(),
            )]
            .into_iter()
            .collect(),
            permission_level: "ask".into(),
            enabled: true,
            preset_id: None,
            homepage: None,
            created_at: now_ms(),
        };
        let mut settings = settings::SettingsFile::default();
        // 全量 session/list 只允许启动 fixture，不能拉起开发机上的真实 CLI。
        for preset in settings::presets() {
            settings.hide_local(&settings::preset_to_tool(preset));
        }
        settings.acp_tools.push(tool);
        settings::save(&state, &settings).unwrap();
        let found =
            discover_sessions(&state, "p1", &project.to_string_lossy(), None).expect("discover");
        let items = found["sessions"].as_array().unwrap();
        assert_eq!(items.len(), 2, "discovery: {found}");
        assert_eq!(found["errors"].as_array().map(|a| a.len()), Some(0));
        assert!(
            items
                .iter()
                .all(|item| item["toolId"] == "mock-disc" && item["imported"] == false)
        );
        let imported =
            import_sessions(&state, "p1", &project.to_string_lossy(), "mock-disc", items).unwrap();
        assert_eq!(imported["imported"], 2, "import: {imported}");
        let metas = registry_sessions(&state);
        assert_eq!(metas.len(), 2);
        assert!(
            metas
                .iter()
                .all(|meta| meta.cwd == project.to_string_lossy())
        );
        let again = discover_sessions(&state, "p1", &project.to_string_lossy(), None)
            .expect("discover again");
        assert!(
            again["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .all(|item| item["imported"] == true)
        );
        let _ = std::fs::remove_dir_all(&dir);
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
    const sid = m.params.sessionId;
    const upd = (u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });
    if (sid === 'mock-ext-1') {
      upd({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '外部历史问题' } });
      upd({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '外部历史思考' } });
      upd({ sessionUpdate: 'tool_call', toolCallId: 'old-t1', title: 'Read old', kind: 'read', rawInput: { path: 'old.txt' }, status: 'in_progress' });
      upd({ sessionUpdate: 'tool_call_update', toolCallId: 'old-t1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'old file content' } }] });
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '外部历史回答' } });
      upd({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '第二问' } });
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '第二答' } });
    }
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
            default_model_id: String::new(),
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
        let engine = spawn_engine(
            "p1",
            &project.to_string_lossy(),
            tool.clone(),
            None,
            &state,
            false,
        )
        .expect("handshake");
        assert_eq!(engine.shared.lock().unwrap().to_json()["status"], "ready");
        assert_eq!(engine.shared.lock().unwrap().models.len(), 1);
        remote::set_desktop(Some(engine));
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
                    respond_permission(&json!({ "id": pid, "optionId": "allow" }))
                        .expect("respond permission");
                }
                kinds.push(kind);
            }
            if kinds.iter().any(|k| k == "settled") {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        eprintln!("[acp mock] events: {kinds:?}");
        assert!(
            kinds.iter().any(|k| k == "permission_request"),
            "missing permission_request: {kinds:?}"
        );
        assert!(
            kinds.iter().any(|k| k == "permission_resolved"),
            "missing permission_resolved: {kinds:?}"
        );
        assert!(
            kinds.iter().any(|k| k == "toolcall"),
            "missing toolcall: {kinds:?}"
        );
        assert!(
            kinds.iter().any(|k| k == "tool_end"),
            "missing tool_end: {kinds:?}"
        );
        assert!(
            kinds.iter().any(|k| k == "text_delta"),
            "missing text_delta: {kinds:?}"
        );
        assert!(
            kinds.iter().any(|k| k == "settled"),
            "missing settled: {kinds:?}"
        );
        let metas = registry_sessions(&state);
        assert_eq!(metas.len(), 1, "registry should contain one session");
        assert_eq!(metas[0].acp_session_id, "mock-acp-1");
        let archive = load_archive_meta(&metas[0].archive_path).expect("archive json");
        eprintln!("[acp mock] archive messages: {}", archive["messages"]);
        let history = crate::history::read_acp_archive(&metas[0].archive_path, None, None)
            .expect("archive history");
        assert!(
            history["items"].as_array().map(|a| a.len()).unwrap_or(0) >= 2,
            "history should have items: {history}"
        );
        let mut settings = settings::SettingsFile::default();
        settings.acp_tools.push(tool.clone());
        settings.default_acp_tool_id = "mock".into();
        settings::save(&state, &settings).unwrap();
        let mut request = json!({ "projectId": "p1", "cwd": project });
        let fresh = open(&request, &state, &dir).unwrap();
        assert_eq!(fresh["reused"], false);
        assert_ne!(fresh["state"]["sessionId"], metas[0].id);
        request["sessionId"] = json!(metas[0].id);
        let resumed = open(&request, &state, &dir).unwrap();
        assert_eq!(resumed["state"]["sessionId"], metas[0].id);
        assert_eq!(open(&request, &state, &dir).unwrap()["reused"], true);
        close().unwrap();

        // 外部导入会话（无本地归档）：session/load 重放历史 → 生成归档 → 可读回完整时间线。
        let imported = import_sessions(
            &state,
            "p1",
            &project.to_string_lossy(),
            "mock",
            &[json!({ "sessionId": "mock-ext-1", "cwd": project.to_string_lossy(), "title": "外部续聊会话" })],
        )
        .unwrap();
        assert_eq!(imported["imported"], 1);
        let ext_meta = registry_sessions(&state)
            .into_iter()
            .find(|meta| meta.acp_session_id == "mock-ext-1")
            .expect("imported meta");
        assert!(ext_meta.archive_path.is_empty());
        let engine2 = spawn_engine(
            "p1",
            &project.to_string_lossy(),
            tool.clone(),
            Some(ext_meta),
            &state,
            false,
        )
        .expect("replay load");
        {
            let shared = engine2.shared.lock().unwrap();
            assert_eq!(shared.status, "ready");
            assert!(
                shared.messages.len() >= 4,
                "replay messages should be archived: {:?}",
                shared.messages
            );
            assert!(
                shared
                    .messages
                    .iter()
                    .any(|m| m["role"] == "user" && m["text"] == "外部历史问题")
            );
            assert!(
                shared
                    .messages
                    .iter()
                    .any(|m| m["role"] == "assistant" && m["thinking"] == "外部历史思考")
            );
            assert!(
                shared
                    .messages
                    .iter()
                    .any(|m| m["role"] == "assistant" && m["text"] == "外部历史回答")
            );
            assert!(
                shared
                    .messages
                    .iter()
                    .any(|m| m["role"] == "assistant" && m["text"] == "第二答")
            );
            assert!(
                shared
                    .messages
                    .iter()
                    .any(|m| m["role"] == "tool" && m["meta"]["fullText"] == "old file content")
            );
        }
        let after = registry_sessions(&state)
            .into_iter()
            .find(|meta| meta.acp_session_id == "mock-ext-1")
            .expect("replayed meta");
        assert!(
            !after.archive_path.is_empty(),
            "replay should persist archive"
        );
        let replay_history = crate::history::read_acp_archive(&after.archive_path, None, None)
            .expect("replay history");
        let items = replay_history["items"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        eprintln!("[acp mock] replay history items: {}", items.len());
        assert_eq!(
            items.iter().filter(|item| item["kind"] == "user").count(),
            2
        );
        assert!(items.iter().any(|item| item["kind"] == "assistant"
            && item["blocks"].to_string().contains("外部历史思考")));
        assert!(items.iter().any(|item| item["kind"] == "assistant"
            && item["blocks"].to_string().contains("old file content")));
        assert!(items.iter().any(
            |item| item["kind"] == "assistant" && item["blocks"].to_string().contains("第二答")
        ));
        engine2.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn setup_state_normalizes_config_options_modes_and_models() {
        let mut shared = AcpShared::new();
        shared.tool_name = "Codex ACP".to_owned();
        let setup = json!({
            "configOptions": [
                {
                    "id": "model",
                    "name": "Model",
                    "category": "model",
                    "type": "select",
                    "currentValue": "gpt-5.4",
                    "options": [
                        {
                            "name": "Default",
                            "options": [
                                { "value": "gpt-5.4", "name": "GPT-5.4" },
                                { "value": "o3", "name": "o3", "description": "Deep reasoning" }
                            ]
                        }
                    ]
                },
                {
                    "id": "reasoning_effort",
                    "name": "Reasoning Effort",
                    "category": "thought_level",
                    "type": "select",
                    "currentValue": "xhigh",
                    "options": [
                        { "value": "low", "name": "Low" },
                        { "value": "high", "name": "High" },
                        { "value": "xhigh", "name": "Extra High" }
                    ]
                },
                {
                    "id": "sandbox",
                    "name": "Sandbox",
                    "type": "select",
                    "currentValue": "workspace-write",
                    "options": [
                        { "value": "read-only", "name": "Read Only" },
                        { "value": "workspace-write", "name": "Workspace Write" }
                    ]
                },
                {
                    "id": "web_search",
                    "name": "Web Search",
                    "type": "boolean",
                    "currentValue": true
                }
            ],
            "modes": {
                "currentModeId": "auto",
                "availableModes": [
                    { "id": "ask", "name": "Ask" },
                    { "id": "auto", "name": "Auto", "description": "Auto approve" }
                ]
            }
        });

        apply_setup_state(&mut shared, &setup);
        assert_eq!(shared.model_config_id.as_deref(), Some("model"));
        assert_eq!(
            shared.thought_config_id.as_deref(),
            Some("reasoning_effort")
        );
        assert_eq!(shared.thinking_level.as_deref(), Some("xhigh"));
        assert_eq!(shared.models.len(), 2);
        assert_eq!(shared.models[0]["id"], "gpt-5.4");
        assert_eq!(shared.models[0]["reasoning"], true);
        assert_eq!(shared.models[1]["description"], "Deep reasoning");
        assert_eq!(
            shared.model.as_ref().and_then(|m| m["id"].as_str()),
            Some("gpt-5.4")
        );
        assert!(shared.mode_uses_legacy);
        assert_eq!(shared.config_options.len(), 5);
        assert!(
            shared
                .config_options
                .iter()
                .any(|o| o["id"] == "mode" && o["currentValue"] == "auto")
        );
        assert!(shared.config_options.iter().any(|o| o["id"] == "web_search"
            && o["type"] == "boolean"
            && o["currentValue"] == true));

        // 实时推送 config_option_update（不含 legacy mode 时应保留 legacy mode，并更新派生模型/思考）
        apply_config_option_update(
            &mut shared,
            &json!({
                "configOptions": [
                    {
                        "id": "model",
                        "name": "Model",
                        "category": "model",
                        "type": "select",
                        "currentValue": "o3",
                        "options": [
                            { "value": "gpt-5.4", "name": "GPT-5.4" },
                            { "value": "o3", "name": "o3" }
                        ]
                    },
                    {
                        "id": "reasoning_effort",
                        "name": "Reasoning Effort",
                        "category": "thought_level",
                        "type": "select",
                        "currentValue": "low",
                        "options": [
                            { "value": "low", "name": "Low" },
                            { "value": "high", "name": "High" }
                        ]
                    }
                ]
            }),
        );
        assert_eq!(
            shared.model.as_ref().and_then(|m| m["id"].as_str()),
            Some("o3")
        );
        assert_eq!(shared.thinking_level.as_deref(), Some("low"));
        assert!(
            shared
                .config_options
                .iter()
                .any(|o| o["id"] == "mode" && o["currentValue"] == "auto")
        );

        apply_current_mode(&mut shared, "ask");
        assert!(
            shared
                .config_options
                .iter()
                .any(|o| o["id"] == "mode" && o["currentValue"] == "ask")
        );
    }

    #[test]
    fn setup_state_respects_legacy_models_current_model_id() {
        let mut shared = AcpShared::new();
        shared.tool_name = "Claude ACP".to_owned();
        let setup = json!({
            "models": {
                "currentModelId": "claude-opus-4-6",
                "availableModels": [
                    { "modelId": "claude-sonnet-4-6", "name": "Sonnet 4.6" },
                    { "modelId": "claude-opus-4-6", "name": "Opus 4.6" }
                ]
            }
        });
        apply_setup_state(&mut shared, &setup);
        assert_eq!(shared.model_config_id, None);
        assert_eq!(shared.models.len(), 2);
        assert_eq!(
            shared.model.as_ref().and_then(|m| m["id"].as_str()),
            Some("claude-opus-4-6")
        );
        assert_eq!(
            shared.model.as_ref().and_then(|m| m["name"].as_str()),
            Some("Opus 4.6")
        );
    }
}
