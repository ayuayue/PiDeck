use super::*;
use http_body_util::{BodyExt, Limited};
use hyper::{
    Request, Response,
    body::{Bytes, Incoming},
    header,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use std::{
    collections::HashMap,
    convert::Infallible,
    path::PathBuf,
    time::{Duration, Instant},
};

fn reply(status: u16, body: String) -> Response<upstream::GatewayBody> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(upstream::GatewayBody::Full(http_body_util::Full::new(
            Bytes::from(body),
        )))
        .unwrap()
}

async fn handle(
    req: Request<Incoming>,
    state_dir: PathBuf,
    agent_dir: PathBuf,
) -> Result<Response<upstream::GatewayBody>, Infallible> {
    let result = route(req, &state_dir, &agent_dir).await;
    Ok(match result {
        Ok(response) => response,
        Err((status, message)) => reply(status, serde_json::json!({"error":message}).to_string()),
    })
}

async fn route(
    req: Request<Incoming>,
    state_dir: &PathBuf,
    agent_dir: &PathBuf,
) -> Result<Response<upstream::GatewayBody>, (u16, String)> {
    let state = load(&state_dir.join(FILE)).map_err(|e| (503, e))?;
    let token = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .or_else(|| req.headers().get("x-api-key").and_then(|h| h.to_str().ok()));
    if !token.is_some_and(|token| authorized(&state, token)) {
        return Err((401, "unauthorized".into()));
    }
    let method = req.method().clone();
    let uri = req.uri().clone();
    let request_headers = req.headers().clone();
    let request_body = Limited::new(req.into_body(), 16 * 1024 * 1024)
        .collect()
        .await
        .map_err(|_| (413, "request body too large".into()))?
        .to_bytes();
    let path = uri.path().trim_start_matches('/');
    let (id, tail) = path
        .split_once('/')
        .ok_or((404, "route not found".into()))?;
    let route = state
        .routes
        .iter()
        .find(|r| r.id == id)
        .ok_or((404, "route not found".into()))?;
    let suffix = match route.protocol.as_str() {
        "openai-completions" if tail == "v1/chat/completions" => "chat/completions",
        "openai-responses" if tail == "v1/responses" => "responses",
        "anthropic-messages" if tail == "v1/messages" => "messages",
        _ => return Err((404, "endpoint does not match route protocol".into())),
    };
    let config = crate::model_config::get_in(agent_dir, state_dir);
    let ps = providers(&config).map_err(|e| (503, e))?;
    let candidates: Vec<_> = route
        .members
        .iter()
        .filter(|m| m.enabled && !cooling(&(id.to_owned(), m.provider_id.clone())))
        .filter_map(|m| provider_for(route, &m.provider_id, ps).ok().map(|p| (m, p)))
        .collect();
    if candidates.is_empty() {
        return Err((503, "no enabled route members".into()));
    }
    let offset = if route.strategy == "roundRobin" {
        next_slot(id, candidates.len())
    } else {
        0
    };
    let mut last_error = "all upstreams failed".to_owned();
    for i in 0..candidates.len() {
        let (member, provider) = candidates[(offset + i) % candidates.len()];
        let cooldown_key = (id.to_owned(), member.provider_id.clone());
        if cooling(&cooldown_key) {
            continue;
        }
        match super::upstream::send(
            method.clone(),
            uri.query().map(|q| format!("?{q}")).unwrap_or_default(),
            suffix,
            &request_headers,
            &request_body,
            route,
            provider,
            ps,
        )
        .await
        {
            Ok(response) => {
                clear_cooldown(&cooldown_key);
                return Ok(response);
            }
            Err((status, message, before_output))
                if before_output && (status == 429 || status >= 500 || status == 0) =>
            {
                mark_cooldown(cooldown_key);
                last_error = message
            }
            Err((status, message, _)) => {
                return Err((if status == 0 { 502 } else { status }, message));
            }
        }
    }
    Err((502, last_error))
}

static COOLDOWN: std::sync::OnceLock<std::sync::Mutex<HashMap<(String, String), Instant>>> =
    std::sync::OnceLock::new();
fn cooling(key: &(String, String)) -> bool {
    COOLDOWN
        .get_or_init(Default::default)
        .lock()
        .map(|map| map.get(key).is_some_and(|until| *until > Instant::now()))
        .unwrap_or(false)
}
fn mark_cooldown(key: (String, String)) {
    if let Ok(mut map) = COOLDOWN.get_or_init(Default::default).lock() {
        map.insert(key, Instant::now() + Duration::from_secs(30));
    }
}
fn clear_cooldown(key: &(String, String)) {
    if let Ok(mut map) = COOLDOWN.get_or_init(Default::default).lock() {
        map.remove(key);
    }
}

static NEXT: std::sync::OnceLock<std::sync::Mutex<HashMap<String, usize>>> =
    std::sync::OnceLock::new();
