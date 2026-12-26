import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { applyStoredToolRead, createStoredToolRows, createStoredToolStructure, emptyStoredToolRows, retainStoredToolPayloads } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredToolRows.ts");
const { projectTimelineRows } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");
const root = { id: "process", parentId: null, kind: "header", order: 0, expandable: true };
const replies = new Map([[root.id, "reply"]]);
const groupRef = { groupId: "g", revision: "1" };
const tool = { entryId: "entry-a", order: 7 };
const loaded = (request, value) => ({ kind: "reply", request, value });
const ok = (kind, value) => ({ kind, value: { status: "ok", value } });

test("payload churn keeps the same cursor projection, but a changed revision invalidates it", () => {
	const loadGroups = (revision) => loaded({ kind: "groups", replyId: "reply" }, { kind: "groups", value: [{ ...groupRef, revision, replyId: "reply", order: 1, childCount: 1 }] });
	let state = applyStoredToolRead(emptyStoredToolRows(), loadGroups("1"));
	state = applyStoredToolRead(state, loaded({ kind: "children", ...groupRef, start: 0, count: 1 }, ok("children", { ...groupRef, start: 0, total: 1, slots: [tool] })));
	const tree = createStoredToolStructure(state.groups, replies);
	const group = tree.children(root.id)[0].id;
	const slots = tree.children(group);
	const id = slots[0].id;
	const cold = tree.withPayloads(state);
	const request = cold.request(id);
	state = applyStoredToolRead(state, loaded(request, ok("tool-header", { ...tool, toolName: "read" })));
	const warm = tree.withPayloads(state);
	assert.equal(warm.children(group), slots);
	assert.equal(warm.content(id).header.toolName, "read");
	assert.equal(cold.content(id).header, undefined);
	assert.equal(warm.request(id), undefined);
	const evicted = tree.withPayloads(retainStoredToolPayloads(state, new Set()));
	assert.equal(evicted.children(group), slots);
	assert.equal(evicted.request(id), request);
	assert.throws(() => tree.withPayloads(applyStoredToolRead(state, loadGroups("2"))), /Mismatched timeline structure/);
});

function project(state, open) {
	const stored = createStoredToolRows(state, replies);
	const tree = { children: (id) => (id === null ? [root] : stored.children(id)) };
	return { stored, rows: Array.from(projectTimelineRows(tree, new Set(open))) };
}

test("stored tools load a continuation, then a mounted title and finally a visible open body", () => {
	let state = emptyStoredToolRows();
	let current = project(state, []);
	assert.deepEqual(
		current.rows.map(({ id }) => id),
		[root.id],
	);
	assert.equal(current.stored.request("process/groups-loading"), undefined);
	current = project(state, [root.id]);
	const processLoad = current.stored.request(current.rows[1].id);
	assert.deepEqual(structuredClone(processLoad), { kind: "groups", replyId: "reply" });
	state = applyStoredToolRead(state, loaded(processLoad, { kind: "groups", value: [{ ...groupRef, order: 4, replyId: "reply", childCount: 1 }] }));
	current = project(state, [root.id]);
	const groupRow = current.rows[1].id;
	assert.equal(current.rows.length, 2);
	current = project(state, [root.id, groupRow]);
	const pageLoad = current.stored.request(current.rows[2].id);
	assert.deepEqual(structuredClone(pageLoad), { kind: "children", ...groupRef, start: 0, count: 1 });
	state = applyStoredToolRead(state, loaded(pageLoad, ok("children", { ...groupRef, start: 0, total: 1, slots: [tool] })));
	current = project(state, [root.id, groupRow]);
	const toolRow = current.rows[2].id;
	const headerLoad = current.stored.request(toolRow);
	assert.equal(headerLoad.kind, "tool-header");
	assert.equal(current.rows.length, 3);
	assert.equal(current.stored.request("tool-body:entry-a"), undefined);
	state = applyStoredToolRead(state, loaded(headerLoad, ok("tool-header", { ...tool, toolName: "read" })));
	current = project(state, [root.id, groupRow, toolRow]);
	assert.equal(current.stored.request(toolRow), undefined);
	assert.equal(current.stored.content(toolRow).header.toolName, "read");
	const bodyRow = current.rows[3].id;
	const bodyLoad = current.stored.request(bodyRow);
	state = applyStoredToolRead(state, loaded(bodyLoad, ok("tool-body", { text: "result" })));
	current = project(state, [root.id, groupRow, toolRow]);
	assert.equal(current.stored.content(bodyRow).text, "result");
	current = project(state, [groupRow, toolRow]);
	assert.equal(current.rows.length, 1);
	assert.equal(current.stored.content(bodyRow), undefined);
});

