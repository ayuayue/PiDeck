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
// 外层错误表示连接不可复用；内层错误是驱动的完整 failure JSON。
type Reply = io::Result<Result<Answer, String>>;

struct Client {
    _process: Process,
    requests: Sender<Vec<u8>>,
    replies: Receiver<Reply>,
}

pub(super) struct Driver(Option<Client>);

#[cfg(not(windows))]
pub(super) fn start(_: &Path, _: &dyn Fn() -> bool) -> Result<Driver, String> {
    Err("电脑操作目前仅支持 Windows".into())
}

#[cfg(windows)]
pub(super) fn start(state_dir: &Path, stopped: &dyn Fn() -> bool) -> Result<Driver, String> {
    if stopped() {
        return Err(STOPPED.into());
    }
    // 单测绝不能下载驱动或访问真实桌面。仍通过完整的协议 2 管道通信。
    #[cfg(test)]
    let process = {
        use std::process::{Command, Stdio};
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
    #[cfg(not(test))]
    let process = windows::launch(state_dir, stopped).map_err(|e| e.to_string())?;
    Driver::connect(process, stopped)
}

impl Driver {
    #[cfg(windows)]
    fn connect(mut process: Process, stopped: &dyn Fn() -> bool) -> Result<Self, String> {
        let mut input = process.0.stdin.take().ok_or(CLOSED)?;
        let mut output = process.0.stdout.take().ok_or(CLOSED)?;
        let (requests, rx) = mpsc::channel::<Vec<u8>>();
        let (tx, replies) = mpsc::channel();
        // 写满 stdin 也会阻塞。两端均交给工作线程，调用线程始终能取消并 kill + wait。
        std::thread::Builder::new()
            .spawn(move || {
                let mut id = 0u32;
                let mut reply = wire::receive(&mut output, id);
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
            .map_err(|e| e.to_string())?;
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

#[cfg(any(windows, test))]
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
    pub(super) const VERSION: &str = "driver-windows-v3";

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
            HELLO => {
                if value["protocol"] != 2
                    || value["system"] != "windows"
                    || value["version"] != VERSION
                {
                    return Err(invalid());
                }
            }
            FAILURE if value["code"].is_string() && value["message"].is_string() => {
                return Ok(Err(value.to_string()));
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

#[cfg(windows)]
#[cfg_attr(test, allow(dead_code))] // 单测替换下载和启动路径，仅直接测试文件校验。
mod windows {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::fs::{self, File};
    use std::io::Read;
    use std::os::windows::{fs::OpenOptionsExt, process::CommandExt};
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    // badlogic/pi-roam-computer-use 的 driver.json；不从网络读取版本或摘要。
    const RELEASES: &str = "https://github.com/badlogic/pi-roam-computer-use/releases/download";
    const ASSET: &str = "computer-use-driver-windows.exe";
    const SHA256: &str = "04ecd2e46af23dbd26e74e1f71f446eab932858c3a2153de890087b8d070e273";
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    const FILE_SHARE_READ: u32 = 1;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x00200000;

    pub(super) fn verified(path: &Path) -> io::Result<Option<File>> {
        // 不跟随文件链接；校验到 CreateProcess 期间不共享写入和删除。
        let mut file = match File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
        {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let meta = file.metadata()?;
        if !meta.is_file() || meta.len() > 8 << 20 {
            return Ok(None);
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        file.read_to_end(&mut bytes)?;
        let digest: String = Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        Ok((digest == SHA256).then_some(file))
    }

    pub(super) fn system_dir() -> io::Result<PathBuf> {
        let system = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .ok_or_else(|| io::Error::other("找不到 Windows 系统目录"))?
            .join("System32");
        Ok(system)
    }

    fn download(output: File, stopped: &dyn Fn() -> bool) -> io::Result<()> {
        let system = system_dir()?;
        let mut curl = Process(
            Command::new(system.join("curl.exe"))
                .current_dir(&system)
                .creation_flags(CREATE_NO_WINDOW)
                .args([
                    "-q",
                    "-fsSL",
                    "--proto",
                    "=https",
                    "--connect-timeout",
                    "15",
                    "--max-time",
                    "90",
                    "--max-filesize",
                    "8388608",
                ])
                .arg(format!("{RELEASES}/{}/{ASSET}", wire::VERSION))
                .stdin(Stdio::null())
                .stdout(output)
                .stderr(Stdio::null())
                .spawn()?,
        );
        let deadline = Instant::now() + Duration::from_secs(95);
        loop {
            if stopped() {
                return Err(io::Error::other(STOPPED));
            }
            if Instant::now() >= deadline {
                return Err(io::Error::other("电脑操作驱动下载超时"));
            }
            if let Some(status) = curl.0.try_wait()? {
                if !status.success() {
                    return Err(io::Error::other(format!(
                        "电脑操作驱动下载失败（curl {status}）"
                    )));
                }
                return Ok(());
            }
            std::thread::sleep(POLL);
        }
    }

    pub(super) fn launch(state_dir: &Path, stopped: &dyn Fn() -> bool) -> io::Result<Process> {
        let dir = state_dir.join("computer-use").join(wire::VERSION);
        fs::create_dir_all(&dir)?;
        let dir = dir.canonicalize()?;
        let exe = dir.join(ASSET);
        let mismatch = || io::Error::other("电脑操作驱动 SHA-256 校验失败");
        let _verified = match verified(&exe)? {
            Some(file) => file,
            None => {
                let tmp = dir.join(format!(
                    "{:016x}.part",
                    getrandom::u64().map_err(io::Error::other)?
                ));
                let output = File::create_new(&tmp)?;
                let installed = download(output, stopped).and_then(|()| {
                    drop(verified(&tmp)?.ok_or_else(mismatch)?);
                    fs::rename(&tmp, &exe)
                });
                if let Err(e) = installed {
                    let _ = fs::remove_file(&tmp);
                    return Err(e);
                }
                verified(&exe)?.ok_or_else(mismatch)?
            }
        };
        if stopped() {
            return Err(io::Error::other(STOPPED));
        }
        Command::new(exe)
            .current_dir(dir)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map(Process)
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
        let mut hello = json!({"protocol":2,"version":"driver-windows-v3","system":"windows"});
        let check =
            |v: &Value| wire::receive(&mut frame(1, 0, v.to_string().as_bytes()).as_slice(), 0);
        assert_eq!(check(&hello).unwrap().unwrap(), (hello.clone(), None));
        hello["protocol"] = json!(1);
        assert!(check(&hello).is_err());
        hello["protocol"] = json!(2);
        hello["version"] = json!("driver-windows-v4");
        assert!(check(&hello).is_err());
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
    fn fragmented_png_and_answer_then_structured_failure() {
        let failure = json!({"code":"stopped","message":"取消","typed":3});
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
        assert_eq!(serde_json::from_str::<Value>(&error).unwrap(), failure);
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

    #[cfg(windows)]
    #[test]
    fn cache_rejects_bad_digest() {
        let path = std::env::temp_dir().join(format!("pideck-{}.part", getrandom::u64().unwrap()));
        std::fs::File::create_new(&path).unwrap();
        let checked = windows::verified(&path);
        std::fs::remove_file(path).unwrap();
        assert!(checked.unwrap().is_none());
    }

    #[cfg(windows)]
    #[test]
    fn cancellation_and_timeout_discard_blocked_client() {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        for cancel in [true, false] {
            // 只等自己的 stdin，不运行脚本或启动孙进程。
            let child = Command::new(windows::system_dir().unwrap().join("cmd.exe"))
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
