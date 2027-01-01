use serde_json::Value;

/// Extract displayable pi message content without serializing tool metadata.
pub(super) fn content_text(content: &Value) -> String {
    // Tool execution events wrap the same content blocks in an AgentToolResult object.
    let content = content.get("content").unwrap_or(content);
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|block| match block.get("type").and_then(Value::as_str) {
                Some("text") => block.get("text").and_then(Value::as_str).map(str::to_owned),
                Some("image") => Some("[图片]".to_owned()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::super::normalize_event;
    use serde_json::{Value, json};

    fn tool_event(event_type: &str, result: Value) -> Value {
        let field = if event_type == "tool_execution_update" {
            "partialResult"
        } else {
            "result"
        };
        let mut event = json!({
            "type": event_type, "toolCallId": "read-1", "toolName": "read",
            "isError": true, "durationMs": 42,
        });
        event[field] = result;
        normalize_event(&event).expect("tool event")
    }

    #[test]
    fn tool_output_unwraps_pi_results_for_updates_and_completion() {
        for event_type in ["tool_execution_update", "tool_execution_end"] {
            let event = tool_event(
                event_type,
                json!({
                    "content": [{"type":"text", "text":"配置内容"}, {"type":"image", "data":"not displayed"},
                        {"type":"text", "text":"第二段"}],
                    "details": {"internal":"not displayed"},
                }),
            );
            assert_eq!(event["preview"], "配置内容\n[图片]\n第二段");
            assert_eq!(event["toolCallId"], "read-1");
            assert_eq!(
                event["kind"],
                if event_type == "tool_execution_update" {
                    "tool_update"
                } else {
                    "tool_end"
                }
            );
            if event_type == "tool_execution_end" {
                assert_eq!(event["toolName"], "read");
                assert_eq!(event["isError"], true);
                assert_eq!(event["durationMs"], 42);
            }
        }
    }

    #[test]
    fn tool_output_keeps_legacy_text_and_blocks() {
        for event_type in ["tool_execution_update", "tool_execution_end"] {
            for result in [
                json!("返回内容"),
                json!([{"type":"text", "text":"返回内容"}]),
            ] {
                assert_eq!(tool_event(event_type, result)["preview"], "返回内容");
            }
        }
    }

    #[test]
    fn tool_output_does_not_invent_text_for_empty_or_metadata_only_results() {
        for event_type in ["tool_execution_update", "tool_execution_end"] {
            for result in [
                Value::Null,
                json!(""),
                json!([]),
                json!({"content":[]}),
                json!({"content":null}),
                json!({"details":{"text":"not displayed"}}),
                json!({"content":[{"type":"unknown", "text":"not displayed"}]}),
            ] {
                assert_eq!(tool_event(event_type, result)["preview"], "");
            }
        }
    }

    #[test]
    fn tool_output_preserves_unicode_preview_limits() {
        for (event_type, limit) in [
            ("tool_execution_update", 1200),
            ("tool_execution_end", 4000),
        ] {
            let text = "中".repeat(limit);
            let exact = tool_event(
                event_type,
                json!({"content":[{"type":"text", "text":text}]}),
            );
            assert_eq!(exact["preview"], text);
            let long = tool_event(
                event_type,
                json!({"content":[{"type":"text", "text":format!("{text}末")}]}),
            );
            assert_eq!(long["preview"], format!("{text}…"));
        }
    }
}
