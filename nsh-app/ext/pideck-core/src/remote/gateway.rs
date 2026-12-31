//! Resolve only desktop-visible projects and catalog entries. Never forward arbitrary Core routes,
//! client-supplied working directories, history paths, commands or runtime IDs.
use super::{
    ApiError, ApiResult, Host,
    access::{Rights, secret},
    edit, engine, git_write, transfer,
};
use crate::{
    chat, files, git, history,
    model::SessionView,
    paths, settings,
    store::{self, ProjectEntry},
    workspace,
};
use base64::prelude::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::VecDeque, path::Path};

#[derive(Clone)]
struct Handle {
    key: String,
    owner: String,
    project: String,
    cwd: String,
    backend: String,
    engine: u64,
}
struct SendReceipt {
    owner: String,
    handle: String,
    request: String,
    result: Option<Value>,
}
#[derive(Default)]
pub(super) struct Bindings {
    handles: VecDeque<Handle>,
    sends: VecDeque<SendReceipt>,
}
impl Bindings {
    fn attach(&mut self, h: Handle) -> String {
        // Two tabs share a device cookie. Reopening the same engine must not invalidate the other tab.
        if let Some(old) = self
            .handles
            .iter()
            .find(|old| old.owner == h.owner && old.backend == h.backend && old.engine == h.engine)
        {
            return old.key.clone();
        }
        if self.handles.len() >= 256 {
            self.handles.pop_front();
        }
        let key = h.key.clone();
        self.handles.push_back(h);
        key
    }
    fn lookup(&self, id: &str, key: &str) -> ApiResult<Handle> {
        self.handles
            .iter()
            .find(|h| h.owner == id && h.key == key)
            .cloned()
            .ok_or_else(ApiError::gone)
    }
    // A retry can arrive before the first HTTP response, even after reattaching to the runtime.
    fn begin(&mut self, id: &str, handle: &str, request: &str) -> ApiResult<Option<Value>> {
        if let Some(send) = self
            .sends
            .iter()
            .find(|s| s.owner == id && s.request == request)
        {
            return send
                .result
                .clone()
                .map(Some)
                .ok_or_else(|| ApiError(409, "消息正在发送，请稍后查看".into()));
        }
        if self.sends.len() >= 512 {
            let n = self
                .sends
                .iter()
                .position(|s| s.result.is_some())
                .ok_or_else(|| ApiError(429, "消息队列已满".into()))?;
            self.sends.remove(n);
        }
        self.sends.push_back(SendReceipt {
            owner: id.into(),
            handle: handle.into(),
            request: request.into(),
            result: None,
        });
        Ok(None)
    }
    // ACP has no user_message echo. Only confirm a lost HTTP reply to its original device and chat.
    fn receipt(&self, h: &Handle, request: &str) -> Option<bool> {
        self.sends
            .iter()
            .find(|s| s.owner == h.owner && s.handle == h.key && s.request == request)
            .map(|s| s.result.is_some())
    }
    fn finish(&mut self, id: &str, request: &str, result: Option<Value>) {
        if let Some(i) = self
            .sends
            .iter()
            .position(|s| s.owner == id && s.request == request)
        {
            if result.is_some() {
                self.sends[i].result = result;
            } else {
                self.sends.remove(i);
            }
        }
    }
}
#[cfg(test)]
#[test]
fn tabs_share_a_handle_but_devices_do_not_share_handles_or_send_results() {
    let mut bindings = Bindings::default();
    let h = Handle {
        key: "first".into(),
        owner: "phone".into(),
        project: "p".into(),
        cwd: "/repo".into(),
        backend: "pi".into(),
        engine: 1,
    };
    assert_eq!(bindings.attach(h.clone()), "first");
    assert_eq!(
        bindings.attach(Handle {
            key: "second".into(),
            ..h.clone()
        }),
        "first"
    );
    assert!(bindings.lookup("phone", "first").is_ok());
    assert!(bindings.lookup("tablet", "first").is_err());
    assert!(
        bindings
            .begin("phone", "first", "request")
            .unwrap()
            .is_none()
    );
    assert_eq!(bindings.receipt(&h, "request"), Some(false));
    assert_eq!(
        bindings.begin("phone", "first", "request").unwrap_err().0,
        409
    );
    bindings.finish("phone", "request", Some(json!({"ok":true})));
    assert_eq!(bindings.receipt(&h, "request"), Some(true));
    assert_eq!(bindings.receipt(&h, "unknown"), None);
    let mut other = h.clone();
    other.key = "other".into();
    assert_eq!(bindings.receipt(&other, "request"), None);
    let mut tablet = h;
    tablet.owner = "tablet".into();
    assert_eq!(bindings.receipt(&tablet, "request"), None);
    assert_eq!(
        bindings.begin("phone", "reattached", "request").unwrap(),
        Some(json!({"ok":true}))
    );
    assert!(
        bindings
            .begin("tablet", "first", "request")
            .unwrap()
            .is_none()
    );
    bindings.finish("tablet", "request", None);
    assert_eq!(bindings.receipt(&tablet, "request"), None);
}

