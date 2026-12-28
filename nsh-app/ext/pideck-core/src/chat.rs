use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

const MAX_EVENT_BUFFER: usize = 4000;
const MAX_RUNTIMES: usize = 8;
const OPEN_TIMEOUT: Duration = Duration::from_secs(25);
const REAPER_INTERVAL: Duration = Duration::from_secs(30);
const DEFAULT_PI_MAX_OLD_SPACE_MB: u32 = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IdlePolicy {
    pub auto_release: bool,
    pub keep_count: usize,
    pub timeout_min: u32,
}

impl Default for IdlePolicy {
    fn default() -> Self {
        Self {
            auto_release: true,
            keep_count: 1,
            timeout_min: 10,
        }
    }
}

impl IdlePolicy {
    fn timeout_ms(self) -> f64 {
        (self.timeout_min.max(1) as f64) * 60_000.0
    }

    fn to_json(self) -> Value {
        json!({
            "autoRelease": self.auto_release,
            "keepCount": self.keep_count,
            "timeoutMin": self.timeout_min,
        })
    }
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    type Handle = *mut c_void;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(security_attributes: *mut c_void, name: *const u16) -> Handle;
        fn SetInformationJobObject(
            job: Handle,
            info_class: u32,
            info: *const c_void,
            info_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn TerminateJobObject(job: Handle, exit_code: u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    /// 绑定到单个子进程树的 Windows Job Object：
    /// - 设置 `KILL_ON_JOB_CLOSE`，宿主退出/崩溃时由内核自动回收整棵子进程树；
    /// - `terminate()` 显式结束残留的孙进程（如 stdio MCP / uv / python）。
    pub(super) struct JobHandle(Handle);

    // SAFETY: Windows Job Object 是内核句柄，跨线程传递和调用 Win32 API 是安全的。
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    impl JobHandle {
        pub(super) fn for_child(child: &Child) -> Option<Self> {
            let job = unsafe { CreateJobObjectW(std::ptr::null_mut(), std::ptr::null()) };
            if job.is_null() {
                return None;
            }
            let mut info = JobObjectExtendedLimitInformation::default();
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = unsafe {
                SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    &info as *const _ as *const c_void,
                    size_of::<JobObjectExtendedLimitInformation>() as u32,
                )
            };
            if ok == 0 {
                unsafe { CloseHandle(job) };
                return None;
            }
            let assigned = unsafe { AssignProcessToJobObject(job, child.as_raw_handle()) };
            if assigned == 0 {
                unsafe { CloseHandle(job) };
                return None;
            }
            Some(Self(job))
        }

        pub(super) fn terminate(&self) {
            if !self.0.is_null() {
                unsafe {
                    TerminateJobObject(self.0, 1);
                }
            }
        }
    }

    impl Drop for JobHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
                self.0 = std::ptr::null_mut();
            }
        }
    }
}

#[cfg(windows)]
fn kill_process_tree_fallback(pid: u32) {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    configure_hidden(&mut cmd);
    let _ = cmd.status();
}

/// 后台会话运行时注册表：每个 pi 会话拥有独立的子进程、事件缓冲和状态，
/// 切换会话不会杀掉正在生成的 Agent，空闲运行时按 LRU 淘汰。
struct RuntimeRegistry {
    active_id: Option<u64>,
    runtimes: Vec<Arc<Engine>>,
}

impl RuntimeRegistry {
    fn new() -> Self {
        Self { active_id: None, runtimes: Vec::new() }
    }

    fn get(&self, id: u64) -> Option<Arc<Engine>> {
        self.runtimes.iter().find(|engine| engine.id == id).cloned()
    }

    fn active(&self) -> Option<Arc<Engine>> {
        self.active_id.and_then(|id| self.get(id))
    }

    fn remove_active(&mut self) -> Option<Arc<Engine>> {
        let id = self.active_id?;
        self.remove(id)
    }

    fn remove(&mut self, id: u64) -> Option<Arc<Engine>> {
        let Some(pos) = self.runtimes.iter().position(|engine| engine.id == id) else {
            return None;
        };
        let engine = self.runtimes.remove(pos);
        if self.active_id == Some(id) {
            self.active_id = None;
        }
        Some(engine)
    }

    /// 挑选可淘汰的运行时：先清理已退出进程，再按最久未更新时间淘汰空闲会话；
    /// 正在生成（streaming）的会话永不淘汰。
    fn evict_candidate(&self, exclude: Option<u64>) -> Option<u64> {
        if let Some(dead) = self.runtimes.iter().find(|engine| Some(engine.id) != exclude && !engine.alive()) {
            return Some(dead.id);
        }
        self.runtimes
            .iter()
            .filter(|engine| Some(engine.id) != exclude && !engine.shared.lock().unwrap().streaming)
            .min_by(|a, b| {
                let at = a.shared.lock().unwrap().updated_at;
                let bt = b.shared.lock().unwrap().updated_at;
                at.partial_cmp(&bt).unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|engine| engine.id)
    }
}

static RUNTIMES: OnceLock<Mutex<RuntimeRegistry>> = OnceLock::new();
static IDLE_POLICY: OnceLock<Mutex<IdlePolicy>> = OnceLock::new();
static REAPER_STARTED: OnceLock<()> = OnceLock::new();
static NEXT_ENGINE_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_REQUEST_ID: AtomicU64 = AtomicU64::new(1);

fn runtime_slot() -> &'static Mutex<RuntimeRegistry> {
    RUNTIMES.get_or_init(|| Mutex::new(RuntimeRegistry::new()))
}

fn idle_policy_slot() -> &'static Mutex<IdlePolicy> {
    IDLE_POLICY.get_or_init(|| Mutex::new(IdlePolicy::default()))
}

pub fn current_idle_policy() -> IdlePolicy {
    *idle_policy_slot().lock().unwrap()
}

/// 更新后台闲置运行时回收策略；若调低保留上限或启用自动回收，立刻在后台线程清理多余闲置进程。
pub fn configure_idle_policy(auto_release: bool, keep_count: u32, timeout_min: u32) {
    let policy = IdlePolicy {
        auto_release,
        keep_count: (keep_count as usize).min(MAX_RUNTIMES),
        timeout_min: timeout_min.clamp(1, 240),
    };
    *idle_policy_slot().lock().unwrap() = policy;
    ensure_reaper_started();
    let evicted = {
        let mut reg = runtime_slot().lock().unwrap();
        collect_reapable(&mut reg, policy, now_ms())
    };
    if !evicted.is_empty() {
        std::thread::spawn(move || {
            for engine in evicted {
                engine.stop();
            }
        });
    }
}

fn ensure_reaper_started() {
    REAPER_STARTED.get_or_init(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(REAPER_INTERVAL);
            let policy = current_idle_policy();
            let evicted = {
                let mut reg = runtime_slot().lock().unwrap();
                collect_reapable(&mut reg, policy, now_ms())
            };
            for engine in evicted {
                engine.stop();
            }
        });
    });
}

/// 按当前回收策略挑选可立即释放的后台运行时：
/// - 正在生成（streaming）的运行时永不回收；
/// - 当前激活运行时（active_id）永不回收；
/// - 已退出的后台死进程始终清理；
/// - 开启 `auto_release` 后，超出 `keep_count` 或闲置时长达到 `timeout_min` 的后台空闲进程被回收。
fn collect_reapable(reg: &mut RuntimeRegistry, policy: IdlePolicy, now: f64) -> Vec<Arc<Engine>> {
    let active_id = reg.active_id;
    let mut remove_ids: Vec<u64> = Vec::new();
    let mut idle_bg: Vec<(u64, f64)> = Vec::new();

    for engine in &reg.runtimes {
        if Some(engine.id) == active_id {
            continue;
        }
        if !engine.alive() {
            remove_ids.push(engine.id);
            continue;
        }
        let shared = engine.shared.lock().unwrap();
        if shared.streaming {
            continue;
        }
        idle_bg.push((engine.id, shared.updated_at));
    }

    if policy.auto_release {
        // 最近活跃的排前面，优先保留最新用过的 `keep_count` 个；其余或超时的全部回收。
        idle_bg.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let timeout_ms = policy.timeout_ms();
        for (idx, (id, updated_at)) in idle_bg.into_iter().enumerate() {
            let idle_ms = (now - updated_at).max(0.0);
            if idx >= policy.keep_count || idle_ms >= timeout_ms {
                remove_ids.push(id);
            }
        }
    }

    let mut removed = Vec::new();
    for id in remove_ids {
        if let Some(engine) = reg.remove(id) {
            removed.push(engine);
        }
    }
    removed
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn normalize_session_path(path: &str) -> String {
    path.trim().replace('\\', "/").trim_end_matches('/').to_lowercase()
}

pub(crate) fn configure_hidden(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
}

fn program_is_node(program: &str) -> bool {
    Path::new(program)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("node"))
        .unwrap_or(false)
}

fn node_memory_args_with(program: &str, is_probe: bool, env_mb: Option<&str>, node_options: Option<&str>) -> Vec<String> {
    if !program_is_node(program) {
        return Vec::new();
    }
    let mut args = vec![
        "--optimize-for-size".to_owned(),
        "--max-semi-space-size=1".to_owned(),
    ];
    if is_probe {
        return args;
    }
    let already_capped = node_options
        .map(|raw| raw.contains("--max-old-space-size"))
        .unwrap_or(false);
    if already_capped {
        return args;
    }
    let max_mb = match env_mb.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match raw.parse::<u32>() {
            Ok(0) => None,
            Ok(v) => Some(v.clamp(256, 8192)),
            Err(_) => Some(DEFAULT_PI_MAX_OLD_SPACE_MB),
        },
        None => Some(DEFAULT_PI_MAX_OLD_SPACE_MB),
    };
    if let Some(mb) = max_mb {
        args.push(format!("--max-old-space-size={mb}"));
    }
    args
}

fn apply_node_memory_flags(cmd: &mut Command, cli: &PiCli, is_probe: bool) {
    let env_mb = std::env::var("PIDECK_PI_MAX_OLD_SPACE_MB").ok();
    let node_opts = std::env::var("NODE_OPTIONS").ok();
    let flags = node_memory_args_with(&cli.program, is_probe, env_mb.as_deref(), node_opts.as_deref());
    if !flags.is_empty() {
        cmd.args(flags);
    }
}

#[derive(Debug, Clone)]
pub(crate) struct PiCli {
    pub(crate) program: String,
    pub(crate) prefix: Vec<String>,
    pub(crate) label: String,
}

#[cfg(windows)]
fn pi_bundle_cli(root: &Path) -> PathBuf {
    root.join("node_modules")
        .join("@earendil-works")
        .join("pi-coding-agent")
        .join("dist")
        .join("bundle")
        .join("cli.js")
}

