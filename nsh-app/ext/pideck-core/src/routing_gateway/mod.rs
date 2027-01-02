use crate::codes::nonce;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    net::{Ipv4Addr, TcpListener},
    path::Path,
    sync::{Mutex, OnceLock},
    thread::{self, JoinHandle},
};
mod http;
mod upstream;

const FILE: &str = "nsh-routing-gateway.json";
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Key {
    id: String,
    name: String,
    digest: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RouteMember {
    provider_id: String,
    enabled: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Route {
    id: String,
    name: String,
    protocol: String,
    model_id: String,
    strategy: String,
    members: Vec<RouteMember>,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    port: u16,
    #[serde(default)]
    keys: Vec<Key>,
    #[serde(default)]
    routes: Vec<Route>,
}

fn load(path: &Path) -> Result<State, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(State::default()),
        Err(_) => return Err("无法读取路由网关配置".into()),
    };
    let state: State =
        serde_json::from_slice(&bytes).map_err(|_| "路由网关配置无效；为安全起见已拒绝操作")?;
    let mut route_ids = HashSet::new();
    if state.keys.iter().any(|k| {
        k.id.is_empty()
            || k.name.is_empty()
            || k.digest.len() != 64
            || !k.digest.bytes().all(|b| b.is_ascii_hexdigit())
    }) || state
        .routes
        .iter()
        .any(|r| !route_ids.insert(&r.id) || validate_route_shape(r).is_err())
    {
        return Err("路由网关配置无效；为安全起见已拒绝操作".into());
    }
    Ok(state)
}
fn save(path: &Path, state: &State) -> Result<(), String> {
    std::fs::create_dir_all(path.parent().ok_or("状态目录无效")?)
        .map_err(|_| "无法保存路由网关配置")?;
    let bytes = serde_json::to_vec_pretty(state).map_err(|_| "无法保存路由网关配置")?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, bytes).map_err(|_| "无法保存路由网关配置")?;
    std::fs::rename(tmp, path).map_err(|_| "无法保存路由网关配置".to_owned())
}

fn valid_route_id(id: &str) -> bool {
    use base64::prelude::*;
    // Same encoding as codes::nonce (32 random bytes, URL-safe, unpadded).
    id.len() == 43 && BASE64_URL_SAFE_NO_PAD.decode(id).is_ok()
}

fn valid_text(s: &str) -> bool {
    !s.is_empty() && s == s.trim() && !s.chars().any(char::is_control)
}

fn valid_provider_id(id: &str) -> bool {
    valid_text(id)
        && id.len() <= 128
        && !matches!(id, "." | "..")
        && !id.contains(['/', '\\'])
        && !id.eq_ignore_ascii_case("tokendance")
}

fn validate_route_shape(route: &Route) -> Result<(), String> {
    if !valid_route_id(&route.id)
        || !valid_text(&route.name)
        || route.name.chars().count() > 64
        || !valid_text(&route.model_id)
        || route.model_id.len() > crate::model_config::MAX_MODEL_ID_LEN
        || !matches!(
            route.protocol.as_str(),
            "openai-completions" | "openai-responses" | "anthropic-messages"
        )
        || !matches!(route.strategy.as_str(), "roundRobin" | "priority")
        || route.members.is_empty()
    {
        return Err("路由参数无效".into());
    }
    let mut seen = HashSet::new();
    for member in &route.members {
        if !valid_provider_id(&member.provider_id)
            || !seen.insert(member.provider_id.to_lowercase())
        {
            return Err("路由成员无效或重复".into());
        }
    }
    Ok(())
}

fn ordinary_provider(p: &Value) -> bool {
    p["id"].as_str().is_some_and(valid_provider_id)
        && !["authType", "apiKeySource"].iter().any(|&field| {
            p[field]
                .as_str()
                .is_some_and(|s| s.trim().eq_ignore_ascii_case("oauth"))
        })
}

fn group_parent(p: &Value) -> Option<&str> {
    let group = &p["group"];
    group["name"].as_str().filter(|name| valid_text(name))?;
    group["parentId"]
        .as_str()
        .filter(|id| valid_provider_id(id))
}

