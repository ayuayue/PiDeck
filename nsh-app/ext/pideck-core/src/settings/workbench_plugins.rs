//! 工作台预设和本地 UI 插件字段只保存数据，不改变全局插件偏好。

use super::ui_plugins::valid_key;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

const MAX_PROFILES: usize = 12;
const MAX_MUTED: usize = 64;
const MAX_PLUGINS: usize = 128;
const MAX_FIELDS: usize = 12;

fn local_plugin(id: &str) -> bool {
    valid_key(id) && !id.starts_with("pideck.")
}

fn single_line(text: &str, limit: usize) -> bool {
    text.encode_utf16().take(limit + 1).count() <= limit
        && !text
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profiles {
    version: u8,
    startup: String,
    items: Vec<Profile>,
}

impl Default for Profiles {
    fn default() -> Self {
        Self {
            version: 1,
            startup: "default".into(),
            items: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    id: String,
    name: String,
    sidebar: bool,
    drawer: bool,
    content: String,
    tabs: String,
    muted: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sidebar_order: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sidebar_hidden: Vec<String>,
}

pub(super) fn parse_profiles(raw: &Value) -> Result<Profiles, String> {
    // 先限制数组大小，同时排除 serde 也接受的位置数组形式的结构体。
    let items = raw["items"].as_array().ok_or("工作台预设列表无效")?;
    if items.len() > MAX_PROFILES {
        return Err(format!("工作台预设不能超过 {MAX_PROFILES} 项"));
    }
    for item in items {
        for field in ["sidebarOrder", "sidebarHidden"] {
            if let Some(value) = item.get(field) {
                // At most 64 manifests with 32 commands each.
                let keys = value
                    .as_array()
                    .filter(|list| list.len() <= 64 * 32)
                    .ok_or("工作台预设的侧栏列表无效")?;
                let mut seen = HashSet::new();
                for key in keys {
                    let key = key.as_str().ok_or("侧栏入口格式无效")?;
                    if !seen.insert(key)
                        || !key.split_once(':').is_some_and(|(plugin, command)| {
                            local_plugin(plugin) && valid_key(command)
                        })
                    {
                        return Err("侧栏入口标识无效或重复".into());
                    }
                }
            }
        }
        if item["muted"]
            .as_array()
            .is_none_or(|ids| ids.len() > MAX_MUTED)
        {
            return Err("工作台预设的停用插件列表无效".into());
        }
    }
    let profiles = Profiles::deserialize(raw).map_err(|_| "工作台预设格式无效")?;
    if profiles.version != 1 {
        return Err("工作台预设版本无效".into());
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for item in &profiles.items {
        if !item.id.strip_prefix("custom-").is_some_and(|digits| {
            (1..=6).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
        }) || !ids.insert(item.id.as_str())
        {
            return Err("工作台预设标识无效或重复".into());
        }
        if item.name.is_empty()
            || item.name.trim() != item.name
            || !single_line(&item.name, 32)
            || !names.insert(item.name.as_str())
        {
            return Err("工作台预设名称无效或重复".into());
        }
        if !matches!(item.content.as_str(), "standard" | "wide" | "full")
            || !matches!(item.tabs.as_str(), "standard" | "compact" | "wide")
        {
            return Err("工作台预设宽度无效".into());
        }
        let mut muted = HashSet::new();
        if item
            .muted
            .iter()
            .any(|id| !local_plugin(id) || !muted.insert(id))
        {
            return Err("工作台预设的停用插件标识无效或重复".into());
        }
    }
    let startup_is_valid = profiles.startup == "default"
        || matches!(profiles.startup.as_str(), "focus" | "develop")
        || ids.contains(profiles.startup.as_str());
    if !startup_is_valid {
        return Err("启动工作台预设不存在".into());
    }
    Ok(profiles)
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
enum FieldValue {
    Text(String),
    Toggle(bool),
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(transparent)]
pub struct PluginValues(BTreeMap<String, BTreeMap<String, FieldValue>>);

impl PluginValues {
    pub(super) fn merge(mut self, raw: &Value) -> Result<Self, String> {
        let plugins = raw.as_object().ok_or("UI 插件字段值必须是对象")?;
        if plugins.len() > MAX_PLUGINS {
            return Err(format!("一次最多更新 {MAX_PLUGINS} 个 UI 插件"));
        }
        for (id, table) in plugins {
            if !local_plugin(id) {
                return Err("本地 UI 插件标识无效".into());
            }
            let fields = table.as_object().ok_or("UI 插件字段表必须是对象")?;
            if fields.len() > MAX_FIELDS {
                return Err(format!("每个 UI 插件最多保存 {MAX_FIELDS} 个字段"));
            }
            if fields.is_empty() {
                self.0.remove(id);
                continue;
            }
            let mut replacement = BTreeMap::new();
            for (key, value) in fields {
                if !valid_key(key) {
                    return Err("UI 插件字段标识无效".into());
                }
                let field = match value {
                    Value::Bool(b) => FieldValue::Toggle(*b),
                    Value::String(s) if single_line(s, 256) => FieldValue::Text(s.clone()),
                    _ => return Err("UI 插件字段值无效".into()),
                };
                replacement.insert(key.clone(), field);
            }
            self.0.insert(id.clone(), replacement);
        }
        // 同一批可删除旧插件并新增插件，最终数量不能依赖键的遍历顺序。
        if self.0.len() > MAX_PLUGINS {
            return Err(format!("最多保存 {MAX_PLUGINS} 个 UI 插件的字段值"));
        }
        Ok(self)
    }
}

pub(super) fn deserialize_profiles<'de, D: Deserializer<'de>>(de: D) -> Result<Profiles, D::Error> {
    Ok(parse_profiles(&Value::deserialize(de)?).unwrap_or_default())
}

pub(super) fn deserialize_values<'de, D: Deserializer<'de>>(
    de: D,
) -> Result<PluginValues, D::Error> {
    Ok(PluginValues::default()
        .merge(&Value::deserialize(de)?)
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::super::{load, settings_payload, state_file, tests::temp_state, update_prefs};
    use super::*;
    use serde_json::json;
    use std::fs;

    fn item(n: usize) -> Value {
        json!({
            "id": format!("custom-{n}"), "name": format!("工作台 {n}"),
            "sidebar": false, "drawer": true, "content": "full", "tabs": "compact",
            "muted": ["local.notes"]
        })
    }

    fn profiles() -> Value {
        json!({"version": 1, "startup": "custom-1", "items": [item(1)]})
    }

    #[test]
    fn roundtrip_replaces_profiles_and_merges_only_supplied_plugin_tables() {
        let state = temp_state();
        let mut custom = profiles();
        custom["items"][0]["sidebarOrder"] = json!(["a:two", "a:one"]);
        custom["items"][0]["sidebarHidden"] = json!(["a:one"]);
        let patch = json!({
            "workspaceProfiles": custom,
            "uiPluginValues": {"local.notes": {"label": " 标题 ", "pinned": false}, "other": {"a": ""}},
            "uiPluginPrefs": {"local.notes": {"enabled": true, "choice": "normal"}}
        });
        let result = update_prefs(&state, &patch).unwrap();
        let view = settings_payload(&state, &state);
        for key in ["workspaceProfiles", "uiPluginValues", "uiPluginPrefs"] {
            assert_eq!(result["settings"][key], patch[key]);
            assert_eq!(view["settings"][key], patch[key]);
        }
        update_prefs(
            &state,
            &json!({"uiPluginValues": {"local.notes": {"pinned": true}}}),
        )
        .unwrap();
        let merged = update_prefs(&state, &json!({"uiPluginValues": {}})).unwrap();
        assert_eq!(
            merged["settings"]["uiPluginValues"],
            json!({"local.notes": {"pinned": true}, "other": {"a": ""}})
        );
        assert_eq!(merged["settings"]["workspaceProfiles"], custom);
        let empty = json!({"version": 1, "startup": "default", "items": []});
        update_prefs(
            &state,
            &json!({"workspaceProfiles": empty, "uiPluginValues": {"other": {}}}),
        )
        .unwrap();
        let view = settings_payload(&state, &state);
        assert_eq!(view["settings"]["workspaceProfiles"], empty);
        assert_eq!(
            view["settings"]["uiPluginValues"],
            json!({"local.notes": {"pinned": true}})
        );
        assert_eq!(view["settings"]["uiPluginPrefs"], patch["uiPluginPrefs"]);
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn old_settings_and_invalid_saved_fields_fall_back_independently() {
        let state = temp_state();
        let empty = json!({"version": 1, "startup": "default", "items": []});
        let values = json!({"notes": {"enabled": true}});
        for (mut raw, expected_profiles, expected_values) in [
            (json!({}), empty.clone(), json!({})),
            (
                json!({"workspaceProfiles": {"version": 2, "startup": "default", "items": []}, "uiPluginValues": values}),
                empty,
                values,
            ),
            (
                json!({"workspaceProfiles": profiles(), "uiPluginValues": {"notes": {"field": 1}}}),
                profiles(),
                json!({}),
            ),
        ] {
            raw["theme"] = json!("dark");
            fs::write(state_file(&state), raw.to_string()).unwrap();
            let saved = serde_json::to_value(load(&state)).unwrap();
            assert_eq!(saved["theme"], "dark");
            assert_eq!(saved["workspaceProfiles"], expected_profiles);
            assert_eq!(saved["uiPluginValues"], expected_values);
        }
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn profiles_require_named_fields_unique_ids_and_names_and_valid_startup() {
        for bad in [
            Value::Null,
            json!([1, "default", []]),
            json!({"version": 1, "startup": "default", "items": [], "extra": false}),
            json!({"version": 1, "startup": "custom-2", "items": [item(1)]}),
            json!({"version": 1, "startup": "missing", "items": []}),
            json!({"version": 1, "startup": "default", "items": [["custom-1", "a", true, true, "full", "wide", []]]}),
        ] {
            assert!(parse_profiles(&bad).is_err(), "{bad}");
        }
        for (key, bad) in [
            ("id", json!("custom-1")),
            ("id", json!("default")),
            ("id", json!("custom-")),
            ("id", json!("custom-1234567")),
            ("id", json!("custom-２")),
            ("name", json!("工作台 1")),
            ("name", json!("")),
            ("name", json!(" a")),
            ("name", json!("a\nb")),
            ("name", json!("𠮷".repeat(16) + "a")),
            ("content", json!("compact")),
            ("tabs", json!("full")),
            ("sidebar", json!(1)),
            ("drawer", json!("true")),
            ("extra", json!(false)),
            ("muted", json!(["x", "x"])),
            ("muted", json!(["pideck.theme"])),
            ("muted", json!(["Bad"])),
            ("muted", json!([true])),
        ] {
            let mut raw = profiles();
            raw["items"] = json!([item(1), item(2)]);
            raw["items"][1][key] = bad;
            assert!(parse_profiles(&raw).is_err(), "{raw}");
        }
    }

    #[test]
    fn sidebar_preferences_are_bounded_and_isolated_by_command() {
        let mut data = profiles();
        data["items"][0]["sidebarOrder"] = json!(["a:two", "a:one", "b:one"]);
        data["items"][0]["sidebarHidden"] = json!(["a:one"]);
        assert_eq!(
            serde_json::to_value(parse_profiles(&data).unwrap()).unwrap(),
            data
        );
        for field in ["sidebarOrder", "sidebarHidden"] {
            for invalid in [
                json!(["a:one", "a:one"]),
                json!(["a"]),
                json!(["pideck.theme:x"]),
                json!(["a:prototype"]),
                json!(["a:one:two"]),
                json!(false),
                (0..2049).map(|n| json!(format!("a:c{n}"))).collect(),
            ] {
                let mut raw = data.clone();
                raw["items"][0][field] = invalid;
                assert!(parse_profiles(&raw).is_err());
            }
        }
    }

    #[test]
    fn profile_count_muted_and_utf16_boundaries() {
        assert!(parse_profiles(&json!({"version": 1, "startup": "focus", "items": []})).is_ok());
        assert!(parse_profiles(&json!({"version": 1, "startup": "develop", "items": []})).is_ok());
        let mut raw = profiles();
        raw["items"] = (1..=12).map(item).collect();
        raw["items"][0]["name"] = json!("𠮷".repeat(16));
        raw["items"][1]["id"] = json!("custom-000002");
        raw["items"][0]["muted"] = (0..64).map(|n| json!(format!("p{n}"))).collect();
        assert!(parse_profiles(&raw).is_ok());
        let mut extra = raw.clone();
        extra["items"].as_array_mut().unwrap().push(item(13));
        assert!(parse_profiles(&extra).is_err());
        raw["items"][0]["muted"]
            .as_array_mut()
            .unwrap()
            .push(json!("extra"));
        assert!(parse_profiles(&raw).is_err());
    }

    #[test]
    fn values_check_keys_types_single_line_and_utf16() {
        let parse = |raw: Value| PluginValues::default().merge(&raw);
        assert!(parse(json!({"a": {"label": "𠮷".repeat(128)}})).is_ok());
        for bad in [
            Value::Null,
            json!([]),
            json!({"a": []}),
            json!({"a": false}),
            json!({"pideck.theme": {}}),
            json!({"constructor": {"x": true}}),
            json!({"a": {"prototype": true}}),
            json!({"a": {"Bad": false}}),
        ] {
            assert!(parse(bad.clone()).is_err(), "{bad}");
        }
        for bad in [
            Value::Null,
            json!(1),
            json!([]),
            json!({}),
            json!("a\rb"),
            json!("\t"),
            json!("\u{0085}"),
            json!("\u{2028}"),
            json!("𠮷".repeat(128) + "a"),
        ] {
            assert!(parse(json!({"a": {"label": bad}})).is_err(), "{bad}");
        }
    }

    #[test]
    fn plugin_limits_apply_to_patch_and_final_state() {
        let mut values = json!({});
        for n in 0..128 {
            values[format!("p{n}")] = json!({"x": true});
        }
        for n in 1..12 {
            values["p0"][format!("field-{n}")] = json!(false);
        }
        let full = PluginValues::default().merge(&values).unwrap();
        assert!(full.clone().merge(&json!({"a": {"new": true}})).is_err());
        assert!(full.merge(&json!({"a": {"new": true}, "p1": {}})).is_ok());
        values["extra"] = json!({});
        assert!(PluginValues::default().merge(&values).is_err());
        values["p0"]["extra"] = json!(true);
        assert!(
            PluginValues::default()
                .merge(&json!({"p0": values["p0"]}))
                .is_err()
        );
    }

    #[test]
    fn invalid_update_preserves_file_bytes_including_unrelated_settings() {
        let state = temp_state();
        update_prefs(
            &state,
            &json!({"theme": "dark", "uiPluginValues": {"a": {"old": true}}}),
        )
        .unwrap();
        let path = state_file(&state);
        let before = fs::read(&path).unwrap();
        for patch in [
            json!({"theme": "light", "workspaceProfiles": null, "uiPluginValues": {"a": {}}}),
            json!({"theme": "light", "workspaceProfiles": profiles(), "uiPluginValues": {"a": {}, "z": {"bad": null}}}),
            json!({"workspaceProfiles": profiles(), "uiPluginValues": {"a": {}}, "editorOpenMode": "invalid"}),
        ] {
            assert!(update_prefs(&state, &patch).is_err(), "{patch}");
            assert_eq!(fs::read(&path).unwrap(), before);
        }
        fs::remove_dir_all(state).unwrap();
    }
}
