use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{Value, json};

const MAX_ITEMS: usize = 240;
const TOOL_PREVIEW_CHARS: usize = 4000;
const ESTIMATE_JSON_CAP: usize = 64 * 1024;

fn is_cjk_char(ch: char) -> bool {
    let code = ch as u32;
    (0x4e00..=0x9fff).contains(&code)
        || (0x3400..=0x4dbf).contains(&code)
        || (0x3000..=0x303f).contains(&code)
        || (0xff00..=0xffef).contains(&code)
        || (0x3040..=0x30ff).contains(&code)
        || (0xac00..=0xd7af).contains(&code)
        || (0x1100..=0x11ff).contains(&code)
}

/// 与原版 PiDeck `tokenEstimate.ts` 同口径：CJK 按 1.5 字/token，其余按 4 字符/token。
fn estimate_tokens_from_text(text: &str) -> u64 {
    if text.is_empty() {
        return 0;
    }
    let mut cjk = 0usize;
    let mut total = 0usize;
    for ch in text.chars() {
        total += 1;
        if is_cjk_char(ch) {
            cjk += 1;
        }
    }
    let non_cjk = total.saturating_sub(cjk);
    ((cjk as f64) / 1.5 + (non_cjk as f64) / 4.0).ceil() as u64
}

fn estimate_tokens_from_json(value: &Value) -> u64 {
    if value.is_null() {
        return 0;
    }
    let serialized;
    let raw = match value {
        Value::String(s) => s.as_str(),
        other => {
            serialized = serde_json::to_string(other).unwrap_or_default();
            &serialized
        }
    };
    if raw.len() <= ESTIMATE_JSON_CAP {
        estimate_tokens_from_text(raw)
    } else {
        let mut end = ESTIMATE_JSON_CAP;
        while end > 0 && !raw.is_char_boundary(end) {
            end -= 1;
        }
        estimate_tokens_from_text(&raw[..end])
    }
}

fn estimate_message_tokens(message: &Value) -> u64 {
    estimate_metadata_tokens(message) + estimate_content_tokens(&message["content"])
}

fn estimate_metadata_tokens(message: &Value) -> u64 {
    let mut tokens = 0u64;
    if let Some(text) = message.get("text").and_then(Value::as_str) {
        tokens += estimate_tokens_from_text(text);
    }
    if let Some(thinking) = message.get("thinking").and_then(Value::as_str) {
        tokens += estimate_tokens_from_text(thinking);
    }
    if message["role"] == "toolResult" {
        tokens += estimate_tokens_from_json(&message["details"]);
    }
    tokens
}

