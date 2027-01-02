//! ACP 会话用量与性能统计：把 `usage_update`、`session/prompt` 响应的 usage 与本地回合计时
//! 汇总为与 pi 一致的 SessionStats 口径（token / 缓存命中 / 上下文 / 费用 / TTFT / TPS）。

use super::*;
use crate::history::{UsageSample, extract_usage_sample};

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

fn fill_missing(target: &mut UsageSample, other: &UsageSample) {
    target.input = target.input.or(other.input);
    target.output = target.output.or(other.output);
    target.cache_read = target.cache_read.or(other.cache_read);
    target.cache_write = target.cache_write.or(other.cache_write);
    target.total_tokens = target.total_tokens.or(other.total_tokens);
    target.cost = target.cost.or(other.cost);
}

fn parse_usage(raw: &Value) -> UsageSample {
    let mut usage = UsageSample::default();
    for obj in [raw, &raw["usage"], &raw["_meta"]["usage"]] {
        if !obj.is_object() {
            continue;
        }
        let mut sample = extract_usage_sample(obj).unwrap_or_default();
        sample.cache_read = sample.cache_read.or_else(|| {
            pick_u64(&[
                obj.get("cachedReadTokens"),
                obj.get("cached_read_tokens"),
                obj.get("cacheReadTokens"),
                obj.get("cache_read_tokens"),
                obj.get("cachedInputTokens"),
                obj.get("cached_input_tokens"),
                obj.get("prompt_cache_hit_tokens"),
            ])
        });
        sample.cache_write = sample.cache_write.or_else(|| {
            pick_u64(&[
                obj.get("cachedWriteTokens"),
                obj.get("cached_write_tokens"),
                obj.get("cacheWriteTokens"),
                obj.get("cache_write_tokens"),
                obj.get("cacheWriteInputTokens"),
                obj.get("cache_write_input_tokens"),
            ])
        });
        sample.cost = parse_cost(obj).or(sample.cost);
        fill_missing(&mut usage, &sample);
    }
    usage
}

// 部分适配器的 input 已含缓存。仅在 total - output 能核对时拆分，避免二次扣减。
fn normalize_input(usage: &mut UsageSample) {
    if let (Some(total), Some(out), Some(read)) =
        (usage.total_tokens, usage.output, usage.cache_read)
    {
        let Some(prompt) = total.checked_sub(out) else {
            return;
        };
        if usage.input.is_none() || usage.input == Some(prompt) {
            usage.input = prompt
                .checked_sub(read)
                .and_then(|n| n.checked_sub(usage.cache_write.unwrap_or(0)));
        }
    }
}

fn token_total(usage: &UsageSample) -> Option<u64> {
    usage.total_tokens.or_else(|| {
        [
            usage.input,
            usage.output,
            usage.cache_read,
            usage.cache_write,
        ]
        .into_iter()
        .flatten()
        .reduce(u64::saturating_add)
    })
}

