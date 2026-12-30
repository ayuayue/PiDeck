import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildTimelineRowLayout, planTimelineRowNavigation, timelinePaintWindow } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");

test("early, middle and late rows in a long session land inside the shared paint range", () => {
	const layout = buildTimelineRowLayout(
		Array.from({ length: 636 }, (_, i) => ({ id: "run-" + i, estimatedHeight: 80 + (i % 5) * 20 })),
		() => undefined,
	);
	for (const id of ["run-0", "run-351", "run-635"]) {
		const request = planTimelineRowNavigation(layout, id, undefined, 0, 600, "start");
		assert.ok(request?.reached);
		const { range } = timelinePaintWindow(layout, request.top, 600);
		const index = layout.indexOf(id);
		assert.ok(index >= range.start && index < range.end, id);
	}
	assert.equal(planTimelineRowNavigation(layout, "missing", undefined, 0, 600, "start"), undefined);
});
