//! Desktop network policy. Never change the host environment or write credentials to settings.
pub(crate) mod http;
#[cfg(any(windows, test))]
mod system;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, env, fs, path::Path, process::Command, sync::Mutex};
use url::Url;

const FILE: &str = "nsh-network.json";
const SCOPES: [&str; 6] = ["pi", "acp", "models", "packages", "git", "app"];
const PROXY_VARS: [&str; 4] = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"];

#[derive(Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    id: String,
    name: String,
    url: String,
    username_env: String,
    password_env: String,
    wsl_host: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Config {
    mode: String,
    active: String,
    profiles: Vec<Profile>,
    bypass: String,
    local: bool,
    rules: BTreeMap<String, String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            mode: "auto".into(),
            active: String::new(),
            profiles: vec![],
            bypass: String::new(),
            local: true,
            rules: BTreeMap::new(),
        }
    }
}

fn valid_scope(scope: &str) -> bool {
    SCOPES.contains(&scope)
        || matches!(scope.split_once(':'), Some(("provider" | "acp", id)) if !id.trim().is_empty() && id.len()<=256 && !id.contains(char::is_control))
}

fn parse_proxy(raw: &str, manual: bool) -> Result<Url, String> {
    let error = "代理地址应为 http://、https:// 或 socks5://主机:端口，不含凭据和路径";
    let url = Url::parse(raw).map_err(|_| error)?;
    let authority = raw.split_once("://").ok_or(error)?.1.trim_end_matches('/');
    if !matches!(url.scheme(), "http" | "https" | "socks5")
        || !url.has_host()
        || url.port_or_known_default() == Some(0)
        || raw.contains(['\\', '?', '#'])
        || raw.contains(char::is_whitespace)
        || authority.contains('/')
        || (manual
            && (authority.contains('@')
                || authority
                    .rsplit_once(':')
                    .and_then(|(_, p)| p.parse::<u16>().ok())
                    .is_none()))
        || (url.scheme() == "socks5" && url.port().is_none())
    {
        return Err(error.into());
    }
    Ok(url)
}

impl Profile {
    fn endpoint(&self, wsl: bool, credentials: bool) -> Result<Url, String> {
        let mut url = parse_proxy(&self.url, true)?;
        if !self.wsl_host.is_empty() && wsl {
            if self.wsl_host.contains(['/', '@', '?', '#', '\\'])
                || self.wsl_host.contains(char::is_whitespace)
                || url::Host::parse(&self.wsl_host).is_err()
            {
                return Err("WSL 主机地址不能包含协议、路径或端口".into());
            }
            url.set_host(Some(&self.wsl_host))
                .map_err(|_| "无效的 WSL 主机地址")?;
        }
        if !self.username_env.is_empty() || !self.password_env.is_empty() {
            for name in [&self.username_env, &self.password_env] {
                if !name.starts_with("PIDECK_PROXY_")
                    || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                {
                    return Err("请成对填写 PIDECK_PROXY_ 开头的用户名和密码环境变量名".into());
                }
            }
            if credentials {
                let read = |k: &str| {
                    env::var(k)
                        .ok()
                        .filter(|v| !v.is_empty() && !v.contains(char::is_control))
                        .ok_or("代理认证环境变量缺失或无效")
                };
                let user = read(&self.username_env)?;
                let pass = read(&self.password_env)?;
                url.set_username(&user.replace('%', "%25"))
                    .map_err(|_| "代理用户名无效")?;
                url.set_password(Some(&pass.replace('%', "%25")))
                    .map_err(|_| "代理密码无效")?;
            }
        }
        Ok(url)
    }
}

fn environment(key: &str) -> Option<String> {
    [key.to_lowercase(), key.to_owned()]
        .into_iter()
        .filter_map(|k| env::var(k).ok())
        .find(|v| !v.trim().is_empty())
}

fn detect(
    protocol: &str,
    get: impl Fn(&str) -> Option<String>,
    system: impl FnOnce(&str) -> Option<String>,
) -> Option<(String, String)> {
    let first = if protocol == "http" {
        "HTTP_PROXY"
    } else {
        "HTTPS_PROXY"
    };
    for key in [first, "ALL_PROXY", "HTTP_PROXY"] {
        if let Some(value) = get(key).filter(|v| !v.trim().is_empty()) {
            return Some((value, format!("环境变量 {key}")));
        }
    }
    system(protocol).map(|proxy| (proxy, "Windows 手动代理".into()))
}

fn automatic(protocol: &str) -> Option<(String, String)> {
    #[cfg(windows)]
    let system = system::system_proxy;
    #[cfg(not(windows))]
    let system = |_: &str| None;
    detect(protocol, environment, system)
}

