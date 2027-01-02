import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { isRenderableTimelineItem } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRenderingPolicy.ts");

const messageItem = (role, meta) => ({ kind: "message", message: { id: "m-" + role, role, text: "", timestamp: 0, ...(meta === undefined ? {} : { meta }) } });

test("可渲染判定：agent-run / user / error / 普通 system 都产出 DOM", () => {
	assert.equal(isRenderableTimelineItem({ kind: "agent-run", id: "run-0" }), true);
	assert.equal(isRenderableTimelineItem(messageItem("user")), true);
	assert.equal(isRenderableTimelineItem(messageItem("error")), true);
	// 普通 system 走 DiagnosticMessageCard（不是 null 分支）
	assert.equal(isRenderableTimelineItem(messageItem("system")), true);
	assert.equal(isRenderableTimelineItem(messageItem("system", { i18nKey: "diagnostic.requestFailed" })), true);
});

test("可渲染判定：renderRunItem 的 null 分支一律不产出 DOM", () => {
	// 非 agent-run / message 的中间分组不在时间线顶层
	for (const kind of ["tool-group", "thinking-group", "retry-group", "error-group", "extension-entries", "unknown-kind"]) {
		assert.equal(isRenderableTimelineItem({ kind, id: kind }), false, kind);
	}
	// 非 user / error / system 的 message
	assert.equal(isRenderableTimelineItem(messageItem("assistant")), false);
	// message 字段缺失（历史投影 / 异常数据）也不产出 DOM
	assert.equal(isRenderableTimelineItem({ kind: "message" }), false);
	assert.equal(isRenderableTimelineItem(messageItem(undefined)), false);
	// system 的占位与已下线的卡片
	assert.equal(isRenderableTimelineItem(messageItem("system", { type: "askQuestion" })), false);
	assert.equal(isRenderableTimelineItem(messageItem("system", { type: "compaction" })), false);
	// customMessage 只在通知白名单内渲染
	assert.equal(isRenderableTimelineItem(messageItem("system", { type: "customMessage" })), false);
	assert.equal(isRenderableTimelineItem(messageItem("system", { type: "customMessage", customType: "pi-deck-plan-mode-context" })), false);
	assert.equal(isRenderableTimelineItem(messageItem("system", { type: "customMessage", customType: "subagent-notify" })), true);
	// customEntry（扩展输出）照常渲染
	assert.equal(isRenderableTimelineItem(messageItem("system", { type: "customEntry" })), true);
	// 自动重试状态卡已收进过程行
	assert.equal(isRenderableTimelineItem(messageItem("system", { i18nKey: "diagnostic.retryScheduled" })), false);
	assert.equal(isRenderableTimelineItem(messageItem("system", { i18nKey: "diagnostic.retrySucceeded" })), false);
});
