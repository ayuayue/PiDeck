//! 无凭据诊断、npm 搜索、模型列表和已由 commerce 校验的固定服务。代理选择由父模块负责。
use hyper::header::HeaderName;
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::time::Instant;
use url::Url;

const MAX_BODY: usize = 4 * 1024 * 1024;
const TOO_LARGE: &str = "响应超过允许的大小";
const CURL_ERROR: &str = "无法执行系统 curl，请检查系统组件及版本";
const METRICS: &str = "|%{http_code} %{http_connect} %{time_namelookup} %{time_connect} %{time_appconnect} %{time_starttransfer} %{time_total}";

fn target(body: &Value) -> Result<Url, String> {
    const INVALID: &str = "请输入不含账号、密码或片段的有效 HTTP/HTTPS 地址";
    let raw = body["url"].as_str().ok_or(INVALID)?;
    let (scheme, rest) = raw.split_once("://").ok_or(INVALID)?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if raw.len() > 8192
        || raw.contains(['\\', ' '])
        || raw.chars().any(char::is_control)
        || authority.is_empty()
        || authority.contains('@')
    {
        return Err(INVALID.into());
    }
    let url = Url::parse(raw).map_err(|_| INVALID)?;
    if !matches!(url.scheme(), "http" | "https")
        || !scheme.eq_ignore_ascii_case(url.scheme())
        || !url.has_host()
        || url.port() == Some(0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(INVALID.into());
    }
    Ok(url)
}

// curl 的配置文件不是 shell 语法；双引号中只有反斜杠和双引号需要转义。
fn option(config: &mut String, name: &str, value: &str) -> Result<(), String> {
    if value.len() > 16 * 1024 || value.chars().any(char::is_control) {
        return Err("网络请求参数过长或含有控制字符".into());
    }
    config.push_str(name);
    config.push_str(" = \"");
    for ch in value.chars() {
        if matches!(ch, '\\' | '"') {
            config.push('\\');
        }
        config.push(ch);
    }
    config.push_str("\"\n");
    Ok(())
}

fn model_headers(headers: &Value) -> Result<String, String> {
    const INVALID: &str = "模型请求头无效或包含受限字段";
    let mut config = String::new();
    let fields = headers.as_object().ok_or(INVALID)?;
    if fields.len() > 64 {
        return Err(INVALID.into());
    }
    for (key, value) in fields {
        let value = value.as_str().ok_or(INVALID)?;
        if key.len() > 256 || value.len() > 8192 {
            return Err(INVALID.into());
        }
        let name = HeaderName::from_bytes(key.as_bytes()).map_err(|_| INVALID)?;
        let normalized = name.as_str();
        if normalized.starts_with("proxy-")
            || normalized.starts_with("x-forwarded-")
            || normalized.starts_with("sec-")
            || matches!(
                normalized,
                "host"
                    | "connection"
                    | "keep-alive"
                    | "upgrade"
                    | "te"
                    | "trailer"
                    | "transfer-encoding"
                    | "content-length"
                    | "content-encoding"
                    | "accept-encoding"
                    | "expect"
                    | "cookie"
                    | "cookie2"
                    | "origin"
                    | "referer"
                    | "via"
                    | "forwarded"
                    | "x-real-ip"
                    | "x-http-method"
                    | "x-http-method-override"
                    | "x-method-override"
                    | "x-original-url"
                    | "x-rewrite-url"
            )
        {
            return Err(INVALID.into());
        }
        option(&mut config, "header", &format!("{key}: {value}"))?;
        if config.len() > 32 * 1024 {
            return Err("模型请求头过长".into());
        }
    }
    Ok(config)
}