fn bypasses(target: &Url, list: &str) -> bool {
    let host = target
        .host_str()
        .unwrap_or_default()
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();
    list.split(',').any(|part| {
        let mut rule = part.trim();
        // Inherited NO_PROXY entries can be port-specific; bare IPv6 is not host:port.
        if let Some((name, port)) = rule.rsplit_once(':')
            && (!name.contains(':') || name.ends_with(']'))
            && let Ok(port) = port.parse::<u16>()
        {
            if target.port_or_known_default() != Some(port) {
                return false;
            }
            rule = name;
        }
        let rule = rule.trim_matches(['[', ']']).to_ascii_lowercase();
        let suffix = rule.trim_start_matches("*.").trim_start_matches('.');
        rule == "*"
            || (!suffix.is_empty()
                && ((!rule.starts_with("*.") && host == suffix)
                    || host.strip_suffix(suffix).is_some_and(|p| p.ends_with('.'))))
    })
}

struct Route {
    proxy: Option<String>,
    bypass: String,
    label: String,
}

impl Config {
    fn profile(&self, id: &str) -> Result<&Profile, String> {
        self.profiles
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| "请先选择有效的代理配置".into())
    }
    fn validate(&self) -> Result<(), String> {
        if !matches!(self.mode.as_str(), "auto" | "direct" | "manual")
            || self.profiles.len() > 64
            || self.bypass.len() > 4096
            || self.rules.len() > 1024
        {
            return Err("网络配置无效或超出限制".into());
        }
        for (i, p) in self.profiles.iter().enumerate() {
            if !p.id.starts_with("p-")
                || p.id.len() > 96
                || p.name.trim().is_empty()
                || p.name.len() > 160
                || p.name.contains(char::is_control)
                || self.profiles[..i].iter().any(|q| q.id == p.id)
            {
                return Err("请填写代理名称并检查配置是否重复".into());
            }
            p.endpoint(true, false)?;
        }
        for r in self
            .bypass
            .split(',')
            .map(str::trim)
            .filter(|r| !r.is_empty())
        {
            let host = r
                .strip_prefix("*.")
                .or_else(|| r.strip_prefix('.'))
                .unwrap_or(r);
            if r != "*"
                && host.parse::<std::net::IpAddr>().is_err()
                && (host.contains(['*', '/', '?', '#', '@', '\\'])
                    || host.contains(char::is_whitespace)
                    || url::Host::parse(host).is_err())
            {
                return Err("绕过规则请用英文逗号分隔域名或 IP，不含协议、端口和路径".into());
            }
        }
        if self.mode == "manual" || !self.active.is_empty() {
            self.profile(&self.active)?;
        }
        for (scope, choice) in &self.rules {
            if !valid_scope(scope) {
                return Err("无效的网络应用范围".into());
            }
            match choice.as_str() {
                "direct" => (),
                "manual" => {
                    self.profile(&self.active)?;
                }
                id => {
                    self.profile(id)?;
                }
            }
        }
        Ok(())
    }
    pub(crate) fn overrides(&self, scope: &str) -> bool {
        self.rules.contains_key(scope)
    }
    fn choice(&self, scope: &str, models: bool) -> &str {
        let parent = if scope.starts_with("provider:") {
            if models { "models" } else { "pi" }
        } else if scope.starts_with("acp:") {
            "acp"
        } else {
            scope
        };
        self.rules
            .get(scope)
            .or_else(|| self.rules.get(parent))
            .unwrap_or(&self.mode)
    }
    fn resolve(&self, scope: &str, target: Option<&Url>, wsl: bool) -> Result<Route, String> {
        if !valid_scope(scope) {
            return Err("无效的网络应用范围".into());
        }
        let protocol = target.map_or("https", Url::scheme);
        self.resolve_for(scope, target, wsl, protocol, target.is_some())
    }
    fn resolve_for(
        &self,
        scope: &str,
        target: Option<&Url>,
        wsl: bool,
        protocol: &str,
        models: bool,
    ) -> Result<Route, String> {
        let choice = self.choice(scope, models);
        let direct = |label: &str| Route {
            proxy: None,
            bypass: "*".into(),
            label: label.into(),
        };
        if choice == "direct" {
            return Ok(direct("直接连接"));
        }
        let mut rules = vec![self.bypass.as_str()];
        let inherited = environment("NO_PROXY").unwrap_or_default();
        if choice == "auto" {
            rules.push(&inherited);
        }
        if self.local {
            rules.push("localhost,127.0.0.1,::1,[::1]");
        }
        let bypass = rules
            .iter()
            .flat_map(|s| s.split(','))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(",");
        if target.is_some_and(|url| bypasses(url, &bypass)) {
            return Ok(direct("直接连接 · 命中绕过规则"));
        }
        let (proxy, source) = if choice == "auto" {
            let Some((value, source)) = automatic(protocol) else {
                return Ok(direct("自动检测 · 直接连接"));
            };
            let raw = value.trim();
            let raw = if raw.contains("://") {
                raw.to_owned()
            } else {
                format!("http://{raw}")
            };
            (parse_proxy(&raw, false)?, source)
        } else {
            let profile = self.profile(if choice == "manual" {
                &self.active
            } else {
                choice
            })?;
            (profile.endpoint(wsl, true)?, profile.name.clone())
        };
        let label = format!(
            "{} · {}://{}",
            source,
            proxy.scheme(),
            &proxy[url::Position::BeforeHost..url::Position::AfterPort]
        );
        // url omits :80/:443, but curl (including Git) defaults to proxy port 1080.
        let port = proxy.port_or_known_default().ok_or("缺少代理端口")?;
        let address = format!("{}:{port}", &proxy[..url::Position::AfterHost]);
        Ok(Route {
            proxy: Some(address),
            bypass,
            label,
        })
    }
}

