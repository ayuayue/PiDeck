import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { readFileSync } from "node:fs";
import { appUtilsSource } from "./helpers/appUtilsSources.mjs";

const turnRowSource = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
const projectionSource = readFileSync("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts", "utf8");
const viewportSource = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
const thinkingStepSource = readFileSync("src/renderer/src/components/session/turn/ThinkingStep.tsx", "utf8");
const toolStepSource = readFileSync("src/renderer/src/components/session/turn/ToolStep.tsx", "utf8");
const summaryToggleSource = readFileSync("src/renderer/src/components/session/turn/ProcessSummaryToggle.tsx", "utf8");
const timelineEventCardsSource = readFileSync("src/renderer/src/components/session/TimelineEventCards.tsx", "utf8");

test("renders the run as order-preserving process groups without pulling the last answer to the bottom", () => {
	// The viewport receives the ordered display steps; it virtualizes their tree, not a second turn list.
	assert.match(projectionSource, /for \(const step of display\)/);
	assert.match(projectionSource, /groupTurnProcess\(display\)/);
	assert.match(viewportSource, /renderHistoryRow=/);
	assert.doesNotMatch(turnRowSource, /<ProcessFold/);
	// 最终回答走 FinalAnswer（常驻），在折叠栏之外渲染。
	// 「最终回答来自 finalItems 而不是折叠栏 items」才是这条真正要守的事。
	assert.match(turnRowSource, /finalItems\.map/);
	assert.match(turnRowSource, /<FinalAnswer/);
});