#[cfg(windows)]
fn find_node_program(dir: &Path, path_var: Option<&std::ffi::OsStr>) -> String {
    let local_node = dir.join("node.exe");
    if local_node.is_file() {
        return local_node.to_string_lossy().into_owned();
    }
    if let Some(paths) = path_var {
        for entry in std::env::split_paths(paths) {
            let candidate = entry.join("node.exe");
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    "node".to_owned()
}

/// Windows 上 CreateProcess 不会按 PATHEXT 解析 pi.cmd，直接 node 跑 cli.js 最稳。
#[cfg(windows)]
fn pi_cli_from_npm_dir(dir: &Path, path_var: Option<&std::ffi::OsStr>) -> Option<PiCli> {
    let cli = pi_bundle_cli(dir);
    if !cli.is_file() || (!dir.join("pi.cmd").is_file() && !dir.join("pi").is_file()) {
        return None;
    }
    let program = find_node_program(dir, path_var);
    let label = cli.to_string_lossy().into_owned();
    Some(PiCli {
        program,
        prefix: vec![label.clone()],
        label,
    })
}

#[cfg(windows)]
fn locate_windows_pi(
    path_var: Option<&std::ffi::OsStr>,
    local_appdata: Option<&std::ffi::OsStr>,
    appdata: Option<&std::ffi::OsStr>,
) -> Option<PiCli> {
    if let Some(local) = local_appdata {
        let base = PathBuf::from(local).join("mise").join("installs").join("node");
        let mut dirs: Vec<PathBuf> = std::fs::read_dir(&base)
            .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect())
            .unwrap_or_default();
        dirs.sort();
        dirs.reverse();
        for dir in dirs {
            let node = dir.join("node.exe");
            let cli = pi_bundle_cli(&dir);
            if node.is_file() && cli.is_file() {
                let label = cli.to_string_lossy().into_owned();
                return Some(PiCli {
                    program: node.to_string_lossy().into_owned(),
                    prefix: vec![label.clone()],
                    label,
                });
            }
        }
    }

    if let Some(paths) = path_var {
        for dir in std::env::split_paths(paths) {
            let native_exe = dir.join("pi.exe");
            if native_exe.is_file() {
                let path = native_exe.to_string_lossy().into_owned();
                return Some(PiCli {
                    program: path.clone(),
                    prefix: Vec::new(),
                    label: path,
                });
            }
            if let Some(found) = pi_cli_from_npm_dir(&dir, path_var) {
                return Some(found);
            }
        }
    }

    if let Some(appdata) = appdata {
        let npm_dir = PathBuf::from(appdata).join("npm");
        if let Some(found) = pi_cli_from_npm_dir(&npm_dir, path_var) {
            return Some(found);
        }
    }

    None
}

pub(crate) fn locate_pi() -> Result<PiCli, String> {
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
        let path_var = std::env::var_os("PATH");
        let local_appdata = std::env::var_os("LOCALAPPDATA");
        let appdata = std::env::var_os("APPDATA");
        if let Some(found) = locate_windows_pi(path_var.as_deref(), local_appdata.as_deref(), appdata.as_deref()) {
            return Ok(found);
        }
    }

    // 非 Windows，或未命中已知布局时的兜底。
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
                "usage": message.get("usage").cloned().unwrap_or(Value::Null),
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
            "startedAt": now_ms(),
        })),
        "auto_retry_end" => Some(json!({
            "kind": "retry_end",
            "success": msg.get("success").and_then(Value::as_bool).unwrap_or(false),
            "attempt": msg.get("attempt").cloned().unwrap_or(json!(0)),
            "finalError": msg.get("finalError").and_then(Value::as_str).unwrap_or_default(),
        })),
        "compaction_start" => Some(json!({ "kind": "notice", "tone": "muted", "text": "正在压缩上下文…" })),
        "compaction_end" => Some(json!({ "kind": "notice", "tone": "muted", "text": "上下文压缩完成", "compacted": true })),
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

struct LiveTurn {
    active: bool,
    next_seq: u64,
    messages: Vec<Value>,
    pending_tool_names: HashMap<String, String>,
}

impl LiveTurn {
    fn new() -> Self {
        Self {
            active: false,
            next_seq: 0,
            messages: Vec::new(),
            pending_tool_names: HashMap::new(),
        }
    }

    fn clear(&mut self) {
        self.active = false;
        self.messages.clear();
        self.pending_tool_names.clear();
    }

    fn next_id(&mut self, prefix: &str) -> String {
        self.next_seq += 1;
        format!("live-{prefix}-{}", self.next_seq)
    }

    fn begin_user(&mut self, text: &str, image_count: usize) {
        self.clear();
        self.active = true;
        self.messages.push(json!({
            "id": "",
            "kind": "user",
            "text": text,
            "imageCount": image_count,
            "timestamp": now_ms(),
        }));
    }

    fn last_streaming_assistant_index(&self) -> Option<usize> {
        for (idx, msg) in self.messages.iter().enumerate().rev() {
            if msg.get("kind").and_then(Value::as_str) == Some("user") {
                break;
            }
            if msg.get("kind").and_then(Value::as_str) == Some("assistant")
                && msg.get("streaming").and_then(Value::as_bool) == Some(true)
            {
                return Some(idx);
            }
        }
        None
    }

    fn ensure_streaming_assistant(&mut self, id: &str) -> usize {
        if !id.is_empty() {
            if let Some(idx) = self
                .messages
                .iter()
                .rposition(|m| m.get("kind").and_then(Value::as_str) == Some("assistant") && m.get("id").and_then(Value::as_str) == Some(id))
            {
                return idx;
            }
        }
        if let Some(idx) = self.last_streaming_assistant_index() {
            return idx;
        }
        let assigned = if id.is_empty() { self.next_id("assistant") } else { id.to_owned() };
        self.messages.push(json!({
            "id": assigned,
            "kind": "assistant",
            "blocks": [],
            "streaming": true,
            "timestamp": now_ms(),
        }));
        self.messages.len() - 1
    }

    fn append_delta(&mut self, block_type: &str, delta: &str) {
        if delta.is_empty() {
            return;
        }
        self.active = true;
        let idx = self.ensure_streaming_assistant("");
        if let Some(blocks) = self.messages[idx].get_mut("blocks").and_then(Value::as_array_mut) {
            if let Some(last) = blocks.last_mut() {
                if last.get("type").and_then(Value::as_str) == Some(block_type) {
                    if let Some(existing) = last.get("text").and_then(Value::as_str) {
                        let mut combined = String::with_capacity(existing.len() + delta.len());
                        combined.push_str(existing);
                        combined.push_str(delta);
                        last["text"] = Value::String(combined);
                        return;
                    }
                }
            }
            blocks.push(json!({ "type": block_type, "text": delta }));
        }
    }

    fn upsert_tool(&mut self, tool_id: &str, patch: Value, fallback_name: &str) {
        if tool_id.is_empty() {
            return;
        }
        self.active = true;
        let mut fallback_idx: Option<usize> = None;
        for idx in (0..self.messages.len()).rev() {
            let role = self.messages[idx].get("kind").and_then(Value::as_str);
            if role == Some("user") {
                break;
            }
            if role != Some("assistant") {
                continue;
            }
            if fallback_idx.is_none() {
                fallback_idx = Some(idx);
            }
            if let Some(blocks) = self.messages[idx].get_mut("blocks").and_then(Value::as_array_mut) {
                if let Some(block) = blocks.iter_mut().find(|b| {
                    b.get("type").and_then(Value::as_str) == Some("tool")
                        && b.get("id").and_then(Value::as_str) == Some(tool_id)
                }) {
                    if let (Some(dst), Some(src)) = (block.as_object_mut(), patch.as_object()) {
                        for (k, v) in src {
                            dst.insert(k.clone(), v.clone());
                        }
                    }
                    return;
                }
            }
        }
        let mut block = json!({
            "type": "tool",
            "id": tool_id,
            "name": fallback_name,
            "summary": fallback_name,
            "done": false,
            "isError": false,
            "result": "",
        });
        if let (Some(dst), Some(src)) = (block.as_object_mut(), patch.as_object()) {
            for (k, v) in src {
                dst.insert(k.clone(), v.clone());
            }
        }
        let target_idx = match fallback_idx {
            Some(idx) => idx,
            None => self.ensure_streaming_assistant(""),
        };
        if let Some(blocks) = self.messages[target_idx].get_mut("blocks").and_then(Value::as_array_mut) {
            blocks.push(block);
        }
    }

    fn merge_assistant_blocks(existing: &[Value], incoming: &[Value]) -> Vec<Value> {
        let mut tool_map: HashMap<String, Value> = HashMap::new();
        for b in existing {
            if b.get("type").and_then(Value::as_str) == Some("tool") {
                if let Some(id) = b.get("id").and_then(Value::as_str) {
                    if !id.is_empty() {
                        tool_map.insert(id.to_owned(), b.clone());
                    }
                }
            }
        }
        let mut seen: HashSet<String> = HashSet::new();
        let mut merged: Vec<Value> = Vec::new();
        for b in incoming {
            if b.get("type").and_then(Value::as_str) == Some("tool") {
                let id = b.get("id").and_then(Value::as_str).unwrap_or_default();
                if !id.is_empty() {
                    seen.insert(id.to_owned());
                    if let Some(prev) = tool_map.get(id) {
                        let mut combined = prev.clone();
                        if let (Some(dst), Some(src)) = (combined.as_object_mut(), b.as_object()) {
                            for (k, v) in src {
                                dst.insert(k.clone(), v.clone());
                            }
                            if let Some(done) = prev.get("done") {
                                dst.insert("done".to_owned(), done.clone());
                            }
                            if let Some(is_err) = prev.get("isError") {
                                dst.insert("isError".to_owned(), is_err.clone());
                            }
                            if let Some(res) = prev.get("result") {
                                if !res.as_str().unwrap_or_default().is_empty() {
                                    dst.insert("result".to_owned(), res.clone());
                                }
                            }
                            if let Some(dur) = prev.get("durationMs") {
                                dst.insert("durationMs".to_owned(), dur.clone());
                            }
                        }
                        merged.push(combined);
                        continue;
                    }
                }
            }
            merged.push(b.clone());
        }
        for b in existing {
            if b.get("type").and_then(Value::as_str) == Some("tool") {
                let id = b.get("id").and_then(Value::as_str).unwrap_or_default();
                if !id.is_empty() && !seen.contains(id) {
                    merged.push(b.clone());
                }
            }
        }
        if merged.is_empty() && !existing.is_empty() {
            return existing.to_vec();
        }
        merged
    }

