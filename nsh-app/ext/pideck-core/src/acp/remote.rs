//! ACP 进程可以同时有一个桌面引用和一个远端租约。仅最后一个引用释放时停止。
use super::*;

const MAX_REMOTE: usize = 4;
const IDLE_TTL: Duration = Duration::from_secs(15 * 60);
static POOL: OnceLock<Mutex<Pool>> = OnceLock::new();
static REAPER: OnceLock<()> = OnceLock::new();
static REMOTE_OPEN: Mutex<()> = Mutex::new(());

struct Lease {
    engine: Arc<AcpEngine>,
    draft: Option<String>,
    touched: Instant,
}

#[derive(Default)]
struct Pool {
    desktop: Option<Arc<AcpEngine>>,
    remote: HashMap<u64, Lease>,
    opening: HashSet<String>,
}

fn pool() -> &'static Mutex<Pool> {
    POOL.get_or_init(|| Mutex::new(Pool::default()))
}

pub(super) fn desktop() -> Option<Arc<AcpEngine>> {
    pool().lock().unwrap().desktop.clone()
}

pub(super) fn set_desktop(engine: Option<Arc<AcpEngine>>) {
    let old = pool().lock().unwrap().replace_desktop(engine);
    if let Some(old) = old {
        old.stop();
    }
}

impl Pool {
    fn replace_desktop(&mut self, new: Option<Arc<AcpEngine>>) -> Option<Arc<AcpEngine>> {
        std::mem::replace(&mut self.desktop, new)
            .filter(|old| !self.remote.contains_key(&old.id) && self.desktop.as_ref().is_none_or(|e| e.id != old.id))
    }

    fn reap(&mut self) -> Vec<Arc<AcpEngine>> {
        let mut stop = Vec::new();
        self.remote.retain(|id, lease| {
            let engine = &lease.engine;
            if engine.alive() && (lease.touched.elapsed() < IDLE_TTL || engine.shared.lock().unwrap().streaming) {
                return true;
            }
            if self.desktop.as_ref().is_none_or(|active| active.id != *id) {
                stop.push(engine.clone());
            }
            false
        });
        stop
    }

    fn attach(
        &mut self,
        engine: &Arc<AcpEngine>,
        remote: bool,
        draft: Option<&str>,
    ) -> Result<Option<Arc<AcpEngine>>, String> {
        if !remote {
            return Ok(self.replace_desktop(Some(engine.clone())));
        }
        if self.remote.len() >= MAX_REMOTE && !self.remote.contains_key(&engine.id) {
            return Err("远程 ACP 会话已达上限".into());
        }
        let lease = self.remote.entry(engine.id).or_insert_with(|| Lease {
            engine: engine.clone(),
            draft: draft.map(str::to_owned),
            touched: Instant::now(),
        });
        lease.touched = Instant::now();
        Ok(None)
    }
}

fn reap() {
    let stop = pool().lock().unwrap().reap();
    for engine in stop {
        engine.stop();
    }
}

fn snapshot(engine: &AcpEngine, reused: bool) -> Value {
    let shared = engine.shared.lock().unwrap();
    let mut live = Vec::new();
    if shared.streaming {
        if let Some(user) = shared.messages.last().filter(|item| item["role"] == "user") {
            live.push(json!({"kind":"user", "id":user["id"], "text":user["text"], "timestamp":user["timestamp"]}));
        }
        if !shared.assistant_id.is_empty() {
            live.push(
                json!({"kind":"assistant", "id":shared.assistant_id, "blocks":shared.turn_blocks,
                "streaming":true, "timestamp":shared.updated_at}),
            );
        }
    }
    json!({
        "backend":"acp", "engineId":engine.id, "reused":reused,
        "cursor":shared.cursor, "events":shared.permissions.iter().map(|p| &p.event).collect::<Vec<_>>(),
        "liveMessages":live, "state":shared.to_json(), "models":shared.models, "commands":shared.commands,
    })
}

