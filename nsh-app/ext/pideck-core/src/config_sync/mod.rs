//! Only the desktop receives previews. Credentials and decoded snapshots stay here.
mod format;
mod github;
mod local;
#[cfg(test)]
mod tests;

use crate::{catalog, model_config, settings};
use base64::prelude::*;
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    path::Path,
    sync::OnceLock,
};

const MAX_BYTES: usize = 900 * 1024;
type Entries = Map<String, Value>;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preferences {
    language: String,
    theme: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    providers: Entries,
    groups: Entries,
    auth: Entries,
    #[serde(skip_serializing_if = "Option::is_none")]
    preferences: Option<Preferences>,
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Action {
    Push,
    Pull,
    Import,
    Export,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    action: Action,
    #[serde(default)]
    token: String,
    #[serde(default)]
    path: String,
    password: String,
    providers: bool,
    auth: bool,
    preferences: bool,
    revision: Option<String>,
    #[serde(default)]
    overwrite: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    revision: String,
    providers: usize,
    auth: usize,
    preferences: bool,
    added: Vec<String>,
    conflicts: Vec<String>,
    remote_exists: bool,
}

impl Snapshot {
    fn select(&mut self, req: &Request) {
        if !req.providers {
            self.providers.clear();
            self.groups.clear();
        }
        if !req.auth {
            self.auth.clear();
        }
        if !req.preferences {
            self.preferences = None;
        }
    }

    fn validate(&self) -> Result<(), String> {
        if self.providers.is_empty() && self.auth.is_empty() && self.preferences.is_none() {
            return Err("所选范围内没有可用配置".into());
        }
        if let Some(p) = &self.preferences {
            if !matches!(p.language.as_str(), "system" | "zh-CN" | "en")
                || settings::normalize_theme(&p.theme) != p.theme
            {
                return Err("不支持此语言或主题".into());
            }
        }
        let mut names = HashMap::new();
        for (name, entry) in self.providers.iter().chain(&self.auth) {
            if !model_config::is_safe_provider_name(name)
                || name != name.trim()
                || name.eq_ignore_ascii_case("tokendance")
                || names
                    .insert(name.to_lowercase(), name)
                    .is_some_and(|previous| previous != name)
                || !entry.is_object()
                || has_command(entry)
            {
                return Err("供应商或认证配置无效，不支持托管账号、重名或命令型凭据".into());
            }
        }
        for provider in self.providers.values() {
            if let Some(models) = provider.get("models") {
                for item in models.as_array().ok_or("供应商模型列表无效")? {
                    model_config::normalize_model_item(item, None)
                        .map_err(|_| "供应商模型配置无效")?;
                }
            }
            if provider.get("baseUrl").is_some_and(|url| !url.is_string())
                || provider.get("headers").is_some_and(|h| !h.is_object())
                || provider.get("apiKey").is_some_and(|k| !k.is_string())
            {
                return Err("供应商配置无效".into());
            }
        }
        for item in self.auth.values() {
            let valid = match item["type"].as_str() {
                Some("oauth") => item["access"].as_str().is_some_and(|v| !v.is_empty()),
                Some("api_key") => {
                    let env = item.get("env").and_then(Value::as_object);
                    let key = item.get("key").and_then(Value::as_str);
                    (key.is_some_and(|s| !s.is_empty()) || env.is_some_and(|e| !e.is_empty()))
                        && env.is_none_or(|e| e.values().all(Value::is_string))
                }
                _ => false,
            };
            if !valid {
                return Err("不支持的 pi Auth 类型或凭据内容无效".into());
            }
        }
        model_config::Groups::parse(Some(&Value::Object(self.groups.clone())))?;
        for (name, group) in &self.groups {
            if !self.providers.contains_key(name)
                || !group["parentId"]
                    .as_str()
                    .is_some_and(|id| self.providers.contains_key(id))
            {
                return Err("供应商密钥分组缺少对应供应商".into());
            }
        }
        Ok(())
    }
}

// pi can evaluate a command instead of using a literal key or header value.
fn has_command(value: &Value) -> bool {
    match value {
        Value::String(s) => s.trim_start().starts_with('!'),
        Value::Array(items) => items.iter().any(has_command),
        Value::Object(map) => map.values().any(has_command),
        _ => false,
    }
}

// Bind confirmation to the exact scope, source and destination without exposing a
// reusable digest of credentials. No decrypted preview or password cache.
fn revision(
    req: &Request,
    remote: Option<(&str, &str)>,
    source: &Snapshot,
    destination: Option<&Snapshot>,
) -> Result<String, String> {
    static KEY: OnceLock<hmac::Key> = OnceLock::new();
    if KEY.get().is_none() {
        let key = hmac::Key::generate(hmac::HMAC_SHA256, &ring::rand::SystemRandom::new())
            .map_err(|_| "生成预览标识失败")?;
        let _ = KEY.set(key);
    }
    let bytes = serde_json::to_vec(&(
        &req.action,
        &req.token,
        &req.path,
        &req.password,
        req.providers,
        req.auth,
        req.preferences,
        remote,
        source,
        destination,
    ))
    .map_err(|_| "生成预览失败")?;
    let tag = hmac::sign(KEY.get().unwrap(), &bytes);
    Ok(BASE64_URL_SAFE_NO_PAD.encode(tag))
}

pub(crate) fn dispatch(agent: &Path, state: &Path, payload: Value) -> Result<Value, String> {
    let req: Request = serde_json::from_value(payload).map_err(|_| "配置同步参数无效")?;
    let mut send = github::client(&req.token);
    execute(agent, state, &req, &mut send)
}

fn execute(
    agent: &Path,
    state: &Path,
    req: &Request,
    send: &mut impl FnMut(&str, &str, Option<&[u8]>) -> Result<github::Reply, String>,
) -> Result<Value, String> {
    let online = matches!(req.action, Action::Push | Action::Pull);
    let importing = matches!(req.action, Action::Import | Action::Pull);
    if online && (!req.providers || !req.auth || req.preferences) {
        return Err("GitHub 仅同步供应商与 Auth".into());
    }
    if !online && !Path::new(&req.path).is_absolute() {
        return Err("请选择配置文件".into());
    }
    if online
        && (req.token.trim().is_empty()
            || req.token.len() > 4096
            || req.token.contains(char::is_control))
    {
        return Err("请填写有效的 GitHub Token".into());
    }
    // A separate password lets users rotate the GitHub token independently.
    // Otherwise the original token is required even after it expires.
    let password = if online && req.password.is_empty() {
        &req.token
    } else {
        &req.password
    };
    if !importing && (req.providers || req.auth) {
        format::require_password(password)?;
    }
    let remote = if online { github::read(send)? } else { None };
    let mut incoming = match req.action {
        Action::Import => Some(format::decode(
            &local::read_backup(Path::new(&req.path))?,
            &req.password,
            false,
        )?),
        Action::Push | Action::Pull if remote.is_some() => {
            let snapshot = format::decode(
                remote.as_ref().unwrap().content.as_bytes(),
                password,
                true,
            )
            .map_err(
                |_| "无法解密快照，请使用原 Token 或填写上传时的独立密码，并检查文件是否损坏",
            )?;
            if snapshot.preferences.is_some() {
                return Err("GitHub 配置中不应包含偏好".into());
            }
            Some(snapshot)
        }
        Action::Pull => return Err("未找到 PiDeck 同步 Gist，请先在原设备上传".into()),
        _ => None,
    };
    if let Some(input) = &mut incoming {
        input.select(req);
        input.validate()?;
    }
    let provider_lock = model_config::PROVIDER_WRITE
        .lock()
        .map_err(|_| "供应商配置锁不可用")?;
    let prefs_lock = settings::SETTINGS_WRITE
        .lock()
        .map_err(|_| "设置锁不可用")?;
    let files = local::Files::load(agent, state, req, importing)?;
    let mut current = files.snapshot()?;
    if !importing {
        current.select(req);
        current.validate()?;
    }
    let source = if importing {
        incoming.as_ref().unwrap()
    } else {
        &current
    };
    let mut preview = Preview {
        providers: source.providers.len(),
        auth: source.auth.len(),
        preferences: source.preferences.is_some(),
        remote_exists: remote.is_some(),
        ..Preview::default()
    };
    if req.action != Action::Export {
        preview.revision = revision(
            req,
            remote.as_ref().map(github::Gist::revision),
            source,
            importing.then_some(&current),
        )?;
        if req
            .revision
            .as_ref()
            .is_some_and(|v| v != &preview.revision)
        {
            return Err("预览后配置已改变，请重新预览".into());
        }
    }
    if importing {
        let touched = merge(&mut current, incoming.unwrap(), &mut preview, req.overwrite)?;
        if req.revision.is_some() {
            files.apply(&current)?;
            if !touched.is_empty() {
                catalog::refresh_after_config_change_in(
                    agent,
                    state,
                    &touched.iter().map(String::as_str).collect::<Vec<_>>(),
                );
            }
        }
    } else {
        drop(prefs_lock);
        drop(provider_lock);
        if req.action == Action::Export {
            local::export(
                Path::new(&req.path),
                &format::encode(&current, &req.password)?,
            )?;
        } else if req.revision.is_some() {
            let encrypted = format::encode(&current, password)?;
            github::write(send, remote.as_ref(), &encrypted)?;
        }
    }
    Ok(json!(preview))
}

fn merge(
    local: &mut Snapshot,
    input: Snapshot,
    preview: &mut Preview,
    overwrite: bool,
) -> Result<Vec<String>, String> {
    let names: BTreeSet<_> = input.providers.keys().chain(input.auth.keys()).collect();
    let existing: HashMap<_, _> = local
        .providers
        .keys()
        .chain(local.auth.keys())
        .chain(local.groups.keys())
        .map(|name| (name.to_lowercase(), name.clone()))
        .collect();
    let mut touched = Vec::new();
    // Treat a provider and its credentials as one unit: a new key must not be
    // silently attached to a different existing endpoint, or vice versa.
    for name in names {
        if existing
            .get(&name.to_lowercase())
            .is_some_and(|id| id != name)
        {
            return Err("本地已有仅大小写不同的供应商，请先统一名称".into());
        }
        let provider = input.providers.get(name);
        let auth = input.auth.get(name);
        let changed_provider = provider.is_some()
            && (provider != local.providers.get(name)
                || input.groups.get(name) != local.groups.get(name));
        let changed_auth = auth.is_some() && auth != local.auth.get(name);
        if !changed_provider && !changed_auth {
            continue;
        }
        let label = match (changed_provider, changed_auth) {
            (true, true) => "供应商 + Auth",
            (true, false) => "供应商",
            _ => "Auth",
        };
        let entry = format!("{label} · {name}");
        if local.groups.get(name).is_some_and(Value::is_null) {
            return Err("本地已删除的密钥分组 ID 不可复用".into());
        }
        if local.providers.contains_key(name) || local.auth.contains_key(name) {
            preview.conflicts.push(entry);
            if !overwrite {
                continue;
            }
        } else {
            preview.added.push(entry);
        }
        if let Some(provider) = provider {
            local.providers.insert(name.clone(), provider.clone());
            if let Some(group) = input.groups.get(name) {
                local.groups.insert(name.clone(), group.clone());
            } else {
                local.groups.remove(name);
            }
        }
        if let Some(auth) = auth {
            local.auth.insert(name.clone(), auth.clone());
        }
        touched.push(name.clone());
    }
    if input.preferences.is_some() && input.preferences != local.preferences {
        preview.conflicts.push("PiDeck · 语言与主题".into());
        if overwrite {
            local.preferences = input.preferences;
        }
    }
    Ok(touched)
}
