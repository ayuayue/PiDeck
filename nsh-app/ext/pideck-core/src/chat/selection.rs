//! 网络规则可继承，pi 的模型身份始终是原生 (provider, id)。
use super::Engine;
use crate::model_config::{check_group, routing_provider};
use serde_json::{Value, json};
use std::{sync::MutexGuard, time::Duration};

pub(super) fn provider_scope(provider: &str) -> String {
    format!("provider:{}", routing_provider(provider))
}

fn default_provider() -> Option<String> {
    let settings =
        std::fs::read_to_string(crate::paths::pi_agent_dir().join("settings.json")).ok()?;
    let settings: Value = serde_json::from_str(settings.trim_start_matches('\u{feff}')).ok()?;
    settings["defaultProvider"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

// pi 可能在首次 get_state 前就把不可用的账号替换成另一个同名模型。
// 保留用户显式改选的出口，避免已停用的历史账号锁死整个会话。
pub(super) fn launch_provider(
    requested: Option<&str>,
    file: Option<&str>,
    wsl: bool,
) -> Result<Option<String>, String> {
    let provider = requested
        .map(str::to_owned)
        .or_else(|| file.and_then(crate::history::branch_provider))
        .or_else(|| if wsl { None } else { default_provider() });
    if let Some(id) = &provider {
        check_group(id)?;
    }
    Ok(provider)
}

fn verify_model(model: &Value, provider: &str, id: &str) -> Result<(), String> {
    if model["provider"] != provider || model["id"] != id {
        return Err("pi 回读的实际模型与指定模型不一致，请重新选择模型".into());
    }
    Ok(())
}

// 空回执可由 get_state 补证；明确冲突的回执不能当作成功。
pub(super) fn select_model(
    provider: &str,
    id: &str,
    request: impl Fn(Value, u64) -> Result<Value, String>,
) -> Result<Value, String> {
    check_group(provider)?;
    let ack = request(
        json!({ "type": "set_model", "provider": provider, "modelId": id }),
        15,
    )?;
    if ack["provider"]
        .as_str()
        .is_some_and(|p| !p.is_empty() && p != provider)
        || ack["id"].as_str().is_some_and(|m| !m.is_empty() && m != id)
    {
        return Err("pi set_model 返回的模型与指定模型不一致".into());
    }
    let state = request(json!({ "type": "get_state" }), 10)?;
    verify_model(&state["model"], provider, id)?;
    check_group(provider)?;
    Ok(state)
}

impl Engine {
    pub(super) fn check_open(
        &self,
        requested: Option<&str>,
        intended: Option<&str>,
        actual: Option<&str>,
    ) -> Result<(), String> {
        if let Some(provider) = requested {
            check_group(provider)?;
            if actual != requested {
                // open 只传 provider；必须等后续完整的 set_model 确认后才允许发送。
                *self.model_confirmed.lock().unwrap() = false;
            }
        } else {
            if let Some(provider) = actual {
                check_group(provider)?;
            }
            if let Some(id) = intended
                && actual != Some(id)
            {
                check_group(id)?;
                if routing_provider(id) != id || actual.is_some_and(|p| routing_provider(p) != p) {
                    return Err("pi 未恢复指定密钥分组，请重新选择模型".into());
                }
            }
        }
        Ok(())
    }

    pub(super) fn check_reuse(&self, requested: Option<&str>) -> Result<(), String> {
        let model = self.shared.lock().unwrap().model.clone();
        self.check_open(
            requested,
            None,
            model.as_ref().and_then(|m| m["provider"].as_str()),
        )
    }

    pub(super) fn check_selection(&self) -> Result<MutexGuard<'_, bool>, String> {
        let confirmed = self.model_confirmed.lock().unwrap();
        if !*confirmed {
            return Err("未确认实际模型，请重新选择模型".into());
        }
        let model = self.shared.lock().unwrap().model.clone();
        if let Some(model) = model
            && let Some(provider) = model["provider"].as_str().filter(|s| !s.is_empty())
        {
            if let Some(id) = model["id"].as_str().filter(|s| !s.is_empty()) {
                let state =
                    self.request(json!({ "type": "get_state" }), Duration::from_secs(10))?;
                verify_model(&state["model"], provider, id)?;
            }
            check_group(provider)?;
        }
        Ok(confirmed)
    }
}
