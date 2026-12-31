//! 固定版本的 HTTPS 下载；代理凭据和 curl 原始诊断都不能进进度或模型回复。
use super::{POLL, Process, STOPPED};
use std::fs::File;
use std::io::Seek;
use std::time::{Duration, Instant};

const RELEASES: &str = "https://github.com/badlogic/pi-roam-computer-use/releases/download";
#[cfg(target_os = "macos")]
pub(super) const ASSET: &str = "computer-use-driver-macos";
#[cfg(not(target_os = "macos"))]
pub(super) const ASSET: &str = "computer-use-driver-windows.exe";
pub(super) const MAX_BYTES: u64 = 8 << 20;
const ATTEMPTS: usize = 3;
const TIMEOUT: &str = "驱动下载超时，请检查网络或 HTTPS_PROXY";
const WRITE_ERROR: &str = "驱动写入失败，请检查磁盘空间和权限";
const TOO_LARGE: &str = "驱动下载超过 8 MiB，已中止";

#[cfg(any(windows, target_os = "macos"))]
pub(super) fn run(
    output: File,
    stopped: &dyn Fn() -> bool,
    progress: &dyn Fn(String),
) -> Result<(), String> {
    use super::wire;
    use std::process::{Command, Stdio};

    #[cfg(windows)]
    let mut curl = {
        use std::os::windows::process::CommandExt;
        let system = super::native::system_dir().map_err(|e| e.to_string())?;
        let mut cmd = Command::new(system.join("curl.exe"));
        cmd.current_dir(system)
            .creation_flags(super::native::CREATE_NO_WINDOW);
        cmd
    };
    #[cfg(target_os = "macos")]
    let mut curl = Command::new("/usr/bin/curl");
    curl.args([
        "-q",
        "-fsSL",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--connect-timeout",
        "15",
        "--max-time",
        "90",
        "--max-filesize",
    ])
    .arg(MAX_BYTES.to_string())
    .arg(format!("{RELEASES}/{}/{ASSET}", wire::VERSION))
    .stdin(Stdio::null())
    .stderr(Stdio::null());
    // 只改子进程环境，保留 curl 对 NO_PROXY（含重定向目标）的原生处理。
    crate::network::apply(&mut curl, "app", false)?;
    transfer(output, stopped, progress, |file| {
        curl.stdout(file)
            .spawn()
            .map(Process)
            .map_err(|_| "无法启动系统 curl，请检查系统组件")
    })
}

fn check(stopped: &dyn Fn() -> bool, deadline: Instant) -> Result<(), &'static str> {
    if stopped() {
        Err(STOPPED)
    } else if Instant::now() >= deadline {
        Err(TIMEOUT)
    } else {
        Ok(())
    }
}

fn failure(code: i32) -> &'static str {
    match code {
        5 | 97 => "代理连接失败，请检查 HTTPS_PROXY",
        6 => "无法解析下载地址，请检查 DNS 或代理",
        22 => "下载请求被拒绝，请检查 GitHub 访问权限或代理",
        23 => WRITE_ERROR,
        28 => TIMEOUT,
        35 | 60 | 77 => "驱动下载安全连接失败，请检查系统证书或代理",
        63 => TOO_LARGE,
        _ => "驱动下载失败，请检查网络或 HTTPS_PROXY",
    }
}