fn endpoint(kind: &str, body: &Value) -> Result<(Url, String, String), String> {
    if kind == "skills" {
        let query = body.get("query").and_then(Value::as_str).unwrap_or_default().trim();
        if query.is_empty() || query.len() > 200 || query.chars().any(char::is_control) {
            return Err("请输入有效的技能搜索词（1–200 字符）".into());
        }
        let mut url = Url::parse("https://www.skills.sh/api/search").map_err(|_| "技能仓库地址无效")?;
        url.query_pairs_mut().append_pair("q", query).append_pair("limit", "50");
        return Ok((url, "app".into(), String::new()));
    }
    let url = target(body)?;
    match kind {
        "market"
            if url.scheme() == "https"
                && url.host_str() == Some("registry.npmjs.org")
                && url.port().is_none()
                && url.path() == "/-/v1/search"
                && url.query().is_some_and(|q| !q.is_empty())
                && body.get("headers").is_none() =>
        {
            Ok((url, "packages".into(), String::new()))
        }
        "models" if url.path().ends_with("/models") || url.path().ends_with("/api/tags") => {
            let scope = match body.get("provider").and_then(Value::as_str).map(str::trim) {
                None | Some("") => "models".into(),
                Some(id) => format!("provider:{}", crate::model_config::routing_provider(id)),
            };
            let headers = body.get("headers").map(model_headers).transpose()?;
            Ok((url, scope, headers.unwrap_or_default()))
        }
        _ => Err("仅允许 npm 搜索、技能搜索或供应商模型列表请求".into()),
    }
}

#[cfg(windows)]
pub(crate) fn system_curl() -> Result<Command, String> {
    use std::ffi::OsString;
    use std::os::windows::{ffi::OsStringExt, process::CommandExt};
    use std::path::PathBuf;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }
    let mut path = [0u16; 1024];
    // SAFETY: 缓冲区在调用期间可写，长度以 UTF-16 码元计。
    let len = unsafe { GetSystemDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;
    if len == 0 || len >= path.len() {
        return Err(CURL_ERROR.into());
    }
    let system = PathBuf::from(OsString::from_wide(&path[..len]));
    let mut cmd = Command::new(system.join("curl.exe"));
    cmd.current_dir(&system)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .env_clear()
        .env("SystemRoot", system.parent().ok_or(CURL_ERROR)?);
    Ok(cmd)
}

#[cfg(not(windows))]
pub(crate) fn system_curl() -> Result<Command, String> {
    let path = ["/usr/bin/curl", "/bin/curl"]
        .into_iter()
        .find(|p| std::path::Path::new(p).is_file())
        .ok_or(CURL_ERROR)?;
    let mut cmd = Command::new(path);
    cmd.current_dir("/").env_clear();
    Ok(cmd)
}

struct Reply {
    code: i32,
    status: u16,
    tunnel: u16,
    // curl 各时间均为从开始起算的秒数，0 表示没有该阶段的有效计时。
    times: [f64; 5],
    body: Vec<u8>,
}

impl Reply {
    fn parse(code: i32, mut bytes: Vec<u8>, max_body: usize) -> Result<Self, String> {
        // 最后一个分隔符由 curl 追加，即使二进制正文含相同格式的统计也不影响解析。
        let end = bytes.iter().rposition(|&b| b == b'|').ok_or(CURL_ERROR)?;
        if end > max_body {
            return Err(TOO_LARGE.into());
        }
        let mut fields = std::str::from_utf8(&bytes[end + 1..])
            .map_err(|_| CURL_ERROR)?
            .split_ascii_whitespace();
        let status = fields
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or(CURL_ERROR)?;
        let tunnel = fields
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or(CURL_ERROR)?;
        let mut times = [0.0_f64; 5];
        for time in &mut times {
            *time = fields
                .next()
                .and_then(|s| s.parse().ok())
                .ok_or(CURL_ERROR)?;
            if !time.is_finite() || *time < 0.0 {
                return Err(CURL_ERROR.into());
            }
        }
        if fields.next().is_some() {
            return Err(CURL_ERROR.into());
        }
        bytes.truncate(end);
        Ok(Self {
            code,
            status,
            tunnel,
            times,
            body: bytes,
        })
    }

    #[cfg(any(windows, test))]
    fn retry_npm_tls(&self, kind: &str, proxy: Option<&str>) -> bool {
        kind == "market"
            && self.code == 35
            && self.status == 0
            && self.tunnel < 300
            && proxy.is_none_or(|p| p.starts_with("http://") || p.starts_with("https://"))
    }

    fn into_http(self) -> Result<(u16, Vec<u8>), String> {
        if self.tunnel == 407 {
            return Ok((407, Vec::new()));
        }
        if let Some(error) = self.failure() {
            return Err(error.into());
        }
        Ok((self.status, self.body))
    }

