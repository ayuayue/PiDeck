//! ACP 会话用量与性能统计：把 `usage_update`、`session/prompt` 响应的 usage 与本地回合计时
//! 汇总为与 pi 一致的 SessionStats 口径（token / 缓存命中 / 上下文 / 费用 / TTFT / TPS）。

use super::*;

fn finite_u64(value: &Value) -> Option<u64> {
    let number = value.as_u64().or_else(|| {
        value
            .as_f64()
            .filter(|n| n.is_finite() && *n >= 0.0)
            .map(|n| n.round() as u64)
    })?;
    Some(number)
}

fn finite_f64(value: &Value) -> Option<f64> {
    value.as_f64().filter(|n| n.is_finite() && *n >= 0.0)
}

fn pick_u64(list: &[Option<&Value>]) -> Option<u64> {
    list.iter().flatten().find_map(|v| finite_u64(v))
}

#[derive(Default, Clone)]
struct Breakdown {
    input: Option<u64>,
    output: Option<u64>,
    cache_read: Option<u64>,
    cache_write: Option<u64>,
}

impl Breakdown {
    fn any(&self) -> bool {
        self.input.is_some()
            || self.output.is_some()
            || self.cache_read.is_some()
            || self.cache_write.is_some()
    }

    fn delta_since(&self, base: &Breakdown) -> Breakdown {
        let sub =
            |now: Option<u64>, prev: Option<u64>| now.map(|n| n.saturating_sub(prev.unwrap_or(0)));
        Breakdown {
            input: sub(self.input, base.input),
            output: sub(self.output, base.output),
            cache_read: sub(self.cache_read, base.cache_read),
            cache_write: sub(self.cache_write, base.cache_write),
        }
    }
}

fn parse_breakdown(raw: &Value) -> Breakdown {
    let nested = raw.get("usage").filter(|v| v.is_object());
    let pick =
        |key: &str| -> Option<&Value> { raw.get(key).or_else(|| nested.and_then(|n| n.get(key))) };
    let input = pick_u64(&[
        pick("inputTokens"),
        pick("input_tokens"),
        pick("promptTokens"),
        pick("prompt_tokens"),
        pick("input"),
    ]);
    let output = pick_u64(&[
        pick("outputTokens"),
        pick("output_tokens"),
        pick("completionTokens"),
        pick("completion_tokens"),
        pick("output"),
    ]);
    let cache_read = pick_u64(&[
        pick("cachedReadTokens"),
        pick("cached_read_tokens"),
        pick("cacheRead"),
        pick("cache_read"),
        pick("cachedInputTokens"),
        pick("cacheReadTokens"),
        pick("cacheReadInputTokens"),
        pick("cache_read_input_tokens"),
    ]);
    let cache_write = pick_u64(&[
        pick("cachedWriteTokens"),
        pick("cached_write_tokens"),
        pick("cacheWrite"),
        pick("cache_write"),
        pick("cacheWriteTokens"),
        pick("cacheWriteInputTokens"),
        pick("cacheCreationInputTokens"),
        pick("cache_creation_input_tokens"),
    ]);
    Breakdown {
        input,
        output,
        cache_read,
        cache_write,
    }
}

fn parse_cost(raw: &Value) -> Option<f64> {
    let nested = raw.get("usage").filter(|v| v.is_object());
    let value = raw
        .get("cost")
        .or_else(|| nested.and_then(|n| n.get("cost")))?;
    if let Some(number) = finite_f64(value) {
        return Some(number);
    }
    let obj = value.as_object()?;
    let amount = finite_f64(obj.get("amount")?)?;
    let currency = obj
        .get("currency")
        .and_then(Value::as_str)
        .unwrap_or("USD")
        .trim()
        .to_ascii_uppercase();
    match currency.as_str() {
        "" | "USD" => Some(amount),
        // 前端按 USD 口径换算人民币展示；其它币种无法可靠折算时不展示。
        "CNY" | "RMB" => Some(amount / 7.2),
        _ => None,
    }
}

