use serde_json::{Value, json};
use std::time::Duration;
use ureq::{Agent, http};

const API: &str = "https://api.github.com/gists";
const DESCRIPTION: &str = "PiDeck encrypted config sync";
const FILE: &str = "pideck-sync.json";
const MAX_RESPONSE: usize = super::MAX_BYTES * 2 + 64 * 1024;
const PAGE_SIZE: usize = 100;
const CHANGED: &str = "同步 Gist 已改变，请重新预览";

pub(super) struct Reply {
    status: u16,
    body: Vec<u8>,
}

pub(super) struct Gist {
    id: String,
    version: String,
    pub content: String,
}

impl Gist {
    pub fn revision(&self) -> (&str, &str) {
        (&self.id, &self.version)
    }
}

fn agent() -> Agent {
    Agent::new_with_config(
        Agent::config_builder()
            .https_only(true)
            .max_redirects(0)
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(15)))
            .build(),
    )
}

fn http_request(
    agent: &Agent,
    method: &str,
    url: &str,
    token: &str,
    body: Option<&[u8]>,
) -> Result<Reply, String> {
    let mut auth =
        http::HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| "GitHub 令牌无效")?;
    auth.set_sensitive(true);
    let request = http::Request::builder()
        .method(method)
        .uri(url)
        .header(http::header::AUTHORIZATION, auth)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "PiDeck");
    let response = match body {
        Some(bytes) => agent.run(
            request
                .header("Content-Type", "application/json")
                .body(bytes)
                .map_err(|_| "无法构造 GitHub 写入请求")?,
        ),
        None => agent.run(request.body(()).map_err(|_| "无法构造 GitHub 读取请求")?),
    }
    .map_err(|_| "GitHub 请求失败；请检查网络和 Token 的 gist 权限")?;
    response_reply(response)
}

fn response_reply(mut response: http::Response<ureq::Body>) -> Result<Reply, String> {
    let status = response.status().as_u16();
    let body = response
        .body_mut()
        .with_config()
        .limit(MAX_RESPONSE as u64)
        .read_to_vec()
        .map_err(|_| "GitHub 响应读取失败或超过大小限制")?;
    Ok(Reply { status, body })
}

pub(super) fn client(
    token: &str,
) -> impl FnMut(&str, &str, Option<&[u8]>) -> Result<Reply, String> + '_ {
    let agent = agent();
    move |method, url, body| http_request(&agent, method, url, token, body)
}

type Send<'a> = dyn FnMut(&str, &str, Option<&[u8]>) -> Result<Reply, String> + 'a;

fn json_body(reply: Reply, expected: u16) -> Result<Value, String> {
    if reply.status != expected {
        return Err(match reply.status {
            401 => "GitHub Token 无效或已过期".into(),
            403 => "GitHub 拒绝访问，请检查 Token 的 gist 读写权限或请求限额".into(),
            404 | 409 | 412 | 422 => CHANGED.into(),
            status => format!("GitHub Gist 请求失败（HTTP {status}），请检查 gist 权限后重新预览"),
        });
    }
    serde_json::from_slice(&reply.body).map_err(|_| "GitHub Gist 响应格式无效".into())
}

fn sync_id(item: &Value) -> Result<&str, String> {
    if item["public"] != false {
        return Err("同步 Gist 必须是 Secret，已停止操作".into());
    }
    if item["description"] != DESCRIPTION || !item["files"][FILE].is_object() {
        return Err("同步 Gist 标记或文件缺失，请检查 pideck-sync.json".into());
    }
    item["id"]
        .as_str()
        .filter(|id| !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| "GitHub Gist ID 无效".into())
}

// An authenticated GET /gists lists the token owner's Gists. Never follow
// pagination or raw_url links with the Authorization header.
fn discover(send: &mut Send<'_>) -> Result<Option<String>, String> {
    let mut found = None;
    for page in 1..=20 {
        let url = format!("{API}?per_page={PAGE_SIZE}&page={page}");
        let value = json_body(send("GET", &url, None)?, 200)?;
        let items = value.as_array().ok_or("GitHub Gist 列表无效")?;
        for item in items {
            if item["description"] != DESCRIPTION {
                continue;
            }
            let id = sync_id(item)?;
            if found.replace(id.to_owned()).is_some() {
                return Err("找到多个 PiDeck 同步 Gist，请修改多余 Gist 的描述后重新预览".into());
            }
        }
        if items.len() < PAGE_SIZE {
            return Ok(found);
        }
    }
    Err("Gist 数量过多，无法确认唯一的同步文件，已停止操作".into())
}

fn detail(send: &mut Send<'_>, id: &str) -> Result<Gist, String> {
    let item = json_body(send("GET", &format!("{API}/{id}"), None)?, 200)?;
    if sync_id(&item)? != id {
        return Err(CHANGED.into());
    }
    let file = &item["files"][FILE];
    let content = file["content"].as_str().ok_or("Gist 同步文件缺少内容")?;
    if file["truncated"] == true || item["truncated"] == true || content.len() > super::MAX_BYTES {
        return Err("Gist 同步文件已截断或超过 900 KiB".into());
    }
    let version = item["history"][0]["version"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("无法读取 Gist 版本，请重新预览")?;
    Ok(Gist {
        id: id.to_owned(),
        version: version.to_owned(),
        content: content.to_owned(),
    })
}

pub(super) fn read(send: &mut Send<'_>) -> Result<Option<Gist>, String> {
    discover(send)?.map(|id| detail(send, &id)).transpose()
}

pub(super) fn write(
    send: &mut Send<'_>,
    previous: Option<&Gist>,
    encrypted: &[u8],
) -> Result<(), String> {
    if encrypted.len() > super::MAX_BYTES {
        return Err("加密同步文件超过大小限制".into());
    }
    let content = std::str::from_utf8(encrypted).map_err(|_| "加密文件编码无效")?;
    let mut payload = json!({"files":{(FILE):{"content":content}}});
    // Gist PATCH has no atomic expected-SHA parameter. Recheck after local
    // encryption and never retry an ambiguous POST or PATCH automatically.
    let (method, url, status) = if let Some(gist) = previous {
        let latest = detail(send, &gist.id)?;
        if latest.version != gist.version || latest.content != gist.content {
            return Err(CHANGED.into());
        }
        ("PATCH", format!("{API}/{}", gist.id), 200)
    } else {
        if discover(send)?.is_some() {
            return Err(CHANGED.into());
        }
        payload["description"] = json!(DESCRIPTION);
        payload["public"] = json!(false);
        ("POST", API.to_owned(), 201)
    };
    let body = serde_json::to_vec(&payload).map_err(|_| "无法生成 Gist 请求内容")?;
    let saved = json_body(send(method, &url, Some(&body))?, status)?;
    let id = sync_id(&saved)?;
    if previous.is_some_and(|g| g.id != id) || saved["files"][FILE]["content"] != content {
        return Err("无法确认 Gist 写入结果，请重新预览".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
