//! TokenDance 的 pi 配置。仅显式安装会更换凭据，同步只补缺失的模型和供应商字段。
#[path = "auth.rs"]
mod auth;

use crate::model_config::{MAX_MODEL_ID_LEN, looks_like_env_var};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{ErrorKind, Write},
    path::Path,
};

const PROVIDER: &str = "tokendance";
const BASE: &str = "https://tokendance.space/gateway/v1";
const APP_URL: &str = "https://pideck.caoayu.top/";
const EXCHANGE: &str = "https://tokendance.space/portal/api/v1/auth/keys";
const BALANCE: &str = "https://tokendance.space/portal/api/v1/user/balance";
const CONFIG: &str = "pi 模型或认证配置无效，请先在模型设置中检查";
const ENDPOINT: &str = "TokenDance 端点与官方网关不符，请先检查模型设置";
const KEY: &str = "请配置有效的 TokenDance API Key，不支持命令型凭据";
const SAVE: &str = "无法保存 TokenDance 配置，请检查文件权限";
const CATALOG: &str = "无法获取 TokenDance 模型目录，请稍后重试";

fn read(path: &Path) -> Result<Value, String> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(json!({})),
        Err(_) => return Err(CONFIG.into()),
    };
    serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}'))
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| CONFIG.into())
}

// 临时文件也含密钥。不得先删原件；替换前复查快照，避免覆盖授权期间的手工编辑。
fn save(path: &Path, before: &Value, after: &Value) -> Result<(), String> {
    if before == after {
        return Ok(());
    }
    let dir = path.parent().ok_or(SAVE)?;
    fs::create_dir_all(dir).map_err(|_| SAVE)?;
    let tmp = dir.join(format!(".pideck-{}.tmp", super::nonce()?));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&tmp).map_err(|_| SAVE)?;
    let result = (|| {
        serde_json::to_writer_pretty(&mut file, after).map_err(|_| SAVE)?;
        file.write_all(b"\n")
            .and_then(|_| file.sync_all())
            .map_err(|_| SAVE)?;
        drop(file);
        if &read(path)? != before {
            return Err("配置已变更，请刷新后重试".into());
        }
        fs::rename(&tmp, path).map_err(|_| SAVE.to_owned())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

pub(crate) fn official_gateway(url: &str) -> bool {
    url.strip_suffix('/').unwrap_or(url) == BASE
}

fn official(url: &Value) -> bool {
    url.as_str().is_some_and(official_gateway)
}

fn config(dir: &Path) -> Result<(Value, Value), String> {
    let models = read(&dir.join("models.json"))?;
    let auth = read(&dir.join("auth.json"))?;
    if models.get("providers").is_some_and(|v| !v.is_object()) {
        return Err(CONFIG.into());
    }
    for map in [&models["providers"], &auth]
        .into_iter()
        .filter_map(Value::as_object)
    {
        if map
            .keys()
            .any(|k| k != PROVIDER && k.eq_ignore_ascii_case(PROVIDER))
        {
            return Err(CONFIG.into());
        }
    }
    if let Some(p) = models["providers"].get(PROVIDER) {
        if !p.is_object()
            || p.get("headers").is_some_and(|v| !v.is_object())
            || p.get("models").is_some_and(|v| !v.is_array())
            || p.get("oauth").is_some()
        {
            return Err(CONFIG.into());
        }
        if !official(&p["baseUrl"])
            || p["models"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|m| m.get("baseUrl").is_some_and(|url| !official(url)))
        {
            return Err(ENDPOINT.into());
        }
    }
    if auth.get(PROVIDER).is_some_and(|v| v["type"] != "api_key") {
        return Err("请先在模型设置中检查已有的 TokenDance 认证方式".into());
    }
    Ok((models, auth))
}

fn literal(raw: &str) -> Result<&str, String> {
    let key = raw.trim();
    if key.is_empty()
        || key.len() > 4096
        || key.starts_with('!')
        || key.contains('$')
        || !key.bytes().all(|c| c.is_ascii_graphic())
    {
        return Err(KEY.into());
    }
    Ok(key)
}

pub(super) fn api_key(agent_dir: &Path) -> Result<String, String> {
    let (models, auth) = config(agent_dir)?;
    let p = &models["providers"][PROVIDER];
    if !official(&p["baseUrl"]) {
        return Err(ENDPOINT.into());
    }
    // pi 的已存凭据优先于 models.json；不能因命令、OAuth 或缺失变量退到另一账户。
    let credential = auth.get(PROVIDER);
    let raw = credential
        .map_or(&p["apiKey"], |a| &a["key"])
        .as_str()
        .ok_or(KEY)?
        .trim();
    let env = raw
        .strip_prefix('$')
        .map(|s| {
            s.strip_prefix('{')
                .and_then(|v| v.strip_suffix('}'))
                .unwrap_or(s)
        })
        .or_else(|| (credential.is_none() && looks_like_env_var(raw)).then_some(raw));
    if let Some(name) = env {
        if name.is_empty() || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
            return Err(KEY.into());
        }
        let value = auth[PROVIDER]["env"][name]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| std::env::var(name).ok())
            .ok_or(KEY)?;
        return literal(&value).map(str::to_owned);
    }
    literal(raw).map(str::to_owned)
}

