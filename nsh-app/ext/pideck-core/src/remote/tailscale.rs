//! 只租用 Tailscale 前台 Serve。释放子进程即退租，不对共享配置执行 off 或 reset。

mod cli;
pub(super) mod guard;
#[cfg(test)]
mod tests;

use serde_json::{Map, Value};
use std::thread;
use std::time::{Duration, Instant};

const OFFLINE: &str = "Tailscale 未登录或不在线。请打开桌面客户端，登录并连接后重试。";
const DNS_ERROR: &str =
    "未获取到有效的 Tailscale 设备域名。请在管理控制台的 DNS 页面开启 MagicDNS 和 HTTPS 证书。";
const CONFLICT: &str = "Tailscale 的 18443 端口已有规则或启用了 Funnel。请检查 Serve 配置并释放此端口，PiDeck 不会修改已有规则。";
const INVALID: &str = "无法确认 Tailscale Serve 配置。请更新 Tailscale 客户端和命令行工具后重试。";
const AUTH: &str = "未能建立 Tailscale 私有 HTTPS 入口。请在管理控制台开启 MagicDNS 和 HTTPS 证书，完成 Serve 授权后重试。";
const CHANGED: &str = "Tailscale 设备或私有 HTTPS 映射已变化，请重新连接。";
const STOPPED: &str = "Tailscale Serve 已停止，请重新连接。";
const STATUS_TIMEOUT: Duration = Duration::from_secs(5);
const RULE_TIMEOUT: Duration = Duration::from_millis(3500);

#[derive(PartialEq)]
struct Node {
    id: String,
    dns: String,
}

fn node(status: &Value) -> Result<Node, String> {
    if status["Self"]["Online"] != true {
        return Err(OFFLINE.into());
    }
    identity(status)
}

fn identity(status: &Value) -> Result<Node, String> {
    let me = &status["Self"];
    let id = me["ID"].as_str().unwrap_or_default();
    if status["BackendState"] != "Running" || !me["Online"].is_boolean() || id.trim().is_empty() {
        return Err(OFFLINE.into());
    }
    let raw = me["DNSName"].as_str().ok_or(DNS_ERROR)?;
    let dns = raw.strip_suffix('.').unwrap_or(raw).to_ascii_lowercase();
    let prefix = dns.strip_suffix(".ts.net").ok_or(DNS_ERROR)?;
    if dns.len() > 253 || !prefix.contains('.') || !prefix.split('.').all(valid_label) {
        return Err(DNS_ERROR.into());
    }
    Ok(Node { id: id.into(), dns })
}

fn valid_label(s: &str) -> bool {
    (1..=63).contains(&s.len())
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn table<'a>(site: &'a Value, key: &str) -> Result<&'a Map<String, Value>, String> {
    static EMPTY: std::sync::LazyLock<Map<String, Value>> = std::sync::LazyLock::new(Map::new);
    match &site[key] {
        Value::Null => Ok(&EMPTY),
        Value::Object(map) => Ok(map),
        _ => Err(INVALID.into()),
    }
}

fn only<'a>(obj: &'a Value, key: &str) -> Result<&'a Value, String> {
    obj.as_object()
        .filter(|map| map.len() == 1)
        .and_then(|map| map.get(key))
        .ok_or_else(|| CONFLICT.into())
}

/// 启动前所有占用均视为冲突；启动后只认唯一的前台会话，持久规则即使目标相同也不能接管。
fn mapping<'a>(
    config: &'a Value,
    dns: &str,
    target: Option<&str>,
) -> Result<Option<&'a str>, String> {
    if config.is_null() {
        return Ok(None);
    }
    if !config.is_object() {
        return Err(INVALID.into());
    }
    let sessions = table(config, "Foreground")?;
    if sessions.contains_key("") {
        return Err(INVALID.into());
    }
    let mut found = None;
    let sites =
        std::iter::once(("", config)).chain(sessions.iter().map(|(id, site)| (id.as_str(), site)));
    for (id, site) in sites {
        if !site.is_object() || (!id.is_empty() && !table(site, "Foreground")?.is_empty()) {
            return Err(INVALID.into());
        }
        if table(site, "AllowFunnel")?
            .keys()
            .any(|key| key.ends_with(":18443"))
        {
            return Err(CONFLICT.into());
        }
        let tcp = table(site, "TCP")?.get("18443");
        let mut web = table(site, "Web")?
            .iter()
            .filter(|(key, _)| key.ends_with(":18443"));
        let entry = web.next();
        if tcp.is_none() && entry.is_none() {
            continue;
        }
        let (Some(target), Some(tcp), Some((address, host))) = (target, tcp, entry) else {
            return Err(CONFLICT.into());
        };
        if id.is_empty()
            || found.is_some()
            || web.next().is_some()
            || address != &format!("{dns}:18443")
            || only(tcp, "HTTPS")? != true
        {
            return Err(CONFLICT.into());
        }
        let root = only(only(host, "Handlers")?, "/")?;
        let proxy = only(root, "Proxy")?.as_str().ok_or(CONFLICT)?;
        if proxy.strip_suffix('/').unwrap_or(proxy) != target {
            return Err(CONFLICT.into());
        }
        found = Some(id);
    }
    Ok(found)
}

