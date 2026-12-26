import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { resolvePendingAssistantRun, pendingAssistantRunId, isPendingAssistantRunId } = loadTsCommonJs("src/renderer/src/components/session/timeline/pendingAssistantRun.ts");
const { buildTurnDisplay, hasFoldableContent, shouldShowReplyLoading } = loadTsCommonJs("src/renderer/src/components/session/timeline/buildTurnDisplay.ts");

const user = {
	id: "u-1",
	agentId: "a-1",
	role: "user",
	timestamp: 1_700_000_000_000,
};
const base = {
	hasActiveConversation: true,
	hasNewerMessages: false,
	isTurnRunning: true,
	lastMessage: user,
};

test("发送后助手未接手时生成占位 run：行头时间取发送时刻，正文交给统一等待动画", () => {
	const run = resolvePendingAssistantRun(base);
	assert.ok(run);
	assert.equal(run.kind, "agent-run");
	assert.equal(run.id, pendingAssistantRunId(user.id));
	assert.equal(isPendingAssistantRunId(run.id), true);
	assert.equal(run.startedAt, user.timestamp);
	assert.equal(run.endedAt, user.timestamp, "行头时间立即取发送时刻，等首字到达再换真实消息时间");
	assert.equal(run.items.length, 1);
	const item = run.items[0];
	assert.equal(item.kind, "message");
	assert.equal(item.message.role, "assistant");
	assert.equal(item.message.text, "");
	assert.equal(item.message.stopReason, "pending");

	const display = buildTurnDisplay(run, { isComplete: false });
	assert.equal(display.length, 1);
	assert.equal(display[0].kind, "interim-answer");
	assert.equal(hasFoldableContent(display), false, "空占位不渲染空的过程折叠栏");
});

test("等待动画跨过空助手骨架，直到正文或可见过程接手，结束后不再出现", () => {
	const pending = resolvePendingAssistantRun(base);
	const waiting = (message, { running = true, showThinking = false, liveInterimId } = {}) => {
		const run = { ...pending, items: [{ kind: "message", message: { ...pending.items[0].message, ...message } }] };
		const items = buildTurnDisplay(run, { isComplete: !running, showThinking });
		return shouldShowReplyLoading(items, running, liveInterimId);
	};
	assert.equal(shouldShowReplyLoading([], true), true);
	assert.equal(shouldShowReplyLoading([], false), false);
	assert.equal(waiting({}), true);
	assert.equal(waiting({ id: "real", text: "  " }), true);
	assert.equal(waiting({ id: "real", text: "<thinking>hidden</thinking>" }), true);
	assert.equal(waiting({ thinking: "hidden" }), true);
	assert.equal(waiting({ thinking: "visible" }, { showThinking: true }), false);
	assert.equal(waiting({ id: "real" }, { liveInterimId: "real" }), false);
	assert.equal(waiting({ text: "第一段正文" }), false);
	assert.equal(waiting({ images: [{}] }), false);
	assert.equal(waiting({ meta: { imageGen: {} } }), false);
	assert.equal(waiting({}, { running: false }), false);
	assert.equal(shouldShowReplyLoading([{ kind: "process-entry", entry: { kind: "tool-entry" } }], true), false);
});

test("只在等待助手接手时显示：助手骨架/工具/历史页/空闲态都不补占位", () => {
	assert.equal(resolvePendingAssistantRun({ ...base, hasActiveConversation: false }), undefined);
	assert.equal(resolvePendingAssistantRun({ ...base, hasNewerMessages: true }), undefined);
	assert.equal(resolvePendingAssistantRun({ ...base, lastMessage: undefined }), undefined);
	assert.equal(
		resolvePendingAssistantRun({
			...base,
			lastMessage: { ...user, role: "assistant" },
		}),
		undefined,
	);
	assert.equal(
		resolvePendingAssistantRun({
			...base,
			lastMessage: { ...user, role: "tool" },
		}),
		undefined,
	);
	assert.equal(
		resolvePendingAssistantRun({
			...base,
			isTurnRunning: false,
			sendStatus: "idle",
		}),
		undefined,
	);
	assert.equal(
		resolvePendingAssistantRun({
			...base,
			isTurnRunning: false,
			sendStatus: "error",
		}),
		undefined,
	);
	assert.ok(
		resolvePendingAssistantRun({
			...base,
			isTurnRunning: false,
			sendStatus: "sending",
		}),
		"发送态先行时也要立即可见",
	);
	assert.ok(
		resolvePendingAssistantRun({
			...base,
			isTurnRunning: false,
			sendStatus: "activating",
		}),
		"冷启动激活期同理",
	);
});
