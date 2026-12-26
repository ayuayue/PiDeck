use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

const MAX_EVENT_BUFFER: usize = 4000;
const OPEN_TIMEOUT: Duration = Duration::from_secs(25);

static ENGINE: OnceLock<Mutex<Option<Engine>>> = OnceLock::new();
static NEXT_ENGINE_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_REQUEST_ID: AtomicU64 = AtomicU64::new(1);

fn engine_slot() -> &'static Mutex<Option<Engine>> {
    ENGINE.get_or_init(|| Mutex::new(None))
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn configure_hidden(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
}

#[derive(Debug, Clone)]
struct PiCli {
    program: String,
    prefix: Vec<String>,
    label: String,
}

fn locate_pi() -> Result<PiCli, String> {
    if let (Ok(program), Ok(cli)) = (std::env::var("PIDECK_PI_NODE"), std::env::var("PIDECK_PI_CLI")) {
        if !program.trim().is_empty() && !cli.trim().is_empty() {
            return Ok(PiCli {
                program,
                prefix: vec![cli.clone()],
                label: cli,
            });
        }
    }

    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let base = PathBuf::from(local).join("mise").join("installs").join("node");
            let mut dirs: Vec<PathBuf> = std::fs::read_dir(&base)
                .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect())
                .unwrap_or_default();
            dirs.sort();
            dirs.reverse();
            for dir in dirs {
                let node = dir.join("node.exe");
                let cli = dir
                    .join("node_modules")
                    .join("@earendil-works")
                    .join("pi-coding-agent")
                    .join("dist")
                    .join("bundle")
                    .join("cli.js");
                if node.is_file() && cli.is_file() {
                    return Ok(PiCli {
                        program: node.to_string_lossy().into_owned(),
                        prefix: vec![cli.to_string_lossy().into_owned()],
                        label: cli.to_string_lossy().into_owned(),
                    });
                }
            }
        }
        if let Ok(appdata) = std::env::var("APPDATA") {
            let cli = PathBuf::from(&appdata)
                .join("npm")
                .join("node_modules")
                .join("@earendil-works")
                .join("pi-coding-agent")
                .join("dist")
                .join("bundle")
                .join("cli.js");
            if cli.is_file() {
                return Ok(PiCli {
                    program: "node".to_owned(),
                    prefix: vec![cli.to_string_lossy().into_owned()],
                    label: cli.to_string_lossy().into_owned(),
                });
            }
        }
    }

    // 非 Windows，或使用用户 PATH 里的 pi。
    Ok(PiCli {
        program: "pi".to_owned(),
        prefix: Vec::new(),
        label: "pi".to_owned(),
    })
}

