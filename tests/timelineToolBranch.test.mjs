import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { createTimelineToolBranch, mergeTimelineToolPage, projectTimelineToolBranch, planTimelineToolRequests, timelineProcessGroupRowId, timelineToolBodySlot } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineToolBranch.ts");
const { projectTimelineRows, readTimelineRowWindow } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");
const { createHistoryProjector, projectStoredHistory, visibleHistoryPins } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");

const group = { groupId: "one", replyId: "r1", revision: "snap1", order: 11, childCount: 16 };
const page = (start, stop) => ({
	groupId: group.groupId,
	revision: group.revision,
	total: group.childCount,
	start,
	slots: Array.from({ length: stop - start }, (_, i) => ({ entryId: "entry-" + (start + i), order: 20 + (start + i) * 3 })),
});

test("a loaded final answer keeps its row identity when only that part of the source reply remains", () => {
	const meta = { historyReplyId: "reply", historyReplyFinished: true, historyReplyHasTools: true, historyGroupId: "group", historyOrder: { source: 3, group: 1, toolsBefore: 1, hasTools: true } };
	const message = { id: "answer", role: "assistant", text: "answer", meta: { ...meta, entryId: "answer-entry" } };
	const tool = { id: "tool", role: "tool", text: "", meta: { ...meta, entryId: "tool-entry", historyOrder: { ...meta.historyOrder, source: 2, toolsBefore: 0 } } };
	const run = { kind: "agent-run", id: "run", startedAt: 1, endedAt: 2 };
	const complete = projectStoredHistory(
		[
			{
				...run,
				items: [
					{ kind: "tool-group", id: "tools", messages: [tool] },
					{ kind: "message", message },
				],
			},
		],
		true,
	);
	const answerOnly = projectStoredHistory([{ ...run, items: [{ kind: "message", message }] }], true);
	const row = JSON.stringify(["answer", "answer"]);
	assert.equal(complete.byEntry.get("answer-entry"), row);
	assert.equal(answerOnly.byEntry.get("answer-entry"), row);
	assert.equal(answerOnly.replies.size, 1);
});

test("live updates reuse the completed prefix without retaining an obsolete tail", () => {
	const project = createHistoryProjector();
	const question = { kind: "message", message: { id: "ask", role: "user", text: "question" } };
	const live = (entry) => ({ kind: "agent-run", id: "live", items: [{ kind: "tool-group", id: "tools", messages: [{ id: entry, role: "tool", text: entry, meta: { entryId: entry } }] }] });
	const first = project([question, live("old")], true, "live");
	const latest = [question, live("new")];
	const second = project(latest, true, "live");
	const full = projectStoredHistory(latest, true, "live");
	assert.equal(second.tree.children(null)[0], first.tree.children(null)[0]);
	assert.equal(second.replies, first.replies);
	assert.deepEqual(second.tree.children(null), full.tree.children(null));
	assert.equal(second.byEntry.has("old"), false);
	assert.equal(first.byEntry.has("new"), false);
	assert.equal(second.byEntry.get("new"), "tool:new");
	assert.equal(second.tree.parentOf("tool:new"), full.tree.parentOf("tool:new"));
	assert.equal(second.sourceByRow.get("tool:new"), "new");
	assert.equal(second.entryByRow.get("tool:new"), "new");
	const edit = { ...question, message: { ...question.message, text: "changed" } };
	const changed = project([edit, latest[1]], true, "live");
	assert.equal(changed.material.get(changed.byEntry.get("ask")).item.message.text, "changed");
	assert.equal(project(latest, false).liveExecution, undefined);
});

test("fragments with a shared reply cannot split into two execution headers", () => {
	const meta = { historyReplyId: "reply", historyReplyFinished: true, historyReplyHasTools: true, historyGroupId: "g", historyOrder: { source: 2, group: 1, toolsBefore: 0, hasTools: true } };
	const run = (id) => ({ kind: "agent-run", id, items: [{ kind: "tool-group", id, messages: [{ id, role: "tool", text: "", meta: { ...meta, entryId: id } }] }] });
	const items = [run("one"), run("two")];
	const projected = createHistoryProjector()(items, true, "two");
	const reference = projectStoredHistory(items, true, "two");
	assert.deepEqual(projected.tree.children(null), reference.tree.children(null));
	assert.equal(projected.tree.children(null).filter((s) => s.id.includes("execution")).length, 1);
});

test("painted history pins tolerate a partially indexed group and preserve visual order", () => {
	const source = new Map([
		["question", "file-question"],
		["execution", "history-reply:r1"],
	]);
	const ids = ["question", "execution/groups-loading", 'tool-gap:["g1",2,7]', "process-group:g1", "tool-gap:invalid", "not-indexed-yet"];
	assert.deepEqual(Array.from(visibleHistoryPins(ids, source)), ["file-question", "history-reply:r1", "g1"]);
});

