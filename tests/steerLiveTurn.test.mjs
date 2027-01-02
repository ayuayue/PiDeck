import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts");
const { resolvePendingAssistantRun } = loadTsCommonJs("src/renderer/src/components/session/timeline/pendingAssistantRun.ts");
const { projectStoredHistory } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
const message = (id, role, extra = {}) => ({ id, role, text: id, agentId: "agent", timestamp: 100, ...extra });
const user = message("question", "user");
const assistant = message("answer", "assistant", { text: "", stopReason: "pending" });
const tool = message("tool", "tool", { meta: { toolName: "read", status: "running" } });
const project = projectStoredHistory;

function frame(messages) {
	const runs = groupToolMessages(messages, { agentBusy: true });
	const placeholder = resolvePendingAssistantRun({ hasActiveConversation: true, hasNewerMessages: false, isTurnRunning: true, lastMessage: messages.at(-1) });
	if (placeholder) runs.push(placeholder);
	const live = runs.findLast((item) => item.kind === "agent-run");
	const view = project(runs, true, live?.id, true);
	const rows = [...view.material.values()];
	return { runs, live, rows, view };
}

for (const behavior of ["steer", "followUp"]) {
	const queued = message("join", "user", { meta: { streamingBehavior: behavior, queuedDuringRun: true } });
	test(`${behavior} keeps live text and executing tools attached across enqueue and tool updates`, () => {
		const before = frame([user, assistant, tool]);
		for (const messages of [
			[user, assistant, tool, queued],
			[user, assistant, queued, tool],
			[user, assistant, tool, queued, { ...queued, id: "join2" }],
		]) {
			const { live, view, rows } = frame(messages);
			assert.equal(live.id, before.live.id);
			assert.equal(rows.find((row) => row.kind === "runtime-tool").stopped, false);
			assert.equal(rows.find((row) => row.kind === "live-answer").messageId, assistant.id);
			assert.equal(view.liveExecution, before.view.liveExecution);
			assert.ok(view.liveExecution);
			assert.equal(rows.filter((row) => row.kind === "message").length, messages.length - 2);
		}
	});
	test(`${behavior} consumed or started from idle still gets its own reply`, () => {
		for (const meta of [{ ...queued.meta, persistedTimestamp: 100 }, { ...queued.meta, entryId: "saved" }, { streamingBehavior: behavior }]) {
			const { live } = frame([user, assistant, tool, { ...queued, meta }]);
			assert.equal(live.id, "pending-assistant:join");
		}
	});
}

test("replayed and incremental projections agree across interleaved tools and same-text prompts", () => {
	const { createHistoryProjector } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
	let checked = 0;
	for (const showThinking of [false, true]) {
		for (let pattern = 0; pattern < 81; pattern++) {
			const incremental = createHistoryProjector();
			const messages = [user, assistant];
			let tools = 0;
			for (let i = 0; i < 4; i++) {
				const kind = Math.floor(pattern / 3 ** i) % 3;
				if (kind === 0) {
					tools++;
					messages.push({ ...tool, id: "call-" + i });
				} else {
					messages.push(message("request-" + i, "user", { text: "继续", meta: { queuedDuringRun: true, streamingBehavior: kind === 1 ? "steer" : "followUp" } }));
				}
				const runs = groupToolMessages(messages, { agentBusy: true });
				for (const active of [true, false]) {
					const full = projectStoredHistory(runs, showThinking, assistant.id, active);
					const cached = incremental(runs, showThinking, assistant.id, active);
					assert.equal(cached.liveExecution, full.liveExecution);
					assert.equal(cached.autoGroup, full.autoGroup);
					for (const m of messages) assert.equal(cached.byMessage.get(m.id), full.byMessage.get(m.id));
					const rows = [...full.material.values()];
					assert.equal(rows.filter((row) => row.kind === "live-answer").length, Number(active));
					assert.equal(rows.filter((row) => row.kind === "runtime-tool" && !row.stopped).length, tools);
					assert.equal(rows.filter((row) => row.kind === "message").length, i + 2 - tools);
					checked++;
				}
			}
			const stopped = projectStoredHistory(groupToolMessages(messages), showThinking);
			assert.equal(stopped.liveExecution, undefined);
			assert.equal(
				[...stopped.material.values()].some((row) => row.kind === "live-answer" || (row.kind === "runtime-tool" && !row.stopped)),
				false,
			);
		}
	}
	assert.equal(checked, 1296);
});
