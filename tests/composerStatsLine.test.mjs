import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadStats() {
	const t = (key, params = {}) => {
		const table = {
			"composerStats.counts": "{turns} 轮 · {steps} 步",
			"composerStats.turns": "{turns} 轮",
			"composerStats.llm": "LLM {duration}",
			"composerStats.toolCall": "工具调用 {duration}",
			"composerStats.ttftAverage": "首 token 平均 {duration}",
			"composerStats.streamingTps": "流式 {throughput} tok/s",
			"composerStats.endToEndTps": "端到端 {throughput} tok/s",
			"composerStats.sessionStreamingTps": "均速 {throughput} tok/s",
			"composerStats.sessionEndToEndTps": "端到端均速 {throughput} tok/s",
			"composerStats.cacheHit": "缓存命中 {percent}%",
			"composerStats.tokens": "输入 {input} tok · 输出 {output} tok",
			"composerStats.ttft": "首 token {duration}",
			"composerStats.reply": "回复 {duration}",
		};
		return (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ""));
	};
	return loadTsCommonJs("src/renderer/src/components/session/ComposerStatsLine.tsx", {
		stubs: {
			react: { Fragment: "Fragment", memo: (fn) => fn, useEffect: () => undefined, useLayoutEffect: () => undefined, useRef: () => ({ current: null }), useState: (v) => [typeof v === "function" ? v() : v, () => undefined] },
			"../../i18n": { t },
			"../i18n": { t },
			"./TimelineFormat": { formatDuration: (ms) => `${ms}ms` },
			"./SessionContextMeter": { formatTokens: (n) => String(n) },
			"../../hooks/useProviderUsage": { useProviderUsageEntry: () => ({ result: null }) },
			"../../utils/providerUsageDisplay": {
				usageBadgeSegments: () => null,
				formatUsageResetCountdown: () => null,
				formatUsageResetTooltip: () => undefined,
				shortUsageGroupLabel: () => undefined,
				USAGE_TONE_TEXT_CLASS: {},
			},
		},
	});
}

function loadStatsForRender(usageResult, customDisplay) {
	return loadTsCommonJs("src/renderer/src/components/session/ComposerStatsLine.tsx", {
		stubs: {
			jotai: { useAtomValue: () => "streaming" },
			"../../atoms/tps-atoms": { tpsDisplayModeAtom: "streaming" },
			"../../i18n": { t: (key) => key },
			"../i18n": { t: (key) => key },
			"./TimelineFormat": { formatDuration: (ms) => `${ms}ms` },
			"./SessionContextMeter": { formatTokens: (n) => String(n) },
			"../../hooks/useProviderUsage": { useProviderUsageEntry: () => ({ result: usageResult }) },
			"../../utils/providerUsageDisplay": customDisplay ?? {
				usageBadgeSegments: (result) => (result?.success ? [{ labelKey: "config.usage.balanceShort", text: "$12.50", tone: "ok" }] : null),
				formatUsageResetCountdown: () => null,
				formatUsageResetTooltip: () => undefined,
				shortUsageGroupLabel: () => undefined,
				USAGE_TONE_TEXT_CLASS: { ok: "text-ok" },
			},
			"../../utils/tpsDisplay": { buildTpsDisplay: () => 42 },
		},
	});
}

test("dsh sessionStats fills counts, durations, speeds, then tokens", () => {
	const { buildComposerStatsGroups } = loadStats();
	const groups = buildComposerStatsGroups({
		dshSessionStats: {
			turns: 3,
			steps: 7,
			llmMs: 2500,
			toolMs: 800,
			ttftAvgMs: 120,
			tokensPerSecond: 42.4,
		},
		inputTokens: 1200,
		outputTokens: 340,
		cacheHitPercent: 88.2,
	});
	assert.equal(groups[0], "3 轮 · 7 步");
	assert.equal(groups[1], "LLM 2500ms · 工具调用 800ms");
	assert.equal(groups[2], "首 token 平均 120ms · 流式 42 tok/s");
	assert.equal(groups[3], "缓存命中 88%");
	assert.equal(groups[4], "输入 1200 tok · 输出 340 tok");
});

test("dsh stats line shows turns-only when the fallback has no assembled steps", () => {
	// 兜底 fallback 的纯工具轮：turns>0 但 steps=0（投影丢弃了无正文的 assistant），
	// 只显示「N 轮」，不出现「0 步」。
	const { buildComposerStatsGroups } = loadStats();
	const groups = buildComposerStatsGroups({
		dshSessionStats: {
			turns: 1,
			steps: 0,
			llmMs: 0,
			toolMs: 0,
			ttftAvgMs: undefined,
			tokensPerSecond: undefined,
		},
	});
	assert.equal(groups[0], "1 轮");
});

