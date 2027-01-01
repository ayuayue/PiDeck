//! Same-origin, bounded HTTP/1 transport for both Serve and explicit private LAN.
use super::{ApiError, ApiResult, Host, gateway};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Method, Request, Response,
    body::{Body, Bytes, Frame, Incoming},
    header,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    convert::Infallible,
    net::TcpListener,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    task::{Context, Poll},
    thread,
    time::{Duration, Instant},
};
use tokio::{
    sync::{Semaphore, mpsc, oneshot},
    time::timeout,
};

enum ReplyBody {
    Full(Full<Bytes>),
    Sse(SseBody),
}
impl Body for ReplyBody {
    type Data = Bytes;
    type Error = Infallible;
    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        match self.get_mut() {
            ReplyBody::Full(body) => Pin::new(body).poll_frame(cx),
            ReplyBody::Sse(body) => match body.rx.poll_recv(cx) {
                Poll::Ready(Some(item)) => Poll::Ready(Some(Ok(Frame::data(item)))),
                Poll::Ready(None) => Poll::Ready(None),
                Poll::Pending => Poll::Pending,
            },
        }
    }
    fn is_end_stream(&self) -> bool {
        match self {
            ReplyBody::Full(body) => body.is_end_stream(),
            // An open SSE channel never reports EOF before the receiver closes.
            ReplyBody::Sse(_) => false,
        }
    }
    fn size_hint(&self) -> hyper::body::SizeHint {
        match self {
            ReplyBody::Full(body) => body.size_hint(),
            ReplyBody::Sse(_) => hyper::body::SizeHint::new(),
        }
    }
}

struct SseBody {
    rx: mpsc::Receiver<Bytes>,
    stop: Arc<AtomicBool>,
}
impl Drop for SseBody {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}
type Reply = Response<ReplyBody>;
fn response(status: u16, mime: &str, bytes: Bytes) -> Reply {
    Response::builder().status(status)
        .header(header::CONTENT_TYPE,mime)
        .header(header::CACHE_CONTROL,"no-store")
        .header("X-Content-Type-Options","nosniff")
        .header("Referrer-Policy","no-referrer")
        .header("Cross-Origin-Resource-Policy","same-origin")
        .header("Content-Security-Policy","default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data: blob:")
        .body(ReplyBody::Full(Full::new(bytes))).unwrap()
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

fn cookie_token(headers: &header::HeaderMap, host: &Host) -> String {
    headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .filter_map(|v| v.trim().split_once('='))
        .find(|(name, _)| *name == cookie(host))
        .map(|(_, v)| v.to_owned())
        .unwrap_or_default()
}

fn sse_reply(rx: mpsc::Receiver<Bytes>, stop: Arc<AtomicBool>) -> Reply {
    let base = response(200, "text/event-stream; charset=utf-8", Bytes::new());
    let (mut parts, _) = base.into_parts();
    parts.headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-cache"),
    );
    parts
        .headers
        .insert("X-Accel-Buffering", header::HeaderValue::from_static("no"));
    Response::from_parts(parts, ReplyBody::Sse(SseBody { rx, stop }))
}

fn sse_frame(value: &Value) -> Bytes {
    Bytes::from(format!("data: {value}\n\n"))
}

