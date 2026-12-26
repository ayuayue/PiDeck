import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { readFileSync } from "node:fs";
import { appUtilsSource } from "./helpers/appUtilsSources.mjs";

const turnRowSource = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
const processFoldSource = readFileSync("src/renderer/src/components/session/turn/ProcessFold.tsx", "utf8");
const processGroupSource = readFileSync("src/renderer/src/components/session/turn/ProcessGroupStep.tsx", "utf8");
const thinkingStepSource = readFileSync("src/renderer/src/components/session/turn/ThinkingStep.tsx", "utf8");
const toolStepSource = readFileSync("src/renderer/src/components/session/turn/ToolStep.tsx", "utf8");
const summaryToggleSource = readFileSync("src/renderer/src/components/session/turn/ProcessSummaryToggle.tsx", "utf8");
const timelineEventCardsSource = readFileSync("src/renderer/src/components/session/TimelineEventCards.tsx", "utf8");

test("renders the run as order-preserving process groups without pulling the last answer to the bottom", () => {
	// #213：过程区一级节点先过 boundMountedSteps 挂载预算，渲染源仍是节点序列的尾部切片
	//（顺序不变）。扁平渲染 2027-02 下线后，这一层落在 ProcessFold。
	const foldableRenderIndex = processFoldSource.indexOf("mounted.items.map");
	assert.ok(foldableRenderIndex > 0, "ProcessFold must render the turn's process nodes");
	assert.match(processFoldSource, /boundMountedSteps\(\s*props\.nodes\s*,\s*PROCESS_FOLD_NODE_LIMIT/);
	// 顺序忠实：不再抽离时序、不把回答拽到底部，final/interim 都在原位
	assert.doesNotMatch(processFoldSource.slice(foldableRenderIndex), /最终回答（始终可见）/);
	assert.match(turnRowSource, /buildTurnDisplay\(run/);
	assert.match(turnRowSource, /<ProcessFold/);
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
	// 步骤原位渲染，不受「单个折叠容器」限制（避免折叠容器被回答文本打断）
	// 过程成员在组体里渲染（思考/工具），中间回复由 ProcessFold 的 interim 节点产出一级行
	assert.match(processGroupSource, /<ThinkingStep/);
	assert.match(processGroupSource, /<ToolStep/);
	assert.match(processFoldSource, /case "interim"/);

	// 概要只统计工具/思考/中间回复数，不再计「N次回答」预览
	assert.doesNotMatch(turnRowSource, /executionAnswerCount/);
	assert.doesNotMatch(summaryToggleSource, /message\.text/);

	// i18n key 同步移除旧的回答计数；新增中间回复计数
	assert.doesNotMatch(readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8"), /executionAnswerCount/);
	assert.match(readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8"), /executionInterimCount/);
});

test("stale running tools stay stopped when a newer run starts", () => {
	// stopped 只由当前回合是否 live 决定；不能再绑定 isLatestRun，否则新回合开始后旧回合会复活 spinner。
	// stopped 只由「该组是否仍在跑」决定：running 来自 ProcessFold 的尾节点 + 本轮 agentRunning。
	assert.match(processGroupSource, /stopped=\{!props\.running\}/);
	assert.match(processFoldSource, /props\.agentRunning && lastNode\?\.kind === "group"/);
	assert.doesNotMatch(processGroupSource, /stopped=\{Boolean\(props\.isLatestRun/);
});

test("execution summary keeps tool counts and exceptions visible, with full details on hover", () => {
	const css = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
	const load = createTsSandbox({
		stubs: {
			react: React,
			"../../agents/message-scroller-context": { MessageScrollerGeometryContext: React.createContext(null) },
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
	assert.match(turnRowSource, /memo\(\s*function TurnRow\(props: TurnRowProps\)/);
	assert.match(turnRowSource, /turnRowPropsEqual,?\s*\);?/);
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