test("pi last-reply metrics fill the strip when sessionStats is absent", () => {
	const { buildComposerStatsGroups } = loadStats();
	const groups = buildComposerStatsGroups({
		ttftMs: 210,
		totalMs: 4300,
		tps: 31,
		inputTokens: 800,
		outputTokens: 90,
	});
	assert.equal(groups[0], "首 token 210ms · 回复 4300ms · 流式 31 tok/s");
	assert.equal(groups[1], "输入 800 tok · 输出 90 tok");
});

test("segments carry per-metric hints without changing the visible text", () => {
	// 每个指标带悬停说明：字符串拼接结果与旧版一致，hint 指向对应计算口径文案。
	const { buildComposerStatsSegments } = loadStats();
	const dsh = buildComposerStatsSegments({
		dshSessionStats: { turns: 3, steps: 7, llmMs: 2500, toolMs: 800, ttftAvgMs: 120, tokensPerSecond: 42.4 },
		inputTokens: 1200,
		outputTokens: 340,
		cacheHitPercent: 88.2,
	});
	assert.deepEqual(JSON.parse(JSON.stringify(dsh.map((parts) => parts.map((part) => part.text)))), [["3 轮 · 7 步"], ["LLM 2500ms", "工具调用 800ms"], ["首 token 平均 120ms", "流式 42 tok/s"], ["缓存命中 88%"], ["输入 1200 tok · 输出 340 tok"]]);
	assert.equal(dsh[0][0].hint, "ctx.detail.turnsStepsHint");
	assert.equal(dsh[1][0].hint, "ctx.detail.llmDurationHint");
	assert.equal(dsh[1][1].hint, "ctx.detail.toolDurationHint");
	assert.equal(dsh[2][1].hint, "ctx.detail.tpsAverageHint");
	const pi = buildComposerStatsSegments({ ttftMs: 210, totalMs: 4300, tps: 31, inputTokens: 800, outputTokens: 90, cacheHitPercent: 91 }, 4);
	assert.equal(pi[0][0].hint, "composerStats.turnsHint");
	assert.equal(pi[1][0].hint, "ctx.detail.ttftHint");
	assert.equal(pi[1][2].hint, "ctx.detail.tpsHint");
	assert.equal(pi[2][0].hint, "ctx.detail.hitLatestHint");
	// 组件渲染：每个数字 span 都挂 title={part.hint}，不影响布局
	const stats = readFileSync("src/renderer/src/components/session/ComposerStatsLine.tsx", "utf-8");
	assert.match(stats, /<span title=\{part\.hint\}>\{part\.text\}<\/span>/);
});

test("saved display mode selects Pi reply and DSH cumulative rates without falling back", () => {
	const { buildComposerStatsSegments } = loadStats();
	const pi = { totalMs: 15000, tps: 100, endToEndTps: 1000 / 15 };
	const piPart = (mode) => buildComposerStatsSegments(pi, 0, mode)[0].at(-1);
	assert.equal(piPart("streaming").text, "流式 100 tok/s");
	assert.equal(piPart("endToEnd").text, "端到端 67 tok/s");
	assert.equal(piPart("endToEnd").hint, "ctx.detail.endToEndTpsHint");
	assert.equal(buildComposerStatsSegments({ tps: 100 }, 0, "endToEnd")[0][0].text, "端到端 — tok/s");
	const dsh = { dshSessionStats: { turns: 1, steps: 2, llmMs: 4000, toolMs: 20000, tokensPerSecond: 120, endToEndTokensPerSecond: 75 } };
	const dshPart = (mode) => buildComposerStatsSegments(dsh, 0, mode).at(-1)[0];
	assert.equal(dshPart("streaming").text, "流式 120 tok/s");
	assert.equal(dshPart("endToEnd").text, "端到端 75 tok/s");
	assert.equal(dshPart("endToEnd").hint, "ctx.detail.endToEndTpsAverageHint");
	dsh.dshSessionStats.endToEndTokensPerSecond = undefined;
	assert.equal(dshPart("endToEnd").text, "端到端 — tok/s");
});

test("empty runtime produces no stats groups", () => {
	const { buildComposerStatsGroups } = loadStats();
	assert.equal(buildComposerStatsGroups(undefined).length, 0);
	assert.equal(buildComposerStatsGroups({}).length, 0);
	assert.equal(buildComposerStatsGroups({ dshSessionStats: { turns: 0, steps: 0, llmMs: 0, toolMs: 0 } }).length, 0);
});