async fn sse(
    host: Arc<Host>,
    query: Option<String>,
    headers: &header::HeaderMap,
    sse_workers: Arc<Semaphore>,
) -> ApiResult<Reply> {
    let fetch_site = headers
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !matches!(fetch_site, "" | "same-origin") {
        return Err(ApiError(403, "请从桌面显示的地址打开".into()));
    }
    let token = cookie_token(headers, &host);
    let params: HashMap<String, String> =
        url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes())
            .into_owned()
            .collect();
    let handle = params
        .get("handle")
        .filter(|s| !s.is_empty() && s.len() <= 2048)
        .cloned()
        .ok_or_else(ApiError::bad)?;
    let since = params
        .get("since")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let permit = sse_workers
        .try_acquire_owned()
        .map_err(|_| ApiError(503, "推送连接已满".into()))?;
    // Bind once (handle lookup + project check) and send a baseline frame before streaming.
    let (mut binding, initial) = tokio::task::spawn_blocking({
        let host = host.clone();
        let token = token.clone();
        move || {
            let mut binding = gateway::bind_stream(&host, &token, &handle)?;
            let initial = binding.poll(&host, &token, since, 0, 50)?;
            Ok::<_, ApiError>((binding, initial))
        }
    })
    .await
    .map_err(|_| ApiError(500, "远程推送异常".into()))??;
    let mut cursor = initial["cursor"].as_u64().unwrap_or(since);
    let (tx, rx) = mpsc::channel::<Bytes>(64);
    let stop = Arc::new(AtomicBool::new(false));
    let stop_for_worker = stop.clone();
    let _ = tx.try_send(sse_frame(&initial));
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut last_beat = Instant::now();
        while !stop_for_worker.load(Ordering::SeqCst) {
            if last_beat.elapsed() >= Duration::from_secs(10) {
                if tx
                    .try_send(Bytes::from_static(b"event: ping\ndata: {}\n\n"))
                    .is_ok()
                {
                    last_beat = Instant::now();
                }
            }
            let before = cursor;
            match binding.poll(&host, &token, cursor, 2000, 50) {
                Ok(mut next) => {
                    cursor = next["cursor"].as_u64().unwrap_or(cursor);
                    let skipped = next["skipped"] == true;
                    if cursor != before || skipped {
                        if let Some(obj) = next.as_object_mut() {
                            obj.remove("longPoll");
                            if !skipped {
                                obj.remove("skipped");
                            }
                        }
                        if tx.blocking_send(sse_frame(&next)).is_err() {
                            break;
                        }
                        last_beat = Instant::now();
                    }
                    if skipped {
                        break;
                    }
                }
                Err(err) if matches!(err.0, 401 | 403 | 404 | 409 | 410) => {
                    let close = json!({"status": err.0});
                    let _ =
                        tx.blocking_send(Bytes::from(format!("event: close\ndata: {close}\n\n")));
                    break;
                }
                Err(_) => thread::sleep(Duration::from_millis(500)),
            }
        }
    });
    Ok(sse_reply(rx, stop))
}

