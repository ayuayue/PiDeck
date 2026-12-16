import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { assessBoundary } = loadTsCommonJs("e2e/timeline-boundary-evidence.ts");
const frame = (at, id, anchorY = 100) => ({ at, visibleIds: [id], anchorY });
const assess = (frames, options = {}) => assessBoundary({ inputAt: 0, frames, expectedId: "next", orderedIds: ["old", "next"], direction: 1, terminal: false, expectedAnchorY: 100, advanceBudget: 100, frameBudget: 50, anchorTolerance: 2, ...options });

test("steady rAF with old content does not pass even if layout moves", () => {
	const result = assess(Array.from({ length: 8 }, (_, i) => frame(i * 16, "old", 100 - i)));
	assert.equal(result.observed, true);
	assert.equal(result.stalled, true);
	assert.equal(result.longFrame, false);
});

test("a long frame still fails after the new content becomes visible", () => {
	const result = assess([frame(0, "old"), frame(16, "old"), frame(95, "next", 105)]);
	assert.equal(result.stalled, false);
	assert.equal(result.maxFrameMs, 79);
	assert.equal(result.longFrame, true);
	assert.equal(result.anchorMoved, true);
});

test("prompt advance and legitimate endpoint stillness are not stalls", () => {
	assert.equal(assess([frame(0, "old"), frame(16, "next")]).stalled, false);
	const result = assess(
		Array.from({ length: 8 }, (_, i) => ({ ...frame(i * 16, "old"), atPhysicalEdge: true })),
		{ terminal: true, direction: -1 },
	);
	assert.equal(result.observed, true);
	assert.equal(result.stalled, false);
	assert.equal(result.longFrame, false);
});

test("mirrored progress is accepted but reversals and unproved endpoints are not", () => {
	const good = assess([frame(0, "next"), frame(16, "old"), frame(112, "old")], { direction: -1, expectedId: "old" });
	assert.equal(good.observed && !good.stalled && !good.outOfOrder, true);
	const reverse = assess([frame(0, "next"), frame(16, "old"), frame(32, "last")], { orderedIds: ["old", "next", "last"], expectedId: "last" });
	assert.equal(reverse.outOfOrder, true);
	const unproved = assess([frame(0, "old"), frame(112, "old")], { terminal: true });
	assert.equal(unproved.observed, false);
});

test("a visible last message is not a physical endpoint", () => {
	const trace = [frame(0, "next"), frame(112, "next")];
	assert.equal(assess(trace, { terminal: true }).observed, false);
	assert.equal(assess(trace, { terminal: true }).stalled, true);
});

test("seeing the expected message does not excuse a skipped visible middle row", () => {
	const result = assess([frame(0, "old"), { ...frame(16, "next"), visibleIds: ["next", "last"] }], { orderedIds: ["old", "next", "middle", "last"] });
	assert.equal(result.stalled, false);
	assert.equal(result.outOfOrder, true);
});

test("the post-progress window rejects a return to old content", () => {
	const result = assess([frame(0, "old"), frame(16, "next"), frame(32, "old"), frame(112, "old")]);
	assert.equal(result.observed, true);
	assert.equal(result.outOfOrder, true);
});

test("terminal stillness requires the physical edge throughout the observation", () => {
	const result = assess([{ ...frame(0, "next"), atPhysicalEdge: true }, frame(16, "next"), frame(112, "next")], { terminal: true });
	assert.equal(result.observed, false);
	assert.equal(result.stalled, true);
});

test("a delayed rAF callback reports observation time, not the nominal frame time", () => {
	const result = assess([
		{ ...frame(-16, "old"), observedAt: -1 },
		{ ...frame(-2, "next"), observedAt: 65 },
		{ ...frame(112, "next"), observedAt: 125 },
	]);
	assert.equal(result.observed, true);
	assert.equal(result.advanceMs, 65);
	assert.equal(result.stalled, false);
});

test("frame budget includes freezes before and after the first visible result", () => {
	for (const first of [16, 167]) {
		const samples = [0, first, 183, 199, 215, 231, 247, 263].map((at) => frame(at, at ? "next" : "old"));
		const result = assess(samples, { advanceBudget: 250 });
		assert.equal(result.advanceMs, first);
		assert.equal(result.observed, true);
		assert.equal(result.stalled, false);
		assert.equal(result.maxFrameMs, 167);
		assert.equal(result.longFrame, true);
	}
});

test("a smooth full window passes but a delayed callback after landing fails", () => {
	const samples = Array.from({ length: 18 }, (_, i) => frame(i * 16, i ? "next" : "old"));
	const smooth = assess(samples, { advanceBudget: 250 });
	assert.equal(smooth.maxFrameMs, 16);
	assert.equal(smooth.longFrame, false);
	const late = samples.map((sample, i) => ({ ...sample, observedAt: sample.at + (i >= 2 ? 151 : 0) }));
	assert.equal(assess(late, { advanceBudget: 250 }).longFrame, true);
});

test("a single input must land on the target, not merely flash it alongside the old row", () => {
	const samples = Array.from({ length: 30 }, (_, i) => ({ ...frame(i * 16, "old"), visibleIds: i === 1 ? ["old", "next"] : ["old"] }));
	const options = { advanceBudget: 250, landingWindowMs: 450 };
	const flash = assess(samples, options);
	assert.equal(flash.advanceMs, 16);
	assert.equal(flash.observed, false);
	assert.equal(assess(samples).observed, true); // No fixed landing for continuous scrolling.
	const held = samples.map((sample, i) => (i ? frame(sample.at, "next") : sample));
	assert.equal(assess(held.slice(0, 25), options).observed, false);
	assert.equal(assess(held, options).observed, true);
});

test("a one-shot landing must hold its position through the last frame", () => {
	const samples = [frame(0, "old"), ...Array.from({ length: 29 }, (_, i) => frame(16 * (i + 1), "next", i ? 793 : 481))];
	const options = { expectedAnchorY: 481, landingWindowMs: 450 };
	assert.equal(assess(samples, options).anchorMoved, true);
	assert.equal(assess(samples, { ...options, expectedAnchorY: undefined }).anchorMoved, true);
	const stable = samples.map((sample) => ({ ...sample, anchorY: 481 }));
	assert.equal(assess(stable, options).anchorMoved, false);
	for (const y of [undefined, Number.NaN]) {
		assert.equal(assess([...stable.slice(0, -1), { ...stable.at(-1), anchorY: y }], options).anchorUnverified, true);
	}
});

test("Home consumes three viewport heights even when the target stays at a wrong position", () => {
	const before = { ...frame(0, "old"), originY: -1182 };
	const options = { landingWindowMs: 450, expectedAnchorY: undefined, homeHeight: 960 };
	const landed = Array.from({ length: 29 }, (_, i) => ({ ...frame(16 * (i + 1), "next", 793), originY: 2010 }));
	assert.equal(assess([before, ...landed], options).anchorMoved, true);
	const correct = landed.map((item) => ({ ...item, originY: 1698, anchorY: 481 }));
	assert.equal(assess([before, ...correct], options).anchorMoved, false);
	assert.equal(assess([before, ...correct], options).anchorUnverified, false);
	assert.equal(assess([before, ...correct, { ...frame(480, "next", 481) }], options).anchorUnverified, true);
	assert.equal(assess([frame(0, "old"), ...correct], options).anchorUnverified, true);
});