test("companion boundaries share fixed child metadata pages", () => {
	const state = applyStoredToolRead(emptyStoredToolRows(), loaded({ kind: "groups", replyId: "reply" }, { kind: "groups", value: [{ ...groupRef, replyId: "reply", order: 2, childCount: 79 }] }));
	const id = "process-group:g";
	const companions = new Map([[id, [3, 20, 58].map((beforeTool) => ({ beforeTool, row: { id: "step:" + beforeTool, parentId: id, kind: "body", order: beforeTool } }))]]);
	const stored = createStoredToolRows(state, replies, companions);
	stored.children(root.id);
	const requests = stored.children(id).flatMap((row) => {
		const request = stored.request(row.id);
		return request?.kind === "children" ? [[request.start, request.count]] : [];
	});
	assert.deepEqual(structuredClone(requests), [
		[0, 48],
		[0, 48],
		[0, 48],
		[48, 31],
	]);
});

test("offscreen tool headers and outputs are evicted without dropping the index", () => {
	const initial = emptyStoredToolRows();
	const state = {
		...initial,
		headers: new Map([
			["header-a", {}],
			["header-b", {}],
		]),
		bodies: new Map([["body-a", "output"]]),
	};
	const next = retainStoredToolPayloads(state, new Set(["header-a"]));
	assert.equal(next.groups, state.groups);
	assert.deepEqual(Array.from(next.headers.keys()), ["header-a"]);
	assert.equal(next.bodies.size, 0);
	assert.equal(retainStoredToolPayloads(next, new Set(["header-a"])), next);
});

test("retention retires departed reply indexes but keeps offscreen slots of a loaded reply", () => {
	const kept = [{ group: { ...groupRef, replyId: "kept" } }];
	const state = {
		...emptyStoredToolRows(),
		groups: new Map([
			["kept", kept],
			["gone", []],
		]),
	};
	const next = retainStoredToolPayloads(state, new Set(), new Set(["kept"]));
	assert.equal(next.groups.size, 1);
	assert.equal(next.groups.get("kept"), kept);
	assert.equal(retainStoredToolPayloads(next, new Set(), new Set(["kept"])), next);
});

test("failed group and cursor reads stay quiet while mounted, then retry on remount", () => {
	const start = emptyStoredToolRows();
	const groups = { kind: "groups", replyId: "reply" };
	const indexed = applyStoredToolRead(start, loaded(groups, { kind: "groups", value: [{ ...groupRef, order: 1, replyId: "reply", childCount: 3 }] }));
	for (const state of [start, indexed]) {
		const open = [root.id, "process-group:g"];
		const { stored, rows } = project(state, open);
		const slot = rows.at(-1).id;
		const request = stored.request(slot);
		const key = stored.resourceKey(slot);
		assert.ok(key);
		const failed = applyStoredToolRead(state, { kind: "error", request, error: new Error("busy") });
		assert.equal(retainStoredToolPayloads(failed, new Set([key])), failed);
		assert.equal(project(failed, open).stored.request(slot), undefined);
		const retired = retainStoredToolPayloads(failed, new Set());
		assert.equal(retired.failures.size, 0);
		assert.deepEqual(project(retired, open).stored.request(slot), request);
	}
});

test("overscan cannot evict a visible body or refetch an oversized output on every paint", () => {
	const { planStoredToolDemand } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredToolRows.ts");
	const state = {
		...emptyStoredToolRows(),
		bodies: new Map([
			["focus", "x".repeat(300)],
			["old", "z".repeat(300)],
		]),
	};
	const rows = { resourceKey: (id) => id, request: (id) => (state.bodies.has(id) ? undefined : { kind: id === "near" ? "tool-header" : "tool-body", entryId: id }) };
	const plan = () =>
		planStoredToolDemand(
			rows,
			state,
			["focus", "near", "old"].map((id) => ({ id })),
			1,
			512,
		);
	const first = plan();
	assert.equal(first.keep.has("focus"), true);
	assert.equal(first.keep.has("old"), false);
	state.bodies.delete("old");
	assert.deepEqual(
		Array.from(plan().requests, (x) => x.entryId),
		["near"],
	);
});
