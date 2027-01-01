//! ACP 模型倍率补充：从本机 magpie 的 provider 缓存里取每个模型的 credits 倍率，
//! 挂到 configOptions 的模型项上（ACP wire 本身没有价格字段，只有 name/description/_meta）。
//!
//! 数据源只读且可缺省：只有装了 magpie + codebuddy-import 插件才会有
//!   ~/.config/magpie/plugin-providers.json      （插件 provider 定义，含 rate/rateWas/free）
//!   ~/.cache/magpie/providers-state.json        （magpie 运行时缓存，同字段）
//! 文件不存在/损坏一律空表（fail-open）：ACP 模型列表退化为 agent 原样，不报错。

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde_json::{Value, json};

use crate::paths::home_dir;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ModelRate {
    pub(crate) rate: f64,
    pub(crate) was: Option<f64>,
    pub(crate) free: bool,
}

impl ModelRate {
    fn to_json(&self) -> Value {
        if self.free {
            return json!({ "rate": 0, "free": true });
        }
        let mut obj = json!({ "rate": self.rate });
        if let Some(was) = self.was {
            obj["was"] = json!(was);
        }
        obj
    }
}

#[derive(Clone, Default)]
pub(crate) struct RateCatalogue {
    exact: HashMap<String, ModelRate>,
    /// 去掉 provider 前缀后仍唯一的裸模型名；重名记 None，宁可不显示也不猜。
    bare: HashMap<String, Option<ModelRate>>,
}

struct Cached {
    key: String,
    catalogue: RateCatalogue,
}

static CACHE: Mutex<Option<Cached>> = Mutex::new(None);

fn rate_of(model: &Value) -> Option<ModelRate> {
    // free 是插件显式标的「不计积分」；rate=0 但没有 free 的（如 auto 别名）不展示，
    // 否则每个别名都会挂一个没有意义的 0×。
    if model.get("free").and_then(Value::as_bool) == Some(true) {
        return Some(ModelRate {
            rate: 0.0,
            was: None,
            free: true,
        });
    }
    let rate = model
        .get("rate")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value > 0.0)?;
    let was = model
        .get("rateWas")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value > rate);
    Some(ModelRate {
        rate,
        was,
        free: false,
    })
}

fn provider_list(input: &Value) -> &[Value] {
    if let Some(list) = input.as_array() {
        return list;
    }
    let Some(record) = input.as_object() else {
        return &[];
    };
    match record.get("providers") {
        Some(Value::Array(list)) => list,
        Some(Value::Object(nested)) => nested
            .get("providers")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]),
        _ => &[],
    }
}

fn model_entries(models: Option<&Value>) -> Vec<&Value> {
    match models {
        Some(Value::Array(list)) => list.iter().collect(),
        Some(Value::Object(map)) => map.values().collect(),
        _ => Vec::new(),
    }
}

/// 解析 provider 文件（plugin-providers.json 与 providers-state.json 两种形态都吃）：
/// 产出 `providerId/modelId` 精确表，以及「去掉 provider 前缀后仍唯一」的裸模型名表。
pub(crate) fn parse_provider_rates(input: &Value) -> RateCatalogue {
    let mut exact = HashMap::new();
    let mut bare: HashMap<String, Option<ModelRate>> = HashMap::new();
    for provider in provider_list(input) {
        let Some(provider_id) = provider
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
        else {
            continue;
        };
        for model in model_entries(provider.get("models")) {
            let Some(model_id) = model
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
            else {
                continue;
            };
            let Some(rate) = rate_of(model) else {
                continue;
            };
            exact.insert(format!("{provider_id}/{model_id}"), rate.clone());
            match bare.get(model_id) {
                None => {
                    bare.insert(model_id.to_owned(), Some(rate));
                }
                Some(previous) => {
                    if previous.as_ref() != Some(&rate) {
                        bare.insert(model_id.to_owned(), None);
                    }
                }
            }
        }
    }
    RateCatalogue { exact, bare }
}

fn lookup<'a>(value: &str, catalogue: &'a RateCatalogue) -> Option<&'a ModelRate> {
    let raw = value.trim();
    if raw.is_empty() {
        return None;
    }
    let mut candidates: Vec<&str> = vec![raw];
    let stripped = raw.strip_prefix("custom-local:").unwrap_or(raw);
    if stripped != raw {
        candidates.push(stripped);
    }
    for base in [raw, stripped] {
        if let Some(rest) = base.strip_prefix("magpie/") {
            candidates.push(rest);
        }
    }
    for candidate in &candidates {
        if let Some(rate) = catalogue.exact.get(*candidate) {
            return Some(rate);
        }
    }
    if stripped.contains('/') {
        return None;
    }
    catalogue.bare.get(stripped).and_then(|rate| rate.as_ref())
}

fn rate_paths() -> [PathBuf; 2] {
    let home = home_dir();
    [
        home.join(".config")
            .join("magpie")
            .join("plugin-providers.json"),
        home.join(".cache")
            .join("magpie")
            .join("providers-state.json"),
    ]
}

