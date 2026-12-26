import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { expandTimelineAncestors, selectTimelineRowsForExport } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineTreeNavigation.ts");

const { mergeTimelineSiblingSlots, projectTimelineRows, readTimelineRowWindow, setTimelineNodeExpanded, captureTimelineReadingAnchor, rebaseTimelineReadingAnchor } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");
const header = (id, parentId, order, expandable = true) => ({ id, parentId, order, kind: "header", expandable });
const body = (id, parentId, order) => ({ id, parentId, order, kind: "body" });
const slot = (id, parentId, order) => ({ id, parentId, order, kind: "continuation" });
const read = (id, part = "header") => ({ id, part });

function fixture(children = []) {
	const calls = [];
	const tree = new Map([
		[null, [header("turn", null, 1)]],
		["turn", [body("question", "turn", 0), header("process", "turn", 1), body("answer", "turn", 2)]],
		["process", [header("group", "process", 0), header("other-group", "process", 1)]],
		["group", children],
		["tool-a", [body("result-a", "tool-a", 0), header("details", "tool-a", 1)]],
		["details", [body("artifact", "details", 0)]],
	]);
	return {
		calls,
		tree: {
			children(key) {
				calls.push(key);
				return tree.get(key) ?? [];
			},
		},
	};
}

test("one flat projection keeps heading identities stable and never visits a folded branch", () => {
	const { tree, calls } = fixture([header("tool-a", "group", 0)]);
	const saved = new Set(["turn", "group", "tool-a", "details"]);
	const project = () => projectTimelineRows(tree, saved);
	const before = project();
	assert.deepEqual(calls, [null, "turn"]);
	assert.deepEqual(
		Array.from(before, (n) => n.id),
		["turn", "question", "process", "answer"],
	);
	assert.deepEqual(structuredClone(readTimelineRowWindow(before, 2, 3)), [read("process")]);

	calls.length = 0;
	saved.add("process");
	const after = project();
	assert.deepEqual(calls, [null, "turn", "process", "group", "tool-a", "details"]);
	assert.deepEqual(
		Array.from(after, (n) => [n.id, n.depth]),
		[
			["turn", 0],
			["question", 1],
			["process", 1],
			["group", 2],
			["tool-a", 3],
			["result-a", 4],
			["details", 4],
			["artifact", 5],
			["other-group", 2],
			["answer", 1],
		],
	);
	assert.deepEqual(structuredClone(readTimelineRowWindow(after, 6, 8)), [read("details"), read("artifact", "body")]);
	assert.equal(after[2].id, before[2].id);
	assert.equal(after.at(-1).id, before.at(-1).id);
});

test("opening a group doesn't fetch a folded tool body or the deeper branch", () => {
	const { tree, calls } = fixture([header("tool-a", "group", 0), header("tool-b", "group", 1), slot("group/next", "group", 2)]);
	const rows = projectTimelineRows(tree, new Set(["turn", "process", "group", "details"]));
	assert.deepEqual(calls, [null, "turn", "process", "group"]);
	assert.deepEqual(structuredClone(readTimelineRowWindow(rows, 4, 6)), [read("tool-a"), read("tool-b")]);
	assert.deepEqual(structuredClone(readTimelineRowWindow(rows, 6, 7)), [read("group/next", "continuation")]);
	assert.equal(
		rows.some((row) => row.id === "result-a" || row.id === "artifact"),
		false,
	);
});

test("every cut inside one group gives the same order and stable IDs when paging either way", () => {
	const nodes = Array.from({ length: 99 }, (_, index) => header(`tool/${index}`, "group", index));
	const state = new Set(["turn", "process", "group"]);
	const expected = Array.from(projectTimelineRows(fixture(nodes).tree, state), (n) => n.id);
	for (let cut = 1; cut < nodes.length; cut++) {
		for (const [before, after] of [
			[nodes.slice(0, cut), nodes.slice(cut - 1)],
			[nodes.slice(cut), nodes.slice(0, cut + 1)],
		]) {
			const merged = mergeTimelineSiblingSlots(before, after);
			const actual = Array.from(projectTimelineRows(fixture(merged).tree, state), (n) => n.id);
			assert.deepEqual(actual, expected);
		}
	}
});

