//! 仅供已完成项目校验和设备授权的远端网关调用，不经过桌面 backend 分派。
use crate::{acp, catalog, chat};
use serde_json::Value;
use std::path::Path;

pub(super) fn open(body: &Value, state_dir: &Path) -> Result<Value, String> {
    match body["backend"].as_str() {
        Some("pi") => {
            let result = chat::remote::open(body, state_dir)?;
            catalog::merge_from_open(state_dir, &result);
            Ok(result)
        }
        Some("acp") => acp::remote::open_in(body, state_dir, None),
        _ => Err("不支持的会话后端".into()),
    }
}

pub(super) fn action(backend: &str, engine_id: u64, op: &str, body: &Value) -> Result<Value, String> {
    match backend {
        "pi" => chat::remote::action(engine_id, op, body),
        "acp" => acp::remote::action(engine_id, op, body),
        _ => Err("不支持的会话后端".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lost_engine_never_uses_active_or_body_target() {
        let body = json!({"engineId":1, "runtimeId":1, "id":"perm-1", "optionId":"allow"});
        for backend in ["pi", "acp"] {
            for op in ["poll", "send", "abort", "permission", "answer", "model", "thinking"] {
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