    fn apply_event(&mut self, event: &Value) {
        let Some(kind) = event.get("kind").and_then(Value::as_str) else { return };
        match kind {
            "agent_start" => {
                self.active = true;
            }
            "user_message" => {
                self.active = true;
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default();
                let text = event.get("text").and_then(Value::as_str).unwrap_or_default();
                let image_count = event.get("imageCount").and_then(Value::as_u64).unwrap_or(0) as usize;
                if let Some(last) = self.messages.last_mut() {
                    if last.get("kind").and_then(Value::as_str) == Some("user")
                        && last.get("id").and_then(Value::as_str).unwrap_or_default().is_empty()
                    {
                        if !id.is_empty() {
                            last["id"] = json!(id);
                        }
                        if image_count == 0 && !text.is_empty() {
                            last["text"] = json!(text);
                        }
                        return;
                    }
                }
                let assigned = if id.is_empty() { self.next_id("user") } else { id.to_owned() };
                self.messages.push(json!({
                    "id": assigned,
                    "kind": "user",
                    "text": text,
                    "imageCount": image_count,
                    "timestamp": now_ms(),
                }));
            }
            "assistant_start" => {
                self.active = true;
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default();
                self.ensure_streaming_assistant(id);
            }
            "text_delta" => {
                let delta = event.get("delta").and_then(Value::as_str).unwrap_or_default();
                self.append_delta("text", delta);
            }
            "thinking_delta" => {
                let delta = event.get("delta").and_then(Value::as_str).unwrap_or_default();
                self.append_delta("thinking", delta);
            }
            "toolcall_start" => {
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default();
                let name = event.get("name").and_then(Value::as_str).unwrap_or("tool");
                if !id.is_empty() {
                    self.pending_tool_names.insert(id.to_owned(), name.to_owned());
                    self.upsert_tool(
                        id,
                        json!({
                            "name": name,
                            "summary": name,
                            "done": false,
                            "isError": false,
                            "result": "",
                        }),
                        name,
                    );
                }
            }
            "toolcall" => {
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default();
                let fallback = self.pending_tool_names.remove(id).unwrap_or_else(|| "tool".to_owned());
                let name = event
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&fallback);
                let args = event.get("args").cloned().unwrap_or_else(|| json!({}));
                let summary = event
                    .get("summary")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(name);
                self.upsert_tool(
                    id,
                    json!({
                        "name": name,
                        "args": args,
                        "summary": summary,
                        "done": false,
                        "isError": false,
                    }),
                    name,
                );
            }
            "tool_start" => {
                let id = event.get("toolCallId").and_then(Value::as_str).unwrap_or_default();
                let name = event.get("toolName").and_then(Value::as_str).unwrap_or("tool");
                let args = event.get("args").cloned().unwrap_or_else(|| json!({}));
                let summary = event
                    .get("summary")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(name);
                self.upsert_tool(
                    id,
                    json!({
                        "name": name,
                        "args": args,
                        "summary": summary,
                        "done": false,
                        "isError": false,
                    }),
                    name,
                );
            }
            "tool_update" => {
                let id = event.get("toolCallId").and_then(Value::as_str).unwrap_or_default();
                if let Some(preview) = event.get("preview").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    self.upsert_tool(id, json!({ "result": preview }), "tool");
                }
            }
            "tool_end" => {
                let id = event.get("toolCallId").and_then(Value::as_str).unwrap_or_default();
                let name = event.get("toolName").and_then(Value::as_str).unwrap_or("tool");
                let is_error = event.get("isError").and_then(Value::as_bool).unwrap_or(false);
                let mut patch = json!({ "done": true, "isError": is_error });
                if let Some(preview) = event.get("preview").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    patch["result"] = json!(preview);
                }
                if let Some(dur) = event.get("durationMs").filter(|v| v.is_number()) {
                    patch["durationMs"] = dur.clone();
                }
                self.upsert_tool(id, patch, name);
            }
            "assistant_end" => {
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default();
                let incoming = event.get("blocks").and_then(Value::as_array).cloned().unwrap_or_default();
                let idx = if !id.is_empty() {
                    self.messages
                        .iter()
                        .rposition(|m| m.get("kind").and_then(Value::as_str) == Some("assistant") && m.get("id").and_then(Value::as_str) == Some(id))
                        .or_else(|| self.last_streaming_assistant_index())
                } else {
                    self.last_streaming_assistant_index()
                };
                let existing = idx
                    .and_then(|i| self.messages[i].get("blocks").and_then(Value::as_array))
                    .cloned()
                    .unwrap_or_default();
                let merged = Self::merge_assistant_blocks(&existing, &incoming);
                let stop_reason = event.get("stopReason").cloned().unwrap_or(Value::Null);
                let error_message = event.get("errorMessage").cloned().unwrap_or(Value::Null);
                if merged.is_empty() {
                    if let Some(i) = idx {
                        self.messages.remove(i);
                    }
                } else if let Some(i) = idx {
                    if !id.is_empty() {
                        self.messages[i]["id"] = json!(id);
                    }
                    self.messages[i]["blocks"] = Value::Array(merged);
                    self.messages[i]["streaming"] = json!(false);
                    self.messages[i]["stopReason"] = stop_reason;
                    self.messages[i]["errorMessage"] = error_message;
                } else {
                    let assigned = if id.is_empty() { self.next_id("assistant") } else { id.to_owned() };
                    self.messages.push(json!({
                        "id": assigned,
                        "kind": "assistant",
                        "blocks": merged,
                        "streaming": false,
                        "stopReason": stop_reason,
                        "errorMessage": error_message,
                        "timestamp": now_ms(),
                    }));
                }
            }
            "settled" => {
                self.clear();
            }
            _ => {}
        }
    }

    fn snapshot(&self) -> Vec<Value> {
        if !self.active {
            return Vec::new();
        }
        self.messages
            .iter()
            .enumerate()
            .map(|(idx, msg)| {
                let mut cloned = msg.clone();
                if cloned.get("id").and_then(Value::as_str).unwrap_or_default().is_empty() {
                    let kind = cloned.get("kind").and_then(Value::as_str).unwrap_or("msg");
                    cloned["id"] = json!(format!("live-{kind}-{idx}"));
                }
                cloned
            })
            .collect()
    }
}

#[derive(Default)]
struct LiveStats {
    turns: usize,
    model_calls: usize,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read: Option<u64>,
    cache_write: Option<u64>,
    cache_total: Option<u64>,
    total_tokens: Option<u64>,
    request_tokens: Option<u64>,
    context_tokens: Option<u64>,
    context_window: Option<u64>,
    context_percent: Option<f64>,
    context_message_tokens: Option<u64>,
    cache_hit_percent: Option<f64>,
    cache_hit_average_percent: Option<f64>,
    cache_hit_sample_count: usize,
    cache_hit_sum: f64,
    cost: Option<f64>,
    ttft_ms: Option<f64>,
    total_ms: Option<f64>,
    tps: Option<f64>,
    end_to_end_tps: Option<f64>,
    session_tps: Option<f64>,
    turn_started_at: Option<f64>,
    first_token_at: Option<f64>,
    session_output_tokens: u64,
    session_stream_ms: f64,
}

impl LiveStats {
    fn recompute_context_percent(&mut self) {
        if let (Some(used), Some(window)) = (self.context_tokens, self.context_window) {
            if window > 0 {
                self.context_percent = Some(((used as f64) / (window as f64) * 100.0).clamp(0.0, 100.0));
            }
        }
    }

    fn set_context_window_from_model(&mut self, model: Option<&Value>) {
        if let Some(win) = model
            .and_then(|m| m.get("contextWindow"))
            .and_then(Value::as_u64)
            .filter(|&w| w > 0)
        {
            self.context_window = Some(win);
            self.recompute_context_percent();
        }
    }

    fn on_user_send(&mut self) {
        self.turns += 1;
        self.turn_started_at = Some(now_ms());
        self.first_token_at = None;
    }

    fn on_turn_start(&mut self) {
        if self.turn_started_at.is_none() {
            self.turn_started_at = Some(now_ms());
        }
        self.first_token_at = None;
    }

    fn on_first_token(&mut self) {
        if self.turn_started_at.is_some() && self.first_token_at.is_none() {
            self.first_token_at = Some(now_ms());
        }
    }

    fn on_assistant_end(&mut self, event: &Value, model: Option<&Value>) {
        self.set_context_window_from_model(model);
        let now = now_ms();
        let started = self.turn_started_at.take();
        let first_tok = self.first_token_at.take();
        let stop_reason = event.get("stopReason").and_then(Value::as_str).unwrap_or_default();
        let aborted_or_error = matches!(stop_reason, "aborted" | "error");
        let mut reply_output: Option<u64> = None;

        if let Some(usage_val) = event.get("usage").filter(|v| v.is_object()) {
            if let Some(sample) = crate::history::extract_usage_sample(usage_val) {
                self.model_calls += 1;
                if let Some(n) = sample.input {
                    self.input_tokens = Some(self.input_tokens.unwrap_or(0).saturating_add(n));
                }
                if let Some(n) = sample.output {
                    reply_output = Some(n);
                    self.output_tokens = Some(self.output_tokens.unwrap_or(0).saturating_add(n));
                }
                if let Some(n) = sample.cache_read {
                    self.cache_read = Some(self.cache_read.unwrap_or(0).saturating_add(n));
                }
                if let Some(n) = sample.cache_write {
                    self.cache_write = Some(self.cache_write.unwrap_or(0).saturating_add(n));
                }
                if self.cache_read.is_some() || self.cache_write.is_some() {
                    self.cache_total = Some(self.cache_read.unwrap_or(0).saturating_add(self.cache_write.unwrap_or(0)));
                }
                if self.input_tokens.is_some()
                    || self.output_tokens.is_some()
                    || self.cache_read.is_some()
                    || self.cache_write.is_some()
                {
                    self.total_tokens = Some(
                        self.input_tokens
                            .unwrap_or(0)
                            .saturating_add(self.output_tokens.unwrap_or(0))
                            .saturating_add(self.cache_read.unwrap_or(0))
                            .saturating_add(self.cache_write.unwrap_or(0)),
                    );
                }
                if let Some(c) = sample.cost {
                    self.cost = Some(self.cost.unwrap_or(0.0) + c);
                }
                let prompt = sample
                    .input
                    .unwrap_or(0)
                    .saturating_add(sample.cache_read.unwrap_or(0))
                    .saturating_add(sample.cache_write.unwrap_or(0));
                if prompt > 0 {
                    let hit = ((sample.cache_read.unwrap_or(0) as f64) / (prompt as f64) * 100.0).clamp(0.0, 100.0);
                    self.cache_hit_percent = Some(hit);
                    self.cache_hit_sum += hit;
                    self.cache_hit_sample_count += 1;
                    self.cache_hit_average_percent =
                        Some((self.cache_hit_sum / (self.cache_hit_sample_count as f64)).clamp(0.0, 100.0));
                    if !aborted_or_error {
                        self.request_tokens = Some(prompt);
                        self.context_tokens = Some(prompt);
                        self.recompute_context_percent();
                    }
                }
            }
        }

        if let Some(start) = started {
            let total_ms = (now - start).max(0.0);
            if total_ms > 0.0 {
                self.total_ms = Some(total_ms);
            }
            if let Some(ft) = first_tok {
                let ttft = (ft - start).max(0.0);
                self.ttft_ms = Some(ttft);
                if let Some(out) = reply_output.filter(|&n| n > 0) {
                    let stream_ms = (now - ft).max(1.0);
                    self.tps = Some((out as f64) / (stream_ms / 1000.0));
                    self.session_output_tokens = self.session_output_tokens.saturating_add(out);
                    self.session_stream_ms += stream_ms;
                    if self.session_stream_ms > 0.0 {
                        self.session_tps = Some((self.session_output_tokens as f64) / (self.session_stream_ms / 1000.0));
                    }
                }
            }
            if let Some(out) = reply_output.filter(|&n| n > 0) {
                if total_ms > 0.0 {
                    self.end_to_end_tps = Some((out as f64) / (total_ms / 1000.0));
                }
            }
        }
    }

    fn apply_file_stats(&mut self, file_stats: &Value) {
        if let Some(t) = file_stats.get("turns").and_then(Value::as_u64) {
            self.turns = self.turns.max(t as usize);
        }
        if let Some(c) = file_stats.get("modelCalls").and_then(Value::as_u64) {
            self.model_calls = self.model_calls.max(c as usize);
        }
        if let Some(v) = file_stats.get("inputTokens").and_then(Value::as_u64) {
            self.input_tokens = Some(v);
        }
        if let Some(v) = file_stats.get("outputTokens").and_then(Value::as_u64) {
            self.output_tokens = Some(v);
        }
        if let Some(v) = file_stats.get("cacheRead").and_then(Value::as_u64) {
            self.cache_read = Some(v);
        }
        if let Some(v) = file_stats.get("cacheWrite").and_then(Value::as_u64) {
            self.cache_write = Some(v);
        }
        if let Some(v) = file_stats.get("cacheTotal").and_then(Value::as_u64) {
            self.cache_total = Some(v);
        }
        if let Some(v) = file_stats.get("totalTokens").and_then(Value::as_u64) {
            self.total_tokens = Some(v);
        }
        if let Some(v) = file_stats.get("requestTokens").and_then(Value::as_u64) {
            self.request_tokens = Some(v);
        }
        if let Some(v) = file_stats.get("contextTokens").and_then(Value::as_u64) {
            self.context_tokens = Some(v);
        }
        if let Some(v) = file_stats.get("contextMessageTokens").and_then(Value::as_u64) {
            self.context_message_tokens = Some(v);
        }
        if let Some(v) = file_stats.get("cacheHitPercent").and_then(Value::as_f64) {
            self.cache_hit_percent = Some(v);
        }
        if let Some(v) = file_stats.get("cacheHitAveragePercent").and_then(Value::as_f64) {
            self.cache_hit_average_percent = Some(v);
        }
        if let Some(n) = file_stats.get("cacheHitSampleCount").and_then(Value::as_u64) {
            self.cache_hit_sample_count = n as usize;
            if let Some(avg) = self.cache_hit_average_percent {
                self.cache_hit_sum = avg * (n as f64);
            }
        }
        if let Some(v) = file_stats.get("cost").and_then(Value::as_f64) {
            self.cost = Some(v);
        }
        self.recompute_context_percent();
    }

