//! v3 may reuse a ref even when the control's meaning changes. Only the latest
//! approved tree issues usable refs. Keep no field values in the approval cache.
use super::Action;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const UNRESOLVED: &str =
    "未能唯一定位控件。请用 cua_tree 核对目标并指定明确的 ref，不要改用坐标点击。";
const EXPIRED: &str = "控件编号已过期或不属于此窗口，请重新调用 cua_tree";
pub(super) const CHANGED: &str = "控件已变化，未执行操作，请停止本轮并重新确认目标";

fn fingerprint(element: &Value) -> [u8; 32] {
    Sha256::digest(element.to_string().as_bytes()).into()
}

// Only an adjacent tree → scroll → tree can tell us anything about that step.
// Window IDs are unique within a listing; a new listing clears this state.
#[derive(Default)]
pub(super) enum ScrollCheck {
    #[default]
    Idle,
    Read(u64, [u8; 32]),
    Scrolled(u64, [u8; 32]),
}

impl ScrollCheck {
    pub(super) fn observe(&mut self, command: &Value, result: &mut Value) {
        let previous = std::mem::take(self);
        let Some(window) = command["window"].as_u64() else {
            return;
        };
        if command["do"] == "scroll" {
            if let Self::Read(id, digest) = previous
                && id == window
            {
                *self = Self::Scrolled(id, digest);
            }
            return;
        }
        if command["do"] != "tree" {
            return;
        }
        if let Some(obj) = result.as_object_mut() {
            obj.remove("scrollObservation");
        }
        if command.get("role").is_some()
            || command.get("label").is_some()
            || result["truncated"] == true
            || !result["elements"]
                .as_array()
                .is_some_and(|items| !items.is_empty())
        {
            return;
        }
        // Compare before refs acquire per-call aliases. A changed tree is not proof of motion.
        let digest = fingerprint(&result["elements"]);
        if matches!(previous, Self::Scrolled(id, old) if id == window && old == digest) {
            result["scrollObservation"] = json!("controlsUnchanged");
        }
        *self = Self::Read(window, digest);
    }
}

struct Control {
    raw: String,
    role: Value,
    label: Value,
    at: Value,
    digest: [u8; 32],
    value: Option<[u8; 32]>,
}

pub(super) struct Snapshot {
    query: Value,
    controls: HashMap<String, Option<Control>>,
    complete: bool,
    pub(super) verified: Option<Replacement>,
}

impl Snapshot {
    pub(super) fn refresh(&self, command: &Value) -> Option<Replacement> {
        if self.query == *command {
            self.verified.clone()
        } else {
            None
        }
    }

    fn get(&self, alias: &str) -> Option<&Control> {
        self.controls.get(alias)?.as_ref()
    }

    pub(super) fn capture(query: Value, token: &str, tree: &mut Value) -> Self {
        let mut controls = HashMap::new();
        for element in tree["elements"].as_array_mut().into_iter().flatten() {
            let Some(raw) = element["ref"].as_str() else {
                continue;
            };
            let alias = format!("{token}:{raw}");
            // A duplicated driver ref has no unique baseline for a later wait or action.
            controls
                .entry(alias.clone())
                .and_modify(|entry| *entry = None)
                .or_insert_with(|| {
                    Some(Control {
                        raw: raw.into(),
                        role: element["role"].clone(),
                        label: element["label"].clone(),
                        at: element["at"].clone(),
                        digest: fingerprint(element),
                        value: element["value"]
                            .as_str()
                            .map(|_| fingerprint(&element["value"])),
                    })
                });
            element["ref"] = json!(alias);
        }
        // A skipped or duplicated ref must not make a name look unique.
        let complete = query.get("role").is_none()
            && query.get("label").is_none()
            && tree["truncated"] != true
            && tree["elements"]
                .as_array()
                .is_some_and(|items| items.len() == controls.len());
        Self {
            query,
            controls,
            complete,
            verified: None,
        }
    }
}

// Match locally against complete reads only. A driver filter is not a wait condition.
pub(super) enum Wait {
    Present(String),
    Gone(String),
    Text {
        raw: Value,
        role: Value,
        at: Value,
        label: Value,
        value: Option<[u8; 32]>,
    },
}

