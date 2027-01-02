use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

mod content;
mod cua;
mod cua_driver;
mod legacy_mcp;
mod skill_scope;
use content::content_text;
pub use cua::{computer, computer_apps, computer_settings};
pub use cua_driver::computer_driver;
pub(crate) mod pi_auth;
pub(crate) mod remote;
pub(crate) mod scheduled;
mod selection;
use selection::provider_scope;
pub(crate) mod text;

const MAX_EVENT_BUFFER: usize = 4000;
const MAX_EVENT_BYTES: usize = 8 * 1024 * 1024;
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
            keep_count: crate::settings::default_idle_runtime_keep_count() as usize,
            timeout_min: crate::settings::default_idle_runtime_timeout_min(),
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
    remote: HashMap<u64, remote::Lease>,
}

impl RuntimeRegistry {
    fn new() -> Self {
        Self {
            active_id: None,
            runtimes: Vec::new(),
            remote: HashMap::new(),
        }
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
        self.remote.remove(&id);
        if self.active_id == Some(id) {
            self.active_id = None;
        }
        Some(engine)
    }

    /// 挑选可淘汰的运行时：先清理已退出进程，再按最久未更新时间淘汰空闲会话；
    /// 正在生成或压缩的会话永不淘汰。
    fn evict_candidate(&self, exclude: Option<u64>) -> Option<u64> {
        if let Some(dead) = self
            .runtimes
            .iter()
            .find(|engine| Some(engine.id) != exclude && !engine.alive())
        {
            return Some(dead.id);
        }
        self.runtimes
            .iter()
            .filter(|engine| {
                Some(engine.id) != exclude
                    && !self.remote.contains_key(&engine.id)
                    && !engine.shared.lock().unwrap().busy()
            })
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
        std::thread::spawn(|| {
            loop {
                std::thread::sleep(REAPER_INTERVAL);
                let policy = current_idle_policy();
                let evicted = {
                    let mut reg = runtime_slot().lock().unwrap();
                    collect_reapable(&mut reg, policy, now_ms())
                };
                for engine in evicted {
                    engine.stop();
                }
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
    // 借用桌面会话时只释放远端租约；是否回收进程仍服从桌面策略。
    reg.remote
        .retain(|_, lease| !lease.desktop || !lease.expired());

    for engine in &reg.runtimes {
        if Some(engine.id) == active_id {
            continue;
        }
        if !engine.alive() {
            remove_ids.push(engine.id);
            continue;
        }
        let shared = engine.shared.lock().unwrap();
        if shared.busy() {
            continue;
        }
        if let Some(lease) = reg.remote.get(&engine.id) {
            if lease.expired() {
                remove_ids.push(engine.id);
            }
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
    if cfg!(windows) {
        path.trim()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_lowercase()
    } else {
        path.trim_end_matches('/').to_owned()
    }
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

fn node_memory_args_with(
    program: &str,
    is_probe: bool,
    env_mb: Option<&str>,
    node_options: Option<&str>,
) -> Vec<String> {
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
    let flags = node_memory_args_with(
        &cli.program,
        is_probe,
        env_mb.as_deref(),
        node_opts.as_deref(),
    );
    if !flags.is_empty() {
        cmd.args(flags);
    }
}

#[derive(Debug, Clone)]
pub(crate) struct PiCli {
    pub(crate) program: String,
    pub(crate) prefix: Vec<String>,
    pub(crate) label: String,
    pub(crate) wsl: bool,
    pub(crate) wsl_distro: String,
    pub(crate) wsl_command: String,
    pub(crate) source: String,
    pub(crate) source_label: String,
}

#[derive(Debug, Clone, Default)]
struct PiRuntimeConfig {
    mode: String,
    executable_path: String,
    node_path: String,
    cli_path: String,
    wsl_distro: String,
    wsl_executable_path: String,
}

impl PiRuntimeConfig {
    fn from_settings(settings: &crate::settings::SettingsFile) -> Self {
        Self {
            mode: settings.pi_runtime_mode.clone(),
            executable_path: settings.pi_executable_path.clone(),
            node_path: settings.pi_node_path.clone(),
            cli_path: settings.pi_cli_path.clone(),
            wsl_distro: settings.pi_wsl_distro.clone(),
            wsl_executable_path: settings.pi_wsl_executable_path.clone(),
        }
    }

    fn with_override(&self, payload: &Value) -> Result<Self, String> {
        let mut next = self.clone();
        if let Some(mode) = payload.get("piRuntimeMode").and_then(Value::as_str) {
            next.mode = crate::settings::normalize_pi_runtime_mode(mode)?.to_owned();
        }
        for (key, target) in [
            ("piExecutablePath", &mut next.executable_path),
            ("piNodePath", &mut next.node_path),
            ("piCliPath", &mut next.cli_path),
            ("piWslDistro", &mut next.wsl_distro),
            ("piWslExecutablePath", &mut next.wsl_executable_path),
        ] {
            if let Some(value) = payload.get(key).and_then(Value::as_str) {
                *target = value.trim().to_owned();
            }
        }
        Ok(next)
    }
}

#[derive(Debug, Clone)]
struct PiCandidate {
    id: String,
    mode: &'static str,
    source: &'static str,
    source_label: String,
    label: String,
    executable_path: String,
    node_path: String,
    cli_path: String,
    wsl_distro: String,
    wsl_executable_path: String,
    cli: PiCli,
}

fn strip_outer_quotes(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].trim().to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn pi_bundle_cli_candidates(root: &Path) -> [PathBuf; 3] {
    [
        root.join("node_modules")
            .join("@earendil-works")
            .join("pi-coding-agent")
            .join("dist")
            .join("bundle")
            .join("cli.js"),
        root.join("node_modules")
            .join("@earendil-works")
            .join("pi-coding-agent")
            .join("dist")
            .join("cli.js"),
        root.join("node_modules")
            .join("@mariozechner")
            .join("pi-coding-agent")
            .join("dist")
            .join("cli.js"),
    ]
}

fn find_pi_bundle_cli(root: &Path) -> Option<PathBuf> {
    pi_bundle_cli_candidates(root)
        .into_iter()
        .find(|p| p.is_file())
}

#[cfg(all(windows, test))]
fn pi_bundle_cli(root: &Path) -> PathBuf {
    pi_bundle_cli_candidates(root)[0].clone()
}

#[cfg(windows)]
fn parse_cmd_shim_js_target(cmd_path: &Path) -> Option<PathBuf> {
    let content = std::fs::read_to_string(cmd_path).ok()?;
    let dir = cmd_path.parent()?;
    for line in content.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.contains(".js") && !lower.contains(".mjs") && !lower.contains(".cjs") {
            continue;
        }
        for token in line.split(|c| c == '"' || c == '\'') {
            let trimmed = token.trim();
            let tl = trimmed.to_ascii_lowercase();
            if !(tl.ends_with(".js") || tl.ends_with(".mjs") || tl.ends_with(".cjs")) {
                continue;
            }
            for prefix in [
                "%dp0%\\",
                "%dp0%/",
                "%~dp0\\",
                "%~dp0/",
                "$basedir/",
                "$basedir\\",
            ] {
                if let Some(rest) = trimmed.strip_prefix(prefix) {
                    let candidate = dir.join(rest.replace('/', "\\"));
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
            let direct = PathBuf::from(trimmed);
            if direct.is_absolute() && direct.is_file() {
                return Some(direct);
            }
        }
    }
    None
}

fn is_js_script_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "js" | "mjs" | "cjs"))
}

#[cfg(windows)]
fn is_windows_shell_script(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "cmd" | "bat" | "ps1"))
}

fn find_node_program_in(dir: Option<&Path>, path_var: Option<&std::ffi::OsStr>) -> String {
    #[cfg(windows)]
    let exe_name = "node.exe";
    #[cfg(not(windows))]
    let exe_name = "node";

    if let Some(d) = dir {
        let local_node = d.join(exe_name);
        if local_node.is_file() {
            return local_node.to_string_lossy().into_owned();
        }
        let parent_node = d.parent().map(|p| p.join(exe_name));
        if let Some(candidate) = parent_node.filter(|p| p.is_file()) {
            return candidate.to_string_lossy().into_owned();
        }
    }
    if let Some(paths) = path_var {
        for entry in std::env::split_paths(paths) {
            let candidate = entry.join(exe_name);
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    #[cfg(windows)]
    {
        for env_key in ["MISE_DATA_DIR", "LOCALAPPDATA"] {
            if let Some(val) = std::env::var_os(env_key) {
                let base = if env_key == "MISE_DATA_DIR" {
                    PathBuf::from(val).join("installs").join("node")
                } else {
                    PathBuf::from(val)
                        .join("mise")
                        .join("installs")
                        .join("node")
                };
                if let Some(node) = newest_child_file(&base, "node.exe") {
                    return node.to_string_lossy().into_owned();
                }
            }
        }
        let default_node = PathBuf::from(r"C:\Program Files\nodejs\node.exe");
        if default_node.is_file() {
            return default_node.to_string_lossy().into_owned();
        }
    }
    "node".to_owned()
}

fn sorted_subdirs_desc(base: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(base)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect()
        })
        .unwrap_or_default();
    dirs.sort();
    dirs.reverse();
    dirs
}

#[cfg(windows)]
fn newest_child_file(base: &Path, filename: &str) -> Option<PathBuf> {
    for dir in sorted_subdirs_desc(base) {
        let candidate = dir.join(filename);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn make_native_cli(
    program: String,
    prefix: Vec<String>,
    label: String,
    source: &str,
    source_label: String,
) -> PiCli {
    PiCli {
        program,
        prefix,
        label,
        wsl: false,
        wsl_distro: String::new(),
        wsl_command: String::new(),
        source: source.to_owned(),
        source_label,
    }
}

/// Windows 上 CreateProcess 不会按 PATHEXT 解析 pi.cmd，直接 node 跑 cli.js 最稳。
#[cfg(windows)]
fn pi_cli_from_npm_dir_tagged(
    dir: &Path,
    path_var: Option<&std::ffi::OsStr>,
    source: &str,
    source_label: String,
) -> Option<PiCli> {
    let cmd_file = dir.join("pi.cmd");
    let has_shim = cmd_file.is_file() || dir.join("pi").is_file() || dir.join("pi.ps1").is_file();
    if let Some(cli) = find_pi_bundle_cli(dir).or_else(|| {
        if cmd_file.is_file() {
            parse_cmd_shim_js_target(&cmd_file)
        } else {
            None
        }
    }) {
        if has_shim || dir.join("node.exe").is_file() {
            let program = find_node_program_in(Some(dir), path_var);
            let label = cli.to_string_lossy().into_owned();
            return Some(make_native_cli(
                program,
                vec![label.clone()],
                label,
                source,
                source_label,
            ));
        }
    }
    let native_exe = dir.join("pi.exe");
    if native_exe.is_file() {
        let path = native_exe.to_string_lossy().into_owned();
        return Some(make_native_cli(
            path.clone(),
            Vec::new(),
            path,
            source,
            source_label,
        ));
    }
    None
}

#[cfg(windows)]
fn push_native_candidate(
    out: &mut Vec<PiCandidate>,
    seen: &mut HashSet<String>,
    source: &'static str,
    source_label: String,
    cli: PiCli,
) {
    let key = format!(
        "native:{}:{}",
        cli.program.to_ascii_lowercase(),
        cli.prefix.join("|").to_ascii_lowercase()
    );
    if !seen.insert(key) {
        return;
    }
    let (executable_path, node_path, cli_path) =
        if cli.prefix.len() == 1 && is_js_script_path(Path::new(&cli.prefix[0])) {
            (String::new(), cli.program.clone(), cli.prefix[0].clone())
        } else {
            (cli.label.clone(), String::new(), String::new())
        };
    let id = format!("native-{}-{}", source, out.len() + 1);
    out.push(PiCandidate {
        id,
        mode: "native",
        source,
        source_label,
        label: cli.label.clone(),
        executable_path,
        node_path,
        cli_path,
        wsl_distro: String::new(),
        wsl_executable_path: String::new(),
        cli,
    });
}

#[cfg(windows)]
fn discover_windows_pi_candidates_with(
    path_var: Option<&std::ffi::OsStr>,
    local_appdata: Option<&std::ffi::OsStr>,
    appdata: Option<&std::ffi::OsStr>,
    userprofile: Option<&std::ffi::OsStr>,
    extra_roots: &[(&'static str, String, PathBuf)],
) -> Vec<PiCandidate> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    // 1. mise installs/node（兼容 %MISE_DATA_DIR%、%LOCALAPPDATA%\mise、%USERPROFILE%\.local\share\mise）
    let mut mise_bases: Vec<(String, PathBuf)> = Vec::new();
    for (src, label, root) in extra_roots {
        if *src == "mise-node" {
            mise_bases.push((label.clone(), root.clone()));
        }
    }
    if let Some(local) = local_appdata {
        mise_bases.push((
            "mise".to_owned(),
            PathBuf::from(local)
                .join("mise")
                .join("installs")
                .join("node"),
        ));
    }
    if let Some(home) = userprofile {
        mise_bases.push((
            "mise".to_owned(),
            PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("mise")
                .join("installs")
                .join("node"),
        ));
    }
    for (base_label, base) in mise_bases {
        for dir in sorted_subdirs_desc(&base) {
            let node = dir.join("node.exe");
            if let Some(cli_path) = find_pi_bundle_cli(&dir) {
                if node.is_file() {
                    let ver = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    let src_label = if ver.is_empty() {
                        base_label.clone()
                    } else {
                        format!("{base_label} (Node {ver})")
                    };
                    let label = cli_path.to_string_lossy().into_owned();
                    let cli = make_native_cli(
                        node.to_string_lossy().into_owned(),
                        vec![label.clone()],
                        label,
                        "mise",
                        src_label.clone(),
                    );
                    push_native_candidate(&mut out, &mut seen, "mise", src_label, cli);
                }
            }
        }
    }

    // 2. PATH 逐目录扫描
    if let Some(paths) = path_var {
        for dir in std::env::split_paths(paths) {
            let native_exe = dir.join("pi.exe");
            if native_exe.is_file() {
                let path = native_exe.to_string_lossy().into_owned();
                let cli = make_native_cli(
                    path.clone(),
                    Vec::new(),
                    path,
                    "path",
                    "系统 PATH".to_owned(),
                );
                push_native_candidate(&mut out, &mut seen, "path", "系统 PATH".to_owned(), cli);
                continue;
            }
            if let Some(found) =
                pi_cli_from_npm_dir_tagged(&dir, path_var, "path", "系统 PATH".to_owned())
            {
                push_native_candidate(&mut out, &mut seen, "path", "系统 PATH".to_owned(), found);
            }
        }
    }

    // 3. 常见包管理器 / Node 版本管理器目录
    let mut manager_dirs: Vec<(&'static str, String, PathBuf)> = Vec::new();
    for (src, label, root) in extra_roots {
        if *src != "mise-node" {
            manager_dirs.push((*src, label.clone(), root.clone()));
        }
    }
    if let Some(appdata) = appdata {
        let appdata_path = PathBuf::from(appdata);
        manager_dirs.push(("npm", "npm 全局".to_owned(), appdata_path.join("npm")));
        for ver_dir in sorted_subdirs_desc(&appdata_path.join("nvm")) {
            let ver = ver_dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
            manager_dirs.push(("nvm", format!("nvm ({ver})"), ver_dir));
        }
        for ver_dir in sorted_subdirs_desc(&appdata_path.join("fnm").join("node-versions")) {
            let ver = ver_dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
            manager_dirs.push(("fnm", format!("fnm ({ver})"), ver_dir.join("installation")));
        }
    }
    if let Some(local) = local_appdata {
        let local_path = PathBuf::from(local);
        manager_dirs.push(("pnpm", "pnpm 全局".to_owned(), local_path.join("pnpm")));
        manager_dirs.push((
            "volta",
            "Volta".to_owned(),
            local_path.join("Volta").join("bin"),
        ));
        manager_dirs.push((
            "yarn",
            "Yarn 全局".to_owned(),
            local_path.join("Yarn").join("bin"),
        ));
        manager_dirs.push((
            "mise",
            "mise shims".to_owned(),
            local_path.join("mise").join("shims"),
        ));
        for shell_dir in sorted_subdirs_desc(&local_path.join("fnm_multishells")) {
            manager_dirs.push(("fnm", "fnm".to_owned(), shell_dir));
        }
    }
    if let Some(home) = userprofile {
        let home_path = PathBuf::from(home);
        manager_dirs.push((
            "scoop",
            "Scoop".to_owned(),
            home_path.join("scoop").join("shims"),
        ));
        manager_dirs.push((
            "bun",
            "Bun 全局".to_owned(),
            home_path.join(".bun").join("bin"),
        ));
        manager_dirs.push((
            "volta",
            "Volta".to_owned(),
            home_path.join(".volta").join("bin"),
        ));
    }
    manager_dirs.push((
        "nodejs",
        "Program Files Node.js".to_owned(),
        PathBuf::from(r"C:\Program Files\nodejs"),
    ));

    for (source, source_label, dir) in manager_dirs {
        if !dir.is_dir() {
            continue;
        }
        if let Some(found) =
            pi_cli_from_npm_dir_tagged(&dir, path_var, source, source_label.clone())
        {
            push_native_candidate(&mut out, &mut seen, source, source_label, found);
        }
    }

    out
}

#[cfg(windows)]
fn discover_windows_pi_candidates() -> Vec<PiCandidate> {
    let path_var = std::env::var_os("PATH");
    let local_appdata = std::env::var_os("LOCALAPPDATA");
    let appdata = std::env::var_os("APPDATA");
    let userprofile = std::env::var_os("USERPROFILE");
    let mut extra_roots: Vec<(&'static str, String, PathBuf)> = Vec::new();
    if let Some(mise_dir) = std::env::var_os("MISE_DATA_DIR") {
        let base = PathBuf::from(&mise_dir);
        extra_roots.push((
            "mise-node",
            "mise".to_owned(),
            base.join("installs").join("node"),
        ));
        extra_roots.push(("mise", "mise shims".to_owned(), base.join("shims")));
    }
    if let Some(prefix) = std::env::var_os("NPM_CONFIG_PREFIX") {
        extra_roots.push(("npm", "npm prefix".to_owned(), PathBuf::from(prefix)));
    }
    if let Some(pnpm) = std::env::var_os("PNPM_HOME") {
        extra_roots.push(("pnpm", "pnpm 全局".to_owned(), PathBuf::from(pnpm)));
    }
    if let Some(volta) = std::env::var_os("VOLTA_HOME") {
        extra_roots.push((
            "volta",
            "Volta".to_owned(),
            PathBuf::from(volta).join("bin"),
        ));
    }
    if let Some(nvm_sym) = std::env::var_os("NVM_SYMLINK") {
        extra_roots.push(("nvm", "nvm 当前版本".to_owned(), PathBuf::from(nvm_sym)));
    }
    if let Some(nvm_home) = std::env::var_os("NVM_HOME") {
        for ver_dir in sorted_subdirs_desc(&PathBuf::from(nvm_home)) {
            let ver = ver_dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
            extra_roots.push(("nvm", format!("nvm ({ver})"), ver_dir));
        }
    }
    if let Some(fnm_dir) = std::env::var_os("FNM_DIR") {
        for ver_dir in sorted_subdirs_desc(&PathBuf::from(fnm_dir).join("node-versions")) {
            let ver = ver_dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
            extra_roots.push(("fnm", format!("fnm ({ver})"), ver_dir.join("installation")));
        }
    }
    if let Some(scoop) = std::env::var_os("SCOOP") {
        extra_roots.push((
            "scoop",
            "Scoop".to_owned(),
            PathBuf::from(scoop).join("shims"),
        ));
    }
    if let Some(bun) = std::env::var_os("BUN_INSTALL") {
        extra_roots.push(("bun", "Bun 全局".to_owned(), PathBuf::from(bun).join("bin")));
    }
    discover_windows_pi_candidates_with(
        path_var.as_deref(),
        local_appdata.as_deref(),
        appdata.as_deref(),
        userprofile.as_deref(),
        &extra_roots,
    )
}

#[cfg(all(windows, test))]
fn locate_windows_pi(
    path_var: Option<&std::ffi::OsStr>,
    local_appdata: Option<&std::ffi::OsStr>,
    appdata: Option<&std::ffi::OsStr>,
) -> Option<PiCli> {
    discover_windows_pi_candidates_with(path_var, local_appdata, appdata, None, &[])
        .into_iter()
        .next()
        .map(|c| c.cli)
}

#[cfg(not(windows))]
fn discover_unix_pi_candidates() -> Vec<PiCandidate> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |source: &'static str, source_label: String, bin_path: PathBuf| {
        if !bin_path.is_file() {
            return;
        }
        let label = bin_path.to_string_lossy().into_owned();
        if !seen.insert(label.clone()) {
            return;
        }
        let cli = make_native_cli(
            label.clone(),
            Vec::new(),
            label.clone(),
            source,
            source_label.clone(),
        );
        out.push(PiCandidate {
            id: format!("native-{}-{}", source, out.len() + 1),
            mode: "native",
            source,
            source_label,
            label: label.clone(),
            executable_path: label,
            node_path: String::new(),
            cli_path: String::new(),
            wsl_distro: String::new(),
            wsl_executable_path: String::new(),
            cli,
        });
    };

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            push("path", "系统 PATH".to_owned(), dir.join("pi"));
        }
    }
    if let Some(mise_dir) = std::env::var_os("MISE_DATA_DIR") {
        let base = PathBuf::from(mise_dir);
        for dir in sorted_subdirs_desc(&base.join("installs").join("node")) {
            let ver = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
            push(
                "mise",
                format!("mise (Node {ver})"),
                dir.join("bin").join("pi"),
            );
        }
        push(
            "mise",
            "mise shims".to_owned(),
            base.join("shims").join("pi"),
        );
    }
    let home = crate::paths::home_dir();
    for dir in sorted_subdirs_desc(&home.join(".local/share/mise/installs/node")) {
        let ver = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
        push(
            "mise",
            format!("mise (Node {ver})"),
            dir.join("bin").join("pi"),
        );
    }
    push(
        "mise",
        "mise shims".to_owned(),
        home.join(".local/share/mise/shims/pi"),
    );

    let nvm_root = std::env::var_os("NVM_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".nvm"));
    for dir in sorted_subdirs_desc(&nvm_root.join("versions/node")) {
        let ver = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
        push("nvm", format!("nvm ({ver})"), dir.join("bin").join("pi"));
    }

    for fnm_root in [
        std::env::var_os("FNM_DIR").map(PathBuf::from),
        Some(home.join(".fnm")),
        Some(home.join("Library/Application Support/fnm")),
    ]
    .into_iter()
    .flatten()
    {
        for dir in sorted_subdirs_desc(&fnm_root.join("node-versions")) {
            let ver = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
            push(
                "fnm",
                format!("fnm ({ver})"),
                dir.join("installation/bin/pi"),
            );
        }
    }

    let volta_root = std::env::var_os("VOLTA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".volta"));
    push("volta", "Volta".to_owned(), volta_root.join("bin/pi"));

    if let Some(prefix) = std::env::var_os("NPM_CONFIG_PREFIX") {
        push(
            "npm",
            "npm prefix".to_owned(),
            PathBuf::from(prefix).join("bin/pi"),
        );
    }
    push(
        "npm",
        "npm 全局".to_owned(),
        home.join(".npm-global/bin/pi"),
    );

    if let Some(pnpm) = std::env::var_os("PNPM_HOME") {
        push(
            "pnpm",
            "pnpm 全局".to_owned(),
            PathBuf::from(pnpm).join("pi"),
        );
    }
    push(
        "pnpm",
        "pnpm 全局".to_owned(),
        home.join(".local/share/pnpm/pi"),
    );
    push("pnpm", "pnpm 全局".to_owned(), home.join("Library/pnpm/pi"));

    let bun_root = std::env::var_os("BUN_INSTALL")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".bun"));
    push("bun", "Bun 全局".to_owned(), bun_root.join("bin/pi"));

    push(
        "homebrew",
        "Homebrew".to_owned(),
        PathBuf::from("/opt/homebrew/bin/pi"),
    );
    push(
        "system",
        "/usr/local/bin".to_owned(),
        PathBuf::from("/usr/local/bin/pi"),
    );
    push(
        "system",
        "~/.local/bin".to_owned(),
        home.join(".local/bin/pi"),
    );

    out
}

fn discover_env_pi_candidate() -> Option<PiCandidate> {
    let (Ok(program), Ok(cli_str)) = (
        std::env::var("PIDECK_PI_NODE"),
        std::env::var("PIDECK_PI_CLI"),
    ) else {
        return None;
    };
    let program = strip_outer_quotes(&program);
    let cli_str = strip_outer_quotes(&cli_str);
    if program.is_empty() || cli_str.is_empty() {
        return None;
    }
    let cli = make_native_cli(
        program.clone(),
        vec![cli_str.clone()],
        cli_str.clone(),
        "env",
        "环境变量 PIDECK_PI_*".to_owned(),
    );
    Some(PiCandidate {
        id: "native-env-1".to_owned(),
        mode: "native",
        source: "env",
        source_label: "环境变量 PIDECK_PI_*".to_owned(),
        label: cli_str.clone(),
        executable_path: String::new(),
        node_path: program,
        cli_path: cli_str,
        wsl_distro: String::new(),
        wsl_executable_path: String::new(),
        cli,
    })
}

/// 将 Windows 本地路径或 `\\wsl$\...` 路径转换为 WSL 内的 Linux 路径。
pub(crate) fn windows_path_to_wsl(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.starts_with('~') {
        return trimmed.to_owned();
    }
    let stripped = trimmed
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| trimmed.strip_prefix(r"\\?\").map(str::to_owned))
        .unwrap_or_else(|| trimmed.to_owned());

    let normalized = stripped.replace('\\', "/");
    for prefix in ["//wsl$/", "//wsl.localhost/"] {
        if normalized.to_ascii_lowercase().starts_with(prefix) {
            let after = &normalized[prefix.len()..];
            if let Some(slash) = after.find('/') {
                return after[slash..].to_owned();
            }
            return "/".to_owned();
        }
    }

    let bytes = normalized.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = normalized[2..].trim_start_matches('/');
        return if rest.is_empty() {
            format!("/mnt/{drive}")
        } else {
            format!("/mnt/{drive}/{rest}")
        };
    }
    normalized
}

/// 解析 `wsl.exe -l -q` 的原始字节输出（兼容 UTF-16LE 与 UTF-8）。
fn parse_wsl_distro_list(raw: &[u8]) -> Vec<String> {
    let text = if raw.len() >= 2 && raw[0] == 0xFF && raw[1] == 0xFE {
        let units: Vec<u16> = raw[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else if raw.len() >= 2 && raw.len() % 2 == 0 && raw.iter().skip(1).step_by(2).any(|&b| b == 0)
    {
        let units: Vec<u16> = raw
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(raw).into_owned()
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for line in text.lines() {
        let name = line.trim_matches(|c: char| c.is_whitespace() || c == '\0' || c == '\u{feff}');
        if name.is_empty() {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if lower == "docker-desktop-data" {
            continue;
        }
        if seen.insert(lower) {
            out.push(name.to_owned());
        }
    }
    out
}

struct CmdOutput {
    success: bool,
    code: Option<i32>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    timed_out: bool,
}

fn run_command_with_timeout(mut cmd: Command, timeout: Duration) -> Result<CmdOutput, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_hidden(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("{e}"))?;
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut s) = stdout {
            let _ = std::io::Read::read_to_end(s, &mut buf);
        }
        buf
    });
    let err_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut s) = stderr {
            let _ = std::io::Read::read_to_end(s, &mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            Ok(None) => {
                timed_out = true;
                let _ = child.kill();
                break child.wait().ok();
            }
            Err(_) => break None,
        }
    };

    let stdout_bytes = out_handle.join().unwrap_or_default();
    let stderr_bytes = err_handle.join().unwrap_or_default();
    Ok(CmdOutput {
        success: !timed_out && status.is_some_and(|s| s.success()),
        code: status.and_then(|s| s.code()),
        stdout: stdout_bytes,
        stderr: stderr_bytes,
        timed_out,
    })
}

#[cfg(windows)]
fn wsl_exe_available() -> bool {
    let sys = std::env::var_os("SystemRoot")
        .map(|r| PathBuf::from(r).join("System32").join("wsl.exe"))
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows\System32\wsl.exe"));
    if sys.is_file() {
        return true;
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            if dir.join("wsl.exe").is_file() {
                return true;
            }
        }
    }
    false
}

#[cfg(windows)]
fn list_wsl_distros() -> (bool, Vec<String>) {
    if !wsl_exe_available() {
        return (false, Vec::new());
    }
    let mut cmd = Command::new("wsl.exe");
    cmd.args(["-l", "-q"]);
    match run_command_with_timeout(cmd, Duration::from_secs(4)) {
        Ok(out) if out.success => (true, parse_wsl_distro_list(&out.stdout)),
        _ => (true, Vec::new()),
    }
}

#[cfg(not(windows))]
fn list_wsl_distros() -> (bool, Vec<String>) {
    (false, Vec::new())
}

#[cfg(windows)]
const WSL_DISCOVER_SCRIPT: &str = r#"
req="$1"
case "$req" in
  "~/"*) req="$HOME/${req#~/}" ;;
  "~") req="$HOME" ;;