#[derive(Default, Clone)]
pub(super) struct AcpUsage {
    turns: usize,
    model_calls: usize,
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
    context_tokens: Option<u64>,
    context_window: Option<u64>,
    context_percent: Option<f64>,
    request_tokens: Option<u64>,
    cache_hit_latest: Option<f64>,
    cache_hit_sum: f64,
    cache_hit_samples: usize,
    ttft_ms: Option<f64>,
    total_ms: Option<f64>,
    tps: Option<f64>,
    end_to_end_tps: Option<f64>,
    session_output_tokens: u64,
    session_decode_ms: f64,
    session_tps: Option<f64>,
    // 当前回合临时状态
    turn_started: Option<Instant>,
    turn_first_text: Option<Instant>,
    turn_usage: Breakdown,
    turn_saw_cumulative: bool,
    turn_base: Breakdown,
    cumulative: Breakdown,
}

impl AcpUsage {
    fn recompute_context_percent(&mut self) {
        self.context_percent = match (self.context_tokens, self.context_window) {
            (Some(used), Some(size)) if size > 0 => {
                Some(((used as f64 / size as f64) * 100.0).clamp(0.0, 100.0))
            }
            _ => None,
        };
    }

    pub(super) fn begin_turn(&mut self) {
        self.turns += 1;
        self.turn_started = Some(Instant::now());
        self.turn_first_text = None;
        self.turn_usage = Breakdown::default();
        self.turn_saw_cumulative = false;
        self.turn_base = self.cumulative.clone();
    }

    /// 发送前就失败（未真正交给 agent）时撤销本回合计数。
    pub(super) fn cancel_turn(&mut self) {
        self.turns = self.turns.saturating_sub(1);
        self.turn_started = None;
        self.turn_first_text = None;
        self.turn_usage = Breakdown::default();
        self.turn_saw_cumulative = false;
    }

    pub(super) fn mark_first_text(&mut self) {
        if self.turn_first_text.is_none() && self.turn_started.is_some() {
            self.turn_first_text = Some(Instant::now());
        }
    }

    pub(super) fn apply_usage_update(&mut self, update: &Value) {
        let nested = update.get("usage").filter(|v| v.is_object());
        let pick = |key: &str| -> Option<&Value> {
            update.get(key).or_else(|| nested.and_then(|n| n.get(key)))
        };
        if let Some(used) = pick_u64(&[pick("used")]) {
            self.context_tokens = Some(used);
        }
        if let Some(size) = pick_u64(&[pick("size")]).filter(|&n| n > 0) {
            self.context_window = Some(size);
        }
        if let Some(cost) = parse_cost(update) {
            self.has_cost = true;
            self.cost = cost;
        }
        self.recompute_context_percent();
        let breakdown = parse_breakdown(update);
        if breakdown.any() {
            self.cumulative = breakdown;
            if self.turn_started.is_none() {
                // 空闲/恢复时的快照直接作为累计基线。
                self.set_totals(&self.cumulative.clone());
            } else {
                self.turn_saw_cumulative = true;
            }
        }
    }

    fn set_totals(&mut self, usage: &Breakdown) {
        if let Some(n) = usage.input {
            self.has_input = true;
            self.input_tokens = n;
        }
        if let Some(n) = usage.output {
            self.has_output = true;
            self.output_tokens = n;
        }
        if let Some(n) = usage.cache_read {
            self.has_cache_read = true;
            self.cache_read = n;
        }
        if let Some(n) = usage.cache_write {
            self.has_cache_write = true;
            self.cache_write = n;
        }
    }

    fn accumulate(&mut self, usage: &Breakdown) {
        if let Some(n) = usage.input {
            self.has_input = true;
            self.input_tokens = self.input_tokens.saturating_add(n);
        }
        if let Some(n) = usage.output {
            self.has_output = true;
            self.output_tokens = self.output_tokens.saturating_add(n);
        }
        if let Some(n) = usage.cache_read {
            self.has_cache_read = true;
            self.cache_read = self.cache_read.saturating_add(n);
        }
        if let Some(n) = usage.cache_write {
            self.has_cache_write = true;
            self.cache_write = self.cache_write.saturating_add(n);
        }
    }

    fn prompt_tokens(usage: &Breakdown) -> Option<u64> {
        let input = usage.input?;
        let total = input
            .saturating_add(usage.cache_read.unwrap_or(0))
            .saturating_add(usage.cache_write.unwrap_or(0));
        (total > 0).then_some(total)
    }