test("a conflicting identity or ordinal cannot silently replace a mounted row", () => {
	const entry = header("tool", "group", 3);
	assert.throws(() => mergeTimelineSiblingSlots([entry], [header("tool", "group", 4)]), /TIMELINE_ROW_WINDOW_IDENTITY_CONFLICT/);
	assert.throws(() => mergeTimelineSiblingSlots([entry], [header("other", "group", 3)]), /TIMELINE_ROW_WINDOW_IDENTITY_CONFLICT/);
	assert.throws(() => mergeTimelineSiblingSlots([entry], [header("tool", "other-group", 3)]), /TIMELINE_ROW_WINDOW_IDENTITY_CONFLICT/);
});

test("one branch replacement leaves neighbor rows intact and preserves hidden expansion state", () => {
	const { tree, calls } = fixture([header("tool-a", "group", 0)]);
	const expanded = new Set(["turn", "process", "group"]);
	const original = { expanded, rows: projectTimelineRows(tree, expanded) };
	calls.length = 0;
	const folded = setTimelineNodeExpanded(tree, original, "process", false);
	assert.deepEqual(calls, []);
	assert.ok(folded.expanded.has("group"));
	const remembered = setTimelineNodeExpanded(tree, folded, "tool-a", true);
	assert.deepEqual(calls, []);
	assert.equal(remembered.rows, folded.rows, "changing hidden expansion state does not affect visible rows");
	const reopened = setTimelineNodeExpanded(tree, remembered, "process", true);
	assert.deepEqual(calls, ["process", "group", "tool-a"]);
	assert.equal(reopened.rows[1], original.rows[1], "the preceding question keeps its row record");
	assert.equal(reopened.rows.at(-1), original.rows.at(-1), "the following answer keeps its row record");
	assert.ok(reopened.rows.some((row) => row.id === "result-a"));
});

test("anchor rebase preserves the already-consumed user movement, not the old scrollTop", () => {
	const priorViewport = 430;
	const wheelMovement = 73;
	const anchor = captureTimelineReadingAnchor("tool", 420, priorViewport + wheelMovement);
	const result = rebaseTimelineReadingAnchor(anchor, (id) => (id === "tool" ? 1035 : undefined), 3000);
	assert.equal(result.scrollTop - 1035, priorViewport + wheelMovement - 420);
	assert.equal(result.residual, 0);
	const clamped = rebaseTimelineReadingAnchor(anchor, () => 1035, 1080);
	assert.equal(clamped.scrollTop, 1080);
	assert.equal(clamped.residual, 38);
	assert.equal(
		rebaseTimelineReadingAnchor(anchor, () => undefined, 3000),
		undefined,
	);
});

test("navigation opens a known ancestry without reading siblings and export follows logical order", () => {
	const { tree, calls } = fixture([header("tool-a", "group", 0)]);
	const expanded = new Set(["turn"]);
	const state = { expanded, rows: projectTimelineRows(tree, expanded) };
	const ancestry = new Map([
		["turn", null],
		["process", "turn"],
		["group", "process"],
		["tool-a", "group"],
		["details", "tool-a"],
		["artifact", "details"],
	]);
	const locate = { parentOf: (id) => ancestry.get(id) };
	calls.length = 0;
	const destination = expandTimelineAncestors(tree, locate, state, "artifact");
	assert.equal(destination.kind, "ready");
	assert.deepEqual(calls, ["process", "group", "tool-a", "details"]);
	assert.equal(destination.state.expanded.has("other-group"), false);
	assert.equal(destination.state.rows[1], state.rows[1]);
	const selection = selectTimelineRowsForExport(destination.state.rows, new Set(["answer", "artifact", "absent"]));
	assert.deepEqual(
		Array.from(selection.rows, (row) => row.id),
		["artifact", "answer"],
	);
	assert.deepEqual(Array.from(selection.unresolved), ["absent"]);
	const notLoaded = expandTimelineAncestors(tree, locate, state, "absent");
	assert.equal(notLoaded.kind, "needs-page");
	assert.equal(notLoaded.state, state);
	const cycle = { parentOf: (id) => (id === "x" ? "y" : "x") };
	assert.throws(() => expandTimelineAncestors(tree, cycle, state, "x"), /PARENT_CYCLE/);
});
