//! 直接调用本机 CLI。状态输出仅作限长 JSON 解析，错误只返回固定说明。

use super::{Cli, Foreground, INVALID, OFFLINE, guard};
use serde_json::Value;
use std::env;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

const MISSING: &str =
    "未找到 Tailscale 命令行工具。请安装 Tailscale 桌面客户端并启用 CLI，然后重启 PiDeck。";
const TIMEOUT: &str = "查询 Tailscale 超时，请检查客户端是否正在运行并已连接。";
const START_ERROR: &str = "无法运行 Tailscale，请检查命令行工具的安装和执行权限。";
const MAX_JSON: usize = 4 * 1024 * 1024;

pub(super) fn discover() -> Result<PathBuf, String> {
    let name = if cfg!(windows) {
        "tailscale.exe"
    } else {
        "tailscale"
    };
    let mut paths = Vec::new();
    #[cfg(windows)]
    for key in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Some(base) = env::var_os(key).map(PathBuf::from) {
            paths.push(base.join("Tailscale").join(name));
            paths.push(base.join("Tailscale IPN").join(name));
        }
    }
    #[cfg(target_os = "macos")]
    paths.extend([
        PathBuf::from("/usr/local/bin/tailscale"),
        PathBuf::from("/opt/homebrew/bin/tailscale"),
        PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale"),
    ]);
    #[cfg(target_os = "linux")]
    {
        for dir in ["/usr/bin", "/usr/local/bin", "/usr/sbin", "/snap/bin"] {
            paths.push(Path::new(dir).join(name));
        }
        if let Some(home) = env::var_os("HOME") {
            paths.push(PathBuf::from(home).join(".local/bin").join(name));
        }
    }
    if let Some(path) = env::var_os("PATH") {
        paths.extend(env::split_paths(&path).map(|dir| dir.join(name)));
    }
    paths
        .into_iter()
        .find(|path| executable(path))
        .ok_or_else(|| MISSING.into())
}

fn executable(path: &Path) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        return path
            .metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0);
    }
    #[cfg(windows)]
    true
}

fn command(path: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new(path);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env_clear();
    for key in [
        "PATH",
        "HOME",
        "USER",
        "TMPDIR",
        "TMP",
        "TEMP",
        "SystemRoot",
        "LOCALAPPDATA",
        "APPDATA",
        "USERPROFILE",
        "XDG_RUNTIME_DIR",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    // 从 Finder/Dock 启动时可能没有 TERM，macOS 合并版客户端据此区分 CLI 和 GUI。
    let term = env::var_os("TERM")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "xterm-256color".into());
    cmd.env("TERM", term);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

/// 边运行边读取，避免大 tailnet 状态填满管道；不阻塞等待继承了管道的孙进程退出。
fn capture(
    stream: impl Read + Send + 'static,
    limit: usize,
) -> io::Result<Receiver<io::Result<Vec<u8>>>> {
    let (tx, rx) = mpsc::channel();
    thread::Builder::new().spawn(move || {
        let mut bytes = Vec::new();
        let result = stream.take(limit as u64 + 1).read_to_end(&mut bytes);
        let _ = tx.send(result.map(|_| bytes));
    })?;
    Ok(rx)
}

fn query(mut cmd: Command, timeout: Duration, failure: &str) -> Result<Value, String> {
    if timeout.is_zero() {
        return Err(TIMEOUT.into());
    }
    let deadline = Instant::now() + timeout;
    let mut child = cmd
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| START_ERROR)?;
    let result = (|| {
        let output = capture(child.stdout.take().ok_or(failure)?, MAX_JSON).map_err(|_| failure)?;
        let bytes = output
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| TIMEOUT)?
            .map_err(|_| failure)?;
        if bytes.len() > MAX_JSON {
            return Err(INVALID.into());
        }
        loop {
            if let Some(status) = child.try_wait().map_err(|_| failure)? {
                if !status.success() {
                    return Err(failure.into());
                }
                return serde_json::from_slice(&bytes).map_err(|_| INVALID.into());
            }
            if Instant::now() >= deadline {
                return Err(TIMEOUT.into());
            }
            thread::sleep(Duration::from_millis(10));
        }
    })();
    if result.is_err() {
        guard::stop(&mut child);
    }
    result
}

impl Cli for PathBuf {
    fn query(&self, args: &[&str], timeout: Duration) -> Result<Value, String> {
        let failure = if args.first() == Some(&"status") {
            OFFLINE
        } else {
            INVALID
        };
        query(command(self, args), timeout, failure)
    }

    fn launch(&self, args: &[&str]) -> Result<Box<dyn Foreground>, String> {
        let child = command(self, args).spawn().map_err(|_| START_ERROR)?;
        Ok(Box::new(guard::Guard::attach(child)?))
    }
}

impl Foreground for guard::Guard {
    fn exited(&mut self) -> Result<bool, String> {
        guard::Guard::exited(self)
    }
}

#[cfg(test)]
#[test]
fn simulated_cli_lifecycle() {
    const ROLE: &str = "PIDECK_TEST_TAILSCALE_ROLE";
    // 只启动本测试二进制的单个用例，不查找本机安装、不访问网络。
    let mock = |role: &str| {
        let module = module_path!().split_once("::").unwrap().1;
        let test = format!("{module}::simulated_cli_lifecycle");
        let mut cmd = command(
            &env::current_exe().unwrap(),
            &["--exact", &test, "--nocapture"],
        );
        cmd.env(ROLE, role);
        cmd
    };
    match env::var(ROLE).as_deref() {
        Ok("blocked") => {
            thread::sleep(Duration::from_secs(6));
            return;
        }
        Ok("bad-json") => {
            println!("private-test-auth-link");
            return;
        }
        Ok("host") => {
            let child = mock("blocked").stdout(Stdio::inherit()).spawn().unwrap();
            let mut guard = guard::Guard::attach(child).unwrap();
            assert!(!guard.exited().unwrap());
            println!("guard-attached");
            // 模拟宿主直接退出，没有机会执行局部变量的 Drop。
            std::process::exit(0);
        }
        _ => {}
    }
    assert_eq!(
        query(mock("bad-json"), Duration::from_secs(3), OFFLINE).unwrap_err(),
        INVALID
    );
    assert_eq!(
        query(mock("blocked"), Duration::from_millis(100), OFFLINE).unwrap_err(),
        TIMEOUT
    );
    // 孙进程继承管道写端；只有它也被回收，读端才会在超时前收到 EOF。
    let mut host = mock("host").stdout(Stdio::piped()).spawn().unwrap();
    let rx = capture(host.stdout.take().unwrap(), 4096).unwrap();
    let output = rx.recv_timeout(Duration::from_secs(3)).unwrap().unwrap();
    assert!(host.wait().unwrap().success());
    assert!(String::from_utf8_lossy(&output).contains("guard-attached"));
}