esac
if [ -n "$req" ] && [ "${req#*/}" != "$req" ]; then
  if [ -x "$req" ] && [ ! -d "$req" ]; then
    printf '%s\n' "$req"
    exit 0
  fi
  exit 2
fi
name="${req:-pi}"
export PATH="$HOME/.local/share/mise/shims:$HOME/.volta/bin:$HOME/.local/share/pnpm:$HOME/.npm-global/bin:$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
for d in "$HOME/.local/share/mise/installs/node"/*/bin "$HOME/.nvm/versions/node"/*/bin "$HOME/.fnm/node-versions"/*/installation/bin; do
  if [ -d "$d" ]; then
    PATH="$d:$PATH"
  fi
done
found="$(command -v "$name" 2>/dev/null || true)"
if [ -n "$found" ] && [ -x "$found" ]; then
  printf '%s\n' "$found"
  exit 0
fi
exit 1
"#;

#[cfg(windows)]
fn probe_wsl_pi_command(distro: &str, requested: &str) -> Result<String, String> {
    if !wsl_exe_available() {
        return Err("当前系统未检测到 wsl.exe，请先安装并启用 WSL".to_owned());
    }
    let mut cmd = Command::new("wsl.exe");
    if !distro.is_empty() {
        cmd.args(["--distribution", distro]);
    }
    cmd.args([
        "--cd",
        "~",
        "--exec",
        "sh",
        "-c",
        WSL_DISCOVER_SCRIPT,
        "_",
        requested,
    ]);
    let out = run_command_with_timeout(cmd, Duration::from_secs(6))
        .map_err(|e| format!("无法执行 wsl.exe：{e}"))?;
    if out.timed_out {
        return Err(if distro.is_empty() {
            "WSL 响应超时，请确认 WSL 默认发行版可正常启动".to_owned()
        } else {
            format!("WSL 发行版 {distro} 响应超时")
        });
    }
    if out.success {
        let resolved = String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("")
            .to_owned();
        if !resolved.is_empty() {
            return Ok(resolved);
        }
    }
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_owned();
    if out.code == Some(2) {
        return Err(format!("WSL 中不存在可执行路径：{requested}"));
    }
    if !stderr.is_empty() && out.code != Some(1) {
        let first_line = stderr
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or(&stderr);
        return Err(format!("WSL 启动失败：{first_line}"));
    }
    let target = if requested.is_empty() {
        "pi"
    } else {
        requested
    };
    if distro.is_empty() {
        Err(format!(
            "WSL 默认发行版中未找到 {target}，请在 WSL 内安装 pi 或填写完整路径"
        ))
    } else {
        Err(format!(
            "WSL 发行版 {distro} 中未找到 {target}，请确认已安装或填写完整路径"
        ))
    }
}

#[cfg(windows)]
fn make_wsl_cli(distro: String, command: String) -> PiCli {
    let source_label = if distro.is_empty() {
        "WSL 默认发行版".to_owned()
    } else {
        format!("WSL · {distro}")
    };
    let label = if distro.is_empty() {
        format!("wsl:{command}")
    } else {
        format!("wsl({distro}):{command}")
    };
    PiCli {
        program: "wsl.exe".to_owned(),
        prefix: Vec::new(),
        label,
        wsl: true,
        wsl_distro: distro,
        wsl_command: command,
        source: "wsl".to_owned(),
        source_label,
    }
}

#[cfg(windows)]
const WSL_EXEC_WRAPPER: &str = r#"
p="$1"
shift
case "$p" in
  "~/"*) p="$HOME/${p#~/}" ;;
  "~") p="$HOME" ;;
esac
extra="$HOME/.local/share/mise/shims:$HOME/.volta/bin:$HOME/.local/share/pnpm:$HOME/.npm-global/bin:$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin"
case "$p" in
  */*)
    d="$(dirname "$p")"
    export PATH="$d:$extra:$PATH"
    ;;
  *)
    for vd in "$HOME/.local/share/mise/installs/node"/*/bin "$HOME/.nvm/versions/node"/*/bin "$HOME/.fnm/node-versions"/*/installation/bin; do
      if [ -d "$vd" ]; then
        extra="$vd:$extra"
      fi
    done
    export PATH="$extra:$PATH"
    ;;
esac
export PI_OFFLINE=1 NO_COLOR=1
if [ -n "$NODE_USE_ENV_PROXY" ]; then
    export HTTP_PROXY="${HTTP_PROXY-}" HTTPS_PROXY="${HTTPS_PROXY-}"
    export http_proxy="$HTTP_PROXY" https_proxy="$HTTPS_PROXY" all_proxy="${ALL_PROXY-}" no_proxy="${NO_PROXY-}"
fi
exec "$p" "$@"
"#;

pub(crate) fn build_pi_command(
    cli: &PiCli,
    cwd: Option<&Path>,
    session_file: Option<&str>,
    pi_args: &[&str],
    is_probe: bool,
) -> Command {
    if cli.wsl {
        #[cfg(windows)]
        {
            let mut cmd = Command::new("wsl.exe");
            if !cli.wsl_distro.is_empty() {
                cmd.args(["--distribution", &cli.wsl_distro]);
            }
            if let Some(dir) = cwd {
                cmd.args(["--cd", &windows_path_to_wsl(&dir.to_string_lossy())]);
            } else {
                cmd.args(["--cd", "~"]);
            }
            let target = if cli.wsl_command.trim().is_empty() {
                "pi"
            } else {
                cli.wsl_command.trim()
            };
            cmd.args(["--exec", "sh", "-c", WSL_EXEC_WRAPPER, "_", target]);
            cmd.args(pi_args);
            if let Some(file) = session_file.filter(|f| !f.trim().is_empty()) {
                cmd.arg("--session").arg(windows_path_to_wsl(file));
            }
            configure_hidden(&mut cmd);
            return cmd;
        }
    }

    let mut cmd = Command::new(&cli.program);
    apply_node_memory_flags(&mut cmd, cli, is_probe);
    cmd.args(&cli.prefix).args(pi_args);
    if let Some(file) = session_file.filter(|f| !f.trim().is_empty()) {
        cmd.arg("--session").arg(file);
    }
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.env("PI_OFFLINE", "1").env("NO_COLOR", "1");
    configure_hidden(&mut cmd);
    cmd
}

fn resolve_custom_native_pi(
    config: &PiRuntimeConfig,
    path_var: Option<&std::ffi::OsStr>,
) -> Result<PiCli, String> {
    let exe_raw = strip_outer_quotes(&config.executable_path);
    let node_raw = strip_outer_quotes(&config.node_path);
    let cli_raw = strip_outer_quotes(&config.cli_path);

    // 若填写了 cli.js 路径，优先走 Node + cli.js 组合
    if !cli_raw.is_empty() {
        let cli_path = Path::new(&cli_raw);
        if !cli_path.is_file() {
            return Err(format!("自定义 pi cli.js 文件不存在：{cli_raw}"));
        }
        let program = if !node_raw.is_empty() {
            if !Path::new(&node_raw).is_file() {
                return Err(format!("自定义 Node 路径不存在：{node_raw}"));
            }
            node_raw
        } else {
            find_node_program_in(cli_path.parent(), path_var)
        };
        return Ok(make_native_cli(
            program,
            vec![cli_raw.clone()],
            cli_raw,
            "custom-node-cli",
            "本机自定义 (Node + cli.js)".to_owned(),
        ));
    }

    if exe_raw.is_empty() {
        if !node_raw.is_empty() {
            return Err("仅填写了 Node 路径，请同时填写 pi cli.js 路径或上方 pi 路径".to_owned());
        }
        return Err("请填写本机 pi 可执行文件路径，或填写 Node 与 cli.js 路径".to_owned());
    }

    let exe_path = Path::new(&exe_raw);
    if !exe_path.exists() {
        return Err(format!("自定义 pi 路径不存在：{exe_raw}"));
    }

    if exe_path.is_dir() {
        #[cfg(windows)]
        {
            if let Some(mut cli) = pi_cli_from_npm_dir_tagged(
                exe_path,
                path_var,
                "custom",
                "本机自定义目录".to_owned(),
            ) {
                if !node_raw.is_empty() && !cli.prefix.is_empty() {
                    if !Path::new(&node_raw).is_file() {
                        return Err(format!("自定义 Node 路径不存在：{node_raw}"));
                    }
                    cli.program = node_raw;
                }
                return Ok(cli);
            }
        }
        #[cfg(not(windows))]
        {
            for rel in ["pi", "bin/pi"] {
                let candidate = exe_path.join(rel);
                if candidate.is_file() {
                    let path = candidate.to_string_lossy().into_owned();
                    return Ok(make_native_cli(
                        path.clone(),
                        Vec::new(),
                        path,
                        "custom",
                        "本机自定义目录".to_owned(),
                    ));
                }
            }
            if let Some(cli_js) = find_pi_bundle_cli(exe_path) {
                let program = if !node_raw.is_empty() {
                    if !Path::new(&node_raw).is_file() {
                        return Err(format!("自定义 Node 路径不存在：{node_raw}"));
                    }
                    node_raw
                } else {
                    find_node_program_in(Some(exe_path), path_var)
                };
                let label = cli_js.to_string_lossy().into_owned();
                return Ok(make_native_cli(
                    program,
                    vec![label.clone()],
                    label,
                    "custom",
                    "本机自定义目录".to_owned(),
                ));
            }
        }
        return Err(format!("目录中未找到 pi 可执行文件或 cli.js：{exe_raw}"));
    }

    if is_js_script_path(exe_path) {
        let program = if !node_raw.is_empty() {
            if !Path::new(&node_raw).is_file() {
                return Err(format!("自定义 Node 路径不存在：{node_raw}"));
            }
            node_raw
        } else {
            find_node_program_in(exe_path.parent(), path_var)
        };
        return Ok(make_native_cli(
            program,
            vec![exe_raw.clone()],
            exe_raw,
            "custom-js",
            "本机自定义脚本".to_owned(),
        ));
    }

    #[cfg(windows)]
    if is_windows_shell_script(exe_path) {
        let resolved_js = parse_cmd_shim_js_target(exe_path)
            .or_else(|| exe_path.parent().and_then(find_pi_bundle_cli));
        if let Some(js_path) = resolved_js {
            let program = if !node_raw.is_empty() {
                if !Path::new(&node_raw).is_file() {
                    return Err(format!("自定义 Node 路径不存在：{node_raw}"));
                }
                node_raw
            } else {
                find_node_program_in(exe_path.parent(), path_var)
            };
            let label = js_path.to_string_lossy().into_owned();
            return Ok(make_native_cli(
                program,
                vec![label.clone()],
                label,
                "custom-shim",
                "本机自定义 (由脚本解析 cli.js)".to_owned(),
            ));
        }
        if exe_path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "cmd" | "bat"))
        {
            return Ok(make_native_cli(
                "cmd.exe".to_owned(),
                vec![
                    "/d".to_owned(),
                    "/s".to_owned(),
                    "/c".to_owned(),
                    exe_raw.clone(),
                ],
                exe_raw,
                "custom-cmd",
                "本机自定义批处理".to_owned(),
            ));
        }
    }

    Ok(make_native_cli(
        exe_raw.clone(),
        Vec::new(),
        exe_raw,
        "custom",
        "本机自定义路径".to_owned(),
    ))
}

fn resolve_pi_for_config(config: &PiRuntimeConfig, verify_wsl_path: bool) -> Result<PiCli, String> {
    resolve_pi(config, verify_wsl_path, true)
}

fn resolve_pi(
    config: &PiRuntimeConfig,
    verify_wsl_path: bool,
    allow_wsl: bool,
) -> Result<PiCli, String> {
    if !allow_wsl && config.mode == "wsl" {
        return Err("Pi 包管理只操作本机，请先切换到本机 Pi。".into());
    }
    let path_var = std::env::var_os("PATH");
    if config.mode == "wsl" {
        #[cfg(windows)]
        {
            let distro = config.wsl_distro.trim().to_owned();
            let requested = strip_outer_quotes(&config.wsl_executable_path);
            let command = if verify_wsl_path {
                probe_wsl_pi_command(&distro, &requested)?
            } else if requested.is_empty() {
                "pi".to_owned()
            } else {
                requested
            };
            return Ok(make_wsl_cli(distro, command));
        }
        #[cfg(not(windows))]
        {
            let _ = verify_wsl_path;
            return Err("WSL 运行方式仅在 Windows 上可用".to_owned());
        }
    }

    if config.mode == "native" {
        return resolve_custom_native_pi(config, path_var.as_deref());
    }

    // auto 模式：先看环境变量，再扫描本机常见路径，最后回退裸 `pi`
    if let Some(env_cand) = discover_env_pi_candidate() {
        return Ok(env_cand.cli);
    }

    #[cfg(windows)]
    {
        if let Some(first) = discover_windows_pi_candidates().into_iter().next() {
            return Ok(first.cli);
        }
        if allow_wsl && wsl_exe_available() {
            if let Ok(resolved) = probe_wsl_pi_command("", "") {
                return Ok(make_wsl_cli(String::new(), resolved));
            }
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(first) = discover_unix_pi_candidates().into_iter().next() {
            return Ok(first.cli);
        }
    }

    Ok(make_native_cli(
        "pi".to_owned(),
        Vec::new(),
        "pi".to_owned(),
        "fallback",
        "默认命令 pi".to_owned(),
    ))
}

pub(crate) fn locate_pi_for(settings: &crate::settings::SettingsFile) -> Result<PiCli, String> {
    let config = PiRuntimeConfig::from_settings(settings);
    resolve_pi_for_config(&config, false)
}

fn skill_hub_source(source: &str, skill: &str) -> Result<String, String> {
    let slug = |value: &str, max, extra: &[u8]| {
        value.len() <= max
            && value.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && value.bytes().all(|b| b.is_ascii_alphanumeric() || extra.contains(&b))
            && !value.contains("..")
    };
    if let Some((owner, repo)) = source.split_once('/') {
        if slug(owner, 39, b"-") && slug(repo, 100, b"._-")
            && !repo.to_ascii_lowercase().ends_with(".git") && slug(skill, 128, b"._-")
        {
            return Ok(format!("https://github.com/{owner}/{repo}"));
        }
    }
    Err("技能仓库来源无效".into())
}

pub(crate) fn install_skill_from_hub(
    settings: &crate::settings::SettingsFile,
    source: &str,
    skill: &str,
) -> Result<(), String> {
    let source = skill_hub_source(source, skill)?;
    if settings.pi_runtime_mode == "wsl" || locate_pi_for(settings)?.wsl {
        return Err("skills.sh 安装目前仅支持本机 Pi".into());
    }
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd.exe");
        cmd.creation_flags(0x0800_0000);
        cmd.args(["/d", "/s", "/c", &format!("npx.cmd -y skills add {source} --skill {skill} --agent pi --global --yes")]);
        cmd
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut cmd = Command::new("npx");
        cmd.args(["-y", "skills", "add", &source, "--skill", skill, "--agent", "pi", "--global", "--yes"]);
        cmd
    };
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    crate::network::apply(&mut cmd, "packages", false)?;
    let out = run_command_with_timeout(cmd, Duration::from_secs(180))
        .map_err(|_| "无法启动 npx，请确认已安装 Node.js 与 npm。")?;
    if out.timed_out {
        return Err("技能安装超时，请刷新检查安装状态。".into());
    }
    if !out.success {
        return Err("skills.sh 安装失败，请检查网络、Git 与技能来源。".into());
    }
    Ok(())
}

pub(crate) fn run_package_command(
    settings: &crate::settings::SettingsFile,
    root: &Path,
    verb: &str,
    source: &str,
) -> Result<(), String> {
    let cli = resolve_pi(&PiRuntimeConfig::from_settings(settings), false, false)?;
    let mut cmd = build_pi_command(&cli, Some(root), None, &[verb, source], true);
    crate::network::apply(&mut cmd, "packages", cli.wsl)?;
    cmd.env_remove("PI_OFFLINE")
        .env("PI_CODING_AGENT_DIR", root)
        .env("GIT_TERMINAL_PROMPT", "0");
    let out = run_command_with_timeout(cmd, Duration::from_secs(120))
        .map_err(|_| "无法启动本机 Pi，请检查运行方式和 CLI 路径。")?;
    if out.timed_out {
        return Err("Pi 操作超时，请刷新检查安装状态。".into());
    }
    if !out.success {
        // npm/git 输出可能包含私有仓库凭证，不转发原始日志。
        return Err(format!(
            "pi {verb} 失败（退出码 {}），请检查来源、网络和本机 npm / Git 后刷新。",
            out.code.unwrap_or(-1)
        ));
    }
    Ok(())
}

fn run_pi_version(cli: &PiCli) -> Result<String, String> {
    let cmd = build_pi_command(cli, None, None, &["--version"], true);
    let out = run_command_with_timeout(cmd, Duration::from_secs(8))
        .map_err(|e| format!("无法启动 pi（{}）：{e}", cli.label))?;
    if out.timed_out {
        return Err(format!("执行 pi --version 超时（{}）", cli.label));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    let merged = format!("{stdout}\n{stderr}");
    let found = merged
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .find(|l| {
            let stripped = l
                .strip_prefix('v')
                .or_else(|| l.strip_prefix('V'))
                .unwrap_or(l);
            stripped.chars().next().is_some_and(|c| c.is_ascii_digit())
        })
        .unwrap_or("");
    if out.success {
        return Ok(if found.is_empty() {
            "已检测到".to_owned()
        } else {
            found.chars().take(40).collect()
        });
    }
    if !found.is_empty() {
        return Ok(found.chars().take(40).collect());
    }
    let detail = stderr
        .lines()
        .chain(stdout.lines())
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    if detail.is_empty() {
        Err(format!(
            "pi 退出异常（退出码 {}），请确认路径指向有效的 pi 程序",
            out.code
                .map(|c| c.to_string())
                .unwrap_or_else(|| "未知".to_owned())
        ))
    } else {
        Err(format!("pi 校验失败：{}", truncate_chars(detail, 140)))
    }
}

fn collect_all_candidates(wsl_distros: &[String], include_wsl: bool) -> Vec<Value> {
    let mut list: Vec<PiCandidate> = Vec::new();
    if let Some(env_cand) = discover_env_pi_candidate() {
        list.push(env_cand);
    }
    #[cfg(windows)]
    {
        let mut seen: HashSet<String> = list
            .iter()
            .map(|c| {
                format!(
                    "native:{}:{}",
                    c.cli.program.to_ascii_lowercase(),
                    c.cli.prefix.join("|").to_ascii_lowercase()
                )
            })
            .collect();
        for cand in discover_windows_pi_candidates() {
            let key = format!(
                "native:{}:{}",
                cand.cli.program.to_ascii_lowercase(),
                cand.cli.prefix.join("|").to_ascii_lowercase()
            );
            if seen.insert(key) {
                list.push(cand);
            }
        }
        if include_wsl {
            for (idx, distro) in wsl_distros.iter().take(4).enumerate() {
                if let Ok(resolved) = probe_wsl_pi_command(distro, "") {
                    let cli = make_wsl_cli(distro.clone(), resolved.clone());
                    list.push(PiCandidate {
                        id: format!("wsl-{}-{}", idx + 1, distro.to_ascii_lowercase()),
                        mode: "wsl",
                        source: "wsl",
                        source_label: format!("WSL · {distro}"),
                        label: resolved.clone(),
                        executable_path: String::new(),
                        node_path: String::new(),
                        cli_path: String::new(),
                        wsl_distro: distro.clone(),
                        wsl_executable_path: resolved,
                        cli,
                    });
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (wsl_distros, include_wsl);
        list.extend(discover_unix_pi_candidates());
    }

    list.into_iter()
        .map(|cand| {
            let is_wsl = cand.mode == "wsl";
            let command = if is_wsl {
                if cand.wsl_distro.is_empty() {
                    format!("wsl {}", cand.wsl_executable_path)
                } else {
                    format!("wsl -d {} {}", cand.wsl_distro, cand.wsl_executable_path)
                }
            } else if cand.cli.prefix.is_empty() {
                cand.cli.program.clone()
            } else {
                format!("{} {}", cand.cli.program, cand.cli.prefix.join(" "))
            };
            let args: Vec<String> = if is_wsl {
                let mut a = Vec::new();
                if !cand.wsl_distro.is_empty() {
                    a.push("--distribution".to_owned());
                    a.push(cand.wsl_distro.clone());
                }
                a.push("--exec".to_owned());
                a.push(cand.wsl_executable_path.clone());
                a
            } else {
                cand.cli.prefix.clone()
            };
            json!({
                "id": cand.id,
                "mode": cand.mode,
                "source": cand.source,
                "sourceLabel": cand.source_label,
                "command": command,
                "program": cand.cli.program,
                "args": args,
                "wslDistro": if is_wsl && !cand.wsl_distro.is_empty() { json!(cand.wsl_distro) } else { Value::Null },
                "wslCommand": if is_wsl && !cand.wsl_executable_path.is_empty() { json!(cand.wsl_executable_path) } else { Value::Null },
                "version": Value::Null,
                "available": true,
                "error": Value::Null,
                "label": cand.label,
                "executablePath": cand.executable_path,
                "nodePath": cand.node_path,
                "cliPath": cand.cli_path,
            })
        })
        .collect()
}

fn inspect_pi_config(config: &PiRuntimeConfig, scan_candidates: bool) -> Value {
    let platform = if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    let agent_dir = crate::paths::pi_agent_dir().to_string_lossy().into_owned();
    let (wsl_available, wsl_distros) = if scan_candidates || config.mode == "wsl" {
        list_wsl_distros()
    } else {
        (cfg!(windows), Vec::new())
    };
    let candidates = if scan_candidates {
        Some(collect_all_candidates(
            &wsl_distros,
            wsl_available && !wsl_distros.is_empty(),
        ))
    } else {
        None
    };

    let resolved = resolve_pi_for_config(config, true);
    let mut obj = match resolved {
        Ok(cli) => match run_pi_version(&cli) {
            Ok(version) => json!({
                "available": true,
                "command": cli.label,
                "version": version,
                "agentDir": agent_dir,
                "mode": config.mode,
                "resolvedMode": if cli.wsl { "wsl" } else { "native" },
                "source": cli.source,
                "sourceLabel": cli.source_label,
                "program": cli.program,
                "args": cli.prefix,
                "wslDistro": cli.wsl_distro,
                "wsl": cli.wsl,
                "error": Value::Null,
                "wslAvailable": wsl_available,
                "wslDistros": wsl_distros,
                "platform": platform,
            }),
            Err(err) => json!({
                "available": false,
                "command": cli.label,
                "version": "未检测到",
                "agentDir": agent_dir,
                "mode": config.mode,
                "resolvedMode": if cli.wsl { "wsl" } else { "native" },
                "source": cli.source,
                "sourceLabel": cli.source_label,
                "program": cli.program,
                "args": cli.prefix,
                "wslDistro": cli.wsl_distro,
                "wsl": cli.wsl,
                "error": err,
                "wslAvailable": wsl_available,
                "wslDistros": wsl_distros,
                "platform": platform,
            }),
        },
        Err(err) => json!({
            "available": false,
            "command": if config.mode == "wsl" {
                if config.wsl_executable_path.is_empty() { "pi".to_owned() } else { config.wsl_executable_path.clone() }
            } else if !config.cli_path.is_empty() {
                config.cli_path.clone()
            } else {
                config.executable_path.clone()
            },
            "version": "未检测到",
            "agentDir": agent_dir,
            "mode": config.mode,
            "resolvedMode": if config.mode == "wsl" { "wsl" } else { "native" },
            "source": if config.mode == "wsl" { "wsl" } else if config.mode == "native" { "custom" } else { "auto" },
            "sourceLabel": if config.mode == "wsl" { "WSL" } else if config.mode == "native" { "本机自定义" } else { "自动检测" },
            "wslDistro": config.wsl_distro,
            "wsl": config.mode == "wsl",
            "error": err,
            "wslAvailable": wsl_available,
            "wslDistros": wsl_distros,
            "platform": platform,
        }),
    };
    if let Some(list) = candidates {
        obj["candidates"] = Value::Array(list);
    }
    obj
}

pub fn pi_status_for(settings: &crate::settings::SettingsFile) -> Result<Value, String> {
    let config = PiRuntimeConfig::from_settings(settings);
    Ok(inspect_pi_config(&config, false))
}

/// 按草稿配置实时检测并校验 pi 路径（不落盘），同时扫描常见安装位置与 WSL 发行版。
pub fn pi_detect_for(
    settings: &crate::settings::SettingsFile,
    payload: &Value,
) -> Result<Value, String> {
    let base = PiRuntimeConfig::from_settings(settings);
    let config = base.with_override(payload)?;
    let scan_candidates = payload
        .get("scanCandidates")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    Ok(inspect_pi_config(&config, scan_candidates))
}

#[cfg(test)]
pub fn pi_detect(payload: &Value) -> Result<Value, String> {
    pi_detect_for(&crate::settings::SettingsFile::default(), payload)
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
        Some(Value::String(raw)) => {
            serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!({ "raw": raw }))
        }
        Some(other) if !other.is_null() => other.clone(),
        _ => json!({}),
    }
}

fn tool_summary(tool_name: &str, args: &Value) -> String {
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
            "name",
        ] {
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
                        let text = item
                            .get("thinking")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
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
            let id = message
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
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
                "durationMs": message["durationMs"].as_f64(),
            }))
        }
        "tool_execution_start" => {
            let tool_call_id = msg
                .get("toolCallId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let tool_name = msg
                .get("toolName")
                .and_then(Value::as_str)
                .unwrap_or("tool");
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
            let tool_call_id = msg
                .get("toolCallId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let preview = truncate_chars(
                &content_text(msg.get("partialResult").unwrap_or(&Value::Null)),
                1200,
            );
            Some(json!({ "kind": "tool_update", "toolCallId": tool_call_id, "preview": preview }))
        }
        "tool_execution_end" => {
            let tool_call_id = msg
                .get("toolCallId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let preview = truncate_chars(
                &content_text(msg.get("result").unwrap_or(&Value::Null)),
                4000,
            );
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
        "compaction_start" => Some(
            json!({ "kind": "notice", "compacting": true, "tone": "muted", "text": "正在压缩上下文…" }),
        ),
        "compaction_end" => {
            let (tone, text, compacted) = if msg["aborted"] == true {
                ("muted", "已取消上下文压缩".to_owned(), false)
            } else if let Some(error) = msg["errorMessage"].as_str().filter(|s| !s.is_empty()) {
                ("danger", format!("压缩上下文失败：{error}"), false)
            } else if msg["result"].is_object() {
                ("muted", "上下文压缩完成".to_owned(), true)
            } else {
                ("warning", "上下文未压缩".to_owned(), false)
            };
            Some(
                json!({ "kind": "notice", "compacting": false, "tone": tone, "text": text, "compacted": compacted }),
            )
        }
        "thinking_level_changed" => Some(json!({
            "kind": "thinking_changed",
            "level": msg.get("level").and_then(Value::as_str).unwrap_or_default(),
        })),
        "session_info_changed" => Some(json!({
            "kind": "session_renamed",
            "name": msg.get("name").and_then(Value::as_str).unwrap_or_default(),
        })),
        "extension_ui_request" => {
            let method = msg
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if method == "setWidget" && msg["widgetKey"] == crate::todo::KEY {
                let items = serde_json::from_str(msg["widgetLines"][0].as_str()?).ok()?;
                crate::todo::rows(&items).map(|todos| json!({"kind":"todo_widget", "todos":todos}))
            } else if method == "setWidget" && msg["widgetKey"] == "nsh.plan.v1" {
                let enabled = match msg["widgetLines"][0].as_str()? {
                    "on" => true,
                    "off" => false,
                    _ => return None,
                };
                Some(json!({"kind":"planning", "enabled":enabled}))
            } else if method == "input" && msg["title"] == "nsh.dialog.v1" {
                crate::todo::dialog(msg)
                    .map(|request| json!({"kind":"task_dialog", "request":request}))
            } else if method == "notify" {
                let level = msg
                    .get("notifyType")
                    .and_then(Value::as_str)
                    .unwrap_or("info");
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
            if let Some(idx) = self.messages.iter().rposition(|m| {
                m.get("kind").and_then(Value::as_str) == Some("assistant")
                    && m.get("id").and_then(Value::as_str) == Some(id)
            }) {
                return idx;
            }
        }
        if let Some(idx) = self.last_streaming_assistant_index() {
            return idx;
        }
        let assigned = if id.is_empty() {
            self.next_id("assistant")
        } else {
            id.to_owned()
        };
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
        if let Some(blocks) = self.messages[idx]
            .get_mut("blocks")
            .and_then(Value::as_array_mut)
        {
            if let Some(last) = blocks.last_mut() {
                if last.get("type").and_then(Value::as_str) == Some(block_type) {
                    if let Some(Value::String(existing)) = last.get_mut("text") {
                        existing.push_str(delta);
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
            if let Some(blocks) = self.messages[idx]
                .get_mut("blocks")
                .and_then(Value::as_array_mut)
            {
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
        if let Some(blocks) = self.messages[target_idx]
            .get_mut("blocks")
            .and_then(Value::as_array_mut)
        {
            blocks.push(block);
        }
    }

    fn merge_assistant_blocks(existing: &[Value], incoming: &[Value]) -> Vec<Value> {
        let mut tool_map = HashMap::new();
        for b in existing {
            if b.get("type").and_then(Value::as_str) == Some("tool") {
                if let Some(id) = b.get("id").and_then(Value::as_str) {
                    if !id.is_empty() {
                        tool_map.insert(id, b);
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
                    if let Some(&prev) = tool_map.get(id) {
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
        let Some(kind) = event.get("kind").and_then(Value::as_str) else {
            return;
        };
        match kind {
            "agent_start" => {
                self.active = true;
            }
            "user_message" => {
                self.active = true;
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default();
                let text = event
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let image_count =
                    event.get("imageCount").and_then(Value::as_u64).unwrap_or(0) as usize;
                if let Some(last) = self.messages.last_mut() {
                    if last.get("kind").and_then(Value::as_str) == Some("user")
                        && last
                            .get("id")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .is_empty()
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
                let assigned = if id.is_empty() {
                    self.next_id("user")
                } else {
                    id.to_owned()
                };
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
                let delta = event
                    .get("delta")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                self.append_delta("text", delta);
            }
            "thinking_delta" => {
                let delta = event
                    .get("delta")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                self.append_delta("thinking", delta);
            }
            "toolcall_start" => {
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default();
                let name = event.get("name").and_then(Value::as_str).unwrap_or("tool");
                if !id.is_empty() {
                    self.pending_tool_names
                        .insert(id.to_owned(), name.to_owned());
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
                let fallback = self
                    .pending_tool_names
                    .remove(id)
                    .unwrap_or_else(|| "tool".to_owned());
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
                let id = event
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let name = event
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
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
                let id = event
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if let Some(preview) = event
                    .get("preview")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    self.upsert_tool(id, json!({ "result": preview }), "tool");
                }
            }
            "tool_end" => {
                let id = event
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let name = event
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
                let is_error = event
                    .get("isError")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let mut patch = json!({ "done": true, "isError": is_error });
                if let Some(preview) = event
                    .get("preview")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    patch["result"] = json!(preview);
                }
                if let Some(dur) = event.get("durationMs").filter(|v| v.is_number()) {
                    patch["durationMs"] = dur.clone();
                }
                self.upsert_tool(id, patch, name);
            }
            "assistant_end" => {
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default();
                let incoming = event["blocks"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                let idx = if !id.is_empty() {
                    self.messages
                        .iter()
                        .rposition(|m| {
                            m.get("kind").and_then(Value::as_str) == Some("assistant")
                                && m.get("id").and_then(Value::as_str) == Some(id)
                        })
                        .or_else(|| self.last_streaming_assistant_index())
                } else {
                    self.last_streaming_assistant_index()
                };
                let existing = idx
                    .and_then(|i| self.messages[i]["blocks"].as_array())
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                let merged = Self::merge_assistant_blocks(existing, incoming);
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
                    let assigned = if id.is_empty() {
                        self.next_id("assistant")
                    } else {
                        id.to_owned()
                    };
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
                if cloned
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .is_empty()
                {
                    let kind = cloned.get("kind").and_then(Value::as_str).unwrap_or("msg");
                    cloned["id"] = json!(format!("live-{kind}-{idx}"));
                }
                cloned
            })
            .collect()
    }
}

// turn_start 早于网络请求；message_start 可能已收到首包，不能拿它作为计时起点。
#[derive(Default)]
struct CallClock {
    started: Option<Instant>,
    first: Option<Instant>,
    last: Option<Instant>,
}

impl CallClock {
    fn observe(&mut self, msg: &Value, at: Instant) {
        if msg["type"] == "turn_start" {
            *self = Self {
                started: Some(at),
                ..Default::default()
            };
            return;
        }
        let ev = &msg["assistantMessageEvent"];
        if matches!(
            ev["type"].as_str(),
            Some("text_delta" | "thinking_delta" | "toolcall_delta")
        ) && ev["delta"].as_str().is_some_and(|delta| !delta.is_empty())
        {
            self.first.get_or_insert(at);
            self.last = Some(at);
        }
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
    clock: CallClock,
    session_output_tokens: u64,
    session_stream_ms: f64,
}

impl LiveStats {
    fn recompute_context_percent(&mut self) {
        if let (Some(used), Some(window)) = (self.context_tokens, self.context_window) {
            if window > 0 {
                self.context_percent =
                    Some(((used as f64) / (window as f64) * 100.0).clamp(0.0, 100.0));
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
        self.clock = CallClock::default();
    }

    fn on_assistant_end(&mut self, event: &Value, model: Option<&Value>) {
        self.set_context_window_from_model(model);
        let clock = std::mem::take(&mut self.clock);
        let failed = matches!(event["stopReason"].as_str(), Some("aborted" | "error"));
        let sample = event
            .get("usage")
            .and_then(crate::history::extract_usage_sample);
        self.model_calls += 1;
        if let Some(sample) = &sample {
            if let Some(n) = sample.input {
                self.input_tokens = Some(self.input_tokens.unwrap_or(0).saturating_add(n));
            }
            if let Some(n) = sample.output {
                self.output_tokens = Some(self.output_tokens.unwrap_or(0).saturating_add(n));
            }
            if let Some(n) = sample.cache_read {
                self.cache_read = Some(self.cache_read.unwrap_or(0).saturating_add(n));
            }
            if let Some(n) = sample.cache_write {
                self.cache_write = Some(self.cache_write.unwrap_or(0).saturating_add(n));
            }
            if self.cache_read.is_some() || self.cache_write.is_some() {
                self.cache_total = Some(
                    self.cache_read
                        .unwrap_or(0)
                        .saturating_add(self.cache_write.unwrap_or(0)),
                );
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
            if let Some(hit) = sample.cache_hit_percent() {
                self.cache_hit_sum += hit;
                self.cache_hit_sample_count += 1;
                self.cache_hit_average_percent =
                    Some(self.cache_hit_sum / self.cache_hit_sample_count as f64);
            }
        }
        // 失败仍计入累计消耗，但不能让重试、取消或缺字段拼出跨轮指标。
        if failed {
            return;
        }
        self.cache_hit_percent = sample.as_ref().and_then(|s| s.cache_hit_percent());
        self.request_tokens = sample.as_ref().and_then(|s| s.prompt_tokens());
        self.context_tokens = sample.as_ref().and_then(|s| s.context_tokens());
        self.context_percent = None;
        self.recompute_context_percent();
        self.total_ms = event["durationMs"]
            .as_f64()
            .filter(|&ms| ms >= 0.0)
            .or_else(|| {
                clock
                    .started
                    .map(|start| start.elapsed().as_secs_f64() * 1000.0)
            });
        self.ttft_ms = clock
            .first
            .zip(clock.started)
            .map(|(first, start)| first.duration_since(start).as_secs_f64() * 1000.0);
        let output = sample.and_then(|s| s.output).filter(|&n| n > 0);
        self.end_to_end_tps = output
            .zip(self.total_ms.filter(|&ms| ms > 0.0))
            .map(|(out, ms)| out as f64 * 1000.0 / ms);
        // 单包或同一毫秒内成批到达时无法测量流速，不能用 1ms 兜底制造尖峰。
        let stream = clock
            .last
            .zip(clock.first)
            .map(|(last, first)| last.duration_since(first))
            .filter(|dt| dt.as_millis() > 0);
        self.tps = output.zip(stream).map(|(out, dt)| {
            self.session_output_tokens = self.session_output_tokens.saturating_add(out);
            self.session_stream_ms += dt.as_secs_f64() * 1000.0;
            self.session_tps =
                Some(self.session_output_tokens as f64 * 1000.0 / self.session_stream_ms);
            out as f64 / dt.as_secs_f64()
        });
    }

    fn apply_file_stats(&mut self, file_stats: &Value) {
        if let Some(c) = file_stats.get("modelCalls").and_then(Value::as_u64) {
            let calls = c as usize;
            if calls < self.model_calls {
                return;
            }
            if calls > self.model_calls {
                // 磁盘上更新的调用没有本进程采集的流式时序。
                self.ttft_ms = None;
                self.tps = None;
                self.end_to_end_tps = None;
                self.total_ms = None;
            }
            self.model_calls = calls;
        }
        if let Some(t) = file_stats.get("turns").and_then(Value::as_u64) {
            self.turns = self.turns.max(t as usize);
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
        if let Some(v) = file_stats
            .get("contextMessageTokens")
            .and_then(Value::as_u64)
        {
            self.context_message_tokens = Some(v);
        }
        self.cache_hit_percent = file_stats["cacheHitPercent"].as_f64();
        if self.total_ms.is_none() {
            self.total_ms = file_stats["totalMs"].as_f64();
        }
        if let Some(v) = file_stats
            .get("cacheHitAveragePercent")
            .and_then(Value::as_f64)
        {
            self.cache_hit_average_percent = Some(v);
        }
        if let Some(n) = file_stats
            .get("cacheHitSampleCount")
            .and_then(Value::as_u64)
        {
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
        let token_cache = tokens
            .and_then(|t| t.get("cache"))
            .and_then(Value::as_object);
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
            self.cache_total = Some(
                self.cache_read
                    .unwrap_or(0)
                    .saturating_add(self.cache_write.unwrap_or(0)),
            );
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
            if ctx.get("tokens").is_some_and(Value::is_null) {
                self.context_tokens = None;
                self.context_percent = None;
            } else if let Some(tok) = pick_u(&[ctx.get("tokens")]) {
                self.context_tokens = Some(tok);
                if self.request_tokens.is_none() && tok > 0 {
                    self.request_tokens = Some(tok);
                }
            }
            if let Some(win) = pick_u(&[ctx.get("contextWindow")]).filter(|&w| w > 0) {
                self.context_window = Some(win);
            }
            if let Some(pct) = ctx
                .get("percent")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
            {
                self.context_percent = Some(pct.clamp(0.0, 100.0));
            } else {
                self.recompute_context_percent();
            }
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

// 估算事件的动态分配，不为计量再序列化整份工具参数。对象按键值对计，不含分配器开销。
fn event_bytes(value: &Value) -> usize {
    match value {
        Value::String(s) => s.capacity(),
        Value::Array(items) => {
            items.capacity() * size_of::<Value>() + items.iter().map(event_bytes).sum::<usize>()
        }
        Value::Object(fields) => fields
            .iter()
            .map(|(key, value)| size_of::<(String, Value)>() + key.capacity() + event_bytes(value))
            .sum(),
        _ => 0,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Compaction {
    Idle,
    Requested,
    Background,
}

struct SharedState {
    notice: crate::turn_notice::TurnNotice,
    cursor: u64,
    wake: Arc<Condvar>,
    events: VecDeque<Value>,
    buffered_bytes: usize,
    status: String,
    streaming: bool,
    compaction: Compaction,
    has_user_activity: bool,
    error: Option<String>,
    session_file: Option<String>,
    session_id: Option<String>,
    task_title: String,
    model: Option<Value>,
    thinking_level: Option<String>,
    retry: Option<Value>,
    updated_at: f64,
    live_turn: LiveTurn,
    learning: Option<crate::memory::Learning>,
    assistant_succeeded: bool,
    todos: Option<Value>,
    planning: bool,
    dialogs: VecDeque<Value>,
    computer: Option<cua::Session>,
    stats: LiveStats,
    task_clock: crate::model::TaskClock,
}

impl SharedState {
    fn attention(&self) -> Value {
        self.notice.snapshot(
            self.streaming,
            self.dialogs.front(),
            self.error.as_deref(),
            self.cursor,
        )
    }

    fn new() -> Self {
        Self {
            notice: Default::default(),
            cursor: 0,
            wake: Arc::new(Condvar::new()),
            events: VecDeque::new(),
            buffered_bytes: 0,
            status: "starting".to_owned(),
            streaming: false,
            compaction: Compaction::Idle,
            has_user_activity: false,
            error: None,
            session_file: None,
            session_id: None,
            task_title: String::new(),
            model: None,
            thinking_level: None,
            retry: None,
            updated_at: now_ms(),
            live_turn: LiveTurn::new(),
            learning: None,
            assistant_succeeded: false,
            todos: None,
            planning: false,
            dialogs: VecDeque::new(),
            computer: None,
            stats: LiveStats::default(),
            task_clock: Default::default(),
        }
    }

    fn busy(&self) -> bool {
        self.streaming || self.compaction != Compaction::Idle
    }

    fn push(&mut self, mut event: Value) {
        if let Some(computer) = &mut self.computer {
            computer.observe(&event);
        }
        match event.get("kind").and_then(Value::as_str) {
            Some("planning") => {
                if event["enabled"] == self.planning {
                    return;
                }
                self.planning = event["enabled"] == true;
            }
            Some("task_dialog") => {
                self.dialogs.push_back(event["request"].take());
            }
            Some("todo_widget") => {
                if self.todos.as_ref() == Some(&event["todos"]) {
                    return;
                }
                // 事件只留变更标记，轮询批次最多返回一次最新清单。
                self.todos = event.as_object_mut().and_then(|obj| obj.remove("todos"));
            }
            Some("session_renamed") => {
                if let Some(name) = event["name"]
                    .as_str()
                    .filter(|s| !crate::store::placeholder_title(s))
                {
                    self.task_title = name.trim().to_owned();
                }
            }
            Some("user_message") => {
                self.has_user_activity = true;
            }
            Some("agent_start") | Some("assistant_start") => {
                self.has_user_activity = true;
                if !self.streaming {
                    self.task_clock.begin();
                }
                self.streaming = true;
                self.status = "streaming".to_owned();
                self.error = None;
                if let Some(retry) = self.retry.as_mut().and_then(Value::as_object_mut) {
                    retry.insert("inFlight".to_owned(), json!(true));
                }
            }
            Some("settled") => {
                if let Some(learning) = self.learning.take()
                    && self.assistant_succeeded
                    && event["aborted"] != true
                    && self.error.is_none()
                {
                    let _ = learning.commit("pi", self.session_id.as_deref());
                }
                self.task_clock.finish();
                self.dialogs.clear();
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
            }
            Some("retry_end") | Some("toolcall") | Some("tool_start") | Some("tool_update")
            | Some("tool_end") => {
                if event["kind"] == "tool_end" {
                    self.dialogs
                        .retain(|request| request["call"] != event["toolCallId"]);
                }
                self.retry = None;
            }
            Some("assistant_end") => {
                self.assistant_succeeded = event["stopReason"] == "stop";
                if event.get("stopReason").and_then(Value::as_str) != Some("error") {
                    self.retry = None;
                }
                let model = self.model.clone();
                self.stats.on_assistant_end(&event, model.as_ref());
            }
            Some("notice") => {
                if let Some(active) = event["compacting"].as_bool() {
                    // 手动请求由 RPC 结算；早到的 end 不提前释放发送锁，也不重复通知。
                    if self.compaction == Compaction::Requested {
                        event["manualCompaction"] = json!(true);
                    } else {
                        self.compaction = if active {
                            Compaction::Background
                        } else {
                            Compaction::Idle
                        };
                    }
                }
                if event["compacted"] == true {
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
        self.notice.observe(&event, self.cursor + 1);
        self.live_turn.apply_event(&event);
        self.cursor += 1;
        self.buffered_bytes += event_bytes(&event);
        self.events.push_back(event);
        // 至少保留最新一条，即使单条超预算；淘汰只从队首进行，保持游标连续。
        while self.events.len() > MAX_EVENT_BUFFER
            || (self.events.len() > 1 && self.buffered_bytes > MAX_EVENT_BYTES)
        {
            if let Some(oldest) = self.events.pop_front() {
                self.buffered_bytes -= event_bytes(&oldest);
            }
        }
        self.updated_at = now_ms();
        self.wake.notify_all();
    }

    fn finish_local_prompt(&mut self) {
        if let Some(session) = &mut self.computer {
            session.stop();
        }
        self.learning = None;
        self.task_clock = Default::default();
        self.streaming = false;
        self.live_turn.clear();
        self.stats.turns = self.stats.turns.saturating_sub(1);
        self.stats.clock = CallClock::default();
        if self.status == "streaming" {
            self.status = "ready".to_owned();
        }
        self.wake.notify_all();
    }

    fn events_since(&self, since: u64) -> (bool, Vec<&Value>) {
        let first_cursor = self.cursor.saturating_sub(self.events.len() as u64);
        let offset = since
            .saturating_sub(first_cursor)
            .min(self.events.len() as u64) as usize;
        (since < first_cursor, self.events.range(offset..).collect())
    }

    fn to_json(&self) -> Value {
        self.state_json(true)
    }

    fn state_json(&self, include_todos: bool) -> Value {
        json!({
            "status": self.status,
            "streaming": self.streaming,
            "compacting": self.compaction != Compaction::Idle,
            "error": self.error,
            "sessionFile": self.session_file,
            "sessionId": self.session_id,
            "model": self.model,
            "thinkingLevel": self.thinking_level,
            "retry": self.retry,
            "updatedAt": self.updated_at,
            "todos": self.todos.as_ref().filter(|_| include_todos),
            "planning": self.planning,
            "dialog": self.dialogs.front().filter(|_| self.streaming),
            "stats": self.stats.to_json(),
        })
    }
}

struct Engine {
    // 串行化切模、状态同步与发送；RPC 失败时不能再信任上次缓存的模型。
    model_confirmed: Mutex<bool>,
    network: crate::network::Snapshot,
    state_dir: PathBuf,
    id: u64,
    key: String,
    project_id: String,
    cwd: String,
    session_key: String,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    child: Mutex<Child>,
    #[cfg(windows)]
    job: Mutex<Option<win_job::JobHandle>>,
    pending: Arc<Mutex<HashMap<String, Sender<Value>>>>,
    shared: Arc<Mutex<SharedState>>,
    closed: Arc<AtomicBool>,
    models: Vec<Value>,
    commands: Vec<Value>,
}

pub(crate) fn network_stale(dir: &Path, cfg: &crate::network::Config) -> usize {
    let engines = runtime_slot().lock().unwrap().runtimes.clone();
    engines
        .iter()
        .filter(|e| e.state_dir == dir && e.alive() && e.network.stale(cfg, &e.network_scope()))
        .count()
}

impl Engine {
    fn network_scope(&self) -> String {
        let model = self.shared.lock().unwrap().model.clone();
        model
            .as_ref()
            .and_then(|m| m["provider"].as_str())
            .map(provider_scope)
            .unwrap_or_else(|| "pi".into())
    }

    fn check_network(&self, scope: &str) -> Result<(), String> {
        if self
            .network
            .stale(&crate::network::load(&self.state_dir)?, scope)
        {
            return Err("网络策略已变化，请重启 Agent 后再试".into());
        }
        Ok(())
    }

    fn alive(&self) -> bool {
        let mut child = self.child.lock().unwrap();
        matches!(child.try_wait(), Ok(None))
    }

    fn write_command(&self, command: &Value) -> Result<(), String> {
        Self::write_to(&self.stdin, command)
    }

    fn write_to(pipe: &Mutex<Option<ChildStdin>>, command: &Value) -> Result<(), String> {
        let mut line =
            serde_json::to_string(command).map_err(|e| format!("序列化 RPC 命令失败：{e}"))?;
        line.push('\n');
        let mut guard = pipe.lock().unwrap();
        let Some(stdin) = guard.as_mut() else {
            return Err("pi 进程已关闭".to_owned());
        };
        stdin
            .write_all(line.as_bytes())
            .map_err(|e| format!("写入 pi stdin 失败：{e}"))?;
        stdin
            .flush()
            .map_err(|e| format!("刷新 pi stdin 失败：{e}"))?;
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
                    let message = response
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("未知错误");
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
            "attention": shared.attention(),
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
        self.shared.lock().unwrap().computer = None;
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
            s.wake.notify_all();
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
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(40))
                }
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
    lines
        .iter()
        .rev()
        .take(8)
        .rev()
        .cloned()
        .collect::<Vec<_>>()
        .join("\n")
}

fn spawn_engine(
    project_id: &str,
    cwd: &str,
    session_file: Option<&str>,
    settings: &crate::settings::SettingsFile,
    state_dir: &Path,
    desktop: bool,
    provider: Option<&str>,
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
    let cli = locate_pi_for(settings)?;
    let mut cmd = build_pi_command(
        &cli,
        Some(cwd_path),
        session_file,
        &["--mode", "rpc", "--no-themes", "--offline", "--approve"],
        false,
    );
    legacy_mcp::isolate(&mut cmd, state_dir, cli.wsl)?;
    skill_scope::apply(&mut cmd, state_dir, cli.wsl)?;
    let cfg = crate::network::load(state_dir)?;
    let provider = provider.filter(|s| !s.trim().is_empty());
    let intended = selection::launch_provider(provider, session_file, cli.wsl)?;
    let network = cfg.launch(&mut cmd, &cfg.pi_scope(intended.as_deref(), None), cli.wsl)?;
    let extension =
        crate::todo::materialize(state_dir).map_err(|e| format!("无法准备 NSH 会话工具：{e}"))?;
    let path = extension.to_string_lossy();
    cmd.arg("-e").arg(if cli.wsl {
        windows_path_to_wsl(&path)
    } else {
        path.into_owned()
    });
    let computer = desktop && cua::SUPPORTED && !cli.wsl;
    if computer {
        let entry = crate::todo::extension(state_dir, "computer", include_str!("../computer.mjs"))
            .map_err(|e| format!("无法准备电脑操作工具：{e}"))?;
        cmd.arg("-e").arg(entry);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 pi（{}）：{e}", cli.label))?;
    #[cfg(windows)]
    let job = win_job::JobHandle::for_child(&child);
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法连接 pi stdin".to_owned())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法连接 pi stdout".to_owned())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "无法连接 pi stderr".to_owned())?;

    let mut state = SharedState::new();
    state.computer = computer.then(cua::Session::default);
    let shared = Arc::new(Mutex::new(state));
    let stdin = Arc::new(Mutex::new(Some(stdin)));
    let pending: Arc<Mutex<HashMap<String, Sender<Value>>>> = Arc::new(Mutex::new(HashMap::new()));
    let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
    let closed = Arc::new(AtomicBool::new(false));

    {
        let shared = shared.clone();
        let pending = pending.clone();
        let stderr_tail = stderr_tail.clone();
        let closed = closed.clone();
        let stdin = stdin.clone();
        let state_dir = state_dir.to_owned();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let line = line.trim_end_matches('\r').trim();
                if line.is_empty() {
                    continue;
                }
                let received = Instant::now();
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
                if computer && cua::handle(&message, &shared, &stdin, &state_dir) {
                    continue;
                }
                let event = normalize_event(&message);
                let measure = matches!(
                    message["type"].as_str(),
                    Some("turn_start" | "message_update")
                );
                if measure || event.is_some() {
                    let mut state = shared.lock().unwrap();
                    if measure {
                        state.stats.clock.observe(&message, received);
                    }
                    if let Some(event) = event {
                        state.push(event);
                    }
                }
            }
            shared.lock().unwrap().computer = None;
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
        model_confirmed: Mutex::new(true),
        network,
        state_dir: state_dir.to_owned(),
        id: engine_id,
        key,
        project_id: project_id.to_owned(),
        cwd: cwd.to_owned(),
        session_key,
        stdin,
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
            let suffix = if tail.trim().is_empty() {
                String::new()
            } else {
                format!("\n{tail}")
            };
            return Err(format!("pi RPC 启动失败：{err}{suffix}"));
        }
    };

    if let Err(err) = engine.check_open(
        provider,
        intended.as_deref(),
        state["model"]["provider"].as_str(),
    ) {
        engine.stop();
        return Err(err);
    }
    let models_raw = engine
        .request(
            json!({ "type": "get_available_models" }),
            Duration::from_secs(15),
        )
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
        s.session_file = state
            .get("sessionFile")
            .and_then(Value::as_str)
            .map(str::to_owned);
        s.session_id = state
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_owned);
        s.model = normalize_model(state.get("model"));
        let model_copy = s.model.clone();
        s.stats.set_context_window_from_model(model_copy.as_ref());
        s.thinking_level = state
            .get("thinkingLevel")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let streaming = state
            .get("isStreaming")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        s.streaming = streaming;
        s.status = if streaming {
            "streaming".to_owned()
        } else {
            "ready".to_owned()
        };
        s.updated_at = now_ms();
    }

    refresh_engine_stats(&engine);

    let mut engine = engine;
    engine.models = models;
    engine.commands = commands;
    Ok(engine)
}

fn refresh_engine_stats(engine: &Engine) {
    let calls = engine.shared.lock().unwrap().stats.model_calls;
    let rpc_stats = engine
        .request(
            json!({ "type": "get_session_stats" }),
            Duration::from_secs(6),
        )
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
    // 读盘和 RPC 期间新一轮已结束时，不用旧快照覆盖刚收到的用量。
    if s.stats.model_calls != calls {
        return;
    }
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
pub(crate) fn probe_catalog_for(settings: &crate::settings::SettingsFile) -> Result<Value, String> {
    let cli = locate_pi_for(settings)?;
    let temp_dir = std::env::temp_dir();
    let mut cmd = build_pi_command(
        &cli,
        if cli.wsl {
            None
        } else {
            Some(temp_dir.as_path())
        },
        None,
        &[
            "--mode",
            "rpc",
            "--no-session",
            "--no-skills",
            "--no-tools",
            "--no-themes",
            "--no-extensions",
            "--no-mcp",
            "--offline",
        ],
        true,
    );
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    crate::network::apply(&mut cmd, "models", cli.wsl)?;
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 pi 探测模型：{e}"))?;
    #[cfg(windows)]
    let _job = win_job::JobHandle::for_child(&child);
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法连接探测进程 stdin".to_owned())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法连接探测进程 stdout".to_owned())?;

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
        let mut line =
            serde_json::to_string(payload).map_err(|e| format!("序列化探测请求失败：{e}"))?;
        line.push('\n');
        stdin
            .write_all(line.as_bytes())
            .map_err(|e| format!("写入探测 stdin 失败：{e}"))?;
        stdin
            .flush()
            .map_err(|e| format!("刷新探测 stdin 失败：{e}"))?;
        Ok(())
    };

    let _ = write_req(
        &mut stdin,
        &json!({ "id": "probe-state", "type": "get_state" }),
    );
    let _ = write_req(
        &mut stdin,
        &json!({ "id": "probe-models", "type": "get_available_models" }),
    );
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
        .map(|arr| {
            arr.iter()
                .filter_map(|m| normalize_model(Some(m)))
                .collect()
        })
        .unwrap_or_default();
    let default_model = state_data
        .as_ref()
        .and_then(|d| normalize_model(d.get("model")));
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
    let provider = model
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let id = model.get("id").and_then(Value::as_str).unwrap_or_default();
    if provider.is_empty() && id.is_empty() {
        return None;
    }
    Some(json!({
        "provider": provider,
        "id": id,
        "name": model.get("name").and_then(Value::as_str).unwrap_or(id),
        "reasoning": model.get("reasoning").and_then(Value::as_bool).unwrap_or(false),
        "thinkingLevelMap": model.get("thinkingLevelMap").filter(|v| v.is_object()),
        "maxTokens": model.get("maxTokens").and_then(Value::as_u64),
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
    body.get("runtimeId")
        .or_else(|| body.get("engineId"))
        .and_then(Value::as_u64)
}

/// 解析本次 RPC 的目标运行时：显式 runtimeId 找不到时报错，不静默落到当前激活会话。
fn resolve_target(body: &Value) -> Result<Option<Arc<Engine>>, String> {
    let reg = runtime_slot().lock().unwrap();
    if let Some(id) = runtime_id_from(body) {
        return reg
            .get(id)
            .map(Some)
            .ok_or_else(|| format!("运行时 {id} 已关闭"));
    }
    Ok(reg.active())
}

/// 复用条件：
/// 1. 有目标会话文件：同项目、同工作目录、同会话文件（含草稿首次发送后回填的 sessionFile）；
/// 2. 无目标会话文件（新建空白草稿）：复用同项目、同工作目录下尚未发送过消息的空闲草稿进程，
///    避免反复预热或切走再开新会话时堆积多个无 `--session` 的空白 `node.exe`。
fn find_reusable(
    reg: &mut RuntimeRegistry,
    project_id: &str,
    cwd: &str,
    wanted_file: &str,
) -> Option<Arc<Engine>> {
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
            let pristine_draft = !reg.remote.contains_key(&engine.id)
                && engine.session_key.is_empty()
                && !shared.has_user_activity
                && !shared.busy()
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
        if engine.session_key == wanted_file || (!live_file.is_empty() && live_file == wanted_file)
        {
            found = Some(engine.clone());
            break;
        }
    }
    for id in dead {
        reg.remove(id);
    }
    if let Some(engine) = &found {
        if let Some(lease) = reg.remote.get_mut(&engine.id) {
            lease.desktop = true;
        }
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
pub fn open_with_settings(
    body: &Value,
    settings: &crate::settings::SettingsFile,
    state_dir: &Path,
) -> Result<Value, String> {
    ensure_reaper_started();
    let cwd = body
        .get("cwd")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let project_id = body
        .get("projectId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let session_file = body
        .get("sessionFile")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .filter(|s| !s.trim().is_empty());
    if cwd.is_empty() {
        return Err("缺少项目工作目录".to_owned());
    }
    let provider = body["provider"].as_str().filter(|s| !s.trim().is_empty());
    let wanted_file = key_of(session_file.as_deref());
    let history_loaded_at = body.get("historyLoadedAt").and_then(Value::as_f64);

    let existing = {
        let mut reg = runtime_slot().lock().unwrap();
        find_reusable(&mut reg, &project_id, &cwd, &wanted_file)
    };
    if let Some(engine) = existing {
        engine.check_reuse(provider)?;
        let (cursor, state, stale, live_messages) = {
            let shared = engine.shared.lock().unwrap();
            let stale = history_loaded_at
                .map(|t| shared.updated_at > t + 0.5)
                .unwrap_or(false);
            (
                shared.cursor,
                shared.to_json(),
                stale,
                shared.live_turn.snapshot(),
            )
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

    let engine = spawn_engine(
        &project_id,
        &cwd,
        session_file.as_deref(),
        settings,
        state_dir,
        true,
        provider,
    )?;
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
        existing.check_reuse(provider)?;
        let (stale, live_messages) = {
            let shared = existing.shared.lock().unwrap();
            let stale = history_loaded_at
                .map(|t| shared.updated_at > t + 0.5)
                .unwrap_or(false);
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

pub fn desktop_poll(body: &Value) -> Result<Value, String> {
    poll_for(body, true)
}

#[cfg(test)]
fn poll(body: &Value) -> Result<Value, String> {
    poll_for(body, false)
}

fn poll_for(body: &Value, desktop: bool) -> Result<Value, String> {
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
    let (skipped, events_filtered) = shared.events_since(since);
    let mut result = json!({
        "cursor": shared.cursor,
        "events": events_filtered,
        "skipped": skipped,
        "state": shared.state_json(skipped || events_filtered.iter().any(|ev| ev["kind"] == "todo_widget")),
        "models": engine.models,
        "commands": engine.commands,
    });
    if desktop && let Some(session) = &shared.computer {
        result["computer"] = session.snapshot();
    }
    Ok(result)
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
    drop(reg);
    Ok(json!({
        "runtimes": list,
        "acpRuntimes": crate::acp::desktop_runtimes(),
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
    if let Some(mode) = body.get("streamingBehavior") {
        if mode != "steer" || message.starts_with('/') {
            return Err("仅普通消息可以插入下次调用".into());
        }
        prompt["streamingBehavior"] = mode.clone();
    }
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

pub(crate) fn checked_images<'a>(
    images: impl Iterator<Item = &'a Value>,
) -> Result<Vec<Value>, String> {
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
    send_from(body, true)
}

fn send_from(body: &Value, desktop: bool) -> Result<Value, String> {
    let Some(engine) = resolve_target(body)? else {
        return Err("还没有打开会话".to_owned());
    };
    if !engine.alive() {
        return Err("pi 进程已退出".to_owned());
    }
    let _selection = engine.check_selection()?;
    let model = engine.shared.lock().unwrap().model.clone();
    let mut prompt = make_prompt(body, model.as_ref())?;
    // 轮内插话沿用当前任务，不能重置计时、学习状态或 live_turn。只在 pi 回送 user_message 时展示。
    if prompt["streamingBehavior"] == "steer" {
        {
            let shared = engine.shared.lock().unwrap();
            if !desktop && shared.computer.as_ref().is_some_and(|c| c.enabled) {
                return Err("电脑操作开启时无法远程插话".into());
            }
            if !shared.streaming
                || shared.compaction != Compaction::Idle
                || !shared.dialogs.is_empty()
            {
                return Err("当前无法插入消息，请检查队列".into());
            }
        }
        let data = engine.request(prompt, Duration::from_secs(30))?;
        return Ok(json!({"ok": true, "disposition": data["disposition"]}));
    }
    engine.check_network(&engine.network_scope())?;
    let prompt_text = prompt
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let prompt_images = prompt
        .get("images")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let (wire, learning) =
        crate::memory::prepare(&engine.state_dir, &engine.project_id, &prompt_text);
    let learning = learning.filter(|_| body["expandedPaste"] != true && prompt_images == 0);
    if let Some(wire) = wire {
        prompt["message"] = Value::String(wire);
    }
    {
        let mut shared = engine.shared.lock().unwrap();
        if shared.streaming {
            return Err("当前回复尚未结束".to_owned());
        }
        if shared.compaction != Compaction::Idle {
            return Err("正在压缩上下文，请稍后再发送".to_owned());
        }
        shared.error = None;
        shared.retry = None;
        shared.has_user_activity = true;
        shared.streaming = true;
        shared.status = "streaming".to_owned();
        if let Some(session) = &mut shared.computer {
            session.begin(cua::permit(&engine.state_dir, desktop));
        }
        shared.learning = learning;
        shared.assistant_succeeded = false;
        shared.live_turn.begin_user(&prompt_text, prompt_images);
        shared.stats.on_user_send();
        shared.task_clock.begin();
        shared.updated_at = now_ms();
    }
    let response = engine.request(prompt, Duration::from_secs(30));
    // /todo 等扩展命令就地处理，不会收到 agent_settled。
    if response
        .as_ref()
        .map_or(true, |data| data["disposition"] == "handled")
    {
        engine.shared.lock().unwrap().finish_local_prompt();
    } else {
        // 只缓存已接受的原始首问摘要，避免记忆注入内容进入标题，也不随 live_turn 结算清空。
        let mut shared = engine.shared.lock().unwrap();
        if crate::store::placeholder_title(&shared.task_title) {
            shared.task_title = crate::store::compact_title(&prompt_text);
        }
    }
    response.map(|data| json!({ "ok": true, "disposition": data["disposition"] }))
}

pub fn answer(body: &Value) -> Result<Value, String> {
    runtime_id_from(body).ok_or("未指定提问所属运行时")?;
    let engine = resolve_target(body)?.ok_or("运行时已关闭")?;
    let mut shared = engine.shared.lock().unwrap();
    let request = shared
        .dialogs
        .front()
        .filter(|_| shared.streaming)
        .ok_or("提问已结束")?;
    let reply = crate::todo::response(request, body)?;
    engine.write_command(&reply)?;
    shared.dialogs.pop_front();
    Ok(json!({"ok":true}))
}

pub fn abort(body: &Value) -> Result<Value, String> {
    let Some(engine) = resolve_target(body)? else {
        return Ok(json!({ "ok": true }));
    };
    if !engine.alive() {
        return Err("pi 进程已退出".to_owned());
    }
    {
        let mut shared = engine.shared.lock().unwrap();
        shared.learning = None;
        if let Some(session) = &mut shared.computer {
            session.stop();
        }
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
    let selection = engine.check_selection()?;
    engine.check_network(&engine.network_scope())?;
    {
        let mut shared = engine.shared.lock().unwrap();
        if shared.streaming {
            return Err("当前回复尚未结束，无法压缩上下文".to_owned());
        }
        if shared.compaction != Compaction::Idle {
            return Err("上下文正在压缩，请勿重复操作".to_owned());
        }
        shared.compaction = Compaction::Requested;
    }
    drop(selection);
    let mut command = json!({ "type": "compact" });
    if let Some(instructions) = instructions {
        command["customInstructions"] = json!(instructions);
    }
    let result = engine.request(command, Duration::from_secs(240));
    engine.shared.lock().unwrap().compaction = Compaction::Idle;
    let data = result?;
    refresh_engine_stats(&engine);
    Ok(json!({ "ok": true, "compaction": data, "state": engine.state_json() }))
}

fn thinking_level(state: &Value) -> Result<String, String> {
    state
        .get("thinkingLevel")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| "Pi 未返回实际思考强度".to_owned())
}

pub fn set_model(body: &Value) -> Result<Value, String> {
    let provider = body["provider"].as_str().unwrap_or_default();
    let model_id = body["modelId"].as_str().unwrap_or_default();
    if provider.trim().is_empty() || model_id.trim().is_empty() {
        return Err("缺少模型 provider 或 modelId".to_owned());
    }
    let Some(engine) = resolve_target(body)? else {
        return Err("还没有打开会话".to_owned());
    };
    let mut confirmed = engine.model_confirmed.lock().unwrap();
    if engine.shared.lock().unwrap().compaction != Compaction::Idle {
        return Err("正在压缩上下文，无法切换模型".into());
    }
    engine.check_network(&provider_scope(provider))?;
    *confirmed = false;
    let state = selection::select_model(provider, model_id, |cmd, secs| {
        engine.request(cmd, Duration::from_secs(secs))
    })?;
    let model = normalize_model(state.get("model"));
    let level = thinking_level(&state)?;
    *confirmed = true;
    {
        let mut shared = engine.shared.lock().unwrap();
        shared.thinking_level = Some(level);
        shared.model = model.clone();
        shared.stats.set_context_window_from_model(model.as_ref());
        shared.updated_at = now_ms();
    }
    Ok(json!({ "ok": true, "state": engine.state_json() }))
}

pub fn set_thinking(body: &Value) -> Result<Value, String> {
    let level = body
        .get("level")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    if level.is_empty() {
        return Err("缺少 thinking level".to_owned());
    }
    let Some(engine) = resolve_target(body)? else {
        return Err("还没有打开会话".to_owned());
    };
    engine.request(
        json!({ "type": "set_thinking_level", "level": level }),
        Duration::from_secs(10),
    )?;
    let state = engine.request(json!({ "type": "get_state" }), Duration::from_secs(10))?;
    let level = thinking_level(&state)?;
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
    let mut confirmed = engine.model_confirmed.lock().unwrap();
    let data = engine.request(json!({ "type": "get_state" }), Duration::from_secs(10))?;
    let previous = engine.shared.lock().unwrap().model.clone();
    if let Some(provider) = previous.as_ref().and_then(|m| m["provider"].as_str())
        && !provider.is_empty()
        && data["model"]["provider"] != provider
    {
        // sync 不能把已删除账号的自动回退变成一次隐式切模。
        crate::model_config::check_group(provider)?;
        *confirmed = false;
        return Err("pi 实际供应商发生变化，请重新选择模型".into());
    }
    {
        let mut shared = engine.shared.lock().unwrap();
        if let Some(file) = data.get("sessionFile").and_then(Value::as_str) {
            shared.session_file = Some(file.to_owned());
        }
        if let Some(id) = data.get("sessionId").and_then(Value::as_str) {
            if shared.session_id.as_deref().is_some_and(|old| old != id) {
                shared.task_title.clear();
            }
            shared.session_id = Some(id.to_owned());
        }
        if let Some(model) = normalize_model(data.get("model")) {
            shared.model = Some(model.clone());
            shared.stats.set_context_window_from_model(Some(&model));
        }
        if let Some(level) = data.get("thinkingLevel").and_then(Value::as_str) {
            shared.thinking_level = Some(level.to_owned());
        }
        let streaming = data
            .get("isStreaming")
            .and_then(Value::as_bool)
            .unwrap_or(shared.streaming);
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
    let only_if_idle = body
        .get("onlyIfIdle")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let all_idle = body
        .get("allIdle")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let keep_active = body
        .get("keepActive")
        .and_then(Value::as_bool)
        .unwrap_or(false);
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
                    !engine.shared.lock().unwrap().busy()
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
                .map(|engine| !only_if_idle || !engine.shared.lock().unwrap().busy())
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
            let wanted_session = body
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_owned();
            let wanted_project = body
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_owned();
            let has_target =
                !wanted_file.is_empty() || !wanted_session.is_empty() || !wanted_project.is_empty();
            if !has_target {
                let allow = reg
                    .active()
                    .map(|engine| !only_if_idle || !engine.shared.lock().unwrap().busy())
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
                        if only_if_idle && shared.busy() {
                            return false;
                        }
                        if !wanted_file.is_empty() {
                            let live_file = shared
                                .session_file
                                .as_deref()
                                .map(normalize_session_path)
                                .unwrap_or_default();
                            if engine.session_key == wanted_file
                                || (!live_file.is_empty() && live_file == wanted_file)
                            {
                                return true;
                            }
                        }
                        if !wanted_session.is_empty() {
                            if shared.session_id.as_deref() == Some(wanted_session.as_str())
                                || engine.session_key == wanted_session.to_lowercase()
                            {
                                return true;
                            }
                        }
                        !wanted_project.is_empty()
                            && engine.project_id == wanted_project
                            && active_id == Some(engine.id)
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
        reg.remote.clear();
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

    #[test]
    fn skill_hub_source_restricts_install_to_a_github_repository_and_one_name() {
        assert_eq!(skill_hub_source("octo/skill-kit", "code-review").unwrap(), "https://github.com/octo/skill-kit");
        for (source, skill) in [
            ("https://github.com/octo/skill-kit", "review"),
            ("evil.example/tools", "review"),
            ("octo/repo/subdir", "review"),
            ("octo/repo.git", "review"),
            ("octo/-option", "review"),
            ("octo/repo", "--all"),
            ("octo/repo", "*") ,
            ("octo/repo", "a/b"),
            ("octo/repo", "a b"),
            ("octo/repo", "a&b"),
            ("octo/repo", "a\nb"),
        ] {
            assert!(skill_hub_source(source, skill).is_err(), "{source:?} {skill:?}");
        }
    }

    use std::fs;

    #[test]
    fn usage_metrics_measure_each_turn_and_never_mix_samples() {
        let mut state = SharedState::new();
        let start = Instant::now();
        let turn = json!({"type":"turn_start"});
        let delta = |kind: &str, text: &str| json!({"type":"message_update", "assistantMessageEvent":{"type":kind, "delta":text}});
        let at = |ms| start + Duration::from_millis(ms);
        state.stats.clock.observe(&turn, start);
        state.stats.clock.observe(&delta("text_delta", ""), at(1));
        state
            .stats
            .clock
            .observe(&delta("toolcall_start", ""), at(2));
        state.push(json!({"kind":"assistant_start"}));
        state
            .stats
            .clock
            .observe(&delta("thinking_delta", "a"), at(420));
        state
            .stats
            .clock
            .observe(&delta("text_delta", "b"), at(4420));
        let end = normalize_event(&json!({"type":"message_end", "message":{
            "role":"assistant", "stopReason":"stop", "durationMs":4500,
            "usage":{"input":5,"cacheRead":92,"cacheWrite":3,"output":346}
        }}))
        .unwrap();
        state.push(end.clone());
        assert_eq!(state.stats.ttft_ms, Some(420.0));
        assert_eq!(state.stats.tps, Some(86.5));
        assert_eq!(state.stats.total_ms, Some(4500.0));
        assert_eq!(state.stats.cache_hit_percent, Some(92.0));
        assert_eq!(state.stats.context_tokens, Some(446));
        // 同步可能读到尚未追加最新一轮的 JSONL。
        state
            .stats
            .apply_file_stats(&json!({"modelCalls":0,"cacheHitPercent":25,"totalMs":100}));
        assert_eq!(state.stats.cache_hit_percent, Some(92.0));
        assert_eq!(state.stats.total_ms, Some(4500.0));
        for reason in ["error", "aborted"] {
            state.stats.clock.observe(&turn, at(5000));
            state
                .stats
                .clock
                .observe(&delta("text_delta", "x"), at(5010));
            state.push(json!({"kind":"assistant_end", "stopReason":reason,"usage":{"input":10,"cacheRead":0}}));
            assert_eq!(state.stats.tps, Some(86.5));
            assert_eq!(state.stats.ttft_ms, Some(420.0));
            assert_eq!(state.stats.cache_hit_percent, Some(92.0));
        }
        state.stats.clock.observe(&turn, at(10000));
        state
            .stats
            .clock
            .observe(&delta("toolcall_delta", "{}"), at(10250));
        state.push(end);
        assert_eq!(state.stats.ttft_ms, Some(250.0));
        assert_eq!(state.stats.tps, None);
        assert_eq!(state.stats.session_tps, Some(86.5));
        state
            .stats
            .apply_file_stats(&json!({"modelCalls":5,"cacheHitPercent":0,"totalMs":500}));
        assert_eq!(state.stats.ttft_ms, None);
        assert_eq!(state.stats.cache_hit_percent, Some(0.0));
        assert_eq!(state.stats.total_ms, Some(500.0));
        state.push(json!({"kind":"assistant_end", "usage":{"input":20}}));
        assert_eq!(state.stats.ttft_ms, None);
        assert_eq!(state.stats.total_ms, None);
        assert_eq!(state.stats.cache_hit_percent, None);
        state.stats.apply_rpc_stats(
            &json!({"tokens":{"cacheHitPercent":70},
            "contextUsage":{"tokens":null,"percent":null,"contextWindow":1000}}),
            None,
        );
        assert_eq!(state.stats.cache_hit_percent, None);
        assert_eq!(state.stats.context_tokens, None);
        assert_eq!(state.stats.context_percent, None);
    }

    #[test]
    fn notification_tracks_real_results_and_pending_questions() {
        let mut s = SharedState::new();
        assert!(s.attention().is_null());
        s.push(json!({"kind":"agent_start"}));
        s.push(json!({"kind":"task_dialog","request":{"kind":"ask","id":"q1","call":"c","questions":[{"question":"继续吗？"}]}}));
        assert_eq!(
            s.attention(),
            json!({"kind":"ask","id":"q1","text":"继续吗？"})
        );
        s.push(json!({"kind":"tool_end","toolCallId":"c"}));
        assert!(s.attention().is_null());
        s.push(json!({"kind":"assistant_end","stopReason":"error","errorMessage":"临时失败"}));
        s.push(json!({"kind":"retry"}));
        assert!(s.attention().is_null());
        s.push(json!({"kind":"assistant_start"}));
        s.push(json!({"kind":"settled"}));
        assert_eq!(s.attention()["kind"], "completed");
        let result = s.attention();
        s.push(json!({"kind":"todo_widget","todos":[]}));
        assert_eq!(s.attention(), result);
        s.push(json!({"kind":"agent_start"}));
        s.push(json!({"kind":"stream_error","error":"失败\n详情"}));
        s.push(json!({"kind":"settled"}));
        assert_eq!(s.attention()["kind"], "failed");
        assert_eq!(s.attention()["text"], "失败\n详情");
        s.push(json!({"kind":"agent_start"}));
        s.push(json!({"kind":"settled","aborted":true}));
        assert!(s.attention().is_null());
    }

    #[test]
    fn memory_only_learns_after_successful_pi_settlement() {
        let dir = crate::memory::fixture();
        for (reason, aborted, local) in [
            ("stop", true, false),
            ("error", false, false),
            ("stop", false, true),
            ("stop", false, false),
        ] {
            let mut state = SharedState::new();
            state.learning = crate::memory::prepare(&dir, "p", "我偏好简短回答").1;
            if local {
                state.finish_local_prompt();
            }
            state.push(json!({"kind":"assistant_end", "stopReason":reason}));
            assert!(crate::memory::prepare(&dir, "p", "hello").0.is_none());
            state.push(json!({"kind":"settled", "aborted":aborted}));
            assert_eq!(
                crate::memory::prepare(&dir, "p", "hello").0.is_some(),
                reason == "stop" && !aborted && !local
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn task_dialog_survives_reattach_but_not_cancellation_or_settlement() {
        let mut state = SharedState::new();
        state.streaming = true;
        state.push(
            normalize_event(&json!({"type":"extension_ui_request", "method":"setWidget",
            "widgetKey":"nsh.plan.v1", "widgetLines":["on"]}))
            .unwrap(),
        );
        for id in ["a", "b"] {
            let data = json!({"call":id, "kind":"plan", "title":"发布前检查", "steps":["检查"]});
            state.push(
                normalize_event(&json!({"type":"extension_ui_request", "method":"input",
                "id":id, "title":"nsh.dialog.v1", "placeholder":data.to_string()}))
                .unwrap(),
            );
        }
        assert_eq!(state.to_json()["dialog"]["id"], "a");
        assert_eq!(
            state.attention(),
            json!({"kind":"plan", "id":"a", "text":"发布前检查"})
        );
        state.push(json!({"kind":"tool_end", "toolCallId":"a"}));
        assert_eq!(state.to_json()["dialog"]["id"], "b");
        state.push(json!({"kind":"settled"}));
        assert!(state.dialogs.is_empty());
        assert_eq!(state.to_json()["planning"], true);
        assert!(answer(&json!({"id":"a"})).is_err());
    }

    #[test]
    fn todo_widget_survives_reattach_and_handled_commands_do_not_leave_a_turn() {
        let mut state = SharedState::new();
        let mut widget = json!({"type":"extension_ui_request", "method":"setWidget", "widgetKey":crate::todo::KEY});
        widget["widgetLines"] =
            json!([json!([{"id":7, "text":"多行\n文本", "status":"running"}]).to_string()]);
        state.push(normalize_event(&widget).unwrap());
        assert_eq!(
            state.to_json()["todos"][0],
            json!({"id":"7","text":"多行\n文本","status":"running"})
        );
        assert!(state.state_json(false)["todos"].is_null());
        assert_eq!(state.events_since(0).1[0], &json!({"kind":"todo_widget"}));
        widget["widgetLines"] = json!(["bad"]);
        assert!(normalize_event(&widget).is_none());
        widget["widgetLines"] = json!(["[]"]);
        state.push(normalize_event(&widget).unwrap());
        assert_eq!(state.to_json()["todos"], json!([]));
        widget["widgetKey"] = json!("other");
        assert!(normalize_event(&widget).is_none());
        state.streaming = true;
        state.status = "streaming".into();
        state.stats.on_user_send();
        state.live_turn.begin_user("/todo clear", 0);
        state.finish_local_prompt();
        assert!(!state.streaming && state.live_turn.snapshot().is_empty());
        assert_eq!(state.status, "ready");
        assert_eq!(state.stats.turns, 0);
    }

    #[test]
    fn event_budget_keeps_a_contiguous_suffix_and_always_delivers_latest() {
        let mut state = SharedState::new();
        for i in 0..=MAX_EVENT_BUFFER {
            state.push(json!({"kind":"notice", "seq":i}));
        }
        assert_eq!(state.events.len(), MAX_EVENT_BUFFER);
        assert_eq!(state.events.front().unwrap()["seq"], 1);
        let big = "x".repeat(MAX_EVENT_BYTES / 2);
        for i in 1..=2 {
            state.push(json!({"kind":"notice", "seq":i, "args":[{"text":big}]}));
        }
        assert_eq!(state.events.len(), 1);
        assert_eq!(state.events[0]["seq"], 2);
        assert_eq!(
            state.events_since(state.cursor - 2),
            (true, vec![&state.events[0]])
        );
        assert_eq!(
            state.events_since(state.cursor - 1),
            (false, vec![&state.events[0]])
        );
        assert_eq!(state.events_since(u64::MAX), (false, vec![]));
        state.push(json!({"kind":"notice", "text":"x".repeat(MAX_EVENT_BYTES + 1)}));
        assert_eq!(state.events.len(), 1);
        assert!(state.buffered_bytes > MAX_EVENT_BYTES);
        state.push(json!({"kind":"settled"}));
        assert_eq!(state.events.len(), 1);
        assert_eq!(state.buffered_bytes, event_bytes(&state.events[0]));
        assert_eq!(state.events[0]["kind"], "settled");
    }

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
        let found = locate_windows_pi(Some(path_var.as_os_str()), None, None)
            .expect("resolve npm global pi");
        assert_eq!(found.program, node_exe.to_string_lossy().into_owned());
        assert_eq!(found.prefix, vec![cli.to_string_lossy().into_owned()]);

        let exe_dir = tmp.join("native-bin");
        fs::create_dir_all(&exe_dir).unwrap();
        let exe = exe_dir.join("pi.exe");
        fs::write(&exe, b"fake").unwrap();
        let exe_path = std::env::join_paths([&exe_dir]).unwrap();
        let native =
            locate_windows_pi(Some(exe_path.as_os_str()), None, None).expect("resolve pi.exe");
        assert_eq!(native.program, exe.to_string_lossy().into_owned());
        assert!(native.prefix.is_empty());

        let roaming = tmp.join("roaming");
        let roaming_cli = pi_bundle_cli(&roaming.join("npm"));
        fs::create_dir_all(roaming_cli.parent().unwrap()).unwrap();
        fs::write(&roaming_cli, b"// cli").unwrap();
        fs::write(roaming.join("npm").join("pi.cmd"), b"@echo off").unwrap();
        let node_only_path = std::env::join_paths([&node_dir]).unwrap();
        let from_appdata = locate_windows_pi(
            Some(node_only_path.as_os_str()),
            None,
            Some(roaming.as_os_str()),
        )
        .expect("resolve appdata npm pi");
        assert_eq!(
            from_appdata.program,
            node_exe.to_string_lossy().into_owned()
        );
        assert_eq!(
            from_appdata.prefix,
            vec![roaming_cli.to_string_lossy().into_owned()]
        );

        let empty_dir = tmp.join("empty");
        fs::create_dir_all(&empty_dir).unwrap();
        let empty_path = std::env::join_paths([&empty_dir]).unwrap();
        let missing_appdata = tmp.join("missing-appdata");
        assert!(
            locate_windows_pi(
                Some(empty_path.as_os_str()),
                None,
                Some(missing_appdata.as_os_str())
            )
            .is_none()
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(windows)]
    #[test]
    fn discover_windows_pi_covers_common_managers_and_custom_paths() {
        let tmp = std::env::temp_dir().join(format!("pideck-pi-managers-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);

        let node_dir = tmp.join("shared-node");
        fs::create_dir_all(&node_dir).unwrap();
        let node_exe = node_dir.join("node.exe");
        fs::write(&node_exe, b"fake").unwrap();
        let path_var = std::env::join_paths([&node_dir]).unwrap();

        // 1. mise installs/node
        let mise_root = tmp.join("mise-data").join("installs").join("node");
        let mise_ver = mise_root.join("24.13.0");
        let mise_cli = pi_bundle_cli(&mise_ver);
        fs::create_dir_all(mise_cli.parent().unwrap()).unwrap();
        fs::write(mise_ver.join("node.exe"), b"fake").unwrap();
        fs::write(&mise_cli, b"// mise cli").unwrap();

        // 2. pnpm global（通过 pi.cmd 相对路径解析）
        let local_app = tmp.join("local-app");
        let pnpm_dir = local_app.join("pnpm");
        let pnpm_js = pnpm_dir
            .join("global")
            .join("5")
            .join("node_modules")
            .join("pi")
            .join("cli.js");
        fs::create_dir_all(pnpm_js.parent().unwrap()).unwrap();
        fs::write(&pnpm_js, b"// pnpm cli").unwrap();
        fs::write(
            pnpm_dir.join("pi.cmd"),
            "@echo off\r\nnode \"%~dp0\\global\\5\\node_modules\\pi\\cli.js\" %*\r\n",
        )
        .unwrap();

        // 3. scoop shims (pi.exe)
        let user_home = tmp.join("home");
        let scoop_shims = user_home.join("scoop").join("shims");
        fs::create_dir_all(&scoop_shims).unwrap();
        let scoop_exe = scoop_shims.join("pi.exe");
        fs::write(&scoop_exe, b"fake").unwrap();

        // 4. nvm versioned dir
        let roaming = tmp.join("roaming");
        let nvm_ver = roaming.join("nvm").join("v22.12.0");
        let nvm_cli = pi_bundle_cli(&nvm_ver);
        fs::create_dir_all(nvm_cli.parent().unwrap()).unwrap();
        fs::write(nvm_ver.join("node.exe"), b"fake").unwrap();
        fs::write(nvm_ver.join("pi.cmd"), b"@echo off").unwrap();
        fs::write(&nvm_cli, b"// nvm cli").unwrap();

        let extra = vec![("mise-node", "mise".to_owned(), mise_root)];
        let candidates = discover_windows_pi_candidates_with(
            Some(path_var.as_os_str()),
            Some(local_app.as_os_str()),
            Some(roaming.as_os_str()),
            Some(user_home.as_os_str()),
            &extra,
        );
        let sources: Vec<&str> = candidates.iter().map(|c| c.source).collect();
        assert!(sources.contains(&"mise"), "expected mise in {sources:?}");
        assert!(sources.contains(&"pnpm"), "expected pnpm in {sources:?}");
        assert!(sources.contains(&"scoop"), "expected scoop in {sources:?}");
        assert!(sources.contains(&"nvm"), "expected nvm in {sources:?}");

        // 自定义路径支持带引号的 pi.cmd、直接 cli.js、目录路径、以及缺失路径报错
        let cmd_cfg = PiRuntimeConfig {
            mode: "native".to_owned(),
            executable_path: format!("\"{}\"", pnpm_dir.join("pi.cmd").display()),
            ..Default::default()
        };
        let resolved_cmd = resolve_custom_native_pi(&cmd_cfg, Some(path_var.as_os_str())).unwrap();
        assert_eq!(
            resolved_cmd.program,
            node_exe.to_string_lossy().into_owned()
        );
        assert_eq!(
            resolved_cmd.prefix,
            vec![pnpm_js.to_string_lossy().into_owned()]
        );

        let dir_cfg = PiRuntimeConfig {
            mode: "native".to_owned(),
            executable_path: nvm_ver.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let resolved_dir = resolve_custom_native_pi(&dir_cfg, Some(path_var.as_os_str())).unwrap();
        assert_eq!(
            resolved_dir.prefix,
            vec![nvm_cli.to_string_lossy().into_owned()]
        );

        let js_cfg = PiRuntimeConfig {
            mode: "native".to_owned(),
            cli_path: mise_cli.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let resolved_js = resolve_custom_native_pi(&js_cfg, Some(path_var.as_os_str())).unwrap();
        assert_eq!(
            resolved_js.prefix,
            vec![mise_cli.to_string_lossy().into_owned()]
        );

        let missing_cfg = PiRuntimeConfig {
            mode: "native".to_owned(),
            executable_path: tmp.join("no-such-pi.exe").to_string_lossy().into_owned(),
            ..Default::default()
        };
        assert!(resolve_custom_native_pi(&missing_cfg, Some(path_var.as_os_str())).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn wsl_path_conversion_and_distro_parsing() {
        assert_eq!(
            windows_path_to_wsl(r"C:\Users\Alice\proj"),
            "/mnt/c/Users/Alice/proj"
        );
        assert_eq!(
            windows_path_to_wsl(r"\\?\D:\work\my repo"),
            "/mnt/d/work/my repo"
        );
        assert_eq!(
            windows_path_to_wsl(r"\\wsl$\Ubuntu-24.04\home\alice\app"),
            "/home/alice/app"
        );
        assert_eq!(
            windows_path_to_wsl(r"\\wsl.localhost\Debian\srv\code"),
            "/srv/code"
        );
        assert_eq!(windows_path_to_wsl("/home/alice/app"), "/home/alice/app");
        assert_eq!(windows_path_to_wsl("~/app"), "~/app");

        // UTF-16LE with BOM + docker-desktop-data filtered
        let mut utf16 = vec![0xFFu8, 0xFEu8];
        for ch in "Ubuntu-24.04\r\ndocker-desktop-data\r\nDebian\r\n\r\n".encode_utf16() {
            utf16.extend_from_slice(&ch.to_le_bytes());
        }
        assert_eq!(
            parse_wsl_distro_list(&utf16),
            vec!["Ubuntu-24.04", "Debian"]
        );
        assert_eq!(
            parse_wsl_distro_list(b"Ubuntu\nAlpine\nUbuntu\n"),
            vec!["Ubuntu", "Alpine"]
        );
    }

    #[test]
    fn pi_detect_reports_validation_error_without_throwing() {
        let res = pi_detect(&json!({
            "piRuntimeMode": "native",
            "piExecutablePath": "Z:/definitely/missing/pi-not-found.exe",
            "scanCandidates": false
        }))
        .unwrap();
        assert_eq!(res["available"], json!(false));
        assert_eq!(res["mode"], json!("native"));
        assert!(res["error"].as_str().is_some_and(|e| e.contains("不存在")));

        let scanned = pi_detect(&json!({
            "piRuntimeMode": "native",
            "piExecutablePath": "Z:/definitely/missing/pi-not-found.exe",
            "scanCandidates": true
        }))
        .unwrap();
        let candidates = scanned["candidates"].as_array().expect("candidates array");
        for cand in candidates {
            assert!(cand["mode"].is_string());
            assert!(cand["source"].is_string());
            assert!(cand["sourceLabel"].is_string());
            assert!(cand["command"].as_str().is_some_and(|s| !s.is_empty()));
            assert!(cand["program"].as_str().is_some_and(|s| !s.is_empty()));
            assert!(cand["args"].is_array());
            assert_eq!(cand["available"], json!(true));
        }
    }

    #[test]
    fn image_prompt_keeps_only_pi_fields_and_checks_capability() {
        let data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=";
        let image = json!({"type":"image", "data":data, "mimeType":"image/png"});
        let mut body = json!({"message":"", "images":[image]});
        body["images"][0]["path"] = json!("never forward");
        let model =
            normalize_model(Some(&json!({"id":"vision", "input":["text", "image"]}))).unwrap();
        assert_eq!(model["supportsImages"], true);
        let prompt = make_prompt(&body, Some(&model)).unwrap();
        assert_eq!(prompt["images"], json!([image]));
        assert_eq!(prompt["type"], "prompt");
        let echo = normalize_event(&json!({
            "type": "message_start",
            "message": {"role": "user", "id": "u1", "content": prompt["images"]}
        }))
        .unwrap();
        assert_eq!(
            echo,
            json!({"kind":"user_message", "id":"u1", "text":"[图片]", "imageCount":1})
        );
        assert!(make_prompt(&json!({"message":"/new", "images":[image]}), None).is_err());
        let text_only = normalize_model(Some(&json!({"id":"text", "input":["text"]}))).unwrap();
        assert!(make_prompt(&body, Some(&text_only)).is_err());
        assert_eq!(
            make_prompt(&json!({"message":" hi "}), None).unwrap(),
            json!({"type":"prompt", "message":"hi"})
        );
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
let model = { provider: "mock", id: "mock-1", name: "Mock 1", reasoning: false };
let thinkingLevel = "medium";
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }
function respond(id, data) { send({ type: "response", id, success: true, data }); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  const id = cmd.id;
  if (cmd.type === "get_state") { respond(id, { sessionFile, sessionId, model, thinkingLevel, isStreaming: streaming }); return; }
  if (cmd.type === "get_available_models") { respond(id, { models: [model] }); return; }
  if (cmd.type === "get_commands") { respond(id, { commands: [] }); return; }
  if (cmd.type === "set_model") { model = { ...model, id: cmd.modelId }; respond(id, model); return; }
  if (cmd.type === "set_thinking_level") { thinkingLevel = cmd.level; respond(id, { level: cmd.level }); return; }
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
    if (cmd.streamingBehavior === "steer" && streaming) {
      respond(id, { disposition: "steered" });
      return;
    }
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
        let tmp = std::env::temp_dir().join(format!(
            "pideck-runtime-test-{}-{}",
            std::process::id(),
            now_ms() as u64
        ));
        let cwd_a = tmp.join("a");
        let cwd_b = tmp.join("b");
        fs::create_dir_all(&cwd_a).unwrap();
        fs::create_dir_all(&cwd_b).unwrap();
        let mock_cli = tmp.join("mock-pi.js");
        fs::write(&mock_cli, MOCK_PI).unwrap();
        let _guard = EnvGuard::set("node", &mock_cli.to_string_lossy());
        let _ = close_all();

        let state_dir = tmp.join("state");
        let open = |request: &Value| open_with_settings(request, &Default::default(), &state_dir);
        let save_route = |mode: &str| {
            crate::network::dispatch(
                &state_dir,
                "save",
                &json!({"config": {
                    "mode": mode, "active":"p-test", "local":true, "bypass":"",
                    "profiles":[{"id":"p-test", "name":"test", "url":"http://127.0.0.1:7890"}],
                    "rules":{"provider:other":"manual"}
                }}),
            )
            .unwrap()
        };
        save_route("direct");
        let a_cwd = cwd_a.to_string_lossy().to_string();
        let b_cwd = cwd_b.to_string_lossy().to_string();
        let file_a = tmp
            .join("sessions")
            .join("alpha.jsonl")
            .to_string_lossy()
            .to_string();
        let file_b = tmp
            .join("sessions")
            .join("beta.jsonl")
            .to_string_lossy()
            .to_string();

        // 1. 打开会话 A 并发送慢任务，随后立即切换到会话 B。
        let open_a = open(&json!({ "projectId": "p", "cwd": a_cwd, "sessionFile": file_a }))
            .expect("open A");
        assert_eq!(open_a["reused"], json!(false));
        let id_a = open_a["runtimeId"].as_u64().expect("runtime A");
        send(&json!({ "runtimeId": id_a, "message": "slow task A" })).expect("send A");
        assert!(send(&json!({"runtimeId":id_a, "message":"busy"})).is_err());
        assert!(
            send(&json!({"runtimeId":id_a, "message":"/new", "streamingBehavior":"steer"}))
                .is_err()
        );
        let steered =
            send(&json!({"runtimeId":id_a, "message":"adjust", "streamingBehavior":"steer"}))
                .unwrap();
        assert_eq!(steered["disposition"], "steered");
        let switched = set_model(&json!({"runtimeId":id_a,"provider":"mock","modelId":"mock-2"}))
            .expect("switch model while streaming");
        assert_eq!(switched["state"]["model"]["id"], "mock-2");
        let thinking = set_thinking(&json!({"runtimeId":id_a, "level":"high"})).unwrap();
        assert_eq!(thinking["state"]["thinkingLevel"], "high");
        assert_eq!(thinking["state"]["streaming"], true);

        let open_b = open(&json!({ "projectId": "p", "cwd": b_cwd, "sessionFile": file_b }))
            .expect("open B");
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
            polled["events"]
                .as_array()
                .map(|e| e.iter().any(|x| x["kind"] == "text_delta"))
                .unwrap_or(false)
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
        let live_msgs = reopen_a["liveMessages"]
            .as_array()
            .expect("liveMessages array");
        assert!(
            live_msgs
                .iter()
                .any(|m| m["kind"] == "user" && m["text"] == "slow task A"),
            "missing live user msg: {live_msgs:?}"
        );
        assert!(
            live_msgs.iter().any(|m| {
                m["kind"] == "assistant"
                    && m["streaming"] == true
                    && m["blocks"]
                        .as_array()
                        .map(|bs| {
                            bs.iter().any(|b| {
                                b["type"] == "text"
                                    && b["text"].as_str().unwrap_or("").contains("chunk-0")
                            })
                        })
                        .unwrap_or(false)
            }),
            "missing live assistant chunk-0: {live_msgs:?}"
        );
        // 改变路由不能中断在途回复，但两个旧进程均需重启。
        assert_eq!(save_route("manual")["stale"], 2);
        // 从 reopen 返回的光标继续轮询，能实时拿到后续 chunk-1 / chunk-2，直到结算清空 liveMessages。
        let mut cursor_a = reopen_a["cursor"].as_u64().unwrap();
        let mut tail_text = String::new();
        assert!(wait_until(2000, || {
            let polled =
                poll(&json!({ "runtimeId": id_a, "since": cursor_a })).expect("poll tail A");
            cursor_a = polled["cursor"].as_u64().unwrap();
            for ev in polled["events"].as_array().unwrap() {
                if ev["kind"] == "text_delta" {
                    tail_text.push_str(ev["delta"].as_str().unwrap_or(""));
                }
            }
            !polled["state"]["streaming"].as_bool().unwrap_or(true)
        }));
        assert!(
            tail_text.contains("chunk-2"),
            "expected live tail chunk-2, got: {tail_text:?}"
        );
        assert!(
            send(&json!({"runtimeId": id_a, "message": "stale"}))
                .unwrap_err()
                .contains("重启 Agent")
        );
        assert_eq!(save_route("direct")["stale"], 0);
        assert!(
            set_model(&json!({"runtimeId": id_a, "provider":"other", "modelId":"model"}))
                .unwrap_err()
                .contains("重启 Agent")
        );
        let reopen_a_settled = open(&json!({
            "projectId": "p", "cwd": a_cwd, "sessionFile": file_a, "historyLoadedAt": now_ms() + 10_000.0
        }))
        .expect("reopen settled A");
        assert!(
            reopen_a_settled["liveMessages"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        let tasks = remote::tasks();
        let task = tasks.iter().find(|t| t.cwd == a_cwd).unwrap();
        assert_eq!(task.title, "slow task A");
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
            state["state"]["streaming"] == json!(false)
                && state["state"]["status"] == json!("ready")
        }));
        let reopen_b = open(&json!({ "projectId": "p", "cwd": b_cwd, "sessionFile": file_b }))
            .expect("reopen B");
        assert_eq!(reopen_b["reused"], json!(true));
        assert_eq!(reopen_b["runtimeId"], json!(id_b));

        // 5. 定向停止后台运行时：激活的是 A 时也能停掉 B。
        send(&json!({ "runtimeId": id_b, "message": "slow task B" })).expect("send B");
        let reopen_a2 = open(&json!({ "projectId": "p", "cwd": a_cwd, "sessionFile": file_a }))
            .expect("open A2");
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
        assert!(
            ids.contains(&id_a),
            "streaming runtime must survive eviction: {ids:?}"
        );
        assert!(
            ids.len() <= MAX_RUNTIMES + 1,
            "runtime count should stay bounded: {ids:?}"
        );
        assert_eq!(runtime_by_id(id_a)["streaming"], json!(true));
        assert!(
            extra_ids.iter().any(|id| !ids.contains(id)),
            "some idle runtimes should be evicted"
        );

        // 7. 定向关闭与全部关闭。
        let closed = close(&json!({ "runtimeId": id_a })).expect("close A");
        assert_eq!(closed["closed"], json!([id_a]));
        assert_eq!(runtime_by_id(id_a), Value::Null);
        let _ = close_all().expect("close all");
        assert!(runtimes().expect("empty").runtimes_empty());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn compaction_snapshot_and_outcome_distinguish_failure_cancel_and_success() {
        let mut shared = SharedState::new();
        shared.stats.context_tokens = Some(900);
        for outcome in [
            json!({"aborted":true}),
            json!({"errorMessage":"no model"}),
            json!({}),
            json!({"result":{"summary":"ok"}}),
        ] {
            shared.push(normalize_event(&json!({"type":"compaction_start"})).unwrap());
            assert_eq!(shared.state_json(false)["compacting"], true);
            let mut end = outcome.clone();
            end["type"] = json!("compaction_end");
            shared.push(normalize_event(&end).unwrap());
            assert_eq!(shared.state_json(false)["compacting"], false);
            let last = shared.events.back().unwrap();
            assert_eq!(last["compacted"], outcome["result"].is_object());
            assert_eq!(
                last["text"] == "上下文压缩完成",
                outcome["result"].is_object()
            );
            assert_eq!(
                shared.stats.context_tokens.is_none(),
                outcome["result"].is_object()
            );
        }
        assert!(!shared.busy());
        shared.compaction = Compaction::Requested;
        shared.push(normalize_event(&json!({"type":"compaction_end", "aborted":true})).unwrap());
        assert!(shared.busy());
        assert_eq!(shared.events.back().unwrap()["manualCompaction"], true);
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
        let end_ok =
            normalize_event(&json!({ "type": "auto_retry_end", "success": true, "attempt": 2 }))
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
            vec![
                "--optimize-for-size",
                "--max-semi-space-size=1",
                "--max-old-space-size=1024"
            ]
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
            vec![
                "--optimize-for-size",
                "--max-semi-space-size=1",
                "--max-old-space-size=640"
            ]
        );
        assert_eq!(
            node_memory_args_with(
                "node",
                false,
                Some("640"),
                Some("--max-old-space-size=2048")
            ),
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
        s.status = if streaming {
            "streaming".to_owned()
        } else {
            "ready".to_owned()
        };
        s.streaming = streaming;
        s.has_user_activity = has_user_activity;
        s.updated_at = updated_at;
        Arc::new(Engine {
            model_confirmed: Mutex::new(true),
            network: Default::default(),
            state_dir: PathBuf::new(),
            id,
            key: format!("pi:{project_id}:{session_key}:{id}"),
            project_id: project_id.to_owned(),
            cwd: cwd.to_owned(),
            session_key: session_key.to_owned(),
            stdin: Arc::default(),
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

        let found =
            find_reusable(&mut reg, "p1", "c:/repo", "").expect("should reuse pristine draft");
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
        let policy = IdlePolicy {
            auto_release: true,
            keep_count: 1,
            timeout_min: 10,
        };
        let reaped = collect_reapable(&mut reg, policy, now);
        let mut reaped_ids: Vec<u64> = reaped.iter().map(|e| e.id).collect();
        reaped_ids.sort();
        assert_eq!(reaped_ids, vec![4, 5]);
        let remain_ids: Vec<u64> = reg.runtimes.iter().map(|e| e.id).collect();
        assert_eq!(remain_ids, vec![1, 2, 3]);

        // 时间推进 10 分钟后，bg_recent(3) 也应因超时被回收，但 active(1) 与 streaming(2) 仍被保护。
        let reaped2 = collect_reapable(&mut reg, policy, now + 660_000.0);
        assert_eq!(reaped2.iter().map(|e| e.id).collect::<Vec<_>>(), vec![3]);
        assert_eq!(
            reg.runtimes.iter().map(|e| e.id).collect::<Vec<_>>(),
            vec![1, 2]
        );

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
            self["runtimes"]
                .as_array()
                .map(|list| list.is_empty())
                .unwrap_or(false)
        }
    }
}
