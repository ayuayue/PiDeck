//! 与桌面共享同一份 pi 进程表，但远端从不激活运行时或借用桌面空白草稿。
use super::*;

const LEASE_TTL: Duration = Duration::from_secs(15 * 60);
static OPENING: Mutex<()> = Mutex::new(());

pub(super) struct Lease {
    pub(super) desktop: bool,
    draft: Option<String>,
    touched: Instant,
}

impl Lease {
    pub(super) fn expired(&self) -> bool {
        self.touched.elapsed() >= LEASE_TTL
    }
}

struct Target<'a> {
    project: &'a str,
    cwd: &'a str,
    file: Option<&'a str>,
    session: Option<&'a str>,
    draft: Option<&'a str>,
}

impl<'a> Target<'a> {
    fn parse(body: &'a Value) -> Result<Self, String> {
        let field = |k: &str| body[k].as_str().filter(|s| !s.trim().is_empty());
        let file = field("sessionFile");
        let session = field("sessionId");
        Ok(Self {
            project: field("projectId").ok_or("缺少项目")?,
            cwd: field("cwd").ok_or("缺少项目工作目录")?,
            file,
            session,
            draft: if file.is_none() && session.is_none() {
                field("draftId")
            } else {
                None
            },
        })
    }

    fn matches(&self, key: &str, state: &SharedState, lease: Option<&Lease>) -> bool {
        // 导入记录的目录 ID 不一定是 pi 内部 ID；有已验证的文件时只按文件匹配。
        if let Some(file) = self.file {
            let wanted = normalize_session_path(file);
            return !wanted.is_empty() && (key == wanted || key_of(state.session_file.as_deref()) == wanted);
        }
        if let Some(session) = self.session {
            return state.session_id.as_deref() == Some(session);
        }
        self.draft.is_some() && self.draft == lease.and_then(|l| l.draft.as_deref())
    }

    fn attach(&self, reg: &mut RuntimeRegistry, spawned: Option<Arc<Engine>>) -> Result<Option<Value>, String> {
        let existing = reg
            .runtimes
            .iter()
            .find(|e| {
                e.project_id == self.project
                    && normalize_session_path(&e.cwd) == normalize_session_path(self.cwd)
                    && e.alive()
                    && self.matches(&e.session_key, &e.shared.lock().unwrap(), reg.remote.get(&e.id))
            })
            .cloned();
        let reused = existing.is_some();
        let engine = if let Some(engine) = existing {
            engine
        } else {
            if self.file.is_none() && self.session.is_some() {
                return Err("410:pi 会话未运行，请提供会话文件".into());
            }
            if reg.runtimes.len() >= MAX_RUNTIMES
                || reg.remote.values().filter(|l| !l.desktop).count() >= MAX_RUNTIMES / 2
            {
                return Err("pi 后台会话已达上限".into());
            }
            let Some(engine) = spawned else { return Ok(None) };
            if !engine.alive() {
                return Err("410:pi 进程已退出".into());
            }
            reg.runtimes.push(engine.clone());
            engine
        };
        reg.remote
            .entry(engine.id)
            .or_insert_with(|| Lease {
                desktop: reused,
                draft: self.draft.map(str::to_owned),
                touched: Instant::now(),
            })
            .touched = Instant::now();
        let state = engine.shared.lock().unwrap();
        Ok(Some(json!({
            "backend": "pi", "reused": reused, "engineId": engine.id, "runtimeId": engine.id,
            "cursor": state.cursor, "events": [], "liveMessages": state.live_turn.snapshot(),
            "state": state.to_json(), "models": engine.models, "commands": engine.commands,
        })))
    }
}

pub(crate) fn open(body: &Value, state_dir: &Path) -> Result<Value, String> {
    let target = Target::parse(body)?;
    ensure_reaper_started();
    if let Some(response) = target.attach(&mut runtime_slot().lock().unwrap(), None)? {
        return Ok(response);
    }
    // 不在握手期间持有桌面进程表锁，也不并发预热无界数量的子进程。
    let _opening = OPENING.try_lock().map_err(|_| "正在打开 pi 会话，请稍后重试")?;
    let settings = crate::settings::load(state_dir);
    let engine = Arc::new(spawn_engine(
        target.project,
        target.cwd,
        target.file,
        &settings,
        state_dir,
        false,
        body["provider"].as_str(),
    )?);
    let result = target.attach(&mut runtime_slot().lock().unwrap(), Some(engine.clone()));
    match result {
        Ok(Some(response)) if response["engineId"] == engine.id => Ok(response),
        other => {
            engine.stop();
            other?.ok_or_else(|| "410:pi 运行时已关闭".into())
        }
    }
}

pub(crate) fn tasks() -> Vec<crate::model::RuntimeTask> {
    let engines = runtime_slot().lock().unwrap().runtimes.clone();
    engines.into_iter().filter_map(|e| {
        if !e.alive() { return None; }
        let state = e.shared.lock().unwrap();
        let session = state.session_id.as_ref().filter(|s| !s.is_empty())?.clone();
        let status = if state.streaming {
            if state.dialogs.is_empty() { "running" } else { "waiting" }
        } else if state.error.is_some() { "failed" } else {
            let end = state.events.iter().rev().find(|v| v["kind"] == "settled")?;
            if end["aborted"] == true { "stopped" } else { "done" }
        };
        Some(crate::model::RuntimeTask {
            project: e.project_id.clone(), cwd: e.cwd.clone(), session, backend: "pi", status, updated: state.updated_at,
            title: state.task_title.clone(),
            elapsed_ms: state.task_clock.elapsed_ms(),
        })
    }).collect()
}

