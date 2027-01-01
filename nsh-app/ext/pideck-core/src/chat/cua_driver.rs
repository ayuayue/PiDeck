//! pi-roam-computer-use 协议 2：单请求串行，不开启实时流。
use serde_json::Value;
use std::io;
use std::path::Path;
use std::process::Child;
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::{Duration, Instant};

const POLL: Duration = Duration::from_millis(40);
const STOPPED: &str = "stopped: 已取消电脑操作";
const CLOSED: &str = "电脑操作驱动已断开";

// curl 和驱动共用回收路径，包括启动后任一步骤出错的情况。
struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

type Answer = (Value, Option<Vec<u8>>);
// 外层错误表示连接不可复用；内层错误只保留可安全展示的失败原因。
type Reply = io::Result<Result<Answer, String>>;

struct Client {
    _process: Process,
    requests: Sender<Vec<u8>>,
    replies: Receiver<Reply>,
}

pub(super) struct Driver(Option<Client>);

pub fn computer_driver(dir: &Path, body: &Value) -> Result<Value, String> {
    #[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
    {
        let action = body["action"].as_str().ok_or("缺少驱动操作")?;
        if !matches!(action, "status" | "install" | "test") {
            return Err("不支持的驱动操作".into());
        }
        #[cfg(target_os = "macos")]
        if !native::supported() {
            return Ok(report("startFailed", Some("osVersion")));
        }
        let mut reason = None;
        let state = native::manage(dir, action, &mut reason);
        Ok(report(state, reason))
    }
    #[cfg(target_os = "linux")]
    {
        let _ = dir;
        match body["action"].as_str() {
            Some("status") => Ok(report("installed", None)),
            Some("test") => Ok(linux_test()),
            _ => Err("不支持的驱动操作".into()),
        }
    }
    #[cfg(not(any(
        all(windows, target_arch = "x86_64"),
        target_os = "macos",
        target_os = "linux"
    )))]
    {
        let _ = (dir, body);
        Err("当前系统暂不支持电脑操作".into())
    }
}

fn report(state: &str, reason: Option<&str>) -> Value {
    let mut value = serde_json::json!({"version":wire::VERSION,"state":state});
    if let Some(reason) = reason {
        value["reason"] = reason.into();
    }
    value
}