fn capabilities(m: &Value, row: &mut Value) {
    let limit = |keys: &[&str], min, max| {
        keys.iter().find_map(|&k| {
            m[k].as_u64()
                .or_else(|| m[k].as_str()?.trim().parse().ok())
                .filter(|n| (min..=max).contains(n))
        })
    };
    let context = limit(
        &["context_length", "context_window", "contextWindow"],
        512,
        10_000_000,
    );
    if let Some(n) = context {
        row["contextWindow"] = json!(n);
    }
    if let Some(n) = limit(
        &[
            "max_output_tokens",
            "max_completion_tokens",
            "max_tokens",
            "maxTokens",
        ],
        64,
        2_000_000,
    )
    .filter(|n| context.is_none_or(|c| *n <= c))
    {
        row["maxTokens"] = json!(n);
    }

    let modalities = [
        &m["input"],
        &m["input_modalities"],
        &m["architecture"]["input_modalities"],
    ]
    .into_iter()
    .find_map(Value::as_array);
    if let Some(inputs) = modalities {
        let valid: Vec<_> = ["text", "image"]
            .into_iter()
            .filter(|kind| inputs.iter().any(|v| v.as_str() == Some(*kind)))
            .collect();
        if !valid.is_empty() {
            row["input"] = json!(valid);
        }
    }
    let mapping = m
        .get("thinkingLevelMap")
        .or_else(|| m.get("thinking_level_map"))
        .and_then(Value::as_object);
    let mut levels = serde_json::Map::new();
    for (key, value) in mapping.into_iter().flatten() {
        if crate::catalog::THINKING_LEVELS.contains(&key.as_str())
            && (value.is_string() || value.is_null())
        {
            levels.insert(key.clone(), value.clone());
        }
    }
    let reasoning = m["reasoning"]
        .as_bool()
        .or_else(|| m["supports_reasoning"].as_bool())
        .or_else(|| {
            (!levels.is_empty()
                || m["supported_parameters"].as_array().is_some_and(|params| {
                    params
                        .iter()
                        .any(|p| matches!(p.as_str(), Some("reasoning" | "reasoning_effort")))
                }))
            .then_some(true)
        });
    if let Some(enabled) = reasoning {
        row["reasoning"] = json!(enabled);
        if enabled && !levels.is_empty() {
            row["thinkingLevelMap"] = Value::Object(levels);
        }
    }
}

fn catalog(response: &Value) -> Result<Vec<Value>, String> {
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
    for m in response["data"].as_array().ok_or(CATALOG)? {
        let Some(id) = m["id"].as_str().map(str::trim) else {
            continue;
        };
        if id.is_empty()
            || id.len() > MAX_MODEL_ID_LEN
            || id.chars().any(char::is_control)
            || !seen.insert(id)
        {
            continue;
        }
        let mut row = json!({"id":id});
        if let Some(name) = m["name"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            row["name"] = json!(name);
        }
        capabilities(m, &mut row);
        rows.push(row);
    }
    if rows.is_empty() {
        return Err(CATALOG.into());
    }
    rows.sort_by_cached_key(|row| {
        let id = row["id"].as_str().unwrap_or_default();
        (
            row["name"].as_str().unwrap_or(id).to_lowercase(),
            id.to_owned(),
        )
    });
    Ok(rows)
}