fn next_slot(id: &str, len: usize) -> usize {
    let map = NEXT.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    let Ok(mut map) = map.lock() else { return 0 };
    let slot = map.entry(id.to_owned()).or_default();
    let result = *slot % len;
    *slot = (*slot + 1) % len;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        path::{Path, PathBuf},
        process::Stdio,
        thread,
    };

    use tokio::io::AsyncWriteExt;

    fn fixture() -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "gateway-http-{}-{}",
            std::process::id(),
            crate::codes::nonce().unwrap()
        ));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn mock(status: u16, body: &'static [u8]) -> (String, thread::JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let join = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut byte = [0; 1];
            while !request.ends_with(b"\r\n\r\n") {
                stream.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            let header = String::from_utf8_lossy(&request).to_ascii_lowercase();
            let len = header
                .lines()
                .find_map(|line| {
                    line.strip_prefix("content-length:")
                        .and_then(|v| v.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            let start = request.len();
            request.resize(start + len, 0);
            stream.read_exact(&mut request[start..]).unwrap();
            write!(stream,"HTTP/1.1 {status} test\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
            stream.write_all(body).unwrap();
            request
        });
        (format!("http://{address}/v1"), join)
    }

    fn configure(
        state_dir: &Path,
        agent_dir: &Path,
        protocol: &str,
        members: Vec<(&str, String, &str)>,
    ) -> (String, String) {
        let secret = "gateway-test-secret".to_owned();
        let route_id = crate::codes::nonce().unwrap();
        let mut providers = serde_json::Map::new();
        let mut groups = serde_json::Map::new();
        providers.insert("root".into(),serde_json::json!({"baseUrl":"http://127.0.0.1:1/v1","api":protocol,"apiKey":"root-key","models":[{"id":"native-model","name":"Native model","api":protocol}]}));
        for (id, url, key) in &members {
            providers.insert((*id).into(),serde_json::json!({"baseUrl":url,"api":protocol,"apiKey":key,"models":[{"id":"native-model","name":"Native model","api":protocol}]}));
            groups.insert((*id).into(),serde_json::json!({"parentId":"root","name":id,"inheritBaseUrl":false,"inheritApi":false}));
        }
        std::fs::write(
            agent_dir.join("models.json"),
            serde_json::to_vec(&serde_json::json!({"providers":providers,"pideckGroups":groups}))
                .unwrap(),
        )
        .unwrap();
        let route = Route {
            id: route_id.clone(),
            name: "native".into(),
            protocol: protocol.into(),
            model_id: "native-model".into(),
            strategy: "priority".into(),
            members: members
                .iter()
                .map(|(id, _, _)| RouteMember {
                    provider_id: (*id).into(),
                    enabled: true,
                })
                .collect(),
        };
        save(
            &state_dir.join(FILE),
            &State {
                enabled: false,
                port: 0,
                keys: vec![Key {
                    id: "gateway-key-id".into(),
                    name: "test".into(),
                    digest: super::super::digest(&secret),
                }],
                routes: vec![route],
            },
        )
        .unwrap();
        (route_id, secret)
    }

    async fn gateway_request(
        state_dir: PathBuf,
        agent_dir: PathBuf,
        path: String,
        auth_name: &str,
        auth: &str,
        body: &[u8],
    ) -> std::process::Output {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(listen(listener, state_dir, agent_dir));
        let mut command =
            tokio::process::Command::from(crate::network::http::system_curl().unwrap());
        command
            .args([
                "-q",
                "--max-time",
                "8",
                "--silent",
                "--show-error",
                "--include",
                "--request",
                "POST",
                "--header",
                &if auth_name == "Authorization" {
                    format!("Authorization: Bearer {auth}")
                } else {
                    format!("{auth_name}: {auth}")
                },
                "--header",
                "Content-Type: application/json",
                "--data-binary",
                "@-",
                &format!("http://{address}{path}"),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = command.spawn().unwrap();
        child.stdin.take().unwrap().write_all(body).await.unwrap();
        let output = child.wait_with_output().await.unwrap();
        server.abort();
        output
    }

    fn mock_cutoff() -> (String, thread::JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let join = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut byte = [0; 1];
            while !request.ends_with(b"\r\n\r\n") {
                stream.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            let header = String::from_utf8_lossy(&request).to_ascii_lowercase();
            let len = header
                .lines()
                .find_map(|line| {
                    line.strip_prefix("content-length:")
                        .and_then(|v| v.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            let start = request.len();
            request.resize(start + len, 0);
            stream.read_exact(&mut request[start..]).unwrap();
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 64\r\nConnection: close\r\n\r\ndata: partial").unwrap();
            request
        });
        (format!("http://{address}/v1"), join)
    }

    fn monitor_unrequested_upstream() -> (String, thread::JoinHandle<bool>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let join = thread::spawn(move || {
            let until = std::time::Instant::now() + Duration::from_millis(350);
            while std::time::Instant::now() < until {
                match listener.accept() {
                    Ok(_) => return true,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5))
                    }
                    Err(_) => return true,
                }
            }
            false
        });
        (format!("http://{address}/v1"), join)
    }

    #[test]
    fn round_robin_and_cooldown_are_per_route_member() {
        let id = format!("route-{}", std::process::id());
        assert_eq!(next_slot(&id, 2), 0);
        assert_eq!(next_slot(&id, 2), 1);
        assert_eq!(next_slot(&id, 2), 0);
        let key = (id, "provider".to_owned());
        assert!(!cooling(&key));
        mark_cooldown(key.clone());
        assert!(cooling(&key));
        clear_cooldown(&key);
        assert!(!cooling(&key));
    }

    #[test]
    fn real_gateway_fails_over_before_output_and_preserves_native_sse() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let first = mock(503, b"retry");
            let second = mock(200, b"data: native\n\n");
            let state = fixture();
            let agent = fixture();
            let (route, secret) = configure(
                &state,
                &agent,
                "openai-completions",
                vec![
                    ("member-a", first.0, "upstream-a"),
                    ("member-b", second.0, "upstream-b"),
                ],
            );
            let raw = gateway_request(
                state.clone(),
                agent.clone(),
                format!("/{route}/v1/chat/completions"),
                "Authorization",
                &secret,
                br#"{"model":"native-model","stream":true,"input":"kept"}"#,
            )
            .await;
            assert!(raw.status.success());
            let response = String::from_utf8_lossy(&raw.stdout);
            assert!(response.starts_with("HTTP/1.1 200"), "{response}");
            assert!(response.contains("data: native\n\n"));
            let req_a = first.1.join().unwrap();
            let req_b = second.1.join().unwrap();
            let a = String::from_utf8_lossy(&req_a).to_ascii_lowercase();
            let b = String::from_utf8_lossy(&req_b).to_ascii_lowercase();
            assert!(a.starts_with("post /v1/chat/completions "));
            assert!(a.contains(&["authorization: bearer ", "upstream-a"].concat()));
            assert!(b.starts_with("post /v1/chat/completions "));
            assert!(b.contains(&["authorization: bearer ", "upstream-b"].concat()));
            assert!(!a.contains("gateway-test-secret") && !b.contains("gateway-test-secret"));
            assert!(!a.contains("user-agent:") && !b.contains("user-agent:"));
            assert!(b.ends_with(r#"{"model":"native-model","stream":true,"input":"kept"}"#));
            std::fs::remove_dir_all(state).unwrap();
            std::fs::remove_dir_all(agent).unwrap();
        });
    }

    #[test]
    fn real_gateway_uses_anthropic_native_messages_path_and_key() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let upstream = mock(200, b"event: message_stop\n\n");
            let state = fixture();
            let agent = fixture();
            let (route, secret) = configure(
                &state,
                &agent,
                "anthropic-messages",
                vec![(
                    "member",
                    upstream.0.trim_end_matches("/v1").into(),
                    "anthropic-secret",
                )],
            );
            let raw = gateway_request(
                state.clone(),
                agent.clone(),
                format!("/{route}/v1/messages"),
                "x-api-key",
                &secret,
                br#"{"model":"native-model","stream":true}"#,
            )
            .await;
            assert!(raw.status.success());
            let response = String::from_utf8_lossy(&raw.stdout);
            assert!(response.starts_with("HTTP/1.1 200"), "{response}");
            let request = String::from_utf8_lossy(&upstream.1.join().unwrap()).to_ascii_lowercase();
            assert!(request.starts_with("post /v1/messages "));
            assert!(request.contains("x-api-key: anthropic-secret"));
            assert!(!request.contains("gateway-test-secret"));
            assert!(request.ends_with(r#"{"model":"native-model","stream":true}"#));
            std::fs::remove_dir_all(state).unwrap();
            std::fs::remove_dir_all(agent).unwrap();
        });
    }
    #[test]
    fn interrupted_started_stream_is_not_replayed_to_next_key() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let first = mock_cutoff();
            let second = monitor_unrequested_upstream();
            let state = fixture();
            let agent = fixture();
            let (route, secret) = configure(
                &state,
                &agent,
                "openai-completions",
                vec![
                    ("member-a", first.0, "first-key"),
                    ("member-b", second.0, "second-key"),
                ],
            );
            let output = gateway_request(
                state.clone(),
                agent.clone(),
                format!("/{route}/v1/chat/completions"),
                "Authorization",
                &secret,
                br#"{"model":"native-model","stream":true}"#,
            )
            .await;
            let response = String::from_utf8_lossy(&output.stdout);
            assert!(response.contains("HTTP/1.1 200"));
            assert!(response.contains("data: partial"));
            assert!(
                !output.status.success(),
                "partial SSE was unexpectedly reported as complete"
            );
            first.1.join().unwrap();
            assert!(
                !second.1.join().unwrap(),
                "gateway replayed an already-started request"
            );
            std::fs::remove_dir_all(state).unwrap();
            std::fs::remove_dir_all(agent).unwrap();
        });
    }
}

pub(super) async fn listen(
    listener: tokio::net::TcpListener,
    state_dir: PathBuf,
    agent_dir: PathBuf,
) {
    loop {
        let (stream, _) = match listener.accept().await {
            Ok(v) => v,
            Err(_) => return,
        };
        let state = state_dir.clone();
        let agent = agent_dir.clone();
        tokio::spawn(async move {
            let service = service_fn(move |req| handle(req, state.clone(), agent.clone()));
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .await;
        });
    }
}
