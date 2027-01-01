//! Loopback only. No browser CORS, device cookies, URL credentials or desktop routes.
use super::{Grant, Host, conversations, delegations, mcp, query};
use http_body_util::{BodyExt, Either, Full, Limited};
use hyper::{
    Method, Request, Response,
    body::{Body, Bytes, Frame, Incoming},
    header,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    convert::Infallible,
    net::TcpListener,
    pin::Pin,
    sync::{Arc, atomic::Ordering},
    task::{Context, Poll},
    thread,
    time::Duration,
};
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot},
    time::timeout,
};

type Reply = Response<Either<Full<Bytes>, Events>>;

struct Events {
    rx: mpsc::Receiver<Bytes>,
    _permit: OwnedSemaphorePermit,
}
impl Body for Events {
    type Data = Bytes;
    type Error = Infallible;
    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        self.rx
            .poll_recv(cx)
            .map(|chunk| chunk.map(|data| Ok(Frame::data(data))))
    }
}

fn frame(value: &Value) -> Bytes {
    Bytes::from(format!("data: {value}\n\n"))
}

fn observe(
    host: &Host,
    grant: &Grant,
    args: Value,
    delegated: bool,
) -> Result<(Value, Option<delegations::Change>), &'static str> {
    if delegated {
        return host.observe_delegation(grant, "delegation", args);
    }
    let mut rx = host.receipt(grant, &args, false)?;
    let data = conversations::snapshot(args, &rx.borrow_and_update());
    Ok((data, Some(delegations::Change::Progress(rx))))
}

fn events(
    host: Arc<Host>,
    grant: &Grant,
    args: Value,
    delegated: bool,
) -> Result<Reply, &'static str> {
    let (initial, mut change) = observe(&host, grant, args.clone(), delegated)?;
    let permit = host
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| "Subscription limit reached")?;
    let (tx, rx) = mpsc::channel(3);
    let digest = grant.digest;
    let _ = tx.try_send(frame(&initial));
    if matches!(initial["status"].as_str(), Some("pending" | "running")) {
        tokio::spawn(async move {
            let mut previous = initial;
            let mut ticks = 0;
            while let Some(mut watch) = change {
                let changed = timeout(Duration::from_secs(1), watch.wait()).await.is_ok();
                if tx.is_closed() || host.identify(&digest).is_none() {
                    break;
                }
                ticks += 1;
                if !changed && ticks % 10 != 0 {
                    change = Some(watch);
                    continue;
                }
                let check = host.clone();
                let ids = args.clone();
                // Observe the state and its version together across the decision → execution handoff.
                let Ok(Some((result, next))) = tokio::task::spawn_blocking(move || {
                    let grant = check.identify(&digest)?;
                    observe(&check, &grant, ids, delegated).ok()
                })
                .await
                else {
                    break;
                };
                if host.identify(&digest).is_none() {
                    break;
                }
                let data = if result["status"] == previous["status"] {
                    Bytes::from_static(b": keep-alive\n\n")
                } else {
                    frame(&result)
                };
                if tx.try_send(data).is_err()
                    || !matches!(result["status"].as_str(), Some("pending" | "running"))
                {
                    break;
                }
                previous = result;
                change = next;
            }
        });
    }
    let body = Events {
        rx,
        _permit: permit,
    };
    Ok(Response::builder()
        .status(200)
        .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Either::Right(body))
        .unwrap())
}

fn reply(status: u16, body: Value) -> Reply {
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if status == 401 {
        builder = builder.header(header::WWW_AUTHENTICATE, "Bearer");
    }
    let bytes = if status == 202 {
        Bytes::new()
    } else {
        Bytes::from(body.to_string())
    };
    builder.body(Either::Left(Full::new(bytes))).unwrap()
}
fn error(status: u16) -> Reply {
    let reason = hyper::StatusCode::from_u16(status)
        .ok()
        .and_then(|s| s.canonical_reason())
        .unwrap_or("Error");
    reply(status, json!({"error":reason}))
}
fn method(allowed: &'static str) -> Reply {
    let mut response = error(405);
    response
        .headers_mut()
        .insert(header::ALLOW, header::HeaderValue::from_static(allowed));
    response
}
fn params(raw: &str) -> Result<Value, u16> {
    let mut args = serde_json::Map::new();
    for (key, value) in url::form_urlencoded::parse(raw.as_bytes()) {
        let value = match key.as_ref() {
            "offset" | "limit" | "beforeIndex" => {
                json!(value.parse::<usize>().map_err(|_| 400u16)?)
            }
            "projectId" | "sessionId" | "query" | "requestId" => Value::String(value.into_owned()),
            _ => return Err(400),
        };
        if args.insert(key.into_owned(), value).is_some() {
            return Err(400);
        }
    }
    Ok(Value::Object(args))
}