fn grouped(p: &Value, providers: &[Value]) -> bool {
    // get_in exposes pideckGroups[id] as group. A default root can have no self-entry.
    if p["group"].is_null() {
        return providers.iter().any(|child| {
            ordinary_provider(child) && group_parent(child).is_some_and(|parent| p["id"] == parent)
        });
    }
    group_parent(p).is_some_and(|parent| {
        providers.iter().any(|root| {
            root["id"] == parent
                && ordinary_provider(root)
                && (root["group"].is_null() || group_parent(root) == Some(parent))
        })
    })
}

fn effective_string<'a>(
    provider: &'a Value,
    providers: &'a [Value],
    field: &str,
) -> Option<&'a str> {
    let inherit_field = format!("inherit{}", field[..1].to_uppercase() + &field[1..]);
    if provider["group"][inherit_field].as_bool() == Some(true) {
        let parent = provider["group"]["parentId"].as_str()?;
        return providers
            .iter()
            .find(|candidate| candidate["id"] == parent)?[field]
            .as_str();
    }
    provider[field].as_str()
}

fn provider_for<'a>(route: &Route, id: &str, providers: &'a [Value]) -> Result<&'a Value, String> {
    let p = providers
        .iter()
        .find(|p| p["id"] == id)
        .ok_or("路由成员不存在")?;
    if p["group"]["disabled"] == true || p["apiKeyMode"] == "env" {
        return Err("密钥分组已停用或未配置直接密钥".into());
    }
    if !ordinary_provider(p) || !grouped(p, providers) {
        return Err("路由成员必须属于普通 API 密钥分组".into());
    }
    let mut models = p["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["id"] == route.model_id);
    let model = models.next().ok_or("路由成员未配置指定模型")?;
    let api = model["api"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| effective_string(p, providers, "api"));
    if models.next().is_some() || api != Some(&route.protocol) {
        return Err("路由成员的模型或协议不一致".into());
    }
    if p["apiKey"]
        .as_str()
        .is_none_or(|k| !valid_text(k) || k.starts_with('!'))
        || effective_string(p, providers, "baseUrl").is_none_or(|url| !valid_text(url))
    {
        return Err("请配置成员的接口地址和 API 密钥".into());
    }
    Ok(p)
}

fn providers(config: &Value) -> Result<&[Value], String> {
    if config["diagnostics"]
        .as_array()
        .is_none_or(|d| !d.is_empty())
    {
        return Err("供应商配置无效，无法验证路由成员".into());
    }
    config["providers"]
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| "供应商配置无效".into())
}

fn validate_members(route: &Route, config: &Value) -> Result<(), String> {
    let providers = providers(config)?;
    for member in &route.members {
        provider_for(route, &member.provider_id, providers)?;
    }
    Ok(())
}

fn route_action(
    op: &str,
    body: &Value,
    state_dir: &Path,
    agent_dir: &Path,
) -> Result<Value, String> {
    let path = state_dir.join(FILE);
    let mut state = load(&path)?;
    let fields = body.as_object().ok_or("路由参数无效")?;
    let config = || crate::model_config::get_in(agent_dir, state_dir);
    match op {
        "routeList" if fields.is_empty() => {
            // A deleted provider must not prevent repairing or deleting stale routes.
            Ok(json!({"routes": state.routes}))
        }
        "routeGet" | "routeDelete" if fields.len() == 1 => {
            let id = body["id"]
                .as_str()
                .filter(|id| valid_route_id(id))
                .ok_or("路由 ID 无效")?;
            let index = state
                .routes
                .iter()
                .position(|r| r.id == id)
                .ok_or("路由不存在")?;
            if op == "routeGet" {
                return Ok(json!(state.routes[index]));
            }
            // A provider removed from pi must not prevent deleting its stale route.
            state.routes.remove(index);
            save(&path, &state)?;
            Ok(json!({"deleted":true}))
        }
        "routeCreate" | "routeUpdate" => {
            let mut input = fields.clone();
            if op == "routeCreate" && input.insert("id".into(), json!(nonce()?)).is_some() {
                return Err("路由 ID 由网关生成".into());
            }
            let mut route: Route = serde_json::from_value(Value::Object(input))
                .map_err(|_| "路由参数无效或包含未知字段")?;
            if !route.name.chars().any(char::is_control) {
                route.name = route.name.trim().to_owned();
            }
            validate_route_shape(&route)?;
            validate_members(&route, &config())?;
            let result = json!(route);
            match (op, state.routes.iter_mut().find(|r| r.id == route.id)) {
                ("routeUpdate", Some(existing)) => *existing = route,
                ("routeCreate", None) => state.routes.push(route),
                ("routeUpdate", None) => return Err("路由不存在".into()),
                _ => return Err("路由 ID 冲突".into()),
            }
            save(&path, &state)?;
            Ok(result)
        }
        _ => Err("路由参数无效或包含未知字段".into()),
    }
}