    fn failure(&self) -> Option<&'static str> {
        if self.tunnel >= 300 {
            return Some("代理拒绝建立 CONNECT 隧道");
        }
        Some(match self.code {
            0 if (100..=599).contains(&self.status) => return None,
            5 => "无法解析代理地址，请检查代理和 DNS",
            6 => "无法解析目标地址，请检查 DNS",
            7 => "TCP 连接失败，请检查地址、端口和网络",
            28 => "网络请求超时",
            35 | 53 | 54 | 58 | 59 | 64 | 66 | 80 => "TLS 握手失败，请检查协议及代理设置",
            51 | 60 | 77 | 82 | 83 | 90 | 91 => "TLS 证书验证失败，请检查信任链和系统时间",
            63 => TOO_LARGE,
            67 | 97 => "代理握手或认证失败，请检查代理协议和凭据",
            _ => "未能取得完整的 HTTP 响应",
        })
    }
}

fn request(
    url: &Url,
    proxy: Option<&str>,
    config: String,
    max_body: usize,
) -> Result<Reply, String> {
    request_mode(url, proxy, config, max_body, false)
}

fn request_mode(
    url: &Url,
    proxy: Option<&str>,
    mut config: String,
    max_body: usize,
    head: bool,
) -> Result<Reply, String> {
    if !(1..=MAX_BODY).contains(&max_body) {
        return Err("无效的响应大小限制".into());
    }
    let mut cmd = system_curl()?;
    // -q 必须是第一个参数；子进程不继承代理、NO_PROXY、调试日志或证书覆盖环境。
    cmd.args([
        "-q",
        "--silent",
        "--globoff",
        "--no-location",
        "--max-redirs",
        "0",
        "--proto",
        "=http,https",
        "--connect-timeout",
        if head { "3" } else { "6" },
        "--max-time",
        if head { "5" } else { "15" },
    ]);
    if head {
        cmd.args([
            "--head",
            "--output",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        ]);
    } else {
        cmd.arg("--max-filesize").arg(max_body.to_string());
    }
    cmd.args(["--write-out", METRICS, "--config", "-"]);
    if let Some(proxy) = proxy {
        option(&mut config, "proxy", proxy)?;
    } else {
        cmd.args(["--noproxy", "*"]);
    }
    option(&mut config, "url", url.as_str())?;
    let (code, bytes) = run_bounded(cmd, &config, max_body + 256)?;
    Reply::parse(code, bytes, max_body)
}

pub(super) fn probe_release(cfg: &super::Config, url: &Url) -> Result<(), String> {
    let route = cfg.resolve("app", Some(url), false)?;
    let reply = request_mode(url, route.proxy.as_deref(), String::new(), 1, true)?;
    let (status, _) = reply.into_http()?;
    // 检测固定下载入口，不跟随 CDN 跳转，不向电脑下载 APK。
    if matches!(status, 200 | 301 | 302 | 303 | 307 | 308) {
        Ok(())
    } else {
        Err(format!("HTTP {status}"))
    }
}

fn run_bounded(mut cmd: Command, config: &str, limit: usize) -> Result<(i32, Vec<u8>), String> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| CURL_ERROR)?;
    let mut bytes = Vec::new();
    // 旧版 curl 对未知 Content-Length 不执行 max-filesize，因此还要限制管道读取。
    let io = child.stdin.take().unwrap().write_all(config.as_bytes());
    let read = io.and_then(|_| {
        child
            .stdout
            .take()
            .unwrap()
            .take(limit as u64)
            .read_to_end(&mut bytes)
    });
    if read.is_err() || bytes.len() >= limit {
        let _ = child.kill();
    }
    let exit = child.wait().map_err(|_| CURL_ERROR)?;
    read.map_err(|_| CURL_ERROR)?;
    if bytes.len() >= limit {
        return Err(TOO_LARGE.into());
    }
    Ok((exit.code().ok_or(CURL_ERROR)?, bytes))
}

// Schannel 在握手阶段断开时，仅对已校验的 npm 搜索用 Node 的 TLS 栈重试。
// 证书错误、代理拒绝、HTTP 错误以及 Node 不支持的代理不重试。
#[cfg(windows)]
fn retry_market(url: &Url, proxy: Option<&str>) -> Option<(u16, Vec<u8>)> {
    use std::os::windows::process::CommandExt;
    let node = crate::settings::resolve_executable("node.exe")?
        .canonicalize()
        .ok()?;
    let mut cmd = Command::new(&node);
    cmd.current_dir(node.parent()?)
        .creation_flags(0x0800_0000)
        .env_clear()
        .env("SystemRoot", std::env::var_os("SystemRoot")?)
        .args(["-e", include_str!("npm_search.cjs")]);
    let input = json!({"url":url.as_str(), "proxy":proxy, "limit":MAX_BODY});
    let (code, bytes) = run_bounded(cmd, &input.to_string(), MAX_BODY + 4).ok()?;
    let (status, body) = bytes.split_at_checked(3)?;
    let status: u16 = std::str::from_utf8(status).ok()?.parse().ok()?;
    (code == 0 && (100..=599).contains(&status)).then(|| (status, body.to_vec()))
}