impl Wait {
    pub(super) fn bind(
        args: &Value,
        query: &Value,
        snapshot: Option<&Snapshot>,
    ) -> Result<Option<Self>, String> {
        if let Some(label) = args["waitForLabel"].as_str() {
            return Ok(Some(Self::Present(label.into())));
        }
        if let Some(label) = args["waitUntilGone"].as_str() {
            return Ok(Some(Self::Gone(label.into())));
        }
        let Some(alias) = args["waitForTextChange"].as_str() else {
            return Ok(None);
        };
        let control = snapshot
            .filter(|s| s.query == *query)
            .and_then(|s| s.get(alias))
            .filter(|c| {
                c.role.is_string()
                    && c.at[0].is_number()
                    && c.at[1].is_number()
                    && (c.label.is_string() || c.value.is_some())
            })
            .ok_or(EXPIRED)?;
        Ok(Some(Self::Text {
            raw: json!(control.raw),
            role: control.role.clone(),
            at: control.at.clone(),
            label: control.label.clone(),
            value: control.value,
        }))
    }

    pub(super) fn matched(&self, tree: &Value, previous_absence: &mut bool) -> bool {
        let Some(elements) = tree["elements"].as_array() else {
            *previous_absence = false;
            return false;
        };
        match self {
            Self::Present(label) => elements.iter().any(|e| e["label"] == label.as_str()),
            Self::Gone(label) => {
                // A loading/partial tree is not evidence that a control disappeared.
                let absent = !elements.is_empty()
                    && tree["truncated"] != true
                    && elements
                        .iter()
                        .all(|e| e["role"].is_string() && e["label"] != label.as_str());
                let confirmed = absent && *previous_absence;
                *previous_absence = absent;
                confirmed
            }
            Self::Text {
                raw,
                role,
                at,
                label,
                value,
            } => {
                let Some(e) = unique_control(tree, raw) else {
                    return false;
                };
                // Text can resize the control. Do not treat relocation, focus or a missing value as a change.
                e["role"] == *role
                    && e["at"][0] == at[0]
                    && e["at"][1] == at[1]
                    && ((label.is_string() && e["label"].is_string() && e["label"] != *label)
                        || value.is_some_and(|old| {
                            e["value"].is_string() && fingerprint(&e["value"]) != old
                        }))
            }
        }
    }
}

struct Selector {
    label: Option<Value>,
    role: Option<Value>,
}

impl Selector {
    fn matches(&self, label: &Value, role: &Value) -> bool {
        self.label.as_ref().is_none_or(|l| l == label)
            && self.role.as_ref().is_none_or(|r| r == role)
    }
}

pub(super) struct Check {
    pub(super) query: Value,
    selector: Option<Selector>,
    verified: Option<Replacement>,
    digest: [u8; 32],
}

// A field's driver ref is scoped to one query; never carry it across forms.
#[derive(Clone, Default)]
pub(super) struct Replacement {
    fields: HashMap<String, Field>,
}

#[derive(Clone)]
struct Field {
    field: [u8; 32],
    at: Value,
    expected: [u8; 32],
}

impl Replacement {
    pub(super) fn compare(&self, query: &Value, tree: &Value) -> Option<bool> {
        if tree["window"]["window"] != query["window"] {
            return None;
        }
        let mut seen = std::collections::HashSet::new();
        let mut matches = true;
        for element in tree["elements"].as_array()? {
            let Some(raw) = element["ref"].as_str() else {
                continue;
            };
            let Some(expected) = self.fields.get(raw) else {
                continue;
            };
            if !seen.insert(raw) {
                return None;
            }
            matches &= expected.compare(query, &tree["window"]["title"], element)?;
        }
        (seen.len() == self.fields.len() && !seen.is_empty()).then_some(matches)
    }
}

impl Field {
    fn compare(&self, query: &Value, title: &Value, field: &Value) -> Option<bool> {
        let signature = fingerprint(&json!([query, title, field["role"], field["label"]]));
        if signature != self.field || !field["value"].is_string() {
            return None;
        }
        // Edge can shift a named field by one logical point after IME input.
        // Never tolerate resizing, anonymous relocation or a changed role/ref/label.
        let at = &field["at"];
        if at != &self.at
            && (field["label"].as_str()?.trim().is_empty()
                || at.as_array()?.len() != 4
                || at[2] != self.at[2]
                || at[3] != self.at[3]
                || (at[0].as_f64()? - self.at[0].as_f64()?).abs() > 1.0
                || (at[1].as_f64()? - self.at[1].as_f64()?).abs() > 1.0)
        {
            return None;
        }
        Some(fingerprint(&field["value"]) == self.expected)
    }
}