fn field<'a>(body: &'a Value, key: &str) -> ApiResult<&'a str> {
    body[key]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 2048 && !s.contains('\0'))
        .ok_or_else(ApiError::bad)
}
fn unavailable(_: String) -> ApiError {
    ApiError(404, "项目或内容不可用，请在电脑上检查".into())
}
fn engine_error(msg: String) -> ApiError {
    if msg.starts_with("410:") {
        ApiError::gone()
    } else {
        ApiError(409, msg)
    }
}
fn visible(host: &Host, ws: &workspace::WorkspaceFile) -> ApiResult<Vec<ProjectEntry>> {
    let mut list = store::visible_entries(&host.root, ws).map_err(unavailable)?;
    list.retain(|p| {
        !p.path.trim().is_empty() && p.kind != "ssh" && Path::new(&p.path).is_absolute()
    });
    Ok(list)
}
// A corrupt workspace cannot safely be replaced by an empty hidden-project list.
fn workspace_for(host: &Host) -> ApiResult<workspace::WorkspaceFile> {
    match std::fs::read(workspace::state_file(&host.state)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| ApiError::gone()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
        Err(_) => Err(ApiError::gone()),
    }
}
fn project(host: &Host, id: &str) -> ApiResult<ProjectEntry> {
    visible(host, &workspace_for(host)?)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(ApiError::gone)
}
fn projects(host: &Host, read_only: bool, id: &str) -> ApiResult<Value> {
    let ws = workspace_for(host)?;
    let mut entries = visible(host, &ws)?;
    entries.sort_by_key(|p| (!p.pinned, p.sort_order));
    let projects: Vec<_> = entries
        .into_iter()
        .map(|p| json!({"id":p.id,"name":p.name,"ref":reference(id, &p.id, "")}))
        .collect();
    let mut cfg = settings::load(&host.state);
    cfg.acp_tools
        .sort_by_key(|t| t.id != cfg.default_acp_tool_id);
    let tools: Vec<_> = cfg
        .acp_tools
        .iter()
        .filter(|t| cfg.acp_enabled && t.enabled && t.protocol == "acp")
        .map(|t| json!({"id":t.id,"name":t.name}))
        .collect();
    Ok(
        json!({"scope":reference(id,"",""),"name":ws.device.name,"projects":projects,"readOnly":read_only,"acp":!tools.is_empty(),"acpTools":tools}),
    )
}
fn writable(s: &SessionView) -> bool {
    match s.backend.as_str() {
        "pi" => !s.file_path.is_empty(),
        "acp" => s.acp_resumable,
        _ => false,
    }
}
fn sessions(host: &Host, p: &ProjectEntry) -> ApiResult<Vec<SessionView>> {
    let ws = workspace_for(host)?;
    store::collect_selected_sessions(&host.root, &host.state, &ws, Some(false), false, |id| {
        id == p.id
    })
    .map_err(unavailable)
}
// Keep bookmarks local to a pairing without storing names, paths or session IDs on the phone.
fn reference(device: &str, project: &str, session: &str) -> String {
    let mut hash = Sha256::new();
    for part in [device, project, session] {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    BASE64_URL_SAFE_NO_PAD.encode(hash.finalize())
}
fn task_title<'a>(catalog: &'a str, runtime: &'a str, renamed: bool) -> &'a str {
    if !renamed && store::placeholder_title(catalog) && !store::placeholder_title(runtime) {
        runtime
    } else {
        catalog
    }
}

#[test]
fn task_title_only_fills_catalog_placeholders() {
    assert_eq!(task_title("新会话", "首问", false), "首问");
    assert_eq!(task_title("未命名会话", "新 ACP 会话", false), "未命名会话");
    assert_eq!(task_title("目录名称", "首问", false), "目录名称");
    assert_eq!(task_title("新会话", "首问", true), "新会话");
}

fn tasks(host: &Host, id: &str) -> ApiResult<Value> {
    let ws = workspace_for(host)?;
    let projects = visible(host, &ws)?;
    let mut live = chat::remote::tasks();
    live.extend(crate::acp::remote::tasks());
    live.retain(|t| {
        projects.iter().any(|p| {
            p.id == t.project
                && store::normalize_path_key(&p.path) == store::normalize_path_key(&t.cwd)
        })
    });
    if live.is_empty() {
        return Ok(json!({"tasks":[]}));
    }
    live.sort_by(|a, b| b.updated.total_cmp(&a.updated));
    let active: std::collections::HashSet<_> = live.iter().map(|t| t.project.as_str()).collect();
    let catalog =
        store::collect_selected_sessions(&host.root, &host.state, &ws, Some(false), false, |id| {
            active.contains(id)
        })
        .map_err(unavailable)?;
    let mut result = Vec::new();
    for t in live {
        let Some(s) = catalog
            .iter()
            .find(|s| s.project_id == t.project && s.backend == t.backend && s.id == t.session)
        else {
            continue;
        };
        let title = task_title(&s.title, &t.title, ws.session_titles.contains_key(&s.id));
        result.push(json!({"id":s.id,"ref":reference(id,&s.project_id,&s.id),"projectId":s.project_id,"title":title,"backend":s.backend,"readOnly":!writable(s),"status":t.status,"updatedAt":t.updated,"elapsedMs":t.elapsed_ms}));
    }
    Ok(json!({"tasks":result}))
}
fn list(host: &Host, p: &ProjectEntry, body: &Value, id: &str) -> ApiResult<Value> {
    let offset = body["offset"].as_u64().unwrap_or(0) as usize;
    let q = body["query"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    if q.len() > 2048 || q.split_whitespace().count() > 32 {
        return Err(ApiError::bad());
    }
    let selected = body
        .get("selected")
        .map(|v| {
            let keys = v
                .as_array()
                .filter(|a| a.len() <= 100)
                .ok_or_else(ApiError::bad)?;
            keys.iter()
                .enumerate()
                .map(|(i, key)| Ok((key.as_str().ok_or_else(ApiError::bad)?, i)))
                .collect::<ApiResult<std::collections::HashMap<_, _>>>()
        })
        .transpose()?;
    if selected.as_ref().is_some_and(|keys| keys.is_empty()) {
        return Ok(json!({"total":0, "sessions":[]}));
    }
    let mut list = sessions(host, p)?;
    if !q.is_empty() {
        list.retain(|s| {
            let fields = format!("{} {} {}", s.title, s.model, s.backend).to_lowercase();
            q.split_whitespace().all(|term| fields.contains(term))
        });
    }
    if let Some(ranks) = selected {
        let mut matches: Vec<_> = list
            .into_iter()
            .filter_map(|s| {
                let rank = *ranks.get(reference(id, &p.id, &s.id).as_str())?;
                Some((rank, s))
            })
            .collect();
        matches.sort_unstable_by_key(|entry| entry.0);
        list = matches.into_iter().map(|(_, s)| s).collect();
    }
    let total = list.len();
    let page: Vec<_> = list
        .iter()
        .skip(offset)
        .take(50)
        .map(|s| {
            json!({"id":s.id,"ref":reference(id,&p.id,&s.id),"projectId":p.id,"title":s.title,
        "updatedAt":s.updated_at,"backend":s.backend,"readOnly":!writable(s)})
        })
        .collect();
    Ok(json!({"total":total,"sessions":page}))
}
fn find(host: &Host, p: &ProjectEntry, body: &Value) -> ApiResult<SessionView> {
    let id = field(body, "sessionId")?;
    sessions(host, p)?
        .into_iter()
        .find(|s| s.id == id && s.project_id == p.id)
        .ok_or_else(ApiError::gone)
}
fn allowed_session(host: &Host, p: &ProjectEntry, s: &SessionView) -> ApiResult<()> {
    // Discovered ACP sessions have only a registry entry until the first successful session/load.
    if s.backend == "acp"
        && s.archive_path.is_empty()
        && s.acp_resumable
        && crate::acp::registry_sessions(&host.state)
            .iter()
            .any(|m| m.id == s.id && m.project_id == p.id && m.archive_path.is_empty())
    {
        return Ok(());
    }
    let archive = !s.archive_path.is_empty();
    let file = Path::new(if archive {
        &s.archive_path
    } else {
        &s.file_path
    })
    .canonicalize()
    .map_err(|_| ApiError::gone())?;
    let dirs = if archive {
        vec![
            host.root.join("acp-sessions"),
            crate::acp::archive_dir(&host.state),
        ]
    } else {
        vec![
            paths::pi_sessions_dir(),
            Path::new(&p.path).join(".pi/sessions"),
            host.state.join("imported-sessions"),
        ]
    };
    let ext = if archive { "json" } else { "jsonl" };
    if file.is_file()
        && file.extension().is_some_and(|e| e == ext)
        && dirs
            .iter()
            .any(|dir| dir.canonicalize().is_ok_and(|d| file.starts_with(d)))
    {
        Ok(())
    } else {
        Err(ApiError::gone())
    }
}
fn history_page(host: &Host, p: &ProjectEntry, body: &Value) -> ApiResult<Value> {
    let loaded_at = super::access::now() as f64;
    let s = find(host, p, body)?;
    allowed_session(host, p, &s)?;
    let archive = !s.archive_path.is_empty();
    if !archive && s.backend == "acp" && s.acp_resumable {
        return Ok(json!({"sessionId":s.id,"items":[],"start":0,"hasMore":false,"loadedAt":loaded_at}));
    }
    let before = body["beforeIndex"].as_u64().map(|v| v as usize);
    let mut out = history::read_timeline(
        if archive {
            &s.archive_path
        } else {
            &s.file_path
        },
        archive,
        Some(60),
        before,
        None,
    )
    .map_err(unavailable)?;
    out["cwd"] = json!("");
    out["sessionId"] = json!(s.id);
    out["loadedAt"] = json!(loaded_at);
    Ok(out)
}
pub(super) fn safe_path(rel: &str) -> bool {
    !rel.contains(['\\', ':', '\0'])
        && !rel.starts_with('/')
        && rel.trim() == rel
        && (rel.is_empty()
            || rel.split('/').all(|c| {
                !c.is_empty()
                    && !c.ends_with(['.', ' '])
                    && !c.eq_ignore_ascii_case(".git")
                    && !c.eq_ignore_ascii_case("git~1")
                    && !c.chars().any(char::is_control)
            }))
}
fn inspect(p: &ProjectEntry, op: &str, body: &Value) -> ApiResult<Value> {
    let root = Path::new(&p.path);
    let rel = body["path"].as_str().unwrap_or_default();
    if !safe_path(rel) {
        return Err(ApiError::bad());
    }
    if matches!(op, "tree" | "read") {
        transfer::existing(root, rel)?;
    }
    match op {
        "tree" => {
            let mut result = files::list_tree(root, rel).map_err(unavailable)?;
            if let Some(entries) = result["entries"].as_array_mut() {
                entries.retain(|e| e["path"].as_str().is_some_and(safe_path));
            }
            Ok(result)
        }
        "read" => files::read_file(root, rel).map_err(unavailable),
        "git" | "diff" => {
            let mut status = git::project_status(root).map_err(unavailable)?;
            if let Some(files) = status["files"].as_array_mut() {
                files.retain(|f| f["path"].as_str().is_some_and(safe_path));
            }
            if op == "git" {
                return Ok(status);
            }
            if rel.is_empty()
                || rel.contains(['*', '?', '['])
                || !status["files"]
                    .as_array()
                    .is_some_and(|fs| fs.iter().any(|f| f["path"] == rel))
            {
                return Err(ApiError::bad());
            }
            let path = root.join(rel);
            if path.try_exists().map_err(|_| ApiError::bad())? {
                let file = transfer::existing(root, rel)?;
                if !file.is_file()
                    || file.metadata().map_err(|_| ApiError::bad())?.len() > 8 * 1024 * 1024
                {
                    return Err(ApiError(413, "文件过大或不可读取".into()));
                }
            }
            git::diff(root, Some(rel)).map_err(unavailable)
        }
        _ => Err(ApiError::bad()),
    }
}
fn mark_favorites(models: &mut [Value], favorites: Vec<String>) {
    let keys: std::collections::HashSet<_> = favorites.into_iter().collect();
    for model in models {
        if let (Some(provider), Some(id)) = (model["provider"].as_str(), model["id"].as_str())
            && keys.contains(&format!("{provider}/{id}"))
        {
            model["favorite"] = json!(true);
        }
    }
}
#[cfg(test)]
#[test]
fn mobile_model_favorites_match_full_provider_and_id_without_exposing_other_keys() {
    let mut models = json!([{"provider":"a","id":"lab/x"},{"provider":"b","id":"lab/x"}]);
    mark_favorites(
        models.as_array_mut().unwrap(),
        vec!["b/lab/x".into(), "private/other".into()],
    );
    assert_eq!(
        models,
        json!([{"provider":"a","id":"lab/x"},{"provider":"b","id":"lab/x","favorite":true}])
    );
}
fn open(host: &Host, p: &ProjectEntry, id: &str, body: &Value, token: &str) -> ApiResult<Value> {
    let mut request = json!({"projectId":p.id,"cwd":p.path});
    if !body["sessionId"].is_null() {
        let s = find(host, p, body)?;
        if !writable(&s) {
            return Err(ApiError(403, "此会话仅支持阅读".into()));
        }
        allowed_session(host, p, &s)?;
        request["backend"] = json!(s.backend);
        request["sessionId"] = json!(s.id);
        if s.backend == "acp" {
            request["acpToolId"] = json!(s.acp_tool_id);
        } else {
            request["sessionFile"] = json!(s.file_path);
        }
    } else {
        let backend = field(body, "backend")?;
        if !matches!(backend, "pi" | "acp") {
            return Err(ApiError::bad());
        }
        request["backend"] = json!(backend);
        request["draftId"] = json!(format!("{id}:{}", field(body, "draftId")?));
        if backend == "acp" {
            let cfg = settings::load(&host.state);
            let selected = body["acpToolId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(&cfg.default_acp_tool_id);
            let tool = cfg
                .acp_tools
                .iter()
                .filter(|t| {
                    cfg.acp_enabled
                        && t.enabled
                        && t.protocol == "acp"
                        && (selected.is_empty() || t.id == selected)
                })
                .next()
                .ok_or_else(|| ApiError(409, "请在电脑上启用 ACP 工具".into()))?;
            request["acpToolId"] = json!(tool.id);
        }
    }
    let key = secret()?;
    host.authorize(token, "open")?;
    let mut out = engine::open(&request, &host.state).map_err(engine_error)?;
    if request["sessionId"].is_string() {
        let shared_session = out["reused"] == true || request["backend"] == "acp";
        let stale = match body["historyLoadedAt"].as_f64() {
            Some(since) => out["state"]["updatedAt"].as_f64().unwrap_or(0.0) > since + 0.5,
            None => true,
        };
        out["staleHistory"] = json!(shared_session && stale);
    }
    if request["backend"] == "pi"
        && let Some(models) = out["models"].as_array_mut()
    {
        mark_favorites(models, settings::load(&host.state).favorite_models);
    }
    let engine = out["engineId"].as_u64().ok_or_else(ApiError::gone)?;
    let h = Handle {
        key,
        owner: id.into(),
        project: p.id.clone(),
        cwd: p.path.clone(),
        backend: field(&request, "backend")?.into(),
        engine,
    };
    out["handle"] = json!(host.chat.lock().unwrap().attach(h));
    Ok(out)
}
fn action(host: &Host, id: &str, op: &str, b: &Value, token: &str) -> ApiResult<Value> {
    let h = host.chat.lock().unwrap().lookup(id, field(b, "handle")?)?;
    if project(host, &h.project)?.path != h.cwd {
        return Err(ApiError::gone());
    }
    let request = match op {
        "poll" => json!({"since":b["since"].as_u64().unwrap_or(0),"waitMs":b["waitMs"].as_u64().unwrap_or(0).min(5000),"throttleMs":b["throttleMs"].as_u64().unwrap_or(50).min(150)}),
        "send" => {
            let msg = b["message"].as_str().unwrap_or_default();
            if msg.len() > 256 * 1024 {
                return Err(ApiError(413, "消息过长".into()));
            }
            let images = chat::checked_images(b["images"].as_array().into_iter().flatten())
                .map_err(|m| ApiError(400, m))?;
            if images.is_empty() && msg.trim().is_empty() {
                return Err(ApiError::bad());
            }
            json!({"message":msg,"images":images})
        }
        "abort" => json!({}),
        "permission" => json!({"id":field(b,"id")?,"optionId":field(b,"optionId")?}),
        "answer" => json!({"id":field(b,"id")?,"answer":b["answer"]}),
        "model" => json!({"provider":field(b,"provider")?,"modelId":field(b,"modelId")?}),
        "thinking" => json!({"level":field(b,"level")?}),
        _ => return Err(ApiError::bad()),
    };
    let execute = || {
        host.authorize(token, op)?;
        let mut reply = engine::action(&h.backend, h.engine, op, &request).map_err(engine_error)?;
        if op == "poll"
            && h.backend == "acp"
            && let Some(req) = b["requestId"].as_str()
            && let Some(accepted) = host.chat.lock().unwrap().receipt(&h, req)
        {
            reply[if accepted {
                "acceptedRequestId"
            } else {
                "pendingRequestId"
            }] = json!(req);
        }
        if op == "poll"
            && let Some(session) = reply["state"]["sessionId"]
                .as_str()
                .filter(|s| !s.is_empty())
        {
            reply["sessionRef"] = json!(reference(id, &h.project, session));
        }
        Ok(reply)
    };
    if op != "send" {
        return execute();
    }
    let req = field(b, "requestId")?;
    if let Some(previous) = host.chat.lock().unwrap().begin(id, &h.key, req)? {
        return Ok(previous);
    }
    let result = execute();
    host.chat
        .lock()
        .unwrap()
        .finish(id, req, result.as_ref().ok().cloned());
    result
}

pub(super) fn dispatch(
    host: &Host,
    id: &str,
    rights: Rights,
    op: &str,
    b: &Value,
    token: &str,
) -> ApiResult<Value> {
    let mut result = match op {
        "ping" => Ok(json!({"ok":true,"scope":reference(id,"","")})),
        "projects" => projects(host, rights.read_only, id),
        "tasks" => tasks(host, id),
        "sessions" | "history" | "tree" | "read" | "git" | "diff" | "download" | "search"
        | "gitInfo" | "gitLog" => {
            let p = project(host, field(b, "projectId")?)?;
            match op {
                "sessions" => list(host, &p, b, id),
                "gitInfo" | "gitLog" => git_write::sync(Path::new(&p.path), op, b, || Ok(())),
                "history" => history_page(host, &p, b),
                "search" | "download" => transfer::read(Path::new(&p.path), op, b),
                "git" if rights.git_write => {
                    let mut status = inspect(&p, op, b)?;
                    if status["isRepo"] == true {
                        match git_write::summary(Path::new(&p.path)) {
                            Ok(summary) => status["write"] = summary,
                            Err(e) => status["writeError"] = json!(e.1),
                        }
                    }
                    Ok(status)
                }
                _ => inspect(&p, op, b),
            }
        }
        "termOpen" | "termPoll" | "termInput" | "termClose" => {
            rights.check(op)?;
            let p = project(host, field(b, "projectId")?)?;
            let mut auth = host.access()?;
            host.online()?;
            let (owner, current) = auth.identify(token)?;
            current.check(op)?;
            auth.consoles.run(&owner, current.expires_at, &p, op, b)
        }
        "upload" | "stage" | "unstage" | "commit" | "editRead" | "editSave" | "gitPull"
        | "gitPush" => {
            rights.check(op)?;
            let p = project(host, field(b, "projectId")?)?;
            let check = || {
                if project(host, &p.id)?.path != p.path {
                    return Err(ApiError::gone());
                }
                host.authorize(token, op)
            };
            let root = Path::new(&p.path);
            match op {
                "upload" => transfer::upload(root, b, check),
                "editRead" | "editSave" => edit::run(root, op, b, check),
                "gitPull" | "gitPush" => git_write::sync(root, op, b, check),
                _ => git_write::run(root, op, b, check),
            }
        }
        _ if rights.read_only => Err(ApiError(403, "此设备只有查看权限".into())),
        "open" => open(host, &project(host, field(b, "projectId")?)?, id, b, token),
        "poll" | "send" | "abort" | "permission" | "answer" | "model" | "thinking" => {
            action(host, id, op, b, token)
        }
        _ => Err(ApiError(404, "不支持的操作".into())),
    }?;
    if matches!(op, "projects" | "ping") {
        result["rights"] = json!(rights);
    }
    if matches!(op, "open" | "poll" | "model" | "thinking") {
        if let Some(obj) = result.as_object_mut() {
            obj.remove("engineId");
            obj.remove("runtimeId");
            obj.remove("commands");
            if op == "poll" {
                obj.remove("models");
            }
        }
        if let Some(state) = result["state"].as_object_mut() {
            state.remove("sessionFile");
        }
    }
    Ok(result)
}
