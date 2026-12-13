import assert from "node:assert/strict";
import test from "node:test";
import { queuedPromptHarness, queuedPrompt } from "./helpers/queuedPromptHarness.mjs";

test("local queue accepts more than ten messages and retains unknown delivery receipts", () => {
	const harness = queuedPromptHarness({ status: "running" });
	try {
		for (let index = 0; index < 25; index += 1) assert.equal(harness.queue.enqueueQueuedPrompt("A", queuedPrompt(`p${index}`)), true);
		harness.queue.appendUnknownQueuedPrompt("A", queuedPrompt("uncertain"), "timeout");
		const queue = harness.render();
		assert.equal(queue.queuedPrompts.A.length, 26);
		assert.deepEqual(
			Array.from(queue.queuedPrompts.A.slice(0, 25), (prompt) => prompt.id),
			Array.from({ length: 25 }, (_, index) => `p${index}`),
		);
		assert.equal(queue.queuedPrompts.A[25].status, "unknown");
	} finally {
		harness.unmount();
	}
});
