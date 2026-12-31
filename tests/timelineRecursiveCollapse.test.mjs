import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { projectTimelineRows, restoreProcessReading, setTimelineNodeExpanded } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");

test("reopening a stored group after runtime attachment follows the original member, never a sibling", () => {
	const reading = { rowId: "tool", offsetPx: 14 };
	const readings = new Map([["stored", reading]]);
	const parentOf = (id) => (id === "tool" ? "runtime" : undefined);
	assert.equal(restoreProcessReading(readings, "sibling", parentOf), false);
	assert.equal(readings.has("stored"), true);
	assert.equal(restoreProcessReading(readings, "runtime", parentOf), true);
	assert.deepEqual([...readings], [["runtime", reading]]);
	assert.equal(
		restoreProcessReading(readings, "runtime", () => undefined),
		true,
	);
});

test("a stale direct key does not mask a surviving member after regrouping", () => {
	const valid = { rowId: "row50", offsetPx: 4 };
	const readings = new Map([
		["current", { rowId: "gone", offsetPx: 2 }],
		["previous", valid],
	]);
	assert.equal(
		restoreProcessReading(readings, "current", (id) => (id === "row50" ? "current" : null)),
		true,
	);
	assert.equal(readings.get("current"), valid);
});

test("an absent member cannot move a saved position to another group", () => {
	const readings = new Map([["stored", { rowId: "missing", offsetPx: 7 }]]);
	assert.equal(
		restoreProcessReading(readings, "runtime", () => undefined),
		false,
	);
	assert.equal(readings.has("stored"), true);
});
const links = { root: null, group: "root", tool: "group", detail: "tool", nested: "detail", otherTool: "group", sibling: "root", siblingTool: "sibling", other: null, otherGroup: "other" };
const tree = {
	parentOf: (id) => links[id],
	children: (parent) =>
		Object.keys(links)
			.filter((id) => links[id] === parent)
			.map((id, order) => ({ id, parentId: parent, order, kind: "header", expandable: true })),
};
for (const [fold, expected] of [
	["root", ["other", "otherGroup"]],
	["group", ["root", "sibling", "siblingTool", "other", "otherGroup"]],
]) {
	test("recursive fold clears unmounted descendants and preserves peers at " + fold, () => {
		const expanded = new Set(Object.keys(links));
		const previous = { expanded, rows: projectTimelineRows(tree, expanded) };
		const closed = setTimelineNodeExpanded(tree, previous, fold, false);
		assert.deepEqual([...closed.expanded], expected);
		assert.equal(expanded.size, Object.keys(links).length);
		let next = closed;
		for (const id of ["root", "group", "tool", "detail"]) {
			if (next.expanded.has(id)) continue;
			const before = next.expanded.size;
			next = setTimelineNodeExpanded(tree, next, id, true);
			assert.equal(next.expanded.size, before + 1);
			assert.equal(next.expanded.has("nested"), false);
			assert.ok(next.expanded.has("otherGroup"));
		}
	});
}
