//! pi 模型与供应商配置读写及连通性探测。
//!
//! 直接管理 pi 的 `~/.pi/agent/{models,auth,settings}.json`（遵循 `PI_CODING_AGENT_DIR`）：
//! - 读取时剥离 UTF-8 BOM 并收集 JSON 诊断，合并 `models.json`、`auth.json` 与目录模型；
//! - 写入时保留所有未知字段（尤其是 `settings.json` 中的 `packages`/`extensions`/`skills` 等资源键）
//!   并使用临时文件原子替换；
//! - 连通性测试通过隔离临时 `PI_CODING_AGENT_DIR` 启动真实 `pi --mode json --print`，
//!   测的是当前表单草稿（含未保存修改），结束后由 RAII 守卫立即删除临时目录。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use crate::catalog::{self, THINKING_LEVELS};
use crate::chat;
use crate::paths::pi_agent_dir;

mod groups;
pub(crate) use groups::{Groups, check_group, decorate_models, routing_provider};

pub(crate) static PROVIDER_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

const PROBE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_PROVIDER_NAME_LEN: usize = 128;
pub(crate) const MAX_MODEL_ID_LEN: usize = 256;

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn strip_bom(raw: &str) -> &str {
    raw.strip_prefix('\u{feff}').unwrap_or(raw)
}

fn has_control_char(value: &str) -> bool {
    value.bytes().any(|b| b < 0x20 || b == 0x7f)
}

pub(crate) fn is_safe_provider_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_PROVIDER_NAME_LEN {
        return false;
    }
    if has_control_char(trimmed) {
        return false;
    }
    if trimmed == "." || trimmed == ".." || trimmed.contains('/') || trimmed.contains('\\') {
        return false;
    }
    true
}

fn read_json_file(path: &Path, file_name: &str, diagnostics: &mut Vec<Value>) -> Option<Value> {
    let raw = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return None,
        Err(err) => {
            diagnostics.push(json!({
                "file": file_name,
                "message": format!("读取失败：{err}"),
            }));
            return None;
        }
    };
    let clean = strip_bom(&raw).trim();
    if clean.is_empty() {
        return None;
    }
    match serde_json::from_str::<Value>(clean) {
        Ok(val) => Some(val),
        Err(err) => {
            diagnostics.push(json!({
                "file": file_name,
                "message": format!("JSON 解析失败：{err}"),
            }));
            None
        }
    }
}

fn write_json_atomic(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
    }
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("config.json");
    let tmp = path.with_file_name(format!("{file_name}.{}.{}.tmp", std::process::id(), seq));
    let mut raw =
        serde_json::to_string_pretty(value).map_err(|e| format!("序列化 JSON 失败：{e}"))?;
    raw.push('\n');
    std::fs::write(&tmp, raw).map_err(|e| format!("写入临时配置失败：{e}"))?;
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("替换配置文件失败：{e}")
    })
}

const ADVANCED_FIELDS: &[&str] = &[
    "thinkingLevelMap",
    "promptCache",
    "inputLimits",
    "samplingParams",
    "samplingParamsByThinkingLevel",
    "compat",
];

fn validate_options(key: &str, raw: &Value) -> Result<(), String> {
    let fields = raw
        .as_object()
        .ok_or_else(|| format!("{key} 必须是 JSON 对象"))?;
    for (name, value) in fields {
        let valid = match key {
            "thinkingLevelMap" => {
                THINKING_LEVELS.contains(&name.as_str()) && (value.is_null() || value.is_string())
            }
            "samplingParamsByThinkingLevel" => {
                THINKING_LEVELS.contains(&name.as_str()) && value.is_object()
            }
            "promptCache" => value.as_f64().is_some_and(|n| n > 0.0),
            "inputLimits" if name == "images" => {
                validate_options("images", value)?;
                true
            }
            "images" if name == "resize" => {
                validate_options("resize", value)?;
                true
            }
            "inputLimits" | "images" | "resize" => value
                .as_u64()
                .is_some_and(|n| n > 0 && (name != "jpegQuality" || n <= 100)),
            "compat" if name.starts_with("supports") => value.is_boolean(),
            "compat" if name == "thinkingFormat" => matches!(
                value.as_str(),
                Some(
                    "openai"
                        | "openrouter"
                        | "deepseek"
                        | "ant-ling"
                        | "together"
                        | "baseten"
                        | "zai"
                        | "qwen"
                        | "chat-template"
                        | "qwen-chat-template"
                        | "string-thinking"
                )
            ),
            _ => true,
        };
        if !valid {
            return Err(format!("{key}.{name} 的值无效"));
        }
    }
    Ok(())
}

fn validate_cost(cost: &Value) -> Result<(), String> {
    let mut thresholds = HashSet::new();
    let tiers = match cost.get("tiers") {
        Some(v) => v.as_array().ok_or("阶梯计费必须是数组")?.as_slice(),
        None => &[],
    };
    for tier in tiers {
        let n = tier["inputTokensAbove"]
            .as_f64()
            .filter(|n| *n > 0.0 && n.fract() == 0.0)
            .ok_or("阶梯阈值须为正整数")?;
        if !thresholds.insert(n as u64) {
            return Err("阶梯阈值不能重复".to_owned());
        }
    }
    for rates in std::iter::once(cost).chain(tiers) {
        for key in ["input", "output", "cacheRead", "cacheWrite", "imageOutput"] {
            if rates
                .get(key)
                .is_some_and(|v| !v.as_f64().is_some_and(|n| n >= 0.0))
            {
                return Err(format!("{key} 单价必须是非负数"));
            }
        }
    }
    Ok(())
}

fn normalize_cost_for_pi(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    let keys = ["input", "output", "cacheRead", "cacheWrite"];
    let any_rate = keys.iter().any(|k| {
        obj.get(*k)
            .and_then(Value::as_f64)
            .is_some_and(f64::is_finite)
    });
    if !any_rate {
        return None;
    }
    let mut out = Map::new();
    for k in keys {
        let v = obj
            .get(k)
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite() && *n >= 0.0)
            .unwrap_or(0.0);
        out.insert(k.to_owned(), json!(v));
    }
    if let Some(img) = obj
        .get("imageOutput")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n >= 0.0)
    {
        out.insert("imageOutput".to_owned(), json!(img));
    }
    if let Some(tiers) = obj.get("tiers").and_then(Value::as_array) {
        let normalized_tiers: Vec<Value> = tiers
            .iter()
            .filter_map(|tier| {
                let tobj = tier.as_object()?;
                let above = tobj
                    .get("inputTokensAbove")
                    .and_then(Value::as_f64)
                    .filter(|n| n.is_finite())?;
                let mut tout = Map::new();
                tout.insert("inputTokensAbove".to_owned(), json!(above));
                for k in keys {
                    let v = tobj
                        .get(k)
                        .and_then(Value::as_f64)
                        .filter(|n| n.is_finite() && *n >= 0.0)
                        .unwrap_or(0.0);
                    tout.insert(k.to_owned(), json!(v));
                }
                Some(Value::Object(tout))
            })
            .collect();
        if !normalized_tiers.is_empty() {
            out.insert("tiers".to_owned(), Value::Array(normalized_tiers));
        }
    }
    Some(Value::Object(out))
}