struct Running {
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    thread: Option<JoinHandle<()>>,
    address: String,
}
impl Drop for Running {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
static RUNNING: OnceLock<Mutex<Option<Running>>> = OnceLock::new();
fn manager() -> &'static Mutex<Option<Running>> {
    RUNNING.get_or_init(|| Mutex::new(None))
}
fn digest(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn authorized(state: &State, token: &str) -> bool {
    let hash = digest(token);
    state.keys.iter().any(|key| key.digest == hash)
}

fn launch(state_dir: &Path, agent_dir: &Path) -> Result<Running, String> {
    let path = state_dir.join(FILE);
    let mut state = load(&path)?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, state.port))
        .map_err(|_| "无法监听本机地址，请检查端口占用")?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "无法初始化本机监听")?;
    let address = listener.local_addr().map_err(|_| "无法读取监听地址")?;
    if state.port == 0 {
        state.port = address.port();
        save(&path, &state)?;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "无法初始化路由网关")?;
    let listener = {
        let _entered = runtime.enter();
        tokio::net::TcpListener::from_std(listener).map_err(|_| "无法初始化本机监听")?
    };
    let (stop, shutdown) = tokio::sync::oneshot::channel();
    let state_dir = state_dir.to_owned();
    let agent_dir = agent_dir.to_owned();
    let thread = thread::Builder::new()
        .name("pideck-routing-gateway".into())
        .spawn(move || {
            runtime.block_on(async {
                tokio::spawn(http::listen(listener, state_dir, agent_dir));
                let _ = shutdown.await;
            });
        })
        .map_err(|_| "无法启动路由网关")?;
    Ok(Running {
        stop: Some(stop),
        thread: Some(thread),
        address: address.to_string(),
    })
}

