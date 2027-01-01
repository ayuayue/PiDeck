//! 模型目录与思考档位缓存及后台同步。
//!
//! - `catalog()`：毫秒级读取本地 `~/.pi/agent/{settings,models,auth,models-store}.json` 与 NSH 磁盘缓存，
//!   不拉起任何子进程，供应用启动、未启动会话和新建会话即时筛选模型与思考级别。
//! - `sync()`：在阻塞线程池中异步探测 `pi --mode rpc` 获取权威模型列表与默认配置，
//!   写入 `<state_dir>/nsh-model-catalog.json` 并刷新内存缓存；不触碰会话运行时锁，不影响会话启动速度。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::chat;
use crate::paths::pi_agent_dir;

const CATALOG_FILE: &str = "nsh-model-catalog.json";
pub const THINKING_LEVELS: &[&str] = &["off", "minimal", "low", "medium", "high", "xhigh", "max"];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CachedCatalog {
    #[serde(default)]
    models: Vec<Value>,
    #[serde(default)]
    default_model: Option<Value>,
    #[serde(default)]
    default_thinking_level: Option<String>,
    #[serde(default)]
    synced_at: f64,
    #[serde(default)]
    source: String,
}

static MEMORY_CACHE: OnceLock<Mutex<Option<(PathBuf, CachedCatalog)>>> = OnceLock::new();
static SYNCING: AtomicBool = AtomicBool::new(false);

fn memory_slot() -> &'static Mutex<Option<(PathBuf, CachedCatalog)>> {
    MEMORY_CACHE.get_or_init(|| Mutex::new(None))
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn cache_path(state_dir: &Path) -> PathBuf {
    state_dir.join(CATALOG_FILE)
}

fn read_disk_cache(state_dir: &Path) -> Option<CachedCatalog> {
    let raw = std::fs::read_to_string(cache_path(state_dir)).ok()?;
    serde_json::from_str::<CachedCatalog>(&raw).ok()
}