fn decode(value: Value) -> Result<Config, String> {
    let config: Config = serde_json::from_value(value).map_err(|_| "无法解析网络设置")?;
    config.validate()?;
    Ok(config)
}

pub(crate) fn load(dir: &Path) -> Result<Config, String> {
    match fs::read(dir.join(FILE)) {
        Ok(data) => decode(serde_json::from_slice(&data).map_err(|_| "网络设置文件已损坏")?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(_) => Err("无法读取网络设置".into()),
    }
}

fn android_release_url(source: &str, cnb_repo: &str) -> Option<String> {
    let base = match source {
        "atomgit" => "https://atomgit.com/ayuayue/PiDeck".to_owned(),
        "github" => "https://github.com/ayuayue/PiDeck".to_owned(),
        "cnb"
            if cnb_repo.len() <= 512
                && cnb_repo.split('/').count() >= 2
                && cnb_repo.split('/').all(|part| {
                    !matches!(part, "" | "." | "..")
                        && part
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                }) =>
        {
            format!("https://api.cnb.cool/{cnb_repo}/-")
        }
        _ => return None,
    };
    Some(format!(
        "{base}/releases/download/nsh-mobile-stable/PiDeckRemote.apk"
    ))
}

fn android_download(dir: &Path, body: &Value) -> Result<Value, String> {
    let prefs = crate::updater::load(dir);
    let source = body["source"].as_str().unwrap_or_default();
    let url = android_release_url(source, &prefs.cnb_repo).ok_or("未配置此发布源")?;
    http::probe_release(
        &load(dir)?,
        &Url::parse(&url).map_err(|_| "发布源地址无效")?,
    )?;
    Ok(json!({ "url": url, "qr": crate::codes::qr(&url)? }))
}

pub(crate) fn dispatch(dir: &Path, action: &str, body: &Value) -> Result<Value, String> {
    let cfg = match action {
        "get" => load(dir)?,
        "save" => {
            let cfg = decode(body["config"].clone())?;
            static WRITE: Mutex<()> = Mutex::new(());
            let _guard = WRITE.lock().map_err(|_| "网络配置忙")?;
            let tmp = dir.join(format!("{FILE}.{}.tmp", std::process::id()));
            let bytes = serde_json::to_vec_pretty(&cfg).map_err(|_| "无法序列化网络设置")?;
            fs::create_dir_all(dir)
                .and_then(|_| fs::write(&tmp, bytes))
                .and_then(|_| fs::rename(&tmp, dir.join(FILE)))
                .map_err(|_| {
                    let _ = fs::remove_file(&tmp);
                    "无法保存网络设置"
                })?;
            cfg
        }
        "test" => return http::test(&decode(body["config"].clone())?, body),
        "androidDownload" => return android_download(dir, body),
        "market" | "skills" | "models" => return http::get(&load(dir)?, action, body),
        _ => return Err("未知的网络操作".into()),
    };
    let source = automatic("https")
        .or_else(|| automatic("http"))
        .map(|(_, s)| s)
        .unwrap_or_else(|| "未检测到代理".into());
    let stale =
        crate::chat::network_stale(dir, &cfg) + crate::acp::remote::network_stale(dir, &cfg);
    Ok(json!({"config":cfg,"source":source,"stale":stale}))
}

mod process;
#[cfg(test)]
mod tests;
pub(crate) use process::{Snapshot, apply};
