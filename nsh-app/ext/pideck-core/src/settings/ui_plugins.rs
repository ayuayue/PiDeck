//! 声明式 UI 插件：只读本地清单，偏好随 NSH 设置统一保存。

use std::collections::BTreeMap;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

const MAX_PREFS: usize = 128;
const MAX_ENTRIES: usize = 256;
const MAX_FILES: usize = 64;
const MAX_FILE_BYTES: u64 = 64 * 1024;
const MAX_TOTAL_BYTES: u64 = 1024 * 1024;

pub type Prefs = BTreeMap<String, Preference>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preference {
    enabled: bool,
    choice: String,
}

/// 旧 theme 字段由调用方去空格或回退；插件 choice 必须原样匹配。
pub(super) fn theme_choice(raw: &str) -> Option<&'static str> {
    ["bright-white", "light", "parchment", "spring-red", "dark"]
        .into_iter()
        .find(|&choice| choice == raw)
}

pub(crate) fn valid_key(key: &str) -> bool {
    (1..=64).contains(&key.len())
        && key.as_bytes()[0].is_ascii_lowercase()
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-'))
        && !matches!(key, "constructor" | "prototype")
}

/// 外观插件的字体选项存字体族名（可含空格与 CJK）或 "default" 哨兵；拒绝引号/分号等破坏 CSS 字体的字符。
fn valid_font_choice(choice: &str) -> bool {
    if choice == "default" {
        return true;
    }
    !choice.is_empty()
        && choice.trim() == choice
        && choice.chars().count() <= 80
        && !choice
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '\'' | '\\' | ';' | '{' | '}'))
}

fn valid_background(path: &str) -> bool {
    if path == "none" {
        return true;
    }
    let local = (path.starts_with('/') && !path.starts_with("//"))
        || matches!(path.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic());
    local
        && path.encode_utf16().count() <= 4096
        && !path.chars().any(|c| c.is_ascii_control())
        && path.rsplit_once('.').is_some_and(|(stem, ext)| {
            stem.len() > if path.starts_with('/') { 1 } else { 3 }
                && matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "png" | "jpg" | "jpeg" | "webp"
                )
        })
}

fn valid_choice(id: &str, choice: &str) -> bool {
    match id {
        "pideck.theme" | "pideck.appearance.theme" => theme_choice(choice).is_some(),
        "pideck.appearance.background" => valid_background(choice),
        "pideck.appearance.transparency" => choice
            .parse::<u8>()
            .is_ok_and(|v| v <= 100 && v.to_string() == choice),
        "pideck.motion" | "pideck.appearance.motion" => {
            matches!(choice, "off" | "normal" | "ultimate")
        }
        "pideck.appearance.font-sans" | "pideck.appearance.font-mono" => valid_font_choice(choice),
        _ => valid_key(choice),
    }
}

/// 更新时整张校验；任何一项无效都不能写回其余字段。
pub(super) fn parse_prefs(raw: &Value) -> Result<Prefs, String> {
    let items = raw.as_object().ok_or("UI 插件偏好必须是对象")?;
    if items.len() > MAX_PREFS {
        return Err(format!("UI 插件偏好不能超过 {MAX_PREFS} 项"));
    }
    let mut prefs = Prefs::new();
    for (id, value) in items {
        if !valid_key(id) {
            return Err("UI 插件标识无效".to_owned());
        }
        // serde 也允许用位置数组反序列化结构体，此处只接受具名字段。
        let pref = value
            .as_object()
            .and_then(|_| Preference::deserialize(value).ok())
            .ok_or_else(|| format!("UI 插件 {id} 的偏好格式无效"))?;
        if !valid_choice(id, &pref.choice) {
            return Err(format!("UI 插件 {id} 的选项无效"));
        }
        prefs.insert(id.clone(), pref);
    }
    Ok(prefs)
}