    fn cache_hit_percent(usage: &Breakdown) -> Option<f64> {
        if usage.cache_read.is_none() && usage.cache_write.is_none() {
            return None;
        }
        let denominator = usage
            .input
            .unwrap_or(0)
            .saturating_add(usage.cache_read.unwrap_or(0))
            .saturating_add(usage.cache_write.unwrap_or(0));
        (denominator > 0)
            .then(|| (usage.cache_read.unwrap_or(0) as f64 / denominator as f64) * 100.0)
    }

    pub(super) fn finish_turn(&mut self, result: Option<&Value>, succeeded: bool) {
        let now = Instant::now();
        let started = self.turn_started.take();
        let first_text = self.turn_first_text.take();
        let total_ms = started
            .map(|s| now.duration_since(s).as_secs_f64() * 1000.0)
            .filter(|ms| ms.is_finite() && *ms >= 0.0);
        let ttft_ms = total_ms.and_then(|total| {
            first_text.zip(started).map(|(first, start)| {
                let ms = first.duration_since(start).as_secs_f64() * 1000.0;
                ms.clamp(0.0, total)
            })
        });
        self.model_calls += 1;

        let mut turn_usage = std::mem::take(&mut self.turn_usage);
        if !turn_usage.any() {
            if let Some(value) = result {
                let raw = value
                    .get("usage")
                    .or_else(|| value.get("_meta").and_then(|m| m.get("usage")));
                if let Some(raw) = raw.filter(|v| v.is_object()) {
                    turn_usage = parse_breakdown(raw);
                }
            }
        }
        if !turn_usage.any() && self.turn_saw_cumulative {
            turn_usage = self.cumulative.delta_since(&self.turn_base);
        }
        self.turn_saw_cumulative = false;

        let has_usage = turn_usage.any();
        if has_usage {
            self.accumulate(&turn_usage);
            if let Some(hit) = Self::cache_hit_percent(&turn_usage) {
                self.cache_hit_sum += hit;
                self.cache_hit_samples += 1;
            }
            if self.context_tokens.is_none() {
                if let Some(output) = turn_usage.output.filter(|&n| n > 0) {
                    if let Some(prompt) = Self::prompt_tokens(&turn_usage) {
                        self.context_tokens = Some(prompt.saturating_add(output));
                        self.recompute_context_percent();
                    }
                }
            }
        }
        if !succeeded {
            return;
        }
        if has_usage {
            if let Some(hit) = Self::cache_hit_percent(&turn_usage) {
                self.cache_hit_latest = Some(hit);
            }
            self.request_tokens = Self::prompt_tokens(&turn_usage).or(self.request_tokens);
        }
        if let Some(total) = total_ms {
            self.total_ms = Some(total);
            self.ttft_ms = ttft_ms;
            let output = turn_usage.output.filter(|&n| n > 0);
            self.end_to_end_tps = output
                .filter(|_| total > 0.0)
                .map(|out| out as f64 * 1000.0 / total);
            let decode_ms = total - ttft_ms.unwrap_or(0.0);
            self.tps = output
                .filter(|_| decode_ms > 0.0)
                .map(|out| out as f64 * 1000.0 / decode_ms);
            if let (Some(out), true) = (output, decode_ms > 0.0) {
                self.session_output_tokens = self.session_output_tokens.saturating_add(out);
                self.session_decode_ms += decode_ms;
                if self.session_decode_ms > 0.0 {
                    self.session_tps =
                        Some(self.session_output_tokens as f64 * 1000.0 / self.session_decode_ms);
                }
            }
        }
    }

