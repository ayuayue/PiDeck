import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { ToolMessageAssembler } = loadTsCommonJs("src/main/pi/toolMessageAssembler.ts");
const { AgentMessageProjector } = loadTsCommonJs("src/main/pi/AgentMessageProjector.ts");
const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts");
const { projectStoredHistory } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");

// The mock emits a placeholder before its tool events and persists the answer last.
// Compare the runtime before a disk refresh can hide an ordering error.
function replay(count, stopReason = "stop", barrier) {
	const id = "turn";
	const list = [{ id: "question", role: "user", text: "question", timestamp: 1 }];
	const dirty = [];
	const assembler = new ToolMessageAssembler({
		messages: new Map([[id, list]]),
		toolMessageIds: new Map(),
		activeAssistantMessageId: () => "answer",
		messageProjector: new AgentMessageProjector({ translate: (key) => key }),
		findSameMessageIndex: () => -1,
		markMessagesDirtyFrom: (_, index) => dirty.push(index),
		scheduleMessageEmit() {},
		runtimeProjectId: () => undefined,
		consumeAskWaitMs: () => 0,
	});
	assembler.upsertAssistantMessage(id, { role: "assistant", content: [] }, "", { allowEmpty: true });
	if (barrier) list.push(barrier);
	for (let i = 0; i < count; i++) {
		const event = { toolName: "read", toolCallId: "call-" + i };
		assembler.upsertToolMessage(id, event, "running");
		assembler.upsertToolMessage(id, event, "done");
	}
	const content = stopReason === "toolUse" ? [{ type: "toolCall", id: "call-0", name: "read", arguments: {} }] : [{ type: "text", text: "final" }];
	assembler.upsertAssistantMessage(id, { role: "assistant", content, stopReason });
	return { list, dirty };
}

test("a settled reply follows all tool events in its turn before the first disk refresh", () => {
	for (const count of [0, 1, 2, 48]) {
		const { list, dirty } = replay(count);
		const expected = ["question", ...Array.from({ length: count }, (_, i) => "call-" + i), "answer"];
		assert.deepEqual(
			list.map((row) => row.meta?.toolCallId ?? row.id),
			expected,
		);
		assert.equal(dirty.at(-1), 1);
		if (!count) continue;
		const projected = projectStoredHistory(groupToolMessages(list), true);
		const rows = [...projected.material.values()];
		const summary = rows.find((row) => row.kind === "execution");
		const answer = rows.find((row) => row.kind === "answer");
		assert.equal(summary.summary.toolCount, count);
		assert.equal(summary.runId, answer.outcome.run.id);
		assert.ok(rows.indexOf(summary) < rows.indexOf(answer));
	}
});

test("an intermediate tool call or another user turn prevents reordering", () => {
	assert.equal(replay(1, "toolUse").list[1].id, "answer");
	assert.equal(replay(1, "stop", { id: "next", role: "user", text: "next" }).list[1].id, "answer");
});