test("composer area mounts the stats strip under the input card", () => {
	const area = readFileSync("src/renderer/src/components/session/ComposerArea.tsx", "utf8");
	const stats = readFileSync("src/renderer/src/components/session/ComposerStatsLine.tsx", "utf8");
	assert.match(area, /import \{ ComposerStatsLine, resolveComposerUsageProvider \} from "\.\/ComposerStatsLine"/);
	assert.match(
		area,
		/statsLine=\{\s*<ComposerStatsLine\s+state=\{composer\.runtime\?\.state\}\s+turnCount=\{props\.turnCount\}\s+provider=\{resolveComposerUsageProvider\(composer\.backend, composer\.runtime\?\.state, composer\.dshDefaultModel\?\.provider, composer\.bootstrapDefaultModel\?\.provider, acpUsageToolId\)\}\s+usageBackend=\{usageBackend\}\s+activeModelHint=\{activeAcpModelHint\}\s+contextMeter=/,
	);
	assert.match(area, /\{props\.statsLine\}/);
	// footer 固定保留 8px 底部留白；ComposerMeasuredExtras 会把它计入总高度，
	// StatsLine 自身仍只在有数字时渲染。
	assert.match(area, /className="composer[^\"]*px-0 pb-2"/);
	// #455：空数据不再无条件整条卸载 —— 已有轮次（时间线已产生统计）时按同高预留，
	// 否则 runtime 快照晚到时底栏会突增 32px（pt-1 4px + 圆环 size-7 28px）把输入卡顶上去。
	assert.match(stats, /const placeholder = reserved && \(props\.turnCount \?\? 0\) > 0;/);
	assert.match(stats, /if \(reserved && !placeholder\) return null;/);
	assert.match(stats, /placeholder && "invisible"/);
	assert.match(stats, /px-1 pb-0 pt-1/);
	assert.match(stats, /min-w-0 truncate text-center/);
});

test("usage provider prefers the live runtime provider so real sessions can probe usage", () => {
	const { resolveComposerUsageProvider } = loadStats();
	// 真实 pi 会话只有 runtime 快照带 provider：bootstrapDefaults 仅在无 record 的引导页解析
	assert.equal(resolveComposerUsageProvider("pi", { provider: "anthropic" }), "anthropic");
	// DSH 空闲会话没有 runtime state：退回部署默认模型
	assert.equal(resolveComposerUsageProvider("dsh", undefined, "deepseek"), "deepseek");
	// 引导页（无 record/runtime）才用启动默认模型
	assert.equal(resolveComposerUsageProvider("pi", undefined, undefined, "openai"), "openai");
	// 普通 ACP 工具不查供应商配额；支持配额查询的 ACP 工具（如 Antigravity）返回 toolId
	assert.equal(resolveComposerUsageProvider("acp", { provider: "codex" }, "deepseek", "openai"), undefined);
	assert.equal(resolveComposerUsageProvider("acp", { provider: "acp" }, undefined, undefined, "tool-agy-1"), "tool-agy-1");
	assert.equal(resolveComposerUsageProvider("pi", undefined), undefined);
	assert.equal(resolveComposerUsageProvider("pi", { provider: "  " }, " "), undefined);
});

test("stats line renders the usage badge outside the truncating stats text", () => {
	const { ComposerStatsLine } = loadStatsForRender({ success: true, kind: "balance" });
	const html = renderToStaticMarkup(createElement(ComposerStatsLine, { state: { ttftMs: 210, totalMs: 4300, tps: 31, inputTokens: 800, outputTokens: 90 } }));
	const truncateOpen = html.indexOf("min-w-0 truncate text-center");
	const badge = html.indexOf('data-testid="composer-provider-usage"');
	assert.ok(truncateOpen >= 0, "stats text container must render");
	assert.ok(badge > truncateOpen, "usage badge must render after the stats text");
	// 徽章必须是 truncate 容器的兄弟节点：放在里面时长统计行会先把它省略掉
	const truncateClose = html.indexOf("</div>", truncateOpen);
	assert.ok(truncateClose > 0 && truncateClose < badge, "usage badge must sit outside the truncating container");
	assert.match(html, /\$12\.50/);
	assert.match(html, /text-ok/);
});

test("stats line keeps its original shape when usage is unavailable", () => {
	const { ComposerStatsLine } = loadStatsForRender(null);
	const html = renderToStaticMarkup(createElement(ComposerStatsLine, { state: { ttftMs: 210, totalMs: 4300, tps: 31 } }));
	assert.match(html, /composer-stats-line/);
	assert.equal(html.includes("composer-provider-usage"), false);
});

test("stats line renders ACP Antigravity group prefix and reset countdown even on fresh drafts", () => {
	const { ComposerStatsLine } = loadStatsForRender(
		{ success: true, kind: "credits" },
		{
			usageBadgeSegments: () => [
				{ labelKey: "sessionContext.usageWindowFiveHour", text: "6%", tone: "ok", group: "Gemini Models", resetsAt: "2026-12-11T19:07:17Z" },
				{ labelKey: "sessionContext.usageWindowWeekly", text: "29%", tone: "ok", group: "Gemini Models", resetsAt: "2026-12-13T10:55:47Z" },
			],
			formatUsageResetCountdown: (resetsAt) => (resetsAt?.includes("19:07") ? "4时47分后" : "1天20时后"),
			formatUsageResetTooltip: (resetsAt) => `重置时间：${resetsAt}`,
			shortUsageGroupLabel: () => "Gemini",
			USAGE_TONE_TEXT_CLASS: { ok: "text-ok" },
		},
	);
	const html = renderToStaticMarkup(createElement(ComposerStatsLine, { provider: "tool-agy-1", usageBackend: "acp", turnCount: 0 }));
	assert.match(html, /composer-stats-line/);
	assert.match(html, /composer-provider-usage/);
	assert.match(html, /Gemini/);
	assert.match(html, /6%/);
	assert.match(html, /4时47分后/);
	assert.match(html, /29%/);
	assert.match(html, /1天20时后/);
	// 左侧无统计文本时不出现多余的左分割线
	assert.equal(html.includes("border-l border-border-strong"), false);
});

test("stats copy exists in both locales", () => {
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	for (const key of [
		"composerStats.counts",
		"composerStats.llm",
		"composerStats.toolCall",
		"composerStats.ttftAverage",
		"composerStats.streamingTps",
		"composerStats.endToEndTps",
		"composerStats.sessionStreamingTps",
		"composerStats.sessionEndToEndTps",
		"composerStats.cacheHit",
		"composerStats.tokens",
		"composerStats.ttft",
		"composerStats.reply",
		"composerStats.turnsHint",
	]) {
		assert.match(zh, new RegExp(`"${key.replace(".", "\\.")}"`));
		assert.match(en, new RegExp(`"${key.replace(".", "\\.")}"`));
	}
});

test("pi stats line displays session average tps when available", () => {
	const { buildComposerStatsGroups } = loadStats();
	const groups = buildComposerStatsGroups({
		ttftMs: 210,
		totalMs: 4300,
		tps: 31,
		sessionTps: 45,
		inputTokens: 800,
		outputTokens: 90,
	});
	assert.equal(groups[0], "首 token 210ms · 回复 4300ms · 流式 31 tok/s · 均速 45 tok/s");
	assert.equal(groups[1], "输入 800 tok · 输出 90 tok");

	const e2eGroups = buildComposerStatsGroups(
		{
			ttftMs: 210,
			totalMs: 4300,
			endToEndTps: 20.9,
			sessionEndToEndTps: 28.4,
		},
		0,
		"endToEnd",
	);
	assert.equal(e2eGroups[0], "首 token 210ms · 回复 4300ms · 端到端 21 tok/s · 端到端均速 28 tok/s");
});

/**
 * 冷会话（runtime 还没预热）也要写出轮数。
 *
 * 真机形态：打开一个历史会话，时间线已经把消息渲染出来了（刻度也在），
 * 但 runtime 快照还没到，此时 `state` 是 undefined。原先 buildComposerStatsSegments
 * 直接 `if (!state) return []`，于是状态栏元素照样占着 32px 高度，却一个字都不写
 * （ComposerStatsLine 把它设成 visibility:hidden）——用户看不到「N 轮」。
 *
 * 轮次来自时间线的 railItems，与 runtime 无关，是此刻唯一可靠的信号，必须显示。
 */
test("cold session: turn count is shown before the runtime snapshot arrives", () => {
	const { buildComposerStatsSegments } = loadStats();
	const segments = buildComposerStatsSegments(undefined, 40);
	const text = segments
		.flat()
		.map((part) => part.text)
		.join(" · ");
	assert.equal(text, "40 轮", "state 缺失时也要写出轮数，实际 " + JSON.stringify(text));
});

/** 没有任何轮次时才真的不写：新会话不该凭空多一行。 */
test("cold session without turns writes nothing", () => {
	const { buildComposerStatsSegments } = loadStats();
	assert.equal(buildComposerStatsSegments(undefined, 0).length, 0);
	assert.equal(buildComposerStatsSegments(undefined, undefined).length, 0);
});
