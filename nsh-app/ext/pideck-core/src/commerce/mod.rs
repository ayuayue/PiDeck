//! Desktop-only TokenDance and voluntary support actions. No arbitrary URL or headers from UI.
mod payment;
mod provider;

pub(crate) use provider::official_gateway;
use crate::codes::{nonce, qr};
use serde_json::Value;
use std::{path::Path, sync::LazyLock, time::Duration};
use url::Url;

pub(crate) fn token_dance_key(agent: &Path) -> Result<String, String> {
    provider::api_key(agent)
}

pub(crate) fn dispatch(
    action: &str,
    input: &Value,
    agent: &Path,
    state: &Path,
) -> Result<Value, String> {
    match action {
        "start" | "cancel" | "finish" | "install" | "sync" | "balance" => {
            provider::handle(action, input, agent)
        }
        "account" | "create" | "watcha" | "status" | "open" | "close" => {
            payment::handle(action, input, agent, state)
        }
        _ => Err("未知的供应商或支付操作".into()),
    }
}

fn checked_url(raw: &str) -> Result<Url, String> {
    Url::parse(raw)
        .ok()
        .filter(|u| {
            raw.len() <= 4096
                && !raw.contains(['"', '\\'])
                && !raw.contains(char::is_whitespace)
                && !raw.contains(char::is_control)
                && u.username().is_empty()
                && u.password().is_none()
                && u.port().is_none()
                && u.fragment().is_none()
        })
        .ok_or_else(|| "无效的服务地址".into())
}

fn request(raw: &str, key: Option<&str>, body: Option<&Value>) -> Result<Value, String> {
    let url = checked_url(raw)?;
    let limit = match (url.scheme(), url.host_str()) {
        ("https", Some("tokendance.space")) => 4 * 1024 * 1024,
        ("https", Some("pideck-pay.caoayu.top"))
            if key.is_none() && url.path() == "/access" && body.is_some() =>
        {
            64 * 1024
        }
        _ => return Err("不受信任的服务地址".into()),
    };
    static CLIENT: LazyLock<ureq::Agent> = LazyLock::new(|| {
        ureq::Agent::config_builder()
            .https_only(true)
            .max_redirects(0)
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(20)))
            .build()
            .into()
    });
    let mut req = ureq::http::Request::builder()
        .uri(url.as_str())
        .method(if body.is_some() { "POST" } else { "GET" })
        .header("Accept", "application/json");
    if let Some(key) = key {
        req = req.header("Authorization", format!("Bearer {key}"));
    }
    let data = if let Some(body) = body {
        req = req.header("Content-Type", "application/json");
        body.to_string()
    } else {
        String::new()
    };
    let req = req.body(data.as_bytes()).map_err(|_| "请求参数无效")?;
    // Never propagate raw HTTP errors, URLs or response bodies: they may contain credentials.
    let mut res = CLIENT
        .run(req)
        .map_err(|_| "无法连接服务，请检查网络后重试")?;
    if !res.status().is_success() {
        return Err(match res.status().as_u16() {
            401 | 403 => "授权无效或已过期，请重新连接".into(),
            429 => "请求过于频繁，请稍后再试".into(),
            code => format!("服务请求失败（HTTP {code}）"),
        });
    }
    let bytes = res
        .body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(|_| "服务响应过大或读取失败")?;
    serde_json::from_slice(&bytes).map_err(|_| "服务响应格式异常".into())
}

fn open(raw: &str) -> Result<(), String> {
    let url = checked_url(raw)?;
    match (url.scheme(), url.host_str()) {
        ("https", Some("tokendance.space")) if url.path() == "/auth" => (),
        ("alipays", Some(_)) => (),
        ("https", Some("qr.alipay.com" | "pay.watcha.cn")) => (),
        _ => return Err("不受信任的授权或支付链接".into()),
    }
    #[cfg(windows)]
    let ok = {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let wide: Vec<_> = url.as_str().encode_utf16().chain([0]).collect();
        // A single NUL-terminated URL, alive for the duration of ShellExecuteW. No cmd.exe.
        unsafe {
            ShellExecuteW(
                null_mut(),
                null(),
                wide.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            ) as isize
                > 32
        }
    };
    #[cfg(not(windows))]
    let ok = std::process::Command::new(if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    })
    .arg(url.as_str())
    .output()
    .is_ok_and(|v| v.status.success());
    ok.then_some(())
        .ok_or_else(|| "无法打开链接，请检查默认浏览器或支付宝客户端".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_untrusted_destinations_before_io() {
        for url in [
            "https://tokendance.space.invalid/",
            "http://tokendance.space/",
            "https://tokendance.space@invalid.test/",
            "https://pideck-pay.caoayu.top/access",
        ] {
            assert!(request(url, Some("test"), Some(&Value::Null)).is_err());
        }
        assert!(open("https://tokendance.space/not-auth").is_err());
        assert!(open("file:///tmp").is_err());
    }
}
