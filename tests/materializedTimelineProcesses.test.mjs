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

test("the IPC handler and mounted demand queue recover a stale child page on retry", async () => {
	const { createTimelineProcessIndex } = loadTsCommonJs("src/main/sessions/timelineProcessIndex.ts");
	const { TimelineNodeDemand } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineNodeDemand.ts");
	const { createStoredToolRows, emptyStoredToolRows, applyStoredToolRead, retryStoredToolRead, planStoredToolDemand } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredToolRows.ts");
	const handlers = new Map();
	const { registerSessionTimelineNodeIpc } = loadTsCommonJs("src/main/ipc/sessionTimelineNodeIpc.ts", { stubs: { electron: { ipcMain: { handle: (k, v) => handlers.set(k, v) } } } });
	const entry = { id: "session", projectId: "project", backend: "acp", acpSessionId: "acp" };
	let revision = "v1";
	registerSessionTimelineNodeIpc({ sessionCatalog: { get: () => entry } }, assert.fail, async () => createTimelineProcessIndex([{ groupId: "g", replyId: "r", revision, order: 0, tools: [{ entryId: "t1", toolName: "read" }] }]));
	const handler = handlers.get("sessions:catalog-read-timeline-node");
	let state = emptyStoredToolRows();
	const calls = [];
	let receive;
	const queue = new TimelineNodeDemand(
		async (request) => {
			calls.push(request.revision ?? request.kind);
			return handler({}, "session", request);
		},
		(result) => receive(result),
	);
	const mounted = () => {
		const rows = createStoredToolRows(state, new Map([["root", "r"]]));
		const first = rows.children("root")[0];
		const slot = rows.children(first.id)[0] ?? first;
		return { key: rows.resourceKey(slot.id), requests: planStoredToolDemand(rows, state, [slot], 1, 10000).requests };
	};
	const load = async () => {
		const { requests } = mounted();
		assert.equal(requests.length, 1);
		const response = new Promise((resolve) => {
			receive = resolve;
		});
		queue.sync(requests);
		const result = await response;
		assert.equal(result.kind, "reply");
		state = applyStoredToolRead(state, result);
	};
	await load();
	revision = "v2";
	await load();
	const failed = mounted();
	assert.equal(failed.requests.length, 0);
	queue.sync(failed.requests);
	state = retryStoredToolRead(state, failed.key);
	await load();
	await load();
	assert.deepEqual(calls, ["groups", "v1", "groups", "v2"]);
	assert.equal(state.groups.get("r")[0].slots.get(0).entryId, "t1");
});

test("retry refreshes a stale revision while transient errors retain the same page and siblings", () => {
	const { createTimelineProcessIndex } = loadTsCommonJs("src/main/sessions/timelineProcessIndex.ts");
	const { createStoredToolRows, emptyStoredToolRows, applyStoredToolRead, retryStoredToolRead } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredToolRows.ts");
	const source = (revision) => createTimelineProcessIndex(["g", "peer"].map((groupId, order) => ({ groupId, replyId: "r", revision: order ? "stable" : revision, order, tools: [{ entryId: groupId + "-1", toolName: "read" }] })));
	const replies = new Map([["parent", "r"]]);
	const old = source("v1");
	const next = source("v2");
	const groups = { kind: "groups", replyId: "r" };
	const reply = (state, request, value) => applyStoredToolRead(state, { kind: "reply", request, value: { kind: request.kind, value } });
	const initial = reply(emptyStoredToolRows(), groups, old.groupsForReply("r"));
	const child = (state, index = 0) => {
		const rows = createStoredToolRows(state, replies);
		const group = rows.children("parent")[index];
		const slot = rows.children(group.id)[0];
		return { request: rows.request(slot.id), key: rows.resourceKey(slot.id) };
	};
	const peer = child(initial, 1).request;
	const state = reply(initial, peer, old.children(peer, 0, 1));
	const { request, key } = child(state);
	const transient = applyStoredToolRead(state, { kind: "error", request, error: new Error("timeout") });
	assert.deepEqual(child(retryStoredToolRead(transient, key)).request, request);
	const stale = reply(state, request, next.children(request, 0, 1));
	assert.equal(child(stale).request, undefined);
	const retry = retryStoredToolRead(stale, key);
	assert.deepEqual({ ...child(retry).request }, groups);
	const refreshed = reply(retry, groups, next.groupsForReply("r"));
	assert.equal(refreshed.groups.get("r")[1], state.groups.get("r")[1]);
	const current = child(refreshed).request;
	assert.equal(current.revision, "v2");
	assert.equal(next.children(current, 0, 1).status, "ok");
	assert.equal(reply(refreshed, request, old.children(request, 0, 1)), refreshed);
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
	assert.equal(view.content(slot.id).limit, true);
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
	assert.equal(next.content(other.id).limit, false);
	assert.equal(next.content(slot.id).limit, false);
	const recovered = applyStoredToolRead(retry, { kind: "ok", request, value: { kind: "groups", value: [] } });
	assert.equal(createStoredToolRows(recovered, replies).children("first").length, 0);
});

