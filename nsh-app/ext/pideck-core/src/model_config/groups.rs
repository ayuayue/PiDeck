//! Each key remains a native pi provider. Keep only non-secret relationships in a
//! sibling of `providers`, so inheritance and membership change in one atomic write.
use super::*;
use serde::{Deserialize, Serialize};

const FIELD: &str = "pideckGroups";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    parent_id: String,
    name: String,
    #[serde(default)]
    disabled: bool,
    #[serde(default)]
    inherit_base_url: bool,
    #[serde(default)]
    inherit_api: bool,
    #[serde(default)]
    inherit_headers: bool,
}

// A deleted group leaves its ID reserved: an old session must not acquire a new account.
#[derive(Default)]
pub(crate) struct Groups(BTreeMap<String, Option<Group>>);

impl Groups {
    pub(crate) fn parse(value: Option<&Value>) -> Result<Self, String> {
        let Some(value) = value else {
            return Ok(Self::default());
        };
        serde_json::from_value(value.clone())
            .map(Self)
            .map_err(|_| "models.json 密钥分组配置无效".into())
    }

    fn write(&self, root: &mut Map<String, Value>) {
        if self.0.is_empty() {
            root.remove(FIELD);
        } else {
            root.insert(FIELD.into(), json!(self.0));
        }
    }

    fn get(&self, id: &str) -> Option<&Group> {
        self.0.get(id)?.as_ref()
    }

    fn has_children(&self, id: &str) -> bool {
        self.0
            .iter()
            .any(|(key, group)| key != id && group.as_ref().is_some_and(|g| g.parent_id == id))
    }

    pub(super) fn check(&self, id: &str) -> Result<(), String> {
        match self.0.get(id) {
            Some(None) => Err("密钥分组已删除，请重新选择模型".into()),
            Some(Some(g)) if g.disabled => {
                Err(format!("密钥分组「{}」已停用，请重新选择模型", g.name))
            }
            _ => Ok(()),
        }
    }

    pub(crate) fn unavailable(&self) -> Vec<&str> {
        self.0
            .keys()
            .filter(|id| self.check(id).is_err())
            .map(String::as_str)
            .collect()
    }

    pub(crate) fn decorate(&self, models: &mut [Value]) {
        for model in models {
            let Some(id) = model["provider"].as_str() else {
                continue;
            };
            let group = self.get(id);
            let disabled = self.check(id).is_err();
            // Root providers only carry a self-entry to override the default group's name or
            // disabled flag; they are a group only while child groups exist.
            let is_child = group.is_some_and(|g| g.parent_id != id);
            if is_child || self.has_children(id) {
                let parent = json!(group.map_or(id, |g| &g.parent_id));
                model["providerName"] = parent;
                model["groupName"] = json!(group.map_or("默认分组", |g| &g.name));
            }
            if disabled {
                model["groupDisabled"] = json!(true);
            }
        }
    }
}

pub(super) fn load(dir: &Path) -> Result<Groups, String> {
    let mut diag = vec![];
    let root = read_json_file(&dir.join("models.json"), "models.json", &mut diag);
    if !diag.is_empty() {
        return Err("无法读取 models.json，无法确认密钥分组".into());
    }
    Groups::parse(root.as_ref().and_then(|v| v.get(FIELD)))
}

pub(crate) fn check_group(provider: &str) -> Result<(), String> {
    load(&pi_agent_dir())?.check(provider)
}

pub(crate) fn routing_provider(provider: &str) -> String {
    load(&pi_agent_dir())
        .ok()
        .and_then(|groups| groups.get(provider).map(|g| g.parent_id.clone()))
        .unwrap_or_else(|| provider.to_owned())
}

pub(crate) fn decorate_models(models: &mut [Value]) {
    if let Ok(groups) = load(&pi_agent_dir()) {
        groups.decorate(models);
    }
}

pub(super) fn remove(root: &mut Map<String, Value>, id: &str) -> Result<(), String> {
    let mut groups = Groups::parse(root.get(FIELD))?;
    if groups.has_children(id) {
        return Err("请先解除或删除下属密钥分组".into());
    }
    if groups.get(id).is_some() {
        groups.0.insert(id.into(), None);
        groups.write(root);
    }
    Ok(())
}

