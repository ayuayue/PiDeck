//! Ephemeral, desktop-controlled grants. Neither the mobile listener nor the agent
//! listener can invoke the desktop control plane.
mod conversations;
mod delegations;
mod http;
mod mcp;
mod query;
#[cfg(test)]
mod tests;

use super::{ProjectEntry, shared_catalog::Catalog};
use crate::codes::nonce;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    thread::JoinHandle,
};
use tokio::sync::{Semaphore, oneshot};

fn local_project(p: &ProjectEntry) -> bool {
    p.kind == "local" && p.environment == "native" && Path::new(&p.path).is_dir()
}

struct Binding {
    path: String,
    target: PathBuf,
    public_id: String,
}

struct Grant {
    id: String,
    name: String,
    digest: [u8; 32],
    // Desktop-only observations, discarded with the grant. No request history or token.
    rest_projects_seen: AtomicBool,
    mcp_tools_seen: AtomicBool,
    projects: BTreeMap<String, Binding>,
    read_history: bool,
    include_tool_output: bool,
    conversations: Option<Mutex<conversations::Book>>,
    delegations: Option<Mutex<delegations::Book>>,
}

impl Grant {
    fn allows(&self, p: &ProjectEntry) -> bool {
        self.projects.get(&p.id).is_some_and(|b| {
            b.path == p.path
                && local_project(p)
                && Path::new(&p.path)
                    .canonicalize()
                    .is_ok_and(|path| path == b.target)
        })
    }

    fn desktop_view(&self, details: bool) -> Result<Value, String> {
        let mut view = json!({
            "id":self.id,"name":self.name,"projectIds":self.projects.keys().collect::<Vec<_>>(),
            "restProjectsSeen":self.rest_projects_seen.load(Ordering::Relaxed),
            "mcpToolsSeen":self.mcp_tools_seen.load(Ordering::Relaxed),
            "readHistory":self.read_history,"includeToolOutput":self.include_tool_output,
            "sendMessages":self.conversations.is_some(),"delegateTasks":self.delegations.is_some()
        });
        if let Some(book) = &self.conversations {
            let book = book.lock().map_err(|_| "调用状态异常")?;
            view["messageLimit"] = json!(book.limit);
            view["messageCount"] = json!(book.count());
            if details {
                view["requests"] = book.activity(self)?;
            }
        }
        if let Some(book) = &self.delegations {
            let book = book.lock().map_err(|_| "委派状态异常")?;
            view["pendingCount"] = json!(book.pending());
            if details {
                view["delegations"] = book.activity();
            }
        }
        Ok(view)
    }

    fn issue(body: &Value, catalog: &Catalog<'_>) -> Result<(Self, String), String> {
        let name = body["name"].as_str().unwrap_or_default().trim();
        if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
            return Err("请输入 1–64 个字符的 Agent 名称".into());
        }
        let flag = |key: &str| match body.get(key) {
            None => Ok(false),
            Some(Value::Bool(value)) => Ok(*value),
            _ => Err("授权选项无效"),
        };
        let read_history = flag("readHistory")?;
        let include_tool_output = flag("includeToolOutput")?;
        if include_tool_output && !read_history {
            return Err("包含工具输出需要先允许读取会话正文".into());
        }
        let conversations = if flag("sendMessages")? {
            Some(Mutex::new(conversations::Book::new(
                body.get("messageLimit"),
            )?))
        } else if body.get("messageLimit").is_some() {
            return Err("设置发送上限需要先允许发送消息".into());
        } else {
            None
        };
        let ids = body["projectIds"]
            .as_array()
            .filter(|a| (1..=100).contains(&a.len()))
            .ok_or("请选择 1–100 个项目")?;
        let mut projects = BTreeMap::new();
        for id in ids {
            let p = catalog
                .project(id.as_str().ok_or("项目无效")?)
                .map_err(|_| "项目已不可用")?;
            let target = Path::new(&p.path)
                .canonicalize()
                .ok()
                .filter(|path| path.is_dir())
                .ok_or("项目目录不可用")?;
            projects.insert(
                p.id.clone(),
                Binding {
                    path: p.path.clone(),
                    target,
                    public_id: nonce()?,
                },
            );
        }
        let token = nonce()?;
        Ok((
            Self {
                id: nonce()?,
                name: name.into(),
                digest: Sha256::digest(token.as_bytes()).into(),
                rest_projects_seen: AtomicBool::new(false),
                mcp_tools_seen: AtomicBool::new(false),
                projects,
                read_history,
                include_tool_output,
                conversations,
                delegations: flag("delegateTasks")?.then(Mutex::default),
            },
            token,
        ))
    }
}

struct Host {
    root: PathBuf,
    state: PathBuf,
    authority: String,
    grants: Mutex<Vec<Arc<Grant>>>,
    streams: Arc<Semaphore>,
}

impl Host {
    fn identify(&self, digest: &[u8; 32]) -> Option<Arc<Grant>> {
        self.grants
            .lock()
            .ok()?
            .iter()
            .find(|g| &g.digest == digest)
            .cloned()
    }
}

struct Service {
    host: Arc<Host>,
    stop: Option<oneshot::Sender<()>>,
    server: Option<JoinHandle<()>>,
}

impl Service {
    fn start(root: &Path, state: &Path) -> Result<Self, String> {
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| "无法监听本机地址")?;
        listener
            .set_nonblocking(true)
            .map_err(|_| "初始化本机监听失败")?;
        let host = Arc::new(Host {
            root: root.into(),
            state: state.into(),
            authority: listener
                .local_addr()
                .map_err(|_| "无法读取监听地址")?
                .to_string(),
            grants: Mutex::default(),
            // Keep connection slots available for cancellation and polling.
            streams: Arc::new(Semaphore::new(12)),
        });
        let (stop, rx) = oneshot::channel();
        let server = http::listen(listener, host.clone(), rx)?;
        Ok(Self {
            host,
            stop: Some(stop),
            server: Some(server),
        })
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        if let Ok(mut grants) = self.host.grants.lock() {
            for grant in grants.drain(..) {
                grant.cancel_delegations();
            }
        }
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(server) = self.server.take() {
            let _ = server.join();
        }
    }
}

