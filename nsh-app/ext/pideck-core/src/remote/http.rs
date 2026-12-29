//! Same-origin, bounded HTTP/1 transport for both Serve and explicit private LAN.
use super::{ApiError, ApiResult, Host, gateway};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Method, Request, Response,
    body::{Bytes, Incoming},
    header,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{Value, json};
use std::{convert::Infallible, net::TcpListener, sync::Arc, thread, time::Duration};
use tokio::{
    sync::{Semaphore, oneshot},
    time::timeout,
};

type Reply = Response<Full<Bytes>>;
fn response(status: u16, mime: &str, bytes: Bytes) -> Reply {
    Response::builder().status(status)
        .header(header::CONTENT_TYPE,mime)
        .header(header::CACHE_CONTROL,"no-store")
        .header("X-Content-Type-Options","nosniff")
        .header("Referrer-Policy","no-referrer")
        .header("Cross-Origin-Resource-Policy","same-origin")
        .header("Content-Security-Policy","default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data: blob:")
        .body(Full::new(bytes)).unwrap()
}
fn json_reply(status: u16, v: Value) -> Reply {
    response(
        status,
        "application/json; charset=utf-8",
        Bytes::from(v.to_string()),
    )
}
fn asset(path: &str) -> ApiResult<Reply> {
    macro_rules! bundle {
        ($name:literal) => {
            Bytes::from_static(include_bytes!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../mobile-web/",
                $name
            )))
        };
    }
    let js = "text/javascript; charset=utf-8";
    let (mime, bytes) = match path {
        "/" | "/index.html" => ("text/html; charset=utf-8", bundle!("index.html")),
        "/app.js" => (js, bundle!("app.js")),
        "/notify.js" => (js, bundle!("notify.js")),
        "/ui.js" => (js, bundle!("ui.js")),
        "/chat.js" => (js, bundle!("chat.js")),
        "/timeline.js" => (js, bundle!("timeline.js")),
        "/timeline.css" => ("text/css; charset=utf-8", bundle!("timeline.css")),
        "/images.js" => (js, bundle!("images.js")),
        "/editor.js" => (js, bundle!("editor.js")),
        "/git-sync.js" => (js, bundle!("git-sync.js")),
        "/console.js" => (js, bundle!("console.js")),
        "/editor.css" => ("text/css; charset=utf-8", bundle!("editor.css")),
        "/git-sync.css" => ("text/css; charset=utf-8", bundle!("git-sync.css")),
        "/files.js" => (js, bundle!("files.js")),
        "/files.css" => ("text/css; charset=utf-8", bundle!("files.css")),
        "/composer.js" => (js, bundle!("composer.js")),
        "/composer.css" => ("text/css; charset=utf-8", bundle!("composer.css")),
        "/ink.css" => ("text/css; charset=utf-8", bundle!("ink.css")),
        "/icon.svg" | "/favicon.ico" => ("image/svg+xml", bundle!("icon.svg")),
        "/manifest.webmanifest" => ("application/manifest+json", bundle!("manifest.webmanifest")),
        _ => return Err(ApiError(404, "页面不存在".into())),
    };
    let mut reply = response(200, mime, bytes);
    if path == "/icon.svg" {
        reply
            .headers_mut()
            .insert("x-pideck-remote", header::HeaderValue::from_static("1"));
    }
    Ok(reply)
}

fn cookie(host: &Host) -> &'static str {
    if host.origin.starts_with("https:") {
        "__Host-pideck"
    } else {
        "pideck-lan"
    }
}
fn set_cookie(mut reply: Reply, host: &Host, token: &str) -> Reply {
    let attrs = if host.origin.starts_with("https:") {
        "Secure; Path=/; Max-Age=2592000"
    } else {
        "Path=/api/; Max-Age=3600"
    };
    let attrs = if token.is_empty() {
        attrs.split("Max-Age").next().unwrap().to_owned() + "Max-Age=0"
    } else {
        attrs.to_owned()
    };
    reply.headers_mut().insert(
        header::SET_COOKIE,
        format!(
            "{}={token}; HttpOnly; SameSite=Strict; {attrs}",
            cookie(host)
        )
        .parse()
        .unwrap(),
    );
    reply
}
fn execute(host: &Host, op: &str, body: Value, token: &str) -> ApiResult<Reply> {
    host.online()?;
    if !body.is_object() {
        return Err(ApiError::bad());
    }
    let (id, rights) = {
        let mut auth = host.access()?;
        match op {
            "pair" => return Ok(json_reply(200, auth.pair(&body)?)),
            "confirm" => {
                return Ok(match auth.confirm(&body)? {
                    None => json_reply(200, json!({"pending":true})),
                    Some(token) => set_cookie(json_reply(200, json!({"ok":true})), host, &token),
                });
            }
            _ => auth.identify(token)?,
        }
    };
    if op == "logout" {
        host.access()?.revoke(&id)?;
        return Ok(set_cookie(json_reply(200, json!({"ok":true})), host, ""));
    }
    let value = gateway::dispatch(host, &id, rights, op, &body, token)?;
    // A revocation while a slow history scan or agent request ran must suppress its result.
    host.online()?;
    host.access()?.identify(token)?;
    Ok(json_reply(200, value))
}