fn only<T>(mut matches: impl Iterator<Item = T>) -> Option<T> {
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

fn unique_control<'a>(tree: &'a Value, raw: &Value) -> Option<&'a Value> {
    only(
        tree["elements"]
            .as_array()?
            .iter()
            .filter(|e| &e["ref"] == raw),
    )
}

impl Action {
    pub(super) fn bind_control(
        &mut self,
        snapshot: Option<&Snapshot>,
    ) -> Result<Option<Replacement>, String> {
        if !matches!(self.command["do"].as_str(), Some("press" | "type" | "key")) {
            return Ok(None);
        }
        let alias = self.command["ref"].as_str();
        let selector = Selector {
            label: self.command.get("label").cloned(),
            role: self.command.get("role").cloned(),
        };
        if alias.is_none() && selector.label.is_none() && selector.role.is_none() {
            return Ok(None);
        }
        if self.command.get("menu").is_some() {
            return Err("菜单路径不能与控件选择条件混用".into());
        }
        let snapshot = snapshot
            .filter(|s| {
                s.query["window"] == self.command["window"] && s.query["app"] == self.command["app"]
            })
            .ok_or(if alias.is_some() { EXPIRED } else { UNRESOLVED })?;
        let control = if let Some(alias) = alias {
            let control = snapshot.get(alias).ok_or(EXPIRED)?;
            if !selector.matches(&control.label, &control.role) {
                return Err("控件编号与选择条件冲突，请只使用最新的 ref".into());
            }
            control
        } else {
            if !snapshot.complete {
                return Err(UNRESOLVED.into());
            }
            only(
                snapshot
                    .controls
                    .values()
                    .flatten()
                    .filter(|c| selector.matches(&c.label, &c.role)),
            )
            .filter(|c| !c.raw.is_empty())
            .ok_or(UNRESOLVED)?
        };
        let selector = alias.is_none().then_some(selector);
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
            verified: snapshot.verified.clone(),
            selector,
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
            .map(|w| {
                let mut form = snapshot.verified.clone().unwrap_or_default();
                // Editing a field again supersedes its old value, not its neighbours.
                form.fields.insert(
                    control.raw.clone(),
                    Field {
                        field: fingerprint(&json!([
                            snapshot.query,
                            w["title"],
                            control.role,
                            control.label
                        ])),
                        at: control.at.clone(),
                        expected: fingerprint(&self.command["text"]),
                    },
                );
                form
            });
        Ok(replacement)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scroll_observations_require_adjacent_full_reads_of_the_same_window() {
        let read = json!({"do":"tree","window":7});
        let scroll = json!({"do":"scroll","window":7,"dy":96});
        let tree = json!({"elements":[{"ref":"e1","role":"Button","at":[20,30,10,10]}]});
        let mut check = ScrollCheck::default();
        for (query, partial) in [
            (json!({"do":"tree","window":7,"label":"OK"}), tree.clone()),
            (
                json!({"do":"tree","window":7,"role":"Button"}),
                tree.clone(),
            ),
            (json!({"do":"tree","window":8}), tree.clone()),
            (read.clone(), json!({"elements":[]})),
            (
                read.clone(),
                json!({"elements":tree["elements"],"truncated":true}),
            ),
        ] {
            check.observe(&read, &mut tree.clone());
            check.observe(&scroll, &mut Value::Null);
            let mut result = partial;
            result["scrollObservation"] = json!("untrusted");
            check.observe(&query, &mut result);
            assert!(result.get("scrollObservation").is_none());
            check.observe(&scroll, &mut Value::Null);
            let mut next = tree.clone();
            check.observe(&read, &mut next);
            assert_eq!(next, tree);
        }
        for extra in [
            scroll.clone(),
            json!({"do":"status"}),
            json!({"do":"scroll","window":8}),
        ] {
            check.observe(&scroll, &mut Value::Null);
            check.observe(&extra, &mut Value::Null);
            let mut next = tree.clone();
            check.observe(&read, &mut next);
            assert_eq!(next, tree);
        }
    }

    #[test]
    fn disappearance_needs_two_consecutive_nonempty_complete_reads() {
        let wait = Wait::Gone("Loading".into());
        let absent = json!({"elements":[{"role":"Button","label":"Done"}]});
        let mut previous = false;
        for interrupted in [
            json!({"elements":[]}),
            json!({"elements":[{"role":"Button"}],"truncated":true}),
            json!({"elements":[{"role":"Button","label":"Loading"}]}),
        ] {
            assert!(!wait.matched(&absent, &mut previous));
            assert!(!wait.matched(&interrupted, &mut previous));
        }
        assert!(!wait.matched(&absent, &mut previous));
        assert!(wait.matched(&absent, &mut previous));
    }

    #[test]
    fn text_wait_requires_a_unique_current_ref_and_a_readable_change() {
        let query = json!({"do":"tree","window":7});
        let args = json!({"waitForTextChange":"1:e1"});
        let field =
            json!({"ref":"e1","role":"Button","at":[10,5,60,30],"label":"Load","value":"old"});
        let mut tree = json!({"elements":[field]});
        let baseline = Snapshot::capture(query.clone(), "1", &mut tree.clone());
        let bind = |snapshot: &Snapshot| Wait::bind(&args, &query, Some(snapshot));
        let wait = bind(&baseline).unwrap().unwrap();
        assert!(Wait::bind(&args, &json!({"do":"tree","window":8}), Some(&baseline)).is_err());
        assert!(bind(&Snapshot::capture(query.clone(), "2", &mut tree.clone())).is_err());
        let matches = |tree: &Value| wait.matched(tree, &mut false);
        for (key, value) in [
            ("at", json!([11, 5, 60, 30])),
            ("role", json!("TextField")),
            ("ref", json!("e2")),
        ] {
            let mut other = tree.clone();
            other["elements"][0][key] = value;
            other["elements"][0]["label"] = json!("Done");
            assert!(!matches(&other));
        }
        tree["elements"][0]["value"] = Value::Null;
        assert!(!matches(&tree));
        tree["elements"][0]["label"] = json!("Done");
        assert!(matches(&tree));
        tree["elements"].as_array_mut().unwrap().push(field);
        assert!(!matches(&tree));
        assert!(bind(&Snapshot::capture(query.clone(), "1", &mut tree)).is_err());
    }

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
                ..Action::default()
            };
            action.bind_control(Some(&snapshot)).unwrap()
        };
        assert!(bind(false).is_none());
        let check = bind(true).unwrap();
        assert_eq!(check.compare(&query, &tree), Some(false));
        tree["elements"][0]["value"] = json!("新值");
        assert_eq!(check.compare(&query, &tree), Some(true));
        for (at, expected) in [
            (json!([0, -1, 30, 20]), Some(true)),
            (json!([0, -2, 30, 20]), None),
            (json!([0, 0, 30, 21]), None),
        ] {
            let mut shifted = tree.clone();
            shifted["elements"][0]["at"] = at;
            assert_eq!(check.compare(&query, &shifted), expected);
        }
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
    fn editing_again_keeps_other_fields_and_rejects_ambiguous_readback() {
        let query = json!({"do":"tree","app":"10","window":1});
        let mut tree = json!({"window":{"window":1,"title":"Form"},"elements":[
            {"ref":"e1","role":"TextField","label":"Name","at":[0,0,30,20],"value":""},
            {"ref":"e2","role":"TextField","label":"City","at":[0,25,30,20],"value":""}
        ]});
        let mut snapshot = Snapshot::capture(query.clone(), "0", &mut tree.clone());
        for (i, (index, value)) in [(0, "First"), (1, "City"), (0, "Revised")]
            .into_iter()
            .enumerate()
        {
            let mut action = Action {
                command: json!({"do":"type","app":"10","window":1,"ref":format!("{i}:e{}",index+1),"text":value,"replace":true}),
                prompt: json!({}),
                identity: Some(json!({"title":"Form"})),
                ..Action::default()
            };
            let form = action.bind_control(Some(&snapshot)).unwrap().unwrap();
            tree["elements"][index]["value"] = json!(value);
            assert_eq!(form.compare(&query, &tree), Some(true));
            snapshot = Snapshot::capture(query.clone(), &(i + 1).to_string(), &mut tree.clone());
            snapshot.verified = Some(form);
        }
        let form = snapshot.refresh(&query).unwrap();
        assert_eq!(form.fields.len(), 2);
        assert!(snapshot.refresh(&json!({"do":"tree","window":2})).is_none());
        tree["elements"][1]["value"] = json!("Changed");
        assert_eq!(form.compare(&query, &tree), Some(false));
        let city = tree["elements"].as_array_mut().unwrap().pop().unwrap();
        assert_eq!(form.compare(&query, &tree), None);
        tree["elements"]
            .as_array_mut()
            .unwrap()
            .extend([city.clone(), city]);
        assert_eq!(form.compare(&query, &tree), None);
    }

    #[test]
    fn named_actions_use_one_exact_control_and_recheck_uniqueness() {
        let mut tree = json!({"window":{"window":1,"title":"Document"},"elements":[
            {"ref":"e1","role":"Button","label":"Save"},
            {"ref":"e2","role":"TextField","label":"Save as"}
        ]});
        let query = json!({"do":"tree","app":"10","window":1});
        let bind = |tree: &Value, query: &Value, mut command: Value| {
            let snapshot = Snapshot::capture(query.clone(), "7", &mut tree.clone());
            command["app"] = json!("10");
            command["window"] = json!(1);
            let mut action = Action {
                command,
                prompt: json!({}),
                ..Action::default()
            };
            action.bind_control(Some(&snapshot))?;
            Ok::<_, String>(action)
        };
        let press = json!({"do":"press","label":"Save"});
        let mut other = query.clone();
        other["window"] = json!(2);
        assert!(bind(&tree, &other, press.clone()).is_err());
        let action = bind(&tree, &query, press.clone()).unwrap();
        assert_eq!(
            action.command,
            json!({"do":"press","app":"10","window":1,"ref":"e1"})
        );
        let verify = |tree: &Value| {
            action
                .check
                .as_ref()
                .unwrap()
                .verify(&action.command, &json!("Document"), tree)
        };
        verify(&tree).unwrap();
        for args in [
            json!({"do":"press","label":"save"}),
            json!({"do":"type","label":"Save as","role":"Button"}),
        ] {
            assert!(bind(&tree, &query, args).is_err());
        }
        let by_role = json!({"do":"type","role":"TextField","text":"test"});
        assert_eq!(bind(&tree, &query, by_role).unwrap().command["ref"], "e2");
        let mut filtered = query.clone();
        filtered["role"] = json!("Button");
        assert!(bind(&tree, &filtered, press.clone()).is_err());
        let mut partial = tree.clone();
        partial["truncated"] = json!(true);
        assert!(bind(&partial, &query, press.clone()).is_err());
        assert!(verify(&partial).is_err());
        tree["elements"][1]["label"] = json!("Save");
        assert!(bind(&tree, &query, press.clone()).is_err());
        assert!(verify(&tree).is_err());
        let key = json!({"do":"key","label":"Save","role":"TextField","key":"End"});
        assert_eq!(bind(&tree, &query, key).unwrap().command["ref"], "e2");
        for raw in [Value::Null, json!("e1")] {
            tree["elements"][1]["ref"] = raw;
            assert!(bind(&tree, &query, press.clone()).is_err());
        }
        assert!(
            bind(&tree, &query, json!({"do":"tree","label":"Save"}))
                .unwrap()
                .check
                .is_none()
        );
        assert!(
            bind(
                &tree,
                &query,
                json!({"do":"press","menu":"File","label":"Save"})
            )
            .is_err()
        );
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
                ..Action::default()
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
    pub(super) fn submission(
        &self,
        command: &Value,
        identity: &Value,
        tree: &Value,
    ) -> Option<super::submission::Submission> {
        self.verified.as_ref()?;
        if command["do"] != "press" {
            return None;
        }
        let button = unique_control(tree, &command["ref"])?;
        super::submission::Submission::capture(identity, &self.query, button, tree)
    }

    pub(super) fn verify(
        &self,
        command: &Value,
        title: &Value,
        tree: &Value,
    ) -> Result<(), String> {
        if tree["window"]["window"] != command["window"] || &tree["window"]["title"] != title {
            return Err(CHANGED.into());
        }
        // A button can stay unchanged while the user or app edits earlier fields.
        if self
            .verified
            .as_ref()
            .is_some_and(|field| field.compare(&self.query, tree) != Some(true))
        {
            return Err(CHANGED.into());
        }
        if let Some(selector) = &self.selector {
            let elements = tree["elements"].as_array().ok_or(CHANGED)?;
            let matches = elements
                .iter()
                .filter(|e| selector.matches(&e["label"], &e["role"]));
            if tree["truncated"] == true || only(matches).is_none() {
                return Err(CHANGED.into());
            }
        }
        if unique_control(tree, &command["ref"]).is_none_or(|e| fingerprint(e) != self.digest) {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}