/// 先消费完整的字段值，避免损坏的偏好使整个 SettingsFile 回退到默认值。
pub(super) fn deserialize_prefs<'de, D: Deserializer<'de>>(de: D) -> Result<Prefs, D::Error> {
    Ok(parse_prefs(&Value::deserialize(de)?).unwrap_or_default())
}

#[derive(Default, Serialize)]
pub(super) struct Discovery {
    manifests: Vec<Value>,
    errors: Vec<String>,
}

fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // 同时拒绝目录联接及其他重解析点。
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

/// 先限制所有目录项，再排序截断候选文件，避免按文件系统的枚举顺序随机选取。
fn candidates(dir: &Path, errors: &mut Vec<String>) -> Result<Vec<PathBuf>, String> {
    match fs::symlink_metadata(dir) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("无法检查 ui-plugins 目录".to_owned()),
        Ok(meta) if is_link(&meta) || !meta.is_dir() => {
            return Err("ui-plugins 必须是非链接目录".to_owned());
        }
        Ok(_) => {}
    }
    let entries = fs::read_dir(dir).map_err(|_| "无法读取 ui-plugins 目录")?;
    let mut paths = Vec::new();
    for (index, entry) in entries.enumerate() {
        if index == MAX_ENTRIES {
            return Err(format!(
                "ui-plugins 目录超过 {MAX_ENTRIES} 项，已跳过整个目录"
            ));
        }
        match entry {
            Ok(entry) if entry.path().extension().is_some_and(|ext| ext == "json") => {
                paths.push(entry.path());
            }
            Ok(_) => {}
            Err(_) => errors.push("无法读取 ui-plugins 目录项".to_owned()),
        }
    }
    paths.sort_unstable();
    if paths.len() > MAX_FILES {
        errors.push(format!(
            "UI 插件清单过多，仅处理按文件名排序的前 {MAX_FILES} 个"
        ));
        paths.truncate(MAX_FILES);
    }
    Ok(paths)
}

/// 先排除管道等特殊文件，打开时禁止跟随末级链接，再检查实际句柄。
fn open_manifest(path: &Path) -> Result<File, &'static str> {
    let meta = fs::symlink_metadata(path).map_err(|_| "无法检查文件")?;
    if is_link(&meta) || !meta.is_file() {
        return Err("清单必须是非链接普通文件");
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // O_NOFOLLOW | O_NONBLOCK，防止检查后被换成符号链接或管道。
        #[cfg(target_os = "linux")]
        options.custom_flags(0x20000 | 0x800);
        #[cfg(target_os = "macos")]
        options.custom_flags(0x100 | 0x4);
    }
    let file = options.open(path).map_err(|_| "无法打开文件")?;
    let meta = file.metadata().map_err(|_| "无法检查已打开的文件")?;
    if is_link(&meta) || !meta.is_file() {
        return Err("清单必须是非链接普通文件");
    }
    Ok(file)
}

/// 失败的解析也消耗读取预算。按句柄长度限读，拒绝并发写入时的截断内容。
fn read_manifest(path: &Path, remaining: &mut u64) -> Result<Value, String> {
    let file = open_manifest(path)?;
    let len = file.metadata().map_err(|_| "无法读取文件大小")?.len();
    if len > MAX_FILE_BYTES {
        return Err(format!("文件超过 {MAX_FILE_BYTES} 字节"));
    }
    if len > *remaining {
        return Err(format!("清单读取总量将超过 {MAX_TOTAL_BYTES} 字节"));
    }
    *remaining -= len;
    let mut bytes = vec![0; len as usize];
    (&file).read_exact(&mut bytes).map_err(|_| "读取清单失败")?;
    if file.metadata().map_err(|_| "无法复核文件大小")?.len() != len {
        return Err("读取期间文件大小发生变化".to_owned());
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("JSON 格式错误（第 {} 行，第 {} 列）", e.line(), e.column()))?;
    if !value.is_object() {
        return Err("清单必须是 JSON 对象".to_owned());
    }
    Ok(value)
}

