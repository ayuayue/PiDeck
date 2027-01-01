//! 内置终端：按项目启动本地 shell 进程，逐行输入命令并轮询增量输出。
//!
//! 采用系统 shell 的标准输入/输出管道实现（非完整 PTY）：支持命令历史、
//! 多标签、持续 shell 状态（`cd` / 变量）、停止与重启；不依赖额外原生库。

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

const MAX_OUTPUT_CHARS: usize = 180_000;
const READ_CHUNK: usize = 8192;

#[derive(Default)]
pub(crate) struct Buffer {
    chunks: VecDeque<(u64, String)>,
    next_seq: u64,
    chars: usize,
}

impl Buffer {
    fn push(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let seq = self.next_seq;
        self.next_seq += 1;
        self.chars += text.chars().count();
        self.chunks.push_back((seq, text.to_owned()));
        while self.chars > MAX_OUTPUT_CHARS && self.chunks.len() > 1 {
            if let Some((_, old)) = self.chunks.pop_front() {
                self.chars = self.chars.saturating_sub(old.chars().count());
            }
        }
    }

    pub(crate) fn read(&self, since: u64) -> (String, u64, bool) {
        let first = self
            .chunks
            .front()
            .map(|(seq, _)| *seq)
            .unwrap_or(self.next_seq);
        let dropped = since < first || since > self.next_seq;
        let mut out = String::new();
        for (seq, text) in &self.chunks {
            if *seq >= since || dropped {
                out.push_str(text);
            }
        }
        (out, self.next_seq, dropped)
    }

    fn reset(&mut self) {
        self.chunks.clear();
        self.next_seq = 0;
        self.chars = 0;
    }
}

struct Session {
    id: String,
    project_id: String,
    title: String,
    shell_id: String,
    shell_label: String,
    cwd: String,
    running: bool,
    exit_code: Option<i32>,
    footer_pushed: bool,
    started_at: u64,
    stdin: Option<Arc<Mutex<ChildStdin>>>,
    child: Option<Child>,
    readers: Arc<AtomicUsize>,
    buffer: Arc<Mutex<Buffer>>,
}

fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn counters() -> &'static Mutex<HashMap<String, u64>> {
    static COUNTERS: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    COUNTERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn next_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    format!(
        "term-{}-{}-{}",
        std::process::id(),
        now,
        SEQ.fetch_add(1, Ordering::SeqCst)
    )
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn on_path(name: &str) -> bool {
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            if dir.join(name).is_file() {
                return true;
            }
        }
    }
    false
}

#[cfg(windows)]
fn on_windows_path(name: &str) -> bool {
    on_path(name)
        || on_path(&format!("{name}.exe"))
        || on_path(&format!("{name}.cmd"))
        || on_path(&format!("{name}.bat"))
}

#[cfg(not(windows))]
fn on_windows_path(_name: &str) -> bool {
    false
}

struct ShellSpec {
    id: String,
    label: String,
    program: String,
    args: Vec<String>,
}

fn shell_specs() -> Vec<(String, String, bool)> {
    #[cfg(windows)]
    {
        let pwsh = on_windows_path("pwsh");
        let powershell = on_windows_path("powershell");
        vec![
            ("pwsh".to_owned(), "PowerShell 7".to_owned(), pwsh),
            (
                "powershell".to_owned(),
                "Windows PowerShell".to_owned(),
                powershell,
            ),
            ("cmd".to_owned(), "命令提示符".to_owned(), true),
        ]
    }
    #[cfg(not(windows))]
    {
        vec![
            (
                "bash".to_owned(),
                "bash".to_owned(),
                Path::new("/bin/bash").is_file() || on_path("bash"),
            ),
            (
                "zsh".to_owned(),
                "zsh".to_owned(),
                Path::new("/bin/zsh").is_file() || on_path("zsh"),
            ),
            (
                "sh".to_owned(),
                "sh".to_owned(),
                Path::new("/bin/sh").is_file() || on_path("sh"),
            ),
        ]
    }
}

fn default_shell_id() -> String {
    #[cfg(windows)]
    {
        if on_windows_path("pwsh") {
            return "pwsh".to_owned();
        }
        if on_windows_path("powershell") {
            return "powershell".to_owned();
        }
        "cmd".to_owned()
    }
    #[cfg(not(windows))]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            let tail = Path::new(shell.trim())
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("")
                .to_lowercase();
            if matches!(tail.as_str(), "bash" | "zsh" | "sh") {
                return tail;
            }
        }
        for candidate in ["bash", "zsh", "sh"] {
            if Path::new(&format!("/bin/{candidate}")).is_file() || on_path(candidate) {
                return candidate.to_owned();
            }
        }
        "sh".to_owned()
    }
}

