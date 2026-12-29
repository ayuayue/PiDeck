//! NSH desktop-only control plane. The network listener has no store dispatcher.
mod access;
mod console;
mod edit;
mod engine;
mod gateway;
mod git_write;
mod http;
mod tailscale;
#[cfg(test)]
mod tests;
mod transfer;

use access::Access;
use serde_json::{Value, json};
use std::{
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, mpsc},
    thread,
    time::Duration,
};
use tailscale::Serve;

#[derive(Debug)]
struct ApiError(u16, String);
type ApiResult<T> = Result<T, ApiError>;
impl ApiError {
    fn unauthorized() -> Self {
        Self(401, "请重新配对".into())
    }
    fn bad() -> Self {
        Self(400, "请求参数无效".into())
    }
    fn gone() -> Self {
        Self(410, "会话已关闭，请重新打开".into())
    }
}
impl From<String> for ApiError {
    fn from(s: String) -> Self {
        Self(500, s)
    }
}

struct Host {
    root: PathBuf,
    state: PathBuf,
    origin: String,
    access: Mutex<Access>,
    chat: Mutex<gateway::Bindings>,
    issue: Mutex<Option<String>>,
    verified_at: std::sync::atomic::AtomicU64,
}
impl Host {
    fn access(&self) -> Result<std::sync::MutexGuard<'_, Access>, String> {
        self.access
            .lock()
            .map_err(|_| "授权状态异常，请停止服务".into())
    }
    fn online(&self) -> ApiResult<()> {
        let verified = self.verified_at.load(std::sync::atomic::Ordering::Acquire);
        if verified == 0 {
            return Err(ApiError(503, "正在等待 Tailscale 恢复连接".into()));
        }
        // Wall time includes sleep even on platforms where monotonic timers stop during suspend.
        if access::now()
            .checked_sub(verified)
            .is_none_or(|ms| ms >= 30_000)
        {
            return Err(ApiError(503, "正在重新检查远程连接，请稍候".into()));
        }
        Ok(())
    }
    fn authorize(&self, token: &str, op: &str) -> ApiResult<()> {
        self.online()?;
        self.access()?.identify(token)?.1.check(op)
    }
    fn fail(&self, reason: String) {
        if let Ok(mut auth) = self.access() {
            auth.stop();
        }
        *self.issue.lock().unwrap() = Some(reason);
    }
}

fn addresses() -> Vec<Ipv4Addr> {
    let mut list: Vec<_> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.ip() {
            std::net::IpAddr::V4(ip) if ip.is_private() => Some(ip),
            _ => None,
        })
        .collect();
    list.sort_unstable();
    list.dedup();
    list
}

struct Service {
    host: Arc<Host>,
    stop: mpsc::Sender<()>,
    supervisor: Option<thread::JoinHandle<()>>,
}

impl Service {
    fn start(root: &Path, state: &Path, lan: Option<Ipv4Addr>) -> Result<Self, String> {
        let mut access = Access::load(state.join("remote-devices.json"))?;
        let listener = TcpListener::bind((lan.unwrap_or(Ipv4Addr::LOCALHOST), 0))
            .map_err(|_| "无法监听本机地址")?;
        let addr = listener.local_addr().map_err(|_| "无法读取监听地址")?;
        listener
            .set_nonblocking(true)
            .map_err(|_| "初始化远程监听失败")?;
        let mut serve = if lan.is_none() {
            Some(Serve::start(addr.port())?)
        } else {
            None
        };
        let origin = match &serve {
            Some(s) => s.origin().to_owned(),
            None => format!("http://{addr}"),
        };
        access.start(&origin)?;
        let host = Arc::new(Host {
            root: root.into(),
            state: state.into(),
            origin,
            access: Mutex::new(access),
            chat: Mutex::default(),
            issue: Mutex::default(),
            verified_at: access::now().into(),
        });
        let (stop, rx) = mpsc::channel();
        let (cancel, shutdown) = tokio::sync::oneshot::channel();
        let server = http::listen(listener, host.clone(), shutdown)?;
        let monitor = host.clone();
        let supervisor = thread::Builder::new()
            .name("remote-health".into())
            .spawn(move || {
                while let Err(mpsc::RecvTimeoutError::Timeout) =
                    rx.recv_timeout(Duration::from_secs(10))
                {
                    if let Ok(mut auth) = monitor.access() {
                        auth.expire();
                    }
                    // A check that straddled sleep cannot establish freshness after waking.
                    let started = access::now();
                    let health = if server.is_finished() {
                        Err("远程监听已结束".into())
                    } else if let Some(s) = serve.as_mut() {
                        s.check()
                    } else if lan.is_some_and(|ip| !ip.is_loopback() && !addresses().contains(&ip))
                    {
                        Err("局域网地址已改变，请重新连接".into())
                    } else {
                        Ok(true)
                    };
                    match health {
                        Ok(online) => monitor.verified_at.store(
                            if online { started } else { 0 },
                            std::sync::atomic::Ordering::Release,
                        ),
                        Err(reason) => {
                            monitor.fail(reason);
                            break;
                        }
                    }
                }
                let _ = cancel.send(());
                drop(serve);
                let _ = server.join();
            })
            .map_err(|_| "无法启动远程监控")?;
        Ok(Self {
            host,
            stop,
            supervisor: Some(supervisor),
        })
    }
}
impl Drop for Service {
    fn drop(&mut self) {
        if let Ok(mut access) = self.host.access() {
            access.stop();
        }
        let _ = self.stop.send(());
        // A slow CLI check must not leave the listener accepting authorized work.
        if let Some(handle) = self.supervisor.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Default)]