async fn handle(
    host: Arc<Host>,
    req: Request<Incoming>,
    workers: Arc<Semaphore>,
) -> ApiResult<Reply> {
    let forbidden = || ApiError(403, "请从桌面显示的地址打开".into());
    let get = |name: header::HeaderName| {
        req.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
    };
    if get(header::HOST) != host.origin.split_once("://").unwrap().1
        || req.uri().authority().is_some()
    {
        return Err(forbidden());
    }
    host.online()?;
    if req.method() == Method::GET {
        return asset(req.uri().path());
    }
    let op = req
        .uri()
        .path()
        .strip_prefix("/api/")
        .ok_or_else(ApiError::bad)?
        .to_owned();
    if req.method() != Method::POST
        || get(header::ORIGIN) != host.origin
        || get(header::CONTENT_TYPE)
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            != "application/json"
    {
        return Err(forbidden());
    }
    let token = get(header::COOKIE)
        .split(';')
        .filter_map(|v| v.trim().split_once('='))
        .find(|(name, _)| *name == cookie(&host))
        .map(|(_, v)| v)
        .unwrap_or("")
        .to_owned();
    if !matches!(op.as_str(), "pair" | "confirm") {
        let (_, rights) = host.access()?.identify(&token)?;
        if matches!(op.as_str(), "upload" | "editSave") {
            rights.check(&op)?;
        }
    }
    let permit = workers
        .try_acquire_owned()
        .map_err(|_| ApiError(503, "电脑忙，请稍后重试".into()))?;
    let max = if matches!(op.as_str(), "send" | "upload") {
        12 * 1024 * 1024
    } else if op == "editSave" {
        4 * 1024 * 1024
    } else {
        64 * 1024
    };
    let bytes = timeout(
        Duration::from_secs(30),
        Limited::new(req.into_body(), max).collect(),
    )
    .await
    .map_err(|_| ApiError(408, "请求超时".into()))?
    .map_err(|_| ApiError(413, "请求内容过大".into()))?
    .to_bytes();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let body = serde_json::from_slice(&bytes).map_err(|_| ApiError::bad())?;
        execute(&host, &op, body, &token)
    })
    .await
    .map_err(|_| ApiError(500, "远程操作异常".into()))?
}

pub(super) fn listen(
    listener: TcpListener,
    host: Arc<Host>,
    mut stop: oneshot::Receiver<()>,
) -> Result<thread::JoinHandle<()>, String> {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "无法创建网络线程")?;
    let listener = {
        let _enter = rt.enter();
        tokio::net::TcpListener::from_std(listener).map_err(|_| "无法创建监听器")?
    };
    thread::Builder::new()
        .name("remote-http".into())
        .spawn(move || {
            rt.block_on(async move {
                let connections = Arc::new(Semaphore::new(48));
                let workers = Arc::new(Semaphore::new(8));
                while matches!(stop.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
                    let Ok(accepted) = timeout(Duration::from_millis(200), listener.accept()).await
                    else {
                        continue;
                    };
                    let Ok((stream, peer)) = accepted else {
                        host.fail("网络监听失败".into());
                        break;
                    };
                    // Serve connects over loopback. LAN requests must also originate on a private network.
                    if !peer.ip().is_loopback()
                        && !matches!(peer.ip(), std::net::IpAddr::V4(ip) if ip.is_private())
                    {
                        continue;
                    }
                    let Ok(slot) = connections.clone().try_acquire_owned() else {
                        continue;
                    };
                    let (host, workers) = (host.clone(), workers.clone());
                    tokio::spawn(async move {
                        let _slot = slot;
                        let service = service_fn(move |req| {
                            let (host, workers) = (host.clone(), workers.clone());
                            async move {
                                let result = handle(host, req, workers).await.unwrap_or_else(
                                    |ApiError(code, msg)| json_reply(code, json!({"error":msg})),
                                );
                                Ok::<_, Infallible>(result)
                            }
                        });
                        let mut http = hyper::server::conn::http1::Builder::new();
                        http.timer(TokioTimer::new())
                            .header_read_timeout(Duration::from_secs(12))
                            .max_buf_size(32768);
                        let _ = timeout(
                            Duration::from_secs(180),
                            http.serve_connection(TokioIo::new(stream), service),
                        )
                        .await;
                    });
                }
            });
            rt.shutdown_timeout(Duration::from_millis(250));
        })
        .map_err(|_| "启动网络线程失败".into())
}