fn resolve_shell(preferred: Option<&str>) -> Result<ShellSpec, String> {
    let requested = preferred
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_lowercase)
        .unwrap_or_else(default_shell_id);
    let available = shell_specs();
    let Some((id, label, ok)) = available
        .iter()
        .find(|(id, _, _)| *id == requested)
        .cloned()
    else {
        return Err(format!("不支持的终端类型：{requested}"));
    };
    if !ok {
        return Err(format!("{label} 不可用，请检查是否已安装并加入 PATH"));
    }
    #[cfg(windows)]
    {
        let (program, args) = match id.as_str() {
            "pwsh" => (
                "pwsh".to_owned(),
                vec![
                    "-NoLogo".to_owned(),
                    "-NoProfile".to_owned(),
                    "-NonInteractive".to_owned(),
                    "-Command".to_owned(),
                    "-".to_owned(),
                ],
            ),
            "powershell" => (
                "powershell.exe".to_owned(),
                vec![
                    "-NoLogo".to_owned(),
                    "-NoProfile".to_owned(),
                    "-NonInteractive".to_owned(),
                    "-ExecutionPolicy".to_owned(),
                    "Bypass".to_owned(),
                    "-Command".to_owned(),
                    "-".to_owned(),
                ],
            ),
            _ => {
                let program = std::env::var("COMSPEC")
                    .ok()
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(|| "cmd.exe".to_owned());
                (
                    program,
                    vec!["/Q".to_owned(), "/D".to_owned(), "/K".to_owned()],
                )
            }
        };
        return Ok(ShellSpec {
            id,
            label,
            program,
            args,
        });
    }
    #[cfg(not(windows))]
    {
        let (program, args): (String, Vec<String>) = match id.as_str() {
            "bash" => (
                "bash".to_owned(),
                vec!["--noprofile".to_owned(), "--norc".to_owned()],
            ),
            "zsh" => ("zsh".to_owned(), vec!["-f".to_owned()]),
            _ => ("sh".to_owned(), vec![]),
        };
        Ok(ShellSpec {
            id,
            label,
            program,
            args,
        })
    }
}

/// 去掉 ANSI 控制序列，并把裸 `\r` 转成换行，便于在纯文本终端视图渲染。
fn clean_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\u{1b}' => match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\u{7}' {
                            break;
                        }
                        if next == '\u{1b}' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            },
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push('\n');
            }
            '\u{8}' => {}
            other => out.push(other),
        }
    }
    out
}

fn push_bytes(buffer: &Arc<Mutex<Buffer>>, pending: &mut Vec<u8>, bytes: &[u8]) {
    pending.extend_from_slice(bytes);
    match std::str::from_utf8(pending) {
        Ok(text) => {
            let cleaned = clean_text(text);
            if let Ok(mut guard) = buffer.lock() {
                guard.push(&cleaned);
            }
            pending.clear();
        }
        Err(err) => {
            let valid = err.valid_up_to();
            if valid > 0 {
                if let Ok(text) = std::str::from_utf8(&pending[..valid]) {
                    let cleaned = clean_text(text);
                    if let Ok(mut guard) = buffer.lock() {
                        guard.push(&cleaned);
                    }
                }
            }
            if err.error_len().is_some() {
                // 非法字节序列：用替换字符兜底并丢弃无法解码的部分。
                let tail = String::from_utf8_lossy(&pending[valid..]).into_owned();
                let cleaned = clean_text(&tail);
                if let Ok(mut guard) = buffer.lock() {
                    guard.push(&cleaned);
                }
                pending.clear();
            } else {
                // 末尾是不完整的多字节字符，留到下一次读取拼接。
                let rest = pending[valid..].to_vec();
                pending.clear();
                pending.extend_from_slice(&rest);
            }
        }
    }
}

