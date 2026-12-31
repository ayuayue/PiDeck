import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { projectTimelineRows, setTimelineNodeExpanded } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");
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
