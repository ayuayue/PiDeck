//! 会话导出：把时间线投影成单文件、可离线阅读的 HTML。
//!
//! 只负责纯渲染，不碰磁盘；路径校验与落盘由 `store` 路由完成。

use serde_json::Value;

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 16);
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn render_tool_block(block: &Value) -> String {
    let name = block.get("name").and_then(Value::as_str).unwrap_or("tool");
    let args = block.get("args").cloned().unwrap_or(Value::Null);
    let args_text = match &args {
        Value::Object(map) if map.is_empty() => String::new(),
        Value::Null => String::new(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    };
    let mut detail = args_text;
    if let Some(result) = block
        .get("result")
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
    {
        if !detail.is_empty() {
            detail.push_str("\n\n--- 输出 ---\n");
        }
        detail.push_str(result);
    }
    let failed = block
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let status = if failed { "失败" } else { "完成" };
    format!(
        "<details class=\"tool{}\"><summary><span class=\"tool-name\">{}</span><span class=\"tool-status\">{}</span></summary><pre>{}</pre></details>",
        if failed { " error" } else { "" },
        escape_html(name),
        status,
        escape_html(detail.trim()),
    )
}

fn render_assistant(item: &Value) -> String {
    let blocks = item
        .get("blocks")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut body = String::new();
    for block in &blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                let text = block
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !text.trim().is_empty() {
                    body.push_str(&format!("<div class=\"text\">{}</div>", escape_html(text)));
                }
            }
            Some("thinking") => {
                let text = block
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !text.trim().is_empty() {
                    body.push_str(&format!(
                        "<details class=\"thinking\"><summary>思考过程</summary><pre>{}</pre></details>",
                        escape_html(text)
                    ));
                }
            }
            Some("tool") => body.push_str(&render_tool_block(block)),
            _ => {}
        }
    }
    if let Some(error) = item
        .get("errorMessage")
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
    {
        body.push_str(&format!(
            "<div class=\"error\">{}</div>",
            escape_html(error)
        ));
    }
    format!(
        "<section class=\"turn assistant\"><div class=\"role\">Assistant</div><div class=\"content\">{}</div></section>",
        body
    )
}

