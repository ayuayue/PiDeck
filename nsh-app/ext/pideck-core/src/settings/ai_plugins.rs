use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

pub const INPUT: &str = "pideck.input-enhance";
pub const COMMIT: &str = "pideck.git-commit-message";
pub const PREDICTION: &str = "pideck.input-prediction";
const MAX_PROMPT: usize = 16_384;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Model {
    pub provider: String,
    pub id: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Preference {
    pub enabled: bool,
    pub model: Option<Model>,
    pub prompt: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Preferences {
    #[serde(rename = "pideck.input-enhance")]
    pub input: Preference,
    #[serde(rename = "pideck.git-commit-message")]
    pub commit: Preference,
    #[serde(rename = "pideck.input-prediction")]
    pub prediction: Preference,
}

fn clean_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 512 && id.trim() == id && !id.chars().any(char::is_control)
}

fn parse(value: &Value) -> Result<Preference, String> {
    let pref: Preference = value
        .as_object()
        .and_then(|_| serde_json::from_value(value.clone()).ok())
        .ok_or("AI 插件偏好格式无效")?;
    if pref.prompt.len() > MAX_PROMPT
        || pref
            .prompt
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    {
        return Err("AI 插件提示词过长或包含无效字符".into());
    }
    if let Some(model) = &pref.model {
        if !value["model"].is_object() || !clean_id(&model.provider) || !clean_id(&model.id) {
            return Err("AI 插件模型无效".into());
        }
    }
    Ok(pref)
}

impl Preferences {
    pub(super) fn patch(&mut self, value: &Value) -> Result<(), String> {
        for (key, entry) in value.as_object().ok_or("AI 插件偏好必须是对象")? {
            let slot = match key.as_str() {
                INPUT => &mut self.input,
                COMMIT => &mut self.commit,
                PREDICTION => &mut self.prediction,
                _ => return Err("未知 AI 插件".into()),
            };
            *slot = parse(entry)?;
        }
        Ok(())
    }
}

pub(super) fn deserialize<'de, D: Deserializer<'de>>(de: D) -> Result<Preferences, D::Error> {
    let value = Value::deserialize(de)?;
    Ok(Preferences {
        input: parse(&value[INPUT]).unwrap_or_default(),
        commit: parse(&value[COMMIT]).unwrap_or_default(),
        prediction: parse(&value[PREDICTION]).unwrap_or_default(),
    })
}