fn run_pi_version(cli: &PiCli) -> String {
    let mut cmd = Command::new(&cli.program);
    cmd.args(&cli.prefix).arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.env("PI_OFFLINE", "1");
    configure_hidden(&mut cmd);
    match cmd.output() {
        Ok(out) => {
            let merged = format!(
                "{}\n{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            let found = merged
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .find(|l| l.chars().next().is_some_and(|c| c.is_ascii_digit()))
                .unwrap_or("");
            if found.is_empty() { "未知".to_owned() } else { found.chars().take(40).collect() }
        }
        Err(_) => "未检测到".to_owned(),
    }
}

pub fn pi_status() -> Result<Value, String> {
    let cli = locate_pi()?;
    let version = run_pi_version(&cli);
    let available = version != "未检测到";
    Ok(json!({
        "available": available,
        "command": cli.label,
        "version": version,
        "agentDir": crate::paths::pi_agent_dir().to_string_lossy(),
    }))
}

fn content_text(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|block| match block.get("type").and_then(Value::as_str) {
                Some("text") => block.get("text").and_then(Value::as_str).map(str::to_owned),
                Some("image") => Some("[图片]".to_owned()),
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

fn tool_summary(tool_name: &str, args: &Value) -> String {
    if let Some(obj) = args.as_object() {
        for key in ["command", "cmd", "path", "file_path", "filePath", "pattern", "query", "url", "name"] {
            if let Some(value) = obj.get(key) {
                if let Some(text) = value.as_str() {
                    if !text.trim().is_empty() {
                        return truncate_chars(text.trim(), 80);
                    }
                }
            }
        }
        let first: Vec<String> = obj
            .iter()
            .take(2)
            .map(|(k, v)| {
                let val = match v {
                    Value::String(s) => truncate_chars(s, 32),
                    other => truncate_chars(&other.to_string(), 32),
                };
                format!("{k}={val}")
            })
            .collect();
        if !first.is_empty() {
            return first.join(" · ");
        }
    } else if let Some(text) = args.as_str() {
        return truncate_chars(text, 80);
    }
    tool_name.to_owned()
}

fn normalize_blocks(message: &Value) -> Vec<Value> {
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
                        let id = item.get("id").and_then(Value::as_str).unwrap_or_default();
                        let name = item.get("name").and_then(Value::as_str).unwrap_or("tool");
                        let args = normalize_args(item.get("arguments"));
                        blocks.push(json!({
                            "type": "tool",
                            "id": id,
                            "name": name,
                            "args": args,
                            "summary": tool_summary(name, &args),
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

/// 把 pi 的原始 RPC 事件压缩为界面用的小事件。
fn normalize_event(msg: &Value) -> Option<Value> {
    let kind = msg.get("type").and_then(Value::as_str)?;
    match kind {
        "agent_start" => Some(json!({ "kind": "agent_start" })),
        "message_start" => {
            let message = msg.get("message")?;
            let role = message.get("role").and_then(Value::as_str)?;
            let id = message.get("id").and_then(Value::as_str).unwrap_or_default();
            match role {
                "user" => Some(json!({
                    "kind": "user_message",
                    "id": id,
                    "text": content_text(message.get("content").unwrap_or(&Value::Null)),
                    "imageCount": message["content"].as_array().map_or(0, |parts| parts.iter().filter(|part| part["type"] == "image").count()),
                })),
                "assistant" => Some(json!({ "kind": "assistant_start", "id": id })),
                _ => None,
            }
        }
        "message_update" => {
            let ev = msg.get("assistantMessageEvent")?;
            let ev_type = ev.get("type").and_then(Value::as_str)?;
            match ev_type {
                "text_delta" => Some(json!({
                    "kind": "text_delta",
                    "delta": ev.get("delta").and_then(Value::as_str).unwrap_or_default(),
                })),
                "thinking_delta" => Some(json!({
                    "kind": "thinking_delta",
                    "delta": ev.get("delta").and_then(Value::as_str).unwrap_or_default(),
                })),
                "toolcall_start" => Some(json!({
                    "kind": "toolcall_start",
                    "id": ev.get("id").and_then(Value::as_str).unwrap_or_default(),
                    "name": ev.get("toolName").and_then(Value::as_str).unwrap_or("tool"),
                })),
                "toolcall_end" => {
                    let call = ev.get("toolCall")?;
                    let id = call.get("id").and_then(Value::as_str).unwrap_or_default();
                    let name = call.get("name").and_then(Value::as_str).unwrap_or("tool");
                    let args = normalize_args(call.get("arguments"));
                    Some(json!({
                        "kind": "toolcall",
                        "id": id,
                        "name": name,
                        "args": args,
                        "summary": tool_summary(name, &args),
                    }))
                }
                "error" => Some(json!({
                    "kind": "stream_error",
                    "reason": ev.get("reason").and_then(Value::as_str).unwrap_or("error"),
                    "error": ev.get("error").and_then(Value::as_str).unwrap_or("模型输出失败"),
                })),
                _ => None,
            }
        }
        "message_end" => {
            let message = msg.get("message")?;
            if message.get("role").and_then(Value::as_str) != Some("assistant") {
                return None;
            }
            Some(json!({
                "kind": "assistant_end",
                "id": message.get("id").and_then(Value::as_str).unwrap_or_default(),
                "blocks": normalize_blocks(message),
                "stopReason": message.get("stopReason").cloned().unwrap_or(Value::Null),
                "errorMessage": message.get("errorMessage").cloned().unwrap_or(Value::Null),
            }))
        }
        "tool_execution_start" => {
            let tool_call_id = msg.get("toolCallId").and_then(Value::as_str).unwrap_or_default();
            let tool_name = msg.get("toolName").and_then(Value::as_str).unwrap_or("tool");
            let args = normalize_args(msg.get("args"));
            Some(json!({
                "kind": "tool_start",
                "toolCallId": tool_call_id,
                "toolName": tool_name,
                "args": args,
                "summary": tool_summary(tool_name, &args),
            }))
        }
        "tool_execution_update" => {
            let tool_call_id = msg.get("toolCallId").and_then(Value::as_str).unwrap_or_default();
            let preview = truncate_chars(&content_text(msg.get("partialResult").unwrap_or(&Value::Null)), 1200);
            Some(json!({ "kind": "tool_update", "toolCallId": tool_call_id, "preview": preview }))
        }
        "tool_execution_end" => {
            let tool_call_id = msg.get("toolCallId").and_then(Value::as_str).unwrap_or_default();
            let preview = truncate_chars(&content_text(msg.get("result").unwrap_or(&Value::Null)), 4000);
            Some(json!({
                "kind": "tool_end",
                "toolCallId": tool_call_id,
                "toolName": msg.get("toolName").and_then(Value::as_str).unwrap_or(""),
                "isError": msg.get("isError").and_then(Value::as_bool).unwrap_or(false),
                "durationMs": msg.get("durationMs").cloned().unwrap_or(Value::Null),
                "preview": preview,
            }))
        }
        "agent_settled" => Some(json!({
            "kind": "settled",
            "aborted": msg.get("aborted").and_then(Value::as_bool).unwrap_or(false),
        })),
        "auto_retry_start" => Some(json!({
            "kind": "retry",
            "attempt": msg.get("attempt").cloned().unwrap_or(json!(0)),
            "maxAttempts": msg.get("maxAttempts").cloned().unwrap_or(json!(0)),
            "delayMs": msg.get("delayMs").cloned().unwrap_or(json!(0)),
            "errorMessage": msg.get("errorMessage").and_then(Value::as_str).unwrap_or_default(),
        })),
        "auto_retry_end" => {
            if msg.get("success").and_then(Value::as_bool) == Some(false) {
                Some(json!({
                    "kind": "notice",
                    "tone": "danger",
                    "text": format!("重试失败：{}", msg.get("finalError").and_then(Value::as_str).unwrap_or("未知错误")),
                }))
            } else {
                Some(json!({ "kind": "notice", "tone": "muted", "text": "自动重试成功" }))
            }
        }
        "compaction_start" => Some(json!({ "kind": "notice", "tone": "muted", "text": "正在压缩上下文…" })),
        "compaction_end" => Some(json!({ "kind": "notice", "tone": "muted", "text": "上下文压缩完成" })),
        "thinking_level_changed" => Some(json!({
            "kind": "thinking_changed",
            "level": msg.get("level").and_then(Value::as_str).unwrap_or_default(),
        })),
        "session_info_changed" => Some(json!({
            "kind": "session_renamed",
            "name": msg.get("name").and_then(Value::as_str).unwrap_or_default(),
        })),
        "extension_ui_request" => {
            let method = msg.get("method").and_then(Value::as_str).unwrap_or_default();
            if method == "notify" {
                let level = msg.get("notifyType").and_then(Value::as_str).unwrap_or("info");
                Some(json!({
                    "kind": "notice",
                    "tone": if level == "error" { "danger" } else if level == "warning" { "warning" } else { "muted" },
                    "text": msg.get("message").and_then(Value::as_str).unwrap_or_default(),
                }))
            } else {
                None
            }
        }
        "extension_error" => Some(json!({
            "kind": "notice",
            "tone": "danger",
            "text": format!(
                "扩展出错（{}）：{}",
                msg.get("extensionPath").and_then(Value::as_str).unwrap_or("unknown"),
                msg.get("error").and_then(Value::as_str).unwrap_or("")
            ),
        })),
        _ => None,
    }
}

struct SharedState {
    cursor: u64,
    events: VecDeque<Value>,
    status: String,
    streaming: bool,
    error: Option<String>,
    session_file: Option<String>,
    session_id: Option<String>,
    model: Option<Value>,
    thinking_level: Option<String>,
    retry: Option<Value>,
    updated_at: f64,
}

impl SharedState {
    fn new() -> Self {
        Self {
            cursor: 0,
            events: VecDeque::new(),
            status: "starting".to_owned(),
            streaming: false,
            error: None,
            session_file: None,
            session_id: None,
            model: None,
            thinking_level: None,
            retry: None,
            updated_at: now_ms(),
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
                self.retry = None;
            }
            Some("retry") => {
                self.retry = Some(event.clone());
                self.streaming = true;
                self.status = "streaming".to_owned();
            }
            Some("thinking_changed") => {
                if let Some(level) = event.get("level").and_then(Value::as_str) {
                    if !level.is_empty() {
                        self.thinking_level = Some(level.to_owned());
                    }
                }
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
            "sessionFile": self.session_file,
            "sessionId": self.session_id,
            "model": self.model,
            "thinkingLevel": self.thinking_level,
            "retry": self.retry,
            "updatedAt": self.updated_at,
        })
    }
}

struct Engine {
    id: u64,
    project_id: String,
    cwd: String,
    session_key: String,
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Child>,
    pending: Arc<Mutex<HashMap<String, Sender<Value>>>>,
    shared: Arc<Mutex<SharedState>>,
    closed: Arc<AtomicBool>,
    models: Vec<Value>,
    commands: Vec<Value>,
}

impl Engine {
    fn alive(&self) -> bool {
        let mut child = self.child.lock().unwrap();
        matches!(child.try_wait(), Ok(None))
    }

    fn write_command(&self, command: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(command).map_err(|e| format!("序列化 RPC 命令失败：{e}"))?;
        line.push('\n');
        let mut guard = self.stdin.lock().unwrap();
        let Some(stdin) = guard.as_mut() else {
            return Err("pi 进程已关闭".to_owned());
        };
        stdin.write_all(line.as_bytes()).map_err(|e| format!("写入 pi stdin 失败：{e}"))?;
        stdin.flush().map_err(|e| format!("刷新 pi stdin 失败：{e}"))?;
        Ok(())
    }

    fn request(&self, command: Value, timeout: Duration) -> Result<Value, String> {
        let id = format!("pideck-{}", NEXT_REQUEST_ID.fetch_add(1, Ordering::Relaxed));
        let mut payload = command;
        payload["id"] = json!(id);
        let (tx, rx) = mpsc::channel::<Value>();
        self.pending.lock().unwrap().insert(id.clone(), tx);
        if let Err(err) = self.write_command(&payload) {
            self.pending.lock().unwrap().remove(&id);
            return Err(err);
        }
        match rx.recv_timeout(timeout) {
            Ok(response) => {
                if response.get("success").and_then(Value::as_bool) == Some(false) {
                    let message = response.get("error").and_then(Value::as_str).unwrap_or("未知错误");
                    Err(message.to_owned())
                } else {
                    Ok(response.get("data").cloned().unwrap_or(Value::Null))
                }
            }
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err("pi 响应超时".to_owned())
            }
        }
    }

    fn state_json(&self) -> Value {
        self.shared.lock().unwrap().to_json()
    }

    fn stop(&self) {
        self.closed.store(true, Ordering::SeqCst);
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
        let deadline = Instant::now() + Duration::from_millis(700);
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

fn stderr_tail_text(tail: &Arc<Mutex<VecDeque<String>>>) -> String {
    let lines = tail.lock().unwrap();
    lines.iter().rev().take(8).rev().cloned().collect::<Vec<_>>().join("\n")
}

fn spawn_engine(
    project_id: &str,
    cwd: &str,
    session_file: Option<&str>,
) -> Result<Engine, String> {
    let cwd_path = Path::new(cwd);
    if !cwd_path.is_dir() {
        return Err(format!("项目目录不存在：{cwd}"));
    }
    let cli = locate_pi()?;
    let mut cmd = Command::new(&cli.program);
    cmd.args(&cli.prefix)
        .args(["--mode", "rpc", "--no-themes", "--offline", "--approve"])
        .current_dir(cwd_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PI_OFFLINE", "1")
        .env("NO_COLOR", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    if let Some(file) = session_file.filter(|f| !f.trim().is_empty()) {
        cmd.arg("--session").arg(file);
    }

    let mut child = cmd.spawn().map_err(|e| format!("无法启动 pi（{}）：{e}", cli.label))?;
    let stdin = child.stdin.take().ok_or_else(|| "无法连接 pi stdin".to_owned())?;
    let stdout = child.stdout.take().ok_or_else(|| "无法连接 pi stdout".to_owned())?;
    let stderr = child.stderr.take().ok_or_else(|| "无法连接 pi stderr".to_owned())?;

    let shared = Arc::new(Mutex::new(SharedState::new()));
    let pending: Arc<Mutex<HashMap<String, Sender<Value>>>> = Arc::new(Mutex::new(HashMap::new()));
    let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
    let closed = Arc::new(AtomicBool::new(false));

    {
        let shared = shared.clone();
        let pending = pending.clone();
        let stderr_tail = stderr_tail.clone();
        let closed = closed.clone();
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
                if message.get("type").and_then(Value::as_str) == Some("response") {
                    if let Some(id) = message.get("id").and_then(Value::as_str) {
                        if let Some(tx) = pending.lock().unwrap().remove(id) {
                            let _ = tx.send(message);
                            continue;
                        }
                    }
                }
                if let Some(event) = normalize_event(&message) {
                    shared.lock().unwrap().push(event);
                }
            }
            if !closed.load(Ordering::SeqCst) {
                let tail = stderr_tail_text(&stderr_tail);
                let mut s = shared.lock().unwrap();
                s.streaming = false;
                if s.status != "stopped" && s.status != "error" {
                    s.status = "error".to_owned();
                    let message = if tail.trim().is_empty() {
                        "pi 进程已意外退出".to_owned()
                    } else {
                        format!("pi 进程已退出：{tail}")
                    };
                    s.error = Some(message.clone());
                    s.push(json!({ "kind": "notice", "tone": "danger", "text": message }));
                }
            }
        });
    }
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

    let engine = Engine {
        id: NEXT_ENGINE_ID.fetch_add(1, Ordering::Relaxed),
        project_id: project_id.to_owned(),
        cwd: cwd.to_owned(),
        session_key: session_file.unwrap_or("").to_lowercase(),
        stdin: Mutex::new(Some(stdin)),
        child: Mutex::new(child),
        pending,
        shared: shared.clone(),
        closed,
        models: Vec::new(),
        commands: Vec::new(),
    };

    // 启动握手：get_state 失败时给出 stderr 尾部，避免只看到“启动失败”。
    let state = match engine.request(json!({ "type": "get_state" }), OPEN_TIMEOUT) {
        Ok(state) => state,
        Err(err) => {
            std::thread::sleep(Duration::from_millis(120));
            let tail = stderr_tail_text(&stderr_tail);
            engine.stop();
            let suffix = if tail.trim().is_empty() { String::new() } else { format!("\n{tail}") };
            return Err(format!("pi RPC 启动失败：{err}{suffix}"));
        }
    };

    let models_raw = engine
        .request(json!({ "type": "get_available_models" }), Duration::from_secs(15))
        .ok()
        .and_then(|data| data.get("models").and_then(Value::as_array).cloned())
        .unwrap_or_default();
    let models: Vec<Value> = models_raw
        .into_iter()
        .filter_map(|model| normalize_model(Some(&model)))
        .collect();

    // pi 只返回扩展/提示词/技能命令；桌面内置命令（/new、/compact）由前端补齐。
    let commands: Vec<Value> = engine
        .request(json!({ "type": "get_commands" }), Duration::from_secs(12))
        .ok()
        .and_then(|data| data.get("commands").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|command| {
            let name = command.get("name").and_then(Value::as_str)?.trim().trim_start_matches('/').to_owned();
            if name.is_empty() {
                return None;
            }
            Some(json!({
                "name": name,
                "description": command.get("description").and_then(Value::as_str).unwrap_or_default(),
                "source": command.get("source").and_then(Value::as_str).unwrap_or("extension"),
            }))
        })
        .collect();

    {
        let mut s = shared.lock().unwrap();
        s.session_file = state.get("sessionFile").and_then(Value::as_str).map(str::to_owned);
        s.session_id = state.get("sessionId").and_then(Value::as_str).map(str::to_owned);
        s.model = normalize_model(state.get("model"));
        s.thinking_level = state.get("thinkingLevel").and_then(Value::as_str).map(str::to_owned);
        let streaming = state.get("isStreaming").and_then(Value::as_bool).unwrap_or(false);
        s.streaming = streaming;
        s.status = if streaming { "streaming".to_owned() } else { "ready".to_owned() };
        s.updated_at = now_ms();
    }

    let mut engine = engine;
    engine.models = models;
    engine.commands = commands;
    Ok(engine)
}

fn normalize_model(value: Option<&Value>) -> Option<Value> {
    let model = value?;
    if !model.is_object() {
        return None;
    }
    let provider = model.get("provider").and_then(Value::as_str).unwrap_or_default();
    let id = model.get("id").and_then(Value::as_str).unwrap_or_default();
    if provider.is_empty() && id.is_empty() {
        return None;
    }
    Some(json!({
        "provider": provider,
        "id": id,
        "name": model.get("name").and_then(Value::as_str).unwrap_or(id),
        "reasoning": model.get("reasoning").and_then(Value::as_bool).unwrap_or(false),
        "supportsImages": model.get("input").and_then(Value::as_array).map(|inputs| inputs.iter().any(|v| v == "image")),
    }))
}

fn shutdown_current() {
    let taken = engine_slot().lock().unwrap().take();
    if let Some(engine) = taken {
        engine.stop();
    }
}

fn key_of(session_file: Option<&str>) -> String {
    session_file.unwrap_or("").replace('/', "\\").to_lowercase()
}

/// 打开（或复用）一个 pi RPC 会话。
pub fn open(body: &Value) -> Result<Value, String> {
    let cwd = body.get("cwd").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
    let project_id = body.get("projectId").and_then(Value::as_str).unwrap_or_default().to_owned();
    let session_file = body.get("sessionFile").and_then(Value::as_str).map(str::to_owned).filter(|s| !s.trim().is_empty());
    if cwd.is_empty() {
        return Err("缺少项目工作目录".to_owned());
    }
    let wanted_key = key_of(session_file.as_deref());

    {
        let guard = engine_slot().lock().unwrap();
        if let Some(engine) = guard.as_ref() {
            if engine.alive()
                && engine.cwd.eq_ignore_ascii_case(&cwd)
                && engine.session_key == wanted_key
                && engine.project_id == project_id
            {
                let shared = engine.shared.lock().unwrap();
                return Ok(json!({
                    "reused": true,
                    "engineId": engine.id,
                    "cursor": shared.cursor,
                    "events": [],
                    "state": shared.to_json(),
                    "models": engine.models,
                    "commands": engine.commands,
                }));
            }
        }
    }

    shutdown_current();
    let engine = spawn_engine(&project_id, &cwd, session_file.as_deref())?;
    let (cursor, state) = {
        let shared = engine.shared.lock().unwrap();
        (shared.cursor, shared.to_json())
    };
    let models = engine.models.clone();
    let commands = engine.commands.clone();
    let engine_id = engine.id;
    *engine_slot().lock().unwrap() = Some(engine);
    Ok(json!({
        "reused": false,
        "engineId": engine_id,
        "cursor": cursor,
        "events": [],
        "state": state,
        "models": models,
        "commands": commands,
    }))
}

pub fn poll(body: &Value) -> Result<Value, String> {
    let since = body.get("since").and_then(Value::as_u64).unwrap_or(0);
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Ok(json!({
            "cursor": since,
            "events": [],
            "state": { "status": "idle", "streaming": false },
            "models": [],
            "commands": [],
        }));
    };
    let shared = engine.shared.lock().unwrap();
    // 事件队列里没存 cursor；按当前 cursor 与队列尾部反推每条事件的序号。
    let first_cursor = shared.cursor.saturating_sub(shared.events.len() as u64);
    let skipped = since < first_cursor;
    let events_filtered: Vec<Value> = shared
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
        "events": events_filtered,
        "skipped": skipped,
        "state": shared.to_json(),
        "models": engine.models,
        "commands": engine.commands,
    }))
}

pub fn state() -> Result<Value, String> {
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Ok(json!({ "state": { "status": "idle", "streaming": false }, "models": [], "commands": [] }));
    };
    let shared = engine.shared.lock().unwrap();
    Ok(json!({
        "cursor": shared.cursor,
        "state": shared.to_json(),
        "models": engine.models,
        "commands": engine.commands,
    }))
}

fn make_prompt(body: &Value, model: Option<&Value>) -> Result<Value, String> {
    let message = body["message"].as_str().unwrap_or_default().trim();
    let images = match body.get("images") {
        None => &[][..],
        Some(Value::Array(items)) => items.as_slice(),
        _ => return Err("每条消息最多添加 4 张图片".into()),
    };
    let mut prompt = json!({"type": "prompt", "message": message});
    if images.is_empty() {
        if message.is_empty() {
            return Err("消息不能为空".into());
        }
        return Ok(prompt);
    }
    if model.is_some_and(|m| m["supportsImages"] == false) {
        return Err("当前模型不支持图片，请切换模型".into());
    }
    if message.starts_with('/') {
        return Err("斜杠命令不能携带图片".into());
    }
    prompt["images"] = Value::Array(checked_images(images.iter())?);
    Ok(prompt)
}

pub(crate) fn checked_images<'a>(images: impl Iterator<Item = &'a Value>) -> Result<Vec<Value>, String> {
    use base64::prelude::*;
    const MIB: usize = 1024 * 1024;
    let mut total = 0;
    let mut checked = Vec::new();
    for image in images {
        if checked.len() >= 4 {
            return Err("每条消息最多添加 4 张图片".into());
        }
        let data = image["data"].as_str().unwrap_or_default();
        if data.len() > (4 * MIB).div_ceil(3) * 4 {
            return Err("单张图片不能超过 4 MiB".into());
        }
        let bytes = BASE64_STANDARD.decode(data).map_err(|_| "图片编码无效")?;
        total += bytes.len();
        if bytes.len() > 4 * MIB || total > 8 * MIB {
            return Err("单张图片上限 4 MiB，合计上限 8 MiB".into());
        }
        let mime = image["mimeType"].as_str().unwrap_or_default();
        let valid = match mime {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
            "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            _ => false,
        };
        if !valid || image["type"] != "image" {
            return Err("图片格式无效，请使用 PNG、JPEG 或 WebP".into());
        }
        checked.push(json!({"type": "image", "data": data, "mimeType": mime}));
    }
    Ok(checked)
}

