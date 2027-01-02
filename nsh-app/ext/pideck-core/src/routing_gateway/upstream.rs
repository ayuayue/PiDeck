use super::*;
use http_body_util::Full;
use hyper::{
    HeaderMap, Method, Response,
    body::{Body, Bytes, Frame, SizeHint},
    header,
};
use std::{
    io,
    pin::Pin,
    task::{Context, Poll},
};
use tokio::sync::mpsc;

pub(super) enum GatewayBody {
    Full(Full<Bytes>),
    Stream(mpsc::Receiver<io::Result<Bytes>>),
}
impl Body for GatewayBody {
    type Data = Bytes;
    type Error = io::Error;
    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, io::Error>>> {
        match self.get_mut() {
            Self::Full(body) => Pin::new(body)
                .poll_frame(cx)
                .map(|v| v.map(|r| r.map_err(|never| match never {}))),
            Self::Stream(rx) => match rx.poll_recv(cx) {
                Poll::Ready(Some(bytes)) => Poll::Ready(Some(bytes.map(Frame::data))),
                Poll::Ready(None) => Poll::Ready(None),
                Poll::Pending => Poll::Pending,
            },
        }
    }
    fn is_end_stream(&self) -> bool {
        match self {
            Self::Full(body) => body.is_end_stream(),
            Self::Stream(_) => false,
        }
    }
    fn size_hint(&self) -> SizeHint {
        match self {
            Self::Full(body) => body.size_hint(),
            Self::Stream(_) => SizeHint::new(),
        }
    }
}

