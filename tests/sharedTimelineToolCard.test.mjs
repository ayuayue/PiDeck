import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const view = "src/renderer/src/components/session/timeline/";
const readerPath = "src/main/pi/sessionReader/sessionTimelineNodeReads.ts";
const call = { role: "assistant", content: [{ type: "toolCall", id: "call", name: "bash", arguments: { command: "pwd" } }] };
const result = { role: "toolResult", toolCallId: "call", toolName: "bash", isError: false, content: "output" };

function setup({ rich = false } = {}) {
	const assistant = { id: "call-entry", role: "assistant", assistantTopology: { calls: [{ id: "call" }] } };
	const tool = { id: "result-entry", role: "toolResult", toolName: "bash", plainToolCallId: rich ? undefined : "call" };
	const index = {
		activeMessageEntries: [assistant, tool],
		activeMessagePositionById: new Map([
			[assistant.id, 0],
			[tool.id, 1],
		]),
		contextEdits: {},
	};
	const groups = [{ groupId: "g", replyId: "r", finished: true, order: 0, tools: [{ entryId: tool.id, order: 1, toolName: tool.toolName }] }];
	const { SessionTimelineNodeReader, readTimelineProcessGroupHeads } = loadTsCommonJs(readerPath, {
		stubs: { "./sessionDisplayPaging": { indexHistoryProcessNodeHeaders: () => groups } },
	});
	const reads = [];
	let latest = index;
	const reader = new SessionTimelineNodeReader({
		getSessionDisplayIndex: async () => latest,
		readSessionFactLines: async (_path, [entry]) => {
			reads.push(entry.id);
			return [JSON.stringify({ id: entry.id, message: entry === assistant ? call : result })];
		},
		convertMessages: (_agentId, messages, ids) => {
			assert.deepEqual(Array.from(ids), [assistant.id, tool.id]);
			return [
				{
					id: tool.id,
					role: "tool",
					text: "bash",
					meta: { entryId: tool.id, args: messages[0].content[0].arguments, result: messages[1].content },
				},
			];
		},
	});
	const group = readTimelineProcessGroupHeads(index, "r")[0];
	return {
		reader,
		reads,
		stale: () => {
			latest = { ...index, activeMessageEntries: [assistant, { ...tool }] };
		},
		ref: { groupId: group.groupId, revision: group.revision, entryId: tool.id },
	};
}

test("indexed plain tool header projects the original call args without reading the result body", async () => {
	const { reader, reads, ref } = setup();
	const reply = await reader.readTimelineToolHeader("session", ref);
	assert.equal(reply.status, "ok");
	assert.equal(reply.value.message.meta.args.command, "pwd");
	assert.equal(reply.value.message.meta.timelineBodyDeferred, true);
	assert.deepEqual(reads, ["call-entry"]);
});

test("non-deferable and stale tool nodes preserve details or reject the outdated request", async () => {
	const { reader, reads, ref, stale } = setup({ rich: true });
	const reply = await reader.readTimelineToolHeader("session", ref);
	assert.equal(reply.status, "ok");
	assert.equal(reply.value.message.meta.result, "output");
	assert.equal(reply.value.message.meta.timelineBodyDeferred, undefined);
	assert.deepEqual(reads, ["result-entry", "call-entry"]);
	stale();
	assert.equal((await reader.readTimelineToolHeader("session", ref)).status, "stale");
	assert.equal(reads.length, 2);
});

test("history and live tools share ToolCard and stored tools have no standalone body row", () => {
	const history = readFileSync(view + "StoredToolTimeline.tsx", "utf8");
	const live = readFileSync(view + "SessionTimelineViewport.tsx", "utf8");
	const tree = readFileSync(view + "timelineStoredToolRows.ts", "utf8");
	assert.match(history, /<ToolCard\b[^>]*timelineReadRef=\{content\.readRef\}/);
	// Only the failed-load action owns a button. Tool payloads stay in the shared card.
	assert.match(history, /<button\b[^>]*onClick=\{onRetry\}/);
	assert.doesNotMatch(history.replace(/<button\b[^>]*onClick=\{onRetry\}[^>]*>/, ""), /<(?:pre|button)\b/);
	assert.match(live, /kind === "runtime-tool"[\s\S]*?<ToolCard\b/);
	assert.doesNotMatch(tree, /timelineToolBodySlot|kind: "body"/);
});