/// 清单只作为数据传给前端，结构、版本和重复标识由 TS registry 判定。
pub(super) fn discover(state_dir: &Path) -> Discovery {
    let mut result = Discovery::default();
    let dir = state_dir.join("ui-plugins");
    let paths = match candidates(&dir, &mut result.errors) {
        Ok(paths) => paths,
        Err(error) => {
            result.errors.push(error);
            return result;
        }
    };
    let mut remaining = MAX_TOTAL_BYTES;
    for path in paths {
        match read_manifest(&path, &mut remaining) {
            Ok(value) => result.manifests.push(value),
            Err(error) => {
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                result.errors.push(format!("{name}：{error}"));
            }
        }
    }
    result
}

/// 读写时重新确认已经落盘的授权，避免旧窗口继续使用已停用或已移除的集合。
pub(crate) fn allows_records(state: &Path, plugin: &str, collection: &str) -> bool {
    if !super::load(state)
        .ui_plugin_prefs
        .get(plugin)
        .is_some_and(|pref| pref.enabled)
    {
        return false;
    }
    let files = discover(state);
    let mut matches = files.manifests.iter().filter(|m| m["id"] == plugin);
    let Some(manifest) = matches.next() else {
        return false;
    };
    matches.next().is_none()
        && manifest["apiVersion"] == 2
        && manifest["permissions"]
            .as_array()
            .is_some_and(|list| list.iter().any(|item| item == "storage.project"))
        && manifest["contributes"]["pages"]
            .as_array()
            .is_some_and(|pages| {
                pages.iter().any(|page| {
                    page["content"]
                        .as_array()
                        .and_then(|list| list.last())
                        .is_some_and(|block| {
                            block["type"] == "records" && block["collection"] == collection
                        })
                })
            })
}

#[cfg(test)]
mod tests {
    use super::super::{load, settings_payload, state_file, tests::temp_state, update_prefs};
    use super::{MAX_ENTRIES, MAX_FILE_BYTES, MAX_FILES, MAX_TOTAL_BYTES, discover, parse_prefs};
    use serde_json::{Value, json};
    use std::fs;