    fn apply_rpc_stats(&mut self, stats: &Value, model: Option<&Value>) {
        self.set_context_window_from_model(model);
        let Some(obj) = stats.as_object() else { return };
        if let Some(u) = obj.get("userMessages").and_then(Value::as_u64) {
            self.turns = u as usize;
        }
        if let Some(a) = obj.get("assistantMessages").and_then(Value::as_u64) {
            self.model_calls = a as usize;
        }
        let tokens = obj.get("tokens").and_then(Value::as_object);
        let usage = obj.get("usage").and_then(Value::as_object);
        let token_cache = tokens.and_then(|t| t.get("cache")).and_then(Value::as_object);
        let pick_u = |vals: &[Option<&Value>]| -> Option<u64> {
            for cand in vals {
                if let Some(v) = cand {
                    if let Some(n) = v.as_u64() {
                        return Some(n);
                    }
                    if let Some(f) = v.as_f64() {
                        if f.is_finite() && f >= 0.0 {
                            return Some(f.round() as u64);
                        }
                    }
                }
            }
            None
        };
        if let Some(v) = pick_u(&[
            tokens.and_then(|t| t.get("input")),
            tokens.and_then(|t| t.get("inputTokens")),
            tokens.and_then(|t| t.get("prompt")),
            obj.get("inputTokens"),
            usage.and_then(|u| u.get("input")),
        ]) {
            self.input_tokens = Some(v);
        }
        if let Some(v) = pick_u(&[
            tokens.and_then(|t| t.get("output")),
            tokens.and_then(|t| t.get("outputTokens")),
            tokens.and_then(|t| t.get("completion")),
            obj.get("outputTokens"),
            usage.and_then(|u| u.get("output")),
        ]) {
            self.output_tokens = Some(v);
        }
        if let Some(v) = pick_u(&[
            tokens.and_then(|t| t.get("cacheRead")),
            token_cache.and_then(|c| c.get("read")),
            obj.get("cacheRead"),
            usage.and_then(|u| u.get("cacheRead")),
        ]) {
            self.cache_read = Some(v);
        }
        if let Some(v) = pick_u(&[
            tokens.and_then(|t| t.get("cacheWrite")),
            token_cache.and_then(|c| c.get("write")),
            obj.get("cacheWrite"),
            usage.and_then(|u| u.get("cacheWrite")),
        ]) {
            self.cache_write = Some(v);
        }
        if self.cache_read.is_some() || self.cache_write.is_some() {
            self.cache_total = Some(self.cache_read.unwrap_or(0).saturating_add(self.cache_write.unwrap_or(0)));
        }
        if let Some(v) = pick_u(&[
            tokens.and_then(|t| t.get("total")),
            tokens.and_then(|t| t.get("totalTokens")),
            obj.get("totalTokens"),
        ]) {
            self.total_tokens = Some(v);
        } else if self.input_tokens.is_some()
            || self.output_tokens.is_some()
            || self.cache_read.is_some()
            || self.cache_write.is_some()
        {
            self.total_tokens = Some(
                self.input_tokens
                    .unwrap_or(0)
                    .saturating_add(self.output_tokens.unwrap_or(0))
                    .saturating_add(self.cache_read.unwrap_or(0))
                    .saturating_add(self.cache_write.unwrap_or(0)),
            );
        }
        if let Some(cost_val) = obj.get("cost") {
            let c = match cost_val {
                Value::Object(m) => m.get("total").and_then(Value::as_f64),
                other => other.as_f64(),
            };
            if let Some(c) = c.filter(|v| v.is_finite() && *v >= 0.0) {
                self.cost = Some(c);
            }
        }
        if let Some(ctx) = obj.get("contextUsage").and_then(Value::as_object) {
            if let Some(tok) = pick_u(&[ctx.get("tokens")]) {
                self.context_tokens = Some(tok);
                if self.request_tokens.is_none() && tok > 0 {
                    self.request_tokens = Some(tok);
                }
            }
            if let Some(win) = pick_u(&[ctx.get("contextWindow")]).filter(|&w| w > 0) {
                self.context_window = Some(win);
            }
            if let Some(pct) = ctx.get("percent").and_then(Value::as_f64).filter(|v| v.is_finite()) {
                self.context_percent = Some(pct.clamp(0.0, 100.0));
            } else {
                self.recompute_context_percent();
            }
        }
        let direct_hit = tokens
            .and_then(|t| t.get("cacheHitPercent"))
            .and_then(Value::as_f64)
            .or_else(|| tokens.and_then(|t| t.get("cacheHitRate")).and_then(Value::as_f64).map(|r| r * 100.0))
            .or_else(|| obj.get("cacheHitPercent").and_then(Value::as_f64))
            .or_else(|| obj.get("cacheHitRate").and_then(Value::as_f64).map(|r| r * 100.0));
        if let Some(hit) = direct_hit.filter(|v| v.is_finite()) {
            self.cache_hit_percent = Some(hit.clamp(0.0, 100.0));
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "turns": self.turns,
            "modelCalls": self.model_calls,
            "inputTokens": self.input_tokens,
            "outputTokens": self.output_tokens,
            "cacheRead": self.cache_read,
            "cacheWrite": self.cache_write,
            "cacheTotal": self.cache_total,
            "totalTokens": self.total_tokens,
            "requestTokens": self.request_tokens,
            "contextTokens": self.context_tokens,
            "contextWindow": self.context_window,
            "contextPercent": self.context_percent,
            "contextMessageTokens": self.context_message_tokens,
            "cacheHitPercent": self.cache_hit_percent,
            "cacheHitAveragePercent": self.cache_hit_average_percent,
            "cacheHitSampleCount": self.cache_hit_sample_count,
            "cost": self.cost,
            "ttftMs": self.ttft_ms,
            "totalMs": self.total_ms,
            "tps": self.tps,
            "endToEndTps": self.end_to_end_tps,
            "sessionTps": self.session_tps,
        })
    }
}

struct SharedState {
    cursor: u64,
    events: VecDeque<Value>,
    status: String,
    streaming: bool,
    has_user_activity: bool,
    error: Option<String>,
    session_file: Option<String>,
    session_id: Option<String>,
    model: Option<Value>,
    thinking_level: Option<String>,
    retry: Option<Value>,
    updated_at: f64,
    live_turn: LiveTurn,
    stats: LiveStats,
}

impl SharedState {
    fn new() -> Self {
        Self {
            cursor: 0,
            events: VecDeque::new(),
            status: "starting".to_owned(),
            streaming: false,
            has_user_activity: false,
            error: None,
            session_file: None,
            session_id: None,
            model: None,
            thinking_level: None,
            retry: None,
            updated_at: now_ms(),
            live_turn: LiveTurn::new(),
            stats: LiveStats::default(),
        }
    }

    fn push(&mut self, event: Value) {
        match event.get("kind").and_then(Value::as_str) {
            Some("user_message") => {
                self.has_user_activity = true;
            }
            Some("agent_start") | Some("assistant_start") => {
                self.has_user_activity = true;
                self.streaming = true;
                self.status = "streaming".to_owned();
                self.error = None;
                self.stats.on_turn_start();
                if let Some(retry) = self.retry.as_mut().and_then(Value::as_object_mut) {
                    retry.insert("inFlight".to_owned(), json!(true));
                }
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
            Some("text_delta") | Some("thinking_delta") | Some("toolcall_start") => {
                self.retry = None;
                self.stats.on_first_token();
            }
            Some("retry_end")
            | Some("toolcall")
            | Some("tool_start")
            | Some("tool_update")
            | Some("tool_end") => {
                self.retry = None;
            }
            Some("assistant_end") => {
                if event.get("stopReason").and_then(Value::as_str) != Some("error") {
                    self.retry = None;
                }
                let model = self.model.clone();
                self.stats.on_assistant_end(&event, model.as_ref());
            }
            Some("notice") => {
                if event.get("compacted").and_then(Value::as_bool) == Some(true) {
                    self.stats.context_tokens = None;
                    self.stats.context_percent = None;
                }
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
        self.live_turn.apply_event(&event);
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
            "stats": self.stats.to_json(),
        })
    }
}

struct Engine {
    id: u64,
    key: String,
    project_id: String,
    cwd: String,
    session_key: String,
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Child>,
    #[cfg(windows)]
    job: Mutex<Option<win_job::JobHandle>>,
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

    fn meta_json(&self, active: bool) -> Value {
        let (alive, pid) = {
            let mut child = self.child.lock().unwrap();
            (matches!(child.try_wait(), Ok(None)), child.id())
        };
        let shared = self.shared.lock().unwrap();
        json!({
            "runtimeId": self.id,
            "backend": "pi",
            "key": self.key,
            "projectId": self.project_id,
            "cwd": self.cwd,
            "pid": pid,
            "alive": alive,
            "active": active,
            "status": shared.status,
            "streaming": shared.streaming,
            "error": shared.error,
            "sessionFile": shared.session_file,
            "sessionId": shared.session_id,
            "model": shared.model,
            "thinkingLevel": shared.thinking_level,
            "retry": shared.retry,
            "updatedAt": shared.updated_at,
            "cursor": shared.cursor,
            "bufferSize": shared.events.len(),
        })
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
            s.retry = None;
        }
        let mut child = self.child.lock().unwrap();
        let pid = child.id();
        let deadline = Instant::now() + Duration::from_millis(700);
        let mut exited = false;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => {
                    exited = true;
                    break;
                }
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(40)),
                _ => break,
            }
        }
        #[cfg(windows)]
        {
            // 先让 Job Object 清理整棵进程树（即使父 node 已退出，也能清掉残留的 uv/python/MCP 孙进程）；
            // 若未能加入 Job Object 且子进程仍存活，回退到 taskkill /T /F。
            let job = self.job.lock().unwrap().take();
            if let Some(job) = job {
                job.terminate();
            } else if !exited {
                kill_process_tree_fallback(pid);
            }
            if !exited {
                let _ = child.kill();
            }
            let _ = child.wait();
        }
        #[cfg(not(windows))]
        {
            let _ = pid;
            if !exited {
                let _ = child.kill();
            }
            let _ = child.wait();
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
    let engine_id = NEXT_ENGINE_ID.fetch_add(1, Ordering::Relaxed);
    let session_key = session_file.map(normalize_session_path).unwrap_or_default();
    let key = if session_key.is_empty() {
        format!("pi:{project_id}:__new__:{engine_id}")
    } else {
        format!("pi:{project_id}:{session_key}")
    };
    let cli = locate_pi()?;
    let mut cmd = Command::new(&cli.program);
    apply_node_memory_flags(&mut cmd, &cli, false);
    cmd.args(&cli.prefix)
        .args(["--mode", "rpc", "--no-themes", "--offline", "--approve"])
        .current_dir(cwd_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PI_OFFLINE", "1")
        .env("NO_COLOR", "1");
    configure_hidden(&mut cmd);
    if let Some(file) = session_file.filter(|f| !f.trim().is_empty()) {
        cmd.arg("--session").arg(file);
    }

    let mut child = cmd.spawn().map_err(|e| format!("无法启动 pi（{}）：{e}", cli.label))?;
    #[cfg(windows)]
    let job = win_job::JobHandle::for_child(&child);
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
                s.retry = None;
                s.live_turn.clear();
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
        id: engine_id,
        key,
        project_id: project_id.to_owned(),
        cwd: cwd.to_owned(),
        session_key,
        stdin: Mutex::new(Some(stdin)),
        child: Mutex::new(child),
        #[cfg(windows)]
        job: Mutex::new(job),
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
        let model_copy = s.model.clone();
        s.stats.set_context_window_from_model(model_copy.as_ref());
        s.thinking_level = state.get("thinkingLevel").and_then(Value::as_str).map(str::to_owned);
        let streaming = state.get("isStreaming").and_then(Value::as_bool).unwrap_or(false);
        s.streaming = streaming;
        s.status = if streaming { "streaming".to_owned() } else { "ready".to_owned() };
        s.updated_at = now_ms();
    }

    refresh_engine_stats(&engine);

    let mut engine = engine;
    engine.models = models;
    engine.commands = commands;
    Ok(engine)
}

