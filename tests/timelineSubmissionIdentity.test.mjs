import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { latestUserMessage, latestConfirmedUserMessageId, resolveSendBaselineTransition } = loadTsCommonJs("src/renderer/src/hooks/timeline/sendScroll.ts");

const baseline = {
	ownerKey: "session-A",
	messageId: "request-uuid",
	entryId: undefined,
	pending: true,
	lastConfirmedId: "previous-confirmed",
};
const transition = (overrides) =>
	resolveSendBaselineTransition({
		baseline,
		nextMessageId: "persisted-uuid",
		nextEntryId: "entry-1",
		nextPending: false,
		baselineStillInMessages: false,
		...overrides,
	});

test("a tool or assistant append does not hide the pending user submission", () => {
	const messages = [
		{ role: "user", id: "previous-confirmed" },
		{ role: "user", id: "request-uuid", meta: { pendingUserMessage: true } },
		{ role: "tool", id: "tool" },
		{ role: "assistant", id: "assistant" },
	];
	assert.equal(latestUserMessage(messages)?.id, "request-uuid");
	assert.equal(latestUserMessage(messages)?.pending, true);
	assert.equal(latestConfirmedUserMessageId(messages), "previous-confirmed");
});

test("reprojection of an entry keeps the submission identity across history and runtime", () => {
	const value = transition({
		baseline: { ...baseline, pending: false, entryId: "entry-1", messageId: "viewer-entry" },
	});
	assert.equal(value.kind, "rebind");
	assert.equal(value.previousId, "viewer-entry");
	assert.equal(value.nextId, "persisted-uuid");
});

test("persistence acknowledgement is a rebind but a rejected submission is a reset", () => {
	const ack = transition({});
	assert.equal(ack.kind, "rebind");
	assert.equal(ack.previousId, "request-uuid");
	assert.equal(ack.nextId, "persisted-uuid");
	const rollback = transition({ nextMessageId: "previous-confirmed" });
	assert.equal(rollback.kind, "reset");
	assert.equal(rollback.previousId, "request-uuid");
});

test("ordinary history window changes are not submission identity transitions", () => {
	assert.equal(
		transition({
			baseline: { ...baseline, pending: false },
			nextMessageId: "unrelated-page-message",
		}).kind,
		"none",
	);
});

const { buildTimelineRowLayout, planTimelineSubmission, SUBMISSION_TOP_GAP_PX, timelinePaintWindow } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");

test("only scroll that outruns mounted rows requires a synchronous paint", () => {
	const { coversTimelineScroll } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const layout = buildTimelineRowLayout(
		Array.from({ length: 100 }, (_, i) => ({ id: String(i), estimatedHeight: 32 })),
		() => undefined,
	);
	const paint = timelinePaintWindow(layout, 320, 160, 64);
	assert.equal(coversTimelineScroll(paint, 288, 160), true);
	assert.equal(coversTimelineScroll(paint, 384, 160), true);
	assert.equal(coversTimelineScroll(paint, 385, 160), false);
	assert.equal(coversTimelineScroll(paint, 240, 160), false);
	assert.equal(coversTimelineScroll(paint, 320, 240), false);
	assert.equal(coversTimelineScroll(null, 320, 160), false);
});
const paintLayout = (entries) =>
	buildTimelineRowLayout(
		entries.map(([id, estimatedHeight]) => ({ id, estimatedHeight })),
		() => undefined,
	);

test("placing a submission uses the single row layout and consumes only the needed tail as the answer grows", () => {
	const before = paintLayout([
		["history", 850],
		["submission", 50],
		["answer", 200],
	]);
	const start = planTimelineSubmission(before, "submission", 600);
	assert.equal(start.top, 850 - SUBMISSION_TOP_GAP_PX);
	assert.equal(start.reserve, 326);
	assert.equal(timelinePaintWindow(before, start.top, 600, 64, start.reserve).scrollTop, start.top);
	const grown = paintLayout([
		["history", 850],
		["submission", 50],
		["answer", 400],
	]);
	const next = planTimelineSubmission(grown, "submission", 600);
	assert.equal(next.top, start.top);
	assert.equal(next.reserve, 126);
	const long = paintLayout([
		["history", 850],
		["submission", 50],
		["answer", 700],
	]);
	assert.equal(planTimelineSubmission(long, "submission", 600).reserve, 0);
});

test("a short source, absent row or suspended viewport never invents a submission tail", () => {
	const short = paintLayout([
		["submission", 50],
		["answer", 120],
	]);
	assert.equal(planTimelineSubmission(short, "submission", 600).reserve, 0);
	assert.equal(planTimelineSubmission(short, "submission", 600).top, 0);
	assert.equal(planTimelineSubmission(short, "not-yet-present", 600), undefined);
	assert.equal(planTimelineSubmission(short, "submission", 0), undefined);
});