struct Manager {
    service: Option<Service>,
    diagnostic: Option<String>,
    issue: Option<String>,
    lan: bool,
}

impl Manager {
    fn command(
        &mut self,
        op: &str,
        data: &Value,
        root: &Path,
        state: &Path,
    ) -> Result<Value, String> {
        if let Some(s) = &self.service {
            let failure = s.host.issue.lock().unwrap().take();
            if failure.is_some() || s.supervisor.as_ref().is_some_and(|t| t.is_finished()) {
                self.issue = failure.or_else(|| Some("远程服务意外结束".into()));
                self.service = None;
            }
        }
        let available = addresses();
        match op {
            "status" => (),
            "diagnose" => {
                self.diagnostic = Some(match data["mode"].as_str() {
                    Some("lan") => {
                        let selected = data["address"]
                            .as_str()
                            .and_then(|s| s.parse::<Ipv4Addr>().ok());
                        if available.is_empty() {
                            "未检测到私网 IPv4 地址。请先连接可信 Wi-Fi 或有线网络，再重新检测。"
                                .into()
                        } else if !selected.is_some_and(|ip| available.contains(&ip)) {
                            "请选择当前网卡的私网 IPv4 地址。若刚切换网络，请停用后重新启用并扫码。"
                                .into()
                        } else {
                            "所选地址在本机可用。请确认手机与电脑在同一可信局域网，路由器未隔离设备，防火墙允许 PiDeck 在专用网络接收连接。局域网授权一小时后失效。".into()
                        }
                    }
                    _ if self.service.is_some() && !self.lan => {
                        let host = &self.service.as_ref().unwrap().host;
                        match host.online() {
                            Err(e) => e.1,
                            Ok(()) => "私网服务正在运行。若手机无法打开，请确认两端均已连接同一 Tailscale 网络，且访问策略允许 TCP 18443。".into(),
                        }
                    }
                    _ => tailscale::diagnose().unwrap_or_else(|e| e),
                });
            }
            "start" => {
                if self.service.is_some() {
                    return Err("请先关闭现有连接".into());
                }
                let lan = match data["mode"].as_str() {
                    Some("tailscale") => None,
                    Some("lan") => Some(
                        available
                            .iter()
                            .find(|ip| data["address"] == ip.to_string())
                            .copied()
                            .ok_or("请选择本机当前可用的私网 IPv4 地址")?,
                    ),
                    _ => return Err("未知的连接类型".into()),
                };
                self.lan = lan.is_some();
                self.issue = None;
                self.diagnostic = None;
                match Service::start(root, state, lan) {
                    Ok(s) => self.service = Some(s),
                    Err(e) => self.issue = Some(e),
                }
            }
            "stop" => {
                self.service = None;
                self.issue = None;
                self.diagnostic = None;
            }
            "update" | "revoke" => {
                let id = data["id"].as_str().ok_or("缺少设备标识")?;
                let change = |auth: &mut Access| {
                    if op == "update" {
                        auth.update(id, data)
                    } else {
                        auth.revoke(id)
                    }
                };
                if let Some(s) = &self.service {
                    change(&mut *s.host.access()?)?;
                } else {
                    change(&mut Access::load(state.join("remote-devices.json"))?)?;
                }
            }
            "refresh" | "decide" => {
                let id = data["id"].as_str().unwrap_or_default();
                if let Some(s) = &self.service {
                    let mut auth = s.host.access()?;
                    match op {
                        "refresh" => auth.refresh()?,
                        _ => auth.decide(id, data["allow"] == true, data["readOnly"] != false)?,
                    }
                } else {
                    return Err("请先启动远程连接".into());
                }
            }
            _ => return Err("未知远程操作".into()),
        }
        let mut view = json!({"running":self.service.is_some(),"addresses":available,
            "mode":if self.lan{"lan"}else{"tailscale"}});
        if let Some(issue) = &self.issue {
            view["issue"] = json!(issue);
        }
        if let Some(diag) = &self.diagnostic {
            view["diagnostic"] = json!(diag);
        }
        if let Some(s) = &self.service {
            if let Err(e) = s.host.online() {
                view["issue"] = json!(e.1);
            }
            view["url"] = json!(s.host.origin);
            s.host.access()?.status(&mut view);
        } else {
            Access::load(state.join("remote-devices.json"))?.status(&mut view);
        }
        Ok(view)
    }
}

pub(super) fn desktop(op: &str, body: &Value, root: &Path, state: &Path) -> Result<Value, String> {
    static MANAGER: OnceLock<Mutex<Manager>> = OnceLock::new();
    MANAGER
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| "远程服务异常")?
        .command(op, body, root, state)
}
