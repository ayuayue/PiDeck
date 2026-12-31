import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { indexMaterializedTimelineProcesses } = loadTsCommonJs("src/main/sessions/materializedTimelineProcesses.ts");
const { materializedTimelinePage } = loadTsCommonJs("src/main/sessions/materializedTimelinePage.ts");
const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts");
const { projectStoredHistory } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
const message = (id, role, fields = {}) => ({ id, role, text: id, timestamp: 1, ...fields });

const history = () => [message("user", "user"), message("tool-1", "tool", { meta: { toolName: "read", fullText: "long result" } }), message("tool-2", "tool", { meta: { toolName: "edit" } }), message("reply", "assistant", { stopReason: "stop" }), message("next", "user")];

test("an ACP page and the shared renderer refer to the same process and tool addresses", () => {
	const snapshot = history();
	const indexed = indexMaterializedTimelineProcesses(snapshot);
	const page = materializedTimelinePage(indexed.messages, undefined, 3);
	const projection = projectStoredHistory(groupToolMessages(page.messages), true);
	assert.deepEqual([...projection.replies.values()], ["tool-1"]);
	const [head] = indexed.index.groupsForReply("tool-1");
	assert.equal(head.childCount, 2);
	const children = indexed.index.children(head, 0, 1);
	assert.equal(children.value.slots[0].entryId, "tool-1");
	assert.equal(children.value.after, 1);
	const [leaf] = children.value.slots;
	assert.equal(indexed.index.toolHead({ ...head, entryId: leaf.entryId }).value.message.meta.fullText, "long result");
	assert.equal(snapshot[1].meta.entryId, undefined);
	assert.equal(snapshot[1].meta.historyReplyId, undefined);
});

test("DSH addressed pages use the indexed message IDs, not the host sequence as an array position", () => {
	const facts = [message("dsh:105", "user"), message("dsh:312", "tool", { meta: { toolName: "read" } }), message("dsh:721", "assistant", { stopReason: "stop" }), message("dsh:1035", "user")];
	const snapshot = indexMaterializedTimelineProcesses(facts);
	const page = materializedTimelinePage(snapshot.messages, undefined, 1, { beforeEntryId: "dsh:312", includeBeforeEntry: true });
	assert.ok(page.messages.some((item) => item.id === "dsh:312" && item.meta.historyReplyId === "dsh:312"));
	const [head] = snapshot.index.groupsForReply("dsh:312");
	assert.equal(snapshot.index.children(head, 0, 1).value.slots[0].entryId, "dsh:312");
});
test("intermediate answers and reasoning keep their position between indexed tools", () => {
	const facts = history();
	facts.splice(2, 0, message("note", "assistant", { thinking: "plan", stopReason: "toolUse" }));
	const { messages, index } = indexMaterializedTimelineProcesses(facts);
	const [head] = index.groupsForReply("tool-1");
	assert.equal(head?.childCount, 2);
	assert.equal(messages[2].meta.historyOrder.toolsBefore, 1);
	assert.equal(messages[3].meta.historyOrder.toolsBefore, 1);
	assert.equal(messages[4].meta.historyOrder.toolsBefore, 2);
	assert.equal(index.children(head, 1, 1).value.slots[0].entryId, "tool-2");
	const projection = projectStoredHistory(groupToolMessages(messages), true);
	assert.deepEqual([...projection.replies.values()], ["tool-1"]);
	assert.equal(projection.deferredReplies.size, 0);
	const rows = [...projection.material.values()];
	assert.deepEqual(
		Array.from(
			rows.filter((row) => row.kind === "runtime-tool"),
			(row) => row.message.id,
		),
		["tool-1", "tool-2"],
	);
	assert.equal(rows.filter((row) => row.kind === "runtime-group").length, 2);
	assert.ok(rows.some((row) => row.kind === "runtime-thinking"));
	const partial = projectStoredHistory(groupToolMessages(messages.filter((m) => m.id !== "tool-1")), true);
	assert.deepEqual([...partial.deferredReplies.values()], ["tool-1"]);
});

test("ambiguous, pending, and hidden-tool runs do not receive a claimed complete process address", () => {
	const sameId = history();
	sameId[2] = { ...sameId[2], id: "tool-1" };
	const pending = history();
	pending[3] = { ...pending[3], stopReason: "pending" };
	const nested = history();
	nested[2] = { ...nested[2], meta: { ptcNested: true } };
	for (const snapshot of [sameId, pending, nested]) {
		const { messages, index } = indexMaterializedTimelineProcesses(snapshot);
		assert.equal(messages[1].meta.historyReplyId, undefined);
		assert.equal(index.groupsForReply("tool-1").length, 0);
	}
});

test("re-reading unchanged archive values preserves the revision; edits cannot use an old tool header", () => {
	const [before] = indexMaterializedTimelineProcesses(history()).index.groupsForReply("tool-1");
	const [same] = indexMaterializedTimelineProcesses(history()).index.groupsForReply("tool-1");
	assert.equal(before.revision, same.revision);
	const modified = history();
	modified[1] = { ...modified[1], text: "changed" };
	const { index } = indexMaterializedTimelineProcesses(modified);
	assert.equal(index.toolHead({ ...before, entryId: "tool-1" }).status, "stale");
});

test("in-place updates invalidate addresses without rewriting the previous snapshot", () => {
	const source = history();
	const original = indexMaterializedTimelineProcesses(source);
	const [head] = original.index.groupsForReply("tool-1");
	source[1].meta.fullText = "edited result";
	const next = indexMaterializedTimelineProcesses(source);
	const ref = { ...head, entryId: "tool-1" };
	assert.equal(next.index.toolHead(ref).status, "stale");
	assert.equal(original.index.toolHead(ref).value.message.meta.fullText, "long result");
	source.splice(1, 2);
	assert.equal(indexMaterializedTimelineProcesses(source).index.groupsForReply("tool-1").length, 0);
});

test("a failed lookup stays mounted until explicit retry and keeps other process pages", () => {
	const { createStoredToolRows, emptyStoredToolRows, applyStoredToolRead, retryStoredToolRead } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredToolRows.ts");
	const replies = new Map([
		["first", "a"],
		["second", "b"],
	]);
	const state = emptyStoredToolRows();
	const rows = createStoredToolRows(state, replies);
	const [slot] = rows.children("first");
	const request = rows.request(slot.id);
	const failed = applyStoredToolRead(state, { kind: "error", request, error: new Error("DSH_TIMELINE_ADDRESS_WINDOW_LIMIT") });
	const view = createStoredToolRows(failed, replies);
	assert.equal(view.children("first")[0].id, slot.id);
	assert.equal(view.content(slot.id).failed, true);
	assert.equal(view.request(slot.id), undefined);
	const other = view.children("second")[0];
	const both = applyStoredToolRead(failed, { kind: "error", request: view.request(other.id), error: new Error("timeout") });
	const retry = retryStoredToolRead(both, view.resourceKey(slot.id));
	assert.equal(retry.groups, state.groups);
	assert.equal(retry.headers, state.headers);
	const next = createStoredToolRows(retry, replies);
	assert.equal(next.children("first")[0].id, slot.id);
	assert.deepEqual(next.request(slot.id), request);
	assert.equal(next.children("second")[0].id, other.id);
	assert.equal(next.content(other.id).failed, true);
	const recovered = applyStoredToolRead(retry, { kind: "ok", request, value: { kind: "groups", value: [] } });
	assert.equal(createStoredToolRows(recovered, replies).children("first").length, 0);
});
