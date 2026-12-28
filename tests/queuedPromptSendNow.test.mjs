import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { promotePrompt } from "../src/renderer/src/utils/queuedPromptQueue.ts";
import { queuedPrompt, queuedPromptHarness } from "./helpers/queuedPromptHarness.mjs";

// ---------------------------------------------------------------------------
// promotePrompt
// ---------------------------------------------------------------------------

test("promotePrompt moves the chosen prompt to the head and keeps the rest in order", () => {
	const before = {
		a: [queuedPrompt("one"), queuedPrompt("two"), queuedPrompt("three")],
	};
	const after = promotePrompt(before, "a", "three");
	assert.deepEqual(
		after.a.map((prompt) => prompt.id),
		["three", "one", "two"],
	);
	assert.deepEqual(
		before.a.map((prompt) => prompt.id),
		["one", "two", "three"],
		"source queue is not mutated",
	);
});

test("promotePrompt revives a failed prompt so it can be dispatched again", () => {
	const before = { a: [queuedPrompt("one"), { ...queuedPrompt("two"), status: "failed", error: "boom" }] };
	const after = promotePrompt(before, "a", "two");
	assert.equal(after.a[0].id, "two");
	assert.equal(after.a[0].status, "pending");
	assert.equal(after.a[0].error, undefined);
});

test("promotePrompt leaves queues untouched for unknown prompts", () => {
	const before = { a: [queuedPrompt("one")] };
	assert.equal(promotePrompt(before, "a", "missing").a, before.a);
	assert.equal(promotePrompt(before, "other", "one").other, undefined);
});

// ---------------------------------------------------------------------------
// sendQueuedPromptNow
// ---------------------------------------------------------------------------

test("send now dispatches the chosen prompt immediately when the session is idle", () => {
	const h = queuedPromptHarness({ status: "idle" });
	h.queue.enqueueQueuedPrompt("A", queuedPrompt("first"));
	h.queue.enqueueQueuedPrompt("A", queuedPrompt("second"));
	h.queue.sendQueuedPromptNow("A", "second");
	assert.equal(h.submissions.length, 1, "one dispatch, without waiting for the head");
	assert.equal(h.submissions[0][1], "expanded:second");
	assert.equal(h.queue.queuedPromptsRef.current.A[0].id, "second");
	assert.equal(h.queue.queuedPromptsRef.current.A[0].status, "sending", "the promoted prompt is claimed before the untouched head");
	h.unmount();
});

test("send now clears the auto-drain suppression left behind by a stopped turn", () => {
	const h = queuedPromptHarness({ status: "running" });
	h.queue.enqueueQueuedPrompt("A", queuedPrompt("held"));
	h.queue.suppressSessionQueueAutoDrain("A");
	h.setRuntime("A", "idle");
	assert.equal(h.queue.canFlushQueuedPrompt("A"), false, "a stopped turn keeps automatic sends paused");
	h.queue.sendQueuedPromptNow("A", "held");
	assert.equal(h.submissions.length, 1, "an explicit send must not stay blocked by the pause");
	assert.equal(h.submissions[0][1], "expanded:held");
	h.unmount();
});

test("send now on a busy ACP session only promotes: the turn it cannot steer into is stopped first", () => {
	const h = queuedPromptHarness({ status: "idle" });
	h.addSession("C", "running", 1, "acp");
	h.setRuntime("C", "running", 1, { isTurnActive: true });
	h.queue.enqueueQueuedPrompt("C", queuedPrompt("other"));
	h.queue.enqueueQueuedPrompt("C", queuedPrompt("wanted"));
	h.queue.sendQueuedPromptNow("C", "wanted");
	assert.equal(h.submissions.length, 0, "ACP rejects prompts mid-turn, so nothing is dispatched yet");
	assert.deepEqual(
		[...h.queue.queuedPromptsRef.current.C].map((prompt) => prompt.displayText),
		["wanted", "other"],
		"the chosen prompt takes the head so the next turn sends it first",
	);
	h.setRuntime("C", "idle", 1, { isTurnActive: false });
	void h.queue.flushNextQueuedPrompt("C");
	assert.equal(h.submissions.length, 1);
	assert.equal(h.submissions[0][1], "expanded:wanted");
	h.unmount();
});