pub fn send(body: &Value) -> Result<Value, String> {
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Err("还没有打开会话".to_owned());
    };
    let model = engine.shared.lock().unwrap().model.clone();
    let prompt = make_prompt(body, model.as_ref())?;
    {
        let mut shared = engine.shared.lock().unwrap();
        if shared.streaming {
            return Err("当前回复尚未结束".to_owned());
        }
        shared.error = None;
        shared.retry = None;
        shared.streaming = true;
        shared.status = "streaming".to_owned();
    }
    match engine.request(prompt, Duration::from_secs(30)) {
        Ok(data) => Ok(json!({ "ok": true, "disposition": data.get("disposition").cloned().unwrap_or(Value::Null) })),
        Err(err) => {
            let mut shared = engine.shared.lock().unwrap();
            shared.streaming = false;
            if shared.status == "streaming" {
                shared.status = "ready".to_owned();
            }
            Err(err)
        }
    }
}

pub fn abort() -> Result<Value, String> {
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Ok(json!({ "ok": true }));
    };
    engine.request(json!({ "type": "abort" }), Duration::from_secs(20))?;
    Ok(json!({ "ok": true }))
}

pub fn compact(body: &Value) -> Result<Value, String> {
    let instructions = body
        .get("customInstructions")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Err("还没有打开会话".to_owned());
    };
    if !engine.alive() {
        return Err("pi 进程已退出".to_owned());
    }
    if engine.shared.lock().unwrap().streaming {
        return Err("当前回复尚未结束，无法压缩上下文".to_owned());
    }
    let mut command = json!({ "type": "compact" });
    if let Some(instructions) = instructions {
        command["customInstructions"] = json!(instructions);
    }
    let data = engine.request(command, Duration::from_secs(240))?;
    Ok(json!({ "ok": true, "compaction": data }))
}