static MANAGER: OnceLock<Mutex<Manager>> = OnceLock::new();

#[derive(Default)]
struct Manager(Option<Service>);

impl Manager {
    fn host(&self, root: &Path, state: &Path) -> Option<Arc<Host>> {
        let s = self.0.as_ref()?;
        (s.host.root == root && s.host.state == state && !s.server.as_ref()?.is_finished())
            .then(|| s.host.clone())
    }

    fn pending(&self, root: &Path, state: &Path) -> Result<Value, String> {
        let mut count = 0;
        let mut result = json!({});
        if let Some(host) = self.host(root, state) {
            let grants = host.grants.lock().map_err(|_| "授权状态异常")?.clone();
            for grant in grants {
                if let Some(book) = &grant.delegations {
                    let n = book.lock().map_err(|_| "委派状态异常")?.pending();
                    if n > 0 && count == 0 {
                        result["grantId"] = json!(grant.id);
                    }
                    count += n;
                }
            }
        }
        result["pendingCount"] = json!(count);
        Ok(result)
    }

    fn command(
        &mut self,
        op: &str,
        body: &Value,
        root: &Path,
        state: &Path,
    ) -> Result<Value, String> {
        // The shell reads this frequently. Never reload the catalog or alter service state.
        if op == "pending" {
            return self.pending(root, state);
        }
        if self.0.is_some() && self.host(root, state).is_none() {
            self.0 = None;
        }
        match op {
            "stop" => self.0 = None,
            "start" if self.0.is_none() => self.0 = Some(Service::start(root, state)?),
            "start" | "status" | "grant" | "revoke" | "activity" | "cancelRequest"
            | "approveDelegation" | "rejectDelegation" | "cancelDelegation" => (),
            _ => return Err("不支持的 Agent API 操作".into()),
        }
        let Some(service) = &self.0 else {
            if !matches!(op, "stop" | "status" | "revoke") {
                return Err("请先启动本机服务".into());
            }
            return Ok(json!({"running":false,"origin":"","projects":[],"grants":[]}));
        };
        let host = &service.host;
        // Revoke before touching disk, even if a project directory is slow or unavailable.
        if op == "revoke" {
            let id = body["id"].as_str().ok_or("授权无效")?;
            let mut grants = host.grants.lock().map_err(|_| "授权状态异常，请停止服务")?;
            if let Some(index) = grants.iter().position(|g| g.id == id) {
                let grant = grants.remove(index);
                drop(grants);
                grant.cancel_delegations();
            }
        }
        // Desktop cancellation must still work if a project has since disappeared.
        let details = if matches!(
            op,
            "activity"
                | "cancelRequest"
                | "approveDelegation"
                | "rejectDelegation"
                | "cancelDelegation"
        ) {
            let id = body["id"].as_str().ok_or("授权无效")?;
            let grant = host
                .grants
                .lock()
                .map_err(|_| "授权状态异常，请停止服务")?
                .iter()
                .find(|g| g.id == id)
                .cloned()
                .ok_or("授权已失效")?;
            if op == "activity" {
                if grant.conversations.is_none() && grant.delegations.is_none() {
                    return Err("该授权没有调用记录".into());
                }
            } else if op == "cancelRequest" {
                let book = grant.conversations.as_ref().ok_or("该授权不允许发送消息")?;
                let request = body["requestId"].as_str().ok_or("请求标识无效")?;
                book.lock()
                    .map_err(|_| "调用状态异常")?
                    .cancel(request)
                    .map_err(|_| "未找到该授权的请求")?;
            } else {
                let request = body["requestId"].as_str().ok_or("请求标识无效")?;
                host.review(&grant, op, request)?;
            }
            Some(id)
        } else {
            None
        };
        let catalog = Catalog::load(root, state, local_project).ok();
        let mut view = json!({"running":true,"origin":format!("http://{}",host.authority),
            "projects":catalog.iter().flat_map(Catalog::projects).map(|p|json!({"id":p.id,"name":p.name})).collect::<Vec<_>>()});
        let issued = if op == "grant" {
            Some(Grant::issue(
                body,
                catalog.as_ref().ok_or("项目列表不可用")?,
            )?)
        } else {
            None
        };
        let mut grants = host.grants.lock().map_err(|_| "授权状态异常，请停止服务")?;
        if let Some((grant, token)) = issued {
            if grants.len() >= 100 {
                return Err("请先撤销不再使用的授权".into());
            }
            grants.push(Arc::new(grant));
            view["token"] = json!(token);
        }
        let snapshot = grants.clone();
        drop(grants);
        view["grants"] = Value::Array(
            snapshot
                .iter()
                .map(|g| g.desktop_view(details == Some(g.id.as_str())))
                .collect::<Result<_, _>>()?,
        );
        Ok(view)
    }
}

pub(super) fn device_tasks(root: &Path, state: &Path, catalog: &Catalog<'_>) -> Vec<Value> {
    let host = MANAGER.get().and_then(|m| m.lock().ok()?.host(root, state));
    host.map(|h| h.device_tasks(catalog)).unwrap_or_default()
}

pub(super) fn desktop(op: &str, body: &Value, root: &Path, state: &Path) -> Result<Value, String> {
    MANAGER
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| "本机服务异常")?
        .command(op, body, root, state)
}