/// 只有桌面端传入旧版目录，远程租约仍限于已登记的会话。
pub(crate) fn open_in(body: &Value, state_dir: &Path, desktop_root: Option<&Path>) -> Result<Value, String> {
    let remote = desktop_root.is_none();
    let field = |key: &str| body[key].as_str().map(str::trim).filter(|s| !s.is_empty());
    let project = field("projectId").unwrap_or_default();
    let cwd = field("cwd").ok_or("缺少项目工作目录")?;
    let session = field("sessionId");
    let draft = if remote && session.is_none() {
        field("draftId")
    } else {
        None
    };
    if remote {
        if project.is_empty() {
            return Err("缺少项目".into());
        }
        REAPER.get_or_init(|| {
            std::thread::spawn(|| {
                loop {
                    std::thread::sleep(Duration::from_secs(30));
                    reap();
                }
            });
        });
    }
    let mut guard = pool().lock().unwrap();
    let existing = guard
        .desktop
        .iter()
        .chain(guard.remote.values().map(|l| &l.engine))
        .find(|e| {
            if e.project_id != project || path_form(&e.cwd) != path_form(cwd) || !e.alive() {
                return false;
            }
            if let Some(id) = session {
                e.shared.lock().unwrap().session_id.as_deref() == Some(id)
            } else {
                draft.is_some() && guard.remote.get(&e.id).and_then(|l| l.draft.as_deref()) == draft
            }
        })
        .cloned();
    if let Some(engine) = existing {
        if field("acpToolId").is_some_and(|tool| tool != engine.tool.id) {
            return Err("ACP 会话工具不匹配".into());
        }
        let old = guard.attach(&engine, remote, draft)?;
        drop(guard);
        if let Some(old) = old {
            old.stop();
        }
        return Ok(snapshot(&engine, true));
    }
    let _opening = if remote {
        if guard.remote.len() >= MAX_REMOTE {
            return Err("远程 ACP 会话已达上限".into());
        }
        Some(REMOTE_OPEN.try_lock().map_err(|_| "正在打开 ACP 会话，请稍后重试")?)
    } else {
        None
    };
    if let Some(id) = session
        && !guard.opening.insert(id.to_owned())
    {
        return Err("正在恢复该 ACP 会话，请稍后重试".into());
    }
    drop(guard);
    let result = (|| {
        let catalog = match (desktop_root, session) {
            (Some(root), Some(id)) => crate::store::catalog_acp_resume(root, state_dir, id)?,
            _ => None,
        };
        let require_resume = remote || catalog.is_some();
        if let Some(meta) = &catalog {
            let base = Path::new(cwd).canonicalize().map_err(|_| "项目目录不存在")?;
            let dir = Path::new(&meta.cwd).canonicalize().map_err(|_| "原 ACP 工作目录不存在")?;
            if !dir.is_dir() || !dir.starts_with(base) {
                return Err("原 ACP 工作目录不在当前项目内".into());
            }
        }
        let (tool, resume) = prepare(body, state_dir, session, catalog)?;
        if require_resume && let Some(meta) = &resume {
            if meta.project_id != project
                || field("acpToolId").is_some_and(|id| id != tool.id)
                || (remote && !meta.cwd.is_empty() && !cwd_within_project(cwd, &meta.cwd))
            {
                return Err("ACP 会话与项目或工具不匹配".into());
            }
        }
        spawn_engine(project, cwd, tool, resume, state_dir, require_resume)
    })();
    let mut guard = pool().lock().unwrap();
    if let Some(id) = session {
        guard.opening.remove(id);
    }
    let engine = result?;
    let attached = guard.attach(&engine, remote, draft);
    drop(guard);
    match attached {
        Ok(Some(old)) => old.stop(),
        Ok(None) => (),
        Err(err) => {
            engine.stop();
            return Err(err);
        }
    }
    Ok(snapshot(&engine, false))
}

pub(crate) fn tasks() -> Vec<crate::model::RuntimeTask> {
    let engines = {
        let pool = pool().lock().unwrap();
        pool.desktop.iter().chain(pool.remote.values().map(|l| &l.engine)).cloned().collect::<Vec<_>>()
    };
    let mut seen = HashSet::new();
    engines.into_iter().filter_map(|e| {
        if !seen.insert(e.id) || !e.alive() { return None; }
        let state = e.shared.lock().unwrap();
        let session = state.session_id.as_ref().filter(|s| !s.is_empty())?.clone();
        let status = if state.streaming {
            if state.permissions.is_empty() { "running" } else { "waiting" }
        } else if state.error.is_some() { "failed" } else {
            let end = state.events.iter().rev().find(|v| v["kind"] == "settled")?;
            if end["aborted"] == true { "stopped" } else { "done" }
        };
        Some(crate::model::RuntimeTask {
            project: e.project_id.clone(), cwd: e.cwd.clone(), session, backend: "acp", status, updated: state.updated_at,
            elapsed_ms: state.task_clock.elapsed_ms(),
        })
    }).collect()
}