pub fn set_model(body: &Value) -> Result<Value, String> {
    let provider = body.get("provider").and_then(Value::as_str).unwrap_or_default().to_owned();
    let model_id = body.get("modelId").and_then(Value::as_str).unwrap_or_default().to_owned();
    if provider.is_empty() || model_id.is_empty() {
        return Err("缺少模型 provider 或 modelId".to_owned());
    }
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Err("还没有打开会话".to_owned());
    };
    let data = engine.request(json!({ "type": "set_model", "provider": provider, "modelId": model_id }), Duration::from_secs(15))?;
    let model = normalize_model(Some(&data)).or_else(|| Some(json!({ "provider": provider, "id": model_id, "name": model_id, "reasoning": false })));
    {
        let mut shared = engine.shared.lock().unwrap();
        shared.model = model;
        shared.updated_at = now_ms();
    }
    Ok(json!({ "ok": true, "state": engine.state_json() }))
}

pub fn set_thinking(body: &Value) -> Result<Value, String> {
    let level = body.get("level").and_then(Value::as_str).unwrap_or_default().to_owned();
    if level.is_empty() {
        return Err("缺少 thinking level".to_owned());
    }
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Err("还没有打开会话".to_owned());
    };
    engine.request(json!({ "type": "set_thinking_level", "level": level }), Duration::from_secs(10))?;
    {
        let mut shared = engine.shared.lock().unwrap();
        shared.thinking_level = Some(level);
        shared.updated_at = now_ms();
    }
    Ok(json!({ "ok": true, "state": engine.state_json() }))
}

