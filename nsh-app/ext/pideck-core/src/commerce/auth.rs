//! PKCE verifier 和自动收到的 code 仅在主进程短期保存。轮询不读 socket，也不等待浏览器。
use base64::prelude::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{LazyLock, Mutex, MutexGuard, mpsc},
    time::{Duration, Instant},
};
use url::{Url, form_urlencoded};

use super::super::nonce;

const TTL: Duration = Duration::from_secs(600);
const EXPIRED: &str = "授权已取消或过期，请重新授权";

struct Flow {
    verifier: String,
    expires: Instant,
    code: Option<String>,
    // 移除流程即断开通道，唤醒回环/过期线程。
    _stop: mpsc::Sender<()>,
}

fn flows() -> Result<MutexGuard<'static, HashMap<String, Flow>>, String> {
    static STORE: LazyLock<Mutex<HashMap<String, Flow>>> = LazyLock::new(Mutex::default);
    let mut store = STORE.lock().map_err(|_| "授权状态不可用")?;
    let now = Instant::now();
    store.retain(|_, flow| flow.expires > now);
    Ok(store)
}

fn challenge(verifier: &str) -> String {
    BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub(super) fn start(
    manual: bool,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Value, String> {
    let id = nonce()?;
    let verifier = nonce()?;
    let path = format!("/callback/{}", nonce()?);
    let mut url = Url::parse("https://tokendance.space/auth").map_err(|_| "授权地址无效")?;
    url.query_pairs_mut()
        .append_pair("code_challenge", &challenge(&verifier))
        .append_pair("code_challenge_method", "S256")
        .append_pair("app_url", super::APP_URL)
        .append_pair("key_name", "PiDeck");
    let listener = if manual {
        None
    } else {
        TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .and_then(|socket| {
                socket.set_nonblocking(true)?;
                let callback = format!("http://{}{path}", socket.local_addr()?);
                url.query_pairs_mut().append_pair("callback_url", &callback);
                Ok(socket)
            })
            .ok()
    };
    let mut result = json!({"flow": id});
    if !manual && listener.is_none() {
        result["manual"] = json!(true);
    }
    let expires = Instant::now() + TTL;
    let (stop, rx) = mpsc::channel();
    {
        let mut store = flows()?;
        if store.len() >= 8 {
            return Err("待处理授权过多，请先取消已有授权".into());
        }
        store.insert(
            id.clone(),
            Flow {
                verifier,
                expires,
                code: None,
                _stop: stop,
            },
        );
    }
    let worker_id = id.clone();
    let started = std::thread::Builder::new().spawn(move || {
        if let Some(socket) = listener {
            while Instant::now() < expires {
                match socket.accept() {
                    Ok((stream, _)) => {
                        if receive(stream, &path, &worker_id) {
                            break;
                        }
                    }
                    Err(e) if e.kind() == ErrorKind::WouldBlock => {}
                    Err(_) => {
                        let _ = cancel(&worker_id);
                        return;
                    }
                }
                if rx.recv_timeout(Duration::from_millis(60))
                    != Err(mpsc::RecvTimeoutError::Timeout)
                {
                    return;
                }
            }
        }
        if rx.recv_timeout(expires.saturating_duration_since(Instant::now()))
            == Err(mpsc::RecvTimeoutError::Timeout)
        {
            let _ = cancel(&worker_id);
        }
    });
    if started.is_err() || open(url.as_str()).is_err() {
        cancel(&id)?;
        return Err("无法开始授权，请重试或直接填写 API Key".into());
    }
    Ok(result)
}

fn valid_code(code: &str) -> bool {
    !code.is_empty() && code.len() <= 4096 && code.bytes().all(|b| b.is_ascii_graphic())
}

fn callback_code(line: &str, path: &str) -> Option<String> {
    let (target, version) = line.strip_prefix("GET ")?.split_once(' ')?;
    let (received, query) = target.split_once('?')?;
    if received != path || !matches!(version, "HTTP/1.0" | "HTTP/1.1") {
        return None;
    }
    let mut codes = form_urlencoded::parse(query.as_bytes()).filter(|(name, _)| name == "code");
    let code = codes.next()?.1;
    (codes.next().is_none() && valid_code(&code)).then(|| code.into_owned())
}

fn read_code(stream: &mut TcpStream, path: &str) -> Option<String> {
    let limit = Duration::from_millis(500);
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(limit)).ok()?;
    stream.set_write_timeout(Some(limit)).ok()?;
    let started = Instant::now();
    let mut buf = [0; 8192];
    let mut len = 0;
    loop {
        let n = stream.read(&mut buf[len..]).ok()?;
        if n == 0 || started.elapsed() > limit {
            return None;
        }
        len += n;
        if buf[..len].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let line = std::str::from_utf8(&buf[..len]).ok()?.lines().next()?;
    callback_code(line, path)
}

fn receive(mut stream: TcpStream, path: &str, id: &str) -> bool {
    let received = read_code(&mut stream, path).is_some_and(|code| {
        let Ok(mut store) = flows() else { return false };
        let Some(flow) = store.get_mut(id) else {
            return false;
        };
        flow.code = Some(code);
        true
    });
    let (status, message) = if received {
        ("200 OK", "已收到授权码，请关闭本页并返回 PiDeck。")
    } else {
        ("400 Bad Request", "无效回调，请返回 PiDeck。")
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{message}"
    );
    received
}

pub(super) fn cancel(id: &str) -> Result<(), String> {
    flows()?.remove(id);
    Ok(())
}

pub(super) fn ready(id: &str, code: &str) -> Result<bool, String> {
    if !code.is_empty() && !valid_code(code) {
        return Err("授权码格式无效".into());
    }
    let store = flows()?;
    let flow = store.get(id).ok_or(EXPIRED)?;
    Ok(!code.is_empty() || flow.code.is_some())
}

// 目录与配置预检通过后才消费；重新检查取消/过期，避免并发 finish 重复交换。
pub(super) fn take(id: &str, code: &str) -> Result<Value, String> {
    let flow = flows()?.remove(id).ok_or(EXPIRED)?;
    let code = if code.is_empty() {
        flow.code.as_deref().ok_or(EXPIRED)?
    } else {
        code
    };
    Ok(json!({"code":code, "code_verifier":flow.verifier, "code_challenge_method":"S256"}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_s256_rfc7636_and_manual_flow() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let mut page = String::new();
        let result = start(true, |url| {
            page = url.into();
            Ok(())
        })
        .unwrap();
        let id = result["flow"].as_str().unwrap();
        let url = Url::parse(&page).unwrap();
        let query: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(query["app_url"], super::super::APP_URL);
        assert_eq!(query["key_name"], "PiDeck");
        assert_eq!(query["code_challenge_method"], "S256");
        assert!(!query.contains_key("callback_url"));
        assert!(ready(id, "manual-code").unwrap());
        let body = take(id, "manual-code").unwrap();
        let verifier = body["code_verifier"].as_str().unwrap();
        assert_eq!(verifier.len(), 43);
        assert_eq!(query["code_challenge"], challenge(verifier));
        assert!(!page.contains(verifier) && !result.to_string().contains(verifier));
        assert!(take(id, "manual-code").is_err());
    }

    #[test]
    fn callback_is_bound_to_exact_random_path_and_single_code() {
        let path = "/callback/test";
        assert_eq!(
            callback_code("GET /callback/test?ok=1&code=a%2Bb HTTP/1.1", path).as_deref(),
            Some("a+b")
        );
        for line in [
            "GET /callback/other?code=a HTTP/1.1",
            "POST /callback/test?code=a HTTP/1.1",
            "GET /callback/test?code=a&code=b HTTP/1.1",
            "GET /callback/test?code=%0A HTTP/1.1",
        ] {
            assert!(callback_code(line, path).is_none());
        }
    }

    #[test]
    fn loopback_buffers_code_without_reflecting_it() {
        let mut page = String::new();
        let result = start(false, |url| {
            page = url.into();
            Ok(())
        })
        .unwrap();
        let id = result["flow"].as_str().unwrap();
        assert!(!ready(id, "").unwrap());
        let page = Url::parse(&page).unwrap();
        let callback = page
            .query_pairs()
            .find(|(k, _)| k == "callback_url")
            .unwrap()
            .1;
        let url = Url::parse(&callback).unwrap();
        assert_eq!(url.host_str(), Some("127.0.0.1"));
        let limit = Duration::from_secs(3);
        let addr = (std::net::Ipv4Addr::LOCALHOST, url.port().unwrap()).into();
        let mut client = TcpStream::connect_timeout(&addr, limit).unwrap();
        client.set_read_timeout(Some(limit)).unwrap();
        write!(
            client,
            "GET {}?code=loopback-test HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            url.path()
        )
        .unwrap();
        let mut reply = String::new();
        client.read_to_string(&mut reply).unwrap();
        assert!(reply.starts_with("HTTP/1.1 200") && !reply.contains("loopback-test"));
        assert!(ready(id, "").unwrap());
        assert_eq!(take(id, "").unwrap()["code"], "loopback-test");
    }

    #[test]
    fn cancellation_and_expiry_invalidate_flow() {
        for expire in [false, true] {
            let result = start(true, |_| Ok(())).unwrap();
            let id = result["flow"].as_str().unwrap();
            assert!(!ready(id, "").unwrap());
            if expire {
                flows().unwrap().get_mut(id).unwrap().expires = Instant::now();
            } else {
                cancel(id).unwrap();
            }
            assert!(ready(id, "code").is_err());
            assert!(take(id, "code").is_err());
        }
    }
}