pub(super) fn update(
    root: &mut Map<String, Value>,
    providers: &mut Map<String, Value>,
    auth: &Map<String, Value>,
    payload: &Value,
    original: &str,
    id: &str,
) -> Result<(), String> {
    let mut groups = Groups::parse(root.get(FIELD))?;
    let has_children = groups.has_children(original);
    if [id, original]
        .iter()
        .any(|key| groups.0.get(*key).is_some_and(Option::is_none))
    {
        return Err("已删除的密钥分组标识不能复用".into());
    }
    let incoming = payload.get("group");
    if !has_children && groups.get(original).is_none() && incoming.is_none_or(Value::is_null) {
        return Ok(());
    }
    if id != original {
        return Err("分组使用固定标识，请修改分组名称".into());
    }
    let existing = root.get("providers").and_then(Value::as_object);
    if payload["originalId"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .is_empty()
        && (existing
            .into_iter()
            .flat_map(|m| m.keys())
            .chain(auth.keys())
            .chain(groups.0.keys())
            .any(|k| k.eq_ignore_ascii_case(id)))
    {
        return Err("供应商标识冲突，请重新添加分组".into());
    }
    if let Some(input) = incoming {
        if input.is_null() {
            groups.0.remove(id);
        } else {
            let mut g: Group =
                serde_json::from_value(input.clone()).map_err(|_| "密钥分组参数无效")?;
            g.name = g.name.trim().into();
            if g.name.is_empty() || g.name.chars().count() > 64 || has_control_char(&g.name) {
                return Err("分组名需为 1–64 个字符".into());
            }
            if g.parent_id == id {
                g.inherit_api = false;
                g.inherit_headers = false;
                g.inherit_base_url = false;
            } else if has_children
                || groups
                    .get(&g.parent_id)
                    .is_some_and(|p| p.parent_id != g.parent_id)
            {
                return Err("不支持嵌套密钥分组".into());
            }
            if (g.parent_id != id && groups.get(&g.parent_id).is_none() && g.name == "默认分组")
                || groups.0.iter().any(|(key, other)| {
                    key != id
                        && other.as_ref().is_some_and(|o| {
                            o.parent_id == g.parent_id && o.name.eq_ignore_ascii_case(&g.name)
                        })
                })
            {
                return Err("同一供应商下的分组名不能重复".into());
            }
            if g.parent_id == id && g.name == "默认分组" && !g.disabled {
                groups.0.remove(id);
            } else {
                groups.0.insert(id.into(), Some(g));
            }
        }
    }
    let parent = groups.get(id).map_or(id, |g| &g.parent_id);
    for key in [id, parent] {
        if key.eq_ignore_ascii_case("tokendance")
            || auth.get(key).is_some_and(|a| a["type"] == "oauth")
            || !providers.contains_key(key)
            || (key == parent && providers[key]["baseUrl"].as_str().is_none_or(str::is_empty))
        {
            return Err("密钥分组仅支持有接口地址的普通 API Key 供应商".into());
        }
    }
    let source = providers[parent]
        .as_object()
        .ok_or("供应商配置无效")?
        .clone();
    for (key, group) in &groups.0 {
        let Some(g) = group else { continue };
        if key == parent || g.parent_id != parent || (id != parent && key != id) {
            continue;
        }
        let dest = providers
            .get_mut(key)
            .and_then(Value::as_object_mut)
            .ok_or("分组不存在，请刷新配置")?;
        for (field, inherit) in [
            ("baseUrl", g.inherit_base_url),
            ("api", g.inherit_api),
            ("headers", g.inherit_headers),
        ] {
            if !inherit {
                continue;
            }
            if field == "headers" && source.get("baseUrl") != dest.get("baseUrl") {
                return Err("地址不同，不能继承供应商请求头".into());
            }
            if let Some(value) = source.get(field) {
                dest.insert(field.into(), value.clone());
            } else {
                dest.remove(field);
            }
        }
        if dest
            .get("baseUrl")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
        {
            return Err("请填写分组接口地址".into());
        }
    }
    groups.write(root);
    Ok(())
}