    pub(super) fn restore(&mut self, stats: &Value) {
        if let Some(n) = finite_u64(&stats["turns"]) {
            self.turns = n as usize;
        }
        if let Some(n) = finite_u64(&stats["modelCalls"]) {
            self.model_calls = n as usize;
        }
        if let Some(n) = finite_u64(&stats["inputTokens"]) {
            self.has_input = true;
            self.input_tokens = n;
        }
        if let Some(n) = finite_u64(&stats["outputTokens"]) {
            self.has_output = true;
            self.output_tokens = n;
        }
        if let Some(n) = finite_u64(&stats["cacheRead"]) {
            self.has_cache_read = true;
            self.cache_read = n;
        }
        if let Some(n) = finite_u64(&stats["cacheWrite"]) {
            self.has_cache_write = true;
            self.cache_write = n;
        }
        if let Some(c) = finite_f64(&stats["cost"]) {
            self.has_cost = true;
            self.cost = c;
        }
        if let Some(n) = finite_u64(&stats["contextTokens"]) {
            self.context_tokens = Some(n);
        }
        if let Some(n) = finite_u64(&stats["contextWindow"]).filter(|&n| n > 0) {
            self.context_window = Some(n);
        }
        if let Some(n) = finite_u64(&stats["requestTokens"]) {
            self.request_tokens = Some(n);
        }
        if let Some(p) = finite_f64(&stats["cacheHitPercent"]) {
            self.cache_hit_latest = Some(p);
        }
        if let Some(n) = finite_u64(&stats["cacheHitSampleCount"]) {
            self.cache_hit_samples = n as usize;
        }
        if let Some(p) = finite_f64(&stats["cacheHitAveragePercent"]) {
            self.cache_hit_sum = p * self.cache_hit_samples as f64;
        }
        if let Some(ms) = finite_f64(&stats["ttftMs"]) {
            self.ttft_ms = Some(ms);
        }
        if let Some(ms) = finite_f64(&stats["totalMs"]) {
            self.total_ms = Some(ms);
        }
        if let Some(v) = finite_f64(&stats["tps"]) {
            self.tps = Some(v);
        }
        if let Some(v) = finite_f64(&stats["endToEndTps"]) {
            self.end_to_end_tps = Some(v);
        }
        if let Some(v) = finite_f64(&stats["sessionTps"]) {
            self.session_tps = Some(v);
        }
        self.cumulative = Breakdown {
            input: self.has_input.then_some(self.input_tokens),
            output: self.has_output.then_some(self.output_tokens),
            cache_read: self.has_cache_read.then_some(self.cache_read),
            cache_write: self.has_cache_write.then_some(self.cache_write),
        };
        self.recompute_context_percent();
    }