fn spawn_reader<R: Read + Send + 'static>(
    mut reader: R,
    buffer: Arc<Mutex<Buffer>>,
    readers: Arc<AtomicUsize>,
) {
    std::thread::spawn(move || {
        let mut buf = vec![0u8; READ_CHUNK];
        let mut pending: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => push_bytes(&buffer, &mut pending, &buf[..n]),
                Err(_) => break,
            }
        }
        if !pending.is_empty() {
            let tail = String::from_utf8_lossy(&pending).into_owned();
            let cleaned = clean_text(&tail);
            if let Ok(mut guard) = buffer.lock() {
                guard.push(&cleaned);
            }
        }
        readers.fetch_sub(1, Ordering::SeqCst);
    });
}

type ShellPipes = (Child, ChildStdin, Arc<Mutex<Buffer>>, Arc<AtomicUsize>);

pub(crate) fn remote_shell(cwd: &Path) -> Result<(String, ShellPipes), String> {
    let spec = resolve_shell(None)?;
    let pipes = spawn_shell(&spec, cwd, true)?;
    Ok((spec.label, pipes))
}

fn spawn_shell(spec: &ShellSpec, cwd: &Path, remote: bool) -> Result<ShellPipes, String> {
    let mut command = Command::new(&spec.program);
    // Keep the local PowerShell execution policy for mobile sessions.
    command
        .args(spec.args.iter().filter(|arg| {
            !(remote
                && spec.id == "powershell"
                && matches!(arg.as_str(), "-ExecutionPolicy" | "Bypass"))
        }))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    if remote {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("启动 {} 失败：{e}", spec.label))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法连接终端标准输入".to_owned())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法连接终端标准输出".to_owned())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "无法连接终端标准错误".to_owned())?;
    let buffer = Arc::new(Mutex::new(Buffer::default()));
    let readers = Arc::new(AtomicUsize::new(2));
    spawn_reader(stdout, buffer.clone(), readers.clone());
    spawn_reader(stderr, buffer.clone(), readers.clone());
    Ok((child, stdin, buffer, readers))
}

fn tab_json(session: &Session) -> Value {
    json!({
        "id": session.id,
        "projectId": session.project_id,
        "title": session.title,
        "shell": session.shell_id,
        "shellLabel": session.shell_label,
        "cwd": session.cwd,
        "running": session.running,
        "exitCode": session.exit_code,
        "startedAt": session.started_at,
    })
}

fn next_title(project_id: &str, map: &HashMap<String, Session>) -> String {
    let mut guard = counters().lock().unwrap_or_else(|e| e.into_inner());
    let seq = guard.entry(project_id.to_owned()).or_insert(0);
    // 若旧会话已全部关闭，重新从 1 开始计数；否则递增。
    if map.values().all(|session| session.project_id != project_id) && *seq > 0 {
        *seq = 0;
    }
    *seq += 1;
    format!("终端 {}", *seq)
}

pub fn shells() -> Value {
    let default = default_shell_id();
    let items: Vec<Value> = shell_specs()
        .into_iter()
        .map(|(id, label, available)| {
            json!({
                "id": id,
                "label": label,
                "available": available,
                "default": id == default,
            })
        })
        .collect();
    json!({ "shells": items, "default": default })
}

pub fn list(project_id: &str) -> Value {
    let guard = sessions().lock().unwrap_or_else(|e| e.into_inner());
    let mut tabs: Vec<&Session> = guard
        .values()
        .filter(|session| session.project_id == project_id)
        .collect();
    tabs.sort_by_key(|session| session.started_at);
    json!({ "tabs": tabs.into_iter().map(tab_json).collect::<Vec<_>>() })
}

pub fn create(project_id: &str, cwd: &Path, shell: Option<&str>) -> Result<Value, String> {
    if !cwd.is_dir() {
        return Err(format!("项目目录不存在：{}", cwd.display()));
    }
    let cwd_string = cwd.to_string_lossy().to_string();
    let spec = resolve_shell(shell)?;
    let (child, stdin, buffer, readers) = spawn_shell(&spec, cwd, false)?;
    let mut map = sessions().lock().unwrap_or_else(|e| e.into_inner());
    let title = next_title(project_id, &map);
    let id = next_id();
    let session = Session {
        id: id.clone(),
        project_id: project_id.to_owned(),
        title,
        shell_id: spec.id,
        shell_label: spec.label,
        cwd: cwd_string,
        running: true,
        exit_code: None,
        footer_pushed: false,
        started_at: now_ms(),
        stdin: Some(Arc::new(Mutex::new(stdin))),
        child: Some(child),
        readers,
        buffer,
    };
    let tab = tab_json(&session);
    map.insert(id, session);
    Ok(json!({ "tab": tab, "cursor": 0 }))
}