test("partial children converge from both directions without changing existing row IDs", () => {
	const empty = createTimelineToolBranch(group);
	const cuts = [
		[0, 6],
		[4, 10],
		[9, 16],
	];
	const combine = (pages) => pages.reduce((state, [start, end]) => mergeTimelineToolPage(state, page(start, end)), empty);
	const left = projectTimelineToolBranch(combine(cuts));
	const right = projectTimelineToolBranch(combine(cuts.toReversed()));
	assert.deepEqual(structuredClone(left.rows), structuredClone(right.rows));
	assert.deepEqual(
		Array.from(left.toolIds.values()),
		page(0, 16).slots.map((slot) => slot.entryId),
	);
	assert.equal(left.gaps.size, 0);
	const mid = combine([[4, 10]]);
	const partial = projectTimelineToolBranch(mid);
	assert.deepEqual(
		Array.from(partial.gaps.values(), (gap) => [gap.start, gap.end]),
		[
			[0, 4],
			[10, 16],
		],
	);
	assert.equal(partial.rows[1].id, left.rows[4].id);
	assert.equal(mergeTimelineToolPage(mid, page(5, 8)), mid);
	assert.equal(mergeTimelineToolPage(mid, { ...page(0, 3), revision: "older" }), mid);
	assert.throws(() => mergeTimelineToolPage(mid, { ...page(5, 6), slots: [{ entryId: "wrong", order: 21 }] }), /IDENTITY/);
});

test("thinking and intermediate text split only virtual gaps, not the indexed source group", () => {
	const parentId = timelineProcessGroupRowId(group.groupId);
	const companion = (id, beforeTool, order) => ({ beforeTool, row: { id, parentId, kind: "header", order, expandable: true } });
	const steps = [companion("interim", 12, 99), companion("thinking", 4, 52), companion("thinking-again", 4, 61)];
	const branch = createTimelineToolBranch(group);
	const initial = projectTimelineToolBranch(branch, steps);
	assert.deepEqual(
		[...initial.gaps.values()].map(({ start, end }) => [start, end]),
		[
			[0, 4],
			[4, 12],
			[12, 16],
		],
	);
	assert.deepEqual(structuredClone(initial.rows.filter((row) => row.kind !== "continuation").map((row) => row.id)), ["thinking", "thinking-again", "interim"]);
	const partial = projectTimelineToolBranch(mergeTimelineToolPage(branch, page(3, 6)), steps);
	assert.deepEqual(structuredClone(partial.rows.filter((row) => row.kind !== "continuation").map((row) => row.id)), ["tool:entry-3", "thinking", "thinking-again", "tool:entry-4", "tool:entry-5", "interim"]);
	assert.deepEqual(
		[...partial.gaps.values()].map(({ start, end }) => [start, end]),
		[
			[0, 3],
			[6, 12],
			[12, 16],
		],
	);
});

test("a partially loaded group schedules no hidden heading or body and remembers an open tool", () => {
	const parentId = timelineProcessGroupRowId(group.groupId);
	const branch = mergeTimelineToolPage(createTimelineToolBranch(group), page(4, 10));
	const accesses = [];
	const tree = {
		children(parent) {
			accesses.push(parent);
			if (parent === null) return [{ id: parentId, parentId: null, order: 0, kind: "header", expandable: true }];
			if (parent === parentId) return projectTimelineToolBranch(branch).rows;
			if (parent === "tool:entry-5") return [timelineToolBodySlot("entry-5")];
			assert.fail("unexpected child visit " + parent);
		},
	};
	const expanded = new Set(["tool:entry-5"]);
	assert.deepEqual(structuredClone(readTimelineRowWindow(projectTimelineRows(tree, expanded), 0, 8)), [{ id: parentId, part: "header" }]);
	assert.deepEqual(accesses, [null]);
	expanded.add(parentId);
	const rows = projectTimelineRows(tree, expanded);
	assert.deepEqual(accesses, [null, null, parentId, "tool:entry-5"]);
	assert.deepEqual(structuredClone(readTimelineRowWindow(rows, 3, 5)), [
		{ id: "tool:entry-5", part: "header" },
		{ id: "tool-body:entry-5", part: "body" },
	]);
});

test("only mounted continuation, header and open body rows initiate requests", () => {
	const parent = timelineProcessGroupRowId(group.groupId);
	const branch = mergeTimelineToolPage(createTimelineToolBranch(group), page(4, 10));
	const projection = projectTimelineToolBranch(branch);
	const mounted = [projection.rows[0], projection.rows[1], timelineToolBodySlot("entry-4")];
	assert.deepEqual(structuredClone(planTimelineToolRequests(branch, projection, mounted, new Set(["tool:entry-4"]))), []);
	assert.deepEqual(structuredClone(planTimelineToolRequests(branch, projection, mounted, new Set([parent]), 2)), [
		{ kind: "children", groupId: "one", revision: "snap1", start: 0, count: 2 },
		{ kind: "tool-header", groupId: "one", revision: "snap1", entryId: "entry-4" },
	]);
	assert.deepEqual(structuredClone(planTimelineToolRequests(branch, projection, mounted, new Set([parent, "tool:entry-4", "tool:entry-8"]), 2, true)), [
		{ kind: "children", groupId: "one", revision: "snap1", start: 2, count: 2 },
		{ kind: "tool-header", groupId: "one", revision: "snap1", entryId: "entry-4" },
		{ kind: "tool-body", groupId: "one", revision: "snap1", entryId: "entry-4" },
	]);
});