// issue #130：回答文本是面向用户的正式内容，不应折进「执行过程」。
// 新结构：中间回答受 run 级折叠控制（可折叠），最终回答常驻；思考/工具步骤
// 原位穿插且只受一个折叠开关控制；概要只统计工具/思考/中间回复数，不显示正文预览。
test("issue #130: fold concerns process steps and interim answers, final answer stays inline", () => {
	// 思考/工具步骤组件独立：思考走 ThinkingBlock（CoT 单步），工具走 ToolGroupCard
	assert.match(thinkingStepSource, /ThinkingBlock/);
	// 思考默认收起由 ThinkingBlock 自己决定，步骤层不传 defaultExpanded
	assert.doesNotMatch(thinkingStepSource, /defaultExpanded=/);
	assert.match(toolStepSource, /ToolGroupCard/);
	// Each projected child is rendered by the existing card rather than a second turn renderer.
	assert.match(viewportSource, /<ThinkingStep/);
	assert.match(viewportSource, /<ToolCard/);
	assert.match(viewportSource, /<StoredHistoryBody/);
	assert.match(projectionSource, /step\.kind === "final-answer" \? null : execution/);

	// 概要只统计工具/思考/中间回复数，不再计「N次回答」预览
	assert.doesNotMatch(turnRowSource, /executionAnswerCount/);
	assert.doesNotMatch(summaryToggleSource, /message\.text/);

	// i18n key 同步移除旧的回答计数；新增中间回复计数
	assert.doesNotMatch(readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8"), /executionAnswerCount/);
	assert.match(readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8"), /executionInterimCount/);
});

test("stale running tools stay stopped when a newer run starts", () => {
	// An old tool's raw running flag cannot outlive its owning live run.
	assert.match(projectionSource, /const live = run\.id === liveRunId/);
	assert.match(projectionSource, /kind: "runtime-tool", message, stopped: !live/);
	assert.match(viewportSource, /<ToolCard[^>]*stopped=\{row\.stopped\}/);
});

test("execution summary keeps tool counts and exceptions visible, with full details on hover", () => {
	const css = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
	const load = createTsSandbox({
		stubs: {
			react: React,
			"../../../i18n": { t: (key, args) => args?.summary ?? (args?.count ? key + ":" + args.count : key) },
		},
	});
	const { buildProcessSummary } = load("src/renderer/src/components/session/timeline/segmentSummary.ts");
	const { ProcessSummaryToggle } = load("src/renderer/src/components/session/turn/ProcessSummaryToggle.tsx");
	const messages = ["running", "error", "done"].map((status) => ({ role: "tool", meta: { status, toolName: "read" } }));
	const summary = buildProcessSummary([{ kind: "process-entry", entry: { kind: "tool-entry", group: { messages } } }], true);
	const render = (data) => renderToStaticMarkup(React.createElement(ProcessSummaryToggle, { summary: data, expanded: false, onToggle() {} }));
	const html = render(summary);
	assert.match(html, /class="execution-summary-toggle[^"]*w-full[^"]*border-0[^"]*bg-transparent/);
	assert.doesNotMatch(html, /rounded-/);
	assert.doesNotMatch(html, /h-px flex-1|animate-pideck-spin/);
	assert.match(html, /execution-summary-stats[^"]*flex-wrap/);
	assert.match(html, /execution-summary-title[^"]*text-chat-row/, "摘要标题必须与下级组头同档（text-chat-row），不能比它小一档");
	assert.match(html, />activity.executionTitle</);
	assert.match(html, /title="timeline.processGroup.running.read/);
	assert.doesNotMatch(html, />timeline.processGroup.running.read/);
	assert.match(html, />activity.executionToolCount:3</);
	assert.match(html, /text-danger[^>]*>1tool.failedSuffix/);
	const settled = render({ ...summary, activity: undefined, retryCount: 1, interimCount: 2 });
	assert.doesNotMatch(settled, /animate-pideck-spin/);
	assert.match(settled, /text-warning/);
	assert.match(settled, /aria-label="[^"]*activity.executionInterimCount:2/);
	assert.doesNotMatch(settled, />activity.executionInterimCount:2/);
	assert.doesNotMatch(css, /\.execution-summary-toggle\s*\{/);
});

// Chain of Thought 步骤化：执行过程折叠详情里，思考与工具同为「步骤」——
// 思考默认收起为单步（标题+首句预览），点击才展开全文；概要行带步骤图标。
test("execution fold renders thinking as collapsed CoT steps", () => {
	// 步骤层不写死折叠：ThinkingBlock 默认单行跑马灯，用户点开才展开
	assert.doesNotMatch(thinkingStepSource, /defaultExpanded=\{false\}/);
	assert.doesNotMatch(thinkingStepSource, /defaultExpanded=/);

	const cards = readFileSync("src/renderer/src/components/session/TimelineEventCards.tsx", "utf8");
	assert.match(cards, /defaultExpanded\?: boolean/);
	assert.ok(cards.includes('expanded = props.defaultExpanded ?? false, setExpanded] = useReadingState("expanded", props.messageId)'));
	assert.doesNotMatch(cards, /if \(props\.isStreaming\) setExpanded\(true\)/);
	// 折叠预览与「思考了 Xs」同一行，不再落到下方虚线框
	assert.match(cards, /!expanded && \(?/);
	assert.match(cards, /<SingleLinePreview/);
	assert.doesNotMatch(cards.slice(cards.indexOf("function ThinkingBlock")), /border-dashed border-border-subtle/);

	// 汇总按钮保留可展开箭头与 aria-expanded（横线摘要淡入、箭头承担折叠反馈）
	assert.match(summaryToggleSource, /<ChevronRight/);
	assert.match(summaryToggleSource, /aria-expanded=\{props\.expanded\}/);
});

// 阶段 0：历史 run 跳过重渲染。TurnRow 用自定义 memo 比较（sameAgentRunForRender
// 深度比较 run 内容 + 标量 props），流式增量时未变化的 run 不重渲染，
// 只有内容真正变化的 run（当前流式 run）才重渲染。
test("TurnRow uses custom memo compare so unchanged runs skip re-render", () => {
	assert.match(turnRowSource, /sameAgentRunForRender/);
	assert.match(turnRowSource, /turnRowPropsEqual\(prev: TurnRowProps, next: TurnRowProps\)/);
	assert.match(turnRowSource, /memo\(FlatTurnOutcome, turnRowPropsEqual\)/);
	// 流式 run 总是重渲染（气泡随独立通道更新）；历史 run 走 memo 跳过
	assert.match(turnRowSource, /if \(prev\.isStreaming \|\| next\.isStreaming\) return false;/);
	assert.match(turnRowSource, /prev\.liveThinkingId === next\.liveThinkingId/);
	// 行头 Pi/DSH 署名随 backend 变化必须重渲染，不能被 memo 吞掉
	assert.match(turnRowSource, /prev\.backend === next\.backend/);
	// 打开文件回调绑定栏级 cwd/project；作用域变化时历史工具卡必须刷新回调。
	assert.match(turnRowSource, /prev\.onOpenFile === next\.onOpenFile/);
	// 思考卡片还有一层自定义 memo；展开后的 Markdown 也必须换到新栏授权上下文。
	assert.match(timelineEventCardsSource, /prev\.onOpenExternal === next\.onOpenExternal/);
	assert.match(timelineEventCardsSource, /prev\.onOpenFile === next\.onOpenFile/);
	// 深度比较入口来自 AppUtils
	assert.match(appUtilsSource, /export function sameAgentRunForRender/);
});
