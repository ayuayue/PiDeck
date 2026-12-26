import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const buildSource = readFileSync("src/renderer/src/components/session/timeline/buildTurnDisplay.ts", "utf8");
const summarySource = readFileSync("src/renderer/src/components/session/timeline/segmentSummary.ts", "utf8");
const typesSource = readFileSync("src/renderer/src/components/session/timeline/types.ts", "utf8");
const turnRowSource = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
// 折叠栏里的过程区渲染：过程组是唯一展示方式（2027-02 平铺渲染下线，TurnStepRow 已删）。
const processFoldSource = readFileSync("src/renderer/src/components/session/turn/ProcessFold.tsx", "utf8");
const summaryToggleSource = readFileSync("src/renderer/src/components/session/turn/ProcessSummaryToggle.tsx", "utf8");

// 单折叠汇总：整轮只出现一个「执行过程」汇总按钮，思考/工具/中间回答共用一个
// run 级折叠开关（stepsVisible），最终回答常驻、永不折叠；过程区永远是过程组。
test("TurnRow renders a single process summary toggle plus the process-group fold", () => {
	assert.match(turnRowSource, /buildTurnDisplay\(run/);
	// 唯一汇总按钮：只渲染一次（run 开头），不按 process 段循环
	assert.match(turnRowSource, /ProcessSummaryToggle\s*summary=\{processSummary\}/);
	assert.match(turnRowSource, /showProcessToggle && \(/);
	// 过程组是唯一展示路径：ProcessFold 直接渲染，不再有扁平二选一
	assert.match(turnRowSource, /<ProcessFold/);
	assert.doesNotMatch(turnRowSource, /processGroupDisplay/);
	// 最终回答走 FinalAnswer（常驻折叠栏之外）
	assert.match(turnRowSource, /<FinalAnswer/);
	assert.match(turnRowSource, /data-final-answer=\{run\.id\}/);
	assert.match(turnRowSource, /finalItems\.map/);
	// 中间段（思考/工具/中间回复）全在 ProcessFold：组体由组开合驱动，中间回复走 process 样式
	assert.match(processFoldSource, /case "group"/);
	assert.match(processFoldSource, /case "interim"/);
	assert.match(processFoldSource, /variant="process"/);
	// #213：一级节点过挂载预算（默认只挂尾部 N 个），并保住「显示更早步骤」入口，
	// 否则预算会把早期节点变成不可达内容。
	assert.match(processFoldSource, /boundMountedSteps\(\s*props\.nodes\s*,\s*PROCESS_FOLD_NODE_LIMIT/);
	assert.match(processFoldSource, /mounted\.hiddenCount > 0/);
	assert.match(processFoldSource, /timeline\.showEarlierSteps/);
	// 折叠容器用 Radix CollapsibleContent（高度过渡动画），不再 display:none 突变
	assert.match(turnRowSource, /<Collapsible/);
	assert.match(turnRowSource, /<CollapsibleContent/);
	assert.doesNotMatch(turnRowSource, /stepsVisible \? undefined : "none"/);
	// 收起按钮：固定在过程区末尾
	assert.match(processFoldSource, /execution-summary-collapse/);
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
	assert.match(buildSource, /if\s*\(!text\s*&&\s*!hasImages\s*&&\s*!hasImageGen\s*&&\s*item\.message\.meta\?\.timelineDeferredText\s*!==\s*true\)\s*\{/);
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
