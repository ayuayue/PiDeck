//! 桌面 ACP 按会话保留进程，切换只更换前台引用；远端租约独立释放。
use super::*;

const MAX_REMOTE: usize = 4;
const MAX_DESKTOP: usize = 8;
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
    retained: HashMap<u64, Arc<AcpEngine>>,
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

pub(super) fn desktop_by_id(id: u64) -> Option<Arc<AcpEngine>> {
    pool()
        .lock()
        .unwrap()
        .retained
        .get(&id)
        .filter(|e| e.alive())
        .cloned()
}

pub(super) fn retained_desktop() -> Vec<Arc<AcpEngine>> {
    pool().lock().unwrap().retained_desktop()
}

pub(super) fn close_desktop(body: &Value) -> Vec<u64> {
    let (engines, leased) = {
        let mut guard = pool().lock().unwrap();
        let engines = guard.remove_desktop(body);
        (
            engines,
            guard.remote.keys().copied().collect::<HashSet<_>>(),
        )
    };
    let ids = engines.iter().map(|e| e.id).collect();
    for engine in engines {
        if !leased.contains(&engine.id) {
            engine.stop();
        }
    }
    ids
}

impl Pool {
    fn replace_desktop(&mut self, new: Option<Arc<AcpEngine>>) -> Option<Arc<AcpEngine>> {
        if let Some(engine) = &new {
            self.retained.insert(engine.id, engine.clone());
            self.desktop = new;
            return None;
        }
        let old = self.desktop.take()?;
        self.retained.remove(&old.id);
        (!self.remote.contains_key(&old.id)).then_some(old)
    }

    fn find(
        &self,
        project: &str,
        cwd: &str,
        session: Option<&str>,
        draft: Option<&str>,
        desktop_tool: Option<&str>,
    ) -> Option<Arc<AcpEngine>> {
        self.retained
            .values()
            .chain(self.remote.values().map(|l| &l.engine))
            .find(|e| {
                if e.project_id != project || path_form(&e.cwd) != path_form(cwd) || !e.alive() {
                    return false;
                }
                if let Some(id) = session {
                    e.shared.lock().unwrap().session_id.as_deref() == Some(id)
                } else if let Some(tool) = desktop_tool {
                    self.retained.contains_key(&e.id)
                        && e.tool.id == tool
                        && e.shared.lock().unwrap().messages.is_empty()
                } else {
                    draft.is_some()
                        && self.remote.get(&e.id).and_then(|l| l.draft.as_deref()) == draft
                }
            })
            .cloned()
    }

    fn retained_desktop(&self) -> Vec<Arc<AcpEngine>> {
        let mut engines: Vec<_> = self
            .retained
            .values()
            .filter(|e| e.alive())
            .cloned()
            .collect();
        engines.sort_by_key(|e| e.id);
        engines
    }

    fn remove_desktop(&mut self, body: &Value) -> Vec<Arc<AcpEngine>> {
        let session = body["sessionId"].as_str().filter(|s| !s.is_empty());
        let project = body["projectId"].as_str().filter(|s| !s.is_empty());
        let id = body["runtimeId"]
            .as_u64()
            .or_else(|| body["engineId"].as_u64());
        let all_idle = body["allIdle"] == true;
        let active = self.desktop.as_ref().map(|e| e.id);
        let mut stop = Vec::new();
        self.retained.retain(|key, engine| {
            let shared = engine.shared.lock().unwrap();
            let matches = session.is_none_or(|s| shared.session_id.as_deref() == Some(s))
                && project.is_none_or(|p| engine.project_id == p)
                && id.is_none_or(|id| *key == id)
                && (session.is_some()
                    || project.is_some()
                    || id.is_some()
                    || all_idle
                    || active == Some(*key))
                && (!(all_idle || body["onlyIfIdle"] == true) || !shared.streaming)
                && !(body["keepActive"] == true && active == Some(*key));
            if matches {
                stop.push(engine.clone());
            }
            !matches
        });
        if active.is_some_and(|id| !self.retained.contains_key(&id)) {
            self.desktop = None;
        }
        stop
    }