async fn handle(
    host: Arc<Host>,
    req: Request<Incoming>,
    workers: Arc<Semaphore>,
) -> Result<Reply, u16> {
    let headers = req.headers();
    let one = |name: &str| {
        let mut values = headers.get_all(name).iter();
        let value = values.next().and_then(|v| v.to_str().ok());
        value.filter(|_| values.next().is_none())
    };
    if one("host") != Some(host.authority.as_str())
        || req.uri().authority().is_some()
        || (headers.contains_key(header::ORIGIN)
            && one("origin") != Some(format!("http://{}", host.authority).as_str()))
    {
        return Err(403);
    }
    let token = one("authorization")
        .and_then(|v| v.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .ok_or(401u16)?
        .1;
    let digest: [u8; 32] = Sha256::digest(token.as_bytes()).into();
    host.identify(&digest).ok_or(401u16)?;
    let permit = workers.try_acquire_owned().map_err(|_| 503u16)?;
    let (op, method_name) = match req.uri().path() {
        "/mcp" => (None, "POST"),
        "/api/v1/delegations" if req.method() == Method::GET => (Some("delegation"), "GET"),
        "/api/v1/delegations" if req.method() == Method::POST => (Some("delegate"), "POST"),
        "/api/v1/delegations" => return Ok(method("GET, POST")),
        "/api/v1/delegations/events" => (Some("delegation_events"), "GET"),
        "/api/v1/delegations/cancel" => (Some("cancel_delegation"), "POST"),
        "/api/v1/conversations" => (Some("create"), "POST"),
        "/api/v1/messages" => (Some("send"), "POST"),
        "/api/v1/replies" => (Some("reply"), "GET"),
        "/api/v1/events" => (Some("events"), "GET"),
        "/api/v1/cancel" => (Some("cancel"), "POST"),
        "/api/v1/projects" => (Some("projects"), "GET"),
        "/api/v1/sessions" => (Some("sessions"), "GET"),
        "/api/v1/tasks" => (Some("tasks"), "GET"),
        "/api/v1/history" => (Some("history"), "GET"),
        _ => return Err(404),
    };
    if req.method() != method_name {
        return Ok(method(method_name));
    }
    let args = if req.method() == Method::POST {
        if req.uri().query().is_some()
            || (op.is_none()
                && headers.contains_key("mcp-protocol-version")
                && !matches!(
                    one("mcp-protocol-version"),
                    Some("2025-03-26" | "2025-06-18" | "2025-11-25")
                ))
        {
            return Err(400);
        }
        if !one("content-type").is_some_and(|v| {
            v.split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .eq_ignore_ascii_case("application/json")
        }) {
            return Err(415);
        }
        if headers.contains_key(header::ACCEPT)
            && !headers.get_all(header::ACCEPT).iter().any(|value| {
                value.to_str().is_ok_and(|v| {
                    v.split(',').any(|mime| {
                        matches!(
                            mime.split(';').next().unwrap_or_default().trim(),
                            "application/json" | "*/*"
                        )
                    })
                })
            })
        {
            return Err(406);
        }
        let bytes = timeout(
            Duration::from_secs(10),
            Limited::new(req.into_body(), 64 * 1024).collect(),
        )
        .await
        .map_err(|_| 408u16)?
        .map_err(|_| 413u16)?
        .to_bytes();
        let Ok(message) = serde_json::from_slice(&bytes) else {
            if op.is_some() {
                return Err(400);
            }
            return Ok(reply(
                400,
                json!({"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error"},"id":null}),
            ));
        };
        message
    } else {
        params(req.uri().query().unwrap_or_default())?
    };
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let grant = host.identify(&digest).ok_or(401u16)?;
        let query = |op: &str, args| host.query(&grant, op, args);
        let result = if let Some(op) = op {
            let response = if matches!(op, "events" | "delegation_events") {
                events(host.clone(), &grant, args, op == "delegation_events")
            } else {
                query(op, args).map(|data| reply(200, data))
            };
            match response {
                Ok(data) => {
                    if op == "projects" {
                        grant.rest_projects_seen.store(true, Ordering::Relaxed);
                    }
                    data
                }
                Err(msg) => reply(
                    match msg {
                        query::INVALID => 400,
                        query::FORBIDDEN | conversations::DENIED | delegations::DENIED => 403,
                        conversations::CONFLICT => 409,
                        conversations::CLOSED => 410,
                        conversations::LIMIT | delegations::LIMIT => 429,
                        query::MISSING | query::NO_HISTORY | delegations::MISSING => 404,
                        _ => 503,
                    },
                    json!({"error":msg}),
                ),
            }
        } else {
            match mcp::handle(
                args,
                mcp::Permissions {
                    read_history: grant.read_history,
                    send_messages: grant.conversations.is_some(),
                    delegate_tasks: grant.delegations.is_some(),
                },
                query,
            ) {
                Some(data) => {
                    if data["result"]["tools"].is_array() {
                        grant.mcp_tools_seen.store(true, Ordering::Relaxed);
                    }
                    reply(200, data)
                }
                None => reply(202, Value::Null),
            }
        };
        // A slow catalog scan must not release results after desktop revocation.
        host.identify(&digest).ok_or(401u16)?;
        Ok(result)
    })
    .await
    .map_err(|_| 500u16)?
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
        .name("agent-api".into())
        .spawn(move || {
            rt.block_on(async move {
                let connections = Arc::new(Semaphore::new(32));
                let workers = Arc::new(Semaphore::new(8));
                while matches!(stop.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
                    let Ok(accepted) = timeout(Duration::from_millis(100), listener.accept()).await
                    else {
                        continue;
                    };
                    let Ok((stream, peer)) = accepted else { break };
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    let Ok(slot) = connections.clone().try_acquire_owned() else {
                        continue;
                    };
                    let (host, workers) = (host.clone(), workers.clone());
                    tokio::spawn(async move {
                        let _slot = slot;
                        let service = service_fn(move |req| {
                            let response = handle(host.clone(), req, workers.clone());
                            async move { Ok::<_, Infallible>(response.await.unwrap_or_else(error)) }
                        });
                        let mut http = hyper::server::conn::http1::Builder::new();
                        http.timer(TokioTimer::new())
                            .header_read_timeout(Duration::from_secs(10))
                            .max_buf_size(32768);
                        let _ = timeout(
                            // Allow a fresh event stream to outlast a 180s model turn.
                            Duration::from_secs(210),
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