test("send now on a busy pi session inserts the prompt into the running turn as a steer", () => {
	const h = queuedPromptHarness({ status: "running" });
	h.queue.enqueueQueuedPrompt("A", queuedPrompt("later"));
	h.queue.sendQueuedPromptNow("A", "later");
	assert.equal(h.submissions.length, 1);
	assert.equal(h.submissions[0][1], "expanded:later");
	assert.equal(h.submissions[0][3], "steer", "pi can steer, so no stop is needed");
	assert.equal(h.queue.queuedPromptsRef.current.A[0].behavior, "steer");
	h.unmount();
});

// ---------------------------------------------------------------------------
// ACP：先停后发的原子编排（停止会同步置抑制，不能压住用户点名要发的那条）
// ---------------------------------------------------------------------------

test("ACP send-now awaits stopTurn, clears abort suppression and dispatches when idle", async () => {
	const h = queuedPromptHarness({ status: "idle" });
	h.addSession("C", "running", 1, "acp");
	h.setRuntime("C", "running", 1, { isTurnActive: true });
	h.queue.enqueueQueuedPrompt("C", queuedPrompt("wanted"));
	h.queue.suppressSessionQueueAutoDrain("C");
	let stopped = false;
	await h.queue.sendQueuedPromptNow("C", "wanted", () => {
		stopped = true;
		// abortAgent 同步置抑制，随后旧回合结算、runtime 变 idle
		h.queue.suppressSessionQueueAutoDrain("C");
		h.setRuntime("C", "idle", 1, { isTurnActive: false });
	});
	assert.equal(stopped, true);
	assert.equal(h.submissions.length, 1, "the promoted prompt is sent after the stop settles");
	assert.equal(h.submissions[0][1], "expanded:wanted");
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(h.queue.queuedPromptsRef.current.C, undefined, "accepted dispatch clears the queue row");
	h.unmount();
});

test("queue rows expose one send-now action instead of a duplicate steer toggle", () => {
	const source = readFileSync("src/renderer/src/components/session/ComposerPanels.tsx", "utf8");
	const row = source.slice(source.indexOf("function QueuedPromptRow"), source.indexOf("export function QueuedPromptPanel"));
	// 一个按钮元素，两种后端共用：pi/dsh 忙时插进当前回合，ACP 忙时先停回合。
	assert.equal(row.match(/<Send /g)?.length, 1, "the send icon is declared once and shared by both backends");
	assert.match(row, /\{sendNowButton\}\s*\{props\.steerSupported \? \(/, "send-now is the single immediate-send entry, ahead of the follow-up toggle");
	// #544：「立即发送」与「加入当前回合」在 pi/dsh 下都落到 steer，同效的两个入口不再并列。
	assert.doesNotMatch(row, /onChangeBehavior\(props\.sessionId, props\.prompt\.id, "steer"\)/, "the duplicate steer button is gone");
	assert.match(row, /onChangeBehavior\(props\.sessionId, props\.prompt\.id, "followUp"\)/, "the follow-up toggle stays");
	assert.equal(row.match(/app\.queuedSteerUnavailable/g), null, "the dead steer-unavailable hint is gone");
});

test("ACP send-now while a queued turn is running drops the cancelled turn and dispatches the promoted prompt", async () => {
	const pending = [];
	const h = queuedPromptHarness({
		status: "idle",
		dispatch: async (_sessionId, message) => {
			if (message === "expanded:running-turn") {
				await new Promise((_resolve, reject) => {
					pending.push(reject);
				});
			}
		},
	});
	h.addSession("C", "idle", 1, "acp");
	h.queue.enqueueQueuedPrompt("C", queuedPrompt("running-turn"));
	const runningFlush = h.queue.flushNextQueuedPrompt("C");
	assert.equal(pending.length, 1, "first queued turn is in flight");
	h.setRuntime("C", "running", 1, { isTurnActive: true });

	// 运行中再排一条并点「立即发送」：停止正在跑的队列回合后，只发置顶那条，不能把已打断的旧回合重新放回队列
	h.queue.enqueueQueuedPrompt("C", queuedPrompt("wanted"));
	await h.queue.sendQueuedPromptNow("C", "wanted", () => {
		// 模拟主进程先推 idle 再结算旧 prompt 为 cancelled
		h.setRuntime("C", "idle", 1, { isTurnActive: false });
		pending[0](new h.PromptCancelledError());
	});
	await runningFlush;
	h.fireTimers(150);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(
		h.submissions.map((entry) => entry[1]),
		["expanded:running-turn", "expanded:wanted"],
		"the promoted prompt dispatches without re-sending the cancelled turn",
	);
	assert.equal(h.queue.queuedPromptsRef.current.C, undefined, "cancelled in-flight turn is removed rather than re-queued");
	h.unmount();
});