fn write_disk_cache(state_dir: &Path, cached: &CachedCatalog) {
    if std::fs::create_dir_all(state_dir).is_err() {
        return;
    }
    let path = cache_path(state_dir);
    let tmp = state_dir.join(format!("{CATALOG_FILE}.{}.tmp", std::process::id()));
    if let Ok(raw) = serde_json::to_string_pretty(cached) {
        if std::fs::write(&tmp, raw).is_ok() {
            if path.exists() {
                let _ = std::fs::remove_file(&path);
            }
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

fn read_json_value(path: &Path) -> Option<Value> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice::<Value>(&bytes).ok()
}

pub(crate) fn normalize_local_model(provider: &str, item: &Value) -> Option<Value> {
    let obj = item.as_object()?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if id.is_empty() {
        return None;
    }
    let prov = obj
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(provider);
    if prov.is_empty() {
        return None;
    }
    // 跳过图像/分类等非对话模型
    if let Some(kind) = obj.get("type").and_then(Value::as_str) {
        if kind != "chat" && !kind.is_empty() {
            return None;
        }
    }
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(id);
    let reasoning = obj
        .get("reasoning")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let supports_images = obj
        .get("input")
        .and_then(Value::as_array)
        .map(|inputs| inputs.iter().any(|v| v.as_str() == Some("image")));
    let context_window = obj
        .get("contextWindow")
        .or_else(|| obj.get("context_window"))
        .or_else(|| obj.get("maxContextTokens"))
        .and_then(Value::as_u64)
        .filter(|&n| n > 0);
    Some(json!({
        "provider": prov,
        "id": id,
        "name": name,
        "reasoning": reasoning,
        "supportsImages": supports_images,
        "contextWindow": context_window,
        "maxTokens": obj.get("maxTokens").and_then(Value::as_u64),
        "thinkingLevelMap": obj.get("thinkingLevelMap").filter(|v| v.is_object()),
    }))
}

fn model_key(model: &Value) -> String {
    let p = model
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_lowercase();
    let id = model
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_lowercase();
    format!("{p}|{id}")
}

fn merge_models(primary: Vec<Value>, secondary: Vec<Value>) -> Vec<Value> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for item in primary.into_iter().chain(secondary) {
        let key = model_key(&item);
        if key == "|" {
            continue;
        }
        if seen.insert(key) {
            out.push(item);
        }
    }
    out
}

struct LocalSnapshot {
    groups: crate::model_config::Groups,
    models: Vec<Value>,
    default_provider: String,
    default_model_id: String,
    default_thinking: String,
}

fn read_local_snapshot(agent_dir: &Path) -> LocalSnapshot {
    let settings = read_json_value(&agent_dir.join("settings.json"));
    let default_provider = settings
        .as_ref()
        .and_then(|v| v.get("defaultProvider"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_owned();
    let default_model_id = settings
        .as_ref()
        .and_then(|v| v.get("defaultModel"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_owned();
    let default_thinking = settings
        .as_ref()
        .and_then(|v| v.get("defaultThinkingLevel"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|lvl| THINKING_LEVELS.contains(lvl))
        .unwrap_or("high")
        .to_owned();

    let mut models = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut configured_providers: HashSet<String> = HashSet::new();

    let mut groups = crate::model_config::Groups::default();
    if let Some(models_file) = read_json_value(&agent_dir.join("models.json")) {
        groups =
            crate::model_config::Groups::parse(models_file.get("pideckGroups")).unwrap_or_default();
        if let Some(providers) = models_file.get("providers").and_then(Value::as_object) {
            let mut provider_names: Vec<&String> = providers.keys().collect();
            provider_names.sort();
            for prov_name in provider_names {
                configured_providers.insert(prov_name.to_lowercase());
                if let Some(list) = providers
                    .get(prov_name)
                    .and_then(|p| p.get("models"))
                    .and_then(Value::as_array)
                {
                    for item in list {
                        if let Some(norm) = normalize_local_model(prov_name, item) {
                            let key = model_key(&norm);
                            if seen.insert(key) {
                                models.push(norm);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut auth_providers: HashSet<String> = HashSet::new();
    if let Some(auth_file) = read_json_value(&agent_dir.join("auth.json")) {
        if let Some(map) = auth_file.as_object() {
            for (k, v) in map {
                if !v.is_null() {
                    auth_providers.insert(k.to_lowercase());
                }
            }
        }
    }
    if !default_provider.is_empty() {
        auth_providers.insert(default_provider.to_lowercase());
    }

    if let Some(store_file) = read_json_value(&agent_dir.join("models-store.json")) {
        if let Some(map) = store_file.as_object() {
            let mut names: Vec<&String> = map.keys().collect();
            names.sort();
            for prov_name in names {
                let lower = prov_name.to_lowercase();
                if !auth_providers.contains(&lower) && !configured_providers.contains(&lower) {
                    continue;
                }
                if let Some(list) = map
                    .get(prov_name)
                    .and_then(|p| p.get("models"))
                    .and_then(Value::as_array)
                {
                    for item in list {
                        if let Some(norm) = normalize_local_model(prov_name, item) {
                            let key = model_key(&norm);
                            if seen.insert(key) {
                                models.push(norm);
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(levels) = settings
        .as_ref()
        .and_then(|s| s["modelThinkingLevels"].as_object())
    {
        for model in &mut models {
            let key = format!(
                "{}/{}",
                model["provider"].as_str().unwrap_or_default(),
                model["id"].as_str().unwrap_or_default()
            );
            if let Some(level) = levels
                .get(&key)
                .and_then(Value::as_str)
                .filter(|v| THINKING_LEVELS.contains(v))
            {
                model["defaultThinkingLevel"] = json!(level);
            }
        }
    }
    LocalSnapshot {
        groups,
        models,
        default_provider,
        default_model_id,
        default_thinking,
    }
}

fn resolve_default_model(
    models: &[Value],
    default_provider: &str,
    default_model_id: &str,
    fallback: Option<&Value>,
) -> Option<Value> {
    if !default_model_id.is_empty() {
        let mut candidates = models.iter().filter(|m| {
            let mid = m.get("id").and_then(Value::as_str).unwrap_or_default();
            let mp = m
                .get("provider")
                .and_then(Value::as_str)
                .unwrap_or_default();
            mid == default_model_id && (default_provider.is_empty() || mp == default_provider)
        });
        if let Some(found) = candidates.next() {
            if default_provider.is_empty() && candidates.next().is_some() {
                return None;
            }
            return Some(found.clone());
        }
        if !default_provider.is_empty() {
            return Some(json!({
                "provider": default_provider,
                "id": default_model_id,
                "name": default_model_id,
                "reasoning": true,
            }));
        }
    }
    if let Some(fb) = fallback {
        if fb.is_object() {
            return Some(fb.clone());
        }
    }
    models.first().cloned()
}

fn load_cached(state_dir: &Path) -> Option<CachedCatalog> {
    if let Ok(guard) = memory_slot().lock() {
        if let Some((dir, cached)) = guard.as_ref() {
            if dir == state_dir {
                return Some(cached.clone());
            }
        }
    }
    let disk = read_disk_cache(state_dir)?;
    if let Ok(mut guard) = memory_slot().lock() {
        *guard = Some((state_dir.to_path_buf(), disk.clone()));
    }
    Some(disk)
}

fn store_cached(state_dir: &Path, cached: CachedCatalog) {
    write_disk_cache(state_dir, &cached);
    if let Ok(mut guard) = memory_slot().lock() {
        *guard = Some((state_dir.to_path_buf(), cached));
    }
}

fn build_response(cached: &CachedCatalog, local: &LocalSnapshot, syncing: bool) -> Value {
    // 本地修改的能力和模型偏好不能被上一次探测的旧快照盖住。
    let mut models = merge_models(local.models.clone(), cached.models.clone());
    local.groups.decorate(&mut models);
    let mut default_model = resolve_default_model(
        &models,
        &local.default_provider,
        &local.default_model_id,
        cached.default_model.as_ref(),
    );
    if let Some(default) = default_model.as_mut() {
        local.groups.decorate(std::slice::from_mut(default));
    }
    models.retain(|m| m["groupDisabled"] != true);
    let default_thinking = if THINKING_LEVELS.contains(&local.default_thinking.as_str()) {
        local.default_thinking.clone()
    } else {
        cached
            .default_thinking_level
            .clone()
            .filter(|lvl| THINKING_LEVELS.contains(&lvl.as_str()))
            .unwrap_or_else(|| "high".to_owned())
    };
    json!({
        "models": models,
        "unavailableProviders": local.groups.unavailable(),
        "ambiguousDefault": default_model.is_none() && !local.default_model_id.is_empty() && !models.is_empty(),
        "thinkingLevels": THINKING_LEVELS,
        "defaultModel": default_model,
        "defaultThinkingLevel": default_thinking,
        "syncedAt": cached.synced_at,
        "source": if cached.source.is_empty() { "files" } else { &cached.source },
        "syncing": syncing,
    })
}

/// 快速读取模型目录与思考级别（只读文件/缓存，不启动子进程）。
pub fn catalog_in(agent_dir: &Path, state_dir: &Path) -> Value {
    let local = read_local_snapshot(agent_dir);
    let cached = load_cached(state_dir).unwrap_or_default();
    build_response(&cached, &local, SYNCING.load(Ordering::Relaxed))
}

pub fn catalog(state_dir: &Path) -> Value {
    let agent_dir = pi_agent_dir();
    catalog_in(&agent_dir, state_dir)
}

/// 当模型或供应商配置变更后，按受影响供应商刷新目录缓存并立刻返回最新目录。
pub fn refresh_after_config_change_in(
    agent_dir: &Path,
    state_dir: &Path,
    touched_providers: &[&str],
) -> Value {
    let local = read_local_snapshot(agent_dir);
    let mut cached = load_cached(state_dir).unwrap_or_default();
    if !touched_providers.is_empty() {
        let touched: HashSet<String> = touched_providers
            .iter()
            .map(|s| s.trim().to_lowercase())
            .collect();
        cached.models.retain(|m| {
            let prov = m
                .get("provider")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_lowercase())
                .unwrap_or_default();
            !touched.contains(&prov)
        });
    }
    let merged = merge_models(local.models.clone(), cached.models.clone());
    cached.models = merged;
    cached.default_model = resolve_default_model(
        &cached.models,
        &local.default_provider,
        &local.default_model_id,
        cached.default_model.as_ref(),
    );
    cached.default_thinking_level = Some(local.default_thinking.clone());
    store_cached(state_dir, cached.clone());
    build_response(&cached, &local, SYNCING.load(Ordering::Relaxed))
}

/// 后台探测 pi 获取最新模型列表与思考级别，并落盘缓存。
/// 不会占用会话运行时锁，也不阻塞主界面启动。
pub fn sync(state_dir: &Path) -> Value {
    let agent_dir = pi_agent_dir();
    let local = read_local_snapshot(&agent_dir);
    if SYNCING.swap(true, Ordering::AcqRel) {
        let cached = load_cached(state_dir).unwrap_or_default();
        return build_response(&cached, &local, true);
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            SYNCING.store(false, Ordering::Release);
        }
    }
    let _guard = Guard;

    let probe_disabled = std::env::var("PIDECK_DISABLE_MODEL_PROBE")
        .ok()
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));

    let mut next = load_cached(state_dir).unwrap_or_default();
    let loaded_settings = crate::settings::load(state_dir);
    if !probe_disabled {
        if let Ok(probed) = chat::probe_catalog_for(&loaded_settings) {
            let probed_models = probed
                .get("models")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if !probed_models.is_empty() {
                next.models = probed_models;
                next.source = "pi".to_owned();
            }
            if let Some(dm) = probed.get("defaultModel").filter(|v| v.is_object()) {
                next.default_model = Some(dm.clone());
            }
            if let Some(tl) = probed
                .get("defaultThinkingLevel")
                .and_then(Value::as_str)
                .filter(|lvl| THINKING_LEVELS.contains(lvl))
            {
                next.default_thinking_level = Some(tl.to_owned());
            }
            next.synced_at = now_ms();
            store_cached(state_dir, next.clone());
            return build_response(&next, &local, false);
        }
    }

    // 探测失败或禁用时，用本地文件刷新缓存时间戳与列表，确保始终可用。
    let merged = merge_models(local.models.clone(), next.models.clone());
    next.models = merged;
    if next.source.is_empty() {
        next.source = "files".to_owned();
    }
    next.default_model = resolve_default_model(
        &next.models,
        &local.default_provider,
        &local.default_model_id,
        next.default_model.as_ref(),
    );
    next.default_thinking_level = Some(local.default_thinking.clone());
    next.synced_at = now_ms();
    store_cached(state_dir, next.clone());
    build_response(&next, &local, false)
}

/// 当真实会话引擎打开成功时，把其权威模型列表回填到目录缓存。
pub fn merge_from_open(state_dir: &Path, open_response: &Value) {
    let models = open_response
        .get("models")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if models.is_empty() {
        return;
    }
    let mut cached = load_cached(state_dir).unwrap_or_default();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut merged = Vec::with_capacity(models.len());
    for m in models {
        let key = model_key(&m);
        if key != "|" && !seen.contains_key(&key) {
            seen.insert(key, merged.len());
            merged.push(m);
        }
    }
    cached.models = merged;
    if let Some(dm) = open_response
        .get("state")
        .and_then(|s| s.get("model"))
        .filter(|v| v.is_object())
    {
        cached.default_model = Some(dm.clone());
    }
    if let Some(tl) = open_response
        .get("state")
        .and_then(|s| s.get("thinkingLevel"))
        .and_then(Value::as_str)
        .filter(|lvl| THINKING_LEVELS.contains(lvl))
    {
        cached.default_thinking_level = Some(tl.to_owned());
    }
    cached.synced_at = now_ms();
    cached.source = "pi".to_owned();
    store_cached(state_dir, cached);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_models_and_defaults_from_local_agent_dir() {
        let tmp = std::env::temp_dir().join(format!(
            "pideck-catalog-test-{}-{}",
            std::process::id(),
            now_ms() as u64
        ));
        let agent = tmp.join("agent");
        let state = tmp.join("state");
        fs::create_dir_all(&agent).unwrap();
        fs::create_dir_all(&state).unwrap();
        fs::write(
            agent.join("settings.json"),
            r#"{"defaultProvider":"demo","defaultModel":"demo-pro","defaultThinkingLevel":"xhigh"}"#,
        )
        .unwrap();
        fs::write(
            agent.join("models.json"),
            r#"{"providers":{"demo":{"models":[{"id":"demo-pro","name":"Demo Pro","reasoning":true,"input":["text","image"]},{"id":"demo-img","type":"image"}]}}}"#,
        )
        .unwrap();
        let snap = read_local_snapshot(&agent);
        assert_eq!(snap.models.len(), 1);
        assert_eq!(snap.models[0]["id"], json!("demo-pro"));
        assert_eq!(snap.models[0]["supportsImages"], json!(true));
        assert_eq!(snap.default_thinking, "xhigh");
        let resp = build_response(&CachedCatalog::default(), &snap, false);
        assert_eq!(resp["defaultModel"]["id"], json!("demo-pro"));
        assert_eq!(resp["defaultThinkingLevel"], json!("xhigh"));
        assert_eq!(resp["thinkingLevels"].as_array().unwrap().len(), 7);
        let _ = fs::remove_dir_all(&tmp);
    }
}