fn refresh_exit(session: &mut Session) {
    if session.exit_code.is_none() {
        if let Some(child) = session.child.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    session.exit_code = status.code();
                }
                Ok(None) => {}
                Err(_) => {
                    session.exit_code = Some(-1);
                }
            }
        }
    }
    if session.exit_code.is_some() && session.readers.load(Ordering::SeqCst) == 0 {
        if session.running {
            session.running = false;
        }
        if !session.footer_pushed {
            session.footer_pushed = true;
            let code = session.exit_code.unwrap_or(-1);
            if let Ok(mut buffer) = session.buffer.lock() {
                buffer.push(&format!("\n[进程已退出，代码 {code}]\n"));
            }
        }
    }
}

pub fn poll(id: &str, since: u64) -> Result<Value, String> {
    let mut map = sessions().lock().unwrap_or_else(|e| e.into_inner());
    let Some(session) = map.get_mut(id) else {
        return Err("终端不存在或已关闭".to_owned());
    };
    refresh_exit(session);
    let (data, cursor, dropped) = session
        .buffer
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .read(since);
    Ok(json!({
        "id": session.id,
        "cursor": cursor,
        "data": data,
        "running": session.running,
        "exitCode": session.exit_code,
        "dropped": dropped,
    }))
}

pub fn input(id: &str, data: &str) -> Result<Value, String> {
    let mut map = sessions().lock().unwrap_or_else(|e| e.into_inner());
    let Some(session) = map.get_mut(id) else {
        return Err("终端不存在或已关闭".to_owned());
    };
    refresh_exit(session);
    if !session.running {
        return Err("终端进程已退出，请重启终端".to_owned());
    }
    let Some(stdin) = session.stdin.as_ref() else {
        return Err("终端标准输入不可用".to_owned());
    };
    let mut text = data.to_owned();
    if !text.ends_with('\n') {
        text.push('\n');
    }
    let write_result = {
        let mut guard = stdin.lock().unwrap_or_else(|e| e.into_inner());
        guard.write_all(text.as_bytes()).and_then(|_| guard.flush())
    };
    if let Err(err) = write_result {
        // 进程可能刚好退出；交由下一次 poll 报告退出码。
        refresh_exit(session);
        return Err(format!("写入终端失败：{err}"));
    }
    Ok(json!({ "ok": true }))
}

fn terminate(session: &mut Session) {
    if let Some(child) = session.child.as_mut() {
        let _ = child.kill();
        let status = child.wait().ok();
        if session.exit_code.is_none() {
            session.exit_code = status.and_then(|value| value.code()).or(Some(-1));
        }
    }
    session.running = false;
    if !session.footer_pushed {
        session.footer_pushed = true;
        let code = session.exit_code.unwrap_or(-1);
        if let Ok(mut buffer) = session.buffer.lock() {
            buffer.push(&format!("\n[进程已退出，代码 {code}]\n"));
        }
    }
}

pub fn stop(id: &str) -> Result<Value, String> {
    let mut map = sessions().lock().unwrap_or_else(|e| e.into_inner());
    let Some(session) = map.get_mut(id) else {
        return Err("终端不存在或已关闭".to_owned());
    };
    refresh_exit(session);
    if session.running {
        terminate(session);
    }
    let tab = tab_json(session);
    Ok(json!({ "ok": true, "tab": tab }))
}

pub fn close(id: &str) -> Result<Value, String> {
    let removed = sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(id);
    if let Some(mut session) = removed {
        if session.running {
            terminate(&mut session);
        }
    }
    Ok(json!({ "ok": true }))
}

