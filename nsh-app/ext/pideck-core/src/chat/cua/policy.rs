//! Match only the platform application identifier, never a caption or display name.
use super::{Value, eligible, json};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Rule {
    Ask,
    Block,
    Allow,
}

#[derive(Clone, Default, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Policy {
    pub auto_read: bool,
    rules: BTreeMap<String, Rule>,
}

pub(super) fn executable(name: &str) -> Option<String> {
    identifier(std::env::consts::OS, name)
}

fn identifier(os: &str, name: &str) -> Option<String> {
    let valid = match os {
        "windows" => name.len() > 4 && name.to_ascii_lowercase().ends_with(".exe"),
        "linux" => !matches!(name, "" | "." | "..") && name.len() <= 255,
        "macos" => {
            name.contains('.')
                && name.split('.').all(|s| {
                    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
        }
        _ => false,
    };
    (valid
        && name.trim() == name
        && name.encode_utf16().count() <= 255
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !name.contains(char::is_control))
    .then(|| {
        if os == "windows" {
            name.to_lowercase()
        } else {
            name.to_owned()
        }
    })
}

impl Policy {
    pub fn parse(value: Value) -> Result<Self, String> {
        let invalid = "无效的电脑操作权限，请使用完整的进程文件名";
        let mut policy: Self = serde_json::from_value(value).map_err(|_| invalid)?;
        for (name, rule) in std::mem::take(&mut policy.rules) {
            if policy
                .rules
                .insert(executable(&name).ok_or(invalid)?, rule)
                .is_some()
            {
                return Err(invalid.into());
            }
        }
        Ok(policy)
    }

    pub fn rule(&self, app: &Value) -> Option<Rule> {
        let Some(name) = app["bundle"].as_str().and_then(executable) else {
            return Some(Rule::Block);
        };
        self.rules.get(&name).copied()
    }

    pub fn with_allow(&self, app: &str) -> Result<Self, String> {
        let mut next = self.clone();
        next.rules.insert(
            executable(app).ok_or("无效的电脑操作权限，请使用完整的进程文件名")?,
            Rule::Allow,
        );
        Ok(next)
    }

    // Keep the original identity locally for approval and the driver's preflight check.
    pub fn list(&self, raw: &mut Value) -> Result<Value, String> {
        let apps = raw["apps"].as_array_mut().ok_or("驱动没有返回窗口列表")?;
        apps.retain(|app| eligible(app) && self.rule(app) != Some(Rule::Block));
        // Keep unavailable handles for new-window detection, not for targeting or grants.
        for app in apps.iter_mut() {
            let pid = app["pid"].clone();
            for window in app
                .get_mut("windows")
                .and_then(Value::as_array_mut)
                .into_iter()
                .flatten()
            {
                if !super::apps::available(&pid, window) {
                    *window = json!({"window":window["window"], "unavailable":true});
                }
            }
        }
        let mut visible = apps.clone();
        visible.retain_mut(|app| {
            let Some(windows) = app.get_mut("windows").and_then(Value::as_array_mut) else {
                return true;
            };
            windows.retain(|w| w["unavailable"] != true);
            !windows.is_empty()
        });
        for app in &mut visible {
            if self.rule(app) == Some(Rule::Ask) {
                let windows: Vec<_> = app["windows"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|w| w["window"].as_u64())
                    .map(|window| json!({"window":window}))
                    .collect();
                *app = json!({"app":app["app"], "windows":windows});
            }
        }
        Ok(json!({"apps":visible}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_identifiers_are_case_sensitive_and_not_paths() {
        assert_eq!(
            identifier("windows", "Notepad.EXE").as_deref(),
            Some("notepad.exe")
        );
        assert_eq!(
            identifier("macos", "com.apple.TextEdit").as_deref(),
            Some("com.apple.TextEdit")
        );
        for name in [
            "",
            "Safari",
            "com.apple.*",
            "com..editor",
            "/Applications/Edit.app",
        ] {
            assert_eq!(identifier("macos", name), None);
        }
    }

    #[test]
    fn linux_executable_is_exact_and_case_sensitive() {
        for s in ["gedit", "org.gnome.TextEditor", "TextEditor"] {
            assert_eq!(identifier("linux", s).as_deref(), Some(s));
        }
        for s in ["", "..", "/bin/gedit", "ged*", " gedit"] {
            assert_eq!(identifier("linux", s), None);
        }
    }

    #[test]
    fn exceptions_use_exact_executable_names_and_keep_captions_local() {
        let policy =
            Policy::parse(json!({"autoRead":true,"rules":{"secret.exe":"block","ask.exe":"ask"}}))
                .unwrap();
        let mut raw = json!({"apps":[
            {"pid":999999990,"app":"Normal","bundle":"notsecret.exe"},
            {"pid":999999991,"app":"Other","bundle":"secret.exe"},
            {"pid":999999992,"app":"Editor","bundle":"ask.exe","windows":[{"window":4,"title":"Private"}]},
            {"pid":999999993,"app":"Unknown"},
            {"pid":999999994,"app":"Admin","administrator":true,"bundle":"admin.exe"},
            {"pid":999999995,"app":"PiDeck","bundle":"local.exe"}
        ],"front":"Private"});
        let visible = policy.list(&mut raw).unwrap();
        assert_eq!(
            visible,
            json!({"apps":[raw["apps"][0], {"app":"Editor","windows":[{"window":4}]}]})
        );
        assert_eq!(raw["apps"].as_array().unwrap().len(), 2);
        assert_eq!(visible["apps"][0]["bundle"], "notsecret.exe");
        assert_eq!(raw["apps"][1]["windows"][0]["title"], "Private");
        for rules in [
            json!({"*.exe":"ask"}),
            json!({"a/b.exe":"block"}),
            #[cfg(not(target_os = "linux"))]
            json!({"bad":"ask"}),
            json!({"app.exe":"never"}),
            #[cfg(windows)]
            json!({"A.exe":"ask","a.exe":"block"}),
        ] {
            assert!(Policy::parse(json!({"autoRead":true,"rules":rules})).is_err());
        }
        let allowed = Policy::parse(json!({"autoRead":false,"rules":{"Notepad.EXE":"allow"}})).unwrap();
        assert_eq!(
            allowed.rule(&json!({"bundle":"notepad.exe"})),
            Some(Rule::Allow)
        );
        assert_eq!(allowed.with_allow("Other.EXE").unwrap().rules["other.exe"], Rule::Allow);
        assert!(allowed.with_allow("bad/name.exe").is_err());
        let mut listed = json!({"apps":[{"pid":1234,"app":"Notepad","bundle":"notepad.exe",
            "windows":[{"window":9,"title":"Keep visible title"}]}]});
        assert_eq!(
            allowed.list(&mut listed).unwrap()["apps"][0]["windows"][0]["title"],
            "Keep visible title"
        );
    }
}
