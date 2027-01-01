use super::*;
use std::hash::{Hash, Hasher};

static CACHE_WRITE: Mutex<()> = Mutex::new(());

fn cache_path(state_dir: &Path, tool: &AcpToolConfig) -> PathBuf {
    let name: String = tool.id.bytes().map(|byte| format!("{byte:02x}")).collect();
    state_dir
        .join("acp-capabilities")
        .join(format!("{name}.json"))
}

fn fingerprint(tool: &AcpToolConfig) -> String {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    (
        &tool.command,
        &tool.args,
        &tool.protocol,
        &tool.env,
        tool.created_at.to_bits(),
    )
        .hash(&mut hash);
    format!("{:016x}", hash.finish())
}

fn checked_tool(state_dir: &Path, id: &str, revision: &str) -> Result<AcpToolConfig, String> {
    let settings = settings::load_acp(state_dir);
    if !settings.acp_enabled {
        return Err("ACP 已关闭".into());
    }
    let tool = settings.acp_tools.into_iter().find(|t| t.id == id).ok_or("ACP 工具不存在")?;
    if !tool.enabled || !settings::supports_chat_protocol(&tool.protocol) || fingerprint(&tool) != revision {
        return Err("ACP 工具已停用、不受支持或配置已变更".into());
    }
    Ok(tool)
}

fn probe(state_dir: &Path, tool: &AcpToolConfig, cwd: &Path) -> Result<Value, String> {
    let mut proc = DiscoveryProc::spawn(tool, cwd, state_dir)?;
    let deadline = Instant::now() + DISCOVERY_REQUEST_TIMEOUT;
    let result = (|| {
        if codex::is_codex(tool) {
            return codex::preview_setup(&mut proc, deadline);
        }
        let init = proc.request("initialize", initialize_params(tool), DISCOVERY_REQUEST_TIMEOUT)?;
        if init["protocolVersion"] != ACP_PROTOCOL_VERSION {
            return Err("不支持的 ACP 协议版本".into());
        }
        let setup = proc.request(
            "session/new", json!({"cwd":cwd,"mcpServers":[]}),
            deadline.saturating_duration_since(Instant::now()),
        )?;
        if setup["sessionId"].as_str().is_none_or(|id| id.trim().is_empty()) {
            return Err("ACP session/new 未返回 sessionId".into());
        }
        Ok(setup)
    })();
    proc.stop();
    result
}

pub(crate) fn refresh(state_dir: &Path, id: &str, revision: &str) -> Result<Value, String> {
    let tool = checked_tool(state_dir, id, revision)?;
    let path = cache_path(state_dir, &tool);
    let before = std::fs::read(&path).ok();
    let nonce = getrandom::u64().map_err(|e| e.to_string())?;
    let cwd = std::env::temp_dir().join(format!("pideck-acp-probe-{nonce:x}"));
    std::fs::create_dir(&cwd).map_err(|e| e.to_string())?;
    let result = probe(state_dir, &tool, &cwd);
    let _ = std::fs::remove_dir_all(&cwd);
    let setup = result?;
    let mut shared = AcpShared::new();
    shared.tool_name = tool.name.clone();
    apply_setup_state(&mut shared, &setup);
    if shared.models.is_empty() {
        return Err("ACP 工具未返回可用模型".into());
    }
    // 归一化后的当前值可能只是首项回退；仅采信工具显式返回的默认值。
    let default = setup["configOptions"].as_array().into_iter().flatten()
        .find(|opt| is_model_option(opt))
        .and_then(|opt| opt["currentValue"].as_str())
        .or_else(|| setup["models"]["currentModelId"].as_str())
        .or_else(|| setup["models"]["currentModel"].as_str())
        .map(str::trim)
        .filter(|id| shared.models.iter().any(|m| m["id"] == *id));
    let _write = CACHE_WRITE.lock().unwrap();
    let tool = checked_tool(state_dir, id, revision)?;
    if std::fs::read(&path).ok() != before {
        return Err("ACP 模型缓存已更新".into());
    }
    save(&path, revision, &shared, default)?;
    Ok(for_tool(state_dir, &tool))
}

pub(super) fn remember(engine: &AcpEngine, shared: &AcpShared) {
    let _write = CACHE_WRITE.lock().unwrap();
    let path = cache_path(&engine.state_dir, &engine.tool);
    let revision = fingerprint(&engine.tool);
    let cached = load_archive_meta(&path.to_string_lossy()).unwrap_or_default();
    let same = cached["fingerprint"] == revision;
    if !same && !cached.is_null() && checked_tool(&engine.state_dir, &engine.tool.id, &revision).is_err() {
        return;
    }
    if same && shared.models.is_empty() && cached["models"].as_array().is_some_and(|m| !m.is_empty()) {
        return;
    }
    let default = cached["defaultModelId"].as_str().filter(|_| same);
    let _ = save(&path, &revision, shared, default);
}