/// 带 mtime+size 缓存的读取器：文件变了才重解析；两条路径都读不到时返回空表。
pub(crate) fn catalogue() -> RateCatalogue {
    for path in rate_paths() {
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let key = format!("{}:{modified}:{}", path.display(), meta.len());
        if let Ok(guard) = CACHE.lock() {
            if let Some(cached) = guard.as_ref() {
                if cached.key == key {
                    return cached.catalogue.clone();
                }
            }
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(input) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let catalogue = parse_provider_rates(&input);
        if let Ok(mut guard) = CACHE.lock() {
            *guard = Some(Cached {
                key,
                catalogue: catalogue.clone(),
            });
        }
        return catalogue;
    }
    RateCatalogue::default()
}

pub(crate) fn rate_json_for(model_id: &str, catalogue: &RateCatalogue) -> Option<Value> {
    lookup(model_id, catalogue).map(ModelRate::to_json)
}

pub(crate) fn rate_for(model_id: &str) -> Option<Value> {
    rate_json_for(model_id, &catalogue())
}

/// 给模型选择项挂 rate（PiDeck 扩展字段，不是 ACP wire 字段）。
/// 只动 category/id 为 model 的选项；其他选项即使值碰巧相同也不标倍率。
pub(crate) fn annotate_option(option: &mut Value, catalogue: &RateCatalogue) {
    let is_model = option.get("category").and_then(Value::as_str) == Some("model")
        || option
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|id| id.eq_ignore_ascii_case("model"));
    if !is_model {
        return;
    }
    let Some(options) = option.get_mut("options").and_then(Value::as_array_mut) else {
        return;
    };
    for item in options {
        let Some(value) = item.get("value").and_then(Value::as_str).map(str::to_owned) else {
            continue;
        };
        if let Some(rate) = lookup(&value, catalogue) {
            item["rate"] = rate.to_json();
        }
    }
}

pub(crate) fn annotate_model_option(option: &mut Value) {
    let catalogue = catalogue();
    annotate_option(option, &catalogue);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn providers() -> Value {
        json!([
            {
                "id": "codebuddy",
                "models": [
                    { "id": "glm-5.3", "name": "GLM-5.3", "rate": 0.69, "rateWas": 0, "free": false },
                    { "id": "hy3", "name": "Hy3", "rate": 0, "rateWas": 0, "free": true },
                    { "id": "auto", "name": "Auto", "rate": 0, "rateWas": 0, "free": false },
                    { "id": "step-5", "name": "Step", "rate": 0.2, "rateWas": 0.5, "free": false }
                ]
            },
            { "id": "other", "models": [{ "id": "glm-5.3", "name": "GLM", "rate": 0.9, "free": false }] }
        ])
    }

    #[test]
    fn parses_rates_and_skips_zero_non_free() {
        let catalogue = parse_provider_rates(&providers());
        assert_eq!(
            catalogue.exact.get("codebuddy/glm-5.3").map(|r| r.rate),
            Some(0.69)
        );
        assert_eq!(
            catalogue.exact.get("codebuddy/step-5").and_then(|r| r.was),
            Some(0.5)
        );
        assert_eq!(
            catalogue.exact.get("codebuddy/hy3").map(ModelRate::to_json),
            Some(json!({ "rate": 0, "free": true }))
        );
        assert!(!catalogue.exact.contains_key("codebuddy/auto"));
    }

    #[test]
    fn bare_lookup_requires_unique_name() {
        let catalogue = parse_provider_rates(&providers());
        assert_eq!(
            lookup("step-5", &catalogue).map(ModelRate::to_json),
            Some(json!({ "rate": 0.2, "was": 0.5 }))
        );
        assert!(catalogue.bare.contains_key("glm-5.3"));
        assert!(catalogue.bare.get("glm-5.3").unwrap().is_none());
        assert!(lookup("glm-5.3", &catalogue).is_none());
    }

    #[test]
    fn exact_provider_paths_and_custom_local_prefix() {
        let catalogue = parse_provider_rates(&providers());
        assert_eq!(
            lookup("codebuddy/glm-5.3", &catalogue).map(|r| r.rate),
            Some(0.69)
        );
        assert_eq!(
            lookup("custom-local:codebuddy/glm-5.3", &catalogue).map(|r| r.rate),
            Some(0.69)
        );
        assert_eq!(
            lookup("magpie/codebuddy/step-5", &catalogue).and_then(|r| r.was),
            Some(0.5)
        );
        assert!(lookup("unknown/step-5", &catalogue).is_none());
    }

    #[test]
    fn annotate_only_touches_model_option_values() {
        let mut options = vec![
            json!({
                "id": "model",
                "category": "model",
                "type": "select",
                "options": [
                    { "value": "codebuddy/glm-5.3", "name": "GLM-5.3" },
                    { "value": "codebuddy/hy3", "name": "Hy3" },
                    { "value": "unknown/model", "name": "Unknown" }
                ]
            }),
            json!({
                "id": "mode",
                "category": "mode",
                "type": "select",
                "options": [{ "value": "codebuddy/glm-5.3", "name": "Same" }]
            }),
        ];
        let catalogue = parse_provider_rates(&providers());
        annotate_option(&mut options[0], &catalogue);
        annotate_option(&mut options[1], &catalogue);
        assert_eq!(options[0]["options"][0]["rate"], json!({ "rate": 0.69 }));
        assert_eq!(
            options[0]["options"][1]["rate"],
            json!({ "rate": 0, "free": true })
        );
        assert!(options[0]["options"][2].get("rate").is_none());
        assert!(options[1]["options"][0].get("rate").is_none());
    }
}