pub fn render_html(title: &str, meta: &str, items: &[Value], truncated: bool) -> String {
    let mut turns = String::new();
    let mut count = 0usize;
    for item in items {
        match item.get("kind").and_then(Value::as_str) {
            Some("user") => {
                let text = item.get("text").and_then(Value::as_str).unwrap_or_default();
                if text.trim().is_empty() {
                    continue;
                }
                count += 1;
                turns.push_str(&format!(
                    "<section class=\"turn user\"><div class=\"role\">You</div><div class=\"bubble\">{}</div></section>",
                    escape_html(text)
                ));
            }
            Some("assistant") => {
                count += 1;
                turns.push_str(&render_assistant(item));
            }
            Some("notice") => {
                let text = item.get("text").and_then(Value::as_str).unwrap_or_default();
                if !text.trim().is_empty() {
                    turns.push_str(&format!(
                        "<div class=\"notice\">{}</div>",
                        escape_html(text)
                    ));
                }
            }
            _ => {}
        }
    }
    if turns.trim().is_empty() {
        turns.push_str("<p class=\"empty\">这个会话还没有可导出的消息。</p>");
    }
    let truncated_note = if truncated {
        "<div class=\"truncated\">会话较长，仅导出最近 1000 条消息。</div>"
    } else {
        ""
    };
    format!(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
:root {{ color-scheme: light dark; --bg:#ffffff; --fg:#202124; --muted:#666; --line:rgba(13,13,13,.12); --paper:#fafafa; --code:#f4f4f4; --ink:#18181b; }}
@media (prefers-color-scheme: dark) {{ :root {{ --bg:#141414; --fg:#e9e9ec; --muted:#9b9ba3; --line:rgba(255,255,255,.14); --paper:#1e1e20; --code:#232326; --ink:#ffffff; }} }}
* {{ box-sizing:border-box; }}
body {{ margin:0; background:var(--bg); color:var(--fg); font:15px/1.7 "Segoe UI Variable Text","Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif; }}
main {{ max-width:820px; margin:0 auto; padding:40px 24px 72px; }}
header {{ border-bottom:1px solid var(--line); padding-bottom:18px; margin-bottom:28px; }}
h1 {{ margin:0 0 8px; font-size:24px; line-height:1.3; color:var(--ink); }}
.meta {{ color:var(--muted); font-size:12.5px; }}
.turn {{ margin:0 0 26px; }}
.role {{ font-size:11px; font-weight:600; letter-spacing:.06em; text-transform:uppercase; color:var(--muted); margin-bottom:6px; }}
.turn.user {{ display:flex; flex-direction:column; align-items:flex-end; }}
.turn.user .bubble {{ max-width:84%; background:var(--paper); border:1px solid var(--line); border-radius:14px; border-bottom-right-radius:5px; padding:10px 14px; white-space:pre-wrap; word-break:break-word; }}
.content > * + * {{ margin-top:10px; }}
.text {{ white-space:pre-wrap; word-break:break-word; }}
details {{ border:1px solid var(--line); border-radius:10px; background:var(--paper); padding:8px 12px; }}
details summary {{ cursor:pointer; font-size:12.5px; color:var(--muted); }}
details pre {{ margin:8px 0 2px; padding:10px; border-radius:8px; background:var(--code); overflow:auto; font:12.5px/1.55 "Cascadia Mono",Consolas,monospace; white-space:pre-wrap; word-break:break-word; }}
.tool-name {{ color:var(--ink); font-weight:600; margin-right:8px; }}
.tool.error .tool-status {{ color:#b42318; }}
.error {{ border:1px solid rgba(180,35,24,.25); background:rgba(180,35,24,.07); color:#b42318; border-radius:8px; padding:8px 10px; font-size:13px; }}
.notice, .truncated {{ text-align:center; color:var(--muted); font-size:12px; margin:14px 0; }}
.empty {{ color:var(--muted); text-align:center; padding:40px 0; }}
@media print {{ main {{ max-width:none; padding:0; }} details {{ break-inside:avoid; }} }}
</style>
</head>
<body>
<main>
<header>
<h1>{title}</h1>
<div class="meta">{meta} · {count} 条记录 · 由 PiDeck 导出</div>
</header>
{truncated_note}
{turns}
</main>
</body>
</html>
"#,
        title = escape_html(title),
        meta = escape_html(meta),
        count = count,
        truncated_note = truncated_note,
        turns = turns,
    )
}

fn code_fence(text: &str) -> String {
    let mut longest = 0usize;
    let mut run = 0usize;
    for ch in text.chars() {
        if ch == '`' {
            run += 1;
            longest = longest.max(run);
        } else {
            run = 0;
        }
    }
    "`".repeat(longest.max(2) + 1)
}

fn markdown_code(lang: &str, text: &str) -> String {
    let fence = code_fence(text);
    format!("{fence}{lang}\n{}\n{fence}", text.trim_end())
}

fn render_markdown_block(block: &Value) -> String {
    match block.get("type").and_then(Value::as_str) {
        Some("text") => block
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_owned(),
        Some("thinking") => {
            let text = block
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if text.trim().is_empty() {
                return String::new();
            }
            format!(
                "<details>\n<summary>思考过程</summary>\n\n{}\n\n</details>",
                markdown_code("text", text)
            )
        }
        Some("tool") => {
            let name = block.get("name").and_then(Value::as_str).unwrap_or("tool");
            let args = block.get("args").cloned().unwrap_or(Value::Null);
            let args_text = match &args {
                Value::Object(map) if map.is_empty() => String::new(),
                Value::Null => String::new(),
                other => serde_json::to_string_pretty(other).unwrap_or_default(),
            };
            let result = block
                .get("result")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let failed = block
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut parts = vec![format!(
                "<summary>工具：{name}（{}）</summary>",
                if failed { "失败" } else { "完成" }
            )];
            if !args_text.trim().is_empty() {
                parts.push(format!("参数：\n\n{}", markdown_code("json", &args_text)));
            }
            if !result.trim().is_empty() {
                parts.push(format!("输出：\n\n{}", markdown_code("text", result)));
            }
            format!("<details>\n{}\n\n</details>", parts.join("\n\n"))
        }
        _ => String::new(),
    }
}

pub fn render_markdown(title: &str, meta: &str, items: &[Value], truncated: bool) -> String {
    let mut out = String::new();
    out.push_str(&format!("# {title}\n\n> {meta} · 由 PiDeck 导出\n\n"));
    if truncated {
        out.push_str("_会话较长，仅导出最近 1000 条消息。_\n\n");
    }
    let mut count = 0usize;
    for item in items {
        match item.get("kind").and_then(Value::as_str) {
            Some("user") => {
                let text = item
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .trim();
                if text.is_empty() {
                    continue;
                }
                count += 1;
                out.push_str(&format!("## You\n\n{text}\n\n"));
            }
            Some("assistant") => {
                count += 1;
                out.push_str("## Assistant\n\n");
                let blocks = item
                    .get("blocks")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut rendered: Vec<String> = blocks
                    .iter()
                    .map(render_markdown_block)
                    .filter(|s| !s.is_empty())
                    .collect();
                if let Some(error) = item
                    .get("errorMessage")
                    .and_then(Value::as_str)
                    .filter(|text| !text.trim().is_empty())
                {
                    rendered.push(format!("> **错误**：{error}"));
                }
                if rendered.is_empty() {
                    out.push_str("_（这条回复没有文本内容）_\n\n");
                } else {
                    out.push_str(&rendered.join("\n\n"));
                    out.push_str("\n\n");
                }
            }
            Some("notice") => {
                let text = item
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .trim();
                if !text.is_empty() {
                    out.push_str(&format!("---\n\n_{text}_\n\n"));
                }
            }
            _ => {}
        }
    }
    if count == 0 {
        out.push_str("_这个会话还没有可导出的消息。_\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn renders_markdown_with_fences_and_tool_details() {
        let items = vec![
            json!({ "kind": "user", "text": "帮我看 ```代码```" }),
            json!({
                "kind": "assistant",
                "blocks": [
                    { "type": "thinking", "text": "先检查 ``` 围栏" },
                    { "type": "text", "text": "看这里：\n```rust\nfn main() {}\n```" },
                    { "type": "tool", "name": "bash", "args": { "cmd": "echo hi" }, "result": "hi ```", "isError": false }
                ]
            }),
        ];
        let md = render_markdown("导出测试", "Alpha · pi", &items, false);
        assert!(md.starts_with("# 导出测试\n\n> Alpha · pi · 由 PiDeck 导出"));
        assert!(md.contains("## You\n\n帮我看 ```代码```"));
        assert!(md.contains("## Assistant\n\n<details>"));
        assert!(md.contains("看这里：\n```rust\nfn main() {}\n```"));
        assert!(md.contains("<summary>思考过程</summary>"));
        assert!(md.contains("<summary>工具：bash（完成）</summary>"));
        assert!(md.contains("````text\n先检查 ``` 围栏\n````"));
        assert!(md.contains("输出：\n\n````text\nhi ```\n````"));
    }

    #[test]
    fn renders_escaped_messages_and_tool_details() {
        let items = vec![
            json!({ "kind": "user", "text": "<script>alert('x')</script>" }),
            json!({
                "kind": "assistant",
                "blocks": [
                    { "type": "thinking", "text": "先看 <状态>" },
                    { "type": "text", "text": "完成 &amp; 收尾" },
                    { "type": "tool", "name": "bash", "args": { "cmd": "echo hi" }, "result": "hi", "isError": false }
                ]
            }),
            json!({ "kind": "notice", "text": "上下文已压缩" }),
        ];
        let html = render_html("导出 <测试>", "Alpha · pi", &items, true);
        assert!(html.contains("<title>导出 &lt;测试&gt;</title>"));
        assert!(html.contains("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;"));
        assert!(!html.contains("<script>alert"));
        assert!(html.contains("完成 &amp;amp; 收尾"));
        assert!(html.contains("<details class=\"tool\">"));
        assert!(html.contains("echo hi"));
        assert!(html.contains("仅导出最近 1000 条消息"));
        assert!(html.contains("2 条记录"));
    }

    #[test]
    fn empty_session_renders_placeholder() {
        let html = render_html("空会话", "Alpha · pi", &[], false);
        assert!(html.contains("这个会话还没有可导出的消息"));
        assert!(!html.contains("仅导出最近"));
    }
}
