//! 旧版配置只迁一次；PATH 发现结果只参与当前视图，编辑后才成为持久配置。
use super::*;

fn local_command(preset: &AcpPreset) -> Option<&'static str> {
    match preset.id {
        "claude-agent" => Some("claude-agent-acp"),
        "codex" => Some("codex-acp"),
        "codebuddy" => Some("codebuddy"),
        _ if preset.command == "npx" || preset.protocol != "acp" => None,
        _ => Some(preset.command),
    }
}

pub(crate) fn preset_id(tool: &AcpToolConfig) -> Option<&str> {
    if let Some(id) = tool.preset_id.as_deref() {
        return Some(id);
    }
    let name = tool
        .command
        .trim_matches('"')
        .rsplit(['/', '\\'])
        .next()?
        .to_ascii_lowercase();
    let command = [".exe", ".cmd", ".bat", ".com", ".ps1"]
        .iter()
        .find_map(|ext| name.strip_suffix(ext))
        .unwrap_or(&name);
    presets()
        .iter()
        .find(|preset| {
            preset.protocol == tool.protocol
                && (local_command(preset) == Some(command)
                    || (preset.command != "npx" && preset.command == command)
                    || (command == "npx"
                        && preset.command == "npx"
                        && tool.args.iter().any(|arg| {
                            arg == preset.install_package
                                || arg
                                    .strip_prefix(preset.install_package)
                                    .is_some_and(|s| s.starts_with('@'))
                        })))
        })
        .map(|p| p.id)
}

fn local_tool(
    settings: &SettingsFile,
    preset: &AcpPreset,
    resolve: impl Fn(&str) -> Option<PathBuf>,
) -> Option<AcpToolConfig> {
    let command = local_command(preset)?;
    let id = format!("local-acp-{}", preset.id);
    if !settings.acp_enabled
        || settings.hidden_acp_presets.iter().any(|p| p == preset.id)
        || settings
            .acp_tools
            .iter()
            .any(|t| t.id == id || preset_id(t) == Some(preset.id))
    {
        return None;
    }
    let path = resolve(command)?;
    let mut tool = preset_to_tool(preset);
    tool.id = id;
    tool.created_at = 0.0;
    tool.command = path.to_str()?.to_owned();
    tool.permission_level = "ask".into();
    if preset.command == "npx" {
        tool.args.drain(..2);
    } else if matches!(preset.id, "qoder" | "qoder-cn") {
        // 手动预设包含绕过审批的参数，不能带入自动发现。
        tool.args = vec!["--acp".into()];
    }
    Some(tool)
}

fn resolve_local(command: &str) -> Option<PathBuf> {
    // 不从工作目录、空 PATH 项或项目相对路径自动登记程序。
    std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| {
            let path = find_with_ext(&dir.join(command))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if path.metadata().ok()?.permissions().mode() & 0o111 == 0 {
                    return None;
                }
            }
            Some(path)
        })
}

impl SettingsFile {
    pub fn acp_tool(&self, id: &str) -> Option<AcpToolConfig> {
        self.acp_tools
            .iter()
            .find(|t| t.id == id)
            .cloned()
            .or_else(|| {
                let preset = preset_by_id(id.strip_prefix("local-acp-")?)?;
                local_tool(self, preset, resolve_local)
            })
    }

    fn with_local(mut self, resolve: impl Fn(&str) -> Option<PathBuf>) -> Self {
        for tool in &mut self.acp_tools {
            if tool.preset_id.is_none() {
                tool.preset_id = preset_id(tool).map(str::to_owned);
            }
        }
        for preset in presets() {
            if let Some(tool) = local_tool(&self, preset, &resolve) {
                self.acp_tools.push(tool);
            }
        }
        if self.default_acp_tool_id.starts_with("local-acp-")
            && !self
                .acp_tools
                .iter()
                .any(|t| t.id == self.default_acp_tool_id && t.enabled)
        {
            self.default_acp_tool_id.clear();
            self.default_backend = "pi".into();
        }
        self
    }

    pub(crate) fn hide_local(&mut self, tool: &AcpToolConfig) {
        if let Some(id) = preset_id(tool) {
            if !self.hidden_acp_presets.iter().any(|p| p == id) {
                self.hidden_acp_presets.push(id.to_owned());
            }
        }
    }
}

pub fn load_acp(state_dir: &Path) -> SettingsFile {
    load(state_dir).with_local(resolve_local)
}