fn transfer(
    mut output: File,
    stopped: &dyn Fn() -> bool,
    progress: &dyn Fn(String),
    mut spawn: impl FnMut(File) -> Result<Process, &'static str>,
) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(95);
    for attempt in 1..=ATTEMPTS {
        check(stopped, deadline)?;
        if attempt > 1 {
            progress(format!("正在重试下载驱动 · {attempt}/{ATTEMPTS}"));
            let retry = Instant::now() + Duration::from_millis(500 * (attempt as u64 - 1));
            while Instant::now() < retry {
                check(stopped, deadline)?;
                std::thread::sleep(POLL);
            }
            // stdout 是共享文件句柄；前一个 curl 已回收，必须同时截断和复位偏移。
            output
                .set_len(0)
                .and_then(|_| output.rewind())
                .map_err(|_| WRITE_ERROR)?;
        }
        progress("正在下载驱动".into());
        check(stopped, deadline)?;
        let mut curl = spawn(output.try_clone().map_err(|_| WRITE_ERROR)?)?;
        let mut shown = 0;
        let mut next_update = Instant::now();
        let code = loop {
            check(stopped, deadline)?;
            let status = curl
                .0
                .try_wait()
                .map_err(|_| "无法读取驱动下载状态，请重试")?;
            let size = output.metadata().map_err(|_| WRITE_ERROR)?.len();
            if size > MAX_BYTES {
                return Err(TOO_LARGE.into());
            }
            let kb = size.div_ceil(1024);
            if kb > shown && (status.is_some() || Instant::now() >= next_update) {
                progress(format!("正在下载驱动 · {kb} KB"));
                shown = kb;
                next_update = Instant::now() + Duration::from_millis(250);
            }
            if let Some(status) = status {
                check(stopped, deadline)?;
                if status.success() {
                    return Ok(());
                }
                break status.code().unwrap_or(-1);
            }
            std::thread::sleep(POLL);
        };
        if attempt == ATTEMPTS
            || !matches!(
                code,
                5 | 6 | 7 | 16 | 18 | 22 | 28 | 35 | 52 | 55 | 56 | 92 | 97
            )
        {
            return Err(format!("{}（curl {code}）", failure(code)));
        }
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn retries_reset_partial_file_and_can_be_cancelled() {
        use super::super::native::{CREATE_NO_WINDOW, system_dir};
        use std::cell::{Cell, RefCell};
        use std::io::Write;
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        // 只模拟写入和退出码，不调用 curl、系统代理或下载地址。
        for cancel in [true, false] {
            let path =
                std::env::temp_dir().join(format!("pideck-{}.part", getrandom::u64().unwrap()));
            let stopped = Cell::new(false);
            let events = RefCell::new(Vec::new());
            let mut attempts = 0;
            let result = transfer(
                File::create_new(&path).unwrap(),
                &|| stopped.get(),
                &|msg| {
                    stopped.set(cancel && msg.contains("重试"));
                    events.borrow_mut().push(msg);
                },
                |mut file| {
                    attempts += 1;
                    let exit = if attempts == 1 {
                        file.write_all(&[1; 120 * 1024]).unwrap();
                        "exit /b 7"
                    } else {
                        file.write_all(b"ok").unwrap();
                        "exit /b 0"
                    };
                    Ok(Process(
                        Command::new(system_dir().unwrap().join("cmd.exe"))
                            .args(["/d", "/q", "/c", exit])
                            .creation_flags(CREATE_NO_WINDOW)
                            .spawn()
                            .unwrap(),
                    ))
                },
            );
            let bytes = std::fs::read(&path).unwrap();
            std::fs::remove_file(path).unwrap();
            assert!(events.borrow().iter().any(|s| s == "正在下载驱动 · 120 KB"));
            if cancel {
                assert_eq!(result.unwrap_err(), STOPPED);
                assert_eq!(attempts, 1);
            } else {
                result.unwrap();
                assert_eq!(attempts, 2);
                assert_eq!(bytes, b"ok");
            }
        }
    }

    #[test]
    fn download_startup_failure_keeps_the_usable_diagnostic_prefix() {
        let failure = "无法创建驱动临时文件，请检查目录写入权限";
        let wrapped = format!("电脑操作驱动：{failure}");
        assert!(wrapped.starts_with("电脑操作驱动"));
        assert!(wrapped.contains(failure));
        assert!(!format!("{STOPPED}").starts_with("电脑操作驱动"));
    }

    #[test]
    fn cancellation_takes_precedence_over_timeout() {
        assert_eq!(check(&|| true, Instant::now()), Err(STOPPED));
        assert_eq!(check(&|| false, Instant::now()), Err(TIMEOUT));
    }
}