pub(crate) fn normalize_model_item(
    raw: &Value,
    existing: Option<&Map<String, Value>>,
) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "模型条目必须是对象".to_owned())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if id.is_empty() {
        return Err("模型 ID 不能为空".to_owned());
    }
    if id.len() > MAX_MODEL_ID_LEN || has_control_char(id) {
        return Err(format!("模型 ID 不合法：{id}"));
    }
    let mut out = existing.cloned().unwrap_or_default();
    out.insert("id".to_owned(), json!(id));

    if let Some(name) = obj.get("name").and_then(Value::as_str).map(str::trim) {
        if name.is_empty() {
            out.remove("name");
        } else {
            out.insert("name".to_owned(), json!(name));
        }
    }

    if let Some(kind) = obj.get("type").and_then(Value::as_str).map(str::trim) {
        if kind.is_empty() || kind == "chat" {
            out.remove("type");
        } else if kind == "image" || kind == "classifier" {
            out.insert("type".to_owned(), json!(kind));
        } else {
            return Err(format!("不支持的模型类型：{kind}"));
        }
    }

    if let Some(api) = obj.get("api").and_then(Value::as_str).map(str::trim) {
        if api.is_empty() {
            out.remove("api");
        } else {
            out.insert("api".to_owned(), json!(api));
        }
    }

    if let Some(reasoning) = obj.get("reasoning").and_then(Value::as_bool) {
        out.insert("reasoning".to_owned(), json!(reasoning));
    }

    for &key in ADVANCED_FIELDS {
        if let Some(value) = obj.get(key) {
            if value.is_null() {
                out.remove(key);
            } else if out.get(key) != Some(value) {
                validate_options(key, value)?;
                out.insert(key.to_owned(), value.clone());
            }
        }
    }
    if out.get("reasoning").and_then(Value::as_bool) == Some(true) {
        let available = |level: &str| match out.get("thinkingLevelMap").and_then(|m| m.get(level)) {
            Some(value) => value.is_string(),
            None => !matches!(level, "xhigh" | "max"),
        };
        if !THINKING_LEVELS.iter().any(|level| available(level)) {
            return Err(format!("{id} 至少保留一个思考档位"));
        }
        if obj
            .get("defaultThinkingLevel")
            .and_then(Value::as_str)
            .is_some_and(|level| !available(level))
        {
            return Err(format!("{id} 不支持该默认思考档位"));
        }
    }

    if let Some(input) = obj.get("input").and_then(Value::as_array) {
        let mut clean: Vec<Value> = Vec::new();
        for item in input {
            if let Some(s) = item.as_str() {
                if (s == "text" || s == "image") && !clean.iter().any(|v| v.as_str() == Some(s)) {
                    clean.push(json!(s));
                }
            }
        }
        if clean.is_empty() {
            out.remove("input");
        } else {
            out.insert("input".to_owned(), Value::Array(clean));
        }
    }

    if let Some(cw_val) = obj.get("contextWindow") {
        if cw_val.is_null() {
            out.remove("contextWindow");
        } else if let Some(n) = cw_val.as_u64().filter(|&v| v > 0) {
            out.insert("contextWindow".to_owned(), json!(n));
        }
    }

    if let Some(mt_val) = obj.get("maxTokens") {
        if mt_val.is_null() {
            out.remove("maxTokens");
        } else if let Some(n) = mt_val.as_u64().filter(|&v| v > 0) {
            out.insert("maxTokens".to_owned(), json!(n));
        }
    }

    if let Some(cost_val) = obj.get("cost") {
        if cost_val.is_null() {
            out.remove("cost");
        } else {
            validate_cost(cost_val)?;
            let norm = normalize_cost_for_pi(cost_val).ok_or("请填写基础单价")?;
            out.insert("cost".to_owned(), norm);
        }
    }

    Ok(Value::Object(out))
}

fn serialize_model_for_ui(item: &Value) -> Option<Value> {
    let obj = item.as_object()?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if id.is_empty() {
        return None;
    }
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("");
    let model_type = obj.get("type").and_then(Value::as_str).unwrap_or("chat");
    let api = obj.get("api").and_then(Value::as_str).unwrap_or("");
    let reasoning = obj.get("reasoning").and_then(Value::as_bool);
    let input: Vec<String> = obj
        .get("input")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .filter(|s| *s == "text" || *s == "image")
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let context_window = obj
        .get("contextWindow")
        .or_else(|| obj.get("context_window"))
        .and_then(Value::as_u64)
        .filter(|&n| n > 0);
    let max_tokens = obj
        .get("maxTokens")
        .or_else(|| obj.get("max_tokens"))
        .and_then(Value::as_u64)
        .filter(|&n| n > 0);
    let cost = obj.get("cost").and_then(normalize_cost_for_pi);
    let mut model = json!({
        "id": id,
        "name": name,
        "type": model_type,
        "api": api,
        "reasoning": reasoning,
        "input": input,
        "contextWindow": context_window,
        "maxTokens": max_tokens,
        "cost": cost,
    });
    for &key in ADVANCED_FIELDS {
        if let Some(value) = obj.get(key) {
            model[key] = value.clone();
        }
    }
    Some(model)
}

pub(crate) fn looks_like_env_var(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.len() < 3 || trimmed.len() > 80 {
        return false;
    }
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_uppercase() && first != '_' {
        return false;
    }
    trimmed
        .chars()
        .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && trimmed.contains('_')
}

