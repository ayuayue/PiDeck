import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const base = "src/renderer/src/components/session/timeline/";
const { projectOutlineRailPositions, resolveActiveOutlineItemId } = loadTsCommonJs(base + "outlineRailActive.ts");
const { buildTimelineRowLayout, planTimelineLayoutCommit, timelinePaintWindow } = loadTsCommonJs(base + "timelineRowGeometry.ts");

const items = [{ id: "first", entryId: "entry-first" }, { id: "second" }, { id: "unloaded", entryId: "unloaded" }];
const byEntry = new Map([["entry-first", "row-0"]]);
const byMessage = new Map([
	["first", "row-5"],
	["second", "row-5"],
]);
const rows = (size) => Array.from({ length: size }, (_, i) => ({ id: "row-" + i, estimatedHeight: 100 }));

test("outline can use an unmounted earlier checkpoint without inspecting or mounting DOM", () => {
	const layout = buildTimelineRowLayout(rows(9), () => undefined);
	const paint = timelinePaintWindow(layout, 300, 100);
	assert.equal(paint.range.start, 3);
	const positions = projectOutlineRailPositions(layout, items, byEntry, byMessage);
	assert.deepEqual(
		Array.from(positions, ({ id }) => id),
		["first", "second"],
	);
	assert.equal(positions[0].top, 0, "entry identity wins over a colliding projected ID");
	assert.equal(resolveActiveOutlineItemId(positions, paint.scrollTop + 28), "first");
	assert.equal(resolveActiveOutlineItemId(positions, 528), "second");
});

test("outline reads the same positions as the viewport after an older page changes all coordinates", () => {
	const after = buildTimelineRowLayout([{ id: "older", estimatedHeight: 240 }, ...rows(9)], () => undefined);
	const paint = planTimelineLayoutCommit(after, { rowId: "row-4", offsetPx: 16 }, 100);
	assert.equal(paint.kind, "anchored");
	const positions = projectOutlineRailPositions(paint.layout, items, byEntry, byMessage);
	assert.equal(positions[0].top, 240);
	assert.equal(resolveActiveOutlineItemId(positions, paint.scrollTop + 28), "first");
});
