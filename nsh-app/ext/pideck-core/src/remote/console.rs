//! Mobile shells never enter the desktop tab registry. Grants and sessions share the same lock.
use super::{
    ApiError, ApiResult,
    access::{now, secret},
};
use crate::{store::ProjectEntry, terminal};
use serde_json::{Value, json};
use std::{
    io::Write,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    time::Instant,
};

#[cfg(windows)]
use super::tailscale::guard::Guard;

#[cfg(unix)]
struct Guard(std::process::Child);
#[cfg(unix)]
impl Guard {
    fn attach(child: std::process::Child) -> Result<Self, String> {
        Ok(Self(child))
    }
    fn exited(&mut self) -> Result<bool, String> {
        self.0
            .try_wait()
            .map(|s| s.is_some())
            .map_err(|_| "无法获取终端状态".into())
    }
}
#[cfg(unix)]
impl Drop for Guard {
    fn drop(&mut self) {
        unsafe extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        // Only a live, unreaped leader owns this process group. Never target a recycled PID.
        if matches!(self.0.try_wait(), Ok(None)) {
            unsafe {
                kill(-(self.0.id() as i32), 9);
            }
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

struct Shell {
    owner: String,
    project: String,
    cwd: String,
    handle: String,
    label: String,
    expires: u64,
    touched: Instant,
    process: Guard,
    input: mpsc::SyncSender<String>,
    buffer: Arc<Mutex<terminal::Buffer>>,
    readers: Arc<AtomicUsize>,
    sequence: u64,
}
impl Shell {
    fn open(owner: &str, expires: u64, p: &ProjectEntry) -> ApiResult<Self> {
        let handle = secret()?;
        let failure = |_| ApiError(500, "无法启动电脑上的终端".into());
        let (label, (child, mut stdin, buffer, readers)) =
            terminal::remote_shell(Path::new(&p.path)).map_err(failure)?;
        let process = Guard::attach(child).map_err(failure)?;
        // Pipe writes can block behind a busy command. Never block logout, stop or revoke on stdin.
        let (input, rx) = mpsc::sync_channel::<String>(1);
        std::thread::Builder::new()
            .name("mobile-input".into())
            .spawn(move || {
                for line in rx {
                    if writeln!(stdin, "{line}")
                        .and_then(|_| stdin.flush())
                        .is_err()
                    {
                        break;
                    }
                }
            })
            .map_err(|_| ApiError(500, "终端输入不可用".into()))?;
        Ok(Self {
            owner: owner.into(),
            project: p.id.clone(),
            cwd: p.path.clone(),
            handle,
            label,
            expires,
            touched: Instant::now(),
            process,
            input,
            buffer,
            readers,
            sequence: 0,
        })
    }
    fn poll(&mut self, since: u64) -> ApiResult<Value> {
        let running = !self.process.exited().map_err(|_| ApiError::gone())?
            || self.readers.load(Ordering::Acquire) > 0;
        let (data, cursor, dropped) = self
            .buffer
            .lock()
            .map_err(|_| ApiError::gone())?
            .read(since);
        Ok(
            json!({"handle":self.handle,"shell":self.label,"running":running,"data":data,"cursor":cursor,"dropped":dropped,"sequence":self.sequence}),
        )
    }
}

#[derive(Default)]
pub(super) struct Consoles(Vec<Shell>);
impl Consoles {
    pub fn clear(&mut self) {
        self.0.clear();
    }
    pub fn revoke(&mut self, id: &str) {
        self.0.retain(|s| s.owner != id);
    }
    pub fn expire(&mut self) {
        let t = now();
        self.0
            .retain(|s| s.expires > t && s.touched.elapsed().as_secs() < 900);
    }
    pub fn run(
        &mut self,
        id: &str,
        expires: u64,
        p: &ProjectEntry,
        op: &str,
        body: &Value,
    ) -> ApiResult<Value> {
        self.expire();
        let index = self
            .0
            .iter()
            .position(|s| s.owner == id && s.project == p.id);
        if op == "termOpen" && index.is_none() {
            if self.0.len() >= 16 || self.0.iter().filter(|s| s.owner == id).count() >= 4 {
                return Err(ApiError(429, "终端已满，请先结束其他项目的终端".into()));
            }
            let mut shell = Shell::open(id, expires, p)?;
            let result = shell.poll(0)?;
            self.0.push(shell);
            return Ok(result);
        }
        let index = index.ok_or_else(ApiError::gone)?;
        let shell = &mut self.0[index];
        if shell.cwd != p.path {
            self.0.remove(index);
            return Err(ApiError::gone());
        }
        if op != "termOpen" && body["handle"] != shell.handle {
            return Err(ApiError::gone());
        }
        shell.touched = Instant::now();
        match op {
            "termOpen" => shell.poll(0),
            "termPoll" => shell.poll(body["since"].as_u64().unwrap_or(0)),
            "termClose" => {
                self.0.remove(index);
                Ok(json!({"ok":true}))
            }
            "termInput" => {
                let line = body["line"]
                    .as_str()
                    .filter(|s| s.len() <= 4096 && !s.chars().any(char::is_control))
                    .ok_or_else(ApiError::bad)?;
                if body["sequence"].as_u64() != Some(shell.sequence) {
                    return Err(ApiError(409, "终端输入已变化，请核对输出".into()));
                }
                if shell.process.exited().map_err(|_| ApiError::gone())? {
                    return Err(ApiError::gone());
                }
                shell
                    .input
                    .try_send(line.into())
                    .map_err(|_| ApiError(409, "终端未接收输入，请检查进程状态".into()))?;
                shell.sequence += 1;
                Ok(json!({"sequence":shell.sequence}))
            }
            _ => Err(ApiError::bad()),
        }
    }
}