fn fill_missing(local: &mut Value, source: &Value) {
    if local["type"].as_str().is_some_and(|kind| kind != "chat") {
        return;
    }
    if local["reasoning"].is_null() {
        if local["thinkingLevelMap"].is_object() {
            local["reasoning"] = json!(true);
        } else if source["reasoning"].is_boolean() {
            local["reasoning"] = source["reasoning"].clone();
        }
    }
    if local["reasoning"] == true
        && local["thinkingLevelMap"].is_null()
        && source["thinkingLevelMap"].is_object()
    {
        local["thinkingLevelMap"] = source["thinkingLevelMap"].clone();
    }
    if (local["input"].is_null() || local["input"].as_array().is_some_and(Vec::is_empty))
        && source["input"].is_array()
    {
        local["input"] = source["input"].clone();
    }
    let context = local["contextWindow"]
        .as_u64()
        .or_else(|| local["context_window"].as_u64());
    let output = local["maxTokens"]
        .as_u64()
        .or_else(|| local["max_tokens"].as_u64());
    if context.is_none()
        && let Some(n) = source["contextWindow"].as_u64()
        && output.is_none_or(|o| o <= n)
    {
        local["contextWindow"] = json!(n);
    }
    if output.is_none()
        && let Some(n) = source["maxTokens"].as_u64()
        && context
            .or_else(|| local["contextWindow"].as_u64())
            .is_none_or(|c| n <= c)
    {
        local["maxTokens"] = json!(n);
    }
}

