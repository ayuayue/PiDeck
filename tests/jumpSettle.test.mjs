import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildTimelineRowLayout, timelineScrollTopForRow, isTimelineUserScroll } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
const rows = ["above", "target", "below"].map((id) => ({ id, estimatedHeight: 140 }));
const positions = (above) => buildTimelineRowLayout(rows, (id) => (id === "above" ? above : undefined));

test("jump position follows the exact target when a previously unmounted row grows or shrinks", () => {
	for (const above of [140, 140.5, 280, 48]) {
		const layout = positions(above);
		assert.equal(timelineScrollTopForRow(layout, "target", 140, 80, "start"), above);
	}
});

test("missing and collapsed targets are not silently reported as positioned", () => {
	const beforeOpen = buildTimelineRowLayout(
		rows.filter(({ id }) => id !== "target"),
		() => undefined,
	);
	assert.equal(timelineScrollTopForRow(beforeOpen, "target", 140, 80, "start"), undefined);
	assert.equal(timelineScrollTopForRow(positions(140), "target", 140, 0, "start"), undefined);
});

test("device-rounded acknowledgments are not user travel; real wheel motion can release navigation", () => {
	assert.equal(isTimelineUserScroll(140.2, 140, 1.25, 1), false);
	assert.equal(isTimelineUserScroll(140.2, 140, 1.25, 1.25), true);
	assert.equal(isTimelineUserScroll(164, 140, 1.25, 1.25), true);
	assert.equal(isTimelineUserScroll(116, 140, 1.25, 1.25), true);
});
