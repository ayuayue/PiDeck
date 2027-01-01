//! 仅供已完成项目校验和设备授权的远端网关调用，不经过桌面 backend 分派。
use crate::{acp, catalog, chat};
use serde_json::{Value, json};
use std::path::Path;

pub(super) fn open(body: &Value, state_dir: &Path) -> Result<Value, String> {
    let backend = body["backend"].as_str().unwrap_or_default();
    let mut result = match backend {
        "pi" => {
            let result = chat::remote::open(body, state_dir)?;
            catalog::merge_from_open(state_dir, &result);
            result
        }
        "acp" => acp::remote::open_in(body, state_dir, None)?,
        _ => return Err("不支持的会话后端".into()),
    };
    project_models(&mut result, backend, crate::model_config::decorate_models);
    Ok(result)
}

pub(super) fn action(
    backend: &str,
    engine_id: u64,
    op: &str,
    body: &Value,
) -> Result<Value, String> {
    let mut result = match backend {
        "pi" => chat::remote::action(engine_id, op, body)?,
        "acp" => acp::remote::action(engine_id, op, body)?,
        _ => return Err("不支持的会话后端".into()),
    };
    project_models(&mut result, backend, crate::model_config::decorate_models);
    if op == "model" {
        confirm_model(&result, body)?;
    }
    Ok(result)
}

fn confirm_model(reply: &Value, body: &Value) -> Result<(), String> {
    let model = &reply["state"]["model"];
    if reply["ok"] == false
        || model["groupDisabled"] == true
        || !model["provider"].is_string()
        || model["provider"] != body["provider"]
        || !model["id"].is_string()
        || model["id"] != body["modelId"]
    {
        return Err("未确认目标模型，请重新选择模型".into());
    }
    Ok(())
}

// 旧运行时的分组和收藏都可能已过期。只取展示和能力字段，收藏由网关按完整身份重算。
fn mobile_model(raw: &Value, acp: bool) -> Value {
    let mut model = json!({});
    for key in ["provider", "id", "name"] {
        if raw[key].is_string() {
            model[key] = raw[key].clone();
        }
    }
    for key in ["reasoning", "supportsImages"] {
        if raw[key].is_boolean() {
            model[key] = raw[key].clone();
        }
    }
    if !acp {
        for key in ["providerName", "groupName"] {
            if raw[key].is_string() {
                model[key] = raw[key].clone();
            }
        }
        if raw["groupDisabled"] == true {
            model["groupDisabled"] = json!(true);
        }
    } else {
        if raw["description"].is_string() {
            model["description"] = raw["description"].clone();
        }
        let rate = &raw["rate"];
        if rate["free"].is_boolean() {
            model["rate"]["free"] = rate["free"].clone();
        }
        if rate["rate"].is_number() {
            model["rate"]["rate"] = rate["rate"].clone();
        }
    }
    model
}

fn project_models(reply: &mut Value, backend: &str, decorate: impl FnOnce(&mut [Value])) {
    if let Some(state) = reply.get_mut("state").and_then(Value::as_object_mut) {
        state.remove("configOptions");
    }
    let acp = backend == "acp";
    let mut models = match reply.get_mut("models").map(Value::take) {
        Some(Value::Array(items)) => items,
        _ => Vec::new(),
    };
    models.retain(Value::is_object);
    // 当前模型可能已不在目录中。合并装饰，避免一次响应读两次配置；纯增量不读配置。
    let current = !reply["state"]["model"].is_null();
    if current {
        models.push(reply["state"]["model"].take());
    }
    if !acp && !models.is_empty() {
        for model in models.iter_mut().filter_map(Value::as_object_mut) {
            model.remove("providerName");
            model.remove("groupName");
            model.remove("groupDisabled");
        }
        decorate(&mut models);
    }
    for model in &mut models {
        *model = mobile_model(model, acp);
    }
    if current {
        reply["state"]["model"] = models.pop().unwrap();
    }
    if let Some(raw) = reply.get_mut("models") {
        *raw = Value::Array(models);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mobile_projection_redecorates_old_models_and_current_without_private_fields() {
        let old = json!({"provider":"a", "id":"lab/x", "name":"Atlas", "reasoning":true,
            "providerName":"old", "groupName":"old", "groupDisabled":true, "favorite":true,
            "apiKey":"fixture", "headers":{}, "baseUrl":"fixture", "supportsImages":{"private":1}});
        let mut reply = json!({"models":[old, {"provider":"b", "id":"lab/x", "name":"Atlas"}],
            "state":{"model":old, "configOptions":[{"private":1}]}});
        project_models(&mut reply, "pi", |models| {
            assert_eq!(models.len(), 3);
            for m in models {
                if m["provider"] == "b" {
                    m["providerName"] = json!("Demo");
                    m["groupName"] = json!("备用");
                    m["groupDisabled"] = json!(true);
                    m["private"] = json!("fixture");
                }
            }
        });
        let clean = json!({"provider":"a", "id":"lab/x", "name":"Atlas", "reasoning":true});
        assert_eq!(reply["state"], json!({"model":clean}));
        assert_eq!(
            reply["models"],
            json!([clean, {"provider":"b", "id":"lab/x", "name":"Atlas",
            "providerName":"Demo", "groupName":"备用", "groupDisabled":true}])
        );
        let mut poll = json!({"state":{"model":old}});
        project_models(&mut poll, "pi", |m| m[0]["groupName"] = json!("新组"));
        assert_eq!(poll["state"]["model"]["groupName"], "新组");
        assert!(poll.get("models").is_none());
        project_models(&mut json!({"events":[]}), "pi", |_| panic!("纯增量不装饰"));
    }

    #[test]
    fn mobile_acp_only_keeps_display_rate_and_no_pi_groups() {
        let mut reply = json!({"state":{"model":{"id":"x", "provider":"demo", "groupName":"old",
            "rate":{"free":false,"rate":2,"private":1}}}});
        project_models(&mut reply, "acp", |_| panic!("ACP 不读 pi 配置"));
        assert_eq!(
            reply["state"]["model"],
            json!({"id":"x", "provider":"demo", "rate":{"free":false,"rate":2}})
        );
    }

    #[test]
    fn mobile_selection_requires_exact_enabled_confirmation() {
        let body = json!({"provider":"a", "modelId":"x"});
        for model in [
            Value::Null,
            json!({}),
            json!({"provider":"b","id":"x"}),
            json!({"provider":"a","id":"y"}),
            json!({"provider":"a","id":"x","groupDisabled":true}),
        ] {
            assert!(confirm_model(&json!({"state":{"model":model}}), &body).is_err());
        }
        assert!(
            confirm_model(&json!({"state":{"model":{"provider":"a","id":"x"}}}), &body).is_ok()
        );
    }

    #[test]
    fn lost_engine_never_uses_active_or_body_target() {
        let body = json!({"engineId":1, "runtimeId":1, "id":"perm-1", "optionId":"allow"});
        for backend in ["pi", "acp"] {
            for op in [
                "poll",
                "send",
                "abort",
                "permission",
                "answer",
                "model",
                "thinking",
            ] {
                let err = action(backend, u64::MAX, op, &body).unwrap_err();
                assert!(err.starts_with("410:"), "{backend} {op}: {err}");
            }
        }
    }

    #[test]
    fn unknown_backend_does_not_open_pi() {
        assert!(open(&json!({"backend":"dsh"}), Path::new("")).is_err());
        assert!(action("dsh", 1, "poll", &json!({})).is_err());
    }
}
