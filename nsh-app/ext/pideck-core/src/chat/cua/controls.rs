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
    at: Value,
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
                    at: element["at"].clone(),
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

// Compare only the very next authorized read. Appending text has no known final value.
pub(super) struct Replacement {
    raw: String,
    field: [u8; 32],
    expected: [u8; 32],
}

impl Replacement {
    pub(super) fn compare(&self, query: &Value, tree: &Value) -> Option<bool> {
        if tree["window"]["window"] != query["window"] {
            return None;
        }
        let field = unique_control(tree, &json!(self.raw))?;
        let signature = fingerprint(&json!([
            query,
            tree["window"]["title"],
            field["role"],
            field["label"],
            field["at"]
        ]));
        if signature != self.field || !field["value"].is_string() {
            return None;
        }
        Some(fingerprint(&field["value"]) == self.expected)
    }
}

fn unique_control<'a>(tree: &'a Value, raw: &Value) -> Option<&'a Value> {
    let mut matches = tree["elements"]
        .as_array()?
        .iter()
        .filter(|e| &e["ref"] == raw);
    let field = matches.next()?;
    matches.next().is_none().then_some(field)
}

impl Action {
    pub(super) fn bind_control(
        &mut self,
        snapshot: Option<&Snapshot>,
    ) -> Result<Option<Replacement>, String> {
        let Some(alias) = self.command["ref"].as_str() else {
            return Ok(None);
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
        let replacement = self
            .identity
            .as_ref()
            .filter(|w| {
                self.command["do"] == "type"
                    && self.command["replace"] == true
                    && super::valid_caption(w)
                    && control.role.is_string()
                    && control
                        .at
                        .as_array()
                        .is_some_and(|a| a.len() == 4 && a.iter().all(Value::is_number))
            })
            .map(|w| Replacement {
                raw: control.raw.clone(),
                field: fingerprint(&json!([
                    snapshot.query,
                    w["title"],
                    control.role,
                    control.label,
                    control.at
                ])),
                expected: fingerprint(&self.command["text"]),
            });
        Ok(replacement)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacement_requires_the_same_query_window_and_unique_field() {
        let query = json!({"do":"tree","app":"10","window":1});
        let mut tree = json!({"window":{"window":1,"title":"Document"},"elements":[
            {"ref":"e1","role":"TextField","label":"Name","at":[0,0,30,20],"value":"old"}
        ]});
        let mut sent = tree.clone();
        let snapshot = Snapshot::capture(query.clone(), "7", &mut sent);
        let bind = |replace| {
            let mut action = Action {
                command: json!({"do":"type","app":"10","window":1,"ref":"7:e1","text":"新值","replace":replace}),
                prompt: json!({}),
                identity: Some(json!({"title":"Document"})),
                check: None,
            };
            action.bind_control(Some(&snapshot)).unwrap()
        };
        assert!(bind(false).is_none());
        let check = bind(true).unwrap();
        assert_eq!(check.compare(&query, &tree), Some(false));
        tree["elements"][0]["value"] = json!("新值");
        assert_eq!(check.compare(&query, &tree), Some(true));
        for key in ["app", "window", "role"] {
            let mut other = query.clone();
            other[key] = json!("other");
            assert_eq!(check.compare(&other, &tree), None);
        }
        for key in ["ref", "label", "role", "at", "value"] {
            let mut other = tree.clone();
            other["elements"][0][key] = Value::Null;
            assert_eq!(check.compare(&query, &other), None);
        }
        for key in ["title", "window"] {
            let mut other = tree.clone();
            other["window"][key] = Value::Null;
            assert_eq!(check.compare(&query, &other), None);
        }
        let fields = tree["elements"].as_array_mut().unwrap();
        fields.push(fields[0].clone());
        assert_eq!(check.compare(&query, &tree), None);
    }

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
        if unique_control(tree, &command["ref"]).is_none_or(|e| fingerprint(e) != self.digest) {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}