fn model_key(m: &Value) -> String {
    m["id"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase()
}

// 只使用同 ID 一致的能力；不传递本地参考项的价格、凭据或请求配置。
fn complete_catalog(rows: &mut [Value], models: &Value, store: &Value) {
    let mut refs: HashMap<_, _> = rows.iter().map(|row| (model_key(row), json!({}))).collect();
    for providers in [&models["providers"], store] {
        for (provider, entry) in providers.as_object().into_iter().flatten() {
            if provider == PROVIDER {
                continue;
            }
            for m in entry["models"].as_array().into_iter().flatten() {
                if m["type"].as_str().is_some_and(|kind| kind != "chat") {
                    continue;
                }
                let Some(known) = refs.get_mut(&model_key(m)) else {
                    continue;
                };
                let mut reference = json!({});
                capabilities(m, &mut reference);
                for (key, value) in reference.as_object().into_iter().flatten() {
                    match known.get(key) {
                        None => known[key] = value.clone(),
                        Some(old) if old != value => known[key] = Value::Null,
                        _ => {}
                    }
                }
            }
        }
    }
    for row in rows {
        let key = model_key(row);
        if !key.is_empty() {
            fill_missing(row, &refs[&key]);
        }
    }
}

fn merge(models: &mut Value, rows: Vec<Value>) -> Result<(), String> {
    let p = &mut models["providers"][PROVIDER];
    if p.is_null() {
        *p = json!({"baseUrl":BASE});
    }
    let fields = p.as_object_mut().ok_or(CONFIG)?;
    fields.entry("api").or_insert(json!("openai-completions"));
    let headers = fields
        .entry("headers")
        .or_insert(json!({}))
        .as_object_mut()
        .ok_or(CONFIG)?;
    if !headers.keys().any(|k| k.eq_ignore_ascii_case("X-App-URL")) {
        headers.insert("X-App-URL".into(), json!(APP_URL));
    }
    let list = fields
        .entry("models")
        .or_insert(json!([]))
        .as_array_mut()
        .ok_or(CONFIG)?;
    let positions: HashMap<_, _> = list
        .iter()
        .enumerate()
        .filter_map(|(i, m)| Some((m["id"].as_str()?.trim().to_owned(), i)))
        .collect();
    for row in rows {
        let Some(&index) = positions.get(row["id"].as_str().unwrap_or_default()) else {
            list.push(row);
            continue;
        };
        fill_missing(&mut list[index], &row);
    }
    Ok(())
}

fn balance(body: &Value) -> Result<Value, String> {
    let raw = &body["balance"]["balance"];
    let micro = raw
        .as_f64()
        .or_else(|| raw.as_str()?.parse().ok())
        .filter(|v| v.is_finite())
        .ok_or("TokenDance 余额数据无效")?;
    Ok(json!({"balance":micro / 1_000_000.0}))
}

pub(super) fn handle(action: &str, input: &Value, agent_dir: &Path) -> Result<Value, String> {
    run(action, input, agent_dir, super::request)
}

fn run(
    action: &str,
    input: &Value,
    dir: &Path,
    request: impl Fn(&str, Option<&str>, Option<&Value>) -> Result<Value, String>,
) -> Result<Value, String> {
    let flow = input["flow"].as_str().unwrap_or_default();
    let code = input["code"].as_str().unwrap_or_default().trim();
    let supplied = match action {
        "start" => return auth::start(input["manual"].as_bool().unwrap_or(false), super::open),
        "cancel" => {
            auth::cancel(flow)?;
            return Ok(json!({}));
        }
        "balance" => {
            let key = api_key(dir)?;
            return balance(
                &request(BALANCE, Some(&key), None).map_err(|_| "无法查询 TokenDance 余额")?,
            );
        }
        "finish" => {
            if !auth::ready(flow, code)? {
                return Ok(json!({"pending":true}));
            }
            None
        }
        "install" => Some(literal(input["apiKey"].as_str().ok_or(KEY)?)?),
        "sync" => None,
        _ => return Err("不支持的 TokenDance 操作".into()),
    };
    let before = config(dir)?;
    let mut rows = catalog(&request(&format!("{BASE}/models"), None, None).map_err(|_| CATALOG)?)?;
    let store = read(&dir.join("models-store.json")).unwrap_or_default();
    complete_catalog(&mut rows, &before.0, &store);
    let count = rows.len();
    let (mut next, mut next_auth) = before.clone();
    merge(&mut next, rows)?;
    // 公开目录失败时不消费一次性 code，用户仍可用同一 flow 重试。
    let exchanged;
    let key = if action == "finish" {
        if config(dir)? != before {
            return Err("配置已变更，请刷新后重试".into());
        }
        let body = auth::take(flow, code)?;
        exchanged =
            request(EXCHANGE, None, Some(&body)).map_err(|_| "授权码交换失败，请重新授权")?;
        Some(literal(exchanged["key"].as_str().ok_or(KEY)?)?)
    } else {
        supplied
    };
    if let Some(key) = key {
        if let Some(entry) = next_auth.get_mut(PROVIDER) {
            entry["key"] = json!(key);
        } else {
            // 模型设置会明文显示环境变量名，不能将形似变量名的输入作为内联密钥保存。
            if looks_like_env_var(key) {
                return Err(KEY.into());
            }
            next["providers"][PROVIDER]["apiKey"] = json!(key);
        }
    }
    static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITE.lock().map_err(|_| SAVE)?;
    if config(dir)? != before {
        return Err("配置已变更，请刷新后重试".into());
    }
    save(&dir.join("models.json"), &before.0, &next)?;
    if before.1 != next_auth {
        if read(&dir.join("models.json"))? != next {
            return Err("配置已变更，请刷新后重试".into());
        }
        save(&dir.join("auth.json"), &before.1, &next_auth)?;
    }
    Ok(json!({"count":count}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, path::PathBuf};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let dir =
                std::env::temp_dir().join(format!("pideck-td-{}", super::super::nonce().unwrap()));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
        fn put(&self, file: &str, body: Value) {
            fs::write(self.0.join(file), body.to_string()).unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn directory(url: &str, key: Option<&str>, body: Option<&Value>) -> Result<Value, String> {
        assert_eq!(url, format!("{BASE}/models"));
        assert!(key.is_none() && body.is_none());
        Ok(
            json!({"data":[null, {"id":" "}, {"id":"b","context_length":0}, {"id":"b"},
            {"id":"a","name":" Alpha ","context_length":64000,"headers":{"X":"ignored"},"baseUrl":"ignored"}]}),
        )
    }

    #[test]
    fn manual_finish_waits_for_valid_catalog_then_exchanges_once() {
        let dir = Fixture::new();
        let mut input = auth::start(true, |_| Ok(())).unwrap();
        let wait = run("finish", &input, &dir.0, |_, _, _| panic!()).unwrap();
        assert_eq!(wait, json!({"pending":true}));
        input["code"] = json!("sample-code");
        assert!(
            run("finish", &input, &dir.0, |_, _, body| {
                assert!(body.is_none());
                Ok(json!({"data":[]}))
            })
            .is_err()
        );
        assert!(!dir.0.join("models.json").exists());
        let fetched = Cell::new(false);
        let result = run("finish", &input, &dir.0, |url, key, body| {
            if url != EXCHANGE {
                fetched.set(true);
                return directory(url, key, body);
            }
            assert!(fetched.get() && key.is_none());
            let body = body.unwrap();
            assert_eq!(body["code"], "sample-code");
            assert_eq!(body["code_challenge_method"], "S256");
            assert_eq!(body["code_verifier"].as_str().unwrap().len(), 43);
            Ok(json!({"key":"sample-key"}))
        })
        .unwrap();
        assert_eq!(result, json!({"count":2}));
        assert!(run("finish", &input, &dir.0, |_, _, _| panic!()).is_err());
        let models = read(&dir.0.join("models.json")).unwrap();
        let p = &models["providers"][PROVIDER];
        assert_eq!(p["headers"]["X-App-URL"], APP_URL);
        assert_eq!(p["api"], "openai-completions");
        assert_eq!(
            p["models"],
            json!([{"id":"a","name":"Alpha","contextWindow":64000},{"id":"b"}])
        );
        assert_eq!(api_key(&dir.0).unwrap(), "sample-key");
        assert!(!dir.0.join("auth.json").exists());
    }

    #[test]
    fn sync_fills_missing_capabilities_without_overriding_user_choices() {
        let dir = Fixture::new();
        dir.put(
            "models.json",
            json!({"providers":{"tokendance":{"baseUrl":BASE,
            "models":[{"id":"a","reasoning":false,"input":["text"],"contextWindow":32000},
                      {"id":"b","name":"mine"}]}}}),
        );
        let response = json!({"data":[
            {"id":"a","reasoning":true,"input":["text","image"],"context_length":64000,
                "max_output_tokens":48000,"thinking_level_map":{"high":"deep"}},
            {"id":"b","name":"remote","architecture":{"input_modalities":["text","image","audio"]},
                "thinking_level_map":{"high":"deep","medium":null,"invalid":true},
                "context_length":128000,"max_output_tokens":8192,"headers":{"ignored":"yes"}},
            {"id":"c","input":["text"],"reasoning":false,"max_tokens":-1}
        ]});
        for _ in 0..2 {
            run("sync", &json!({}), &dir.0, |_, _, _| Ok(response.clone())).unwrap();
            let saved = read(&dir.0.join("models.json")).unwrap();
            assert_eq!(
                saved["providers"][PROVIDER]["models"],
                json!([
                    {"id":"a","reasoning":false,"input":["text"],"contextWindow":32000},
                    {"id":"b","name":"mine","reasoning":true,"input":["text","image"],
                        "thinkingLevelMap":{"high":"deep","medium":null},"contextWindow":128000,"maxTokens":8192},
                    {"id":"c","input":["text"],"reasoning":false}
                ])
            );
        }
    }

    #[test]
    fn large_sync_uses_one_request_and_only_agreed_capabilities() {
        let dir = Fixture::new();
        dir.put(
            "models-store.json",
            json!({"vendor":{"models":[
                {"id":"m0","reasoning":true,"input":["text","image"],"contextWindow":128000,
                    "maxTokens":8192,"cost":{"input":1},"headers":{"X":"ignore"}},
                {"id":"m1-1214","reasoning":true}
            ]}}),
        );
        dir.put(
            "models.json",
            json!({"providers":{"relay":{"models":[
                {"id":"vendor/m0","contextWindow":64000,"maxTokens":8192}
            ]}}}),
        );
        let calls = Cell::new(0);
        let result = run("sync", &json!({}), &dir.0, |_, _, _| {
            calls.set(calls.get() + 1);
            let data: Vec<_> = (0..1000)
                .map(|i| json!({"id":format!("td/m{i}")}))
                .collect();
            Ok(json!({"data": data}))
        })
        .unwrap();
        assert_eq!(calls.get(), 1);
        assert_eq!(result["count"], 1000);
        let saved = read(&dir.0.join("models.json")).unwrap();
        let rows = &saved["providers"][PROVIDER]["models"];
        assert_eq!(
            rows[0],
            json!({"id":"td/m0","reasoning":true,
            "input":["text","image"],"maxTokens":8192})
        );
        assert_eq!(rows[1], json!({"id":"td/m1"}));
    }

    #[test]
    fn sync_is_additive_and_install_updates_only_active_key() {
        let dir = Fixture::new();
        let p = json!({"api":"openai-responses", "baseUrl":format!("{BASE}/"), "apiKey":"shadow",
            "headers":{"x-app-url":"custom","other":"keep"}, "compat":{"x":1},
            "models":[{"id":"a","name":"mine","extra":1},{"id":"local"}]});
        dir.put(
            "models.json",
            json!({"providers":{"tokendance":p,"other":{}},"keep":true}),
        );
        dir.put("auth.json", json!({"tokendance":{"type":"api_key","key":"${TEST_TOKEN}","env":{"TEST_TOKEN":"active"}}}));
        dir.put("settings.json", json!({"defaultProvider":"other"}));
        let settings = fs::read(dir.0.join("settings.json")).unwrap();
        assert_eq!(api_key(&dir.0).unwrap(), "active");
        for _ in 0..2 {
            run("sync", &json!({}), &dir.0, directory).unwrap();
        }
        assert_eq!(api_key(&dir.0).unwrap(), "active");
        let result = run("install", &json!({"apiKey":" new-key "}), &dir.0, directory).unwrap();
        assert_eq!(result, json!({"count":2}));
        let (models, auth) = config(&dir.0).unwrap();
        let mut expected = p;
        expected["models"][0]["contextWindow"] = json!(64000);
        expected["models"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"b"}));
        assert_eq!(
            models,
            json!({"providers":{"tokendance":expected,"other":{}},"keep":true})
        );
        assert_eq!(auth[PROVIDER]["env"]["TEST_TOKEN"], "active");
        assert_eq!(api_key(&dir.0).unwrap(), "new-key");
        assert_eq!(settings, fs::read(dir.0.join("settings.json")).unwrap());
        let balance = run("balance", &json!({}), &dir.0, |url, key, body| {
            assert_eq!(url, BALANCE);
            assert_eq!(key, Some("new-key"));
            assert!(body.is_none());
            Ok(json!({"balance":{"balance":"1250000"}}))
        })
        .unwrap();
        assert_eq!(balance, json!({"balance":1.25}));
        let err = run("balance", &json!({}), &dir.0, |_, _, _| {
            Err("new-key".into())
        })
        .unwrap_err();
        assert!(!err.contains("new-key"));
    }

    #[test]
    fn catalog_fetch_does_not_overwrite_concurrent_edits() {
        let dir = Fixture::new();
        let updated = json!({"providers":{"other":{"api":"custom"}}});
        let result = run(
            "install",
            &json!({"apiKey":"sample"}),
            &dir.0,
            |url, key, body| {
                dir.put("models.json", updated.clone());
                directory(url, key, body)
            },
        );
        assert!(result.is_err());
        assert_eq!(read(&dir.0.join("models.json")).unwrap(), updated);
    }

    #[test]
    fn refuses_nonofficial_endpoints_commands_and_broken_config() {
        let dir = Fixture::new();
        for provider in [
            json!({"baseUrl":"https://tokendance.space.invalid/gateway/v1"}),
            json!({"baseUrl":BASE,"models":[{"id":"a","baseUrl":"https://other.invalid/"}]}),
        ] {
            dir.put("models.json", json!({"providers":{"tokendance":provider}}));
            assert!(api_key(&dir.0).is_err());
            assert!(
                run(
                    "install",
                    &json!({"apiKey":"sample"}),
                    &dir.0,
                    |_, _, _| panic!()
                )
                .is_err()
            );
        }
        dir.put(
            "models.json",
            json!({"providers":{"tokendance":{"baseUrl":BASE,"apiKey":"shadow"}}}),
        );
        for auth in [
            json!({"type":"oauth"}),
            json!({"type":"api_key","key":"!command"}),
        ] {
            dir.put("auth.json", json!({"tokendance":auth}));
            assert!(api_key(&dir.0).is_err());
        }
        assert!(
            run(
                "install",
                &json!({"apiKey":" !command"}),
                &dir.0,
                |_, _, _| panic!()
            )
            .is_err()
        );
        let path = dir.0.join("models.json");
        fs::write(&path, "not-json").unwrap();
        assert!(run("sync", &json!({}), &dir.0, |_, _, _| panic!()).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "not-json");
    }
}
