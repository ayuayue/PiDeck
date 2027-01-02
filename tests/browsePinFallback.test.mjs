import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildTimelineRowLayout, findTimelineOverlapAnchor, planTimelineLayoutCommit } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
const layout = (items) => buildTimelineRowLayout(items, () => undefined);
const row = (id, estimatedHeight) => ({ id, estimatedHeight });

test("a genuine disclosure collapse prefers its containing row over an unrelated overlap", () => {
	const before = layout([row("parent", 100), row("child", 70), row("successor", 300)]);
	const after = layout([row("parent", 100), row("successor", 300)]);
	assert.equal(findTimelineOverlapAnchor(before, after, 145, 90)?.rowId, "successor");
	const paint = planTimelineLayoutCommit(after, { rowId: "child", offsetPx: 45 }, 90, 0, (id) => (id === "child" ? "parent" : undefined));
	assert.equal(paint.kind, "collapsed-anchor");
	assert.equal(paint.rowId, "parent");
	assert.equal(paint.scrollTop, 0);
});

test("an evicted row without overlap is missing, even if an unrelated page has similar heights", () => {
	const before = layout([row("old", 100), row("other", 300)]);
	const after = layout([row("new", 100), row("page", 300)]);
	assert.equal(findTimelineOverlapAnchor(before, after, 16, 70), undefined);
	const paint = planTimelineLayoutCommit(after, { rowId: "old", offsetPx: 16 }, 70);
	assert.equal(paint.kind, "missing-anchor");
	assert.equal(paint.rowId, "old");
});