/// 主动向 pi 重新读取状态（新会话拿到 sessionFile、模型变更同步）。
pub fn sync() -> Result<Value, String> {
    let guard = engine_slot().lock().unwrap();
    let Some(engine) = guard.as_ref() else {
        return Ok(json!({ "state": { "status": "idle", "streaming": false } }));
    };
    let data = engine.request(json!({ "type": "get_state" }), Duration::from_secs(10))?;
    let mut shared = engine.shared.lock().unwrap();
    if let Some(file) = data.get("sessionFile").and_then(Value::as_str) {
        shared.session_file = Some(file.to_owned());
    }
    if let Some(id) = data.get("sessionId").and_then(Value::as_str) {
        shared.session_id = Some(id.to_owned());
    }
    if let Some(model) = normalize_model(data.get("model")) {
        shared.model = Some(model);
    }
    if let Some(level) = data.get("thinkingLevel").and_then(Value::as_str) {
        shared.thinking_level = Some(level.to_owned());
    }
    let streaming = data.get("isStreaming").and_then(Value::as_bool).unwrap_or(shared.streaming);
    shared.streaming = streaming;
    if !streaming && shared.status == "streaming" {
        shared.status = "ready".to_owned();
    }
    shared.updated_at = now_ms();
    Ok(json!({ "state": shared.to_json() }))
}