pub(crate) fn action(id: u64, op: &str, body: &Value) -> Result<Value, String> {
    let engine = {
        let mut guard = pool().lock().unwrap();
        let lease = guard
            .remote
            .get_mut(&id)
            .filter(|l| l.engine.alive())
            .ok_or("410:ACP 运行时已关闭")?;
        lease.touched = Instant::now();
        lease.engine.clone()
    };
    let result = match op {
        "poll" => poll_for(&engine, body),
        "send" => send_for(engine.clone(), body),
        "abort" => abort_for(&engine),
        "permission" => permission_for(&engine, body),
        "model" => model_for(&engine, body),
        "thinking" => thinking_for(&engine, body),
        "config_option" => config_option_for(&engine, body),
        _ => Err("不支持的 ACP 操作".into()),
    };
    if result.is_err() && !engine.alive() {
        return Err("410:ACP 运行时已关闭".into());
    }
    result
}

#[cfg(test)]
mod engine {
    use super::*;

    fn fake(id: u64) -> Arc<AcpEngine> {
        let mut child = crate::chat::remote::pipe_sink();
        let mut state = AcpShared::new();
        state.session_id = Some(format!("s{id}"));
        state.acp_session_id = format!("native-{id}");
        state.push(json!({"kind":"agent_start"}));
        Arc::new(AcpEngine {
            id,
            project_id: "p".into(),
            cwd: "/repo".into(),
            session_cwd: "/repo".into(),
            tool: serde_json::from_value(
                json!({"id":"mock", "name":"mock", "command":"unused", "permissionLevel":"ask"}),
            )
            .unwrap(),
            state_dir: PathBuf::new(),
            stdin: Arc::new(Mutex::new(child.stdin.take())),
            prompt_order: Mutex::new(()),
            child: Mutex::new(child),
            shared: Arc::new(Mutex::new(state)),
            pending: Arc::default(),
            closed: Arc::default(),
            capabilities: Mutex::default(),
            synced_permission: Mutex::default(),
        })
    }

    #[test]
    fn remote_attach_detach_and_expiry_are_independent_of_desktop() {
        let a = fake(11);
        let b = fake(12);
        let mut pool = Pool::default();
        pool.attach(&a, false, None).unwrap();
        pool.attach(&b, true, Some("draft")).unwrap();
        assert_eq!(pool.desktop.as_ref().unwrap().id, 11);
        assert_eq!(pool.remote.len(), 1);
        pool.attach(&a, true, None).unwrap();
        assert!(pool.replace_desktop(None).is_none());
        assert!(a.alive());
        pool.remote.get_mut(&12).unwrap().touched -= IDLE_TTL;
        assert!(pool.reap().is_empty());
        b.shared.lock().unwrap().push(json!({"kind":"settled"}));
        assert_eq!(pool.reap()[0].id, 12);
        assert!(pool.remote.contains_key(&11));
        a.stop();
        b.stop();
    }

    #[test]
    fn permission_reconnect_survives_event_rollover_and_is_single_use() {
        let a = fake(21);
        let b = fake(22);
        let req = json!({"id":7, "method":"session/request_permission", "params":{
            "sessionId":"native-21", "options":[{"kind":"allow_once", "optionId":"yes"}],
            "toolCall":{"title":"test"}
        }});
        for engine in [&a, &b] {
            handle_agent_request(&engine.tool.permission_level, &engine.shared, &engine.stdin, &req);
        }
        {
            let mut state = a.shared.lock().unwrap();
            state.events.clear();
            state
                .messages
                .push(json!({"id":"user-1", "role":"user", "text":"test"}));
            state.assistant_id = "reply-1".into();
            state.turn_blocks.push(json!({"type":"text", "text":"part"}));
        }
        let reopened = snapshot(&a, true);
        assert_eq!(reopened["liveMessages"][0]["kind"], "user");
        assert_eq!(reopened["liveMessages"][1]["blocks"][0]["text"], "part");
        let id = &reopened["events"][0]["id"];
        assert!(id.is_string());
        assert_eq!(snapshot(&b, true)["events"], json!([]));
        let reply = json!({"id":id, "optionId":"yes"});
        assert!(permission_for(&b, &reply).is_err());
        assert!(permission_for(&a, &json!({"id":id,"optionId":"invalid"})).is_err());
        assert!(permission_for(&a, &reply).is_ok());
        assert!(permission_for(&a, &reply).is_err());
        assert_eq!(snapshot(&a, true)["events"], json!([]));
        assert_eq!(
            choose_permission_option(req["params"]["options"].as_array().unwrap(), "read-only"),
            None
        );
        a.shared.lock().unwrap().push(json!({"kind":"settled"}));
        a.stop();
        b.stop();
    }
}
