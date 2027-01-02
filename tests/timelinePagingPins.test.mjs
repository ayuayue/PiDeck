import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildTimelineRowLayout, findTimelineOverlapAnchor, planTimelineLayoutCommit, readTimelineLayoutAnchor } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
const layout = (...rows) =>
	buildTimelineRowLayout(
		rows.map(([id, estimatedHeight]) => ({ id, estimatedHeight })),
		() => undefined,
	);

test("an older page inserts height above the reader without moving the surviving row on screen", () => {
	const before = layout(["read", 180], ["tail", 200]);
	const after = layout(["older", 212], ["read", 180], ["tail", 200]);
	const anchor = readTimelineLayoutAnchor(before, 65);
	const paint = planTimelineLayoutCommit(after, anchor, 110);
	assert.equal(paint.kind, "anchored");
	assert.equal(paint.scrollTop, 277);
	assert.equal(paint.layout.topOf("read") - paint.scrollTop, -65);
	assert.equal(paint.layout.rowAt(paint.range.start), "read");
});

test("eviction rebases against a visible surviving successor, never an overscanned row", () => {
	const before = layout(["clipped-reply", 200], ["next", 100], ["tail", 220]);
	const after = layout(["prefix", 108], ["next", 100], ["tail", 220]);
	const overlap = findTimelineOverlapAnchor(before, after, 156, 110);
	assert.deepEqual({ ...overlap }, { rowId: "next", offsetPx: -44 });
	const paint = planTimelineLayoutCommit(after, overlap, 110);
	assert.equal(paint.scrollTop, 64);
	assert.equal(paint.layout.topOf("next") - paint.scrollTop, 44);
	assert.equal(findTimelineOverlapAnchor(before, after, 156, 40), undefined, "next is not visible");
	assert.equal(findTimelineOverlapAnchor(before, layout(["disjoint", 500]), 156, 110), undefined);
});

test("a short newer page preserves a reachable position using only layout-owned trailing space", () => {
	const before = layout(["read", 450], ["tail", 200]);
	const next = layout(["read", 450]);
	const anchor = readTimelineLayoutAnchor(before, 420);
	const painted = planTimelineLayoutCommit(next, anchor, 110, 0, undefined, true);
	assert.equal(painted.kind, "anchored");
	assert.equal(painted.scrollTop, 420);
	assert.equal(painted.trailingSpacePx, 80);
	assert.equal(painted.residual, 0);
	const complete = planTimelineLayoutCommit(next, anchor, 110, 0, undefined, false);
	assert.equal(complete.scrollTop, 340);
	assert.equal(complete.residual, 80);
});

test("a late page uses the reader's current offset after a direction reversal", () => {
	const before = layout(["previous", 100], ["reading", 200], ["tail", 120]);
	const after = layout(["inserted", 100], ["previous", 100], ["reading", 200], ["tail", 120]);
	const stale = readTimelineLayoutAnchor(before, 160);
	const reversal = readTimelineLayoutAnchor(before, 133);
	const paint = planTimelineLayoutCommit(after, reversal, 100);
	assert.equal(paint.scrollTop, 233);
	assert.notEqual(paint.scrollTop, planTimelineLayoutCommit(after, stale, 100).scrollTop);
});