fn refresh_engine_stats(engine: &Engine) {
    let rpc_stats = engine
        .request(json!({ "type": "get_session_stats" }), Duration::from_secs(6))
        .ok();
    let (session_file, model) = {
        let s = engine.shared.lock().unwrap();
        (s.session_file.clone(), s.model.clone())
    };
    let file_stats = session_file
        .as_deref()
        .filter(|p| !p.trim().is_empty())
        .and_then(crate::history::read_session_stats);
    let mut s = engine.shared.lock().unwrap();
    if let Some(fs) = file_stats.as_ref() {
        s.stats.apply_file_stats(fs);
    }
    if let Some(rs) = rpc_stats.as_ref() {
        s.stats.apply_rpc_stats(rs, model.as_ref());
    } else {
        s.stats.set_context_window_from_model(model.as_ref());
    }
}

/// 轻量无会话探测 pi：获取权威可用模型列表与默认模型/思考档位。
/// 不使用 `RUNTIMES` 锁，也不落盘会话文件，可由后台线程安全调用。
pub(crate) fn probe_catalog() -> Result<Value, String> {
    let cli = locate_pi()?;
    let mut cmd = Command::new(&cli.program);
    apply_node_memory_flags(&mut cmd, &cli, true);
    cmd.args(&cli.prefix)
        .args([
            "--mode",
            "rpc",
            "--no-session",
            "--no-skills",
            "--no-tools",
            "--no-themes",
            "--no-extensions",
            "--no-mcp",
            "--offline",
        ])
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("PI_OFFLINE", "1")
        .env("NO_COLOR", "1");
    configure_hidden(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| format!("无法启动 pi 探测模型：{e}"))?;
    #[cfg(windows)]
    let _job = win_job::JobHandle::for_child(&child);
    let mut stdin = child.stdin.take().ok_or_else(|| "无法连接探测进程 stdin".to_owned())?;
    let stdout = child.stdout.take().ok_or_else(|| "无法连接探测进程 stdout".to_owned())?;

    let (tx, rx) = mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                if val.get("type").and_then(Value::as_str) == Some("response") {
                    if tx.send(val).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let write_req = |stdin: &mut ChildStdin, payload: &Value| -> Result<(), String> {
        let mut line = serde_json::to_string(payload).map_err(|e| format!("序列化探测请求失败：{e}"))?;
        line.push('\n');
        stdin.write_all(line.as_bytes()).map_err(|e| format!("写入探测 stdin 失败：{e}"))?;
        stdin.flush().map_err(|e| format!("刷新探测 stdin 失败：{e}"))?;
        Ok(())
    };

    let _ = write_req(&mut stdin, &json!({ "id": "probe-state", "type": "get_state" }));
    let _ = write_req(&mut stdin, &json!({ "id": "probe-models", "type": "get_available_models" }));
    drop(stdin);

    let deadline = Instant::now() + Duration::from_secs(20);
    let mut state_data: Option<Value> = None;
    let mut models_data: Option<Value> = None;
    while (state_data.is_none() || models_data.is_none()) && Instant::now() < deadline {
        let remain = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(remain.min(Duration::from_secs(5))) {
            Ok(resp) => match resp.get("id").and_then(Value::as_str) {
                Some("probe-state") => {
                    if resp.get("success").and_then(Value::as_bool) != Some(false) {
                        state_data = resp.get("data").cloned();
                    } else {
                        state_data = Some(Value::Null);
                    }
                }
                Some("probe-models") => {
                    if resp.get("success").and_then(Value::as_bool) != Some(false) {
                        models_data = resp.get("data").cloned();
                    } else {
                        models_data = Some(Value::Null);
                    }
                }
                _ => {}
            },
            Err(_) => break,
        }
    }

    #[cfg(windows)]
    if let Some(job) = &_job {
        job.terminate();
    }
    let _ = child.kill();
    let _ = child.wait();

    let models: Vec<Value> = models_data
        .as_ref()
        .and_then(|d| d.get("models"))
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(|m| normalize_model(Some(m))).collect())
        .unwrap_or_default();
    let default_model = state_data.as_ref().and_then(|d| normalize_model(d.get("model")));
    let default_thinking = state_data
        .as_ref()
        .and_then(|d| d.get("thinkingLevel"))
        .and_then(Value::as_str)
        .map(str::to_owned);

    if models.is_empty() && default_model.is_none() {
        return Err("pi 未返回模型目录".to_owned());
    }
    Ok(json!({
        "models": models,
        "defaultModel": default_model,
        "defaultThinkingLevel": default_thinking,
    }))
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
        "contextWindow": model.get("contextWindow").or_else(|| model.get("context_window")).and_then(Value::as_u64).filter(|&n| n > 0),
    }))
}

fn key_of(session_file: Option<&str>) -> String {
    session_file.map(normalize_session_path).unwrap_or_default()
}

fn idle_state() -> Value {
    json!({ "status": "idle", "streaming": false })
}

fn runtime_id_from(body: &Value) -> Option<u64> {
    body.get("runtimeId").or_else(|| body.get("engineId")).and_then(Value::as_u64)
}

/// 解析本次 RPC 的目标运行时：显式 runtimeId 找不到时报错，不静默落到当前激活会话。
fn resolve_target(body: &Value) -> Result<Option<Arc<Engine>>, String> {
    let reg = runtime_slot().lock().unwrap();
    if let Some(id) = runtime_id_from(body) {
        return reg.get(id).map(Some).ok_or_else(|| format!("运行时 {id} 已关闭"));
    }
    Ok(reg.active())
}

/// 复用条件：
/// 1. 有目标会话文件：同项目、同工作目录、同会话文件（含草稿首次发送后回填的 sessionFile）；
/// 2. 无目标会话文件（新建空白草稿）：复用同项目、同工作目录下尚未发送过消息的空闲草稿进程，
///    避免反复预热或切走再开新会话时堆积多个无 `--session` 的空白 `node.exe`。
fn find_reusable(reg: &mut RuntimeRegistry, project_id: &str, cwd: &str, wanted_file: &str) -> Option<Arc<Engine>> {
    let mut dead: Vec<u64> = Vec::new();
    let mut found: Option<Arc<Engine>> = None;
    for engine in &reg.runtimes {
        if !engine.alive() {
            dead.push(engine.id);
            continue;
        }
        if engine.project_id != project_id || !engine.cwd.eq_ignore_ascii_case(cwd) {
            continue;
        }
        if wanted_file.is_empty() {
            let shared = engine.shared.lock().unwrap();
            let pristine_draft = engine.session_key.is_empty()
                && !shared.has_user_activity
                && !shared.streaming
                && shared.status == "ready";
            if pristine_draft {
                found = Some(engine.clone());
                break;
            }
            continue;
        }
        let live_file = engine
            .shared
            .lock()
            .unwrap()
            .session_file
            .as_deref()
            .map(normalize_session_path)
            .unwrap_or_default();
        if engine.session_key == wanted_file || (!live_file.is_empty() && live_file == wanted_file) {
            found = Some(engine.clone());
            break;
        }
    }
    for id in dead {
        reg.remove(id);
    }
    if let Some(engine) = &found {
        engine.shared.lock().unwrap().updated_at = now_ms();
        reg.active_id = Some(engine.id);
    }
    found
}

fn prune_excess(exclude: u64) -> Vec<Arc<Engine>> {
    let policy = current_idle_policy();
    let mut reg = runtime_slot().lock().unwrap();
    let mut to_stop = collect_reapable(&mut reg, policy, now_ms());
    while reg.runtimes.len() > MAX_RUNTIMES {
        let Some(id) = reg.evict_candidate(Some(exclude)) else {
            break;
        };
        if let Some(engine) = reg.remove(id) {
            to_stop.push(engine);
        }
    }
    to_stop
}

/// 打开（或复用）一个 pi RPC 会话，并把它设为当前激活运行时；
/// 其他会话的 pi 进程继续在后台运行，不会被关闭。
pub fn open(body: &Value) -> Result<Value, String> {
    ensure_reaper_started();
    let cwd = body.get("cwd").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
    let project_id = body.get("projectId").and_then(Value::as_str).unwrap_or_default().to_owned();
    let session_file = body
        .get("sessionFile")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .filter(|s| !s.trim().is_empty());
    if cwd.is_empty() {
        return Err("缺少项目工作目录".to_owned());
    }
    let wanted_file = key_of(session_file.as_deref());
    let history_loaded_at = body.get("historyLoadedAt").and_then(Value::as_f64);

    let existing = {
        let mut reg = runtime_slot().lock().unwrap();
        find_reusable(&mut reg, &project_id, &cwd, &wanted_file)
    };
    if let Some(engine) = existing {
        let (cursor, state, stale, live_messages) = {
            let shared = engine.shared.lock().unwrap();
            let stale = history_loaded_at.map(|t| shared.updated_at > t + 0.5).unwrap_or(false);
            (shared.cursor, shared.to_json(), stale, shared.live_turn.snapshot())
        };
        return Ok(json!({
            "reused": true,
            "runtimeId": engine.id,
            "engineId": engine.id,
            "cursor": cursor,
            "events": [],
            "liveMessages": live_messages,
            "state": state,
            "models": engine.models,
            "commands": engine.commands,
            "staleHistory": stale,
        }));
    }

    let engine = spawn_engine(&project_id, &cwd, session_file.as_deref())?;
    let (cursor, state) = {
        let shared = engine.shared.lock().unwrap();
        (shared.cursor, shared.to_json())
    };
    let models = engine.models.clone();
    let commands = engine.commands.clone();
    let engine_id = engine.id;
    let engine = Arc::new(engine);

    // 并发打开同一会话时，优先复用先到的引擎，停掉重复拉起的进程。
    let duplicate = {
        let mut reg = runtime_slot().lock().unwrap();
        if let Some(existing) = find_reusable(&mut reg, &project_id, &cwd, &wanted_file) {
            let shared = existing.shared.lock().unwrap();
            Some((existing.clone(), shared.cursor, shared.to_json()))
        } else {
            reg.runtimes.push(engine.clone());
            reg.active_id = Some(engine_id);
            None
        }
    };
    if let Some((existing, duplicate_cursor, duplicate_state)) = duplicate {
        engine.stop();
        let (stale, live_messages) = {
            let shared = existing.shared.lock().unwrap();
            let stale = history_loaded_at.map(|t| shared.updated_at > t + 0.5).unwrap_or(false);
            (stale, shared.live_turn.snapshot())
        };
        return Ok(json!({
            "reused": true,
            "runtimeId": existing.id,
            "engineId": existing.id,
            "cursor": duplicate_cursor,
            "events": [],
            "liveMessages": live_messages,
            "state": duplicate_state,
            "models": existing.models,
            "commands": existing.commands,
            "staleHistory": stale,
        }));
    }
    let evicted = prune_excess(engine_id);
    for old in evicted {
        old.stop();
    }
    Ok(json!({
        "reused": false,
        "runtimeId": engine_id,
        "engineId": engine_id,
        "cursor": cursor,
        "events": [],
        "liveMessages": [],
        "state": state,
        "models": models,
        "commands": commands,
        "staleHistory": false,
    }))
}

