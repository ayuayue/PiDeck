import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sessionTimelineControllerSource as controller } from "./helpers/sessionTimelineControllerSources.mjs";

const toolCard = readFileSync("src/renderer/src/components/session/ToolCallComponents.tsx", "utf8");
const turnExecution = readFileSync("src/renderer/src/components/session/turn/useTurnExecution.ts", "utf8");
const timeline = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");

test("the return-to-latest action reaches the shared viewport", () => {
	const { buildTimelineRowLayout, timelineScrollTopForRow } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const rows = buildTimelineRowLayout(
		["first", "last"].map((id) => ({ id, estimatedHeight: 60 })),
		() => undefined,
	);
	assert.equal(timelineScrollTopForRow(rows, "last", 0, 60, "nearest"), 60);
	assert.equal(timelineScrollTopForRow(rows, "missing", 0, 60, "nearest"), undefined);
	const stage = readFileSync("src/renderer/src/components/session/SessionSurfaceStage.tsx", "utf8");
	const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	assert.match(stage, /data-scroll-to-bottom=""[\s\S]*?onClick=\{\(\) => flat\.current\?\.followLatest\(\)\}/);
	assert.match(viewport, /followLatest\(\)\s*\{[\s\S]*?viewport\.current\?\.followEnd\(\)/);
});

test("tool card name is a faint process-layer label, weight kept normal", () => {
	// 过程层视觉：工具名用 tertiary 浅色退到正文之后；字重保持 normal（不降档，
	// 过轻在 CJK 下会有锯齿感，用户反馈优先保字重、靠颜色区分）。
	// 字号走会话正文轨道（text-chat-row = 正文 −2px）：随「会话正文字号」缩放，不随界面字号。
	assert.match(toolCard, /className="shrink-0 text-chat-row lowercase text-text-faint"/);
	assert.doesNotMatch(toolCard, /font-light/);
	assert.doesNotMatch(toolCard, /font-\[650\]/);
	// ToolActivityCard 也不再用 <strong> 加粗
	assert.doesNotMatch(toolCard, /tool-activity-copy>\s*<strong>/);
	assert.match(toolCard, /tool-activity-name/);
});

test("completion no longer depends on an idle timer or follow mode", () => {
	assert.doesNotMatch(turnExecution, /setTimeout|autoScroll|Date[.]now/);
	assert.doesNotMatch(timeline, /TURN_SETTLE_IDLE_COLLAPSE_MS|autoCollapseAt/);
});

// Back-to-latest is exercised by the live click and follow-state assertion in e2e/timeline-submission-position.spec.ts.

// E2E completed-process covers the user-visible collapse; the guard below covers the removed reposition path.

test("settled reposition removed: no completion-driven scrolling, state-driven send pin only", () => {
	// 2026-09 对抗审查收敛仍适用：鼠标移动/键盘/滚轮/触摸等输入事件不参与滚动取消。
	assert.doesNotMatch(timeline, /addEventListener\("pointermove"/);
	assert.doesNotMatch(timeline, /addEventListener\("pointerdown"/);
	assert.doesNotMatch(timeline, /addEventListener\("wheel"/);
	assert.doesNotMatch(timeline, /addEventListener\("keydown"/);
	assert.doesNotMatch(timeline, /addEventListener\("touchstart"/);
	assert.doesNotMatch(controller, /addEventListener\("wheel", interrupt/);
	assert.doesNotMatch(controller, /addEventListener\("pointerdown", interrupt/);
	// 完结定位系统全删除：不再有完结后的自动滚动/定位目标/完结动画取消链。
	assert.doesNotMatch(timeline, /addEventListener\("wheel", turnSettle/);
	assert.doesNotMatch(timeline, /turnSettleIdleLastRunRef\.current = runId/);
	assert.doesNotMatch(timeline, /armSettledReposition\(latestRunIdRef/);
	const pinScrollSource = readFileSync("src/renderer/src/lib/pinTurnScroll.ts", "utf8");
	assert.doesNotMatch(pinScrollSource, /TAKEOVER_TOLERANCE_PX/);
	assert.doesNotMatch(controller, /scrollFinalAnswerToUpperMiddle|cancelSettledRepositionForNewRun|settleScrollCancelRef/);
});