pub(super) fn desktop(op: &str, body: &Value, state_dir: &Path) -> Result<Value, String> {
    // Serialize the complete read-modify-rename operation, including key revocation.
    let mut guard = manager().lock().map_err(|_| "路由网关状态异常")?;
    let path = state_dir.join(FILE);
    match op {
        "status" => {
            let state = load(&path)?;
            Ok(
                json!({"enabled":guard.is_some(),"running":guard.is_some(),"address":guard.as_ref().map(|r| &r.address),"keys":state.keys.iter().map(|k| json!({"id":k.id,"name":k.name})).collect::<Vec<_>>() }),
            )
        }
        "start" => {
            load(&path)?;
            if guard.is_none() {
                let mut state = load(&path)?;
                state.enabled = true;
                save(&path, &state)?;
                *guard = Some(launch(state_dir, &crate::paths::pi_agent_dir())?);
            }
            Ok(json!({"running":true,"address":guard.as_ref().map(|g| &g.address)}))
        }
        "stop" => {
            guard.take();
            let mut state = load(&path)?;
            state.enabled = false;
            save(&path, &state)?;
            Ok(json!({"running":false}))
        }
        "keyCreate" => {
            let name = body["name"].as_str().unwrap_or("").trim();
            if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
                return Err("请输入 1–64 个字符的名称".into());
            }
            let mut s = load(&path)?;
            let token = nonce()?;
            let id = nonce()?;
            s.keys.push(Key {
                id: id.clone(),
                name: name.into(),
                digest: digest(&token),
            });
            save(&path, &s)?;
            Ok(json!({"id":id,"name":name,"key":token}))
        }
        "keyList" => {
            let s = load(&path)?;
            Ok(
                json!({"keys":s.keys.iter().map(|k| json!({"id":k.id,"name":k.name})).collect::<Vec<_>>() }),
            )
        }
        "keyRevoke" => {
            let id = body["id"].as_str().ok_or("密钥 ID 无效")?;
            let mut s = load(&path)?;
            let n = s.keys.len();
            s.keys.retain(|k| k.id != id);
            if n == s.keys.len() {
                return Err("密钥不存在".into());
            }
            save(&path, &s)?;
            Ok(json!({"revoked":true}))
        }
        "routeList" | "routeGet" | "routeCreate" | "routeUpdate" | "routeDelete" => {
            route_action(op, body, state_dir, &crate::paths::pi_agent_dir())
        }
        _ => Err("未知路由网关命令".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    fn fixture() -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "routing-gateway-{}-{}",
            std::process::id(),
            nonce().unwrap()
        ));
        std::fs::create_dir_all(&p).unwrap();
        p
    }
    #[test]
    fn route_shape_rejects_duplicate_members_and_supports_inherited_protocol() {
        let route = Route {
            id: nonce().unwrap(),
            name: "route".into(),
            protocol: "openai-completions".into(),
            model_id: "model".into(),
            strategy: "priority".into(),
            members: vec![
                RouteMember {
                    provider_id: "provider-a".into(),
                    enabled: true,
                },
                RouteMember {
                    provider_id: "provider-b".into(),
                    enabled: true,
                },
            ],
        };
        assert!(validate_route_shape(&route).is_ok());
        let duplicate = Route {
            members: vec![
                RouteMember {
                    provider_id: "provider-a".into(),
                    enabled: true,
                },
                RouteMember {
                    provider_id: "PROVIDER-A".into(),
                    enabled: true,
                },
            ],
            ..route
        };
        assert!(validate_route_shape(&duplicate).is_err());

        let providers = vec![
            json!({"id":"root","api":"openai-completions"}),
            json!({"id":"child","api":"","group":{"parentId":"root","inheritApi":true}}),
        ];
        assert_eq!(
            effective_string(&providers[1], &providers, "api"),
            Some("openai-completions")
        );
    }

    #[test]
    fn persistence_revoke_and_auth() {
        let d = fixture();
        let created = desktop("keyCreate", &json!({"name":"test"}), &d).unwrap();
        let token = created["key"].as_str().unwrap();
        let raw = std::fs::read_to_string(d.join(FILE)).unwrap();
        assert!(!raw.contains(token));
        assert!(raw.contains(&digest(token)));
        assert!(authorized(&load(&d.join(FILE)).unwrap(), token));
        let id = created["id"].as_str().unwrap();
        assert!(
            desktop("keyList", &json!({}), &d)
                .unwrap()
                .to_string()
                .contains(id)
        );
        desktop("keyRevoke", &json!({"id":id}), &d).unwrap();
        assert!(!authorized(&load(&d.join(FILE)).unwrap(), token));
        let _ = std::fs::remove_dir_all(d);
    }
    #[test]
    fn malformed_config_fails_closed() {
        let d = fixture();
        std::fs::write(d.join(FILE), "{").unwrap();
        assert!(desktop("start", &json!({}), &d).is_err());
        let _ = std::fs::remove_dir_all(d);
    }
    #[test]
    fn listener_is_loopback_and_stops() {
        let d = fixture();
        let started = desktop("start", &json!({}), &d).unwrap();
        assert!(
            started["address"]
                .as_str()
                .unwrap()
                .starts_with("127.0.0.1:")
        );
        assert_eq!(desktop("status", &json!({}), &d).unwrap()["running"], true);
        desktop("stop", &json!({}), &d).unwrap();
        assert_eq!(desktop("status", &json!({}), &d).unwrap()["running"], false);
        let _ = std::fs::remove_dir_all(d);
    }
}
