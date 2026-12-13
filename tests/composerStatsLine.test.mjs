import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadStats(options = {}) {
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
			"composerStats.cacheTokens": "缓存读 {read} · 写 {write} tok",
			"composerStats.cost": "费用 {cost} USD",
			"composerStats.modelCalls": "模型调用 {count}",
		};
		return (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ""));
	};
	const hiddenAtom = {};
	const pass = ({ children }) => createElement(Fragment, null, children);
	return loadTsCommonJs("src/renderer/src/components/session/ComposerStatsLine.tsx", {
		stubs: {
			react: { Fragment, memo: (fn) => fn, useEffect: () => undefined, useState: (v) => [typeof v === "function" ? v() : v, () => undefined], ...options.react },
			"./ComposerStatsSummary": { ComposerStatsSummary: "composer-summary" },
			"../ui-shadcn/popover": { Popover: pass, PopoverContent: "popover-content", PopoverTrigger: pass },
			jotai: { useAtomValue: (atom) => (atom === hiddenAtom ? (options.hidden ?? []) : "streaming"), useSetAtom: () => options.setHidden ?? (() => undefined) },
			"../../atoms/composer-metrics-atoms": { hiddenComposerMetricsAtom: hiddenAtom },
			"../../atoms/tps-atoms": { tpsDisplayModeAtom: {} },
			"../../desktopApi": { desktopApi: { settings: { update: options.update ?? (async () => ({})) } } },
			"../../utils/notice": { showNotice: options.notice ?? (() => undefined) },
			"../../lib/utils": { cn: (...args) => args.filter(Boolean).join(" ") },
			"../ui-shadcn/button": { Button: "button" },
			"../ui-shadcn/dropdown-menu": { DropdownMenu: "menu-root", DropdownMenuCheckboxItem: "menu-checkbox", DropdownMenuContent: pass, DropdownMenuLabel: pass, DropdownMenuTrigger: pass },
			"lucide-react": { Ellipsis: "svg", Settings2: "svg" },
			"../../i18n": { t },
			"../i18n": { t },
			"./TimelineFormat": { formatDuration: (ms) => `${ms}ms` },
			"./SessionContextMeter": { formatTokens: (n) => String(n) },
			"../../hooks/useProviderUsage": { useProviderUsageEntry: () => ({ result: options.usageResult ?? null }) },
			"../../utils/providerUsageDisplay": options.customDisplay ?? {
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
	return loadStats({
		usageResult,
		customDisplay: customDisplay ?? {
			usageBadgeSegments: (result) => (result?.success ? [{ labelKey: "config.usage.balanceShort", text: "$12.50", tone: "ok" }] : null),
			formatUsageResetCountdown: () => null,
			formatUsageResetTooltip: () => undefined,
			shortUsageGroupLabel: () => undefined,
			USAGE_TONE_TEXT_CLASS: { ok: "text-ok" },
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
	const { ComposerStatsLine } = loadStats();
	const html = renderToStaticMarkup(createElement(ComposerStatsLine, { state: { ttftMs: 210 } }));
	assert.match(html, /data-metric="ttft" title="ctx.detail.ttftHint"/);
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

test("empty stats keep a stable compact footer and a discoverable settings trigger", () => {
	const { ComposerStatsLine } = loadStats();
	const html = renderToStaticMarkup(createElement(ComposerStatsLine, { compact: true }));
	assert.match(html, /min-h-7/);
	assert.match(html, /justify-end/);
	assert.match(html, /aria-label="composerStats.configure"/);
	assert.equal(html.includes("data-metric="), false);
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

test("provider usage appears in the responsive summary and full details panel", () => {
	const { ComposerStatsLine } = loadStatsForRender({ success: true, kind: "balance" });
	const tree = ComposerStatsLine({ state: { ttftMs: 210, totalMs: 4300, tps: 31, inputTokens: 800, outputTokens: 90 } });
	const summary = nodes(tree).find((node) => node.type === "composer-summary");
	assert.ok(summary.props.parts.some((part) => part.metric === "providerUsage" && part.text.includes("$12.50")));
	const panel = nodes(tree).find((node) => node.props?.["data-testid"] === "composer-stats-details");
	assert.ok(panel);
	assert.ok(nodes(panel).some((node) => node.props?.["data-testid"] === "composer-provider-usage"));
	assert.ok(nodes(panel).some((node) => node.props?.["data-metric"] === "tokens"));
	const html = renderToStaticMarkup(panel);
	assert.match(html, /\$12\.50/);
	assert.match(html, /text-ok/);
	assert.equal(html.includes("truncate"), false);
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

function nodes(tree) {
	if (tree == null || typeof tree !== "object") return [];
	if (Array.isArray(tree)) return tree.flatMap(nodes);
	return [tree, ...nodes(tree.props?.children)];
}

function hookState() {
	const values = [];
	let index = 0;
	return {
		reset: () => {
			index = 0;
		},
		useState(initial) {
			const slot = index++;
			if (!(slot in values)) values[slot] = typeof initial === "function" ? initial() : initial;
			return [
				values[slot],
				(value) => {
					values[slot] = value;
				},
			];
		},
	};
}

test("configuration enumerates every metric, opens from stats and persists checkbox choices", async () => {
	const { COMPOSER_METRIC_IDS } = loadTsCommonJs("src/shared/composerMetrics.ts");
	const hooks = hookState();
	const writes = [];
	const mirrors = [];
	const { ComposerStatsLine } = loadStats({ react: { useState: hooks.useState }, update: async (value) => writes.push(value), setHidden: (value) => mirrors.push(value) });
	const render = () => {
		hooks.reset();
		return ComposerStatsLine({ state: { ttftMs: 12 } });
	};
	let tree = render();
	const summary = nodes(tree).find((node) => node.type === "composer-summary");
	assert.equal(summary.props.detailsOpen, false);
	summary.props.onDetails();
	tree = render();
	assert.equal(nodes(tree).find((node) => node.type === "composer-summary").props.detailsOpen, true);
	assert.deepEqual(writes, [], "opening details must not reset saved preferences");
	const entry = nodes(tree).find((node) => node.type === "button" && node.props.children === "composerStats.configure");
	entry.props.onClick();
	tree = render();
	assert.equal(nodes(tree).find((node) => node.type === "menu-root").props.open, true);
	const choices = nodes(tree).filter((node) => node.type === "menu-checkbox");
	assert.deepEqual(
		Array.from(choices, (node) => node.props.children),
		Array.from(COMPOSER_METRIC_IDS, (id) => `composerStats.metric.${id}`),
	);
	assert.ok(choices.every((node) => node.props.checked));
	choices[0].props.onCheckedChange(false);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(JSON.parse(JSON.stringify(writes)), [{ hiddenComposerMetrics: ["turns"] }]);
	assert.deepEqual(JSON.parse(JSON.stringify(mirrors)), [["turns"]]);
});

test("all hidden metrics leave the configuration trigger available to restore them", () => {
	const { COMPOSER_METRIC_IDS } = loadTsCommonJs("src/shared/composerMetrics.ts");
	const { ComposerStatsLine } = loadStats({ hidden: COMPOSER_METRIC_IDS, usageResult: { success: true } });
	const tree = ComposerStatsLine({ state: { ttftMs: 12, inputTokens: 40 }, contextMeter: createElement("span", { "data-testid": "context-ring" }) });
	assert.equal(nodes(tree).filter((node) => node.props?.["data-metric"]).length, 0);
	assert.equal(
		nodes(tree).some((node) => node.props?.["data-testid"] === "context-ring"),
		false,
	);
	assert.equal(
		nodes(tree).some((node) => node.props?.["data-testid"] === "composer-provider-usage"),
		false,
	);
	assert.ok(nodes(tree).some((node) => node.type === "button" && node.props["aria-label"] === "composerStats.configure"));
	assert.ok(
		nodes(tree)
			.filter((node) => node.type === "menu-checkbox")
			.every((node) => node.props.checked === false),
	);
});

test("metric ids map real runtime values and DSH rates obey sessionTps visibility", () => {
	const { buildComposerStatsSegments } = loadStats();
	const state = { dshSessionStats: { turns: 1, steps: 2, llmMs: 100, toolMs: 20, tokensPerSecond: 33 }, cacheRead: 0, cost: 0, modelCalls: [{}] };
	const parts = buildComposerStatsSegments(state, 0, "streaming", ["tps"]).flat();
	assert.ok(parts.some((part) => part.metric === "sessionTps"));
	assert.equal(
		buildComposerStatsSegments(state, 0, "streaming", ["sessionTps"])
			.flat()
			.some((part) => part.metric === "sessionTps"),
		false,
	);
	assert.deepEqual(
		Array.from(
			parts.filter((part) => ["cacheTokens", "cost", "modelCalls"].includes(part.metric)),
			(part) => [part.metric, part.text, part.hint],
		),
		[
			["cacheTokens", "缓存读 0 · 写 — tok", "ctx.detail.cacheIOHint"],
			["cost", "费用 0.0000 USD", "ctx.detail.costHint"],
			["modelCalls", "模型调用 1", "sessionContext.modelCallsHint"],
		],
	);
	assert.equal(buildComposerStatsSegments({}).flat().length, 0);
	const { ComposerStatsLine } = loadStats({ hidden: ["ttft"] });
	const html = renderToStaticMarkup(createElement(ComposerStatsLine, { state: { ttftMs: 12, totalMs: 45 } }));
	assert.equal(html.includes('data-metric="ttft"'), false);
	assert.match(html, /data-metric="replyDuration"/);
	assert.match(html, /回复 45ms/);
});

test("failed preference saves keep the shared visibility mirror unchanged", async () => {
	const notices = [];
	const mirrors = [];
	const { ComposerStatsLine } = loadStats({
		update: async () => {
			throw new Error("save failed");
		},
		setHidden: (value) => mirrors.push(value),
		notice: (message) => notices.push(message),
	});
	const choice = nodes(ComposerStatsLine({})).find((node) => node.type === "menu-checkbox");
	choice.props.onCheckedChange(false);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(mirrors, []);
	assert.deepEqual(notices, ["save failed"]);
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