pub(super) fn get(cfg: &super::Config, kind: &str, body: &Value) -> Result<Value, String> {
    let (url, scope, headers) = endpoint(kind, body)?;
    let route = cfg.resolve(&scope, Some(&url), false)?;
    let proxy = route.proxy.as_deref();
    let reply = request(&url, proxy, headers, MAX_BODY)?;
    #[cfg(windows)]
    let retry = reply
        .retry_npm_tls(kind, proxy)
        .then(|| retry_market(&url, proxy))
        .flatten();
    #[cfg(not(windows))]
    let retry = None;
    let (status, bytes) = match retry {
        Some(result) => result,
        None => reply.into_http()?,
    };
    Ok(json!({"status": status, "text": String::from_utf8_lossy(&bytes)}))
}

fn service_config(key: Option<&str>, body: Option<&Value>) -> Result<String, String> {
    let mut config = String::new();
    option(&mut config, "header", "Accept: application/json")?;
    if let Some(key) = key {
        option(
            &mut config,
            "header",
            &format!("Authorization: Bearer {key}"),
        )?;
    }
    if let Some(body) = body {
        option(&mut config, "header", "Content-Type: application/json")?;
        option(&mut config, "data-raw", &body.to_string())?;
    }
    Ok(config)
}

/// 仅供 commerce 在校验服务白名单、路径和凭据用途后调用，不暴露到前端路由。
pub(crate) fn service(
    url: &Url,
    key: Option<&str>,
    body: Option<&Value>,
    limit: usize,
) -> Result<(u16, Vec<u8>), String> {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("无效的服务地址".into());
    }
    let scope = if url.host_str() == Some("tokendance.space") {
        "provider:tokendance"
    } else {
        "app"
    };
    let config = service_config(key, body)?;
    let cfg = super::load(&crate::paths::nsh_state_dir())?;
    let route = cfg.resolve(scope, Some(url), false)?;
    request(url, route.proxy.as_deref(), config, limit)?.into_http()
}

fn diagnosis(reply: &Reply, proxy: bool, steps: &mut Vec<String>) -> (bool, String) {
    let [dns, tcp, tls, first, total] = reply.times;
    let peer = if proxy { "代理" } else { "目标" };
    if dns > 0.0 {
        steps.push(format!("{peer}地址解析：{:.1} ms", dns * 1000.0));
    }
    if tcp > 0.0 {
        steps.push(format!(
            "到{peer}的 TCP 连接：{:.1} ms",
            (tcp - dns).max(0.0) * 1000.0
        ));
    }
    if reply.tunnel != 0 {
        steps.push(format!("代理 CONNECT：HTTP {}", reply.tunnel));
    }
    if tls > 0.0 {
        let phase = if proxy {
            "代理隧道及 TLS 握手"
        } else {
            "TLS 握手"
        };
        steps.push(format!("{phase}：{:.1} ms", (tls - tcp).max(0.0) * 1000.0));
    }
    if first > 0.0 {
        steps.push(format!("首字节（累计）：{:.1} ms", first * 1000.0));
    }
    if reply.status > 0 {
        steps.push(format!(
            "HTTP {}，总耗时 {:.1} ms",
            reply.status,
            total * 1000.0
        ));
    }
    let failure = if reply.status == 407 || reply.tunnel == 407 {
        Some("代理认证失败（HTTP 407），请检查代理账号和密码")
    } else {
        reply.failure()
    };
    if let Some(error) = failure {
        steps.push(error.into());
        return (false, error.into());
    }
    let message = match reply.status {
        401 => "服务可达（HTTP 401），诊断未携带 API Key".into(),
        300..=399 => format!("服务可达（HTTP {}），未跟随重定向", reply.status),
        _ => format!("服务可达（HTTP {}）", reply.status),
    };
    (true, message)
}