pub(super) async fn send(
    method: Method,
    query: String,
    suffix: &str,
    headers: &HeaderMap,
    body: &[u8],
    route: &Route,
    provider: &Value,
    providers: &[Value],
) -> Result<Response<GatewayBody>, (u16, String, bool)> {
    if method != Method::POST {
        return Err((405, "method not allowed".into(), true));
    }
    let base = effective_string(provider, providers, "baseUrl").ok_or((
        503,
        "upstream URL missing".into(),
        true,
    ))?;
    let mut url = url::Url::parse(base).map_err(|_| (503, "invalid upstream URL".into(), true))?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err((503, "invalid upstream URL".into(), true));
    }
    let base_path = url.path().trim_end_matches('/').to_owned();
    let version = if route.protocol == "anthropic-messages" && !base_path.ends_with("/v1") {
        "/v1"
    } else {
        ""
    };
    url.set_path(&format!("{base_path}{version}/{suffix}"));
    url.set_query(None);
    if !query.is_empty() {
        url.set_query(Some(query.trim_start_matches('?')))
    }
    if body.len() > 16 * 1024 * 1024 {
        return Err((413, "request body too large".into(), true));
    }
    let parsed: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| (400, "invalid JSON body".into(), true))?;
    if parsed["model"].as_str() != Some(&route.model_id) {
        return Err((400, "model does not match route".into(), true));
    }
    let key = provider["apiKey"]
        .as_str()
        .filter(|k| !k.starts_with('!'))
        .ok_or((503, "upstream credential unavailable".into(), true))?;
    let mut child = tokio::process::Command::from(
        crate::network::http::system_curl().map_err(|e| (503, e, true))?,
    );
    child.args([
        "-q",
        "--silent",
        "--show-error",
        "--include",
        "--no-buffer",
        "--globoff",
        "--max-time",
        "300",
        "--proto",
        "=http,https",
        "--request",
        method.as_str(),
        "--header",
        "User-Agent:",
        "--header",
        "Accept:",
        "--header",
        "Expect:",
        "--config",
        "-",
    ]);
    child
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    // Pipe all data (including auth) into curl, never expose keys in process arguments.
    // Valid JSON contains no unescaped control bytes except whitespace; quote the
    // original UTF-8 as one curl config value without reserializing the payload.
    let mut config = format!("url = {}\n", json!(url.as_str()));
    let connection = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .collect::<Vec<_>>();
    for (name, value) in headers {
        let n = name.as_str();
        if matches!(
            n,
            "authorization"
                | "x-api-key"
                | "host"
                | "content-length"
                | "connection"
                | "transfer-encoding"
                | "proxy-authorization"
                | "proxy-connection"
                | "expect"
                | "upgrade"
                | "keep-alive"
                | "te"
                | "trailer"
                | "accept-encoding"
                | "forwarded"
                | "via"
                | "x-real-ip"
                | "user-agent"
        ) || n.starts_with("x-forwarded-")
            || connection.iter().any(|h| h.eq_ignore_ascii_case(n))
        {
            continue;
        }
        if let Ok(v) = value.to_str() {
            config.push_str(&format!("header = {}\n", json!(format!("{n}: {v}"))));
        }
    }
    let auth = if route.protocol == "anthropic-messages" {
        format!("x-api-key: {key}")
    } else {
        format!("Authorization: Bearer {key}")
    };
    config.push_str(&format!("header = {}\n", json!(auth)));
    if !headers.contains_key(header::CONTENT_TYPE) {
        config.push_str("header = \"Content-Type: application/json\"\n");
    }
    let data = json!(std::str::from_utf8(body).map_err(|_| (400, "invalid JSON".into(), false))?)
        .to_string();
    // curl's config parser accepts at most 10 MiB per line.
    if data.len() + 16 >= 10 * 1024 * 1024 {
        return Err((413, "encoded request too large".into(), false));
    }
    config.push_str("data-binary = ");
    config.push_str(&data);
    config.push('\n');
    let mut process = child
        .spawn()
        .map_err(|_| (502, "unable to start upstream transport".into(), true))?;
    if let Some(mut stdin) = process.stdin.take() {
        use tokio::io::AsyncWriteExt;
        stdin
            .write_all(config.as_bytes())
            .await
            .map_err(|_| (502, "upstream request failed".into(), true))?;
    }
    let mut stdout = process
        .stdout
        .take()
        .ok_or((502, "upstream unavailable".into(), true))?;
    let mut raw_headers = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        use tokio::io::AsyncReadExt;
        if raw_headers.len() >= 32768 {
            return Err((502, "upstream headers too large".into(), true));
        }
        stdout
            .read_exact(&mut byte)
            .await
            .map_err(|_| (502, "upstream response unavailable".into(), true))?;
        raw_headers.push(byte[0]);
        if raw_headers.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let header_text = std::str::from_utf8(&raw_headers)
        .map_err(|_| (502, "invalid upstream response".into(), true))?;
    let status = header_text
        .lines()
        .next()
        .and_then(|s| s.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or((502, "invalid upstream status".into(), true))?;
    if status == 429 || status >= 500 {
        return Err((status, "upstream rejected request".into(), true));
    }
    let mime = header_text
        .lines()
        .find_map(|line| {
            line.split_once(':')
                .filter(|(n, _)| n.eq_ignore_ascii_case("content-type"))
                .map(|(_, v)| v.trim())
        })
        .unwrap_or("application/octet-stream");
    let response = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .body({
            let (tx, rx) = mpsc::channel(8);
            tokio::spawn(async move {
                use tokio::io::AsyncReadExt;
                let mut chunk = vec![0u8; 16 * 1024];
                loop {
                    match stdout.read(&mut chunk).await {
                        Ok(0) if process.wait().await.is_ok_and(|s| s.success()) => return,
                        Ok(0) | Err(_) => {
                            let _ = tx
                                .send(Err(io::Error::other("upstream stream interrupted")))
                                .await;
                            return;
                        }
                        Ok(n) => {
                            if tx
                                .send(Ok(Bytes::copy_from_slice(&chunk[..n])))
                                .await
                                .is_err()
                            {
                                return;
                            }
                        }
                    }
                }
            });
            GatewayBody::Stream(rx)
        })
        .map_err(|_| (502, "invalid upstream response".into(), true))?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use serde_json::json;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };
    #[test]
    fn forwards_native_sse_and_replaces_only_auth() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut byte = [0u8; 1];
            loop {
                stream.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
                if byte[0] == b'}' {
                    break;
                }
            }
            let text = String::from_utf8_lossy(&request).to_ascii_lowercase();
            assert!(text.contains(&["authorization: bearer ", "test-upstream-key"].concat()));
            assert!(!text.contains("gateway-secret"));
            assert!(!text.contains("user-agent:"));
            assert!(!text.contains("accept: */*"));
            assert!(text.ends_with(r#"{"model":"model-1","stream":true}"#));
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: x\n\n").unwrap();
        });
        let provider = json!({"id":"child","api":"openai-completions","apiKey":"test-upstream-key","baseUrl":format!("http://{addr}/v1")});
        let providers = vec![provider.clone()];
        let route = Route {
            id: "route".into(),
            name: "route".into(),
            protocol: "openai-completions".into(),
            model_id: "model-1".into(),
            strategy: "priority".into(),
            members: vec![],
        };
        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            "Bearer gateway-secret".parse().unwrap(),
        );
        headers.insert(header::ACCEPT, "text/event-stream".parse().unwrap());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let response = runtime
            .block_on(send(
                Method::POST,
                String::new(),
                "chat/completions",
                &headers,
                br#"{"model":"model-1","stream":true}"#,
                &route,
                &provider,
                &providers,
            ))
            .unwrap();
        assert_eq!(response.status(), 200);
        let body = runtime
            .block_on(response.into_body().collect())
            .unwrap()
            .to_bytes();
        assert_eq!(&body[..], b"data: x\n\n");
        server.join().unwrap();
    }
}