pub fn poll(body: &Value) -> Result<Value, String> {
    let since = body.get("since").and_then(Value::as_u64).unwrap_or(0);
    let engine = resolve_target(body).ok().flatten();
    let Some(engine) = engine else {
        return Ok(json!({
            "cursor": since,
            "events": [],
            "state": idle_state(),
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

pub fn state(body: &Value) -> Result<Value, String> {
    let engine = resolve_target(body).ok().flatten();
    let Some(engine) = engine else {
        return Ok(json!({ "cursor": 0, "state": idle_state(), "models": [], "commands": [] }));
    };
    let shared = engine.shared.lock().unwrap();
    Ok(json!({
        "cursor": shared.cursor,
        "state": shared.to_json(),
        "models": engine.models,
        "commands": engine.commands,
    }))
}

/// 列出全部 pi 后台运行时（含尚未激活的会话），供活动面板和右键定向操作使用。
pub fn runtimes() -> Result<Value, String> {
    let policy = current_idle_policy();
    let reg = runtime_slot().lock().unwrap();
    let active_id = reg.active_id;
    let mut streaming_count = 0usize;
    let mut idle_count = 0usize;
    let list: Vec<Value> = reg
        .runtimes
        .iter()
        .map(|engine| {
            let meta = engine.meta_json(active_id == Some(engine.id));
            if meta.get("streaming").and_then(Value::as_bool) == Some(true) {
                streaming_count += 1;
            } else {
                idle_count += 1;
            }
            meta
        })
        .collect();
    Ok(json!({
        "runtimes": list,
        "activeRuntimeId": active_id,
        "maxRuntimes": MAX_RUNTIMES,
        "streamingCount": streaming_count,
        "idleCount": idle_count,
        "idlePolicy": policy.to_json(),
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
    let Some(engine) = resolve_target(body)? else {
        return Err("还没有打开会话".to_owned());
    };
    if !engine.alive() {
        return Err("pi 进程已退出".to_owned());
    }
    let model = engine.shared.lock().unwrap().model.clone();
    let prompt = make_prompt(body, model.as_ref())?;
    let prompt_text = prompt.get("message").and_then(Value::as_str).unwrap_or_default().to_owned();
    let prompt_images = prompt.get("images").and_then(Value::as_array).map_or(0, Vec::len);
    {
        let mut shared = engine.shared.lock().unwrap();
        if shared.streaming {
            return Err("当前回复尚未结束".to_owned());
        }
        shared.error = None;
        shared.retry = None;
        shared.has_user_activity = true;
        shared.streaming = true;
        shared.status = "streaming".to_owned();
        shared.live_turn.begin_user(&prompt_text, prompt_images);
        shared.stats.on_user_send();
        shared.updated_at = now_ms();
    }
    match engine.request(prompt, Duration::from_secs(30)) {
        Ok(data) => Ok(json!({ "ok": true, "disposition": data.get("disposition").cloned().unwrap_or(Value::Null) })),
        Err(err) => {
            let mut shared = engine.shared.lock().unwrap();
            shared.streaming = false;
            shared.live_turn.clear();
            if shared.status == "streaming" {
                shared.status = "ready".to_owned();
            }
            Err(err)
        }
    }
}

pub fn abort(body: &Value) -> Result<Value, String> {
    let Some(engine) = resolve_target(body)? else {
        return Ok(json!({ "ok": true }));
    };
    if !engine.alive() {
        return Err("pi 进程已退出".to_owned());
    }
    engine.request(json!({ "type": "abort" }), Duration::from_secs(20))?;
    engine.shared.lock().unwrap().updated_at = now_ms();
    Ok(json!({ "ok": true }))
}

pub fn compact(body: &Value) -> Result<Value, String> {
    let instructions = body
        .get("customInstructions")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let Some(engine) = resolve_target(body)? else {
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
    refresh_engine_stats(&engine);
    Ok(json!({ "ok": true, "compaction": data, "state": engine.state_json() }))
}

pub fn set_model(body: &Value) -> Result<Value, String> {
    let provider = body.get("provider").and_then(Value::as_str).unwrap_or_default().to_owned();
    let model_id = body.get("modelId").and_then(Value::as_str).unwrap_or_default().to_owned();
    if provider.is_empty() || model_id.is_empty() {
        return Err("缺少模型 provider 或 modelId".to_owned());
    }
    let Some(engine) = resolve_target(body)? else {
        return Err("还没有打开会话".to_owned());
    };
    let data = engine.request(json!({ "type": "set_model", "provider": provider, "modelId": model_id }), Duration::from_secs(15))?;
    let model = normalize_model(Some(&data)).or_else(|| Some(json!({ "provider": provider, "id": model_id, "name": model_id, "reasoning": false })));
    {
        let mut shared = engine.shared.lock().unwrap();
        shared.model = model.clone();
        shared.stats.set_context_window_from_model(model.as_ref());
        shared.updated_at = now_ms();
    }
    Ok(json!({ "ok": true, "state": engine.state_json() }))
}

pub fn set_thinking(body: &Value) -> Result<Value, String> {
    let level = body.get("level").and_then(Value::as_str).unwrap_or_default().to_owned();
    if level.is_empty() {
        return Err("缺少 thinking level".to_owned());
    }
    let Some(engine) = resolve_target(body)? else {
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
pub fn sync(body: &Value) -> Result<Value, String> {
    let engine = resolve_target(body).ok().flatten();
    let Some(engine) = engine else {
        return Ok(json!({ "state": idle_state() }));
    };
    let data = engine.request(json!({ "type": "get_state" }), Duration::from_secs(10))?;
    {
        let mut shared = engine.shared.lock().unwrap();
        if let Some(file) = data.get("sessionFile").and_then(Value::as_str) {
            shared.session_file = Some(file.to_owned());
        }
        if let Some(id) = data.get("sessionId").and_then(Value::as_str) {
            shared.session_id = Some(id.to_owned());
        }
        if let Some(model) = normalize_model(data.get("model")) {
            shared.model = Some(model.clone());
            shared.stats.set_context_window_from_model(Some(&model));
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
    }
    refresh_engine_stats(&engine);
    Ok(json!({ "state": engine.state_json() }))
}

/// 关闭运行时：
/// - 传 `allIdle: true`：关闭所有空闲（非 streaming）运行时；传 `keepActive: true` 时保留当前激活会话；
/// - 传 runtimeId：只关闭该运行时；
/// - 传 sessionFile / sessionId / projectId：关闭匹配的会话运行时；
/// - 不传目标：只关闭当前激活运行时（不影响后台其他会话）；
/// - 传 `onlyIfIdle: true`：仅当目标未在 streaming 时才关闭，避免误杀正在生成的 Agent。
pub fn close(body: &Value) -> Result<Value, String> {
    let only_if_idle = body.get("onlyIfIdle").and_then(Value::as_bool).unwrap_or(false);
    let all_idle = body.get("allIdle").and_then(Value::as_bool).unwrap_or(false);
    let keep_active = body.get("keepActive").and_then(Value::as_bool).unwrap_or(false);
    let mut removed: Vec<Arc<Engine>> = Vec::new();
    {
        let mut reg = runtime_slot().lock().unwrap();
        let active_id = reg.active_id;
        if all_idle {
            let ids: Vec<u64> = reg
                .runtimes
                .iter()
                .filter(|engine| {
                    if keep_active && active_id == Some(engine.id) {
                        return false;
                    }
                    !engine.shared.lock().unwrap().streaming
                })
                .map(|engine| engine.id)
                .collect();
            for id in ids {
                if let Some(engine) = reg.remove(id) {
                    removed.push(engine);
                }
            }
        } else if let Some(id) = runtime_id_from(body) {
            let allow = reg
                .get(id)
                .map(|engine| !only_if_idle || !engine.shared.lock().unwrap().streaming)
                .unwrap_or(false);
            if allow {
                if let Some(engine) = reg.remove(id) {
                    removed.push(engine);
                }
            }
        } else {
            let wanted_file = body
                .get("sessionFile")
                .and_then(Value::as_str)
                .map(normalize_session_path)
                .unwrap_or_default();
            let wanted_session = body.get("sessionId").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
            let wanted_project = body.get("projectId").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
            let has_target = !wanted_file.is_empty() || !wanted_session.is_empty() || !wanted_project.is_empty();
            if !has_target {
                let allow = reg
                    .active()
                    .map(|engine| !only_if_idle || !engine.shared.lock().unwrap().streaming)
                    .unwrap_or(false);
                if allow {
                    if let Some(engine) = reg.remove_active() {
                        removed.push(engine);
                    }
                }
            } else {
                let ids: Vec<u64> = reg
                    .runtimes
                    .iter()
                    .filter(|engine| {
                        let shared = engine.shared.lock().unwrap();
                        if only_if_idle && shared.streaming {
                            return false;
                        }
                        if !wanted_file.is_empty() {
                            let live_file = shared.session_file.as_deref().map(normalize_session_path).unwrap_or_default();
                            if engine.session_key == wanted_file || (!live_file.is_empty() && live_file == wanted_file) {
                                return true;
                            }
                        }
                        if !wanted_session.is_empty() {
                            if shared.session_id.as_deref() == Some(wanted_session.as_str()) || engine.session_key == wanted_session.to_lowercase() {
                                return true;
                            }
                        }
                        !wanted_project.is_empty() && engine.project_id == wanted_project && active_id == Some(engine.id)
                    })
                    .map(|engine| engine.id)
                    .collect();
                for id in ids {
                    if let Some(engine) = reg.remove(id) {
                        removed.push(engine);
                    }
                }
            }
        }
    }
    let closed: Vec<u64> = removed.iter().map(|engine| engine.id).collect();
    for engine in removed {
        engine.stop();
    }
    let active_id = runtime_slot().lock().unwrap().active_id;
    Ok(json!({ "ok": true, "closed": closed, "activeRuntimeId": active_id }))
}

/// 关闭全部 pi 运行时（测试与进程退出清理用）。
#[allow(dead_code)]
pub fn close_all() -> Result<Value, String> {
    let removed: Vec<Arc<Engine>> = {
        let mut reg = runtime_slot().lock().unwrap();
        reg.active_id = None;
        std::mem::take(&mut reg.runtimes)
    };
    let closed: Vec<u64> = removed.iter().map(|engine| engine.id).collect();
    for engine in removed {
        engine.stop();
    }
    Ok(json!({ "ok": true, "closed": closed, "activeRuntimeId": Value::Null }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[cfg(windows)]
    #[test]
    fn locate_windows_pi_resolves_npm_shim_and_exe() {
        let tmp = std::env::temp_dir().join(format!("pideck-locate-pi-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);

        let npm_dir = tmp.join("npm-global");
        let cli = pi_bundle_cli(&npm_dir);
        fs::create_dir_all(cli.parent().unwrap()).unwrap();
        fs::write(&cli, b"// cli").unwrap();
        fs::write(npm_dir.join("pi.cmd"), b"@echo off").unwrap();

        let node_dir = tmp.join("node-bin");
        fs::create_dir_all(&node_dir).unwrap();
        let node_exe = node_dir.join("node.exe");
        fs::write(&node_exe, b"fake").unwrap();

        // 模拟本机场景：pi.cmd 在 npm-global，node.exe 在另一个 PATH 目录。
        let path_var = std::env::join_paths([&npm_dir, &node_dir]).unwrap();
        let found = locate_windows_pi(Some(path_var.as_os_str()), None, None).expect("resolve npm global pi");
        assert_eq!(found.program, node_exe.to_string_lossy().into_owned());
        assert_eq!(found.prefix, vec![cli.to_string_lossy().into_owned()]);

        let exe_dir = tmp.join("native-bin");
        fs::create_dir_all(&exe_dir).unwrap();
        let exe = exe_dir.join("pi.exe");
        fs::write(&exe, b"fake").unwrap();
        let exe_path = std::env::join_paths([&exe_dir]).unwrap();
        let native = locate_windows_pi(Some(exe_path.as_os_str()), None, None).expect("resolve pi.exe");
        assert_eq!(native.program, exe.to_string_lossy().into_owned());
        assert!(native.prefix.is_empty());

        let roaming = tmp.join("roaming");
        let roaming_cli = pi_bundle_cli(&roaming.join("npm"));
        fs::create_dir_all(roaming_cli.parent().unwrap()).unwrap();
        fs::write(&roaming_cli, b"// cli").unwrap();
        fs::write(roaming.join("npm").join("pi.cmd"), b"@echo off").unwrap();
        let node_only_path = std::env::join_paths([&node_dir]).unwrap();
        let from_appdata = locate_windows_pi(Some(node_only_path.as_os_str()), None, Some(roaming.as_os_str()))
            .expect("resolve appdata npm pi");
        assert_eq!(from_appdata.program, node_exe.to_string_lossy().into_owned());
        assert_eq!(from_appdata.prefix, vec![roaming_cli.to_string_lossy().into_owned()]);

        let empty_dir = tmp.join("empty");
        fs::create_dir_all(&empty_dir).unwrap();
        let empty_path = std::env::join_paths([&empty_dir]).unwrap();
        let missing_appdata = tmp.join("missing-appdata");
        assert!(locate_windows_pi(Some(empty_path.as_os_str()), None, Some(missing_appdata.as_os_str())).is_none());

        let _ = fs::remove_dir_all(&tmp);
    }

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

    const MOCK_PI: &str = r#"
const readline = require("readline");
const path = require("path");
const args = process.argv.slice(2);
let sessionFile = "";
const idx = args.indexOf("--session");
if (idx >= 0) sessionFile = args[idx + 1];
if (!sessionFile) sessionFile = path.join(process.cwd(), ".mock-session-" + process.pid + ".jsonl");
let sessionId = "sid-" + path.basename(sessionFile).replace(/[^a-zA-Z0-9]/g, "-");
let streaming = false;
let aborted = false;
let timers = [];
const model = { provider: "mock", id: "mock-1", name: "Mock 1", reasoning: false };
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }
function respond(id, data) { send({ type: "response", id, success: true, data }); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  const id = cmd.id;
  if (cmd.type === "get_state") { respond(id, { sessionFile, sessionId, model, thinkingLevel: "medium", isStreaming: streaming }); return; }
  if (cmd.type === "get_available_models") { respond(id, { models: [model] }); return; }
  if (cmd.type === "get_commands") { respond(id, { commands: [] }); return; }
  if (cmd.type === "set_model") { respond(id, model); return; }
  if (cmd.type === "set_thinking_level") { respond(id, { level: cmd.level }); return; }
  if (cmd.type === "compact") { respond(id, { summary: "compacted" }); return; }
  if (cmd.type === "abort") {
    aborted = true;
    for (const t of timers) clearTimeout(t);
    timers = [];
    streaming = false;
    respond(id, {});
    send({ type: "agent_settled", aborted: true });
    return;
  }
  if (cmd.type === "prompt") {
    respond(id, { disposition: "queued" });
    streaming = true;
    aborted = false;
    send({ type: "agent_start" });
    send({ type: "message_start", message: { role: "assistant", id: "a-" + Date.now() } });
    const hold = String(cmd.message).includes("hold");
    const slow = hold || String(cmd.message).includes("slow");
    timers.push(setTimeout(() => {
      if (!aborted) send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "chunk-0 " } });
    }, 30));
    if (hold) {
      timers.push(setTimeout(() => {
        if (!aborted) {
          send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "still-running" } });
          streaming = false;
          send({ type: "agent_settled", aborted: false });
        }
      }, 60000));
    } else if (slow) {
      timers.push(setTimeout(() => {
        if (!aborted) send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "chunk-1 " } });
      }, 220));
      timers.push(setTimeout(() => {
        if (!aborted) {
          send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "chunk-2" } });
          streaming = false;
          send({ type: "agent_settled", aborted: false });
        }
      }, 900));
    } else {
      timers.push(setTimeout(() => {
        if (!aborted) { streaming = false; send({ type: "agent_settled", aborted: false }); }
      }, 70));
    }
    return;
  }
  respond(id, {});
});
"#;

    struct EnvGuard {
        old_node: Option<String>,
        old_cli: Option<String>,
    }

    impl EnvGuard {
        fn set(node: &str, cli: &str) -> Self {
            let old_node = std::env::var("PIDECK_PI_NODE").ok();
            let old_cli = std::env::var("PIDECK_PI_CLI").ok();
            unsafe {
                std::env::set_var("PIDECK_PI_NODE", node);
                std::env::set_var("PIDECK_PI_CLI", cli);
            }
            Self { old_node, old_cli }
        }
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            unsafe {
                match &self.old_node {
                    Some(value) => std::env::set_var("PIDECK_PI_NODE", value),
                    None => std::env::remove_var("PIDECK_PI_NODE"),
                }
                match &self.old_cli {
                    Some(value) => std::env::set_var("PIDECK_PI_CLI", value),
                    None => std::env::remove_var("PIDECK_PI_CLI"),
                }
            }
        }
    }

    fn runtime_by_id(id: u64) -> Value {
        let list = runtimes().expect("runtimes");
        list["runtimes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["runtimeId"].as_u64() == Some(id))
            .cloned()
            .unwrap_or(Value::Null)
    }

    fn wait_until<F: FnMut() -> bool>(timeout_ms: u64, mut check: F) -> bool {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            if check() {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
    }

    /// 端到端验证多会话运行时：后台继续消费输出、复用、定向停止/关闭、过期历史提示与空闲 LRU 淘汰。
    #[test]
    fn session_runtime_service_lifecycle() {
        let tmp = std::env::temp_dir().join(format!("pideck-runtime-test-{}-{}", std::process::id(), now_ms() as u64));
        let cwd_a = tmp.join("a");
        let cwd_b = tmp.join("b");
        fs::create_dir_all(&cwd_a).unwrap();
        fs::create_dir_all(&cwd_b).unwrap();
        let mock_cli = tmp.join("mock-pi.js");
        fs::write(&mock_cli, MOCK_PI).unwrap();
        let _guard = EnvGuard::set("node", &mock_cli.to_string_lossy());
        let _ = close_all();

        let a_cwd = cwd_a.to_string_lossy().to_string();
        let b_cwd = cwd_b.to_string_lossy().to_string();
        let file_a = tmp.join("sessions").join("alpha.jsonl").to_string_lossy().to_string();
        let file_b = tmp.join("sessions").join("beta.jsonl").to_string_lossy().to_string();

        // 1. 打开会话 A 并发送慢任务，随后立即切换到会话 B。
        let open_a = open(&json!({ "projectId": "p", "cwd": a_cwd, "sessionFile": file_a })).expect("open A");
        assert_eq!(open_a["reused"], json!(false));
        let id_a = open_a["runtimeId"].as_u64().expect("runtime A");
        send(&json!({ "runtimeId": id_a, "message": "slow task A" })).expect("send A");

        let open_b = open(&json!({ "projectId": "p", "cwd": b_cwd, "sessionFile": file_b })).expect("open B");
        assert_eq!(open_b["reused"], json!(false));
        let id_b = open_b["runtimeId"].as_u64().expect("runtime B");
        assert_ne!(id_a, id_b);
        let listed = runtimes().expect("runtimes");
        assert_eq!(listed["activeRuntimeId"], json!(id_b));
        assert_eq!(listed["runtimes"].as_array().unwrap().len(), 2);
        assert_eq!(listed["maxRuntimes"], json!(MAX_RUNTIMES));

        // 2. 切走后 A 仍在后台运行并继续消费事件。
        assert!(wait_until(1500, || {
            let polled = poll(&json!({ "runtimeId": id_a, "since": 0 })).expect("poll A");
            polled["events"].as_array().map(|e| e.iter().any(|x| x["kind"] == "text_delta")).unwrap_or(false)
        }));
        let meta_a = runtime_by_id(id_a);
        assert_eq!(meta_a["streaming"], json!(true));
        assert_eq!(meta_a["alive"], json!(true));
        assert_eq!(meta_a["active"], json!(false));
        // 当前激活的 B 不受 A 的事件影响。
        let poll_b = poll(&json!({ "since": 0 })).expect("poll active B");
        assert!(poll_b["events"].as_array().unwrap().is_empty());

        // 3. 回到 A：复用同一运行时，光标已推进，返回当前轮 liveMessages 快照，且历史读取时间早于后台更新时会提示过期。
        let reopen_a = open(&json!({
            "projectId": "p", "cwd": a_cwd, "sessionFile": file_a, "historyLoadedAt": 0.0
        }))
        .expect("reopen A");
        assert_eq!(reopen_a["reused"], json!(true));
        assert_eq!(reopen_a["runtimeId"], json!(id_a));
        assert_eq!(reopen_a["staleHistory"], json!(true));
        assert!(reopen_a["cursor"].as_u64().unwrap() > 0);
        let live_msgs = reopen_a["liveMessages"].as_array().expect("liveMessages array");
        assert!(live_msgs.iter().any(|m| m["kind"] == "user" && m["text"] == "slow task A"), "missing live user msg: {live_msgs:?}");
        assert!(
            live_msgs.iter().any(|m| {
                m["kind"] == "assistant"
                    && m["streaming"] == true
                    && m["blocks"]
                        .as_array()
                        .map(|bs| bs.iter().any(|b| b["type"] == "text" && b["text"].as_str().unwrap_or("").contains("chunk-0")))
                        .unwrap_or(false)
            }),
            "missing live assistant chunk-0: {live_msgs:?}"
        );
        // 从 reopen 返回的光标继续轮询，能实时拿到后续 chunk-1 / chunk-2，直到结算清空 liveMessages。
        let mut cursor_a = reopen_a["cursor"].as_u64().unwrap();
        let mut tail_text = String::new();
        assert!(wait_until(2000, || {
            let polled = poll(&json!({ "runtimeId": id_a, "since": cursor_a })).expect("poll tail A");
            cursor_a = polled["cursor"].as_u64().unwrap();
            for ev in polled["events"].as_array().unwrap() {
                if ev["kind"] == "text_delta" {
                    tail_text.push_str(ev["delta"].as_str().unwrap_or(""));
                }
            }
            !polled["state"]["streaming"].as_bool().unwrap_or(true)
        }));
        assert!(tail_text.contains("chunk-2"), "expected live tail chunk-2, got: {tail_text:?}");
        let reopen_a_settled = open(&json!({
            "projectId": "p", "cwd": a_cwd, "sessionFile": file_a, "historyLoadedAt": now_ms() + 10_000.0
        }))
        .expect("reopen settled A");
        assert!(reopen_a_settled["liveMessages"].as_array().unwrap().is_empty());
        let reopen_a_fresh = open(&json!({
            "projectId": "p", "cwd": a_cwd, "sessionFile": file_a, "historyLoadedAt": now_ms() + 1000.0
        }))
        .expect("reopen A fresh");
        assert_eq!(reopen_a_fresh["staleHistory"], json!(false));
        let active_a = runtime_by_id(id_a);
        assert_eq!(active_a["active"], json!(true));

        // 4. 等待 A 结算，再切回 B 验证同样复用。
        assert!(wait_until(2500, || {
            let state = state(&json!({ "runtimeId": id_a })).expect("state A");
            state["state"]["streaming"] == json!(false) && state["state"]["status"] == json!("ready")
        }));
        let reopen_b = open(&json!({ "projectId": "p", "cwd": b_cwd, "sessionFile": file_b })).expect("reopen B");
        assert_eq!(reopen_b["reused"], json!(true));
        assert_eq!(reopen_b["runtimeId"], json!(id_b));

        // 5. 定向停止后台运行时：激活的是 A 时也能停掉 B。
        send(&json!({ "runtimeId": id_b, "message": "slow task B" })).expect("send B");
        let reopen_a2 = open(&json!({ "projectId": "p", "cwd": a_cwd, "sessionFile": file_a })).expect("open A2");
        assert_eq!(reopen_a2["runtimeId"], json!(id_a));
        abort(&json!({ "runtimeId": id_b })).expect("abort B");
        assert!(wait_until(1500, || {
            let meta = runtime_by_id(id_b);
            meta["streaming"] == json!(false) && meta["status"] == json!("ready")
        }));
        let state_a = state(&json!({ "since": 0 })).expect("state active A");
        assert_eq!(state_a["state"]["streaming"], json!(false));

        // 6. 容量淘汰：A 正在后台生成时连续打开 8 个空闲会话，A 不会被淘汰，空闲会话按 LRU 淘汰。
        send(&json!({ "runtimeId": id_a, "message": "hold task A2" })).expect("send A2");
        let mut extra_ids = Vec::new();
        for index in 0..8 {
            let cwd = tmp.join(format!("c{index}"));
            fs::create_dir_all(&cwd).unwrap();
            let opened = open(&json!({
                "projectId": "p",
                "cwd": cwd.to_string_lossy(),
                "sessionFile": tmp.join("sessions").join(format!("extra-{index}.jsonl")).to_string_lossy(),
            }))
            .expect("open extra");
            extra_ids.push(opened["runtimeId"].as_u64().unwrap());
        }
        let listed = runtimes().expect("runtimes after eviction");
        let ids: Vec<u64> = listed["runtimes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["runtimeId"].as_u64().unwrap())
            .collect();
        assert!(ids.contains(&id_a), "streaming runtime must survive eviction: {ids:?}");
        assert!(ids.len() <= MAX_RUNTIMES + 1, "runtime count should stay bounded: {ids:?}");
        assert_eq!(runtime_by_id(id_a)["streaming"], json!(true));
        assert!(extra_ids.iter().any(|id| !ids.contains(id)), "some idle runtimes should be evicted");

        // 7. 定向关闭与全部关闭。
        let closed = close(&json!({ "runtimeId": id_a })).expect("close A");
        assert_eq!(closed["closed"], json!([id_a]));
        assert_eq!(runtime_by_id(id_a), Value::Null);
        let _ = close_all().expect("close all");
        assert!(runtimes().expect("empty").runtimes_empty());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn retry_state_transitions_and_clears_once_recovered() {
        let mut shared = SharedState::new();
        let retry_ev = normalize_event(&json!({
            "type": "auto_retry_start",
            "attempt": 1,
            "maxAttempts": 50,
            "delayMs": 5000,
            "errorMessage": "503 Service Unavailable",
        }))
        .expect("normalize auto_retry_start");
        assert_eq!(retry_ev["kind"], json!("retry"));
        assert!(retry_ev["startedAt"].as_f64().unwrap_or(0.0) > 0.0);

        shared.push(retry_ev);
        assert_eq!(shared.retry.as_ref().unwrap()["attempt"], json!(1));
        assert!(shared.retry.as_ref().unwrap().get("inFlight").is_none());

        // 退避结束发出新一轮请求后，标记 inFlight，不再停留于“N 秒后重试”。
        shared.push(normalize_event(&json!({ "type": "agent_start" })).unwrap());
        assert_eq!(shared.retry.as_ref().unwrap()["inFlight"], json!(true));

        // 此次尝试仍以 error 结束时保留重试态，直到下一轮 retry 或 retry_end。
        shared.push(
            normalize_event(&json!({
                "type": "message_end",
                "message": { "role": "assistant", "id": "err-1", "content": [], "stopReason": "error", "errorMessage": "503" },
            }))
            .unwrap(),
        );
        assert!(shared.retry.is_some());

        // 收到模型输出或工具调用后立刻清除重试态，无需等到整轮 settled。
        shared.push(
            normalize_event(&json!({
                "type": "message_update",
                "assistantMessageEvent": { "type": "text_delta", "delta": "ok" },
            }))
            .unwrap(),
        );
        assert!(shared.retry.is_none());

        // auto_retry_end(success=true) 归一化为 retry_end 并清除重试态，不向时间线插入 notice。
        shared.push(json!({ "kind": "retry", "attempt": 2, "maxAttempts": 50, "delayMs": 5000, "errorMessage": "timeout" }));
        let end_ok = normalize_event(&json!({ "type": "auto_retry_end", "success": true, "attempt": 2 }))
            .expect("normalize auto_retry_end success");
        assert_eq!(end_ok["kind"], json!("retry_end"));
        assert_eq!(end_ok["success"], json!(true));
        shared.push(end_ok);
        assert!(shared.retry.is_none());

        // 工具开始执行也应保证重试态已清除。
        shared.push(json!({ "kind": "retry", "attempt": 1, "maxAttempts": 50, "delayMs": 5000, "errorMessage": "timeout" }));
        shared.push(
            normalize_event(&json!({
                "type": "tool_execution_start",
                "toolCallId": "call-1",
                "toolName": "bash",
                "args": { "command": "echo hi" },
            }))
            .unwrap(),
        );
        assert!(shared.retry.is_none());

        // auto_retry_end(success=false) 同样归一化为 retry_end 并清除重试态。
        shared.push(json!({ "kind": "retry", "attempt": 3, "maxAttempts": 3, "delayMs": 1000, "errorMessage": "down" }));
        let end_fail = normalize_event(&json!({
            "type": "auto_retry_end",
            "success": false,
            "attempt": 3,
            "finalError": "503",
        }))
        .expect("normalize auto_retry_end failure");
        assert_eq!(end_fail["kind"], json!("retry_end"));
        assert_eq!(end_fail["success"], json!(false));
        assert_eq!(end_fail["finalError"], json!("503"));
        shared.push(end_fail);
        assert!(shared.retry.is_none());
    }

    #[test]
    fn node_memory_flags_apply_only_to_node_and_respect_overrides() {
        assert_eq!(
            node_memory_args_with("C:\\node\\node.exe", false, None, None),
            vec!["--optimize-for-size", "--max-semi-space-size=1", "--max-old-space-size=1024"]
        );
        assert_eq!(
            node_memory_args_with("C:\\node\\node.exe", true, None, None),
            vec!["--optimize-for-size", "--max-semi-space-size=1"]
        );
        assert_eq!(
            node_memory_args_with("node", false, Some("0"), None),
            vec!["--optimize-for-size", "--max-semi-space-size=1"]
        );
        assert_eq!(
            node_memory_args_with("node", false, Some("640"), None),
            vec!["--optimize-for-size", "--max-semi-space-size=1", "--max-old-space-size=640"]
        );
        assert_eq!(
            node_memory_args_with("node", false, Some("640"), Some("--max-old-space-size=2048")),
            vec!["--optimize-for-size", "--max-semi-space-size=1"]
        );
        assert!(node_memory_args_with("pi", false, None, None).is_empty());
    }

    fn dummy_engine(
        id: u64,
        project_id: &str,
        cwd: &str,
        session_key: &str,
        updated_at: f64,
        streaming: bool,
        has_user_activity: bool,
    ) -> Arc<Engine> {
        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("cmd");
            c.args(["/C", "ping", "-n", "30", "127.0.0.1"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            configure_hidden(&mut c);
            c
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut c = Command::new("sleep");
            c.arg("30")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            c
        };
        let child = cmd.spawn().expect("spawn dummy child");
        #[cfg(windows)]
        let job = win_job::JobHandle::for_child(&child);
        let mut s = SharedState::new();
        s.status = if streaming { "streaming".to_owned() } else { "ready".to_owned() };
        s.streaming = streaming;
        s.has_user_activity = has_user_activity;
        s.updated_at = updated_at;
        Arc::new(Engine {
            id,
            key: format!("pi:{project_id}:{session_key}:{id}"),
            project_id: project_id.to_owned(),
            cwd: cwd.to_owned(),
            session_key: session_key.to_owned(),
            stdin: Mutex::new(None),
            child: Mutex::new(child),
            #[cfg(windows)]
            job: Mutex::new(job),
            pending: Arc::new(Mutex::new(HashMap::new())),
            shared: Arc::new(Mutex::new(s)),
            closed: Arc::new(AtomicBool::new(false)),
            models: Vec::new(),
            commands: Vec::new(),
        })
    }

    #[test]
    fn find_reusable_reuses_pristine_blank_draft_only() {
        let mut reg = RuntimeRegistry::new();
        let used_draft = dummy_engine(1, "p1", "C:/repo", "", 1000.0, false, true);
        let pristine_draft = dummy_engine(2, "p1", "C:/repo", "", 2000.0, false, false);
        reg.runtimes.push(used_draft.clone());
        reg.runtimes.push(pristine_draft.clone());

        let found = find_reusable(&mut reg, "p1", "c:/repo", "").expect("should reuse pristine draft");
        assert_eq!(found.id, 2);
        assert_eq!(reg.active_id, Some(2));

        // 标记已有用户输入后，不再被新空白会话复用。
        pristine_draft.shared.lock().unwrap().has_user_activity = true;
        assert!(find_reusable(&mut reg, "p1", "C:/repo", "").is_none());

        used_draft.stop();
        pristine_draft.stop();
    }

    #[test]
    fn collect_reapable_respects_active_streaming_keep_count_and_timeout() {
        let now = 1_000_000.0;
        let active = dummy_engine(1, "p1", "C:/repo", "s1", now - 900_000.0, false, true);
        let streaming = dummy_engine(2, "p1", "C:/repo", "s2", now - 900_000.0, true, true);
        let bg_recent = dummy_engine(3, "p1", "C:/repo", "s3", now - 60_000.0, false, true);
        let bg_excess = dummy_engine(4, "p1", "C:/repo", "s4", now - 120_000.0, false, true);
        let bg_expired = dummy_engine(5, "p1", "C:/repo", "s5", now - 700_000.0, false, true);

        let mut reg = RuntimeRegistry::new();
        reg.active_id = Some(1);
        reg.runtimes = vec![
            active.clone(),
            streaming.clone(),
            bg_recent.clone(),
            bg_excess.clone(),
            bg_expired.clone(),
        ];

        // keep_count=1, timeout=10min(600s): 保留 active(1), streaming(2), 最新 bg_recent(3); 回收 4 和 5。
        let policy = IdlePolicy { auto_release: true, keep_count: 1, timeout_min: 10 };
        let reaped = collect_reapable(&mut reg, policy, now);
        let mut reaped_ids: Vec<u64> = reaped.iter().map(|e| e.id).collect();
        reaped_ids.sort();
        assert_eq!(reaped_ids, vec![4, 5]);
        let remain_ids: Vec<u64> = reg.runtimes.iter().map(|e| e.id).collect();
        assert_eq!(remain_ids, vec![1, 2, 3]);

        // 时间推进 10 分钟后，bg_recent(3) 也应因超时被回收，但 active(1) 与 streaming(2) 仍被保护。
        let reaped2 = collect_reapable(&mut reg, policy, now + 660_000.0);
        assert_eq!(reaped2.iter().map(|e| e.id).collect::<Vec<_>>(), vec![3]);
        assert_eq!(reg.runtimes.iter().map(|e| e.id).collect::<Vec<_>>(), vec![1, 2]);

        for e in [active, streaming, bg_recent, bg_excess, bg_expired] {
            e.stop();
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_object_terminates_child_process() {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "ping", "-n", "30", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        configure_hidden(&mut cmd);
        let mut child = cmd.spawn().expect("spawn test cmd");
        let job = win_job::JobHandle::for_child(&child).expect("assign job object");
        job.terminate();
        let status = child.wait().expect("wait terminated child");
        assert!(!status.success());
    }

    trait EmptyRuntimes {
        fn runtimes_empty(&self) -> bool;
    }

    impl EmptyRuntimes for Value {
        fn runtimes_empty(&self) -> bool {
            self["runtimes"].as_array().map(|list| list.is_empty()).unwrap_or(false)
        }
    }
}