fn legacy_tool(item: &Value, defaults: &Value) -> Option<AcpToolConfig> {
    let mut tool: AcpToolConfig = serde_json::from_value(item.clone()).ok()?;
    if tool.id.trim().is_empty() || !matches!(tool.protocol.as_str(), "acp" | "codex-app-server") {
        return None;
    }
    let level = item
        .get("permissionLevel")
        .and_then(Value::as_str)
        .or_else(|| (item["bypassPermissions"] == true).then_some("bypass"))
        .or_else(|| defaults[&tool.id]["permissionLevel"].as_str());
    let permission = match level {
        Some(level @ ("read-only" | "ask" | "accept-edits" | "auto" | "bypass")) => level,
        _ => "ask",
    };
    (
        tool.name,
        tool.command,
        tool.args,
        tool.protocol,
        tool.permission_level,
    ) = sanitize_tool_input(
        &tool.name,
        &tool.command,
        &tool.args,
        &tool.protocol,
        permission,
    )
    .ok()?;
    tool.enabled = item.get("enabled").is_none() || item["enabled"] == true;
    tool.preset_id = preset_id(&tool).map(str::to_owned);
    Some(tool)
}

pub fn migrate_legacy_acp(state_dir: &Path, root: &Path) -> Result<(), String> {
    if !root.is_absolute() {
        return Ok(());
    }
    let _guard = SETTINGS_WRITE.lock().unwrap();
    // 不能用 load 的默认值覆盖损坏或无法读取的新版文件。只合并 ACP 字段，保留未知键。
    let mut raw = match std::fs::read(state_file(state_dir)) {
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(value) if value.is_object() => value,
            _ => return Ok(()),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(_) => return Ok(()),
    };
    if raw["legacyAcpMigrated"] == true {
        return Ok(());
    }
    let Ok(current) = serde_json::from_value::<SettingsFile>(raw.clone()) else {
        return Ok(());
    };
    let Some(old) = ["settings.json", "settings.json.bak"]
        .iter()
        .find_map(|file| {
            let bytes = std::fs::read(root.join(file)).ok()?;
            serde_json::from_slice::<Value>(&bytes)
                .ok()
                .filter(Value::is_object)
        })
    else {
        return Ok(());
    };
    if let Some(enabled) = old["acpEnabled"]
        .as_bool()
        .filter(|_| raw.get("acpEnabled").is_none())
    {
        raw["acpEnabled"] = json!(enabled);
    }
    let mut ids: std::collections::HashSet<_> =
        current.acp_tools.iter().map(|t| t.id.clone()).collect();
    if raw.get("acpTools").is_none() {
        raw["acpTools"] = json!([]);
    }
    let Some(tools) = raw["acpTools"].as_array_mut() else {
        return Ok(());
    };
    for item in old["acpTools"].as_array().into_iter().flatten() {
        let Some(tool) = legacy_tool(item, &old["acpToolConfigDefaults"]) else {
            continue;
        };
        if !ids.insert(tool.id.clone())
            || current.acp_tools.iter().any(|saved| {
                saved.name == tool.name
                    || (tool.preset_id.is_some() && preset_id(saved) == tool.preset_id.as_deref())
            })
            || tool
                .preset_id
                .as_ref()
                .is_some_and(|p| current.hidden_acp_presets.contains(p))
        {
            continue;
        }
        tools.push(json!(tool));
    }
    raw["legacyAcpMigrated"] = json!(true);
    save_json(state_dir, &raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::tests::temp_state;
    use std::fs;

    #[test]
    fn migration_preserves_new_settings_and_recovers_from_bad_files() {
        let dir = temp_state();
        let state = dir.join("state");
        fs::create_dir(&state).unwrap();
        fs::write(dir.join("settings.json"), "{").unwrap();
        fs::write(dir.join("settings.json.bak"), json!({
            "acpEnabled":true,
            "acpTools":[
                {"id":"existing", "name":"Other", "command":"old"},
                {"id":"other", "name":"Buddy", "command":"npx", "args":["-y", "@tencent-ai/codebuddy-code"]},
                {"id":"added", "name":"CLI", "command":"cli", "permissionLevel":"invalid"}
            ]
        }).to_string()).unwrap();
        let file = state_file(&state);
        fs::write(&file, "not json").unwrap();
        migrate_legacy_acp(&state, &dir).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "not json");
        fs::write(&file, json!({
            "unknown":42, "acpEnabled":false,
            "acpTools":[{"id":"existing", "name":"Mine", "command":r"C:\Apps\CodeBuddy.CMD", "enabled":false}]
        }).to_string()).unwrap();
        migrate_legacy_acp(&state, &dir).unwrap();
        let saved = load(&state);
        assert!(!saved.acp_enabled);
        assert_eq!(saved.acp_tools.len(), 2);
        assert_eq!(saved.acp_tools[0].name, "Mine");
        assert_eq!(saved.acp_tools[1].id, "added");
        assert_eq!(saved.acp_tools[1].permission_level, "ask");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(file).unwrap()).unwrap()["unknown"],
            42
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn local_adapters_use_safe_arguments_and_respect_saved_tools() {
        let mut settings = SettingsFile::default();
        let mut saved = preset_to_tool(preset_by_id("codex").unwrap());
        saved.preset_id = None;
        saved.enabled = false;
        saved.args[1].push_str("@latest");
        settings.acp_tools.push(saved);
        settings
            .acp_tools
            .push(preset_to_tool(preset_by_id("codex-app-server").unwrap()));
        let view = settings.with_local(|name| Some(PathBuf::from(name)));
        assert!(view.acp_tool("local-acp-codex").is_none());
        assert!(view.acp_tool("local-acp-codex-app-server").is_none());
        assert!(view.acp_tool("local-acp-minimax").is_none());
        assert!(view.acp_tools.iter().skip(2).all(|t| t.enabled
            && t.protocol == "acp"
            && t.permission_level == "ask"
            && t.command != "npx"));
        for (id, command, args) in [
            ("codebuddy", "codebuddy", vec!["--acp"]),
            ("claude-agent", "claude-agent-acp", vec![]),
            ("omp", "omp", vec!["--mode", "acp"]),
            ("qoder", "qodercli", vec!["--acp"]),
            ("qoder-cn", "qoderclicn", vec!["--acp"]),
        ] {
            let tool = view.acp_tool(&format!("local-acp-{id}")).unwrap();
            assert_eq!(tool.command, command);
            assert_eq!(tool.args, args);
        }
    }

    #[test]
    fn local_lifecycle_on_isolated_path() {
        // 在子进程里隔离 PATH，避免改动并发测试或误用本机已安装的 CLI。
        if std::env::var_os("PIDECK_TEST_ACP_PATH").is_none() {
            let dir = temp_state();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "settings::acp_discovery::tests::local_lifecycle_on_isolated_path",
                ])
                .env("PATH", dir.join("bin"))
                .env("PIDECK_TEST_ACP_PATH", &dir)
                .status()
                .unwrap();
            fs::remove_dir_all(dir).unwrap();
            assert!(status.success());
            return;
        }
        let dir = PathBuf::from(std::env::var_os("PIDECK_TEST_ACP_PATH").unwrap());
        let state = dir.join("state");
        let bin = dir.join("bin");
        fs::create_dir(&bin).unwrap();
        let path = bin.join(if cfg!(windows) {
            "codebuddy.cmd"
        } else {
            "codebuddy"
        });
        assert!(load_acp(&state).acp_tools.is_empty());
        let install = || {
            fs::write(&path, "").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            }
        };
        install();
        let id = "local-acp-codebuddy";
        let view = settings_payload(&state, &dir);
        assert_eq!(view["settings"]["acpToolCount"], 1);
        assert_eq!(view["acp"]["tools"][0]["id"], id);
        assert_eq!(view["acp"]["tools"][0]["status"], "installed");
        assert!(!state_file(&state).exists());
        remove_tool(&state, id).unwrap();
        assert!(load_acp(&state).acp_tools.is_empty());
        let state = dir.join("second-profile");
        update_prefs(
            &state,
            &json!({"defaultBackend":"acp", "defaultAcpToolId":id}),
        )
        .unwrap();
        assert_eq!(load_acp(&state).default_backend, "acp");
        assert!(load(&state).acp_tools.is_empty());
        fs::remove_file(&path).unwrap();
        let missing = load_acp(&state);
        assert!(missing.acp_tools.is_empty());
        assert_eq!(missing.default_backend, "pi");
        install();
        update_tool(&state, &json!({"id":id, "enabled":false})).unwrap();
        assert!(!load_acp(&state).acp_tool(id).unwrap().enabled);
        remove_tool(&state, id).unwrap();
        assert!(load_acp(&state).acp_tools.is_empty());
        add_preset(&state, "codebuddy").unwrap();
        assert_eq!(load_acp(&state).acp_tools.len(), 1);
    }
}