fn save(path: &Path, revision: &str, shared: &AcpShared, default: Option<&str>) -> Result<(), String> {
    // 缓存可选目录，不把某个会话的当前值或锁定状态带进下一条会话。
    let config: Vec<Value> = shared
        .config_options
        .iter()
        .filter(|opt| opt["type"] == "select")
        .map(|opt| {
            let mut opt = opt.clone();
            opt["currentValue"] = json!("");
            opt.as_object_mut().unwrap().remove("lockedReason");
            if let Some(choices) = opt["options"].as_array_mut() {
                choices.insert(0, json!({"value":"", "name":"默认"}));
            }
            opt
        })
        .collect();
    let payload = json!({"fingerprint":revision, "models":shared.models, "configOptions":config, "defaultModelId":default.unwrap_or_default()});
    let bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    if std::fs::read(path).ok().as_deref() == Some(bytes.as_slice()) {
        return Ok(());
    }
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, path)).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

pub(crate) fn for_tool(state_dir: &Path, tool: &AcpToolConfig) -> Value {
    let mut preview = load_archive_meta(&cache_path(state_dir, tool).to_string_lossy())
        .filter(|cached| {
            cached["fingerprint"] == fingerprint(tool)
                && cached["models"].is_array()
                && cached["configOptions"].is_array()
        })
        .unwrap_or_else(|| json!({"models":[], "configOptions":[]}));
    preview.as_object_mut().unwrap().remove("fingerprint");
    preview["revision"] = json!(fingerprint(tool));
    if !preview["defaultModelId"].is_string() {
        preview["defaultModelId"] = json!("");
    }
    for model in preview["models"].as_array_mut().unwrap() {
        if let Some(model) = model.as_object_mut() {
            model.insert("provider".into(), json!(tool.name));
        }
    }
    let profile = if tool.protocol == "codex-app-server" {
        &[
            ("read-only", "read-only"),
            ("ask", "ask"),
            ("bypass", "bypass"),
        ][..]
    } else {
        permission_profile(tool)
    };
    if !profile.is_empty() {
        let current = profile
            .iter()
            .find(|(level, _)| *level == tool.permission_level)
            .or_else(|| profile.iter().find(|(level, _)| *level == "ask"));
        let options = preview["configOptions"].as_array_mut().unwrap();
        options.retain(|opt| !is_permission_mode(opt));
        options.insert(0, json!({
            "id":"mode", "name":"审批策略", "category":"mode", "type":"select",
            "currentValue":current.map(|(_, value)| *value).unwrap_or_default(),
            "options":profile.iter().map(|(level, value)| json!({"value":value, "name":level})).collect::<Vec<_>>(),
        }));
    }
    preview
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fake(protocol: &str) -> (PathBuf, AcpToolConfig) {
        let dir = std::env::temp_dir().join(format!("acp-test-{}", getrandom::u64().unwrap()));
        fs::create_dir(&dir).unwrap();
        let script = dir.join("fake.cjs");
        fs::write(&script, r#"
const fs = require('fs');
if (fs.readdirSync('.').length) process.exit(1);
let ready = false;
require('readline').createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params} = JSON.parse(line);
  const reply = result => console.log(JSON.stringify({id,result}));
  if (method === 'initialize') return reply({protocolVersion:1});
  if (method === 'initialized') return ready = true;
  if (method === 'model/list' && ready) return reply(params.cursor === 'next'
    ? {data:[{model:'two',isDefault:true}]}
    : {data:[{model:'one'}],nextCursor:'next'});
  if (method === 'session/new' && params.cwd === process.cwd()) {
    if (fs.existsSync(__dirname+'/fail')) return console.log(JSON.stringify({id,error:{message:'failed'}}));
    return reply({sessionId:'test',configOptions:[{id:'model',options:[{value:'one'}]}]});
  }
  process.exit(2);
});"#).unwrap();
        let mut tool = settings::preset_to_tool(settings::preset_by_id("codebuddy").unwrap());
        tool.command = "node".into();
        tool.args = vec![script.to_string_lossy().into_owned()];
        tool.protocol = protocol.into();
        let mut settings = settings::SettingsFile::default();
        settings.acp_tools.push(tool.clone());
        settings::save(&dir, &settings).unwrap();
        (dir, tool)
    }

    #[test]
    fn acp_no_inferred_default_and_error_keeps_cache() {
        let (dir, tool) = fake("acp");
        let revision = fingerprint(&tool);
        let value = refresh(&dir, &tool.id, &revision).unwrap();
        assert_eq!(value["models"][0]["id"], "one");
        assert_eq!(value["defaultModelId"], "");
        fs::write(dir.join("fail"), "").unwrap();
        assert!(refresh(&dir, &tool.id, &revision).is_err());
        assert!(refresh(&dir, &tool.id, "stale").is_err());
        assert_eq!(for_tool(&dir, &tool), value);
        assert!(!dir.join(REGISTRY_FILE).exists());
        assert!(!dir.join(ARCHIVE_DIR).exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn codex_list_only_explicit_default() {
        let (dir, tool) = fake("codex-app-server");
        let value = refresh(&dir, &tool.id, &fingerprint(&tool)).unwrap();
        assert_eq!(value["models"].as_array().unwrap().len(), 2);
        assert_eq!(value["defaultModelId"], "two");
        assert_eq!(for_tool(&dir, &tool), value);
        fs::remove_dir_all(dir).unwrap();
    }
}