pub(super) fn test(cfg: &super::Config, body: &Value) -> Result<Value, String> {
    let mut url = target(body)?;
    if body.get("headers").is_some() || body.get("apiKey").is_some() {
        return Err("连通性测试不接受 API Key 或自定义请求头".into());
    }
    let mut steps = Vec::new();
    // 不尝试枚举供应商的密钥参数名，诊断统一去掉查询串。
    if url.query().is_some() {
        url.set_query(None);
        steps.push("已忽略查询参数，避免发送凭据".to_owned());
    }
    let (proxy, label) = if body["direct"] == true {
        (None, "直连".to_owned())
    } else {
        let scope = body["scope"].as_str().ok_or("缺少测试范围")?;
        let route = cfg.resolve(scope, Some(&url), false)?;
        (route.proxy, route.label)
    };
    steps.push(format!("请求路径：{label}"));
    let started = Instant::now();
    let (ok, message, ms) = match request(&url, proxy.as_deref(), String::new(), MAX_BODY) {
        Ok(reply) => {
            let (ok, message) = diagnosis(&reply, proxy.is_some(), &mut steps);
            (ok, message, (reply.times[4] * 1000.0).round() as u64)
        }
        Err(error) => {
            steps.push(error.clone());
            (false, error, started.elapsed().as_millis() as u64)
        }
    };
    Ok(json!({"ok": ok, "route": label, "message": message, "ms": ms, "steps": steps}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::Config;
    use std::io::{BufRead, BufReader};
    use std::net::{TcpListener, TcpStream};
    use std::thread::{self, JoinHandle};
    use std::time::Duration;

    fn manual(addr: &str) -> Config {
        serde_json::from_value(json!({
            "mode":"manual", "active":"p-test", "local":false, "rules":{}, "bypass":"",
            "profiles":[{"id":"p-test", "name":"测试", "url":format!("http://{addr}")}]
        }))
        .unwrap()
    }

    fn listen(
        handler: impl FnOnce(TcpStream) -> String + Send + 'static,
    ) -> (String, JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let worker = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            handler(stream)
        });
        (addr, worker)
    }

    fn exchange(stream: TcpStream, response: &str) -> String {
        let mut reader = BufReader::new(stream);
        let mut request = String::new();
        let mut len = 0;
        loop {
            let mut line = String::new();
            assert_ne!(reader.read_line(&mut line).unwrap(), 0);
            request.push_str(&line);
            if line == "\r\n" {
                break;
            }
            if let Some(s) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                len = s.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; len];
        reader.read_exact(&mut body).unwrap();
        request.push_str(&String::from_utf8(body).unwrap());
        reader.get_mut().write_all(response.as_bytes()).unwrap();
        request
    }

    #[test]
    fn release_probe_only_sends_head_and_does_not_follow_redirects() {
        for (status, expected) in [(200, true), (302, true), (404, false), (429, false)] {
            let (addr, worker) = listen(move |stream| {
                exchange(stream, &format!("HTTP/1.1 {status} Test\r\nLocation: /next\r\nContent-Length: 9000000\r\nConnection: close\r\n\r\n"))
            });
            let url = Url::parse(&format!("http://{addr}/PiDeckRemote.apk")).unwrap();
            let result = probe_release(&Config::default(), &url);
            assert_eq!(result.is_ok(), expected, "{status}: {result:?}");
            if !expected {
                assert_eq!(result.unwrap_err(), format!("HTTP {status}"));
            }
            assert!(worker.join().unwrap().starts_with("HEAD /PiDeckRemote.apk HTTP/"));
        }
    }

    #[test]
    fn restricts_endpoints_and_headers_before_io() {
        let (skills, scope, headers) = endpoint("skills", &json!({"query":"react & tools"})).unwrap();
        assert_eq!(skills.host_str(), Some("www.skills.sh"));
        assert_eq!(skills.path(), "/api/search");
        assert_eq!(skills.query_pairs().find(|(key, _)| key == "q").unwrap().1, "react & tools");
        assert_eq!(scope, "app");
        assert!(headers.is_empty());
        assert!(endpoint("skills", &json!({"query":" \n"})).is_err());
        assert!(endpoint("skills", &json!({"query":"x".repeat(201)})).is_err());
        let npm = "https://registry.npmjs.org/-/v1/search?text=pi";
        assert_eq!(
            endpoint("market", &json!({"url":npm})).unwrap().1,
            "packages"
        );
        assert!(endpoint("market", &json!({"url":npm, "headers":{}})).is_err());
        for url in [
            "http://registry.npmjs.org/-/v1/search?text=x",
            "https://registry.npmjs.org:8080/-/v1/search?text=x",
            "https://registry.npmjs.org.invalid/-/v1/search?text=x",
            "https://registry.npmjs.org/-/v1/search/extra?text=x",
        ] {
            assert!(endpoint("market", &json!({"url":url})).is_err());
        }
        for url in [
            "file:///models",
            "http://@localhost/models",
            "https://user@localhost/models",
            "https://localhost/models#fragment",
            "https://localhost/other?path=/models",
            "http://localhost/\nmodels",
            "http://localhost:0/models",
        ] {
            assert!(endpoint("models", &json!({"url":url})).is_err());
        }
        let models = "https://localhost/v1/models?key=fixture";
        assert_eq!(
            endpoint("models", &json!({"url":models,"provider":"a"}))
                .unwrap()
                .1,
            "provider:a"
        );
        assert_eq!(
            endpoint("models", &json!({"url":"http://localhost/api/tags"}))
                .unwrap()
                .1,
            "models"
        );
        for key in [
            "@file",
            "HoSt",
            "Proxy-Authorization",
            "Content-Length",
            "Transfer-Encoding",
            "Cookie",
            "Connection",
            "bad:name",
        ] {
            assert!(model_headers(&json!({(key):"value"})).is_err());
        }
        for value in ["a\r\nb", "a\0b", "a\tb", "a\u{7f}b"] {
            assert!(model_headers(&json!({"X-Test":value})).is_err());
            assert!(service_config(Some(value), None).is_err());
        }
        assert!(
            test(
                &Config::default(),
                &json!({"url":models,"direct":true,"headers":{}})
            )
            .is_err()
        );
    }

    #[test]
    fn diagnostic_forces_direct_and_never_sends_query_or_returns_response_body() {
        let (addr, worker) = listen(|s| {
            exchange(
                s,
                "HTTP/1.1 401 Unauthorized\r\nContent-Length: 6\r\n\r\nhidden",
            )
        });
        let result = test(
            &manual(&addr),
            &json!({
                "url":format!("http://{addr}/probe?key=fixture"), "direct":true, "scope":"app"
            }),
        )
        .unwrap();
        assert_eq!(result["ok"], true);
        assert!(result["message"].as_str().unwrap().contains("401"));
        assert!(result["ms"].is_number());
        assert!(!result.to_string().contains("hidden"));
        let wire = worker.join().unwrap();
        assert!(wire.starts_with("GET /probe HTTP/"));
        assert!(!wire.to_lowercase().contains("authorization:"));
    }

    #[test]
    fn only_retry_npm_handshake_failures_on_supported_routes() {
        let mut reply = Reply::parse(35, b"|000 000 0 0 0 0 0".to_vec(), MAX_BODY).unwrap();
        assert!(reply.retry_npm_tls("market", None));
        assert!(!reply.retry_npm_tls("models", None));
        assert!(!reply.retry_npm_tls("market", Some("socks5://localhost:1080")));
        let proxy = Some("http://localhost:8080");
        reply.tunnel = 200;
        assert!(reply.retry_npm_tls("market", proxy));
        reply.tunnel = 407;
        assert!(!reply.retry_npm_tls("market", proxy));
        reply.tunnel = 0;
        reply.code = 60;
        assert!(!reply.retry_npm_tls("market", None));
        reply.code = 0;
        reply.status = 429;
        assert!(!reply.retry_npm_tls("market", None));
    }

    #[test]
    fn proxy_connect_rejection_is_not_target_authentication() {
        let (addr, worker) = listen(|s| {
            exchange(
                s,
                "HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n",
            )
        });
        let result = test(
            &manual(&addr),
            &json!({
                "url":format!("https://{addr}/probe"), "direct":false, "scope":"app"
            }),
        )
        .unwrap();
        assert_eq!(result["ok"], false);
        assert!(result["message"].as_str().unwrap().contains("407"));
        assert!(worker.join().unwrap().starts_with("CONNECT "));
    }

    #[test]
    fn model_proxy_preserves_headers_and_status_without_following_redirects() {
        let (addr, worker) = listen(|s| {
            exchange(
                s,
                "HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 5\r\n\r\na|b\r\n",
            )
        });
        let result = get(
            &manual(&addr),
            "models",
            &json!({
                "url":format!("http://{addr}/v1/models?key=fixture"), "provider":"demo",
                "headers":{"Authorization":"Bearer fixture", "X-Custom":r#"a\b"c"#}
            }),
        )
        .unwrap();
        assert_eq!(result, json!({"status":302,"text":"a|b\r\n"}));
        let wire = worker.join().unwrap();
        assert!(wire.starts_with(&format!("GET http://{addr}/v1/models?key=fixture HTTP/")));
        assert!(wire.contains("Authorization: Bearer fixture\r\n"));
        assert!(wire.contains(r#"X-Custom: a\b"c"#));
    }

    #[test]
    fn service_post_round_trips_json_and_enforces_caller_limit() {
        let (addr, worker) =
            listen(|s| exchange(s, "HTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\n{}"));
        let url = Url::parse(&format!("http://{addr}/access")).unwrap();
        let body = json!({"fixture":"line\nwith \"quotes\" and \\"});
        let config = service_config(Some("fixture"), Some(&body)).unwrap();
        let response = request(&url, None, config, 2).unwrap().into_http().unwrap();
        assert_eq!(response, (201, b"{}".to_vec()));
        let wire = worker.join().unwrap();
        assert!(wire.starts_with("POST /access HTTP/"));
        assert!(wire.contains("Accept: application/json\r\n"));
        assert!(wire.contains("Content-Type: application/json\r\n"));
        assert!(wire.contains("Authorization: Bearer fixture\r\n"));
        assert!(wire.ends_with(&body.to_string()));

        let (addr, worker) = listen(|s| {
            exchange(
                s,
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n",
            )
        });
        let url = Url::parse(&format!("http://{addr}/balance")).unwrap();
        let result =
            request(&url, None, service_config(None, None).unwrap(), 2).and_then(Reply::into_http);
        assert_eq!(result.unwrap_err(), TOO_LARGE);
        let wire = worker.join().unwrap();
        assert!(wire.starts_with("GET /balance HTTP/"));
        assert!(!wire.contains("Authorization:"));
    }

    #[test]
    fn socks5_uses_proxy_authentication_not_origin_headers() {
        let (addr, worker) = listen(|mut s| {
            let mut hello = [0; 2];
            s.read_exact(&mut hello).unwrap();
            assert_eq!(hello[0], 5);
            let mut methods = vec![0; hello[1] as usize];
            s.read_exact(&mut methods).unwrap();
            assert!(methods.contains(&2));
            s.write_all(&[5, 2]).unwrap();
            let mut auth = [0; 5];
            s.read_exact(&mut auth).unwrap();
            assert_eq!(auth, [1, 1, b'u', 1, b'p']);
            s.write_all(&[1, 0]).unwrap();
            let mut connect = [0; 10];
            s.read_exact(&mut connect).unwrap();
            assert_eq!(&connect[..8], &[5, 1, 0, 1, 127, 0, 0, 1]);
            connect[1] = 0;
            s.write_all(&connect).unwrap();
            exchange(s, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[]")
        });
        let url = Url::parse(&format!("http://{addr}/models")).unwrap();
        let mut proxy = Url::parse(&format!("socks5://{addr}")).unwrap();
        proxy.set_username("u").unwrap();
        proxy.set_password(Some("p")).unwrap();
        let result = request(&url, Some(proxy.as_str()), String::new(), MAX_BODY).unwrap();
        assert_eq!(result.into_http().unwrap(), (200, b"[]".to_vec()));
        assert!(
            !worker
                .join()
                .unwrap()
                .to_lowercase()
                .contains("authorization:")
        );
    }

    #[test]
    fn reports_transport_errors_even_after_partial_http_response() {
        for (code, kind) in [(28, "超时"), (60, "TLS"), (6, "DNS")] {
            let reply = Reply::parse(
                code,
                b"partial|200 000 0.01 0.03 0 0 0.1".to_vec(),
                MAX_BODY,
            )
            .unwrap();
            let mut steps = Vec::new();
            let (ok, message) = diagnosis(&reply, false, &mut steps);
            assert!(!ok && message.contains(kind));
            assert!(
                steps
                    .iter()
                    .any(|s| s.contains("TCP") && s.contains("20.0"))
            );
            assert!(reply.into_http().is_err());
        }
    }
}
