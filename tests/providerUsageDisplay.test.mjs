/**
 * Provider 用量展示纯函数：usageTone 档位（≥90 红 / ≥70 橙 / 其余绿）、
 * usagePercent 推导、徽标主值文本、余额格式化与相对时间。三处消费
 * （圆球/模型卡片/选择器行）共用，视觉阈值（≥90 红 / ≥70 橙 / 其余绿；剩余 <10% 橙、≤0 红）在此锁定。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const display = loadTsCommonJs("src/renderer/src/utils/providerUsageDisplay.ts");

function balanceResult(value, currency) {
	return { success: true, kind: "balance", balance: { value, currency } };
}

function periodsResult(percents) {
	const periods = {};
	if (percents.rolling != null) periods.rolling = { percent: percents.rolling };
	if (percents.weekly != null) periods.weekly = { percent: percents.weekly };
	if (percents.monthly != null) periods.monthly = { percent: percents.monthly };
	return { success: true, kind: "periods", periods };
}

function creditsResult(credits) {
	return { success: true, kind: "credits", credits };
}

test("usageTone：百分比档位（≥90 红 / ≥70 橙 / 其余绿）", () => {
	assert.equal(display.usageTone(periodsResult({ rolling: 30, weekly: 80, monthly: 10 })), "low");
	assert.equal(display.usageTone(periodsResult({ rolling: 95 })), "empty");
	assert.equal(display.usageTone(periodsResult({ rolling: 69.4 })), "ok");
	// 70 与 90 属于高档位起点
	assert.equal(display.usageTone(periodsResult({ rolling: 70 })), "low");
	assert.equal(display.usageTone(periodsResult({ rolling: 90 })), "empty");
});

test("usageTone：credits 优先 windows 最高窗；余额 ≤0 红", () => {
	assert.equal(
		display.usageTone(
			creditsResult({
				windows: [
					{ key: "fiveHour", total: 100, used: 92 },
					{ key: "weekly", total: 100, used: 10 },
				],
			}),
		),
		"empty",
	);
	// remaining 反推 used：total 200 remaining 60 → 70% → low
	assert.equal(display.usageTone(creditsResult({ total: 200, remaining: 60 })), "low");
	assert.equal(display.usageTone(balanceResult(86.3, "CNY")), "ok");
	assert.equal(display.usageTone(balanceResult(0, "CNY")), "empty");
	// total 1000 remaining 50 → 已用 95% → empty（百分比档优先于剩余比例档）
	assert.equal(display.usageTone(creditsResult({ total: 1000, remaining: 50 })), "empty");
	// total 1000 remaining 0 → 已用 100% → empty
	assert.equal(display.usageTone(creditsResult({ total: 1000, remaining: 0 })), "empty");
	// 只有剩余量（无总额）→ ok（无上限概念不判橙红）
	assert.equal(display.usageTone(creditsResult({ remaining: 5 })), "ok");
	// 只有已用量（无总额）→ 中性灰
	assert.equal(display.usageTone(creditsResult({ used: 42 })), "neutral");
});

test("usageTone：失败结果返回 neutral（inline 层会先按失败不渲染）", () => {
	assert.equal(display.usageTone({ success: false, error: "x" }), "neutral");
});

test("usageToneForPercent：Details 逐窗口行与 usageTone 同阈值", () => {
	assert.equal(display.usageToneForPercent(null), "neutral");
	assert.equal(display.usageToneForPercent(69.9), "ok");
	assert.equal(display.usageToneForPercent(70), "low");
	assert.equal(display.usageToneForPercent(90), "empty");
});

test("tone → 样式类映射（语义 token：success/warning/danger，进度条与文字分列）", () => {
	assert.match(display.USAGE_TONE_TEXT_CLASS.ok, /text-success/);
	assert.match(display.USAGE_TONE_TEXT_CLASS.low, /text-warning/);
	assert.match(display.USAGE_TONE_TEXT_CLASS.empty, /text-danger/);
	assert.match(display.USAGE_TONE_BAR_CLASS.empty, /bg-danger/);
	assert.match(display.USAGE_TONE_BAR_CLASS.low, /bg-warning/);
	assert.match(display.USAGE_TONE_BAR_CLASS.ok, /bg-success/);
});

test("usagePercent：periods 封顶 100；credits remaining 可反推 used", () => {
	assert.equal(display.usagePercent(periodsResult({ rolling: 130, weekly: 5 })), 100);
	assert.equal(display.usagePercent(creditsResult({ total: 200, remaining: 60 })), 70, "used = total - remaining = 140 → 70%");
	// total<=0 不产生百分比（避免除零误报 danger）
	assert.equal(display.usagePercent(creditsResult({ total: 0, used: 10 })), null);
	assert.equal(display.usagePercent(balanceResult(10, "USD")), null);
});

test("usageWindowPercent：used 缺失时用 total - remaining 反推（Details 面板与 inline 共用）", () => {
	// 回归：自建网关的余额接口只给「剩余 + 总额」，没有 used 字段。
	// 详情面板曾直接读 window.used，导致进度条恒为空、百分比恒显示「—」。
	assert.equal(display.usageWindowPercent({ total: 4500, remaining: 4469 }), (31 / 4500) * 100);
	// 按整数百分比渲染（Details 行显示 xx%）：0.69% → 1%
	assert.equal(Math.round(display.usageWindowPercent({ total: 4500, remaining: 4469 })), 1);
	// 显式 used 优先，不因 remaining 存在而改写
	assert.equal(display.usageWindowPercent({ total: 100, used: 92, remaining: 999 }), 92);
	// total 缺失、或 used/remaining 都缺失时不产生百分比（宁可留空也不臆造）
	assert.equal(display.usageWindowPercent({ remaining: 4469 }), null);
	assert.equal(display.usageWindowPercent({ total: 4500 }), null);
	// total<=0 不产生百分比（避免除零）
	assert.equal(display.usageWindowPercent({ total: 0, remaining: 0 }), null);
	// 用超（used > total）封顶 100
	assert.equal(display.usageWindowPercent({ total: 100, used: 150 }), 100);
	// 无额度明细时用服务端 percent 兜底（智谱老套餐 token 窗只回 percentage）
	assert.equal(display.usageWindowPercent({ percent: 9 }), 9);
	assert.equal(display.usageWindowPercent({ percent: 130 }), 100);
	assert.equal(display.usageWindowPercent({ percent: -5 }), 0);
	// total/used 可算时以计算值为准，percent 只兜底
	assert.equal(display.usageWindowPercent({ total: 100, used: 20, percent: 80 }), 20);
});

test("usagePercent/usageBadgeSegments：percent-only 窗口照常出百分比与档位", () => {
	const t = (key) => `#${key}`;
	const json = (value) => JSON.stringify(value);
	// 老套餐：5h 窗只有 percent，MCP 月额度带额度明细
	const result = creditsResult({
		windows: [
			{ key: "fiveHour", percent: 9 },
			{ key: "mcpMonthly", total: 100, used: 1 },
		],
	});
	assert.equal(display.usagePercent(result), 9);
	assert.equal(display.usageTone(result), "ok");
	// percent 参与档位判定（≥90 红）
	assert.equal(display.usageTone(creditsResult({ windows: [{ key: "fiveHour", percent: 92 }] })), "empty");
	assert.equal(
		json(display.usageBadgeSegments(result, t)),
		json([
			{ labelKey: "sessionContext.usageWindowFiveHour", text: "9%", tone: "ok" },
			{ labelKey: "sessionContext.usageWindowMcpMonthly", text: "1%", tone: "ok" },
		]),
	);
});

test("formatUsageBadgeText：periods/credits-windows 出百分比，balance 出余额，credits 出剩余", () => {
	assert.equal(display.formatUsageBadgeText(periodsResult({ rolling: 12.4 })), "12%");
	assert.equal(display.formatUsageBadgeText(balanceResult(86.3, "CNY")), "¥86.3");
	assert.equal(display.formatUsageBadgeText(creditsResult({ remaining: 120.5 })), "120.5");
	assert.equal(display.formatUsageBadgeText(creditsResult({ windows: [{ key: "fiveHour", total: 100, used: 45 }] })), "45%");
	// 无可展示数值 → null（调用方不渲染）
	assert.equal(display.formatUsageBadgeText({ success: false, error: "x" }), null);
	assert.equal(display.formatUsageBadgeText({ success: true }), null);
});

test("formatBalance：已知币种符号前缀、未知代码后缀、无币种纯数字", () => {
	assert.equal(display.formatBalance({ value: 110, currency: "USD" }), "$110");
	assert.equal(display.formatBalance({ value: 110, currency: "CNY" }), "¥110");
	assert.equal(display.formatBalance({ value: 3.5, currency: "XYZ" }), "3.5 XYZ");
	assert.equal(display.formatBalance({ value: 42 }), "42");
	assert.equal(display.formatAmount(3.14159), "3.14", "最多两位小数四舍五入");
	assert.equal(display.formatAmount(42), "42", "整数不出现小数点");
	assert.equal(display.currencySymbol("rmb"), "¥", "币种代码大小写不敏感");
});

test("usageBadgeSegments：periods 三档逐段出「标签+百分比」，档位逐段独立", () => {
	const t = (key) => `#${key}`;
	const json = (value) => JSON.stringify(value);
	assert.equal(
		json(display.usageBadgeSegments(periodsResult({ rolling: 32.6, weekly: 86, monthly: 95 }), t)),
		json([
			{ labelKey: "sessionContext.usageRolling", text: "33%", tone: "ok" },
			{ labelKey: "sessionContext.usageWeekly", text: "86%", tone: "low" },
			{ labelKey: "sessionContext.usageMonthly", text: "95%", tone: "empty" },
		]),
	);
	// 百分比缺省的档位跳过；全部缺省 → null（调用方不渲染）
	assert.equal(display.usageBadgeSegments(periodsResult({}), t), null);
});

test("usageBadgeSegments：balance 出「余额+金额」；credits 出「剩+剩余」或「已用+已用」", () => {
	const t = (key) => `#${key}`;
	const json = (value) => JSON.stringify(value);
	assert.equal(json(display.usageBadgeSegments(balanceResult(6.58, "CNY"), t)), json([{ labelKey: "config.usage.balanceShort", text: "¥6.58", tone: "ok" }]));
	assert.equal(json(display.usageBadgeSegments(creditsResult({ remaining: 120.5 }), t)), json([{ labelKey: "config.usage.remainingShort", text: "120.5", tone: "ok" }]));
	// 只有已用量：已用标签 + 中性灰
	assert.equal(json(display.usageBadgeSegments(creditsResult({ used: 42 }), t)), json([{ labelKey: "config.usage.usedShort", text: "42", tone: "neutral" }]));
	// total-used 反推剩余
	assert.equal(json(display.usageBadgeSegments(creditsResult({ total: 200, used: 50 }), t)), json([{ labelKey: "config.usage.remainingShort", text: "150", tone: "ok" }]));
	// panelBalanceError（面板 JWT 失效）不影响徽标分段：提示只在详情面板/弹窗展示。
	const withErr = creditsResult({ used: 42 });
	withErr.panelBalanceError = "unauthorized";
	assert.equal(json(display.usageBadgeSegments(withErr, t)), json(display.usageBadgeSegments(creditsResult({ used: 42 }), t)));
});

test("usageBadgeSegments：credits+balance 合并（Sub2API 面板余额）余额段在已用/剩余/窗口段之前", () => {
	const t = (key) => `#${key}`;
	const json = (value) => JSON.stringify(value);
	// 无限量订阅形态（zuiapi 实测）：只有已用 + 面板余额 → [余额, 已用]
	assert.equal(
		json(display.usageBadgeSegments({ success: true, kind: "credits", credits: { used: 5.8 }, balance: { value: 12.34, currency: "USD" } }, t)),
		json([
			{ labelKey: "config.usage.balanceShort", text: "$12.34", tone: "ok" },
			{ labelKey: "config.usage.usedShort", text: "5.8", tone: "neutral" },
		]),
	);
	// 余额 0 → 灰（公益站账号钱包常为 0，绿色会误导「还有钱」）
	assert.equal(
		json(display.usageBadgeSegments({ success: true, kind: "credits", credits: { used: 5.8 }, balance: { value: 0 } }, t)),
		json([
			{ labelKey: "config.usage.balanceShort", text: "0", tone: "neutral" },
			{ labelKey: "config.usage.usedShort", text: "5.8", tone: "neutral" },
		]),
	);
	// 窗口形态：余额段排在窗口段之前
	assert.equal(
		json(display.usageBadgeSegments({ success: true, kind: "credits", credits: { windows: [{ key: "fiveHour", total: 100, used: 45 }] }, balance: { value: 9.9 } }, t)),
		json([
			{ labelKey: "config.usage.balanceShort", text: "9.9", tone: "ok" },
			{ labelKey: "sessionContext.usageWindowFiveHour", text: "45%", tone: "ok" },
		]),
	);
	// credits 全空只剩面板余额：余额段单独成行，不能被 null 吞掉
	assert.equal(json(display.usageBadgeSegments({ success: true, kind: "credits", credits: {}, balance: { value: 3 } }, t)), json([{ labelKey: "config.usage.balanceShort", text: "3", tone: "ok" }]));
});

test("usageBadgeSegments：credits windows 逐窗出「窗口名+百分比」，剩余可反推已用", () => {
	const t = (key) => `#${key}`;
	const json = (value) => JSON.stringify(value);
	assert.equal(
		json(
			display.usageBadgeSegments(
				creditsResult({
					windows: [{ key: "fiveHour", total: 100, used: 45 }, { key: "weekly", total: 100, remaining: 90 }, { key: "customGateway", remaining: 3.5 }, { key: "emptyWindow" }],
				}),
				t,
			),
		),
		json([
			{ labelKey: "sessionContext.usageWindowFiveHour", text: "45%", tone: "ok" },
			{ labelKey: "sessionContext.usageWindowWeekly", text: "10%", tone: "ok" },
			// 未知窗口 key 原样做标签；无总额 → 退化为剩余数值（灰），不臆造百分比
			{ labelText: "customGateway", text: "3.5", tone: "neutral" },
			// 百分比与剩余都算不出的窗口直接跳过（「窗口名 —」是噪音）
		]),
	);
	// 窗口全部不可展示时落到主值分支，而不是整行消失
	assert.equal(json(display.usageBadgeSegments(creditsResult({ windows: [{ key: "emptyWindow" }], remaining: 12 }), t)), json([{ labelKey: "config.usage.remainingShort", text: "12", tone: "ok" }]));
});

test("usageBadgePrimarySegment：多档取档位最严重的一段（选择器行单值位示警）", () => {
	const t = (key) => `#${key}`;
	const worst = display.usageBadgePrimarySegment(periodsResult({ rolling: 32, weekly: 95 }), t);
	assert.equal(worst.text, "95%");
	assert.equal(worst.tone, "empty");
	// balance 单段原样返回
	assert.equal(display.usageBadgePrimarySegment(balanceResult(6.58, "CNY"), t).text, "¥6.58");
	// 无可展示数值 → null
	assert.equal(display.usageBadgePrimarySegment({ success: false, error: "x" }, t), null);
});

test("usageWindowLabel：内置 key 走 i18n，未知 key 原样文本", () => {
	assert.equal(display.usageWindowLabel("mcpMonthly").key, "sessionContext.usageWindowMcpMonthly");
	// Command Code 月度窗口复用 periods 的「本月/Monthly」叫法（i18n 两语言已有）。
	assert.equal(display.usageWindowLabel("monthly").key, "sessionContext.usageMonthly");
	const custom = display.usageWindowLabel("myGateway");
	assert.equal("text" in custom ? custom.text : undefined, "myGateway");
});

test("Command Code 三窗口段：5小时/周/本月独立百分比，月度带剩余可推导", () => {
	// 与 providerUsageProbe 的 commandcode-credits 解析输出对齐（GOAT 套餐实测数值）。
	const res = creditsResult({
		remaining: 63.451494087,
		windows: [
			{ key: "fiveHour", total: 14, used: 0.0604245041 },
			{ key: "weekly", total: 35, used: 6.548505913 },
			{ key: "monthly", total: 70, used: 6.548505913, remaining: 63.451494087 },
		],
	});
	const t = (key) => `[${key}]`;
	const segments = display.usageBadgeSegments(res, t);
	assert.equal(segments.length, 3);
	assert.equal("labelKey" in segments[0] ? segments[0].labelKey : "", "sessionContext.usageWindowFiveHour");
	assert.equal(segments[0].text, "0%");
	assert.equal("labelKey" in segments[1] ? segments[1].labelKey : "", "sessionContext.usageWindowWeekly");
	assert.equal(segments[1].text, "19%");
	assert.equal("labelKey" in segments[2] ? segments[2].labelKey : "", "sessionContext.usageMonthly");
	assert.equal(segments[2].text, "9%");
	assert.equal(display.usageTone(res), "ok");
	// 月度不可信（无 total）→ 退化「窗口名 + 剩余」灰字，不臆造百分比
	const degraded = creditsResult({
		remaining: 63.45,
		windows: [
			{ key: "fiveHour", total: 14, used: 0.06 },
			{ key: "weekly", total: 35, used: 6.55 },
			{ key: "monthly", remaining: 63.45 },
		],
	});
	const degradedSegments = display.usageBadgeSegments(degraded, t);
	assert.equal(degradedSegments.length, 3);
	assert.equal(degradedSegments[2].text, "63.45");
	assert.equal(degradedSegments[2].tone, "neutral");
});

test("relativeTimeParts：刚刚/分钟/小时/天/过期 五档", () => {
	const now = 1_000_000_000_000;
	const json = (value) => JSON.stringify(value);
	assert.equal(display.relativeTimeParts(now - 5_000, now).key, "config.usage.timeJustNow");
	assert.equal(json(display.relativeTimeParts(now - 3 * 60_000, now)), json({ key: "config.usage.timeMinutesAgo", params: { n: 3 } }));
	assert.equal(json(display.relativeTimeParts(now - 2 * 3_600_000, now)), json({ key: "config.usage.timeHoursAgo", params: { n: 2 } }));
	assert.equal(json(display.relativeTimeParts(now - 5 * 86_400_000, now)), json({ key: "config.usage.timeDaysAgo", params: { n: 5 } }));
	// 超过 30 天 → stale（避免「9999 天前」这类荒谬值）
	assert.equal(display.relativeTimeParts(now - 31 * 86_400_000, now).key, "config.usage.timeStale");
	// 时钟倒挂（未来时间戳）按刚刚处理
	assert.equal(display.relativeTimeParts(now + 60_000, now).key, "config.usage.timeJustNow");
});

test("usageResetCountdownParts：倒计时分档（即将重置/分钟/小时/天+小时）与非法时间容错", () => {
	const now = Date.parse("2026-12-11T14:20:00Z");
	const json = (value) => JSON.stringify(value);
	assert.equal(display.usageResetCountdownParts(undefined, now), null);
	assert.equal(display.usageResetCountdownParts("not-a-date", now), null);
	// 已过期或不足 1 分钟 → 即将重置（不出负数）
	assert.equal(display.usageResetCountdownParts("2026-12-11T14:19:00Z", now).key, "sessionContext.usageResetSoon");
	assert.equal(display.usageResetCountdownParts("2026-12-11T14:20:45Z", now).key, "sessionContext.usageResetSoon");
	// 分钟档
	assert.equal(json(display.usageResetCountdownParts("2026-12-11T15:05:30Z", now)), json({ key: "sessionContext.usageResetMinutes", params: { m: 45 } }));
	// 整小时 & 小时+分钟
	assert.equal(json(display.usageResetCountdownParts("2026-12-11T18:20:00Z", now)), json({ key: "sessionContext.usageResetHours", params: { h: 4 } }));
	assert.equal(json(display.usageResetCountdownParts("2026-12-11T19:07:17Z", now)), json({ key: "sessionContext.usageResetHoursMinutes", params: { h: 4, m: 47 } }));
	// 整天 & 天+小时
	assert.equal(json(display.usageResetCountdownParts("2026-12-13T14:20:00Z", now)), json({ key: "sessionContext.usageResetDays", params: { d: 2 } }));
	assert.equal(json(display.usageResetCountdownParts("2026-12-13T10:55:47Z", now)), json({ key: "sessionContext.usageResetDaysHours", params: { d: 1, h: 20 } }));
});

test("selectUsageWindowsForStatsLine 与 usageBadgeSegments：多分组按活跃模型筛选并保留重置时间", () => {
	const t = (key) => `#${key}`;
	const windows = [
		{ key: "fiveHour", group: "Gemini Models", groupDescription: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon", percent: 6, resetsAt: "2026-12-11T19:07:17Z" },
		{ key: "weekly", group: "Gemini Models", groupDescription: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon", percent: 29, resetsAt: "2026-12-13T10:55:47Z" },
		{ key: "fiveHour", group: "Claude and GPT models", groupDescription: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5", percent: 0 },
		{ key: "weekly", group: "Claude and GPT models", groupDescription: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5", percent: 2, resetsAt: "2026-12-13T11:25:02Z" },
	];
	assert.equal(display.shortUsageGroupLabel("Gemini Models"), "Gemini");
	assert.equal(display.shortUsageGroupLabel("Claude and GPT models"), "Claude/GPT");
	// 活跃模型为 Claude Opus 5.5 (High) → 命中 Claude/GPT 分组
	const claudeSelected = display.selectUsageWindowsForStatsLine(windows, { value: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" });
	assert.equal(claudeSelected.length, 2);
	assert.equal(claudeSelected[0].group, "Claude and GPT models");
	// 活跃模型为 Gemini 4 Neon (XHigh) → 命中 Gemini 分组
	const geminiSelected = display.selectUsageWindowsForStatsLine(windows, { value: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" });
	assert.equal(geminiSelected.length, 2);
	assert.equal(geminiSelected[0].group, "Gemini Models");
	// 未提供模型 → 回退第一组
	const fallback = display.selectUsageWindowsForStatsLine(windows);
	assert.equal(fallback.length, 2);
	assert.equal(fallback[0].group, "Gemini Models");
	// usageBadgeSegments 带 preferActiveGroup 时透传 group 与 resetsAt
	const segs = display.usageBadgeSegments(creditsResult({ windows }), t, { preferActiveGroup: true, activeModel: { label: "Gemini 4 Neon (XHigh)" } });
	assert.equal(segs.length, 2);
	assert.equal(segs[0].group, "Gemini Models");
	assert.equal(segs[0].text, "6%");
	assert.equal(segs[0].resetsAt, "2026-12-11T19:07:17Z");
	assert.equal(segs[1].text, "29%");
	assert.equal(segs[1].resetsAt, "2026-12-13T10:55:47Z");
});
