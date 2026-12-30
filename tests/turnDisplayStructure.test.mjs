import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { processDisclosureSample } from "./helpers/processDisclosureSample.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const buildSource = readFileSync("src/renderer/src/components/session/timeline/buildTurnDisplay.ts", "utf8");
const summarySource = readFileSync("src/renderer/src/components/session/timeline/segmentSummary.ts", "utf8");
const typesSource = readFileSync("src/renderer/src/components/session/timeline/types.ts", "utf8");
const turnRowSource = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
const projection = readFileSync("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts", "utf8");
const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
const collapse = readFileSync("src/renderer/src/components/session/turn/ProcessCollapseButton.tsx", "utf8");
const summaryToggleSource = readFileSync("src/renderer/src/components/session/turn/ProcessSummaryToggle.tsx", "utf8");

test("the shared tree owns grouped disclosure and keeps the final answer outside the collapsed branch", () => {
	const { model, toolRow, groupRow, executionRow } = processDisclosureSample(loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts").groupToolMessages, loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts").projectStoredHistory);
	const { projectTimelineRows } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");
	const closed = projectTimelineRows(model.tree, new Set());
	assert.ok(closed.some((row) => row.id === model.byMessage.get("answer")));
	assert.ok(!closed.some((row) => row.id === toolRow || row.id === groupRow));
	assert.ok(closed.some((row) => row.id === executionRow));
	assert.match(projection, /groupTurnProcess\(display\)/);
	assert.match(projection, /add\(group, execution, \{ kind: "runtime-group"/);
	assert.match(projection, /step\.kind === "final-answer" \? null : execution/);
	assert.match(viewport, /<ProcessSummaryToggle flat summary=\{row\.summary\}/);
	assert.match(viewport, /<ProcessGroupHead group=\{row\.group\}/);
	assert.match(viewport, /<StoredToolTimeline/);
	assert.match(viewport, /<ProcessCollapseButton/);
	assert.match(collapse, /execution-summary-collapse/);
	assert.match(turnRowSource, /<FinalAnswer/);
	assert.match(turnRowSource, /data-final-answer=\{run\.id\}/);
	assert.doesNotMatch(turnRowSource, /<ProcessFold|<Collapsible/);
	assert.match(summaryToggleSource, /execution-summary-toggle/);
	assert.match(summaryToggleSource, /activity\.executionToolCount/);
	assert.match(summaryToggleSource, /activity\.executionThinkingCount/);
	assert.match(summaryToggleSource, /activity\.executionInterimCount/);
});

// 扁平展示序列：严格按 run.items 时序，不重排；中间回答 = 非最后一条 assistant 文本。
test("buildTurnDisplay keeps strict order and splits interim/final answers", () => {
	// 最终回答判定：run 收尾条目 + stopReason 协议信号/回退启发式（2026-08 升级，
	// 取代旧的 lastAssistantIndex 锚点——判定矩阵行为由 tests/turnSegments.test.mjs 覆盖）
	assert.match(buildSource, /isRunTail/);
	assert.match(buildSource, /isFinal/);
	assert.match(buildSource, /interim-answer/);
	assert.match(buildSource, /final-answer/);
	// 消息自带 thinking 作为思考步骤插到该回答之前
	assert.match(buildSource, /msg-thinking-/);
	// 空文本消息仍产出 interim 挂载点（Live 通道骨架）——但带图（生图结果）或生图占位（meta.imageGen）不降级，走最终回答
	assert.match(buildSource, /interim-answer/);
	assert.match(buildSource, /if \(!text && !hasImages && !hasImageGen && item\.message\.meta\?\.timelineDeferredText !== true\) \{/);
	assert.match(buildSource, /const hasImages = Boolean\(item\.message\.images\?\.length\)/);
	assert.match(buildSource, /const hasImageGen = Boolean\(item\.message\.meta\?\.imageGen\)/);
	// 工具步骤始终进序列（不依赖 showThinking）
	assert.match(buildSource, /tool-entry/);
	// 思考步骤：已有 thinking-group 始终保留（不经 showThinking 过滤）；消息自带 thinking 受 showThinking 控制
	assert.match(buildSource, /if \(item\.kind === "thinking-group"\) \{[\s\S]*?pushThinking\([^\n]+,\s*false\)/);
	assert.match(buildSource, /respectShowThinking && !showThinking/);
});

// 汇总统计：纯数字（工具/思考/中间回复），折叠态不显示内容预览。
test("segmentSummary counts tools, thinking steps and interim replies without preview text", () => {
	assert.match(summarySource, /toolCount/);
	assert.match(summarySource, /thinkingCount/);
	assert.match(summarySource, /interimCount/);
	assert.match(summarySource, /isEmptySummary/);
	// 折叠按钮纯数字：不引用消息正文
	assert.doesNotMatch(summaryToggleSource, /message\.text/);
	assert.doesNotMatch(summaryToggleSource, /preview/);
});