async fn handle(
    host: Arc<Host>,
    req: Request<Incoming>,
    workers: Arc<Semaphore>,
    sse_workers: Arc<Semaphore>,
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
        if req.uri().path() == "/api/stream" {
            return sse(
                host,
                req.uri().query().map(str::to_owned),
                req.headers(),
                sse_workers,
            )
            .await;
        }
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
    let token = cookie_token(req.headers(), &host);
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
                let connections = Arc::new(Semaphore::new(64));
                let workers = Arc::new(Semaphore::new(24));
                let sse_workers = Arc::new(Semaphore::new(32));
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
                    let (host, workers, sse_workers) =
                        (host.clone(), workers.clone(), sse_workers.clone());
                    tokio::spawn(async move {
                        let _slot = slot;
                        let service = service_fn(move |req| {
                            let (host, workers, sse_workers) =
                                (host.clone(), workers.clone(), sse_workers.clone());
                            async move {
                                let result = handle(host, req, workers, sse_workers)
                                    .await
                                    .unwrap_or_else(|ApiError(code, msg)| {
                                        json_reply(code, json!({"error":msg}))
                                    });
                                Ok::<_, Infallible>(result)
                            }
                        });
                        let mut http = hyper::server::conn::http1::Builder::new();
                        http.timer(TokioTimer::new())
                            .header_read_timeout(Duration::from_secs(12))
                            .max_buf_size(32768);
                        let _ = timeout(
                            Duration::from_secs(1800),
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn sse_reply_streams_incrementally_and_signals_stop_when_client_drops() {
        assert_eq!(
            sse_frame(&json!({"cursor":7})),
            Bytes::from_static(b"data: {\"cursor\":7}\n\n")
        );

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel::<Bytes>(8);
        let stop = Arc::new(AtomicBool::new(false));
        let server_stop = stop.clone();
        let (got_first_tx, got_first_rx) = std::sync::mpsc::channel::<()>();

        let producer = thread::spawn(move || {
            thread::sleep(Duration::from_millis(40));
            tx.blocking_send(Bytes::from_static(b"data: first-marker\n\n"))
                .unwrap();
            got_first_rx.recv_timeout(Duration::from_secs(3)).unwrap();
            // Keep offering bytes until the server drops the receiver on disconnect.
            for _ in 0..50 {
                if stop_for_sender_check_or_send(&tx) {
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
        });

        let server = thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                let (stream, _) = timeout(Duration::from_secs(3), listener.accept())
                    .await
                    .unwrap()
                    .unwrap();
                let slot = Arc::new(std::sync::Mutex::new(Some((rx, server_stop))));
                let service = service_fn(move |_req| {
                    let (rx, stop) = slot.lock().unwrap().take().unwrap();
                    let reply = sse_reply(rx, stop);
                    async move { Ok::<_, Infallible>(reply) }
                });
                let mut http = hyper::server::conn::http1::Builder::new();
                http.timer(TokioTimer::new());
                let _ = timeout(
                    Duration::from_secs(4),
                    http.serve_connection(TokioIo::new(stream), service),
                )
                .await;
                // Give the runtime a tick to drop the response body on connection close.
                tokio::time::sleep(Duration::from_millis(50)).await;
            });
        });

        let mut client = std::net::TcpStream::connect(addr).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        client
            .write_all(b"GET /api/stream HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .unwrap();
        let mut received = Vec::new();
        let mut chunk = [0u8; 1024];
        while !String::from_utf8_lossy(&received).contains("first-marker") {
            let n = client.read(&mut chunk).unwrap();
            assert!(n > 0);
            received.extend_from_slice(&chunk[..n]);
        }
        let text = String::from_utf8_lossy(&received);
        assert!(text.starts_with("HTTP/1.1 200"), "{text}");
        assert!(text.contains("text/event-stream"), "{text}");
        assert!(text.contains("no-cache"), "{text}");
        assert!(
            !text.contains("second-marker"),
            "second frame must arrive only after the first was consumed"
        );
        got_first_tx.send(()).unwrap();
        drop(client);

        producer.join().unwrap();
        server.join().unwrap();
        assert!(
            stop.load(Ordering::SeqCst),
            "dropping the stream must signal the worker to stop"
        );
    }

    fn stop_for_sender_check_or_send(tx: &mpsc::Sender<Bytes>) -> bool {
        tx.try_send(Bytes::from_static(b"data: second-marker\n\n"))
            .is_err()
    }

    #[test]
    fn sse_route_checks_same_origin_cookie_and_handle() {
        let dir = std::env::temp_dir().join(format!("pideck-sse-{}", access_secret_for_test()));
        std::fs::create_dir_all(&dir).unwrap();
        let origin = "http://127.0.0.1:18765";
        let mut access = super::super::access::Access::load(dir.join("devices.json")).unwrap();
        access.start(origin).unwrap();
        let host = Arc::new(Host {
            root: dir.clone(),
            state: dir.clone(),
            origin: origin.to_owned(),
            access: std::sync::Mutex::new(access),
            chat: std::sync::Mutex::new(gateway::Bindings::default()),
            issue: std::sync::Mutex::new(None),
            verified_at: std::sync::atomic::AtomicU64::new(super::super::access::now()),
        });
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let query = Some("handle=missing&since=0".to_owned());

        let mut cross = header::HeaderMap::new();
        cross.insert(
            "sec-fetch-site",
            header::HeaderValue::from_static("cross-site"),
        );
        assert_eq!(
            rt.block_on(sse(
                host.clone(),
                query.clone(),
                &cross,
                Arc::new(Semaphore::new(2))
            ))
            .err()
            .unwrap()
            .0,
            403
        );

        let empty = header::HeaderMap::new();
        assert_eq!(
            rt.block_on(sse(
                host.clone(),
                query.clone(),
                &empty,
                Arc::new(Semaphore::new(2))
            ))
            .err()
            .unwrap()
            .0,
            401
        );

        let token = {
            let mut auth = host.access.lock().unwrap();
            let mut view = json!({});
            auth.status(&mut view);
            let pair = auth.pair(&view).unwrap();
            let mut pending_view = json!({});
            auth.status(&mut pending_view);
            let pending = pending_view["pending"].clone();
            auth.decide(pending["id"].as_str().unwrap(), true, false)
                .unwrap();
            auth.confirm(&pair).unwrap().unwrap()
        };
        let mut authed = header::HeaderMap::new();
        authed.insert(
            header::COOKIE,
            header::HeaderValue::from_str(&format!("{}={token}", cookie(&host))).unwrap(),
        );
        assert_eq!(
            rt.block_on(sse(
                host.clone(),
                query,
                &authed,
                Arc::new(Semaphore::new(2))
            ))
            .err()
            .unwrap()
            .0,
            410
        );
        drop(host);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn access_secret_for_test() -> String {
        super::super::access::secret().unwrap()
    }
}