pub(crate) fn action(id: u64, op: &str, body: &Value) -> Result<Value, String> {
    let engine = {
        let mut reg = runtime_slot().lock().unwrap();
        let engine = reg.get(id).filter(|e| e.alive()).ok_or("410:pi 运行时已关闭")?;
        reg.remote.get_mut(&engine.id).ok_or("410:未打开远程 pi 会话")?.touched = Instant::now();
        engine
    };
    let mut request = body.clone();
    if !request.is_object() {
        return Err("无效会话参数".into());
    }
    request["runtimeId"] = json!(id);
    let result = match op {
        "poll" => {
            let response = poll(&request)?;
            // 桌面 poll 容许关闭竞态并返回 idle；远端必须重新 open，不能退回当前会话。
            if response["state"]["status"] == "idle" {
                return Err("410:pi 运行时已关闭".into());
            }
            Ok(response)
        }
        "answer" => answer(&request),
        "send" => send_from(&request, false),
        "abort" => abort(&request),
        "model" => set_model(&request),
        "thinking" => set_thinking(&request),
        _ => Err("不支持的 pi 操作".into()),
    };
    if result.is_err()
        && (engine.closed.load(Ordering::SeqCst) || !engine.alive() || runtime_slot().lock().unwrap().get(id).is_none())
    {
        return Err("410:pi 运行时已关闭".into());
    }
    result
}

#[cfg(test)]
pub(crate) fn pipe_sink() -> Child {
    // 仅启动测试二进制读取管道，既不探测 pi/ACP，也不访问网络。
    let mut cmd = Command::new(std::env::current_exe().unwrap());
    configure_hidden(&mut cmd);
    cmd.args(["--exact", "chat::remote::drain_stdin"])
        .env("PIDECK_TEST_DRAIN_STDIN", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

#[test]
fn drain_stdin() {
    if std::env::var_os("PIDECK_TEST_DRAIN_STDIN").is_some() {
        std::io::copy(&mut std::io::stdin(), &mut std::io::sink()).unwrap();
    }
}

#[cfg(test)]
mod engine {
    use super::*;

    #[test]
    fn remote_draft_reconnect_and_file_promotion_preserve_desktop() {
        let mut reg = RuntimeRegistry::new();
        reg.active_id = Some(90);
        let mut child = pipe_sink();
        let mut state = SharedState::new();
        state.status = "ready".into();
        let engine = Arc::new(Engine {
            network: Default::default(),
            state_dir: PathBuf::new(),
            id: 11,
            key: String::new(),
            session_key: String::new(),
            project_id: "p".into(),
            cwd: "/repo".into(),
            stdin: Arc::new(Mutex::new(child.stdin.take())),
            child: Mutex::new(child),
            #[cfg(windows)]
            job: Mutex::new(None),
            pending: Arc::default(),
            shared: Arc::new(Mutex::new(state)),
            closed: Arc::default(),
            models: vec![],
            commands: vec![],
        });
        let body = json!({"projectId":"p", "cwd":"/repo", "draftId":"a"});
        let target = Target::parse(&body).unwrap();
        let added = target.attach(&mut reg, Some(engine.clone())).unwrap().unwrap();
        assert_eq!(added["engineId"], 11);
        assert_eq!(added["reused"], false);
        assert_eq!(target.attach(&mut reg, None).unwrap().unwrap()["reused"], true);
        assert!(find_reusable(&mut reg, "p", "/repo", "").is_none());
        for draft in [json!("b"), Value::Null] {
            let other = json!({"projectId":"p", "cwd":"/repo", "draftId":draft});
            assert!(Target::parse(&other).unwrap().attach(&mut reg, None).unwrap().is_none());
        }
        engine.shared.lock().unwrap().session_file = Some("/sessions/a.jsonl".into());
        let saved = json!({"projectId":"p", "cwd":"/repo", "sessionFile":"/sessions/a.jsonl"});
        let reopened = Target::parse(&saved).unwrap().attach(&mut reg, None).unwrap().unwrap();
        assert_eq!(reopened["engineId"], 11);
        assert_eq!(reg.active_id, Some(90));
        let policy = IdlePolicy {
            auto_release: true,
            keep_count: 0,
            timeout_min: 1,
        };
        assert!(collect_reapable(&mut reg, policy, now_ms()).is_empty());
        reg.remote.get_mut(&11).unwrap().touched -= LEASE_TTL;
        engine.shared.lock().unwrap().streaming = true;
        assert!(collect_reapable(&mut reg, policy, now_ms()).is_empty());
        engine.shared.lock().unwrap().streaming = false;
        assert_eq!(collect_reapable(&mut reg, policy, now_ms()).len(), 1);
        assert!(reg.remote.is_empty());
        engine.stop();
    }
}
