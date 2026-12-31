use super::*;
use std::hash::{Hash, Hasher};

static CACHE_WRITE: Mutex<()> = Mutex::new(());

fn cache_path(state_dir: &Path, tool: &AcpToolConfig) -> PathBuf {
    let name: String = tool.id.bytes().map(|byte| format!("{byte:02x}")).collect();
    state_dir.join("acp-capabilities").join(format!("{name}.json"))
}

fn fingerprint(tool: &AcpToolConfig) -> String {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    (&tool.command, &tool.args, &tool.protocol, &tool.env, tool.created_at.to_bits()).hash(&mut hash);
    format!("{:016x}", hash.finish())
}

pub(super) fn remember(engine: &AcpEngine, shared: &AcpShared) {
    // 缓存可选目录，不把某个会话的当前值或锁定状态带进下一条会话。
    let config: Vec<Value> = shared.config_options.iter().filter(|opt| opt["type"] == "select")
        .map(|opt| {
            let mut opt = opt.clone();
            opt["currentValue"] = json!("");
            opt.as_object_mut().unwrap().remove("lockedReason");
            if let Some(choices) = opt["options"].as_array_mut() {
                choices.insert(0, json!({"value":"", "name":"默认"}));
            }
            opt
        }).collect();
    let payload = json!({"fingerprint":fingerprint(&engine.tool), "models":shared.models, "configOptions":config});
    let Ok(bytes) = serde_json::to_vec(&payload) else { return };
    let path = cache_path(&engine.state_dir, &engine.tool);
    let _write = CACHE_WRITE.lock().unwrap();
    if std::fs::read(&path).ok().as_deref() == Some(bytes.as_slice()) { return; }
    let Some(dir) = path.parent() else { return };
    if std::fs::create_dir_all(dir).is_err() { return; }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(tmp, path);
    }
}

pub(crate) fn for_tool(state_dir: &Path, tool: &AcpToolConfig) -> Value {
    let mut preview = load_archive_meta(&cache_path(state_dir, tool).to_string_lossy())
        .filter(|cached| cached["fingerprint"] == fingerprint(tool)
            && cached["models"].is_array() && cached["configOptions"].is_array())
        .unwrap_or_else(|| json!({"models":[], "configOptions":[]}));
    preview.as_object_mut().unwrap().remove("fingerprint");
    for model in preview["models"].as_array_mut().unwrap() {
        if let Some(model) = model.as_object_mut() {
            model.insert("provider".into(), json!(tool.name));
        }
    }
    let profile = if tool.protocol == "codex-app-server" {
        &[("read-only", "read-only"), ("ask", "ask"), ("bypass", "bypass")][..]
    } else {
        permission_profile(tool)
    };
    if !profile.is_empty() {
        let current = profile.iter().find(|(level, _)| *level == tool.permission_level)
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