pub fn get_in(agent_dir: &Path, state_dir: &Path) -> Value {
    let mut diagnostics: Vec<Value> = Vec::new();
    let settings_val = read_json_file(
        &agent_dir.join("settings.json"),
        "settings.json",
        &mut diagnostics,
    );
    let models_val = read_json_file(
        &agent_dir.join("models.json"),
        "models.json",
        &mut diagnostics,
    );
    let auth_val = read_json_file(&agent_dir.join("auth.json"), "auth.json", &mut diagnostics);

    let default_provider = settings_val
        .as_ref()
        .and_then(|v| v.get("defaultProvider"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_owned();
    let default_model = settings_val
        .as_ref()
        .and_then(|v| v.get("defaultModel"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_owned();
    let default_thinking_level = settings_val
        .as_ref()
        .and_then(|v| v.get("defaultThinkingLevel"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|lvl| THINKING_LEVELS.contains(lvl))
        .unwrap_or("high")
        .to_owned();

    let catalog_val = catalog::catalog_in(agent_dir, state_dir);
    let mut discovered_by_provider: HashMap<String, Vec<Value>> = HashMap::new();
    if let Some(list) = catalog_val.get("models").and_then(Value::as_array) {
        for item in list {
            if let Some(prov) = item.get("provider").and_then(Value::as_str).map(str::trim) {
                if !prov.is_empty() {
                    discovered_by_provider
                        .entry(prov.to_lowercase())
                        .or_default()
                        .push(item.clone());
                }
            }
        }
    }

    let models_providers = models_val
        .as_ref()
        .and_then(|v| v.get("providers"))
        .and_then(Value::as_object);
    let auth_map = auth_val.as_ref().and_then(Value::as_object);

    let mut all_names: BTreeMap<String, String> = BTreeMap::new();
    if let Some(mp) = models_providers {
        for name in mp.keys() {
            all_names
                .entry(name.to_lowercase())
                .or_insert_with(|| name.clone());
        }
    }
    if let Some(am) = auth_map {
        for (name, val) in am {
            if !val.is_null() {
                all_names
                    .entry(name.to_lowercase())
                    .or_insert_with(|| name.clone());
            }
        }
    }

    let mut providers: Vec<Value> = Vec::new();
    for (lower, id) in all_names {
        let model_entry = models_providers.and_then(|m| {
            m.get(&id).or_else(|| {
                m.iter()
                    .find(|(k, _)| k.to_lowercase() == lower)
                    .map(|(_, v)| v)
            })
        });
        let auth_entry = auth_map.and_then(|a| {
            a.get(&id).or_else(|| {
                a.iter()
                    .find(|(k, _)| k.to_lowercase() == lower)
                    .map(|(_, v)| v)
            })
        });

        let in_models = model_entry.is_some();
        let in_auth = auth_entry.is_some_and(|v| !v.is_null());
        let source = match (in_models, in_auth) {
            (true, true) => "both",
            (true, false) => "models",
            (false, true) => "auth",
            _ => "models",
        };

        let base_url = model_entry
            .and_then(|m| m.get("baseUrl"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let api = model_entry
            .and_then(|m| m.get("api"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let auth_header = model_entry
            .and_then(|m| m.get("authHeader"))
            .and_then(Value::as_bool);

        let mut headers = Map::new();
        if let Some(hobj) = model_entry
            .and_then(|m| m.get("headers"))
            .and_then(Value::as_object)
        {
            for (k, v) in hobj {
                if let Some(s) = v.as_str() {
                    headers.insert(k.clone(), json!(s));
                }
            }
        }

        let auth_type = auth_entry
            .and_then(|a| a.get("type"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let auth_key = auth_entry
            .and_then(|a| a.get("key"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let models_key = model_entry
            .and_then(|m| m.get("apiKey"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();

        let (api_key, api_key_source, api_key_mode) = if auth_type == "oauth" {
            (String::new(), "oauth", "key")
        } else if !auth_key.is_empty() || auth_type == "api_key" {
            (auth_key, "auth", "key")
        } else if !models_key.is_empty() {
            let mode = if looks_like_env_var(&models_key) {
                "env"
            } else {
                "key"
            };
            (models_key, "models", mode)
        } else {
            (String::new(), "none", "key")
        };

        let models: Vec<Value> = model_entry
            .and_then(|m| m.get("models"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(serialize_model_for_ui)
                    .map(|mut model| {
                        let key = format!("{id}/{}", model["id"].as_str().unwrap_or_default());
                        if let Some(level) = settings_val
                            .as_ref()
                            .and_then(|s| s["modelThinkingLevels"][&key].as_str())
                        {
                            model["defaultThinkingLevel"] = json!(level);
                        }
                        model
                    })
                    .collect()
            })
            .unwrap_or_default();

        let discovered_models = discovered_by_provider.remove(&lower).unwrap_or_default();

        providers.push(json!({
            "id": id,
            "source": source,
            "group": models_val.as_ref().and_then(|root| root["pideckGroups"].get(&id)),
            "baseUrl": base_url,
            "api": api,
            "apiKey": if lower == "tokendance" && api_key_mode != "env" { "" } else { &api_key },
            "apiKeySource": api_key_source,
            "apiKeyMode": api_key_mode,
            "authType": auth_type,
            "headers": Value::Object(headers),
            "authHeader": auth_header,
            "models": models,
            "discoveredModels": discovered_models,
        }));
    }

    // 未启用的供应商仅作为补全参考，不进入可选模型列表，也不传递认证或请求配置。
    let mut references = Vec::new();
    if let Some(store) = read_json_file(
        &agent_dir.join("models-store.json"),
        "models-store.json",
        &mut diagnostics,
    ) {
        for (provider, entry) in store.as_object().into_iter().flatten() {
            for item in entry["models"].as_array().into_iter().flatten() {
                if let Some(mut model) = catalog::normalize_local_model(provider, item) {
                    model["cost"] = json!(item.get("cost").and_then(normalize_cost_for_pi));
                    references.push(model);
                }
            }
        }
    }
    json!({
        "capabilityReferences": references,
        "agentDir": agent_dir.to_string_lossy(),
        "defaultProvider": default_provider,
        "defaultModel": default_model,
        "defaultThinkingLevel": default_thinking_level,
        "providers": providers,
        "diagnostics": diagnostics,
    })
}

pub fn get(state_dir: &Path) -> Value {
    let agent_dir = pi_agent_dir();
    get_in(&agent_dir, state_dir)
}

pub fn save_provider_in(
    agent_dir: &Path,
    state_dir: &Path,
    payload: &Value,
) -> Result<Value, String> {
    let _guard = PROVIDER_WRITE.lock().map_err(|_| "供应商配置锁不可用")?;
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if !is_safe_provider_name(id) {
        return Err("供应商标识不能为空，且不能包含路径分隔符或控制字符".to_owned());
    }
    let original_id = payload
        .get("originalId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(id);

    let base_url = payload
        .get("baseUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if !base_url.is_empty() && has_control_char(base_url) {
        return Err("接口地址包含非法控制字符".to_owned());
    }

    let api = payload
        .get("api")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let api_key = payload
        .get("apiKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let api_key_mode = payload
        .get("apiKeyMode")
        .and_then(Value::as_str)
        .unwrap_or("key");
    let local_placeholder_key = payload
        .get("localPlaceholderKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let sync_auth_only = payload
        .get("syncAuthOnly")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let auth_header = payload.get("authHeader").and_then(Value::as_bool);

    let raw_models = payload
        .get("models")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut diag = Vec::new();
    let mut models_root = read_json_file(&agent_dir.join("models.json"), "models.json", &mut diag)
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let mut providers_map = models_root
        .get("providers")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();

    let mut auth_map = read_json_file(&agent_dir.join("auth.json"), "auth.json", &mut diag)
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    if !diag.is_empty() {
        return Err("请先修复 models.json 或 auth.json，未保存".into());
    }
    // TokenDance 的凭据由专用授权流程维护；通用模型编辑器拿不到原值，也不能把它迁到别的地址。
    let managed =
        original_id.eq_ignore_ascii_case("tokendance") || id.eq_ignore_ascii_case("tokendance");
    if managed
        && (original_id != id
            || id != "tokendance"
            || !crate::commerce::official_gateway(base_url)
            || !providers_map.contains_key(id)
            || !diag.is_empty())
    {
        return Err("请从 TokenDance 内置入口接入官方服务".into());
    }

    // 重命名时避免覆盖已有不同名供应商
    if original_id != id && (providers_map.contains_key(id) || auth_map.contains_key(id)) {
        return Err(format!("供应商「{id}」已存在，请换一个标识"));
    }

    let existing_provider_obj = providers_map
        .get(original_id)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();

    let mut existing_models_by_id: HashMap<String, Map<String, Value>> = HashMap::new();
    if let Some(arr) = existing_provider_obj
        .get("models")
        .and_then(Value::as_array)
    {
        for item in arr {
            if let Some(mobj) = item.as_object() {
                if let Some(mid) = mobj.get("id").and_then(Value::as_str) {
                    existing_models_by_id.insert(mid.to_owned(), mobj.clone());
                }
            }
        }
    }

    let mut normalized_models = Vec::with_capacity(raw_models.len());
    let mut seen_model_ids = HashSet::new();
    for raw in &raw_models {
        let mid = raw
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default();
        if mid.is_empty() || !seen_model_ids.insert(mid.to_owned()) {
            continue;
        }
        let existing = existing_models_by_id.get(mid);
        normalized_models.push(normalize_model_item(raw, existing)?);
    }

    let settings_path = agent_dir.join("settings.json");
    let mut preferences = None;
    if original_id != id
        || raw_models
            .iter()
            .any(|m| m.get("defaultThinkingLevel").is_some())
    {
        let mut settings = if settings_path.exists() {
            read_json_file(&settings_path, "settings.json", &mut diag)
                .filter(Value::is_object)
                .ok_or("settings.json 无法读取，未保存")?
        } else {
            json!({})
        };
        let before = settings.clone();
        if original_id != id && settings["defaultProvider"] == original_id {
            settings["defaultProvider"] = json!(id);
        }
        let mut levels = match settings.get("modelThinkingLevels") {
            Some(v) => v.as_object().ok_or("modelThinkingLevels 应为对象")?.clone(),
            None => Map::new(),
        };
        if original_id != id {
            let prefix = format!("{original_id}/");
            for (key, level) in levels.clone() {
                if let Some(mid) = key.strip_prefix(&prefix) {
                    levels.remove(&key);
                    levels.insert(format!("{id}/{mid}"), level);
                }
            }
        }
        for raw in &raw_models {
            let Some(level) = raw.get("defaultThinkingLevel") else {
                continue;
            };
            let mid = raw["id"].as_str().unwrap_or_default().trim();
            if !seen_model_ids.contains(mid) {
                continue;
            }
            let key = format!("{id}/{mid}");
            if level.is_null() {
                levels.remove(&key);
            } else if level
                .as_str()
                .is_some_and(|lvl| THINKING_LEVELS.contains(&lvl))
            {
                levels.insert(key, level.clone());
            } else {
                return Err("无效的模型默认思考档位".to_owned());
            }
        }
        if !levels.is_empty() || settings.get("modelThinkingLevels").is_some() {
            settings["modelThinkingLevels"] = Value::Object(levels);
        }
        if settings != before {
            preferences = Some(settings);
        }
    }

    let should_write_models = !sync_auth_only
        || payload.get("group").is_some_and(Value::is_object)
        || providers_map.contains_key(original_id)
        || !base_url.is_empty()
        || !normalized_models.is_empty()
        || api_key_mode == "env";

    if should_write_models {
        let mut prov_obj = existing_provider_obj;
        if base_url.is_empty() {
            prov_obj.remove("baseUrl");
        } else {
            prov_obj.insert("baseUrl".to_owned(), json!(base_url));
        }
        if api.is_empty() {
            prov_obj.remove("api");
        } else {
            prov_obj.insert("api".to_owned(), json!(api));
        }
        if let Some(ah) = auth_header {
            prov_obj.insert("authHeader".to_owned(), json!(ah));
        }
        if let Some(hobj) = payload.get("headers").and_then(Value::as_object) {
            let mut clean_headers = Map::new();
            for (k, v) in hobj {
                let key = k.trim();
                let val = v.as_str().map(str::trim).unwrap_or_default();
                if !key.is_empty()
                    && !val.is_empty()
                    && !has_control_char(key)
                    && !has_control_char(val)
                {
                    clean_headers.insert(key.to_owned(), json!(val));
                }
            }
            if clean_headers.is_empty() {
                prov_obj.remove("headers");
            } else {
                prov_obj.insert("headers".to_owned(), Value::Object(clean_headers));
            }
        }

        if managed {
            // 保留现有 models.json.apiKey（包括环境变量引用）。
        } else if api_key_mode == "env" {
            if api_key.is_empty() {
                prov_obj.remove("apiKey");
            } else {
                prov_obj.insert("apiKey".to_owned(), json!(api_key));
            }
        } else if api_key.is_empty() && !local_placeholder_key.is_empty() {
            // 本地引擎（如 Ollama / LM Studio）无真实 Key 时写入占位 apiKey，避免 pi 拒载。
            prov_obj.insert("apiKey".to_owned(), json!(local_placeholder_key));
        } else {
            prov_obj.remove("apiKey");
        }

        prov_obj.insert("models".to_owned(), Value::Array(normalized_models));

        if original_id != id {
            providers_map.remove(original_id);
        }
        providers_map.insert(id.to_owned(), Value::Object(prov_obj));
        groups::update(
            &mut models_root,
            &mut providers_map,
            &auth_map,
            payload,
            original_id,
            id,
        )?;
        models_root.insert("providers".to_owned(), Value::Object(providers_map));
        write_json_atomic(&agent_dir.join("models.json"), &Value::Object(models_root))?;
    }

    // 更新 auth.json（注意：不覆盖 OAuth 凭据，除非用户明确填写新的 API Key）
    let mut auth_changed = false;
    let prev_auth = if original_id != id {
        let removed = auth_map.remove(original_id);
        if removed.is_some() {
            auth_changed = true;
        }
        removed
    } else {
        auth_map.get(id).cloned()
    };
    // pi Auth also supports provider-specific env fields, including credentials without a key.
    let preserve_auth = prev_auth.as_ref().is_some_and(|auth| {
        if auth["type"] == "oauth" {
            api_key.is_empty() || api_key_mode == "env"
        } else {
            auth["type"] == "api_key"
                && api_key_mode != "env"
                && auth["key"].as_str().unwrap_or_default() == api_key
        }
    });
    if managed {
        // 空输入是脱敏结果，不是删除授权。
    } else if preserve_auth {
        if original_id != id {
            if let Some(old) = prev_auth {
                auth_map.insert(id.to_owned(), old);
            }
        }
    } else if api_key_mode != "env" && !api_key.is_empty() {
        let mut next = prev_auth
            .filter(|auth| auth["type"] == "api_key")
            .unwrap_or_else(|| json!({"type": "api_key"}));
        next["key"] = json!(api_key);
        auth_map.insert(id.to_owned(), next);
        auth_changed = true;
    } else if auth_map.remove(id).is_some() {
        auth_changed = true;
    }

    if auth_changed {
        write_json_atomic(&agent_dir.join("auth.json"), &Value::Object(auth_map))?;
    }

    if let Some(settings) = preferences {
        write_json_atomic(&settings_path, &settings)?;
    }

    let touched = if original_id != id {
        vec![original_id, id]
    } else {
        vec![id]
    };
    let fresh_catalog = catalog::refresh_after_config_change_in(agent_dir, state_dir, &touched);
    let fresh_config = get_in(agent_dir, state_dir);

    Ok(json!({
        "ok": true,
        "providerId": id,
        "config": fresh_config,
        "catalog": fresh_catalog,
    }))
}

pub fn save_provider(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let agent_dir = pi_agent_dir();
    save_provider_in(&agent_dir, state_dir, payload)
}

pub fn delete_provider_in(
    agent_dir: &Path,
    state_dir: &Path,
    payload: &Value,
) -> Result<Value, String> {
    let _guard = PROVIDER_WRITE.lock().map_err(|_| "供应商配置锁不可用")?;
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if id.is_empty() {
        return Err("缺少供应商标识".to_owned());
    }

    let mut diag = Vec::new();
    let models_path = agent_dir.join("models.json");
    if let Some(mut models_root) =
        read_json_file(&models_path, "models.json", &mut diag).and_then(|v| v.as_object().cloned())
    {
        groups::remove(&mut models_root, id)?;
        if let Some(providers) = models_root
            .get_mut("providers")
            .and_then(Value::as_object_mut)
        {
            if providers.remove(id).is_some() {
                write_json_atomic(&models_path, &Value::Object(models_root))?;
            }
        }
    }

    if !diag.is_empty() {
        return Err("请先修复 models.json，未删除供应商".into());
    }
    let auth_path = agent_dir.join("auth.json");
    if let Some(mut auth_map) =
        read_json_file(&auth_path, "auth.json", &mut diag).and_then(|v| v.as_object().cloned())
    {
        if auth_map.remove(id).is_some() {
            write_json_atomic(&auth_path, &Value::Object(auth_map))?;
        }
    }

    let fresh_catalog = catalog::refresh_after_config_change_in(agent_dir, state_dir, &[id]);
    let fresh_config = get_in(agent_dir, state_dir);
    Ok(json!({
        "ok": true,
        "config": fresh_config,
        "catalog": fresh_catalog,
    }))
}

pub fn delete_provider(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let agent_dir = pi_agent_dir();
    delete_provider_in(&agent_dir, state_dir, payload)
}

pub fn set_defaults_in(
    agent_dir: &Path,
    state_dir: &Path,
    payload: &Value,
) -> Result<Value, String> {
    let settings_path = agent_dir.join("settings.json");
    let mut diag = Vec::new();
    let mut root = read_json_file(&settings_path, "settings.json", &mut diag)
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    if let Some(prov) = payload.get("defaultProvider").and_then(Value::as_str) {
        let trimmed = prov.trim();
        if trimmed.is_empty() {
            root.remove("defaultProvider");
        } else {
            groups::load(agent_dir)?.check(trimmed)?;
            root.insert("defaultProvider".to_owned(), json!(trimmed));
        }
    }
    if let Some(model) = payload.get("defaultModel").and_then(Value::as_str) {
        let trimmed = model.trim();
        if trimmed.is_empty() {
            root.remove("defaultModel");
        } else {
            root.insert("defaultModel".to_owned(), json!(trimmed));
        }
    }
    if let Some(level) = payload.get("defaultThinkingLevel").and_then(Value::as_str) {
        let trimmed = level.trim();
        if THINKING_LEVELS.contains(&trimmed) {
            root.insert("defaultThinkingLevel".to_owned(), json!(trimmed));
        } else {
            return Err(format!("无效的思考强度：{trimmed}"));
        }
    }

    write_json_atomic(&settings_path, &Value::Object(root))?;
    let fresh_catalog = catalog::refresh_after_config_change_in(agent_dir, state_dir, &[]);
    let fresh_config = get_in(agent_dir, state_dir);
    Ok(json!({
        "ok": true,
        "config": fresh_config,
        "catalog": fresh_catalog,
    }))
}

pub fn set_defaults(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let agent_dir = pi_agent_dir();
    set_defaults_in(&agent_dir, state_dir, payload)
}

fn extract_assistant_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| {
                let obj = part.as_object()?;
                if obj.get("type").and_then(Value::as_str) == Some("text") {
                    obj.get("text").and_then(Value::as_str)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("")
            .trim()
            .to_owned(),
        _ => String::new(),
    }
}

pub fn parse_probe_output(
    stdout: &str,
    stderr: &str,
) -> (bool, Option<String>, Option<String>, Option<String>) {
    let mut agent_end: Option<Value> = None;
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if val.get("type").and_then(Value::as_str) == Some("agent_end") {
                agent_end = Some(val);
            }
        }
    }
    let Some(messages) = agent_end
        .as_ref()
        .and_then(|v| v.get("messages"))
        .and_then(Value::as_array)
    else {
        let fallback = stderr.trim();
        let msg = if fallback.is_empty() {
            "pi 未返回有效结果".to_owned()
        } else {
            fallback
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or(fallback)
                .trim()
                .to_owned()
        };
        return (false, None, None, Some(msg));
    };

    let last_assistant = messages
        .iter()
        .rev()
        .find(|m| m.get("role").and_then(Value::as_str) == Some("assistant"));
    let Some(assistant) = last_assistant else {
        return (false, None, None, Some("pi 未返回模型回复".to_owned()));
    };

    let model = assistant
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let snippet = extract_assistant_text(assistant.get("content"));
    let snippet_opt = if snippet.is_empty() {
        None
    } else {
        Some(snippet)
    };

    if assistant.get("stopReason").and_then(Value::as_str) == Some("error") {
        let err = assistant
            .get("errorMessage")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("模型调用失败")
            .to_owned();
        return (false, model, snippet_opt, Some(err));
    }

    (true, model, snippet_opt, None)
}

/// 隔离临时目录运行真实 `pi` 探针验证当前表单的供应商与模型是否连通。
pub fn test_model(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let provider_id = payload
        .get("providerId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let model_id = payload
        .get("modelId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if !is_safe_provider_name(provider_id)
        || model_id.is_empty()
        || model_id.len() > MAX_MODEL_ID_LEN
    {
        return Ok(json!({
            "success": false,
            "latencyMs": 0,
            "error": "请先填写有效的供应商标识和模型 ID",
        }));
    }

    let base_url = payload
        .get("baseUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let api = payload
        .get("api")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let api_key = payload
        .get("apiKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let api_key_mode = payload
        .get("apiKeyMode")
        .and_then(Value::as_str)
        .unwrap_or("key");
    let local_placeholder_key = payload
        .get("localPlaceholderKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();

    let managed_key = if provider_id == "tokendance" {
        if !crate::commerce::official_gateway(base_url) {
            return Err("TokenDance 密钥只能用于官方接口".into());
        }
        Some(crate::commerce::token_dance_key(&pi_agent_dir())?)
    } else {
        None
    };
    let api_key = managed_key.as_deref().unwrap_or(api_key);
    let api_key_mode = if managed_key.is_some() {
        "key"
    } else {
        api_key_mode
    };

    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp_dir =
        std::env::temp_dir().join(format!("pideck-nsh-probe-{}-{}", std::process::id(), seq));
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("创建探针临时目录失败：{e}"))?;
    let _guard = TempDirGuard(temp_dir.clone());

    // 复制正式 settings.json（保持代理、扩展等设置一致），绝不复制其它供应商的密钥
    let real_agent_dir = pi_agent_dir();
    let real_settings = real_agent_dir.join("settings.json");
    if real_settings.is_file() {
        let _ = std::fs::copy(&real_settings, temp_dir.join("settings.json"));
    }

    // 构建待测 auth.json：有输入 key 就用输入 key；无输入 key 时若正式 auth.json 有同供应商（如 OAuth），仅拷贝该单条
    let mut auth_obj = Map::new();
    if api_key_mode != "env" && !api_key.is_empty() {
        auth_obj.insert(
            provider_id.to_owned(),
            json!({ "type": "api_key", "key": api_key }),
        );
    } else if api_key_mode != "env" {
        let mut diag = Vec::new();
        if let Some(real_auth) =
            read_json_file(&real_agent_dir.join("auth.json"), "auth.json", &mut diag)
                .and_then(|v| v.as_object().cloned())
        {
            if let Some(entry) = real_auth.get(provider_id) {
                auth_obj.insert(provider_id.to_owned(), entry.clone());
            }
        }
    }
    write_json_atomic(&temp_dir.join("auth.json"), &Value::Object(auth_obj))?;

    // 若指定了 baseUrl 或自定义模型参数，构建 models.json；纯内置官方供应商不写空 baseUrl 覆盖
    let custom_model_payload = payload.get("model");
    if !base_url.is_empty() || !api.is_empty() || custom_model_payload.is_some() {
        let mut prov = Map::new();
        if !base_url.is_empty() {
            prov.insert("baseUrl".to_owned(), json!(base_url));
        }
        if !api.is_empty() {
            prov.insert("api".to_owned(), json!(api));
        }
        if api_key_mode == "env" && !api_key.is_empty() {
            prov.insert("apiKey".to_owned(), json!(api_key));
        } else if api_key.is_empty() && !local_placeholder_key.is_empty() {
            prov.insert("apiKey".to_owned(), json!(local_placeholder_key));
        }
        if let Some(hobj) = payload.get("headers").and_then(Value::as_object) {
            let mut clean = Map::new();
            for (k, v) in hobj {
                if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    clean.insert(k.trim().to_owned(), json!(s));
                }
            }
            if !clean.is_empty() {
                prov.insert("headers".to_owned(), Value::Object(clean));
            }
        }
        let model_entry = if let Some(m) = custom_model_payload {
            normalize_model_item(m, None)?
        } else {
            json!({ "id": model_id })
        };
        prov.insert("models".to_owned(), Value::Array(vec![model_entry]));
        let mut providers = Map::new();
        providers.insert(provider_id.to_owned(), Value::Object(prov));
        write_json_atomic(
            &temp_dir.join("models.json"),
            &json!({ "providers": providers }),
        )?;
    }

    let loaded_settings = crate::settings::load(state_dir);
    let cli = match chat::locate_pi_for(&loaded_settings) {
        Ok(c) => c,
        Err(err) => {
            return Ok(json!({
                "success": false,
                "latencyMs": 0,
                "error": format!("未找到 pi 运行时：{err}"),
            }));
        }
    };

    let started = Instant::now();
    let mut cmd = chat::build_pi_command(
        &cli,
        Some(&temp_dir),
        None,
        &[
            "--mode",
            "json",
            "--print",
            "--no-session",
            "--no-skills",
            "--no-tools",
            "--no-themes",
            "--offline",
            "--provider",
            provider_id,
            "--model",
            model_id,
            "Reply with OK",
        ],
        true,
    );
    if cli.wsl {
        let wsl_agent_dir = chat::windows_path_to_wsl(&temp_dir.to_string_lossy());
        cmd.env("PI_CODING_AGENT_DIR", &wsl_agent_dir);
        let existing = std::env::var("WSLENV").unwrap_or_default();
        let next_wslenv = if existing.is_empty() {
            "PI_CODING_AGENT_DIR/u".to_owned()
        } else {
            format!("{existing}:PI_CODING_AGENT_DIR/u")
        };
        cmd.env("WSLENV", next_wslenv);
    } else {
        cmd.env("PI_CODING_AGENT_DIR", &temp_dir);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let network = crate::network::load(state_dir)?;
    let provider = format!("provider:{}", routing_provider(provider_id));
    let scope = if network.overrides(&provider) {
        &provider
    } else {
        "models"
    };
    network.launch(&mut cmd, scope, cli.wsl)?;
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            return Ok(json!({
                "success": false,
                "latencyMs": started.elapsed().as_millis() as u64,
                "error": format!("无法启动 pi 探针：{err}"),
            }));
        }
    };

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(ref mut r) = stdout_pipe {
            let _ = r.read_to_string(&mut buf);
        }
        buf
    });
    let err_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(ref mut r) = stderr_pipe {
            let _ = r.read_to_string(&mut buf);
        }
        buf
    });

    let mut timed_out = false;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if started.elapsed() >= PROBE_TIMEOUT {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(80));
            }
            Err(_) => break,
        }
    }

    let latency_ms = started.elapsed().as_millis() as u64;
    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();

    if timed_out {
        return Ok(json!({
            "success": false,
            "latencyMs": latency_ms,
            "error": format!("测试超时（{}s），请检查接口地址、网络或代理", PROBE_TIMEOUT.as_secs()),
        }));
    }

    let (success, model, snippet, error) = parse_probe_output(&stdout, &stderr);
    // 专用授权的密钥不进入 UI；第三方 CLI 可能在错误或回复中回显请求内容。
    if managed_key.is_some() {
        return Ok(json!({
            "success": success,
            "latencyMs": latency_ms,
            "model": model_id,
            "error": (!success).then_some("TokenDance 测试失败，请检查授权、模型和网络"),
        }));
    }
    Ok(json!({
        "success": success,
        "latencyMs": latency_ms,
        "model": model,
        "snippet": snippet,
        "error": error,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn make_tmp(label: &str) -> (PathBuf, PathBuf, TempDirGuard) {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("pideck-mc-{label}-{}-{seq}", std::process::id()));
        let agent = root.join("agent");
        let state = root.join("state");
        fs::create_dir_all(&agent).unwrap();
        fs::create_dir_all(&state).unwrap();
        (agent, state, TempDirGuard(root))
    }

    #[test]
    fn tokendance_model_edits_do_not_expose_or_erase_credentials() {
        let (agent, state, _guard) = make_tmp("token-dance");
        for from_auth in [true, false] {
            let mut config = json!({"baseUrl":"https://tokendance.space/gateway/v1", "api":"openai-completions", "models":[{"id":"demo"}]});
            let mut auth = json!({});
            if from_auth {
                auth["tokendance"] = json!({"type":"api_key","key":"private-value"});
            } else {
                config["apiKey"] = json!("private-value");
            }
            write_json_atomic(&agent.join("auth.json"), &auth).unwrap();
            write_json_atomic(
                &agent.join("models.json"),
                &json!({"providers":{"tokendance":config}}),
            )
            .unwrap();
            let mut draft = get_in(&agent, &state)["providers"][0].clone();
            assert_eq!(draft["apiKey"], "");
            draft["models"][0]["name"] = json!("custom");
            let response = save_provider_in(&agent, &state, &draft).unwrap();
            assert!(!response.to_string().contains("private-value"));
            assert_eq!(
                crate::commerce::token_dance_key(&agent).unwrap(),
                "private-value"
            );
            draft["id"] = json!("TokenDance");
            assert!(save_provider_in(&agent, &state, &draft).is_err());
            draft["id"] = json!("tokendance");
            draft["baseUrl"] = json!("https://invalid.test/");
            assert!(save_provider_in(&agent, &state, &draft).is_err());
        }
    }

    #[test]
    fn capabilities_prices_and_preferences_round_trip_independently() {
        let (agent, state, _guard) = make_tmp("capabilities");
        let mapping = json!({"off":"none","minimal":null,"low":"low","medium":null,"high":"high","xhigh":null,"max":"max"});
        let mut payload = json!({
            "id": "relay", "baseUrl": "https://example.invalid/v1", "api": "openai-completions",
            "models": [{"id":"flash", "reasoning":true, "thinkingLevelMap":mapping, "defaultThinkingLevel":"max",
                "contextWindow":1000000, "maxTokens":32768, "input":["text","image"],
                "inputLimits":{"images":{"resize":{"jpegQuality":85}}}, "promptCache":{"short":300},
                "samplingParams":{"temperature":0.6}, "samplingParamsByThinkingLevel":{"max":{"top_p":0.9}},
                "compat":{"thinkingFormat":"deepseek"},
                "cost":{"input":1.0,"output":2.0,"cacheRead":0.1,"cacheWrite":0.2,"imageOutput":5.0,
                    "tiers":[{"inputTokensAbove":200000,"input":3.0,"output":4.0,"cacheRead":0.3,"cacheWrite":0.4}]}}]
        });
        fs::write(agent.join("settings.json"), r#"{"defaultProvider":"relay","defaultModel":"flash","modelThinkingLevels":{"other/m":"low"}}"#).unwrap();
        fs::write(agent.join("models-store.json"), r#"{"other":{"models":[{"id":"flash","contextWindow":200000,"headers":{"X":"private"}}]}}"#).unwrap();
        let saved = save_provider_in(&agent, &state, &payload).unwrap();
        assert_eq!(
            saved["catalog"]["defaultModel"]["defaultThinkingLevel"],
            "max"
        );
        assert_eq!(
            saved["catalog"]["defaultModel"]["thinkingLevelMap"],
            mapping
        );
        assert_eq!(saved["catalog"]["models"].as_array().unwrap().len(), 1);
        let reference = &saved["config"]["capabilityReferences"][0];
        assert_eq!(reference["contextWindow"], 200000);
        assert!(reference.get("headers").is_none());
        let model = &saved["config"]["providers"][0]["models"][0];
        for key in ADVANCED_FIELDS {
            assert_eq!(model[*key], payload["models"][0][*key]);
        }
        assert_eq!(model["defaultThinkingLevel"], "max");
        let read =
            |name| serde_json::from_slice::<Value>(&fs::read(agent.join(name)).unwrap()).unwrap();
        let stored = read("models.json");
        assert!(
            stored["providers"]["relay"]["models"][0]
                .get("defaultThinkingLevel")
                .is_none()
        );
        payload["models"][0] = model.clone();
        payload["models"][0]["cost"]["input"] = json!(0.25);
        payload["models"][0]["defaultThinkingLevel"] = Value::Null;
        payload["models"][0]["promptCache"] = Value::Null;
        save_provider_in(&agent, &state, &payload).unwrap();
        let stored = read("models.json");
        let entry = &stored["providers"]["relay"]["models"][0];
        assert!(entry.get("promptCache").is_none());
        assert_eq!(entry["cost"]["input"], 0.25);
        assert_eq!(entry["cost"]["tiers"][0]["output"], 4.0);
        assert_eq!(entry["cost"]["imageOutput"], 5.0);
        assert_eq!(
            read("settings.json")["modelThinkingLevels"],
            json!({"other/m":"low"})
        );
    }

    #[test]
    fn rejects_invalid_capabilities_and_ambiguous_tiers() {
        for fields in [
            json!({"thinkingLevelMap":{"max": true}}),
            json!({"thinkingLevelMap":{"medium":null},"defaultThinkingLevel":"medium"}),
            json!({"defaultThinkingLevel":"max"}),
            json!({"promptCache":{"long":-1}}),
            json!({"inputLimits":{"images":{"resize":{"jpegQuality":101}}}}),
            json!({"samplingParamsByThinkingLevel":{"unknown":{}}}),
            json!({"cost":{"input":-1}}),
            json!({"cost":{"input":0,"tiers":[{"inputTokensAbove":10},{"inputTokensAbove":10}]}}),
        ] {
            let mut model = json!({"id":"flash", "reasoning":true});
            model
                .as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
            assert!(normalize_model_item(&model, None).is_err(), "{model}");
        }
    }

    #[test]
    fn same_model_two_keys_preserves_native_ids_and_blocks_removed_groups() {
        let (agent, state, _guard) = make_tmp("group-isolation");
        let save = |p: &Value| save_provider_in(&agent, &state, p);
        let mut root = json!({"id":"relay","apiKey":"fixture-a","baseUrl":"https://relay.invalid/v1",
            "api":"openai-completions","models":[{"id":"shared","defaultThinkingLevel":"low"}]});
        save(&root).unwrap();
        let mut child = json!({"id":"pd-b","apiKey":"fixture-b","models":[{"id":"shared","defaultThinkingLevel":"high"}],
            "group":{"parentId":"relay","name":"轻享","inheritBaseUrl":true,"inheritApi":true}});
        let result = save(&child).unwrap();
        let list = result["catalog"]["models"].as_array().unwrap();
        assert_eq!(list.len(), 2);
        assert!(
            list.iter()
                .all(|m| m["providerName"] == "relay" && m["id"] == "shared")
        );
        assert!(
            list.iter()
                .any(|m| m["groupName"] == "轻享" && m["defaultThinkingLevel"] == "high")
        );
        assert!(
            list.iter()
                .any(|m| m["groupName"] == "默认分组" && m["defaultThinkingLevel"] == "low")
        );
        let read = |name: &str| read_json_file(&agent.join(name), name, &mut vec![]).unwrap();
        let auth = read("auth.json");
        assert_eq!(auth["relay"]["key"], "fixture-a");
        assert_eq!(auth["pd-b"]["key"], "fixture-b");
        assert!(!read("models.json").to_string().contains("fixture-"));
        assert!(save(&child).is_err());
        root["originalId"] = json!("relay");
        root["baseUrl"] = json!("https://relay.invalid/v2");
        save(&root).unwrap();
        assert_eq!(
            read("models.json")["providers"]["pd-b"]["baseUrl"],
            root["baseUrl"]
        );
        child["originalId"] = json!("pd-b");
        child["group"]["name"] = json!("已改名");
        save(&child).unwrap();
        assert_eq!(read("auth.json"), auth);
        let ambiguous = set_defaults_in(&agent, &state, &json!({"defaultModel":"shared"})).unwrap();
        assert_eq!(ambiguous["catalog"]["ambiguousDefault"], true);
        assert!(ambiguous["catalog"]["defaultModel"].is_null());
        child["group"]["disabled"] = json!(true);
        let disabled = save(&child).unwrap();
        assert_eq!(disabled["catalog"]["models"].as_array().unwrap().len(), 1);
        assert!(groups::load(&agent).unwrap().check("pd-b").is_err());
        assert!(set_defaults_in(&agent, &state, &json!({"defaultProvider":"pd-b"})).is_err());
        assert!(delete_provider_in(&agent, &state, &json!({"id":"relay"})).is_err());
        delete_provider_in(&agent, &state, &json!({"id":"pd-b"})).unwrap();
        assert!(groups::load(&agent).unwrap().check("pd-b").is_err());
        assert!(save(&child).is_err());
        assert_eq!(read("auth.json")["relay"]["key"], "fixture-a");
    }

    #[test]
    fn default_and_child_group_renames_persist_without_changing_keys() {
        let (agent, state, _guard) = make_tmp("group-rename");
        let save = |p: &Value| save_provider_in(&agent, &state, p);
        let mut root = json!({"id":"relay","apiKey":"fixture-root","baseUrl":"https://relay.invalid/v1",
            "api":"openai-completions","models":[{"id":"shared"}]});
        save(&root).unwrap();
        let mut child = json!({"id":"pd-1","originalId":"pd-1","apiKey":"fixture-child","baseUrl":"https://relay.invalid/v1",
            "api":"openai-completions","models":[{"id":"shared"}],
            "group":{"parentId":"relay","name":"分组 2","inheritBaseUrl":true,"inheritApi":true}});
        save(&child).unwrap();
        let auth_before = fs::read(agent.join("auth.json")).unwrap();

        // Default group can rename, rejects sibling collision, and propagates to catalog groupName.
        root["originalId"] = json!("relay");
        root["group"] = json!({"parentId":"relay","name":"主线路"});
        let renamed_root = save(&root).unwrap();
        let models = renamed_root["catalog"]["models"].as_array().unwrap();
        assert!(models.iter().any(|m| m["provider"] == "relay" && m["groupName"] == "主线路"));
        assert!(models.iter().any(|m| m["provider"] == "pd-1" && m["groupName"] == "分组 2"));
        assert_eq!(fs::read(agent.join("auth.json")).unwrap(), auth_before);

        let mut colliding_child = child.clone();
        colliding_child["group"]["name"] = json!("主线路");
        assert!(save(&colliding_child).is_err());

        child["group"]["name"] = json!("备用线路");
        let renamed_child = save(&child).unwrap();
        assert!(renamed_child["catalog"]["models"].as_array().unwrap().iter()
            .any(|m| m["provider"] == "pd-1" && m["groupName"] == "备用线路"));
        assert_eq!(fs::read(agent.join("auth.json")).unwrap(), auth_before);

        // Resetting the default group name removes its redundant self-entry.
        root["group"] = json!({"parentId":"relay","name":" 默认分组 "});
        let reset_root = save(&root).unwrap();
        assert!(reset_root["catalog"]["models"].as_array().unwrap().iter()
            .any(|m| m["provider"] == "relay" && m["groupName"] == "默认分组"));
        let stored: Value = serde_json::from_slice(&fs::read(agent.join("models.json")).unwrap()).unwrap();
        assert!(stored["pideckGroups"].get("relay").is_none());
        assert!(stored["pideckGroups"].get("pd-1").is_some());

        // A leftover root self-name never makes a standalone provider look grouped.
        let mut child_payload = get_in(&agent, &state)["providers"].as_array().unwrap().iter()
            .find(|p| p["id"] == "pd-1").unwrap().clone();
        child_payload["originalId"] = json!("pd-1");
        child_payload["group"] = Value::Null;
        save(&child_payload).unwrap();
        root["group"] = json!({"parentId":"relay","name":"仅名称"});
        let solo = save(&root).unwrap();
        assert!(solo["catalog"]["models"].as_array().unwrap().iter()
            .filter(|m| m["provider"] == "relay").all(|m| m.get("groupName").is_none()));
    }

    #[test]
    fn merging_existing_providers_is_reversible_and_does_not_share_keys() {
        let (agent, state, _guard) = make_tmp("existing-groups");
        let save = |p: &Value| save_provider_in(&agent, &state, p);
        let base =
            json!({"id":"base","baseUrl":"https://a.invalid","apiKey":"a","models":[{"id":"one"}]});
        let mut other = json!({"id":"other","baseUrl":"https://b.invalid","apiKey":"b","models":[{"id":"two"}]});
        save(&base).unwrap();
        save(&other).unwrap();
        let before = fs::read(agent.join("auth.json")).unwrap();
        other["originalId"] = json!("other");
        other["group"] = json!({"parentId":"base","name":"第二组","inheritHeaders":true});
        assert!(save(&other).is_err());
        other["group"]["inheritHeaders"] = json!(false);
        let linked = save(&other).unwrap();
        assert!(
            linked["catalog"]["models"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["provider"] == "other"
                    && m["providerName"] == "base"
                    && m["groupName"] == "第二组")
        );
        other["group"] = Value::Null;
        let split = save(&other).unwrap();
        assert!(
            split["catalog"]["models"]
                .as_array()
                .unwrap()
                .iter()
                .all(|m| m.get("groupName").is_none())
        );
        assert_eq!(fs::read(agent.join("auth.json")).unwrap(), before);
    }

    #[test]
    fn saves_renames_and_deletes_provider_while_preserving_other_fields() {
        let (agent, state, _guard) = make_tmp("crud");
        fs::write(
            agent.join("settings.json"),
            "\u{feff}{\"defaultProvider\":\"deepseek\",\"defaultModel\":\"deepseek-chat\",\"extensions\":[\"foo\"]}",
        )
        .unwrap();

        let saved = save_provider_in(
            &agent,
            &state,
            &json!({
                "id": "deepseek",
                "baseUrl": "https://api.deepseek.com/v1",
                "api": "openai-completions",
                "apiKey": "sk-test-1234",
                "headers": { "X-Custom": "1" },
                "models": [
                    {
                        "id": "deepseek-chat",
                        "name": "DeepSeek Chat",
                        "reasoning": false,
                        "input": ["text"],
                        "contextWindow": 131072,
                        "maxTokens": 8192,
                        "cost": { "input": 0.27 }
                    }
                ]
            }),
        )
        .unwrap();
        assert_eq!(saved["ok"], json!(true));
        let auth: Value =
            serde_json::from_str(&fs::read_to_string(agent.join("auth.json")).unwrap()).unwrap();
        assert_eq!(auth["deepseek"]["type"], json!("api_key"));
        assert_eq!(auth["deepseek"]["key"], json!("sk-test-1234"));

        // 费用四键必须补全以满足 pi ModelCostSchema
        let models: Value =
            serde_json::from_str(&fs::read_to_string(agent.join("models.json")).unwrap()).unwrap();
        let cost = &models["providers"]["deepseek"]["models"][0]["cost"];
        assert_eq!(cost["input"], json!(0.27));
        assert_eq!(cost["output"], json!(0.0));
        assert_eq!(cost["cacheRead"], json!(0.0));
        assert_eq!(cost["cacheWrite"], json!(0.0));

        // 重命名供应商同步迁移 auth.json 与 settings.json 中的 defaultProvider
        let renamed = save_provider_in(
            &agent,
            &state,
            &json!({
                "id": "deepseek-cn",
                "originalId": "deepseek",
                "baseUrl": "https://api.deepseek.com/v1",
                "api": "openai-completions",
                "apiKey": "sk-test-1234",
                "models": [{ "id": "deepseek-chat", "name": "DeepSeek Chat" }]
            }),
        )
        .unwrap();
        assert_eq!(renamed["providerId"], json!("deepseek-cn"));
        let settings: Value =
            serde_json::from_str(&fs::read_to_string(agent.join("settings.json")).unwrap())
                .unwrap();
        assert_eq!(settings["defaultProvider"], json!("deepseek-cn"));
        assert_eq!(settings["extensions"], json!(["foo"]));

        // 设置默认模型与思考强度时不丢弃未知键
        let updated = set_defaults_in(
            &agent,
            &state,
            &json!({
                "defaultProvider": "deepseek-cn",
                "defaultModel": "deepseek-chat",
                "defaultThinkingLevel": "medium"
            }),
        )
        .unwrap();
        assert_eq!(updated["config"]["defaultThinkingLevel"], json!("medium"));
        let settings_after: Value =
            serde_json::from_str(&fs::read_to_string(agent.join("settings.json")).unwrap())
                .unwrap();
        assert_eq!(settings_after["extensions"], json!(["foo"]));

        // 删除供应商
        let deleted = delete_provider_in(&agent, &state, &json!({ "id": "deepseek-cn" })).unwrap();
        assert_eq!(deleted["config"]["providers"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn preserves_pi_auth_provider_env_on_model_edits() {
        let (agent, state, _guard) = make_tmp("provider-env");
        let auth = json!({
            "azure": {"type":"api_key", "key":"fixture", "env":{"RESOURCE":"test-only"}},
            "amazon-bedrock": {"type":"api_key", "env":{"REGION":"test-only"}}
        });
        fs::write(agent.join("auth.json"), auth.to_string()).unwrap();
        let config = get_in(&agent, &state);
        assert!(!config.to_string().contains("test-only"));
        for provider in config["providers"].as_array().unwrap() {
            assert_eq!(provider["apiKeySource"], "auth");
            save_provider_in(&agent, &state, provider).unwrap();
        }
        let saved: Value =
            serde_json::from_slice(&fs::read(agent.join("auth.json")).unwrap()).unwrap();
        assert_eq!(saved, auth);
    }

    #[test]
    fn preserves_oauth_when_saving_models_without_new_key() {
        let (agent, state, _guard) = make_tmp("oauth");
        fs::write(
            agent.join("auth.json"),
            r#"{"anthropic":{"type":"oauth","access":"tok_abc"}}"#,
        )
        .unwrap();
        save_provider_in(
            &agent,
            &state,
            &json!({
                "id": "anthropic",
                "baseUrl": "https://api.anthropic.com",
                "api": "anthropic-messages",
                "apiKey": "",
                "models": [{ "id": "claude-sonnet-4-5", "name": "Claude Sonnet 4.5", "reasoning": true }]
            }),
        )
        .unwrap();
        let auth: Value =
            serde_json::from_str(&fs::read_to_string(agent.join("auth.json")).unwrap()).unwrap();
        assert_eq!(auth["anthropic"]["type"], json!("oauth"));
        assert_eq!(auth["anthropic"]["access"], json!("tok_abc"));
    }

    #[test]
    fn parses_probe_json_lines() {
        let ok_stdout = r#"{"type":"session_start"}
{"type":"agent_end","messages":[{"role":"user","content":"Reply with OK"},{"role":"assistant","model":"deepseek-chat","stopReason":"stop","content":[{"type":"text","text":"OK"}]}]}"#;
        let (ok, model, snippet, err) = parse_probe_output(ok_stdout, "");
        assert!(ok);
        assert_eq!(model.as_deref(), Some("deepseek-chat"));
        assert_eq!(snippet.as_deref(), Some("OK"));
        assert!(err.is_none());

        let err_stdout = r#"{"type":"agent_end","messages":[{"role":"assistant","model":"deepseek-chat","stopReason":"error","errorMessage":"401 Unauthorized","content":[]}]}"#;
        let (ok2, _, _, err2) = parse_probe_output(err_stdout, "");
        assert!(!ok2);
        assert_eq!(err2.as_deref(), Some("401 Unauthorized"));
    }
}