    pub(super) fn to_json(&self) -> Value {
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
        let cache_hit_avg = (self.cache_hit_samples > 0)
            .then(|| (self.cache_hit_sum / self.cache_hit_samples as f64).clamp(0.0, 100.0));
        json!({
            "turns": self.turns,
            "modelCalls": self.model_calls,
            "inputTokens": input,
            "outputTokens": output,
            "cacheRead": cache_read,
            "cacheWrite": cache_write,
            "cacheTotal": cache_total,
            "totalTokens": total_tokens,
            "requestTokens": self.request_tokens,
            "contextTokens": self.context_tokens,
            "contextWindow": self.context_window,
            "contextPercent": self.context_percent,
            "contextMessageTokens": Value::Null,
            "cacheHitPercent": self.cache_hit_latest,
            "cacheHitAveragePercent": cache_hit_avg,
            "cacheHitSampleCount": self.cache_hit_samples,
            "cost": self.has_cost.then_some(self.cost),
            "ttftMs": self.ttft_ms,
            "totalMs": self.total_ms,
            "tps": self.tps,
            "endToEndTps": self.end_to_end_tps,
            "sessionTps": self.session_tps,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_usage_update_reaches_shared_state_stats() {
        let shared = Arc::new(Mutex::new(AcpShared::new()));
        {
            let mut s = shared.lock().unwrap();
            s.acp_session_id = "s1".into();
            s.status = "ready".into();
        }
        handle_session_update(
            &shared,
            &json!({
                "sessionId": "s1",
                "update": {
                    "sessionUpdate": "usage_update", "used": 300, "size": 1000,
                    "cost": { "amount": 0.01, "currency": "USD" },
                },
            }),
        );
        let state = shared.lock().unwrap().to_json();
        assert_eq!(state["stats"]["contextTokens"], json!(300));
        assert_eq!(state["stats"]["contextWindow"], json!(1000));
        assert_eq!(state["stats"]["contextPercent"], json!(30.0));
        assert_eq!(state["stats"]["cost"], json!(0.01));
    }

    #[test]
    fn usage_update_gauge_and_breakdown_snapshot() {
        let mut usage = AcpUsage::default();
        usage.apply_usage_update(&json!({
            "sessionUpdate": "usage_update",
            "used": 1200, "size": 100000, "cost": { "amount": 0.05, "currency": "USD" },
        }));
        let stats = usage.to_json();
        assert_eq!(stats["contextTokens"], json!(1200));
        assert_eq!(stats["contextWindow"], json!(100000));
        assert_eq!(stats["contextPercent"], json!(1.2));
        assert_eq!(stats["cost"], json!(0.05));

        // 嵌套 usage 变体 + 快照型 token 明细（空闲时直接作为累计值）。
        usage.apply_usage_update(&json!({
            "sessionUpdate": "usage_update",
            "usage": { "used": 500, "size": 1000, "inputTokens": 300, "outputTokens": 50, "cachedReadTokens": 100, "cachedWriteTokens": 20 },
        }));
        let stats = usage.to_json();
        assert_eq!(stats["contextTokens"], json!(500));
        assert_eq!(stats["inputTokens"], json!(300));
        assert_eq!(stats["outputTokens"], json!(50));
        assert_eq!(stats["cacheRead"], json!(100));
        assert_eq!(stats["cacheWrite"], json!(20));
        assert_eq!(stats["cacheTotal"], json!(120));
        assert_eq!(stats["totalTokens"], json!(470));
    }

    #[test]
    fn turn_usage_accumulates_cache_hit_and_perf() {
        let mut usage = AcpUsage::default();
        usage.begin_turn();
        usage.mark_first_text();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let response = json!({ "stopReason": "end_turn",
            "usage": { "inputTokens": 100, "outputTokens": 50, "cachedReadTokens": 300, "cachedWriteTokens": 0 } });
        usage.finish_turn(Some(&response), true);
        let stats = usage.to_json();
        assert_eq!(stats["turns"], json!(1));
        assert_eq!(stats["modelCalls"], json!(1));
        assert_eq!(stats["inputTokens"], json!(100));
        assert_eq!(stats["outputTokens"], json!(50));
        assert_eq!(stats["cacheRead"], json!(300));
        assert_eq!(stats["totalTokens"], json!(450));
        assert_eq!(stats["requestTokens"], json!(400));
        assert_eq!(stats["cacheHitPercent"], json!(75.0));
        assert_eq!(stats["cacheHitSampleCount"], json!(1));
        assert!(stats["ttftMs"].as_f64().is_some());
        assert!(stats["totalMs"].as_f64().is_some());
        assert!(stats["tps"].as_f64().is_some());
        // 未收到 usage_update 时用 prompt + output 估算上下文占用。
        assert_eq!(stats["contextTokens"], json!(450));
    }

    #[test]
    fn cumulative_updates_count_turn_delta_once() {
        let mut usage = AcpUsage::default();
        usage.apply_usage_update(&json!({
            "sessionUpdate": "usage_update", "used": 100, "size": 1000,
            "inputTokens": 80, "outputTokens": 10, "cachedReadTokens": 0, "cachedWriteTokens": 0,
        }));
        usage.begin_turn();
        usage.apply_usage_update(&json!({
            "sessionUpdate": "usage_update", "used": 200, "size": 1000,
            "inputTokens": 180, "outputTokens": 30, "cachedReadTokens": 40, "cachedWriteTokens": 10,
        }));
        usage.apply_usage_update(&json!({
            "sessionUpdate": "usage_update", "used": 260, "size": 1000,
            "inputTokens": 230, "outputTokens": 45, "cachedReadTokens": 40, "cachedWriteTokens": 20,
        }));
        usage.finish_turn(None, true);
        let stats = usage.to_json();
        assert_eq!(stats["inputTokens"], json!(230));
        assert_eq!(stats["outputTokens"], json!(45));
        assert_eq!(stats["cacheRead"], json!(40));
        assert_eq!(stats["cacheWrite"], json!(20));
        assert_eq!(stats["contextTokens"], json!(260));
        assert_eq!(stats["contextWindow"], json!(1000));
        assert_eq!(stats["cacheHitSampleCount"], json!(1));
    }
}