trait Foreground: Send {
    fn exited(&mut self) -> Result<bool, String>;
}

trait Cli: Send {
    fn query(&self, args: &[&str], timeout: Duration) -> Result<Value, String>;
    fn launch(&self, args: &[&str]) -> Result<Box<dyn Foreground>, String>;
}

fn probe(cli: &dyn Cli, timeout: Duration) -> Result<Node, String> {
    node(&cli.query(&["status", "--json"], timeout.min(STATUS_TIMEOUT))?)
}

fn rules(cli: &dyn Cli, timeout: Duration) -> Result<Value, String> {
    cli.query(&["serve", "status", "--json"], timeout.min(RULE_TIMEOUT))
}

fn preflight(cli: &dyn Cli) -> Result<Node, String> {
    let device = probe(cli, STATUS_TIMEOUT)?;
    mapping(&rules(cli, RULE_TIMEOUT)?, &device.dns, None)?;
    Ok(device)
}

/// 只检查本机状态与端口，不输出节点标识、认证链接或 CLI 原文。
pub(super) fn diagnose() -> Result<String, String> {
    preflight(&cli::discover()?)?;
    Ok("Tailscale 已登录且在线，18443 端口可用。首次连接可能需要管理员开启 HTTPS 证书并授权 Serve。".into())
}

pub(super) struct Serve {
    cli: Box<dyn Cli>,
    child: Option<Box<dyn Foreground>>,
    device: Node,
    target: String,
    origin: String,
    session: String,
    offline_checks: u8,
}

impl Serve {
    pub(super) fn start(port: u16) -> Result<Self, String> {
        Self::open(Box::new(cli::discover()?), port, Duration::from_secs(12))
    }

    fn open(cli: Box<dyn Cli>, port: u16, timeout: Duration) -> Result<Self, String> {
        if port == 0 {
            return Err("本地服务端口无效，请重新连接。".into());
        }
        let device = preflight(cli.as_ref())?;
        let target = format!("http://127.0.0.1:{port}");
        let origin = format!("https://{}:18443", device.dns);
        let child = cli.launch(&["serve", "--https=18443", &target])?;
        let mut serve = Self {
            cli,
            child: Some(child),
            device,
            target,
            origin,
            session: String::new(),
            offline_checks: 0,
        };
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = || deadline.saturating_duration_since(Instant::now());
            if remaining().is_zero() {
                return Err(AUTH.into());
            }
            if serve.exited()? {
                return Err(AUTH.into());
            }
            let status = rules(serve.cli.as_ref(), remaining())?;
            if let Some(id) = mapping(&status, &serve.device.dns, Some(&serve.target))? {
                serve.verify(remaining())?;
                serve.session = id.into();
                return Ok(serve);
            }
            thread::sleep(remaining().min(Duration::from_millis(250)));
        }
    }

    pub(super) fn origin(&self) -> &str {
        &self.origin
    }

    fn exited(&mut self) -> Result<bool, String> {
        self.child.as_mut().ok_or(STOPPED)?.exited()
    }

    fn verify(&mut self, timeout: Duration) -> Result<(), String> {
        if probe(self.cli.as_ref(), timeout)? != self.device || self.exited()? {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    /// 失败时立即释放租约，即使上层暂时保留 Serve 也不会继续提供入口。
    pub(super) fn check(&mut self) -> Result<bool, String> {
        let result = self.revalidate();
        if result.is_err() {
            self.child = None;
        }
        result
    }

    fn revalidate(&mut self) -> Result<bool, String> {
        if self.exited()? {
            return Err(STOPPED.into());
        }
        let status = rules(self.cli.as_ref(), RULE_TIMEOUT)?;
        if mapping(&status, &self.device.dns, Some(&self.target))? != Some(self.session.as_str()) {
            return Err(CHANGED.into());
        }
        let status = self.cli.query(&["status", "--json"], STATUS_TIMEOUT)?;
        if identity(&status)? != self.device || self.exited()? {
            return Err(CHANGED.into());
        }
        // After sleep the original node and lease can still be valid while the link reconnects.
        if status["Self"]["Online"] == false {
            self.offline_checks += 1;
            if self.offline_checks > 3 {
                return Err(OFFLINE.into());
            }
            return Ok(false);
        }
        self.offline_checks = 0;
        Ok(true)
    }
}