test("address limits keep paging guidance without a retry button; read failures remain retryable", () => {
	const { StoredNode } = loadTsCommonJs("src/renderer/src/components/session/timeline/StoredToolTimeline.tsx", {
		rewriteSource: (source) => source.replace("function StoredNode(", "export function StoredNode("),
		stubs: {
			"../../../atoms/session-timeline-atoms": {},
			"./useReadingState": {},
			"../ToolCallComponents": {},
			"../TimelineFormat": {},
			"../LinkedSessionToolCard": {},
			"../turn/ProcessGroupHead": {},
			"./timelineDemandContext": {},
			"../../../desktopApi": {},
			"../../../i18n": { t: (key) => key },
			"./FlatTimelineTree": {},
			"./useStoredTimelineTools": {},
		},
	});
	let retries = 0;
	for (const kind of ["groups-loading", "children-loading", "header"]) {
		const render = (failed, limit) => StoredNode({ content: { kind, failed, limit }, onRetry: () => retries++ }).props.children;
		const [hint, action] = render(true, true);
		assert.equal(hint, "timeline.remoteJumpLimit");
		assert.ok(!action);
		assert.ok(!render(false, false)[1]);
		const [error, button] = render(true, false);
		assert.equal(error, "timeline.loadFailed");
		assert.equal(button.type, "button");
		assert.equal(button.props.children, "common.retry");
		button.props.onClick();
	}
	assert.equal(retries, 3);
});