fn estimate_content_tokens(content: &Value) -> u64 {
    let mut tokens = 0u64;
    match content {
        Value::String(text) => {
            tokens += estimate_tokens_from_text(text);
        }
        Value::Array(blocks) => {
            for part in blocks {
                match part.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(t) = part.get("text").and_then(Value::as_str) {
                            tokens += estimate_tokens_from_text(t);
                        }
                    }
                    Some("toolCall" | "toolResult" | "resource") => {
                        if let Some(args) = part.get("arguments") {
                            tokens += estimate_tokens_from_json(args);
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
    tokens
}

fn pick_u64(values: &[Option<&Value>]) -> Option<u64> {
    for candidate in values {
        if let Some(v) = candidate {
            if let Some(n) = v.as_u64() {
                return Some(n);
            }
            if let Some(f) = v.as_f64() {
                if f.is_finite() && f >= 0.0 {
                    return Some(f.round() as u64);
                }
            }
        }
    }
    None
}

fn pick_f64(values: &[Option<&Value>]) -> Option<f64> {
    for candidate in values {
        if let Some(v) = candidate {
            if let Some(f) = v.as_f64() {
                if f.is_finite() && f >= 0.0 {
                    return Some(f);
                }
            }
        }
    }
    None
}

/// 从单条 assistant 消息的 `usage` 对象提取用量与成本（兼容 pi / OpenAI / Anthropic 字段名）。
#[derive(Default, Clone)]
pub(crate) struct UsageSample {
    pub input: Option<u64>,
    pub output: Option<u64>,
    pub cache_read: Option<u64>,
    pub cache_write: Option<u64>,
    pub total_tokens: Option<u64>,
    pub cost: Option<f64>,
}

impl UsageSample {
    pub fn prompt_tokens(&self) -> Option<u64> {
        self.input
            .map(|input| {
                input
                    .saturating_add(self.cache_read.unwrap_or(0))
                    .saturating_add(self.cache_write.unwrap_or(0))
            })
            .or_else(|| self.total_tokens?.checked_sub(self.output?))
            .filter(|&n| n > 0)
    }

    pub fn cache_hit_percent(&self) -> Option<f64> {
        let read = self.cache_read?;
        let prompt = self.prompt_tokens()?;
        (read <= prompt).then(|| read as f64 / prompt as f64 * 100.0)
    }

    pub fn context_tokens(&self) -> Option<u64> {
        self.total_tokens.filter(|&n| n > 0).or_else(|| {
            Some(
                self.prompt_tokens()?
                    .saturating_add(self.output.unwrap_or(0)),
            )
        })
    }
}

pub(crate) fn extract_usage_sample(usage: &Value) -> Option<UsageSample> {
    let obj = usage.as_object()?;
    let cache = obj.get("cache").and_then(Value::as_object);
    let input = pick_u64(&[
        obj.get("input"),
        obj.get("inputTokens"),
        obj.get("input_tokens"),
        obj.get("prompt"),
        obj.get("promptTokens"),
        obj.get("prompt_tokens"),
    ]);
    let output = pick_u64(&[
        obj.get("output"),
        obj.get("outputTokens"),
        obj.get("output_tokens"),
        obj.get("completion"),
        obj.get("completionTokens"),
        obj.get("completion_tokens"),
    ]);
    let cache_read = pick_u64(&[
        obj.get("cacheRead"),
        obj.get("cache_read"),
        obj.get("cacheReadInputTokens"),
        obj.get("cache_read_input_tokens"),
        cache.and_then(|c| c.get("read")),
    ]);
    // OpenAI 的嵌套 cached_tokens 已包含在输入中，pi / Anthropic 的独立字段则不包含。
    let (input, cache_read) = match (
        cache_read,
        pick_u64(&[
            usage["prompt_tokens_details"].get("cached_tokens"),
            usage["input_tokens_details"].get("cached_tokens"),
        ]),
    ) {
        (None, Some(read)) if input.is_some_and(|n| n >= read) => {
            (input.map(|n| n - read), Some(read))
        }
        _ => (input, cache_read),
    };
    let cache_write = pick_u64(&[
        obj.get("cacheWrite"),
        obj.get("cache_write"),
        obj.get("cacheCreationInputTokens"),
        obj.get("cache_creation_input_tokens"),
        cache.and_then(|c| c.get("write")),
    ]);
    let total_tokens = pick_u64(&[
        obj.get("totalTokens"),
        obj.get("total_tokens"),
        obj.get("total"),
    ]);
    let cost_val = obj.get("cost");
    let cost = match cost_val {
        Some(Value::Object(map)) => pick_f64(&[map.get("total")]),
        Some(other) => pick_f64(&[Some(other)]),
        None => None,
    };
    if input.is_none()
        && output.is_none()
        && cache_read.is_none()
        && cache_write.is_none()
        && total_tokens.is_none()
        && cost.is_none()
    {
        return None;
    }
    Some(UsageSample {
        input,
        output,
        cache_read,
        cache_write,
        total_tokens,
        cost,
    })
}

#[derive(Debug, Default, Clone)]
struct SessionStats {
    turns: usize,
    model_calls: usize,
    persisted_total_tokens: Option<u64>,
    has_input: bool,
    input_tokens: u64,
    has_output: bool,
    output_tokens: u64,
    has_cache_read: bool,
    cache_read: u64,
    has_cache_write: bool,
    cache_write: u64,
    has_cost: bool,
    cost: f64,
    request_tokens: Option<u64>,
    context_tokens: Option<u64>,
    context_message_tokens: u64,
    cache_hit_latest: Option<f64>,
    total_ms: Option<f64>,
    cache_hit_sum: f64,
    cache_hit_samples: usize,
    context_window: Option<u64>,
    context_percent: Option<f64>,
    ttft_ms: Option<f64>,
    tps: Option<f64>,
    end_to_end_tps: Option<f64>,
    session_tps: Option<f64>,
}

impl SessionStats {
    /// ACP 归档把引擎侧累计的用量/性能快照随会话落盘，历史页优先采用这份快照。
    fn apply_persisted(&mut self, stats: &Value) {
        self.persisted_total_tokens = stats["totalTokens"].as_u64();
        if let Some(n) = stats.get("turns").and_then(Value::as_u64) {
            self.turns = n as usize;
        }
        if let Some(n) = stats.get("modelCalls").and_then(Value::as_u64) {
            self.model_calls = n as usize;
        }
        if let Some(n) = stats.get("inputTokens").and_then(Value::as_u64) {
            self.has_input = true;
            self.input_tokens = n;
        }
        if let Some(n) = stats.get("outputTokens").and_then(Value::as_u64) {
            self.has_output = true;
            self.output_tokens = n;
        }
        if let Some(n) = stats.get("cacheRead").and_then(Value::as_u64) {
            self.has_cache_read = true;
            self.cache_read = n;
        }
        if let Some(n) = stats.get("cacheWrite").and_then(Value::as_u64) {
            self.has_cache_write = true;
            self.cache_write = n;
        }
        if let Some(c) = stats
            .get("cost")
            .and_then(Value::as_f64)
            .filter(|c| c.is_finite() && *c >= 0.0)
        {
            self.has_cost = true;
            self.cost = c;
        }
        if let Some(n) = stats.get("requestTokens").and_then(Value::as_u64) {
            self.request_tokens = Some(n);
        }
        if let Some(n) = stats.get("contextTokens").and_then(Value::as_u64) {
            self.context_tokens = Some(n);
        }
        if let Some(n) = stats.get("contextMessageTokens").and_then(Value::as_u64) {
            self.context_message_tokens = n;
        }
        if let Some(n) = stats
            .get("contextWindow")
            .and_then(Value::as_u64)
            .filter(|&n| n > 0)
        {
            self.context_window = Some(n);
        }
        if let Some(p) = stats.get("contextPercent").and_then(Value::as_f64) {
            self.context_percent = Some(p);
        }
        if let Some(p) = stats.get("cacheHitPercent").and_then(Value::as_f64) {
            self.cache_hit_latest = Some(p);
        }
        if let Some(n) = stats.get("cacheHitSampleCount").and_then(Value::as_u64) {
            self.cache_hit_samples = n as usize;
        }
        if let Some(p) = stats.get("cacheHitAveragePercent").and_then(Value::as_f64) {
            self.cache_hit_sum = p * self.cache_hit_samples as f64;
        }
        if let Some(ms) = stats.get("totalMs").and_then(Value::as_f64) {
            self.total_ms = Some(ms);
        }
        if let Some(ms) = stats.get("ttftMs").and_then(Value::as_f64) {
            self.ttft_ms = Some(ms);
        }
        if let Some(v) = stats.get("tps").and_then(Value::as_f64) {
            self.tps = Some(v);
        }
        if let Some(v) = stats.get("endToEndTps").and_then(Value::as_f64) {
            self.end_to_end_tps = Some(v);
        }
        if let Some(v) = stats.get("sessionTps").and_then(Value::as_f64) {
            self.session_tps = Some(v);
        }
    }

    fn record_call(&mut self, message: &Value) {
        self.model_calls += 1;
        let succeeded = !matches!(message["stopReason"].as_str(), Some("aborted" | "error"));
        let sample = message.get("usage").and_then(extract_usage_sample);
        if succeeded {
            self.total_ms = pick_f64(&[message.get("durationMs")]);
            self.cache_hit_latest = sample.as_ref().and_then(UsageSample::cache_hit_percent);
            self.request_tokens = sample.as_ref().and_then(UsageSample::prompt_tokens);
            self.context_tokens = sample.as_ref().and_then(UsageSample::context_tokens);
        }
        let Some(sample) = sample else { return };
        if let Some(n) = sample.input {
            self.has_input = true;
            self.input_tokens = self.input_tokens.saturating_add(n);
        }
        if let Some(n) = sample.output {
            self.has_output = true;
            self.output_tokens = self.output_tokens.saturating_add(n);
        }
        if let Some(n) = sample.cache_read {
            self.has_cache_read = true;
            self.cache_read = self.cache_read.saturating_add(n);
        }
        if let Some(n) = sample.cache_write {
            self.has_cache_write = true;
            self.cache_write = self.cache_write.saturating_add(n);
        }
        if let Some(c) = sample.cost {
            self.has_cost = true;
            self.cost += c;
        }
        if let Some(hit) = sample.cache_hit_percent() {
            self.cache_hit_sum += hit;
            self.cache_hit_samples += 1;
        }
    }

    fn on_compaction(&mut self, summary_text: Option<&str>) {
        self.context_tokens = None;
        self.context_message_tokens = summary_text.map(estimate_tokens_from_text).unwrap_or(0);
    }

    fn to_json(&self) -> Value {
        let input = self.has_input.then_some(self.input_tokens);
        let output = self.has_output.then_some(self.output_tokens);
        let cache_read = self.has_cache_read.then_some(self.cache_read);
        let cache_write = self.has_cache_write.then_some(self.cache_write);
        let cache_total = (self.has_cache_read || self.has_cache_write)
            .then_some(self.cache_read.saturating_add(self.cache_write));
        let total_tokens =
            (self.has_input || self.has_output || self.has_cache_read || self.has_cache_write)
                .then_some(
                    self.input_tokens
                        .saturating_add(self.output_tokens)
                        .saturating_add(self.cache_read)
                        .saturating_add(self.cache_write),
                );
        let cache_hit_avg = if self.cache_hit_samples > 0 {
            Some((self.cache_hit_sum / (self.cache_hit_samples as f64)).clamp(0.0, 100.0))
        } else {
            None
        };
        let context_msg = (self.context_message_tokens > 0).then_some(self.context_message_tokens);
        json!({
            "turns": self.turns,
            "modelCalls": self.model_calls,
            "inputTokens": input,
            "outputTokens": output,
            "cacheRead": cache_read,
            "cacheWrite": cache_write,
            "cacheTotal": cache_total,
            "totalTokens": self.persisted_total_tokens.or(total_tokens),
            "requestTokens": self.request_tokens,
            "contextTokens": self.context_tokens,
            "contextWindow": self.context_window,
            "contextPercent": self.context_percent,
            "contextMessageTokens": context_msg,
            "cacheHitPercent": self.cache_hit_latest,
            "totalMs": self.total_ms,
            "ttftMs": self.ttft_ms,
            "tps": self.tps,
            "endToEndTps": self.end_to_end_tps,
            "sessionTps": self.session_tps,
            "cacheHitAveragePercent": cache_hit_avg,
            "cacheHitSampleCount": self.cache_hit_samples,
            "cost": self.has_cost.then_some(self.cost),
        })
    }
}

fn text_parts(content: &Value, markers: bool) -> impl Iterator<Item = &str> {
    content
        .as_str()
        .into_iter()
        .chain(
            content
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(move |block| match block["type"].as_str() {
                    Some("text") => block["text"].as_str(),
                    Some("image") if markers => Some("[图片]"),
                    _ => None,
                }),
        )
}

fn tool_preview(content: &Value) -> String {
    let mut chars = text_parts(content, true)
        .enumerate()
        .flat_map(|(i, text)| (i > 0).then_some('\n').into_iter().chain(text.chars()));
    let mut out: String = chars.by_ref().take(TOOL_PREVIEW_CHARS).collect();
    if chars.next().is_some() {
        out.push('…');
    }
    out
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

fn normalize_args(value: Option<&Value>) -> Value {
    match value {
        Some(Value::String(raw)) => {
            serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!({ "raw": raw }))
        }
        Some(other) if !other.is_null() => other.clone(),
        _ => json!({}),
    }
}

fn normalize_assistant_blocks(message: &Value) -> Vec<Value> {
    let mut blocks = Vec::new();
    match message.get("content") {
        Some(Value::String(text)) => {
            if !text.is_empty() {
                blocks.push(json!({ "type": "text", "text": text }));
            }
        }
        Some(Value::Array(items)) => {
            for item in items {
                match item.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        let text = item.get("text").and_then(Value::as_str).unwrap_or_default();
                        if !text.is_empty() {
                            blocks.push(json!({ "type": "text", "text": text }));
                        }
                    }
                    Some("thinking") => {
                        let text = item
                            .get("thinking")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        if !text.is_empty() {
                            blocks.push(json!({ "type": "thinking", "text": text }));
                        }
                    }
                    Some("toolCall") => {
                        blocks.push(json!({
                            "type": "tool",
                            "id": item.get("id").and_then(Value::as_str).unwrap_or_default(),
                            "name": item.get("name").and_then(Value::as_str).unwrap_or("tool"),
                            "args": normalize_args(item.get("arguments")),
                        }));
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
    blocks
}

// 工具输出只展示预览，但统计必须按完整内容计算；编辑只替换 content，不影响 details。
struct BranchEntry {
    value: Value,
    metadata_tokens: u64,
    content_tokens: u64,
}

impl BranchEntry {
    fn new(mut value: Value, keep_content: bool) -> Self {
        let mut metadata_tokens = 0;
        let mut content_tokens = 0;
        if value["type"] == "message" && value["message"].is_object() {
            let message = &mut value["message"];
            metadata_tokens = estimate_metadata_tokens(message);
            content_tokens = estimate_content_tokens(&message["content"]);
            if message["role"] == "toolResult" {
                if !keep_content {
                    message["content"] = Value::String(tool_preview(&message["content"]));
                }
                if let Some(details) = message.get_mut("details") {
                    *details = Value::Null;
                }
            }
        }
        Self {
            value,
            metadata_tokens,
            content_tokens,
        }
    }
}

struct SessionBranch {
    session_id: String,
    cwd: String,
    messages: Vec<BranchEntry>,
    branch_model: Option<Value>,
    todos: Option<Vec<Value>>,
}

// Keep archive ownership attached to the parsed snapshot, never to a serialized UI page.
#[derive(Clone)]
pub(crate) struct ArchiveOrigin {
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub cwd: Option<String>,
}

struct History {
    revision: std::sync::OnceLock<String>,
    origin: Option<ArchiveOrigin>,
    branch_model: Option<Value>,
    acp_state: Option<Value>,
    todos: Option<Vec<Value>>,
    session_id: String,
    cwd: String,
    items: Vec<Value>,
    stats: SessionStats,
}

impl History {
    // 同一投影只算一次。即使页边界相同，也不能拼接不同分支的其余行。
    fn revision(&self) -> &str {
        use std::hash::{Hash, Hasher};
        self.revision.get_or_init(|| {
            let mut hash = std::hash::DefaultHasher::new();
            self.session_id.hash(&mut hash);
            for item in &self.items {
                item["id"].hash(&mut hash);
                item["kind"].hash(&mut hash);
            }
            format!("{:016x}", hash.finish())
        })
    }

    fn page(
        &self,
        max_items: Option<usize>,
        before: Option<usize>,
        turn_limit: Option<usize>,
    ) -> Value {
        let total = self.items.len();
        let end = before.unwrap_or(total).min(total);
        let mut start = end.saturating_sub(max_items.unwrap_or(MAX_ITEMS).clamp(1, 1000));
        if let Some(turns) = turn_limit {
            // 尽量在预算内从用户发言开始。仅当最近一轮本身超出预算时放宽到硬上限。
            let floor = end.saturating_sub(1000);
            let mut first = None;
            for i in (floor..end)
                .rev()
                .filter(|&i| self.items[i]["kind"] == "user")
                .take(turns.clamp(1, 1000))
            {
                if i < start && first.is_some() {
                    break;
                }
                first = Some(i);
                if i <= start {
                    break;
                }
            }
            start = first.unwrap_or(floor);
            if start > 0
                && floor == 0
                && end <= max_items.unwrap_or(MAX_ITEMS)
                && !self.items[..start]
                    .iter()
                    .any(|item| item["kind"] == "user")
            {
                start = 0;
            }
        }
        let mut page = json!({
            "sessionId": self.session_id, "cwd": self.cwd, "total": total,
            "items": &self.items[start..end], "start": start, "hasMore": start > 0,
            "branchRevision": self.revision(),
            "boundaryId": self.items.get(end).and_then(|item| item["id"].as_str()),
            "stats": self.stats.to_json(),
        });
        if before.is_none()
            && let Some(todos) = &self.todos
        {
            page["todos"] = json!(todos);
        }
        if before.is_none()
            && let Some(acp_state) = &self.acp_state
        {
            page["acpState"] = acp_state.clone();
        }
        if turn_limit.is_some() && before.is_none() {
            let mut turns = Vec::new();
            for (offset, item) in self.items[..start].iter().enumerate() {
                if item["kind"] != "user" {
                    continue;
                }
                let text = item["text"].as_str().unwrap_or_default().trim();
                let preview = if text.is_empty() {
                    match item["imageCount"].as_u64().unwrap_or_default() {
                        0 => "空消息".to_owned(),
                        1 => "[图片]".to_owned(),
                        n => format!("[图片 ×{n}]"),
                    }
                } else {
                    truncate_chars(text, 64)
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                };
                turns.push(json!({ "offset": offset, "id": item["id"], "preview": preview, "timestamp": item["timestamp"] }));
            }
            page["earlierTurns"] = Value::Array(turns);
        }
        page
    }
}

#[derive(Clone, PartialEq)]
struct HistoryKey {
    path: String,
    archive: bool,
    size: u64,
    modified: std::time::SystemTime,
}

fn history_key(path: &str, archive: bool) -> Option<HistoryKey> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    Some(HistoryKey {
        path: path.to_owned(),
        archive,
        size: meta.len(),
        modified: meta.modified().ok()?,
    })
}

// 大文件和单页会话也只需保留一份统计，恢复引擎时不用再构造完整时间线。
static LAST_STATS: Mutex<Option<(HistoryKey, SessionStats)>> = Mutex::new(None);

struct CachedHistory {
    key: HistoryKey,
    digest: Option<u64>,
    history: Arc<History>,
}

#[derive(Default)]
struct TimelineCache {
    hasher: RandomState,
    recent: Mutex<Vec<CachedHistory>>,
}

fn render_timeline_page(
    history: &History,
    path: &str,
    archive: bool,
    limit: Option<usize>,
    before: Option<usize>,
    turns: Option<usize>,
) -> (Value, Option<ArchiveOrigin>) {
    let origin = history.origin.clone();
    let mut page = history.page(limit, before, turns);
    if before.is_none()
        && let Some(model) = &history.branch_model
    {
        page["branchModel"] = model.clone();
    }
    if !archive && let Ok(meta) = std::fs::metadata(path) {
        let k = HistoryKey {
            path: path.to_owned(),
            archive,
            size: meta.len(),
            modified: meta.modified().unwrap_or(std::time::UNIX_EPOCH),
        };
        if let Ok(mut last) = LAST_STATS.lock() {
            *last = Some((k, history.stats.clone()));
        }
    }
    (page, origin)
}

impl TimelineCache {
    fn tail_digest(&self, path: &str, size: u64, max_bytes: u64) -> Option<u64> {
        let mut file = std::fs::File::open(path).ok()?;
        let take = size.min(max_bytes);
        file.seek(SeekFrom::End(-(take as i64))).ok()?;
        let mut bytes = Vec::with_capacity(take as usize);
        file.take(take).read_to_end(&mut bytes).ok()?;
        (bytes.len() as u64 == take).then(|| self.hasher.hash_one(&bytes))
    }

    fn page(
        &self,
        path: &str,
        archive: bool,
        limit: Option<usize>,
        before: Option<usize>,
        turns: Option<usize>,
    ) -> Result<(Value, Option<ArchiveOrigin>), String> {
        const SNAPSHOT_LIMIT: u64 = 8 * 1024 * 1024;
        const TAIL_HASH_BYTES: u64 = 64 * 1024;
        const CACHE_BUDGET: u64 = 64 * 1024 * 1024;
        let key = history_key(path, archive);
        if let Some(key) = &key {
            // 翻页只在文件元数据未变时复用缓存；在所有已缓存会话里查，不限于最近打开的会话。
            if before.is_some() {
                let cached = self.recent.lock().ok().and_then(|recent| {
                    recent
                        .iter()
                        .find(|entry| &entry.key == key)
                        .map(|entry| Arc::clone(&entry.history))
                });
                if let Some(history) = cached {
                    return Ok((history.page(limit, before, turns), history.origin.clone()));
                }
            }
            // 尾页只读尾部 64 KiB 做校验和（小文件即全文），大文件无需每次读整份 8 MiB 或重新全量解析。
            let digest = self.tail_digest(path, key.size, TAIL_HASH_BYTES);
            let cached = digest.and_then(|d| {
                self.recent.lock().ok().and_then(|recent| {
                    recent
                        .iter()
                        .find(|entry| {
                            entry.key.path == key.path
                                && entry.key.archive == archive
                                && entry.key.size == key.size
                                && entry.digest == Some(d)
                        })
                        .map(|entry| Arc::clone(&entry.history))
                })
            });
            if let Some(history) = cached {
                if let Ok(mut recent) = self.recent.lock() {
                    if let Some(pos) = recent
                        .iter()
                        .position(|e| Arc::ptr_eq(&e.history, &history))
                    {
                        let mut entry = recent.remove(pos);
                        if let Some(fresh) = history_key(path, archive) {
                            entry.key = fresh;
                        }
                        recent.push(entry);
                    }
                }
                return Ok(render_timeline_page(
                    &history, path, archive, limit, before, turns,
                ));
            }
        }

        // 切回且缓存未命中：小文件用有界快照解析，大文件走全量解析但同样写入摘要缓存。
        let snapshot = key
            .as_ref()
            .filter(|k| k.size <= SNAPSHOT_LIMIT)
            .and_then(|k| {
                let mut bytes = Vec::with_capacity(k.size as usize + 1);
                std::fs::File::open(path)
                    .ok()?
                    .take(k.size + 1)
                    .read_to_end(&mut bytes)
                    .ok()?;
                (bytes.len() as u64 == k.size).then_some(bytes)
            });
        let history = match (snapshot, archive) {
            (Some(bytes), true) => Arc::new(parse_acp(&bytes)?),
            (Some(bytes), false) => {
                Arc::new(project_branch(parse_branch(bytes.as_slice(), None)?, true))
            }
            (None, true) => Arc::new(project_acp(path)?),
            (None, false) => Arc::new(project_session(path, true)?),
        };
        let (page, origin) = render_timeline_page(&history, path, archive, limit, before, turns);
        let key = key.filter(|k| history_key(path, archive).as_ref() == Some(k));
        let digest = key
            .as_ref()
            .and_then(|k| self.tail_digest(path, k.size, TAIL_HASH_BYTES));
        if let Ok(mut recent) = self.recent.lock() {
            // 最多保留两个会话，按源文件大小限制总预算。
            recent.retain(|entry| entry.digest.is_some() && entry.key.path != path);
            if let Some(key) = key.filter(|k| digest.is_some() && k.size <= CACHE_BUDGET) {
                while recent.len() >= 2
                    || recent.iter().map(|entry| entry.key.size).sum::<u64>() + key.size
                        > CACHE_BUDGET
                {
                    recent.remove(0);
                }
                recent.push(CachedHistory {
                    key,
                    digest,
                    history,
                });
            }
        }
        Ok((page, origin))
    }
}

pub fn read_timeline(
    path: &str,
    archive: bool,
    limit: Option<usize>,
    before: Option<usize>,
    turns: Option<usize>,
) -> Result<Value, String> {
    Ok(read_timeline_with_origin(path, archive, limit, before, turns)?.0)
}

pub(crate) fn read_timeline_with_origin(
    path: &str,
    archive: bool,
    limit: Option<usize>,
    before: Option<usize>,
    turns: Option<usize>,
) -> Result<(Value, Option<ArchiveOrigin>), String> {
    static CACHE: LazyLock<TimelineCache> = LazyLock::new(TimelineCache::default);
    CACHE.page(path, archive, limit, before, turns)
}

#[derive(Clone, Copy)]
pub enum ImageTarget<'a> {
    User(&'a str),
    Tool(&'a str),
}

impl ImageTarget<'_> {
    fn matches(self, entry: &Value) -> bool {
        let msg = &entry["message"];
        entry["type"] == "message"
            && match self {
                Self::User(id) => msg["role"] == "user" && entry["id"] == id,
                Self::Tool(id) => msg["role"] == "toolResult" && msg["toolCallId"] == id,
            }
    }
}

// 共用分支和编辑投影；只有显式读图才保留图片数据，读原文只跳过目标结果的截断。
enum BranchTarget<'a> {
    Images(ImageTarget<'a>),
    ToolOutput(&'a str),
}

fn read_branch(
    file_path: &str,
    target: Option<BranchTarget<'_>>,
) -> Result<SessionBranch, String> {
    let path = Path::new(file_path);
    if file_path.trim().is_empty() || !path.is_file() {
        return Err(format!("会话文件不存在：{file_path}"));
    }
    let file = std::fs::File::open(path).map_err(|e| format!("读取会话文件失败：{e}"))?;
    parse_branch(BufReader::new(file), target)
}

fn parse_branch(
    mut reader: impl BufRead,
    target: Option<BranchTarget<'_>>,
) -> Result<SessionBranch, String> {
    let (target, keep_images) = match target {
        Some(BranchTarget::Images(target)) => (Some(target), true),
        Some(BranchTarget::ToolOutput(id)) => (Some(ImageTarget::Tool(id)), false),
        None => (None, false),
    };
    let mut session_id = String::new();
    let mut cwd = String::new();
    let mut entries = HashMap::<String, BranchEntry>::new();
    let mut leaf = None;
    let mut line = Vec::new();
    const LINE_LIMIT: u64 = 64 * 1024 * 1024;
    loop {
        line.clear();
        let size = reader
            .by_ref()
            .take(LINE_LIMIT + 1)
            .read_until(b'\n', &mut line)
            .map_err(|e| format!("读取会话文件失败：{e}"))?;
        if size == 0 {
            break;
        }
        if size as u64 > LINE_LIMIT {
            return Err("会话单行超过 64 MiB，无法安全读取".into());
        }
        let Ok(mut value) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        let Some(id) = value["id"].as_str().map(str::to_owned) else {
            continue;
        };
        if value["type"] == "session" {
            session_id = id;
            cwd = value["cwd"].as_str().unwrap_or_default().to_owned();
            continue;
        }
        let edit = value["type"] == "context_edit";
        let keep_content = target.is_some_and(|target| {
            if edit {
                value["targetId"]
                    .as_str()
                    .and_then(|id| entries.get(id))
                    .is_some_and(|record| target.matches(&record.value))
            } else {
                target.matches(&value)
            }
        });
        if !keep_images || !keep_content {
            let field = if edit { "replacement" } else { "message" };
            if let Some(blocks) = value
                .get_mut(field)
                .and_then(|v| v.get_mut("content"))
                .and_then(Value::as_array_mut)
            {
                for block in blocks.iter_mut().filter(|b| b["type"] == "image") {
                    *block = json!({"type":"image"});
                }
            }
        }
        leaf = Some(id.clone());
        entries.insert(id, BranchEntry::new(value, keep_content));
    }

    // 倒序只采纳最近一次有效编辑。逐条移出索引也避免坏文件的 parentId 环重复显示。
    let mut messages = Vec::new();
    let mut edits = HashMap::new();
    let mut todo_state = None;
    let mut branch_model = None;
    while let Some(mut record) = leaf.and_then(|id| entries.remove(&id)) {
        let entry = &mut record.value;
        leaf = entry["parentId"].as_str().map(str::to_owned);
        // 从叶子向上取最后一次选模或回复，不能用其他分支或分页范围内的旧回复推测。
        if branch_model.is_none() {
            let source = match entry["type"].as_str() {
                Some("model_change") => Some((&entry["modelId"], &entry["provider"])),
                Some("message") if entry["message"]["role"] == "assistant" => {
                    Some((&entry["message"]["model"], &entry["message"]["provider"]))
                }
                _ => None,
            };
            if let Some((id, provider)) = source
                && let Some(id) = id.as_str().filter(|s| !s.trim().is_empty())
            {
                branch_model =
                    Some(json!({"id": id, "provider": provider.as_str().unwrap_or_default()}));
            }
        }
        match entry["type"].as_str() {
            Some("context_edit") => {
                let Some(target) = entry["targetId"].as_str().map(str::to_owned) else {
                    continue;
                };
                match entry.get_mut("replacement") {
                    Some(Value::Null) => {
                        edits.entry(target).or_insert(None);
                    }
                    Some(replacement)
                        if replacement["content"].is_array()
                            || replacement["content"].is_string() =>
                    {
                        edits
                            .entry(target)
                            .or_insert_with(|| Some(replacement["content"].take()));
                    }
                    _ => {}
                }
            }
            Some("message") => {
                if let Some(edit) = edits.remove(entry["id"].as_str().unwrap_or_default()) {
                    let Some(content) = edit else { continue };
                    if !entry["message"].is_object() {
                        continue;
                    }
                    record.content_tokens = estimate_content_tokens(&content);
                    entry["message"]["content"] = if entry["message"]["role"] == "toolResult"
                        && !target.is_some_and(|target| target.matches(entry))
                    {
                        Value::String(tool_preview(&content))
                    } else {
                        content
                    };
                }
                messages.push(record);
            }
            Some("custom")
                if todo_state.is_none()
                    && (entry["customType"] == crate::todo::KEY
                        || entry["customType"] == "pi-deck-todo") =>
            {
                // 叶子向上只认最后一次写入；清空或坏快照都不能复活旧计划。
                todo_state = Some(if entry["customType"] == crate::todo::KEY {
                    crate::todo::rows(&entry["data"]["items"])
                } else {
                    crate::todo::legacy(&entry["data"])
                });
            }
            Some("compaction") => messages.push(record),
            _ => {}
        }
    }
    messages.reverse();
    let todos = todo_state.flatten();
    Ok(SessionBranch {
        session_id,
        cwd,
        messages,
        todos,
        branch_model,
    })
}

pub(crate) fn branch_provider(file: &str) -> Option<String> {
    read_branch(file, None).ok()?.branch_model?["provider"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn image_blocks(content: &Value) -> impl Iterator<Item = &Value> {
    content
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "image")
}

pub fn read_message_images(file_path: &str, target: ImageTarget<'_>) -> Result<Vec<Value>, String> {
    let (ImageTarget::User(id) | ImageTarget::Tool(id)) = target;
    if id.trim().is_empty() {
        return Err("缺少图片所在消息或工具调用的标识".into());
    }
    let branch = read_branch(file_path, Some(BranchTarget::Images(target)))?;
    let mut matches = branch
        .messages
        .iter()
        .map(|record| &record.value)
        .filter(|entry| target.matches(entry));
    let entry = matches.next().ok_or("当前分支未找到该消息")?;
    if matches.next().is_some() {
        return Err("图片所在消息标识重复".into());
    }
    let images = crate::chat::checked_images(image_blocks(&entry["message"]["content"]))?;
    if images.is_empty() {
        return Err("消息中没有可读取的图片".into());
    }
    Ok(images)
}

/// 读取 pi 会话 JSONL，沿 parentId 链还原当前活动分支并投影为界面时间线。
pub fn read_session_history(
    file_path: &str,
    max_items: Option<usize>,
    before_index: Option<usize>,
) -> Result<Value, String> {
    Ok(project_session(file_path, true)?.page(max_items, before_index, None))
}

/// 读取 pi 会话 JSONL 的聚合统计（缓存命中率、请求大小、累计用量与轮次）。
/// 供 `chat.rs` 补齐 `get_session_stats` 未返回的平均缓存命中率与最新请求大小。
pub(crate) fn read_session_stats(file_path: &str) -> Option<Value> {
    if let Some(key) = history_key(file_path, false)
        && let Ok(last) = LAST_STATS.lock()
        && let Some((saved, stats)) = last.as_ref()
        && *saved == key
    {
        return Some(stats.to_json());
    }
    project_session(file_path, false)
        .ok()
        .map(|h| h.stats.to_json())
}

fn project_session(file_path: &str, with_items: bool) -> Result<History, String> {
    Ok(project_branch(read_branch(file_path, None)?, with_items))
}

fn project_branch(branch: SessionBranch, with_items: bool) -> History {
    let SessionBranch {
        session_id,
        cwd,
        messages,
        todos,
        branch_model,
    } = branch;
    let mut items: Vec<Value> = Vec::new();
    let mut assistant_tool_index: Vec<(String, usize)> = Vec::new();
    let mut stats = SessionStats::default();

    for BranchEntry {
        value,
        metadata_tokens,
        content_tokens,
    } in messages
    {
        match value.get("type").and_then(Value::as_str) {
            Some("message") => {
                let Some(message) = value.get("message") else {
                    continue;
                };
                let role = message
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let timestamp = value.get("timestamp").cloned().unwrap_or(Value::Null);
                stats.context_message_tokens = stats
                    .context_message_tokens
                    .saturating_add(metadata_tokens + content_tokens);
                match role {
                    "user" => {
                        let content = &message["content"];
                        let text = text_parts(content, false).collect::<Vec<_>>().join("\n");
                        let image_count = image_blocks(content).count();
                        if image_count == 0 && text.trim().is_empty() {
                            continue;
                        }
                        stats.turns += 1;
                        if !with_items {
                            continue;
                        }
                        items.push(json!({
                            "kind": "user",
                            "id": value["id"],
                            "imageCount": image_count,
                            "text": text,
                            "timestamp": timestamp,
                        }));
                    }
                    "assistant" => {
                        stats.record_call(message);
                        if !with_items {
                            continue;
                        }
                        let blocks = normalize_assistant_blocks(message);
                        let index = items.len();
                        for block in &blocks {
                            if block.get("type").and_then(Value::as_str) == Some("tool") {
                                if let Some(id) = block.get("id").and_then(Value::as_str) {
                                    if !id.is_empty() {
                                        assistant_tool_index.push((id.to_owned(), index));
                                    }
                                }
                            }
                        }
                        items.push(json!({
                            "kind": "assistant",
                            "id": value["id"],
                            "blocks": blocks,
                            "timestamp": timestamp,
                            "stopReason": message.get("stopReason").cloned().unwrap_or(Value::Null),
                            "errorMessage": message.get("errorMessage").cloned().unwrap_or(Value::Null),
                            "model": message.get("model").and_then(Value::as_str).unwrap_or_default(),
                        }));
                    }
                    "toolResult" if with_items => {
                        let tool_call_id = message
                            .get("toolCallId")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        let preview = &message["content"];
                        let is_error = message
                            .get("isError")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        if let Some((_, index)) = assistant_tool_index
                            .iter()
                            .rev()
                            .find(|(id, _)| id == tool_call_id)
                        {
                            if let Some(blocks) = items[*index]
                                .get_mut("blocks")
                                .and_then(Value::as_array_mut)
                            {
                                for block in blocks.iter_mut() {
                                    if block.get("type").and_then(Value::as_str) == Some("tool")
                                        && block.get("id").and_then(Value::as_str)
                                            == Some(tool_call_id)
                                    {
                                        block["done"] = json!(true);
                                        block["isError"] = json!(is_error);
                                        block["result"] = json!(preview);
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Some("compaction") => {
                let summary_text = value.get("summary").and_then(Value::as_str);
                stats.on_compaction(summary_text);
                if !with_items {
                    continue;
                }
                items.push(json!({
                    "kind": "notice",
                    "id": value["id"],
                    "text": "上下文已压缩",
                    "timestamp": value.get("timestamp").cloned().unwrap_or(Value::Null),
                }));
            }
            _ => {}
        }
    }

    // 没有配对到 toolResult 的工具调用（例如运行中被中止）：标记为结束，避免 UI 一直转圈。
    for item in &mut items {
        if let Some(blocks) = item.get_mut("blocks").and_then(Value::as_array_mut) {
            for block in blocks.iter_mut() {
                if block.get("type").and_then(Value::as_str) == Some("tool")
                    && block.get("done").is_none()
                {
                    block["done"] = json!(true);
                    block["isError"] = json!(false);
                }
            }
        }
    }

    History {
        revision: Default::default(),
        session_id,
        cwd,
        items,
        stats,
        todos,
        branch_model,
        acp_state: None,
        origin: None,
    }
}

/// 读取旧 PiDeck 写下的 ACP 归档会话（`%APPDATA%/PiDeck/acp-sessions/<sha1>.json`）。
/// 归档消息是扁平结构：assistant 带 `thinking`/`text`，工具调用单独占一条 `role: "tool"`，
/// 这里把它折成与 pi JSONL 相同的 Timeline `items` 形状，供第一版只读浏览。
pub fn read_acp_message_images(archive_path: &str, message_id: &str) -> Result<Vec<Value>, String> {
    let raw =
        std::fs::read_to_string(archive_path).map_err(|e| format!("读取会话归档失败：{e}"))?;
    let payload: Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析会话归档失败：{e}"))?;
    let messages = payload["messages"].as_array().ok_or("会话归档缺少消息")?;
    let message = messages
        .iter()
        .enumerate()
        .find_map(|(idx, message)| {
            let id = message["id"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("acp-{idx}"));
            (id == message_id && message["role"] == "user").then_some(message)
        })
        .ok_or("当前会话未找到该用户消息")?;
    crate::chat::checked_images(message["images"].as_array().into_iter().flatten())
}

pub fn read_tool_output(path: &str, archive: bool, tool_call_id: &str) -> Result<String, String> {
    if tool_call_id.trim().is_empty() {
        return Err("缺少 toolCallId".into());
    }
    if archive {
        return read_acp_tool_output(path, tool_call_id);
    }
    let branch = read_branch(path, Some(BranchTarget::ToolOutput(tool_call_id)))?;
    let mut results = branch
        .messages
        .iter()
        .filter(|record| ImageTarget::Tool(tool_call_id).matches(&record.value));
    let record = results
        .next()
        .ok_or("当前分支未找到工具结果，可能尚未保存或已删除")?;
    if results.next().is_some() {
        return Err("该 toolCallId 对应多个工具结果，无法确定原文".into());
    }
    let text = text_parts(&record.value["message"]["content"], true)
        .collect::<Vec<_>>()
        .join("\n");
    if text.is_empty() {
        return Err("该工具结果未保存输出原文".into());
    }
    Ok(text)
}

fn acp_tool_text(meta: &Value) -> &str {
    meta["fullText"]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .or_else(|| meta["result"]["text"].as_str())
        .or_else(|| meta["detailText"].as_str())
        .unwrap_or_default()
}

fn read_acp_tool_output(path: &str, tool_call_id: &str) -> Result<String, String> {
    let path = Path::new(path);
    if !path.is_file() {
        return Err(format!("会话归档不存在：{}", path.display()));
    }
    let raw = std::fs::read(path).map_err(|e| format!("读取会话归档失败：{e}"))?;
    let payload: Value =
        serde_json::from_slice(&raw).map_err(|e| format!("解析会话归档失败：{e}"))?;
    let messages = payload["messages"].as_array().ok_or("归档没有已保存的消息")?;
    let mut results = messages.iter().enumerate().filter(|(idx, message)| {
        message["role"] == "tool"
            && message["meta"]["toolCallId"]
                .as_str()
                .or_else(|| message["id"].as_str())
                .map_or_else(
                    || format!("acp-{idx}") == tool_call_id,
                    |id| id == tool_call_id,
                )
    });
    let (_, message) = results.next().ok_or("归档中未找到该工具结果")?;
    if results.next().is_some() {
        return Err("该 toolCallId 对应多个归档工具结果，无法确定原文".into());
    }
    let text = acp_tool_text(&message["meta"]);
    // 部分 ACP 归档的 fullText 实际只写入了 4000 字预览，不能当作原文返回。
    if text.trim().is_empty()
        || text
            .strip_suffix('…')
            .is_some_and(|s| s.chars().count() == TOOL_PREVIEW_CHARS)
    {
        return Err("归档未保存该工具输出的完整原文".into());
    }
    Ok(text.to_owned())
}

pub fn read_acp_archive(
    archive_path: &str,
    max_items: Option<usize>,
    before_index: Option<usize>,
) -> Result<Value, String> {
    Ok(project_acp(archive_path)?.page(max_items, before_index, None))
}

fn project_acp(archive_path: &str) -> Result<History, String> {
    let path = Path::new(archive_path);
    if archive_path.trim().is_empty() || !path.is_file() {
        return Err(format!("会话归档不存在：{archive_path}"));
    }
    let raw = std::fs::read(path).map_err(|e| format!("读取会话归档失败：{e}"))?;
    parse_acp(&raw)
}

fn parse_acp(raw: &[u8]) -> Result<History, String> {
    let payload: Value =
        serde_json::from_slice(raw).map_err(|e| format!("解析会话归档失败：{e}"))?;
    let messages = payload
        .get("messages")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let session_id = payload
        .get("acpSessionId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();

    let mut items: Vec<Value> = Vec::new();
    let mut stats = SessionStats::default();
    for (idx, message) in messages.iter().enumerate() {
        let role = message
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let id = message
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("acp-{idx}"));
        let timestamp = message.get("timestamp").cloned().unwrap_or(Value::Null);
        stats.context_message_tokens = stats
            .context_message_tokens
            .saturating_add(estimate_message_tokens(message));
        match role {
            "user" => {
                let text = message
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                let image_count = message
                    .get("images")
                    .and_then(Value::as_array)
                    .map(|a| a.len())
                    .unwrap_or(0);
                if text.is_empty() && image_count == 0 {
                    continue;
                }
                stats.turns += 1;
                items.push(json!({ "kind": "user", "id": id, "text": text, "imageCount": image_count, "timestamp": timestamp }));
            }
            "assistant" => {
                stats.record_call(message);
                let mut blocks: Vec<Value> = Vec::new();
                let thinking = message
                    .get("thinking")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !thinking.trim().is_empty() {
                    blocks.push(json!({ "type": "thinking", "text": thinking }));
                }
                let text = message
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !text.trim().is_empty() {
                    blocks.push(json!({ "type": "text", "text": text }));
                }
                if blocks.is_empty() {
                    continue;
                }
                items.push(json!({ "kind": "assistant", "id": id, "blocks": blocks, "timestamp": timestamp }));
            }
            "tool" => {
                let meta = &message["meta"];
                let kind = meta.get("kind").and_then(Value::as_str).unwrap_or_default();
                let raw_name = meta
                    .get("toolName")
                    .and_then(Value::as_str)
                    .or_else(|| message.get("text").and_then(Value::as_str))
                    .unwrap_or_default();
                let args = normalize_args(meta.get("args"));
                // 旧版将 CodeBuddy 的角色名（如 Explore、@成员）存成了工具名。
                let name = if args["subagent_type"].is_string()
                    && (args["prompt"].is_string() || args["description"].is_string())
                    && (raw_name.starts_with('@') || args["subagent_type"] == raw_name)
                {
                    "Agent".to_owned()
                } else if raw_name.starts_with("Update TODOs")
                    && (args["todos"].is_array() || args["newTodos"].is_array())
                {
                    "TodoWrite".to_owned()
                } else if matches!(kind, "search" | "read" | "edit" | "execute") {
                    kind.to_owned()
                } else if raw_name.is_empty() {
                    "tool".to_owned()
                } else {
                    raw_name
                        .split_whitespace()
                        .next()
                        .unwrap_or("tool")
                        .to_owned()
                };
                let result_text = acp_tool_text(meta);
                let block = json!({
                    "type": "tool",
                    "id": meta.get("toolCallId").and_then(Value::as_str).unwrap_or(id.as_str()),
                    "name": name,
                    "args": args,
                    "done": true,
                    "isError": meta.get("isError").and_then(Value::as_bool).unwrap_or(false),
                    "result": truncate_chars(result_text, TOOL_PREVIEW_CHARS),
                });
                let attached = items
                    .last_mut()
                    .filter(|item| item.get("kind").and_then(Value::as_str) == Some("assistant"))
                    .and_then(|item| item.get_mut("blocks").and_then(Value::as_array_mut));
                if let Some(blocks) = attached {
                    blocks.push(block);
                } else {
                    items.push(json!({
                        "kind": "assistant",
                        "id": id,
                        "blocks": [block],
                        "timestamp": timestamp,
                    }));
                }
            }
            "system" | "error" => {
                let text = message
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                if text.is_empty() {
                    continue;
                }
                items.push(json!({
                    "kind": "notice",
                    "id": id,
                    "text": text,
                    "tone": if role == "error" { "danger" } else { "muted" },
                    "timestamp": timestamp,
                }));
            }
            _ => {}
        }
    }

    if let Some(persisted) = payload.get("stats").filter(|v| v.is_object()) {
        stats.apply_persisted(persisted);
    }

    let mut acp_meta = serde_json::Map::new();
    if let Some(model) = payload.get("model").filter(|v| v.is_object()) {
        acp_meta.insert("model".to_owned(), model.clone());
    }
    if let Some(level) = payload
        .get("thinkingLevel")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        acp_meta.insert("thinkingLevel".to_owned(), json!(level));
    }
    if let Some(opts) = payload
        .get("configOptions")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
    {
        acp_meta.insert("configOptions".to_owned(), Value::Array(opts.clone()));
    }
    if let Some(models) = payload
        .get("models")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
    {
        acp_meta.insert("models".to_owned(), Value::Array(models.clone()));
    }
    let acp_state = if acp_meta.is_empty() {
        None
    } else {
        Some(Value::Object(acp_meta))
    };

    let field = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let origin = Some(ArchiveOrigin {
        project_id: field("projectId"),
        session_id: field("pideckSessionId"),
        cwd: field("cwd"),
    });
    Ok(History {
        revision: Default::default(),
        session_id,
        cwd: String::new(),
        items,
        stats,
        todos: None,
        branch_model: None,
        acp_state,
        origin,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::fs;

    #[test]
    fn tool_output_pi_follows_branch_edits_and_keeps_previews_small() {
        let file = temp_file("tool-output-pi");
        let path = file.to_str().unwrap();
        let long = "文".repeat(TOOL_PREVIEW_CHARS + 20);
        let call = json!({"type":"message","id":"a","message":{"role":"assistant",
            "content":[{"type":"toolCall","id":"t","name":"read"}]}});
        let result = |id: &str, parent: &str| {
            json!({"type":"message","id":id,"parentId":parent,"message":{
                "role":"toolResult","toolCallId":"t","content":long,"details":"hidden"}})
        };
        let raw = format!("{call}\n{}\n{}", result("side", "a"), result("r", "a"));
        fs::write(&file, &raw).unwrap();
        let output = || read_tool_output(path, false, "t");
        assert_eq!(output().unwrap(), long);
        let edit = json!({"type":"context_edit","id":"e","parentId":"r","targetId":"r",
            "replacement":{"content":[{"type":"text","text":"edited"},
                {"type":"image","data":"not-for-display"},{"type":"thinking","text":"hidden"},
                {"type":"text","text":long}]}});
        let edited = format!("{raw}\n{edit}");
        fs::write(&file, &edited).unwrap();
        let full = format!("edited\n[图片]\n{long}");
        assert_eq!(output().unwrap(), full);
        let page = read_session_history(path, None, None).unwrap();
        assert_eq!(
            page["items"][0]["blocks"][0]["result"],
            truncate_chars(&full, TOOL_PREVIEW_CHARS)
        );
        fs::write(&file, format!("{edited}\n{}", result("other", "e"))).unwrap();
        assert!(output().unwrap_err().contains("多个"));
        let delete = json!({"type":"context_edit","id":"d","parentId":"e",
            "targetId":"r","replacement":null});
        fs::write(&file, format!("{edited}\n{delete}")).unwrap();
        assert!(output().unwrap_err().contains("已删除"));
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn tool_output_acp_requires_unique_saved_text_not_a_preview() {
        let file = temp_file("tool-output-acp");
        let path = file.to_str().unwrap();
        let long = "存".repeat(TOOL_PREVIEW_CHARS + 2);
        let preview = truncate_chars(&long, TOOL_PREVIEW_CHARS);
        let archive = json!({"messages":[
            {"role":"tool","id":"msg","meta":{"toolCallId":"t","fullText":long}},
            {"role":"tool","id":"fallback","meta":{"fullText":" ","result":{"text":"old"}}},
            {"role":"tool","meta":{"detailText":"detail"}},
            {"role":"tool","id":"preview","meta":{"fullText":preview}},
            {"role":"tool","id":"empty","text":"tool name","meta":{"args":{"text":"hidden"}}},
            {"role":"tool","id":"dup","meta":{"fullText":"one"}},
            {"role":"tool","meta":{"toolCallId":"dup","fullText":"two"}}
        ]});
        fs::write(&file, archive.to_string()).unwrap();
        let output = |id: &str| read_tool_output(path, true, id);
        assert_eq!(output("t").unwrap(), long);
        let page = read_acp_archive(path, None, None).unwrap();
        assert_eq!(page["items"][0]["blocks"][0]["result"], preview);
        assert_eq!(output("fallback").unwrap(), "old");
        assert_eq!(output("acp-2").unwrap(), "detail");
        assert!(output("msg").unwrap_err().contains("未找到"));
        assert!(output("dup").unwrap_err().contains("多个"));
        for id in ["empty", "preview"] {
            assert!(output(id).unwrap_err().contains("未保存"));
        }
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn tool_preview_releases_large_fields_but_counts_full_and_edited_tokens() {
        let file = temp_file("tool-preview");
        let path = file.to_str().unwrap();
        let call = json!({"type":"message","id":"a","message":{"role":"assistant",
            "content":[{"type":"toolCall","id":"t","name":"read"}]}});
        let result = json!({"type":"message","id":"r","parentId":"a","message":{
            "role":"toolResult","toolCallId":"t","details":"d".repeat(8192),
            "content":[{"type":"text","text":"中".repeat(6000)}]}});
        let raw = format!("{call}\n{result}");
        fs::write(&file, &raw).unwrap();
        let branch = read_branch(path, None).unwrap();
        let compact = &branch.messages[1].value["message"];
        assert!(compact["details"].is_null());
        assert_eq!(
            compact["content"],
            format!("{}…", "中".repeat(TOOL_PREVIEW_CHARS))
        );
        let page = read_timeline(path, false, None, None, None).unwrap();
        assert_eq!(page["stats"]["contextMessageTokens"], 4000 + 2048);
        assert_eq!(read_session_stats(path).unwrap(), page["stats"]);

        let edit = json!({"type":"context_edit","id":"e","parentId":"r","targetId":"r",
            "replacement":{"content":[{"type":"text","text":"abcd"},{"type":"image"}]}});
        fs::write(&file, format!("{raw}\n{edit}")).unwrap();
        let stats = read_session_stats(path).unwrap();
        assert_eq!(stats["contextMessageTokens"], 1 + 2048);
        let edited = read_session_history(path, None, None).unwrap();
        assert_eq!(edited["stats"], stats);
        assert_eq!(edited["items"][0]["blocks"][0]["result"], "abcd\n[图片]");
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    fn temp_file(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pideck-history-test-{}-{}",
            std::process::id(),
            name
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.join("session.jsonl")
    }

    #[test]
    fn switching_reuses_pi_and_acp_projections_but_rebuilds_pages_and_evicts_oldest() {
        let cache = TimelineCache::default();
        let pi = temp_file("switch");
        let acp = pi.with_file_name("archive.json");
        let third = pi.with_file_name("third.jsonl");
        let first = json!({"type":"message","id":"a","message":{"role":"user","content":"first"}});
        let reply = json!({"type":"message","id":"b","parentId":"a","message":{
            "role":"assistant","provider":"provider","model":"model","content":"reply"}});
        fs::write(&pi, format!("{first}\n{reply}")).unwrap();
        fs::write(
            &acp,
            json!({"thinkingLevel":"high","messages":[{"role":"user","text":"archive"}]})
                .to_string(),
        )
        .unwrap();
        fs::write(&third, first.to_string()).unwrap();
        let open = |file: &Path, limit| {
            cache
                .page(file.to_str().unwrap(), file == acp, Some(limit), None, None)
                .unwrap()
                .0
        };
        let current = || Arc::clone(&cache.recent.lock().unwrap().last().unwrap().history);
        assert_eq!(open(&pi, 1)["start"], 1);
        let original = current();
        let archive = open(&acp, 1);
        let archived = current();
        let all = open(&pi, 2);
        assert!(Arc::ptr_eq(&original, &current()));
        assert_eq!(all["items"][0]["text"], "first");
        assert_eq!(all["branchModel"]["id"], "model");
        assert_eq!(open(&acp, 1), archive);
        assert!(Arc::ptr_eq(&archived, &current()));
        open(&third, 1);
        open(&acp, 1);
        assert!(Arc::ptr_eq(&archived, &current()));
        assert_eq!(open(&pi, 2), all);
        assert!(!Arc::ptr_eq(&original, &current()));
        fs::remove_dir_all(pi.parent().unwrap()).unwrap();
    }

    #[test]
    fn reopening_checks_equal_length_edits_appends_and_missing_files() {
        let cache = TimelineCache::default();
        let file = temp_file("switch-edit");
        let path = file.to_str().unwrap();
        let open = || {
            cache
                .page(path, false, None, None, None)
                .map(|(page, _)| page)
        };
        let raw = json!({"type":"message","id":"a","message":{"role":"user","content":"first"}})
            .to_string();
        fs::write(&file, &raw).unwrap();
        let modified = fs::metadata(&file).unwrap().modified().unwrap();
        assert_eq!(open().unwrap()["items"][0]["text"], "first");
        let edited = raw.replace("first", "other");
        fs::write(&file, &edited).unwrap();
        fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert_eq!(open().unwrap()["items"][0]["text"], "other");
        let tail = json!({"type":"message","id":"b","parentId":"a","message":{"role":"user","content":"next"}});
        fs::write(&file, format!("{edited}\n{tail}")).unwrap();
        assert_eq!(open().unwrap()["total"], 2);
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
        assert!(open().is_err());
    }

    #[test]
    fn sessions_larger_than_snapshot_limit_use_tail_digest_cache_and_detect_appends() {
        let cache = TimelineCache::default();
        let file = temp_file("large-cache");
        let path = file.to_str().unwrap();
        let filler = "x".repeat(900);
        let mut raw = String::from(r#"{"type":"session","id":"big"}"#);
        let n = 10_000usize;
        for i in 0..n {
            let id = format!("m{i:05}");
            let parent = if i == 0 {
                String::new()
            } else {
                format!(",\x22parentId\x22:\x22m{:05}\x22", i - 1)
            };
            raw.push_str(&format!("\n{{\x22type\x22:\x22message\x22,\x22id\x22:\x22{id}\x22{parent},\x22message\x22:{{\x22role\x22:\x22user\x22,\x22content\x22:\x22{filler}\x22}}}}"));
        }
        assert!(raw.len() as u64 > 8 * 1024 * 1024);
        fs::write(&file, &raw).unwrap();

        let (first, _) = cache.page(path, false, Some(60), None, None).unwrap();
        assert_eq!(first["total"], n);
        let cached = Arc::clone(&cache.recent.lock().unwrap().last().unwrap().history);
        let (second, _) = cache.page(path, false, Some(60), None, None).unwrap();
        assert_eq!(second, first);
        assert!(Arc::ptr_eq(
            &cached,
            &cache.recent.lock().unwrap().last().unwrap().history
        ));

        // 早期 JSONL 翻页在缓存存在时直接命中，且不受其他会话缓存顺序影响。
        let (earlier, _) = cache.page(path, false, Some(60), Some(30), None).unwrap();
        assert_eq!(earlier["items"][0]["text"].as_str().unwrap().len(), 900);

        raw.push_str(&format!("\n{{\"type\":\"message\",\"id\":\"tail1\",\"parentId\":\"m{:05}\",\"message\":{{\"role\":\"user\",\"content\":\"appended\"}}}}", n - 1));
        fs::write(&file, &raw).unwrap();
        let (third, _) = cache.page(path, false, Some(60), None, None).unwrap();
        assert_eq!(third["total"], n + 1);
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn branch_model_follows_latest_selection_or_reply_even_outside_page() {
        let file = temp_file("branch-model");
        let path = file.to_str().unwrap();
        let reply = json!({"type":"message","id":"a","message":{
            "role":"assistant","provider":"old","model":"shared","content":"ok"}});
        let change = json!({"type":"model_change","id":"b","parentId":"a","provider":"new","modelId":"shared"});
        let sibling = json!({"type":"model_change","id":"c","parentId":"b","provider":"other","modelId":"wrong"});
        let tail = json!({"type":"message","id":"d","parentId":"b","message":{"role":"user","content":"next"}});
        fs::write(&file, format!("{reply}\n{change}\n{sibling}\n{tail}")).unwrap();
        let page = read_timeline(path, false, Some(1), None, None).unwrap();
        assert_eq!(page["branchModel"], json!({"provider":"new","id":"shared"}));
        assert_eq!(page["total"], 2);
        fs::write(
            &file,
            format!(
                "{reply}\n{change}\n{}",
                json!({"type":"message","id":"e","parentId":"a",
            "message":{"role":"user","content":"branch"}})
            ),
        )
        .unwrap();
        let page = read_timeline(path, false, Some(1), None, None).unwrap();
        assert_eq!(page["branchModel"], json!({"provider":"old","id":"shared"}));
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn todo_snapshot_follows_branch_outside_page_and_honors_clear() {
        let file = temp_file("todo");
        let path = file.to_str().unwrap();
        let plan = json!({"id":1,"todos":[{"id":7,"text":"核对旧计划","status":"in_progress"}]});
        let entry = |id: &str, parent: &str, data: Value| {
            json!({
                "type":"custom", "customType":"pi-deck-todo", "id":id, "parentId":parent, "data":data
            })
        };
        let mut lines = vec![
            entry("plan", "", json!({"version":3,"activePlan":plan})),
            entry("side", "plan", json!({"version":3})),
            json!({"type":"message","id":"a","parentId":"plan","message":{"role":"user","content":"第一轮"}}),
            json!({"type":"message","id":"b","parentId":"a","message":{"role":"user","content":"第二轮"}}),
        ];
        let page = |lines: &[Value]| {
            fs::write(
                &file,
                lines
                    .iter()
                    .map(Value::to_string)
                    .collect::<Vec<_>>()
                    .join("\n"),
            )
            .unwrap();
            read_session_history(path, Some(1), None).unwrap()
        };
        let tail = page(&lines);
        assert_eq!(tail["start"], 1);
        assert_eq!(
            tail["todos"],
            json!([{"id":"7","text":"核对旧计划","status":"running"}])
        );
        lines.push(entry("clear", "b", json!({"version":3})));
        assert_eq!(page(&lines)["todos"], json!([]));
        lines.push(entry(
            "bad",
            "plan",
            json!({"version":3,"activePlan":plan,"previousPlan":{"id":0}}),
        ));
        assert!(page(&lines).get("todos").is_none());
        lines.push(
            json!({"type":"custom", "customType":crate::todo::KEY, "id":"new", "parentId":"b",
            "data":{"items":[{"id":2,"text":"新任务","status":"pending"}],"previous":[],"next":3}}),
        );
        assert_eq!(
            page(&lines)["todos"],
            json!([{"id":"2","text":"新任务","status":"pending"}])
        );
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn history_images_follow_visible_edits_and_never_enter_pages() {
        let file = temp_file("images");
        let path = file.to_str().unwrap();
        let data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=";
        let image = json!({"type":"image","mimeType":"image/png","data":data});
        let user = |id: &str, parent: &str| {
            json!({"type":"message","id":id,"parentId":parent,
            "message":{"role":"user","content":[image]}})
        };
        let lines = [
            user("first", ""),
            user("side", "first"),
            user("removed", "first"),
            user("edited", "removed"),
            json!({"type":"context_edit","id":"delete","parentId":"edited","targetId":"removed","replacement":null}),
            json!({"type":"context_edit","id":"edit","parentId":"delete","targetId":"edited",
                "replacement":{"content":[{"type":"text","text":"保留 [图片]"},image,image]}}),
            json!({"type":"message","id":"bad","parentId":"edit","message":{"role":"user",
                "content":[{"type":"image","mimeType":"image/png","data":"bad"}]}}),
        ];
        fs::write(
            &file,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let page = read_session_history(path, Some(2), Some(2)).unwrap();
        assert_eq!(page["total"], 3);
        assert!(!page.to_string().contains(data));
        assert_eq!(page["items"][0]["text"], "");
        assert_eq!(page["items"][0]["imageCount"], 1);
        assert_eq!(page["items"][1]["text"], "保留 [图片]");
        assert_eq!(page["items"][1]["imageCount"], 2);
        assert_eq!(
            read_message_images(path, ImageTarget::User("edited")).unwrap(),
            vec![image.clone(), image]
        );
        for id in ["side", "removed", "bad", "missing", ""] {
            assert!(read_message_images(path, ImageTarget::User(id)).is_err());
        }
    }

    #[test]
    fn tool_images_are_lazy_and_follow_the_visible_result() {
        let file = temp_file("tool-images");
        let path = file.to_str().unwrap();
        let image = json!({"type":"image","mimeType":"image/png","data":"iVBORw0KGgo="});
        let result = |id: &str, parent: &str| {
            json!({"type":"message","id":id,"parentId":parent,
            "message":{"role":"toolResult","toolCallId":id,"toolName":"read","content":[image]}})
        };
        let lines = [
            json!({"type":"message","id":"a","message":{"role":"assistant","content":[
                {"type":"toolCall","id":"t","name":"read","arguments":{"path":"gone.png"}}]}}),
            result("side", "a"),
            result("t", "a"),
            result("removed", "t"),
            json!({"type":"context_edit","id":"delete","parentId":"removed","targetId":"removed","replacement":null}),
            json!({"type":"context_edit","id":"edit","parentId":"delete","targetId":"t",
                "replacement":{"content":[{"type":"text","text":"Read image file gone.png [image/png]"},image,image]}}),
            result("last", "edit"),
        ];
        fs::write(
            &file,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let page = read_session_history(path, None, None).unwrap();
        assert!(!page.to_string().contains("iVBOR"));
        assert_eq!(
            page["items"][0]["blocks"][0]["result"],
            "Read image file gone.png [image/png]\n[图片]\n[图片]"
        );
        assert_eq!(
            read_message_images(path, ImageTarget::Tool("t")).unwrap(),
            vec![image.clone(), image.clone()]
        );
        assert_eq!(
            read_message_images(path, ImageTarget::Tool("last")).unwrap(),
            vec![image]
        );
        assert!(read_message_images(path, ImageTarget::User("t")).is_err());
        for id in ["side", "removed", "missing", ""] {
            assert!(read_message_images(path, ImageTarget::Tool(id)).is_err());
        }
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn follows_active_branch_and_attaches_tool_results() {
        let file = temp_file("branch");
        let lines = [
            r#"{"type":"session","id":"s1","cwd":"C:\\work"}"#,
            r#"{"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"你好"}]}}"#,
            r#"{"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[{"type":"thinking","thinking":"想一下"},{"type":"toolCall","id":"t1","name":"read","arguments":{"path":"a.txt"}}]}}"#,
            r#"{"type":"message","id":"r1","parentId":"a1","message":{"role":"toolResult","toolCallId":"t1","toolName":"read","content":[{"type":"text","text":"file-body"}],"isError":false}}"#,
            r#"{"type":"message","id":"u2","parentId":"r1","message":{"role":"user","content":"第二轮"}}"#,
            // 非活动分支（父链仍在 u1 下），不应出现
            r#"{"type":"message","id":"x1","parentId":"u1","message":{"role":"user","content":"废弃分支"}}"#,
            // 活动叶子在最后
            r#"{"type":"message","id":"a2","parentId":"u2","message":{"role":"assistant","content":[{"type":"text","text":"完成"}]}}"#,
        ];
        fs::write(&file, lines.join("\n")).unwrap();
        let value = read_session_history(file.to_str().unwrap(), None, None).unwrap();
        assert_eq!(value["sessionId"], json!("s1"));
        assert_eq!(value["cwd"], json!("C:\\work"));
        assert_eq!(value["start"], json!(0));
        let items = value["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["text"], json!("你好"));
        assert_eq!(items[1]["blocks"][0]["type"], json!("thinking"));
        assert_eq!(items[1]["blocks"][1]["result"], json!("file-body"));
        assert_eq!(items[1]["blocks"][1]["done"], json!(true));
        assert_eq!(items[3]["blocks"][0]["text"], json!("完成"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn timeline_indexes_older_turns_and_keeps_dense_turn_intact() {
        let file = temp_file("dense");
        let path = file.to_str().unwrap();
        let mut lines = Vec::new();
        for i in 0..=455 {
            let message = if i < 36 {
                json!({"role":"user","content":format!("问题 {i}")})
            } else {
                json!({"role":"assistant","content":[{"type":"toolCall","id":format!("t{i}"),"name":"read"}]})
            };
            lines.push(json!({"type":"message","id":format!("m{i}"),"parentId":format!("m{}", i - 1),"message":message}).to_string());
        }
        fs::write(&file, lines.join("\n")).unwrap();
        let now = std::time::Instant::now();
        let page = read_timeline(path, false, Some(200), None, Some(24)).unwrap();
        let first = now.elapsed();
        let now = std::time::Instant::now();
        let prev = read_timeline(
            path,
            false,
            Some(200),
            page["start"].as_u64().map(|n| n as usize),
            Some(24),
        )
        .unwrap();
        eprintln!(
            "dense: initial {first:?}, previous {:?}, start {}, previous start {}",
            now.elapsed(),
            page["start"],
            prev["start"]
        );
        assert_eq!(page["items"][0]["id"], "m35");
        assert_eq!(page["earlierTurns"].as_array().unwrap().len(), 35);
        assert_eq!(page["earlierTurns"][0]["preview"], "问题 0");
        assert_eq!(page["earlierTurns"][34]["offset"], 34);
        assert_eq!(prev["items"].as_array().unwrap().len(), 24);
        assert!(prev.get("earlierTurns").is_none());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn ten_thousand_history_items_have_bounded_pages_and_stable_cursors() {
        use std::io::Write;
        use std::time::Instant;
        let file = temp_file("ten-thousand");
        let mut writer = std::io::BufWriter::new(fs::File::create(&file).unwrap());
        writeln!(writer, r#"{{"type":"session","id":"perf","cwd":"."}}"#).unwrap();
        for i in 0..10000 {
            let parent = (i > 0).then(|| (i - 1).to_string());
            let role = if i % 2 == 0 { "user" } else { "assistant" };
            writeln!(writer, "{}", json!({"type":"message","id":i.to_string(),"parentId":parent,
                "message":{"role":role,"content":[{"type":"text","text":format!("历史消息 {i}")}]}})).unwrap();
        }
        drop(writer);
        let path = file.to_str().unwrap();
        let cache = TimelineCache::default();
        let now = Instant::now();
        let (tail, _) = cache.page(path, false, Some(200), None, Some(24)).unwrap();
        let first = now.elapsed();
        assert_eq!(tail["start"], 9952);
        assert_eq!(tail["earlierTurns"].as_array().unwrap().len(), 4976);
        let now = Instant::now();
        for end in [9952, 5000, 48] {
            let (page, _) = cache.page(path, false, Some(200), Some(end), Some(24)).unwrap();
            assert_eq!(page["branchRevision"], tail["branchRevision"]);
            assert_eq!(page["boundaryId"], end.to_string());
            assert_eq!(page["items"][0]["id"], (end - 48).to_string());
            assert_eq!(page["items"][47]["id"], (end - 1).to_string());
            assert!(page.get("earlierTurns").is_none());
        }
        eprintln!("10k: cold={first:?}, 3 warm pages={:?}, first payload={}B",
            now.elapsed(), serde_json::to_vec(&tail).unwrap().len());
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn very_long_turn_is_bounded_and_can_be_read_to_the_start() {
        let mut items = vec![json!({"kind":"user", "id":"first", "imageCount":1})];
        items.extend((1..=1200).map(|i| json!({"kind":"assistant", "id":i})));
        let history = History {
            revision: Default::default(),
            origin: None,
            branch_model: None,
            acp_state: None,
            todos: None,
            session_id: String::new(),
            cwd: String::new(),
            items,
            stats: SessionStats::default(),
        };
        let tail = history.page(Some(200), None, Some(24));
        assert_eq!(tail["items"].as_array().unwrap().len(), 1000);
        assert_eq!(tail["start"], 201);
        assert_eq!(tail["earlierTurns"][0]["preview"], "[图片]");
        let first = history.page(Some(200), Some(201), Some(24));
        assert_eq!(first["start"], 0);
        assert_eq!(first["items"][0]["id"], "first");
        assert_eq!(first["items"][200]["id"], 200);
        assert_eq!(tail["items"][0]["id"], 201);
    }

    #[test]
    fn usage_metrics_distinguish_nested_cache_misses_and_missing_samples() {
        for usage in [
            json!({"input": 10, "cacheRead": 80, "cacheWrite": 10}),
            json!({"input_tokens": 20, "cache_read_input_tokens": 80}),
            json!({"prompt_tokens": 100, "prompt_tokens_details":{"cached_tokens":80}}),
            json!({"input_tokens": 100, "input_tokens_details":{"cached_tokens":80}}),
        ] {
            let sample = extract_usage_sample(&usage).unwrap();
            assert_eq!(sample.prompt_tokens(), Some(100));
            assert_eq!(sample.cache_hit_percent(), Some(80.0));
        }
        let mut stats = SessionStats::default();
        stats.record_call(&json!({"durationMs": 300, "usage":{"input":20,"cacheRead":0}}));
        assert_eq!(stats.cache_hit_latest, Some(0.0));
        assert_eq!(stats.total_ms, Some(300.0));
        stats.record_call(&json!({"usage":{"input":20}}));
        assert_eq!(stats.cache_hit_latest, None);
        assert_eq!(stats.total_ms, None);
        assert_eq!(stats.cache_hit_samples, 1);
    }

    #[test]
    fn aggregates_session_stats_usage_cache_and_compaction() {
        let file = temp_file("stats");
        let path = file.to_str().unwrap();
        let lines = [
            r#"{"type":"session","id":"s-stats","cwd":"C:\\work"}"#,
            r#"{"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":"第一轮问题"}}"#,
            r#"{"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[{"type":"text","text":"回答一"}],"usage":{"input":1000,"output":200,"cacheRead":3000,"cacheWrite":1000,"cost":{"total":0.0125}}}}"#,
            r#"{"type":"message","id":"u2","parentId":"a1","message":{"role":"user","content":"第二轮问题"}}"#,
            r#"{"type":"message","id":"a2","parentId":"u2","message":{"role":"assistant","content":[{"type":"text","text":"回答二"}],"usage":{"input":500,"output":300,"cacheRead":4500,"cacheWrite":0,"cost":0.0075}}}"#,
            // 被中止的调用不覆盖 requestTokens/contextTokens，但计入样本和累计用量
            r#"{"type":"message","id":"a3","parentId":"a2","message":{"role":"assistant","stopReason":"aborted","content":[{"type":"text","text":"中途停止"}],"usage":{"input":100,"output":20,"cacheRead":0,"cacheWrite":0}}}"#,
        ];
        fs::write(&file, lines.join("\n")).unwrap();
        let page = read_session_history(path, None, None).unwrap();
        let stats = &page["stats"];
        assert_eq!(stats["turns"], json!(2));
        assert_eq!(stats["modelCalls"], json!(3));
        assert_eq!(stats["inputTokens"], json!(1600));
        assert_eq!(stats["outputTokens"], json!(520));
        assert_eq!(stats["cacheRead"], json!(7500));
        assert_eq!(stats["cacheWrite"], json!(1000));
        assert_eq!(stats["cacheTotal"], json!(8500));
        assert_eq!(stats["totalTokens"], json!(10620));
        assert_eq!(stats["requestTokens"], json!(5000));
        assert_eq!(stats["contextTokens"], json!(5300));
        assert_eq!(stats["cacheHitPercent"], json!(90.0));
        assert_eq!(stats["cacheHitSampleCount"], json!(3));
        assert!((stats["cost"].as_f64().unwrap() - 0.02).abs() < 1e-9);
        assert!(stats["contextMessageTokens"].as_u64().unwrap() > 0);

        // 压缩后 contextTokens 重置为 null，直到新回复到来
        let compacted = [
            lines[0],
            lines[1],
            lines[2],
            r#"{"type":"compaction","id":"c1","parentId":"a1","summary":"已压缩摘要内容"}"#,
        ];
        fs::write(&file, compacted.join("\n")).unwrap();
        let stats_after = read_session_stats(path).unwrap();
        assert!(stats_after["contextTokens"].is_null());
        assert_eq!(stats_after["requestTokens"], json!(5000));
        assert_eq!(stats_after["cacheHitPercent"].as_f64().unwrap(), 60.0);
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn archive_change_invalidates_paging_cache() {
        let file = temp_file("acp-cache");
        let path = file.to_str().unwrap();
        let write =
            |text: &str| {
                fs::write(&file, json!({"messages":[
            {"role":"user", "id":"a", "text":text}, {"role":"user", "id":"b", "text":"尾页"}
        ]}).to_string()).unwrap()
            };
        write("旧内容");
        let tail = read_timeline(path, true, Some(200), None, Some(1)).unwrap();
        assert_eq!(tail["earlierTurns"][0]["preview"], "旧内容");
        write("更新后的内容");
        let prev = read_timeline(path, true, Some(200), Some(1), Some(1)).unwrap();
        assert_eq!(prev["items"][0]["text"], "更新后的内容");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn truncates_to_last_items() {
        let file = temp_file("limit");
        let mut lines = vec![r#"{"type":"session","id":"s2"}"#.to_owned()];
        let mut parent = "null".to_owned();
        for i in 0..6 {
            let id = format!("u{i}");
            lines.push(format!(
                r#"{{"type":"message","id":"{id}","parentId":{parent},"message":{{"role":"user","content":"m{i}"}}}}"#
            ));
            parent = format!("\"{id}\"");
        }
        fs::write(&file, lines.join("\n")).unwrap();
        let value = read_session_history(file.to_str().unwrap(), Some(2), None).unwrap();
        assert_eq!(value["total"], json!(6));
        assert_eq!(value["start"], json!(4));
        assert_eq!(value["hasMore"], json!(true));
        let items = value["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["text"], json!("m4"));

        // 用上一页的 start 作为 beforeIndex，继续向前翻页且不重复。
        let page = read_session_history(file.to_str().unwrap(), Some(2), Some(4)).unwrap();
        assert_eq!(page["start"], json!(2));
        assert_eq!(page["hasMore"], json!(true));
        let page_items = page["items"].as_array().unwrap();
        assert_eq!(page_items[0]["text"], json!("m2"));
        assert_eq!(page_items[1]["text"], json!("m3"));

        let first = read_session_history(file.to_str().unwrap(), Some(2), Some(2)).unwrap();
        assert_eq!(first["start"], json!(0));
        assert_eq!(first["hasMore"], json!(false));
        assert_eq!(first["items"].as_array().unwrap()[0]["text"], json!("m0"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn reads_acp_archive_into_timeline_items() {
        let dir =
            std::env::temp_dir().join(format!("pideck-history-test-{}-acp", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("acp.json");
        let payload = json!({
            "version": 1,
            "acpSessionId": "acp-1",
            "updatedAt": 1000,
            "messages": [
                { "id": "u1", "role": "user", "text": "改一下样式", "images": [{ "type": "image" }], "timestamp": 1000 },
                { "id": "a1", "role": "assistant", "text": "", "thinking": "先看看文件", "timestamp": 1001 },
                { "id": "t1", "role": "tool", "text": "grep", "timestamp": 1002, "meta": {
                    "toolCallId": "call-1", "kind": "search", "toolName": "grep foo", "args": { "pattern": "foo" },
                    "isError": false, "fullText": "src\\a.ts"
                } },
                { "id": "t2", "role": "tool", "meta": { "toolName": "Explore",
                    "args": { "subagent_type": "Explore", "description": "核对入口" } } },
                { "id": "t3", "role": "tool", "meta": { "toolName": "Update TODOs: 验证",
                    "args": { "newTodos": [{ "content": "验证" }] } } },
                { "id": "a2", "role": "assistant", "text": "改好了", "timestamp": 1003 },
                { "id": "s1", "role": "system", "text": "已重试", "timestamp": 1004 }
            ]
        });
        fs::write(&file, payload.to_string()).unwrap();
        let value = read_acp_archive(file.to_str().unwrap(), None, None).unwrap();
        assert_eq!(value["sessionId"], json!("acp-1"));
        let items = value["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["text"], json!("改一下样式"));
        assert_eq!(items[0]["imageCount"], 1);
        assert!(items[0].get("images").is_none());
        assert_eq!(items[1]["blocks"][0]["type"], json!("thinking"));
        assert_eq!(items[1]["blocks"][1]["type"], json!("tool"));
        assert_eq!(items[1]["blocks"][1]["name"], json!("search"));
        assert_eq!(items[1]["blocks"][1]["result"], json!("src\\a.ts"));
        assert_eq!(items[1]["blocks"][1]["args"]["pattern"], json!("foo"));
        assert_eq!(items[1]["blocks"][2]["name"], "Agent");
        assert_eq!(items[1]["blocks"][3]["name"], "TodoWrite");
        assert_eq!(items[2]["blocks"][0]["text"], json!("改好了"));
        assert_eq!(items[3]["kind"], json!("notice"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn acp_archive_merges_persisted_usage_stats_with_message_estimates() {
        let dir = std::env::temp_dir().join(format!(
            "pideck-history-test-{}-acp-stats",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("acp-stats.json");
        let payload = json!({
            "version": 1,
            "acpSessionId": "acp-stats",
            "messages": [
                { "id": "u1", "role": "user", "text": "你好", "timestamp": 1000 },
                { "id": "a1", "role": "assistant", "text": "收到", "timestamp": 1001 },
            ],
            "stats": {
                "turns": 3, "modelCalls": 4, "totalTokens": 1700,
                "inputTokens": 1000, "outputTokens": 200, "cacheRead": 300, "cacheWrite": 100,
                "contextTokens": 1500, "contextWindow": 200000, "contextPercent": 0.75,
                "cacheHitPercent": 21.4, "cacheHitAveragePercent": 25.0, "cacheHitSampleCount": 2,
                "cost": 0.12, "ttftMs": 320.0, "totalMs": 2400.0, "tps": 50.0,
                "endToEndTps": 41.7, "sessionTps": 45.5,
            }
        });
        fs::write(&file, payload.to_string()).unwrap();
        let value = read_acp_archive(file.to_str().unwrap(), None, None).unwrap();
        let stats = &value["stats"];
        assert_eq!(stats["turns"], json!(3));
        assert_eq!(stats["modelCalls"], json!(4));
        assert_eq!(stats["inputTokens"], json!(1000));
        assert_eq!(stats["outputTokens"], json!(200));
        assert_eq!(stats["cacheRead"], json!(300));
        assert_eq!(stats["cacheTotal"], json!(400));
        assert_eq!(stats["totalTokens"], json!(1700));
        assert_eq!(stats["contextTokens"], json!(1500));
        assert_eq!(stats["contextWindow"], json!(200000));
        assert_eq!(stats["contextPercent"], json!(0.75));
        assert_eq!(stats["cacheHitAveragePercent"], json!(25.0));
        assert_eq!(stats["cacheHitSampleCount"], json!(2));
        assert_eq!(stats["cost"], json!(0.12));
        assert_eq!(stats["ttftMs"], json!(320.0));
        assert_eq!(stats["tps"], json!(50.0));
        assert_eq!(stats["sessionTps"], json!(45.5));
        // 归档消息仍用于估算对话内容 token。
        assert!(
            stats["contextMessageTokens"]
                .as_u64()
                .is_some_and(|n| n > 0)
        );
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
