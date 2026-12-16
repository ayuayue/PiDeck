import assert from "node:assert/strict";
import test from "node:test";
import { beginHistoryPageTrace } from "../src/renderer/src/hooks/session/timeline/historyPageTrace.ts";
const context = { direction: "older", cursor: "edge-1", revision: 4, ownerKey: "owner" };

test("a disabled diagnostic does not create a trace", () => {
	assert.equal(beginHistoryPageTrace(context), undefined);
});

test("parallel diagnostics keep request identities distinct on one clock", () => {
	const points = [];
	globalThis.__pideckHistoryPageTrace = (point) => points.push(point);
	try {
		const older = beginHistoryPageTrace(context);
		const newer = beginHistoryPageTrace({ ...context, direction: "newer", cursor: "edge-2" });
		older("returned");
		newer("returned");
		newer("applied");
		assert.deepEqual(
			points.filter((point) => point.traceId === points[0].traceId).map((point) => point.phase),
			["requested", "returned"],
		);
		assert.deepEqual(
			points.filter((point) => point.traceId === points[1].traceId).map((point) => point.phase),
			["requested", "returned", "applied"],
		);
		assert.ok(points.every((point, index) => index === 0 || point.at >= points[index - 1].at));
	} finally {
		delete globalThis.__pideckHistoryPageTrace;
	}
});