#[cfg(any(test, target_os = "macos"))]
fn mac_permission(status: &Value) -> Option<&'static str> {
    if status["locked"] != false {
        return Some("locked");
    }
    let granted = |id: &str| {
        status["permissions"]
            .as_array()
            .is_some_and(|items| items.iter().any(|p| p["id"] == id && p["granted"] == true))
    };
    if !granted("accessibility") {
        Some("accessibility")
    } else if !granted("screenRecording") {
        Some("recording")
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
fn linux_process() -> Result<Process, String> {
    use std::process::{Command, Stdio};
    // Fixed system interpreter and embedded source. Do not resolve from the project or user site.
    Command::new("/usr/bin/python3")
        .args(["-I", "-B", "-u", "-c", include_str!("cua_driver/linux.py")])
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map(Process)
        .map_err(|_| "无法启动系统 Python 3，请检查电脑操作依赖".into())
}

#[cfg(target_os = "linux")]
fn linux_test() -> Value {
    let Ok(process) = linux_process() else {
        return report("startFailed", Some("dependencies"));
    };
    let status = Driver::connect(process, &|| false)
        .and_then(|mut d| d.call(&serde_json::json!({"do":"status"}), &|| false));
    match status {
        Ok((v, _)) if v["ready"] == true => report("ready", None),
        Ok((v, _)) => report(
            "startFailed",
            v["reason"]
                .as_str()
                .filter(|s| matches!(*s, "session" | "dependencies" | "locked" | "accessibility")),
        ),
        Err(_) => report("startFailed", None),
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(super) fn start(_: &Path, _: &dyn Fn() -> bool, _: &dyn Fn(String)) -> Result<Driver, String> {
    Err("当前系统暂不支持电脑操作".into())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn start(
    state_dir: &Path,
    stopped: &dyn Fn() -> bool,
    progress: &dyn Fn(String),
) -> Result<Driver, String> {
    if stopped() {
        return Err(STOPPED.into());
    }
    // 单测绝不能下载驱动或访问真实桌面。仍通过完整的协议 2 管道通信。
    #[cfg(test)]
    let process = {
        use std::process::{Command, Stdio};
        progress("正在启动驱动".into());
        let child = Command::new("node")
            .args([
                "--input-type=module",
                "-e",
                include_str!("cua/driver-fixture.mjs"),
            ])
            .current_dir(state_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        Process(child)
    };
    #[cfg(all(not(test), target_os = "linux"))]
    let process = {
        let _ = state_dir;
        progress("正在启动驱动".into());
        linux_process()?
    };
    #[cfg(all(not(test), not(target_os = "linux")))]
    let process = native::launch(state_dir, stopped, progress).map_err(|error| {
        if error == STOPPED {
            error
        } else {
            format!("电脑操作驱动：{error}")
        }
    })?;
    Driver::connect(process, stopped)
}

impl Driver {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    fn connect(process: Process, stopped: &dyn Fn() -> bool) -> Result<Self, String> {
        Self::connect_peer(process, stopped, (wire::SYSTEM, wire::VERSION))
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    fn connect_peer(
        mut process: Process,
        stopped: &dyn Fn() -> bool,
        peer: (&'static str, &'static str),
    ) -> Result<Self, String> {
        let mut input = process.0.stdin.take().ok_or(CLOSED)?;
        let mut output = process.0.stdout.take().ok_or(CLOSED)?;
        let (requests, rx) = mpsc::channel::<Vec<u8>>();
        let (tx, replies) = mpsc::channel();
        // 写满 stdin 也会阻塞。两端均交给工作线程，调用线程始终能取消并 kill + wait。
        std::thread::Builder::new()
            .spawn(move || {
                let mut id = 0u32;
                let mut reply = wire::hello(&mut output, peer);
                loop {
                    let fatal = reply.is_err();
                    if tx.send(reply).is_err() || fatal {
                        break;
                    }
                    let Ok(body) = rx.recv() else { break };
                    id = id.wrapping_add(1).max(1);
                    reply = wire::request(&mut input, id, &body)
                        .and_then(|()| wire::receive(&mut output, id));
                }
            })
            .map_err(|e| format!("无法启动驱动通信线程：{e}"))?;
        let mut driver = Self(Some(Client {
            _process: process,
            requests,
            replies,
        }));
        driver.wait(Duration::from_secs(15), stopped)?;
        Ok(driver)
    }

    pub(super) fn call(
        &mut self,
        command: &Value,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Answer, String> {
        if stopped() {
            self.0 = None;
            return Err(STOPPED.into());
        }
        let body = serde_json::to_vec(command).map_err(|e| e.to_string())?;
        if body.len() > 1 << 20 {
            return Err("电脑操作请求超过 1 MiB".into());
        }
        if self.0.as_ref().ok_or(CLOSED)?.requests.send(body).is_err() {
            self.0 = None;
            return Err(CLOSED.into());
        }
        // Windows 驱动自身在 40 秒时返回 failed。
        self.wait(Duration::from_secs(45), stopped)
    }

    fn wait(&mut self, timeout: Duration, stopped: &dyn Fn() -> bool) -> Result<Answer, String> {
        let client = self.0.as_ref().ok_or(CLOSED)?;
        let deadline = Instant::now() + timeout;
        let error = loop {
            if stopped() {
                break STOPPED.to_owned();
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break "电脑操作驱动响应超时".into();
            }
            match client.replies.recv_timeout(left.min(POLL)) {
                Ok(_) if stopped() => break STOPPED.into(),
                Ok(Ok(reply)) => return reply,
                Ok(Err(e)) => break format!("电脑操作驱动通信失败：{e}"),
                Err(mpsc::RecvTimeoutError::Disconnected) => break CLOSED.into(),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
            }
        };
        self.0 = None;
        Err(error)
    }
}

mod wire {
    use super::*;
    use std::io::{Read, Write};

    const HELLO: u8 = 1;
    const REQUEST: u8 = 2;
    const ANSWER: u8 = 3;
    const FAILURE: u8 = 4;
    const BYTES: u8 = 5;
    const MORE: u8 = 0x80;
    const PIECE: usize = 64 << 10;
    const MAX_FRAME: usize = 1 << 20;
    const MAX_IMAGE: usize = 4 << 20;
    pub(super) const VERSION: &str = if cfg!(target_os = "macos") {
        "driver-v9"
    } else if cfg!(target_os = "linux") {
        "linux-atspi-v1"
    } else {
        "driver-windows-v3"
    };
    pub(super) const SYSTEM: &str = std::env::consts::OS;

    pub(super) fn request(out: &mut impl Write, id: u32, body: &[u8]) -> io::Result<()> {
        let mut header = [0; 9];
        header[5..].copy_from_slice(&id.to_le_bytes());
        let mut chunks = body.chunks(PIECE);
        while let Some(chunk) = chunks.next() {
            header[..4].copy_from_slice(&(chunk.len() as u32 + 5).to_le_bytes());
            header[4] = if chunks.len() > 0 {
                REQUEST | MORE
            } else {
                REQUEST
            };
            out.write_all(&header)?;
            out.write_all(chunk)?;
        }
        out.flush()
    }

    fn invalid() -> io::Error {
        io::Error::new(io::ErrorKind::InvalidData, "驱动协议不匹配或响应超限")
    }

    // v3 的同一请求中，完整图片严格先于描述它的 answer（上游 wire.rs::lane）。
    fn message(input: &mut impl Read, id: u32) -> io::Result<(u8, Vec<u8>)> {
        let mut body = Vec::new();
        let mut kind = None;
        loop {
            let mut header = [0; 9];
            input.read_exact(&mut header)?;
            let length = u32::from_le_bytes(header[..4].try_into().unwrap()) as usize;
            let tag = header[4] & !MORE;
            if !(5..=MAX_FRAME).contains(&length)
                || header[5..] != id.to_le_bytes()
                || *kind.get_or_insert(tag) != tag
            {
                return Err(invalid());
            }
            let max = match (id, tag) {
                (0, HELLO) => PIECE,
                (0, _) => return Err(invalid()),
                (_, BYTES) => MAX_IMAGE,
                (_, ANSWER | FAILURE) => 8 << 20,
                _ => return Err(invalid()),
            };
            let start = body.len();
            let end = start + length - 5;
            if end > max || (start == end && header[4] & MORE != 0) {
                return Err(invalid());
            }
            body.resize(end, 0);
            input.read_exact(&mut body[start..])?;
            if header[4] & MORE == 0 {
                return Ok((tag, body));
            }
        }
    }

    pub(super) fn hello(input: &mut impl Read, (system, version): (&str, &str)) -> Reply {
        let (_, body) = message(input, 0)?;
        let value: Value = serde_json::from_slice(&body).map_err(|_| invalid())?;
        if value["protocol"] != 2 || value["system"] != system || value["version"] != version {
            return Err(invalid());
        }
        Ok(Ok((value, None)))
    }

    pub(super) fn receive(input: &mut impl Read, id: u32) -> Reply {
        let (mut kind, mut body) = message(input, id)?;
        let mut image = None;
        if kind == BYTES {
            if !body.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err(invalid());
            }
            image = Some(body);
            (kind, body) = message(input, id)?;
            if kind != ANSWER {
                return Err(invalid());
            }
        }
        let value: Value = serde_json::from_slice(&body).map_err(|_| invalid())?;
        if !value.is_object() {
            return Err(invalid());
        }
        match kind {
            FAILURE if value["code"].is_string() && value["message"].is_string() => {
                // Even the message may quote field values, app names or window titles.
                let reason = match value["code"].as_str() {
                    Some("locked") => "桌面已锁定，请先解锁",
                    Some("dependencies") => {
                        "缺少系统 Python 3、PyGObject 或 AT-SPI 2.0，请在电脑操作设置中检测驱动"
                    }
                    Some("session") => "无法确认桌面会话已解锁，请在本机 X11 或 Wayland 桌面中重试",
                    Some("accessibility") => "无法连接 AT-SPI，请检查桌面辅助功能",
                    Some("not_permitted") => {
                        "系统尚未授权，请在电脑操作设置中检测驱动并检查系统权限"
                    }
                    Some("not_on_screen") => "窗口不在屏幕上，请手动恢复并核对结果，不要重复操作",
                    Some("no_focus") => "焦点不在指定控件上，未发送按键",
                    Some("unsupported") => "目标不支持此操作，优先使用控件操作",
                    Some("no_match" | "gone") => "目标已变化或未找到，请重新确认窗口和控件",
                    Some("no_action" | "disabled") => "控件不可用或不支持按下",
                    Some("may_disturb") => "操作可能打断用户，需要明确授权",
                    Some("not_typed") => "无法确认文字已输入，请先核对内容",
                    Some("stopped") => "操作已停止",
                    _ => "操作失败，请核对窗口状态，不要重复操作",
                };
                return Ok(Err(format!("电脑操作驱动：{reason}")));
            }
            ANSWER => {
                let info = value.get("screenshot").unwrap_or(&value);
                if image.is_some() != (info["mimeType"] == "image/png") {
                    return Err(invalid());
                }
            }
            _ => return Err(invalid()),
        }
        Ok(Ok((value, image)))
    }
}

#[cfg(any(windows, target_os = "macos", test))]
#[cfg_attr(test, allow(dead_code))]
mod download;

#[cfg(any(windows, target_os = "macos"))]
#[cfg_attr(test, allow(dead_code))] // 单测使用本地协议夹具。
mod native {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::fs::{self, File};
    use std::io::Read;
    #[cfg(windows)]
    use std::os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        process::CommandExt,
    };
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    use super::download::ASSET;

    // badlogic/pi-roam-computer-use 的 driver.json；不从网络读取版本或摘要。
    #[cfg(target_os = "macos")]
    const SHA256: &str = "3b4df21cf2350b9ea9cb243042ed8c7def9d7e69f531adbf5945373dc14f4d0b";
    #[cfg(windows)]
    const SHA256: &str = "04ecd2e46af23dbd26e74e1f71f446eab932858c3a2153de890087b8d070e273";
    #[cfg(target_os = "macos")]
    pub(super) fn supported() -> bool {
        Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|v| v.trim().split('.').next()?.parse::<u32>().ok())
            .is_some_and(|n| n >= 14)
    }
    #[cfg(windows)]
    pub(super) const CREATE_NO_WINDOW: u32 = 0x08000000;
    #[cfg(windows)]
    const FILE_SHARE_READ: u32 = 1;
    #[cfg(windows)]
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x00200000;

    pub(super) fn verified(path: &Path) -> io::Result<Option<File>> {
        // 不跟随文件链接；校验到 CreateProcess 期间不共享写入和删除。
        let mut options = File::options();
        #[cfg(windows)]
        options
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(0x100 | 0x4); // Darwin O_NOFOLLOW | O_NONBLOCK
        }
        let mut file = match options.read(true).open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let meta = file.metadata()?;
        #[cfg(windows)]
        let invalid = meta.file_attributes() & 0x400 != 0; // FILE_ATTRIBUTE_REPARSE_POINT
        #[cfg(target_os = "macos")]
        let invalid = {
            use std::os::unix::fs::PermissionsExt;
            meta.permissions().mode() & 0o7022 != 0
        };
        if !meta.is_file() || invalid || meta.len() > download::MAX_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "驱动须为不超过 8 MiB 的普通文件",
            ));
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        Read::by_ref(&mut file)
            .take(download::MAX_BYTES + 1)
            .read_to_end(&mut bytes)?;
        let digest: String = Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if digest != SHA256 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "驱动 SHA-256 校验失败",
            ));
        }
        Ok(Some(file))
    }

    #[cfg(windows)]
    pub(super) fn system_dir() -> io::Result<PathBuf> {
        let system = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .ok_or_else(|| io::Error::other("找不到 Windows 系统目录"))?
            .join("System32");
        Ok(system)
    }

    // Another session (or an offline install) can populate the cache during download.
    // MoveFileW, unlike std::fs::rename on Windows, never replaces the destination.
    #[cfg(target_os = "macos")]
    pub(super) fn publish(tmp: &Path, exe: &Path) -> io::Result<()> {
        fs::hard_link(tmp, exe)?;
        fs::remove_file(tmp)
    }

    #[cfg(windows)]
    pub(super) fn publish(tmp: &Path, exe: &Path) -> io::Result<()> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileW;
        let wide = |path: &Path| {
            path.as_os_str()
                .encode_wide()
                .chain([0])
                .collect::<Vec<_>>()
        };
        let (src, dst) = (wide(tmp), wide(exe));
        if unsafe { MoveFileW(src.as_ptr(), dst.as_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn install(
        exe: &Path,
        stopped: &dyn Fn() -> bool,
        progress: &dyn Fn(String),
    ) -> Result<File, String> {
        let id = getrandom::u64().map_err(|_| "无法生成驱动临时文件名")?;
        let tmp = exe.with_file_name(format!("{id:016x}.part"));
        let mut options = File::options();
        #[cfg(windows)]
        options.share_mode(FILE_SHARE_READ);
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let output = options
            .read(true)
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|_| "无法创建驱动临时文件，请检查目录写入权限")?;
        let check = |path: &Path| {
            verified(path)
                .map_err(|e| format!("无法安装驱动：{e}"))?
                .ok_or_else(|| "找不到驱动文件，请检查安全软件拦截记录".to_owned())
        };
        let result = (|| {
            download::run(output, stopped, progress)?;
            progress("正在校验驱动".into());
            let checked = check(&tmp)?;
            #[cfg(target_os = "macos")]
            {
                use std::os::unix::fs::PermissionsExt;
                checked
                    .set_permissions(fs::Permissions::from_mode(0o700))
                    .map_err(|_| "无法设置驱动执行权限")?;
            }
            drop(checked);
            if stopped() {
                return Err(STOPPED.into());
            }
            if let Err(e) = publish(&tmp, exe) {
                if e.kind() != io::ErrorKind::AlreadyExists {
                    return Err("无法安装驱动，请检查目录权限和文件占用".into());
                }
                let _ = fs::remove_file(&tmp);
            }
            check(exe)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result
    }

    fn folder() -> PathBuf {
        Path::new("computer-use").join(wire::VERSION)
    }

    #[cfg(any(target_arch = "x86_64", target_os = "macos"))]
    pub(super) fn manage(
        dir: &Path,
        action: &str,
        _reason: &mut Option<&'static str>,
    ) -> &'static str {
        let cached = dir.join(folder()).canonicalize().and_then(|folder| {
            let exe = folder.join(ASSET);
            verified(&exe).map(|file| file.map(|f| (exe, f)))
        });
        let cached = match cached {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            other => other,
        };
        match cached {
            Ok(None) if action == "install" => match prepare(dir, &|| false, &|_| {}) {
                Ok(_) => "installed",
                Err(_) => "installFailed",
            },
            Ok(None) => "missing",
            Err(e) if e.kind() == io::ErrorKind::InvalidData => "invalid",
            Err(_) => "unreadable",
            Ok(Some((exe, file))) if action == "test" => {
                // Test never downloads or lists windows. macOS also checks TCC without prompting.
                match spawn(&exe, file).and_then(|process| Driver::connect(process, &|| false)) {
                    #[cfg(windows)]
                    Ok(_) => "ready",
                    #[cfg(target_os = "macos")]
                    Ok(mut driver) => {
                        let Ok((status, _)) =
                            driver.call(&serde_json::json!({"do":"status"}), &|| false)
                        else {
                            return "startFailed";
                        };
                        *_reason = mac_permission(&status);
                        if matches!(*_reason, None | Some("recording")) {
                            "ready"
                        } else {
                            "startFailed"
                        }
                    }
                    Err(_) => "startFailed",
                }
            }
            Ok(Some(_)) => "installed",
        }
    }

    fn prepare(
        state_dir: &Path,
        stopped: &dyn Fn() -> bool,
        progress: &dyn Fn(String),
    ) -> Result<(PathBuf, File), String> {
        let folder = folder();
        let relative = folder.join(ASSET);
        let dir = state_dir.join(folder);
        let dir = fs::create_dir_all(&dir)
            .and_then(|()| dir.canonicalize())
            .map_err(|_| "无法打开驱动目录，请检查状态目录权限")?;
        let exe = dir.join(ASSET);
        progress("正在检查驱动".into());
        if stopped() {
            return Err(STOPPED.into());
        }
        // 缓存也是离线安装入口；仅缺失时联网，不覆盖手动放置的错误版本。
        let file = match verified(&exe) {
            Ok(Some(file)) => file,
            Ok(None) => install(&exe, stopped, progress).map_err(|e| {
                if e == STOPPED {
                    e
                } else {
                    format!("{e}；可将官方驱动放到状态目录下的 {}", relative.display())
                }
            })?,
            Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                return Err(format!(
                    "{e}，请替换状态目录下的 {} 或删除后重试",
                    relative.display()
                ));
            }
            Err(_) => {
                return Err(format!(
                    "无法读取状态目录下的 {}，请检查文件权限和占用",
                    relative.display()
                ));
            }
        };
        Ok((exe, file))
    }

    pub(super) fn launch(
        state_dir: &Path,
        stopped: &dyn Fn() -> bool,
        progress: &dyn Fn(String),
    ) -> Result<Process, String> {
        #[cfg(target_os = "macos")]
        if !supported() {
            return Err("电脑操作需要 macOS 14 或更新版本".into());
        }
        let (exe, file) = prepare(state_dir, stopped, progress)?;
        progress("正在启动驱动".into());
        if stopped() {
            return Err(STOPPED.into());
        }
        spawn(&exe, file)
    }

    fn spawn(exe: &Path, _verified: File) -> Result<Process, String> {
        let mut command = Command::new(exe);
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        command
            .current_dir(exe.parent().ok_or("驱动目录无效")?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map(Process)
            .map_err(|e| format!("驱动启动失败，请检查执行权限或安全软件：{e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn frame(kind: u8, id: u32, body: &[u8]) -> Vec<u8> {
        let mut bytes = (5 + body.len() as u32).to_le_bytes().to_vec();
        bytes.push(kind);
        bytes.extend(id.to_le_bytes());
        bytes.extend(body);
        bytes
    }

    #[test]
    fn protocol_and_driver_must_match() {
        fn send<T: Send>() {}
        send::<Driver>();
        let mut hello = json!({"protocol":2,"version":wire::VERSION,"system":wire::SYSTEM});
        let check = |v: &Value| {
            wire::hello(
                &mut frame(1, 0, v.to_string().as_bytes()).as_slice(),
                (wire::SYSTEM, wire::VERSION),
            )
        };
        assert_eq!(check(&hello).unwrap().unwrap(), (hello.clone(), None));
        hello["system"] = json!("other");
        assert!(check(&hello).is_err());
        hello["system"] = json!(wire::SYSTEM);
        hello["protocol"] = json!(1);
        assert!(check(&hello).is_err());
        hello["protocol"] = json!(2);
        hello["version"] = json!("driver-windows-v4");
        assert!(check(&hello).is_err());
    }

    // Windows: set PIDECK_CUA_TEST_WSL to the test distribution. No display or session bus.
    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    #[ignore = "requires Linux system Python (native or isolated WSL)"]
    fn linux_embedded_protocol() {
        use std::process::{Command, Stdio};
        #[cfg(windows)]
        let mut cmd = {
            let mut wsl = Command::new("wsl.exe");
            wsl.arg("-d")
                .arg(std::env::var_os("PIDECK_CUA_TEST_WSL").expect("test distribution"))
                .args([
                    "--cd",
                    "/",
                    "--exec",
                    "/usr/bin/env",
                    "-i",
                    "/usr/bin/python3",
                ]);
            wsl
        };
        #[cfg(target_os = "linux")]
        let mut cmd = {
            let mut python = Command::new("/usr/bin/python3");
            python.current_dir("/").env_clear();
            python
        };
        // -S makes the missing PyGObject case deterministic even on a full desktop.
        let child = cmd
            .args([
                "-S",
                "-I",
                "-B",
                "-u",
                "-c",
                include_str!("cua_driver/linux.py"),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut driver =
            Driver::connect_peer(Process(child), &|| false, ("linux", "linux-atspi-v1")).unwrap();
        let status = json!({"do":"status"});
        let expected = json!({"ready":false,"locked":false,"reason":"dependencies"});
        assert_eq!(driver.call(&status, &|| false).unwrap().0, expected);
        let error = driver.call(&json!({"do":"apps"}), &|| false).unwrap_err();
        assert!(error.contains("PyGObject"), "{error}");
        // After a refusal the same connection still handles a multi-frame request.
        let large = json!({"do":"status", "padding":"测试".repeat(12000)});
        assert_eq!(driver.call(&large, &|| false).unwrap().0, expected);
        assert_eq!(driver.call(&status, &|| true).unwrap_err(), STOPPED);
        assert_eq!(driver.call(&status, &|| false).unwrap_err(), CLOSED);
    }

    #[test]
    fn mac_status_never_assumes_unreported_access() {
        let mut v = json!({"locked":false,"permissions":[{"id":"accessibility","granted":true}]});
        assert_eq!(mac_permission(&v), Some("recording"));
        v["permissions"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"screenRecording","granted":true}));
        assert_eq!(mac_permission(&v), None);
        v["permissions"][0]["granted"] = json!(false);
        assert_eq!(mac_permission(&v), Some("accessibility"));
        v["locked"] = json!(true);
        assert_eq!(mac_permission(&v), Some("locked"));
    }

    #[test]
    fn request_splits_at_64k_even_inside_utf8() {
        let id = 0x12345678;
        let body = "中".repeat(21846);
        let mut bytes = Vec::new();
        wire::request(&mut bytes, id, body.as_bytes()).unwrap();
        let (a, b) = body.as_bytes().split_at(65536);
        assert_eq!(bytes, [frame(0x82, id, a), frame(2, id, b)].concat());
    }

    #[test]
    fn fragmented_png_and_answer_then_sanitized_failure() {
        let failure = json!({"code":"no_focus","message":"Private","focus":{"value":"Private"}});
        let bytes = [
            frame(0x85, 1, b"\x89PNG"),
            frame(5, 1, b"\r\n\x1a\n"),
            frame(0x83, 1, br#"{"screenshot":"#),
            frame(3, 1, br#"{"mimeType":"image/png"}}"#),
            frame(4, 2, failure.to_string().as_bytes()),
        ]
        .concat();
        let mut input = bytes.as_slice();
        let (value, image) = wire::receive(&mut input, 1).unwrap().unwrap();
        assert_eq!(value["screenshot"]["mimeType"], "image/png");
        assert_eq!(image.unwrap(), b"\x89PNG\r\n\x1a\n");
        let error = wire::receive(&mut input, 2).unwrap().unwrap_err();
        assert_eq!(error, "电脑操作驱动：焦点不在指定控件上，未发送按键");
        let offscreen = frame(4, 3, br#"{"code":"not_on_screen","message":"Private"}"#);
        let error = wire::receive(&mut offscreen.as_slice(), 3)
            .unwrap()
            .unwrap_err();
        assert_eq!(
            error,
            "电脑操作驱动：窗口不在屏幕上，请手动恢复并核对结果，不要重复操作"
        );
        let unknown = frame(4, 3, br#"{"code":"Private","message":"Private"}"#);
        let error = wire::receive(&mut unknown.as_slice(), 3)
            .unwrap()
            .unwrap_err();
        assert!(!error.contains("Private"));
        assert!(input.is_empty());
    }

    #[test]
    fn rejects_malformed_or_mismatched_replies() {
        for bytes in [
            vec![4, 0, 0, 0, 3, 1, 0, 0, 0],
            vec![1, 0, 16, 0, 3, 1, 0, 0, 0],
            frame(3, 2, b"{}"),
            frame(3, 1, b"{"),
            frame(0x83, 1, b"{"),
            [frame(0x83, 1, b"{"), frame(4, 1, b"}")].concat(),
            frame(3, 1, br#"{"mimeType":"image/png"}"#),
            frame(5, 1, b"not png"),
        ] {
            assert!(wire::receive(&mut bytes.as_slice(), 1).is_err());
        }
    }

    #[test]
    fn checks_aggregate_image_size_before_reading_more() {
        let part = frame(0x85, 1, &[0; 65536]);
        let mut bytes = part.repeat(64);
        bytes.extend(frame(5, 1, b"!"));
        let mut input = bytes.as_slice();
        assert_eq!(
            wire::receive(&mut input, 1).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(input, b"!");
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn settings_check_is_offline_and_install_never_overwrites_an_existing_driver() {
        let dir = std::env::temp_dir().join(format!("pideck-cua-{}", getrandom::u64().unwrap()));
        let request = |action| computer_driver(&dir, &json!({"action": action}));
        assert!(request("other").is_err());
        for action in ["status", "test"] {
            assert_eq!(
                request(action).unwrap(),
                json!({"version": wire::VERSION, "state": "missing"})
            );
        }
        assert!(!dir.exists());
        let folder = dir.join("computer-use").join(wire::VERSION);
        std::fs::create_dir_all(&folder).unwrap();
        let exe = folder.join(download::ASSET);
        let tmp = folder.join("download.part");
        std::fs::write(&tmp, b"offline").unwrap();
        native::publish(&tmp, &exe).unwrap();
        std::fs::write(&tmp, b"new").unwrap();
        assert_eq!(
            native::publish(&tmp, &exe).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        for action in ["status", "test", "install"] {
            assert_eq!(request(action).unwrap()["state"], "invalid");
        }
        assert_eq!(std::fs::read(&exe).unwrap(), b"offline");
        assert!(!dir.join("computer-use.enabled").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn cache_rejects_bad_digest() {
        let path = std::env::temp_dir().join(format!("pideck-{}.part", getrandom::u64().unwrap()));
        assert!(native::verified(&path).unwrap().is_none());
        std::fs::File::create_new(&path).unwrap();
        let checked = native::verified(&path);
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(download::MAX_BYTES + 1)
            .unwrap();
        let oversized = native::verified(&path);
        std::fs::remove_file(path).unwrap();
        assert_eq!(checked.unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert!(oversized.unwrap_err().to_string().contains("8 MiB"));
    }

    #[cfg(windows)]
    #[test]
    fn cancellation_and_timeout_discard_blocked_client() {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        for cancel in [true, false] {
            // 只等自己的 stdin，不运行脚本或启动孙进程。
            let child = Command::new(native::system_dir().unwrap().join("cmd.exe"))
                .args(["/d", "/q", "/c", "set /p unused="])
                .creation_flags(0x08000000)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let (requests, rx) = mpsc::channel();
            let (_tx, replies) = mpsc::channel();
            let mut driver = Driver(Some(Client {
                _process: Process(child),
                requests,
                replies,
            }));
            let ping = json!({"do":"ping"});
            if cancel {
                assert_eq!(
                    driver.call(&ping, &|| rx.try_recv().is_ok()).unwrap_err(),
                    STOPPED
                );
            } else {
                assert!(
                    driver
                        .wait(Duration::from_millis(5), &|| false)
                        .unwrap_err()
                        .contains("超时")
                );
            }
            assert!(driver.0.is_none());
            assert_eq!(driver.call(&ping, &|| false).unwrap_err(), CLOSED);
        }
    }
}