fn parse_cost(raw: &Value) -> Option<f64> {
    let value = raw.get("cost")?;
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
    totals: UsageSample,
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
    turn_snapshot: UsageSample,
    turn_has_context: bool,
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
        self.turn_snapshot = UsageSample::default();
        self.turn_has_context = false;
    }

    /// 发送前就失败（未真正交给 agent）时撤销本回合计数。
    pub(super) fn cancel_turn(&mut self) {
        self.turns = self.turns.saturating_sub(1);
        self.turn_started = None;
        self.turn_first_text = None;
        self.turn_snapshot = UsageSample::default();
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
            self.turn_has_context = true;
        }
        if let Some(size) = pick_u64(&[pick("size")]).filter(|&n| n > 0) {
            self.context_window = Some(size);
        }
        self.recompute_context_percent();
        let mut snapshot = parse_usage(update);
        if self.turn_started.is_none() {
            normalize_input(&mut snapshot);
            let total = snapshot.total_tokens;
            let has_tokens = token_total(&snapshot).is_some();
            fill_missing(&mut snapshot, &self.totals);
            if has_tokens {
                snapshot.total_tokens = total;
                snapshot.total_tokens = token_total(&snapshot);
            }
            self.totals = snapshot;
        } else {
            // 只保留本轮上报过的字段，不把上回合的缓存读数当成零增量。
            fill_missing(&mut snapshot, &self.turn_snapshot);
            self.turn_snapshot = snapshot;
            if let Some(cost) = self.turn_snapshot.cost {
                self.totals.cost = Some(cost);
            }
        }
    }

    fn settle_usage(&mut self, result: Option<&Value>) -> UsageSample {
        let mut snapshot = std::mem::take(&mut self.turn_snapshot);
        normalize_input(&mut snapshot);
        let totals = &mut self.totals;
        let delta = |now: Option<u64>, base: Option<u64>| now?.checked_sub(base.unwrap_or(0));
        let mut usage = result.map(parse_usage).unwrap_or_default();
        // prompt 回包是本轮值，缺项才用累计快照的差额；两路数据不能相加。
        let diff = UsageSample {
            input: delta(snapshot.input, totals.input),
            output: delta(snapshot.output, totals.output),
            cache_read: delta(snapshot.cache_read, totals.cache_read),
            cache_write: delta(snapshot.cache_write, totals.cache_write),
            total_tokens: delta(snapshot.total_tokens, totals.total_tokens),
            cost: None,
        };
        fill_missing(&mut usage, &diff);
        normalize_input(&mut usage);
        let add = |base: &mut Option<u64>, n: Option<u64>| {
            if let Some(n) = n {
                *base = Some(base.unwrap_or(0).saturating_add(n));
            }
        };
        add(&mut totals.input, usage.input);
        add(&mut totals.output, usage.output);
        add(&mut totals.cache_read, usage.cache_read);
        add(&mut totals.cache_write, usage.cache_write);
        add(&mut totals.total_tokens, token_total(&usage));
        if snapshot.cost.is_none() {
            if let Some(cost) = usage.cost {
                totals.cost = Some(totals.cost.unwrap_or(0.0) + cost);
            }
        }
        usage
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

        let turn_usage = self.settle_usage(result);
        let hit = turn_usage.cache_hit_percent();
        if let Some(hit) = hit {
            self.cache_hit_sum += hit;
            self.cache_hit_samples += 1;
        }
        if !self.turn_has_context {
            if let Some(context) = turn_usage.context_tokens() {
                self.context_tokens = Some(context);
                self.recompute_context_percent();
            }
        }
        if !succeeded {
            return;
        }
        self.cache_hit_latest = hit;
        self.request_tokens = turn_usage.prompt_tokens();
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
        self.totals = extract_usage_sample(stats).unwrap_or_default();
        self.totals.total_tokens = token_total(&self.totals);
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
        self.recompute_context_percent();
    }

    pub(super) fn to_json(&self) -> Value {
        let UsageSample {
            input,
            output,
            cache_read,
            cache_write,
            total_tokens,
            cost,
        } = &self.totals;
        let cache_total = (cache_read.is_some() || cache_write.is_some()).then(|| {
            cache_read
                .unwrap_or(0)
                .saturating_add(cache_write.unwrap_or(0))
        });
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
            "cost": cost,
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
        usage.apply_usage_update(&json!({"outputTokens":80}));
        assert_eq!(usage.to_json()["totalTokens"], 500);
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
    fn partial_response_keeps_snapshot_cache_and_does_not_recount_previous_turns() {
        let mut usage = AcpUsage::default();
        usage.begin_turn();
        usage.finish_turn(
            Some(&json!({"usage":{
                "prompt_tokens": 100, "prompt_tokens_details": {"cached_tokens":80},
                "completion_tokens": 20, "cost":0.1
            }})),
            true,
        );
        let first = usage.to_json();
        assert_eq!(first["inputTokens"], 20);
        assert_eq!(first["cacheHitPercent"], 80.0);
        assert_eq!(first["cost"], 0.1);

        usage.begin_turn();
        usage.apply_usage_update(
            &json!({"_meta":{"usage":{"inputTokens":220,"cachedReadTokens":80}}}),
        );
        usage.apply_usage_update(&json!({"outputTokens":60, "cost":0.3}));
        usage.finish_turn(Some(&json!({"usage":{"outputTokens":40,"cost":0.2}})), true);
        let stats = usage.to_json();
        assert_eq!(stats["inputTokens"], 220);
        assert_eq!(stats["totalTokens"], 360);
        assert_eq!(stats["contextTokens"], 240);
        assert_eq!(stats["cacheHitPercent"], 0.0);
        assert_eq!(stats["cacheHitAveragePercent"], 40.0);
        assert_eq!(stats["cacheHitSampleCount"], 2);
        assert_eq!(stats["cost"], 0.3);
    }

    #[test]
    fn missing_read_is_not_a_miss_or_the_previous_hit() {
        let mut usage = AcpUsage::default();
        usage.begin_turn();
        usage.finish_turn(
            Some(&json!({"usage":{"inputTokens":100, "outputTokens":10,
            "totalTokens":110, "cachedReadTokens":60}})),
            true,
        );
        assert_eq!(usage.to_json()["totalTokens"], 110);
        assert_eq!(usage.to_json()["cacheHitPercent"], 60.0);
        let mut resumed = AcpUsage::default();
        resumed.restore(&usage.to_json());
        for sample in [
            json!({"inputTokens":20,"cachedWriteTokens":10}),
            json!({"cachedReadTokens":40}),
            json!({}),
        ] {
            resumed.begin_turn();
            resumed.finish_turn(Some(&json!({"usage":sample})), true);
            let stats = resumed.to_json();
            assert!(stats["cacheHitPercent"].is_null());
            assert_eq!(stats["cacheHitSampleCount"], 1);
            assert_eq!(stats["cacheHitAveragePercent"], 60.0);
        }
    }

    #[test]
    fn metadata_and_total_fill_missing_breakdown_without_overwriting_context() {
        let mut usage = AcpUsage::default();
        usage.begin_turn();
        usage.apply_usage_update(&json!({"used":35,"size":500}));
        usage.finish_turn(
            Some(&json!({"usage":{"totalTokens":110,"outputTokens":10},
            "_meta":{"usage":{"cache":{"read":75}}}})),
            true,
        );
        let stats = usage.to_json();
        assert_eq!(stats["contextTokens"], 35);
        assert_eq!(stats["inputTokens"], 25);
        assert_eq!(stats["cacheHitPercent"], 75.0);
        assert_eq!(stats["totalTokens"], 110);
        usage.begin_turn();
        usage.finish_turn(
            Some(&json!({"usage":{"input_tokens":100,
            "input_tokens_details":{"cached_tokens":10},"output_tokens":20}})),
            false,
        );
        assert_eq!(usage.to_json()["cacheHitPercent"], 75.0);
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