pub fn restart(id: &str) -> Result<Value, String> {
    let mut map = sessions().lock().unwrap_or_else(|e| e.into_inner());
    let Some(old) = map.get_mut(id) else {
        return Err("终端不存在或已关闭".to_owned());
    };
    refresh_exit(old);
    if old.running {
        terminate(old);
    }
    let spec = resolve_shell(Some(&old.shell_id)).or_else(|_| resolve_shell(None))?;
    let (child, stdin, buffer, readers) = spawn_shell(&spec, Path::new(&old.cwd), false)?;
    old.shell_id = spec.id;
    old.shell_label = spec.label;
    old.child = Some(child);
    old.stdin = Some(Arc::new(Mutex::new(stdin)));
    old.buffer = buffer;
    old.readers = readers;
    old.running = true;
    old.exit_code = None;
    old.footer_pushed = false;
    old.started_at = now_ms();
    if let Ok(mut guard) = old.buffer.lock() {
        guard.reset();
    }
    let tab = tab_json(old);
    Ok(json!({ "tab": tab, "cursor": 0 }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wait_for(id: &str, needle: &str) -> (String, Value) {
        let mut all = String::new();
        let mut cursor = 0u64;
        let mut last = json!({});
        for _ in 0..120 {
            let res = poll(id, cursor).expect("poll terminal");
            cursor = res["cursor"].as_u64().unwrap_or(cursor);
            if let Some(data) = res["data"].as_str() {
                all.push_str(data);
            }
            if all.contains(needle) {
                return (all, res);
            }
            last = res;
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        panic!("终端输出未包含 `{needle}`，实际输出：{all}（最后状态：{last}）");
    }

    fn temp_project() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pideck-terminal-test-{}", next_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn echo_and_exit_commands() -> (&'static str, &'static str) {
        #[cfg(windows)]
        {
            ("Write-Output ('term-ok-' + (1 + 1))", "term-ok-2")
        }
        #[cfg(not(windows))]
        {
            ("echo term-ok-$((1 + 1))", "term-ok-2")
        }
    }

    #[test]
    fn shells_and_create_input_poll_close_roundtrip() {
        let payload = shells();
        assert!(!payload["shells"].as_array().unwrap().is_empty());
        let default_id = payload["default"].as_str().unwrap().to_owned();

        let dir = temp_project();
        let project = format!("p-{}", next_id());
        let created = create(&project, &dir, Some(&default_id)).expect("create terminal");
        let id = created["tab"]["id"].as_str().unwrap().to_owned();
        assert_eq!(created["tab"]["title"], json!("终端 1"));
        assert_eq!(created["tab"]["running"], json!(true));
        let listed = list(&project);
        assert_eq!(listed["tabs"].as_array().unwrap().len(), 1);

        let (command, needle) = echo_and_exit_commands();
        input(&id, command).expect("input command");
        let (all, _) = wait_for(&id, needle);
        assert!(all.contains(needle));
        assert!(input(&id, "exit").is_ok());

        let mut exited = false;
        for _ in 0..100 {
            let res = poll(&id, 100_000).expect("poll after exit");
            if res["running"] == json!(false) {
                exited = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert!(exited, "终端进程应以 running=false 结束");
        let err = input(&id, "echo should-fail").unwrap_err();
        assert!(err.contains("已退出"));
        close(&id).expect("close terminal");
        assert!(poll(&id, 0).is_err());
        assert_eq!(list(&project)["tabs"].as_array().unwrap().len(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stop_and_restart_keep_same_tab_id() {
        let dir = temp_project();
        let project = format!("p-{}", next_id());
        let created = create(&project, &dir, None).expect("create terminal");
        let id = created["tab"]["id"].as_str().unwrap().to_owned();

        let stopped = stop(&id).expect("stop terminal");
        assert_eq!(stopped["tab"]["running"], json!(false));
        let after = poll(&id, 0).expect("poll stopped");
        assert_eq!(after["running"], json!(false));
        assert!(after["data"].as_str().unwrap_or("").contains("进程已退出"));

        let restarted = restart(&id).expect("restart terminal");
        assert_eq!(restarted["tab"]["id"], json!(id));
        assert_eq!(restarted["tab"]["running"], json!(true));
        assert_eq!(restarted["cursor"], json!(0));
        let (command, needle) = echo_and_exit_commands();
        input(&id, command).expect("input after restart");
        let (all, _) = wait_for(&id, needle);
        assert!(all.contains(needle));
        close(&id).expect("close terminal");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn buffer_trims_old_chunks_and_reports_large_reads() {
        let mut buffer = Buffer::default();
        for index in 0..40 {
            buffer.push(&format!("chunk-{index:02}-{}", "x".repeat(6000)));
        }
        assert!(buffer.chars <= MAX_OUTPUT_CHARS);
        let (text, cursor, dropped) = buffer.read(0);
        assert!(dropped);
        assert!(text.contains("chunk-39"));
        assert_eq!(cursor, buffer.next_seq);
        let (empty, same_cursor, not_dropped) = buffer.read(cursor);
        assert!(empty.is_empty());
        assert_eq!(same_cursor, cursor);
        assert!(!not_dropped);
    }
}