pub fn close() -> Result<Value, String> {
    shutdown_current();
    Ok(json!({ "ok": true }))
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_prompt_keeps_only_pi_fields_and_checks_capability() {
        let data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=";
        let image = json!({"type":"image", "data":data, "mimeType":"image/png"});
        let mut body = json!({"message":"", "images":[image]});
        body["images"][0]["path"] = json!("never forward");
        let model = normalize_model(Some(&json!({"id":"vision", "input":["text", "image"]}))).unwrap();
        assert_eq!(model["supportsImages"], true);
        let prompt = make_prompt(&body, Some(&model)).unwrap();
        assert_eq!(prompt["images"], json!([image]));
        assert_eq!(prompt["type"], "prompt");
        let echo = normalize_event(&json!({
            "type": "message_start",
            "message": {"role": "user", "id": "u1", "content": prompt["images"]}
        })).unwrap();
        assert_eq!(echo, json!({"kind":"user_message", "id":"u1", "text":"[图片]", "imageCount":1}));
        assert!(make_prompt(&json!({"message":"/new", "images":[image]}), None).is_err());
        let text_only = normalize_model(Some(&json!({"id":"text", "input":["text"]}))).unwrap();
        assert!(make_prompt(&body, Some(&text_only)).is_err());
        assert_eq!(make_prompt(&json!({"message":" hi "}), None).unwrap(), json!({"type":"prompt", "message":"hi"}));
        assert!(make_prompt(&json!({"images":vec![image; 5]}), None).is_err());
        for invalid in ["not base64", "dGV4dA=="] {
            body["images"][0]["data"] = json!(invalid);
            assert!(make_prompt(&body, None).is_err());
        }
    }
}
