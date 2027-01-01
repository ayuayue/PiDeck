//! 轮询只带当前待处理请求或最后一次结算，不重放历史，也不传工具参数和回答正文。
use serde_json::{Value, json};

#[derive(Clone, Default)]
pub(super) struct TurnNotice {
    failure: Option<String>,
    cancelled: bool,
    result: Value,
}

impl TurnNotice {
    pub fn observe(&mut self, event: &Value, cursor: u64) {
        match event["kind"].as_str() {
            Some("agent_start" | "assistant_start") => *self = Self::default(),
            Some("stream_error" | "assistant_end" | "retry_end") => {
                let reason = event["stopReason"].as_str().or(event["reason"].as_str());
                if matches!(reason, Some("aborted" | "cancelled"))
                    || event["finalError"] == "Retry cancelled"
                {
                    self.cancelled = true;
                } else if reason == Some("error")
                    || event["kind"] == "stream_error"
                    || event["success"] == false
                {
                    let text = ["errorMessage", "error", "finalError"]
                        .iter()
                        .find_map(|key| event[*key].as_str().filter(|v| !v.is_empty()));
                    if text.is_some() || self.failure.is_none() {
                        self.failure = Some(text.unwrap_or("模型输出失败").to_owned());
                    }
                }
            }
            Some("settled") => {
                self.result = if self.cancelled || event["aborted"] == true {
                    Value::Null
                } else if let Some(text) = self.failure.take() {
                    json!({"kind":"failed", "id":cursor, "text":text})
                } else {
                    json!({"kind":"completed", "id":cursor})
                };
            }
            _ => {}
        }
    }

    pub fn snapshot(
        &self,
        running: bool,
        request: Option<&Value>,
        error: Option<&str>,
        cursor: u64,
    ) -> Value {
        if running {
            let Some(request) = request else {
                return Value::Null;
            };
            let (kind, text) = match request["kind"].as_str() {
                Some("ask") => ("ask", &request["questions"][0]["question"]),
                Some("plan") => ("plan", &request["title"]),
                Some("permission_request") => ("permission", &request["title"]),
                _ => return Value::Null,
            };
            return json!({"kind":kind, "id":request["id"], "text":text});
        }
        if let Some(text) = error {
            return json!({"kind":"failed", "id":cursor, "text":text});
        }
        self.result.clone()
    }
}
