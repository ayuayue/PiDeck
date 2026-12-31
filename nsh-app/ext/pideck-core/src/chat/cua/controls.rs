//! v3 may reuse a ref even when the control's meaning changes. Only the latest
//! approved tree issues usable refs. Keep no field values in the approval cache.
use super::Action;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const EXPIRED: &str = "控件编号已过期或不属于此窗口，请重新调用 cua_tree";
pub(super) const CHANGED: &str = "控件已变化，未执行操作，请停止本轮并重新确认目标";

fn fingerprint(element: &Value) -> [u8; 32] {
    Sha256::digest(element.to_string().as_bytes()).into()
}

struct Control {
    raw: String,
    role: Value,
    label: Value,
    digest: [u8; 32],
}

pub(super) struct Snapshot {
    query: Value,
    controls: HashMap<String, Control>,
}

impl Snapshot {
    pub(super) fn capture(query: Value, token: &str, tree: &mut Value) -> Self {
        let mut controls = HashMap::new();
        for element in tree["elements"].as_array_mut().into_iter().flatten() {
            let Some(raw) = element["ref"].as_str() else {
                continue;
            };
            let alias = format!("{token}:{raw}");
            controls.insert(
                alias.clone(),
                Control {
                    raw: raw.into(),
                    role: element["role"].clone(),
                    label: element["label"].clone(),
                    digest: fingerprint(element),
                },
            );
            element["ref"] = json!(alias);
        }
        Self { query, controls }
    }
}

pub(super) struct Check {
    pub(super) query: Value,
    digest: [u8; 32],
}

impl Action {
    pub(super) fn bind_control(&mut self, snapshot: Option<&Snapshot>) -> Result<(), String> {
        let Some(alias) = self.command["ref"].as_str() else {
            return Ok(());
        };
        let snapshot = snapshot
            .filter(|s| {
                s.query["window"] == self.command["window"] && s.query["app"] == self.command["app"]
            })
            .ok_or(EXPIRED)?;
        let control = snapshot.controls.get(alias).ok_or(EXPIRED)?;
        if self.command.get("menu").is_some()
            || self.command.get("role").is_some_and(|v| v != &control.role)
            || self
                .command
                .get("label")
                .is_some_and(|v| v != &control.label)
        {
            return Err("控件编号与选择条件冲突，请只使用最新的 ref".into());
        }
        let detail = self.prompt["detail"].as_str().unwrap_or_default();
        let label = control.label.as_str().unwrap_or("无名称");
        let name = label.chars().take(120).collect::<String>();
        let suffix = if name.len() < label.len() { "…" } else { "" };
        self.prompt["detail"] = json!(format!(
            "{detail}\n核对目标：{} · {}{suffix}（执行前在本机复查原控件树，不回传）",
            control.role,
            json!(name)
        ));
        self.command["ref"] = json!(control.raw);
        // Do not allow the driver to fall back to a different selector.
        self.command.as_object_mut().unwrap().remove("role");
        self.command.as_object_mut().unwrap().remove("label");
        self.check = Some(Check {
            query: snapshot.query.clone(),
            digest: control.digest,
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refs_are_bound_to_the_read_and_only_match_one_unchanged_control() {
        let query = json!({"do":"tree","app":"10","window":1,"role":"Button"});
        let original = json!({"window":{"window":1,"title":"Document"},"elements":[
            {"ref":"e1","role":"Button","label":"Save","at":[0,0,30,20],"value":"private"}
        ]});
        let mut tree = original.clone();
        let snapshot = Snapshot::capture(query.clone(), "7", &mut tree);
        let alias = &tree["elements"][0]["ref"];
        let bind = |args: Value| {
            let mut action = Action {
                command: args,
                prompt: json!({}),
                identity: None,
                check: None,
            };
            action.bind_control(Some(&snapshot))?;
            Ok::<_, String>(action)
        };
        let args = json!({"do":"press","app":"10","window":1,"ref":alias,"label":"Save"});
        for (key, value) in [
            ("window", json!(2)),
            ("app", json!("9")),
            ("ref", json!("e1")),
            ("ref", json!("6:e1")),
            ("label", json!("Delete")),
            ("menu", json!("File")),
        ] {
            let mut bad = args.clone();
            bad[key] = value;
            assert!(bind(bad).is_err());
        }
        let action = bind(args).unwrap();
        assert_eq!(action.command["ref"], "e1");
        assert!(action.command.get("label").is_none());
        let check = action.check.unwrap();
        assert_eq!(check.query, query);
        let verify = |tree: &Value| check.verify(&action.command, &json!("Document"), tree);
        verify(&original).unwrap();
        for key in ["role", "label", "at", "value", "ref"] {
            let mut changed = original.clone();
            changed["elements"][0][key] = json!("new");
            assert!(verify(&changed).is_err());
        }
        let mut changed = original.clone();
        changed["window"]["title"] = json!("Other");
        assert!(verify(&changed).is_err());
        let mut duplicates = original.clone();
        let elements = duplicates["elements"].as_array_mut().unwrap();
        elements.push(elements[0].clone());
        assert!(verify(&duplicates).is_err());
        assert!(verify(&json!({})).is_err());
    }
}

impl Check {
    pub(super) fn verify(
        &self,
        command: &Value,
        title: &Value,
        tree: &Value,
    ) -> Result<(), String> {
        if tree["window"]["window"] != command["window"] || &tree["window"]["title"] != title {
            return Err(CHANGED.into());
        }
        let mut candidates = tree["elements"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|e| e["ref"] == command["ref"]);
        if candidates
            .next()
            .is_none_or(|e| fingerprint(e) != self.digest)
            || candidates.next().is_some()
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}