    fn reap(&mut self) -> Vec<Arc<AcpEngine>> {
        let mut stop = Vec::new();
        self.remote.retain(|id, lease| {
            let engine = &lease.engine;
            if engine.alive()
                && (lease.touched.elapsed() < IDLE_TTL || engine.shared.lock().unwrap().streaming)
            {
                return true;
            }
            if !self.retained.contains_key(id) {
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
            self.retained.retain(|_, e| e.alive());
            if self.retained.len() >= MAX_DESKTOP && !self.retained.contains_key(&engine.id) {
                return Err("ACP 后台会话已达上限，请先关闭不用的 Agent".into());
            }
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

fn live_snapshot(shared: &AcpShared) -> Vec<Value> {
    let mut live = Vec::new();
    if shared.streaming {
        if let Some(user) = shared.messages.last().filter(|item| item["role"] == "user") {
            live.push(json!({"kind":"user", "id":user["id"], "text":user["text"],
                "imageCount":user["images"].as_array().map_or(0, Vec::len), "timestamp":user["timestamp"]}));
        }
        if !shared.assistant_id.is_empty() {
            live.push(
                json!({"kind":"assistant", "id":shared.assistant_id, "blocks":shared.turn_blocks,
                "streaming":true, "timestamp":shared.updated_at}),
            );
        }
    }
    live
}

fn snapshot(engine: &AcpEngine, reused: bool) -> Value {
    let shared = engine.shared.lock().unwrap();
    json!({
        "backend":"acp", "engineId":engine.id, "reused":reused,
        "staleHistory":reused && !shared.streaming,
        "cursor":shared.cursor, "events":shared.permissions.iter().map(|p| &p.event).collect::<Vec<_>>(),
        "liveMessages":live_snapshot(&shared), "state":shared.to_json(), "models":shared.models, "commands":shared.commands,
    })
}

fn poll_snapshot(shared: &AcpShared, since: u64, long_poll: bool) -> Value {
    let first_cursor = shared.cursor.saturating_sub(shared.events.len() as u64);
    let skipped = since < first_cursor;
    let offset = since
        .saturating_sub(first_cursor)
        .min(shared.events.len() as u64) as usize;
    let events: Vec<Value> = if skipped {
        let mut meta: Vec<Value> = shared.permissions.iter().map(|p| p.event.clone()).collect();
        if let Some(end) = shared
            .events
            .iter()
            .skip(offset)
            .rev()
            .find(|ev| ev["kind"] == "settled")
        {
            meta.push(end.clone());
        }
        meta
    } else {
        crate::chat::remote::coalesce_deltas(shared.events.iter().skip(offset).cloned().collect())
    };
    let pure_delta = !skipped
        && !events.is_empty()
        && events
            .iter()
            .all(|ev| matches!(ev["kind"].as_str(), Some("text_delta" | "thinking_delta")));
    let mut out = if pure_delta {
        json!({ "cursor": shared.cursor, "events": events, "skipped": false })
    } else {
        json!({ "cursor": shared.cursor, "events": events, "skipped": skipped, "state": shared.to_json() })
    };
    if long_poll {
        out["longPoll"] = json!(true);
    }
    if skipped {
        out["liveMessages"] = json!(live_snapshot(shared));
    }
    out
}

fn poll_remote(engine: &Arc<AcpEngine>, body: &Value) -> Result<Value, String> {
    let since = body["since"].as_u64().unwrap_or(0);
    let wait_ms = body["waitMs"].as_u64().unwrap_or(0).min(5000);
    if wait_ms == 0 {
        let shared = engine.shared.lock().unwrap();
        return Ok(poll_snapshot(&shared, since, false));
    }
    let throttle = Duration::from_millis(body["throttleMs"].as_u64().unwrap_or(50).min(150));
    let wake = {
        let shared = engine.shared.lock().unwrap();
        shared.wake.clone()
    };
    let deadline = Instant::now() + Duration::from_millis(wait_ms);
    let mut ready_since: Option<Instant> = None;
    loop {
        let guard = engine.shared.lock().unwrap();
        if engine.closed.load(Ordering::SeqCst) {
            return Err("410:ACP 运行时已关闭".into());
        }
        if guard.cursor != since {
            let started = *ready_since.get_or_insert_with(Instant::now);
            let elapsed = started.elapsed();
            if throttle.is_zero()
                || elapsed >= throttle
                || guard.cursor.saturating_sub(since) >= 500
            {
                return Ok(poll_snapshot(&guard, since, true));
            }
            let (guard, _) = wake
                .wait_timeout(guard, throttle - elapsed)
                .map_err(|_| "会话状态异常".to_owned())?;
            drop(guard);
            continue;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(poll_snapshot(&guard, since, true));
        }
        let (guard, _) = wake
            .wait_timeout(guard, remaining)
            .map_err(|_| "会话状态异常".to_owned())?;
        drop(guard);
    }
}

/// 只有桌面端传入旧版目录，远程租约仍限于已登记的会话。
pub(crate) fn open_in(
    body: &Value,
    state_dir: &Path,
    desktop_root: Option<&Path>,
) -> Result<Value, String> {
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
    let desktop_tool = (!remote && session.is_none()).then(|| {
        field("acpToolId")
            .map(str::to_owned)
            .unwrap_or_else(|| settings::load(state_dir).default_acp_tool_id)
    });
    let mut guard = pool().lock().unwrap();
    let existing = guard.find(project, cwd, session, draft, desktop_tool.as_deref());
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
    if body["reuseOnly"] == true {
        return Err("原 ACP 会话已关闭".into());
    }
    if !remote {
        guard.retained.retain(|_, e| e.alive());
        if guard.retained.len() >= MAX_DESKTOP {
            return Err("ACP 后台会话已达上限，请先关闭不用的 Agent".into());
        }
    }
    let _opening = if remote {
        if guard.remote.len() >= MAX_REMOTE {
            return Err("远程 ACP 会话已达上限".into());
        }
        Some(
            REMOTE_OPEN
                .try_lock()
                .map_err(|_| "正在打开 ACP 会话，请稍后重试")?,
        )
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
            let base = Path::new(cwd)
                .canonicalize()
                .map_err(|_| "项目目录不存在")?;
            let dir = Path::new(&meta.cwd)
                .canonicalize()
                .map_err(|_| "原 ACP 工作目录不存在")?;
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

fn live_engines() -> impl Iterator<Item = Arc<AcpEngine>> {
    let engines = {
        let pool = pool().lock().unwrap();
        pool.retained
            .values()
            .chain(pool.remote.values().map(|l| &l.engine))
            .cloned()
            .collect::<Vec<_>>()
    };
    let mut seen = HashSet::new();
    engines
        .into_iter()
        .filter(move |e| seen.insert(e.id) && e.alive())
}

pub(crate) fn network_stale(dir: &Path, cfg: &crate::network::Config) -> usize {
    live_engines()
        .filter(|e| e.state_dir == dir && e.network.stale(cfg, &format!("acp:{}", e.tool.id)))
        .count()
}

pub(crate) fn tasks() -> Vec<crate::model::RuntimeTask> {
    live_engines()
        .filter_map(|e| {
            let state = e.shared.lock().unwrap();
            let session = state.session_id.as_ref().filter(|s| !s.is_empty())?.clone();
            let status = if state.streaming {
                if state.permissions.is_empty() {
                    "running"
                } else {
                    "waiting"
                }
            } else if state.error.is_some() {
                "failed"
            } else {
                let end = state.events.iter().rev().find(|v| v["kind"] == "settled")?;
                if end["aborted"] == true {
                    "stopped"
                } else {
                    "done"
                }
            };
            Some(crate::model::RuntimeTask {
                project: e.project_id.clone(),
                cwd: e.cwd.clone(),
                session,
                backend: "acp",
                status,
                updated: state.updated_at,
                title: archive_title(&state),
                elapsed_ms: state.task_clock.elapsed_ms(),
            })
        })
        .collect()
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
        "poll" => poll_remote(&engine, body),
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
            network: Default::default(),
            id,
            project_id: "p".into(),
            cwd: "/repo".into(),
            session_cwd: "/repo".into(),
            tool: serde_json::from_value(
                json!({"id":"mock", "name":"mock", "command":"unused", "permissionLevel":"ask"}),
            )
            .unwrap(),
            state_dir: std::env::temp_dir()
                .join(format!("pideck-acp-pool-{}-{id}", std::process::id())),
            stdin: Arc::new(Mutex::new(child.stdin.take())),
            prompt_order: Mutex::new(()),
            child: Mutex::new(child),
            shared: Arc::new(Mutex::new(state)),
            pending: Arc::default(),
            closed: Arc::default(),
            capabilities: Mutex::default(),
            synced_permission: Mutex::default(),
            codex: None,
        })
    }

    #[test]
    fn desktop_switch_preserves_the_previous_agent() {
        let a = fake(31);
        let b = fake(32);
        let mut pool = Pool::default();
        pool.attach(&a, false, None).unwrap();
        if let Some(old) = pool.attach(&b, false, None).unwrap() {
            old.stop();
        }
        let alive = a.alive();
        assert_eq!(
            pool.find("p", "/repo", Some("s31"), None, None).unwrap().id,
            a.id
        );
        assert!(
            pool.find("other", "/repo", Some("s31"), None, None)
                .is_none()
        );
        assert!(
            pool.find("p", "/elsewhere", Some("s31"), None, None)
                .is_none()
        );
        assert!(pool.attach(&a, false, None).unwrap().is_none());
        assert_eq!(pool.desktop.as_ref().unwrap().id, a.id);
        a.stop();
        b.stop();
        let _ = std::fs::remove_dir_all(&a.state_dir);
        let _ = std::fs::remove_dir_all(&b.state_dir);
        assert!(
            alive,
            "switching desktop must not close the previous ACP agent"
        );
    }

    #[test]
    fn background_close_and_remote_lease_preserve_other_agents() {
        let a = fake(41);
        let b = fake(42);
        let mut pool = Pool::default();
        pool.attach(&a, false, None).unwrap();
        pool.attach(&b, false, None).unwrap();
        pool.attach(&a, true, None).unwrap();
        assert_eq!(pool.remove_desktop(&json!({"sessionId":"s41"}))[0].id, a.id);
        assert!(a.alive());
        assert_eq!(pool.desktop.as_ref().unwrap().id, b.id);
        assert!(!pool.retained.contains_key(&a.id));
        a.shared.lock().unwrap().push(json!({"kind":"settled"}));
        pool.remote.get_mut(&a.id).unwrap().touched -= IDLE_TTL;
        assert_eq!(pool.reap()[0].id, a.id);
        assert!(b.alive());
        assert!(
            pool.remove_desktop(&json!({"allIdle":true})).is_empty(),
            "running agents cannot be released as idle"
        );
        b.shared.lock().unwrap().push(json!({"kind":"settled"}));
        assert!(
            pool.remove_desktop(&json!({"allIdle":true,"keepActive":true}))
                .is_empty()
        );
        assert_eq!(pool.remove_desktop(&json!({"sessionId":"s42"}))[0].id, b.id);
        assert!(pool.desktop.is_none());
        a.stop();
        b.stop();
        let _ = std::fs::remove_dir_all(&a.state_dir);
        let _ = std::fs::remove_dir_all(&b.state_dir);
    }

    #[test]
    fn retained_desktop_lists_background_agents_not_only_foreground() {
        let a = fake(61);
        let b = fake(62);
        let mut pool = Pool::default();
        pool.attach(&a, false, None).unwrap();
        pool.attach(&b, false, None).unwrap();
        assert_eq!(pool.desktop.as_ref().unwrap().id, 62);
        assert_eq!(
            pool.retained_desktop()
                .iter()
                .map(|e| e.id)
                .collect::<Vec<_>>(),
            vec![61, 62]
        );
        pool.remove_desktop(&json!({"sessionId":"s61"}));
        assert_eq!(
            pool.retained_desktop()
                .iter()
                .map(|e| e.id)
                .collect::<Vec<_>>(),
            vec![62]
        );
        a.stop();
        b.stop();
        let _ = std::fs::remove_dir_all(&a.state_dir);
        let _ = std::fs::remove_dir_all(&b.state_dir);
    }

    #[test]
    fn unused_desktop_draft_reuses_only_its_project_and_tool() {
        let a = fake(51);
        let mut pool = Pool::default();
        pool.attach(&a, true, Some("remote-draft")).unwrap();
        assert!(pool.find("p", "/repo", None, None, Some("mock")).is_none());
        assert_eq!(
            pool.find("p", "/repo", None, Some("remote-draft"), None)
                .unwrap()
                .id,
            a.id
        );
        pool.attach(&a, false, None).unwrap();
        assert_eq!(
            pool.find("p", "/repo", None, None, Some("mock"))
                .unwrap()
                .id,
            a.id
        );
        assert!(pool.find("p", "/repo", None, None, Some("other")).is_none());
        a.shared
            .lock()
            .unwrap()
            .messages
            .push(json!({"role":"user","text":"used"}));
        assert!(pool.find("p", "/repo", None, None, Some("mock")).is_none());
        a.stop();
        let _ = std::fs::remove_dir_all(&a.state_dir);
    }

    #[test]
    fn reuse_only_does_not_launch_missing_sessions() {
        let err = open_in(&json!({"projectId":"absent", "cwd":"/missing", "sessionId":"missing", "reuseOnly":true}),
            Path::new("/missing"), Some(Path::new("/missing"))).unwrap_err();
        assert_eq!(err, "原 ACP 会话已关闭");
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
        let _ = std::fs::remove_dir_all(&a.state_dir);
        let _ = std::fs::remove_dir_all(&b.state_dir);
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
            handle_agent_request(
                &engine.tool.permission_level,
                &engine.shared,
                &engine.stdin,
                &req,
            );
        }
        {
            let mut state = a.shared.lock().unwrap();
            state.events.clear();
            state.messages.push(
                json!({"id":"user-1", "role":"user", "text":"test", "images":[{"type":"image"}]}),
            );
            state.assistant_id = "reply-1".into();
            state
                .turn_blocks
                .push(json!({"type":"text", "text":"part"}));
        }
        let reopened = snapshot(&a, true);
        assert_eq!(reopened["liveMessages"][0]["kind"], "user");
        assert_eq!(reopened["liveMessages"][0]["imageCount"], 1);
        assert!(reopened["liveMessages"][0].get("images").is_none());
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
        let _ = std::fs::remove_dir_all(&a.state_dir);
        let _ = std::fs::remove_dir_all(&b.state_dir);
    }

    #[test]
    fn acp_long_poll_coalesces_and_skipped_keeps_permissions_and_live_turn() {
        let a = fake(41);
        let since = a.shared.lock().unwrap().cursor;
        let shared = a.shared.clone();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            let mut s = shared.lock().unwrap();
            for _ in 0..16 {
                s.push(json!({"kind":"text_delta","delta":"ab"}));
            }
        });
        let batch = poll_remote(&a, &json!({"since":since,"waitMs":1000,"throttleMs":20})).unwrap();
        writer.join().unwrap();
        assert_eq!(batch["longPoll"], true);
        assert!(batch["state"].is_null());
        assert_eq!(
            batch["events"],
            json!([{"kind":"text_delta","delta":"abab".repeat(8)}])
        );

        {
            let mut s = a.shared.lock().unwrap();
            s.turn_blocks = vec![json!({"type":"text","text":"partial"})];
            s.assistant_id = "as-1".into();
            for _ in 0..4100 {
                s.push(json!({"kind":"text_delta","delta":"x"}));
            }
            s.permissions.push(crate::acp::PendingPermission {
                request_id: json!(7),
                event: json!({"kind":"permission_request","id":"perm-1","options":[]}),
            });
        }
        let skipped = poll_remote(&a, &json!({"since":0,"waitMs":0})).unwrap();
        assert_eq!(skipped["skipped"], true);
        assert_eq!(skipped["events"].as_array().unwrap().len(), 1);
        assert_eq!(skipped["events"][0]["id"], "perm-1");
        assert_eq!(skipped["liveMessages"][0]["kind"], "assistant");
        assert_eq!(skipped["liveMessages"][0]["blocks"][0]["text"], "partial");
        assert!(skipped["state"].is_object());

        a.stop();
        let _ = std::fs::remove_dir_all(&a.state_dir);
    }
}