test("stored group children can be requested before the reply without projecting siblings", () => {
	const { createStoredToolRows, emptyStoredToolRows } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredToolRows.ts");
	const branch = (id) => ({ group: { groupId: id, revision: "v1", order: 0, childCount: 1 }, slots: new Map() });
	const peer = branch("peer");
	Object.defineProperty(peer, "slots", { get: () => assert.fail("eager sibling projection") });
	const view = createStoredToolRows({ ...emptyStoredToolRows(), groups: new Map([["r", [branch("g"), peer]]]) }, new Map([["root", "r"]]));
	const first = view.children("process-group:g");
	const [head] = view.children("root");
	assert.equal(view.children(head.id).length, 1);
	assert.equal(first, view.children(head.id));
	assert.equal(view.request(first[0].id).groupId, "g");
	assert.equal(view.parentOf(head.id), "root");
	assert.equal(view.parentOf(first[0].id), head.id);
});
for (const issue of ["identity", "range"])
	test(issue + " conflict invalidates only its page until explicit refresh", () => {
		const { createStoredToolRows, emptyStoredToolRows, applyStoredToolRead, retryStoredToolRead } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredToolRows.ts");
		const replies = new Map([["parent", "r"]]);
		const heads = ["g", "peer"].map((groupId, order) => ({ groupId, replyId: "r", revision: "v1", order, childCount: 2 }));
		const reply = (state, request, value) => applyStoredToolRead(state, { kind: "reply", request, value: { kind: request.kind, value } });
		const groups = { kind: "groups", replyId: "r" };
		const view = (state) => {
			const rows = createStoredToolRows(state, replies);
			rows.children("parent");
			return rows;
		};
		const slot = (rows, g) => rows.children("process-group:" + g).at(-1).id;
		const initial = reply(emptyStoredToolRows(), groups, heads);
		const load = (state, g, ids, total = 2) => {
			const rows = view(state);
			return reply(state, rows.request(slot(rows, g)), { status: "ok", value: { groupId: g, revision: "v1", total, start: 0, slots: ids.map((entryId, order) => ({ entryId, order })) } });
		};
		const state = load(initial, "peer", ["p1", "p2"]);
		const original = view(state),
			id = slot(original, "g"),
			key = original.resourceKey(id);
		const conflict = () => load(state, "g", ["dup", "dup"], issue === "range" ? 1 : 2);
		const failed = conflict();
		const broken = view(failed);
		const recovery = slot(broken, "g");
		assert.equal(failed.groups.get("r")[0].slots, state.groups.get("r")[0].slots);
		assert.equal(broken.resourceKey(recovery), key);
		assert.equal(broken.content(recovery).failed, true);
		assert.equal(broken.request(recovery), undefined);
		const retry = retryStoredToolRead(failed, key);
		const next = view(retry);
		assert.deepEqual({ ...next.request(slot(next, "g")) }, groups);
		const refreshed = reply(retry, groups, heads);
		assert.equal(refreshed.groups.get("r")[1], state.groups.get("r")[1]);
		const recovered = load(refreshed, "g", ["one", "two"]);
		assert.equal(view(recovered).children("process-group:g").length, 2);
		assert.equal(recovered.groups.get("r")[1], state.groups.get("r")[1]);
		const sentinel = new Error("unexpected decoder failure");
		assert.throws(
			() =>
				reply(state, original.request(id), {
					status: "ok",
					value: {
						groupId: "g",
						revision: "v1",
						total: 2,
						start: 0,
						get slots() {
							throw sentinel;
						},
					},
				}),
			(err) => err === sentinel,
		);
	});

test("overlapping pages retain valid rows and a mounted recovery action across refresh", () => {
	const { createStoredToolRows, emptyStoredToolRows, applyStoredToolRead, retryStoredToolRead, retainStoredToolPayloads } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredToolRows.ts");
	const replies = new Map([["parent", "r"]]);
	const heads = ["g", "peer"].map((groupId, order) => ({ groupId, replyId: "r", revision: "v1", order, childCount: 2 }));
	const reply = (state, request, value) => applyStoredToolRead(state, { kind: "reply", request, value: { kind: request.kind, value } });
	const groups = { kind: "groups", replyId: "r" };
	const view = (state) => createStoredToolRows(state, replies);
	const group = "process-group:g";
	const initial = reply(emptyStoredToolRows(), groups, heads);
	const rows = view(initial);
	const gap = rows.children(group)[0].id;
	const request = rows.request(gap),
		key = rows.resourceKey(gap);
	const page = (state, ids) => reply(state, request, { status: "ok", value: { groupId: "g", revision: "v1", total: 2, start: 0, slots: ids.map((entryId, order) => ({ entryId, order })) } });
	const full = page(initial, ["one", "two"]);
	const conflict = page(full, ["other"]);
	const retained = retainStoredToolPayloads(conflict, new Set(), new Set(["r"]));
	const marked = view(retained),
		children = marked.children(group);
	assert.deepEqual(
		Array.from(children.slice(1), (r) => r.id),
		["tool:one", "tool:two"],
	);
	assert.equal(marked.resourceKey(children[0].id), key);
	assert.equal(marked.content(children[0].id).failed, true);
	assert.equal(marked.request(children[0].id), undefined);
	assert.equal(page(retained, ["other"]), retained);
	const retry = retryStoredToolRead(retained, key);
	assert.equal(page(retry, ["other"]), retry);
	const refreshing = view(retry);
	assert.deepEqual({ ...refreshing.request(refreshing.children(group)[0].id) }, groups);
	const ready = reply(retry, groups, heads);
	assert.equal(ready.groups.get("r")[1], full.groups.get("r")[1]);
	assert.equal(page(ready, ["one", "two"]).groups.get("r")[0].slots.size, 2);
	assert.equal(retainStoredToolPayloads(conflict, new Set(), new Set()).failures.size, 0);
});