    #[test]
    fn prefs_roundtrip_replace_and_leave_legacy_theme_independent() {
        let state = temp_state();
        let view = settings_payload(&state, &state);
        assert_eq!(view["settings"]["uiPluginPrefs"], json!({}));
        assert_eq!(view["uiPlugins"], json!({"manifests": [], "errors": []}));
        assert!(!state.join("ui-plugins").exists());

        let prefs = json!({
            "pideck.theme": {"enabled": true, "choice": "dark"},
            "pideck.motion": {"enabled": false, "choice": "ultimate"},
            "custom.v2": {"enabled": true, "choice": "a-b.0"}
        });
        let updated = update_prefs(&state, &json!({"uiPluginPrefs": prefs})).unwrap();
        assert_eq!(updated["settings"]["uiPluginPrefs"], prefs);
        assert_eq!(updated["settings"]["theme"], "bright-white");
        update_prefs(&state, &json!({"theme": " light "})).unwrap();
        assert_eq!(
            settings_payload(&state, &state)["settings"]["uiPluginPrefs"],
            prefs
        );
        update_prefs(&state, &json!({"uiPluginPrefs": {}})).unwrap();
        let saved = serde_json::to_value(load(&state)).unwrap();
        assert_eq!(saved["uiPluginPrefs"], json!({}));
        assert_eq!(saved["theme"], "light");
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn invalid_patch_rejects_entire_update_but_bad_stored_prefs_only_reset_the_field() {
        let state = temp_state();
        update_prefs(&state, &json!({"theme": "dark"})).unwrap();
        let path = state_file(&state);
        let before = fs::read(&path).unwrap();
        for bad in [
            Value::Null,
            json!([]),
            json!({"x": [true, "ok"]}),
            json!({"x": {"enabled": 1, "choice": "ok"}}),
            json!({"x": {"enabled": true}}),
            json!({"pideck.theme": {"enabled": true, "choice": "off"}}),
            json!({"pideck.motion": {"enabled": false, "choice": "dark"}}),
        ] {
            let patch = json!({"theme": "light", "uiPluginPrefs": bad});
            assert!(update_prefs(&state, &patch).is_err(), "{bad}");
            assert_eq!(fs::read(&path).unwrap(), before);
        }
        fs::write(
            &path,
            r#"{"theme":"parchment","uiPluginPrefs":{"x":false}}"#,
        )
        .unwrap();
        let saved = serde_json::to_value(load(&state)).unwrap();
        assert_eq!(saved["theme"], "parchment");
        assert_eq!(saved["uiPluginPrefs"], json!({}));
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn prefs_enforce_count_and_exact_keys_and_choices() {
        let pref = |choice: &str| json!({"enabled": true, "choice": choice});
        let mut prefs = json!({});
        for i in 0..127 {
            prefs[format!("p{i}")] = pref("a");
        }
        let longest = "a".repeat(64);
        prefs[&longest] = pref(&longest);
        assert_eq!(parse_prefs(&prefs).unwrap().len(), 128);
        prefs["extra"] = pref("a");
        assert!(parse_prefs(&prefs).is_err());
        for bad in [
            "",
            "0a",
            "X",
            "a_b",
            "a ",
            "a中",
            "constructor",
            "prototype",
            &"a".repeat(65),
        ] {
            assert!(
                parse_prefs(&json!({(bad): pref("a")})).is_err(),
                "id: {bad}"
            );
            assert!(
                parse_prefs(&json!({"x": pref(bad)})).is_err(),
                "choice: {bad}"
            );
        }
        for path in ["none", r"C:\图片\迎春.JPG", "/tmp/梅花.webp"] {
            assert!(parse_prefs(&json!({"pideck.appearance.background": pref(path)})).is_ok());
        }
        for path in [
            "",
            "a.png",
            "https://example.org/a.png",
            "//host/a.png",
            "/tmp/a.svg",
            "/tmp/\na.png",
        ] {
            assert!(parse_prefs(&json!({"pideck.appearance.background": pref(path)})).is_err());
        }
        for value in ["0", "88", "100", "101", "-1", "05", "", "30.5"] {
            assert_eq!(
                parse_prefs(&json!({"pideck.appearance.transparency": pref(value)})).is_ok(),
                matches!(value, "0" | "88" | "100")
            );
        }
        for choice in ["bright-white", "light", "parchment", "spring-red", "dark"] {
            assert!(parse_prefs(&json!({"pideck.theme": pref(choice)})).is_ok());
        }
        for choice in ["off", "normal", "ultimate"] {
            assert!(parse_prefs(&json!({"pideck.motion": pref(choice)})).is_ok());
        }
        assert!(parse_prefs(&json!({"pideck.theme": pref(" light ")})).is_err());
        for good in [
            "default",
            "MiSans",
            "Microsoft YaHei UI",
            "霞鹜文楷",
            "Maple Mono NF CN",
        ] {
            assert!(
                parse_prefs(&json!({"pideck.appearance.font-sans": pref(good)})).is_ok(),
                "{good}"
            );
        }
        for bad in [
            "",
            " MiSans",
            "MiSans ",
            "Mi\"Sans",
            "Mi'Sans",
            "a\\b",
            "a;b",
            "a{b}",
            "字\n体",
            &"字".repeat(81),
        ] {
            assert!(
                parse_prefs(&json!({"pideck.appearance.font-mono": pref(bad)})).is_err(),
                "{bad:?}"
            );
        }
        assert!(parse_prefs(&json!({"pideck.appearance.theme": pref("off")})).is_err());
        assert!(parse_prefs(&json!({"pideck.appearance.motion": pref("dark")})).is_err());
        assert!(parse_prefs(&json!({"pideck.appearance.theme": pref("dark")})).is_ok());
    }

    #[test]
    fn limits_apply_before_parsing_and_include_invalid_json_in_byte_budget() {
        let state = temp_state();
        let dir = state.join("ui-plugins");
        fs::create_dir(&dir).unwrap();
        let full = format!("{{}}{}", " ".repeat(MAX_FILE_BYTES as usize - 2));
        fs::write(dir.join("a.json"), format!("{full} ")).unwrap();
        fs::write(dir.join("b.json"), " ".repeat(full.len())).unwrap();
        let count = MAX_TOTAL_BYTES / MAX_FILE_BYTES - 1;
        for i in 0..count {
            fs::write(dir.join(format!("c{i}.json")), &full).unwrap();
        }
        fs::write(dir.join("z.json"), "{}").unwrap();
        let result = discover(&state);
        assert_eq!(result.manifests.len(), count as usize);
        assert_eq!(result.errors.len(), 3);
        assert!(result.errors[0].contains("a.json：文件超过"));
        assert!(result.errors[1].contains("b.json：JSON 格式错误"));
        assert!(result.errors[2].contains("z.json：清单读取总量"));
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn directory_cap_counts_all_entries_and_file_cap_keeps_first_sorted_names() {
        let state = temp_state();
        let dir = state.join("ui-plugins");
        fs::create_dir(&dir).unwrap();
        for i in (0..=MAX_FILES).rev() {
            fs::write(
                dir.join(format!("{i:03}.json")),
                json!({"i": i}).to_string(),
            )
            .unwrap();
        }
        for i in MAX_FILES + 1..MAX_ENTRIES {
            fs::write(dir.join(format!("{i}.txt")), "").unwrap();
        }
        let result = discover(&state);
        assert_eq!(result.manifests.len(), MAX_FILES);
        assert_eq!(result.manifests[MAX_FILES - 1]["i"], MAX_FILES - 1);
        assert_eq!(result.errors.len(), 1);
        fs::write(dir.join("extra.txt"), "").unwrap();
        let overflow = discover(&state);
        assert!(overflow.manifests.is_empty());
        assert!(overflow.errors[0].contains("已跳过整个目录"));
        fs::remove_dir_all(state).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn neither_directory_nor_file_symlinks_are_followed() {
        use std::os::unix::fs::symlink;
        let state = temp_state();
        let dir = state.join("ui-plugins");
        let other = state.join("other");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("external.json"), "{}").unwrap();
        symlink(&other, &dir).unwrap();
        let linked = discover(&state);
        assert!(linked.manifests.is_empty());
        assert_eq!(linked.errors.len(), 1);
        fs::remove_file(&dir).unwrap();
        fs::create_dir(&dir).unwrap();
        symlink(other.join("external.json"), dir.join("a.json")).unwrap();
        fs::write(dir.join("b.json"), r#"{"safe": true}"#).unwrap();
        let result = discover(&state);
        assert_eq!(result.manifests, vec![json!({"safe": true})]);
        assert!(result.errors[0].contains("a.json"));
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn manifests_are_sorted_and_object_only_without_registry_validation() {
        let state = temp_state();
        let dir = state.join("ui-plugins");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("z.json"), r#"{"id":"same","version":99}"#).unwrap();
        fs::write(dir.join("b.json"), "[").unwrap();
        fs::write(dir.join("c.json"), "[]").unwrap();
        fs::write(dir.join("a.json"), r#"{"id":"same"}"#).unwrap();
        fs::write(dir.join("ignored.txt"), "{}").unwrap();
        let view = settings_payload(&state, &state);
        let plugins = &view["uiPlugins"];
        assert_eq!(
            plugins["manifests"],
            json!([{"id":"same"}, {"id":"same","version":99}])
        );
        let errors = plugins["errors"].as_array().unwrap();
        assert_eq!(errors.len(), 2);
        assert!(errors[0].as_str().unwrap().contains("b.json"));
        assert!(errors[1].as_str().unwrap().contains("c.json"));
        fs::remove_dir_all(state).unwrap();
    }
}
