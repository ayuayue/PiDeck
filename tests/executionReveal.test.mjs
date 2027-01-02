import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("the timeline does not retain the old execution reveal engine or virtual-run styles", () => {
	const { animateTimelineDisclosure } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineDisclosureMotion.ts");
	const paint = { layout: {}, scrollTop: 0, viewportHeight: 100, range: { start: 0, end: 1 } };
	assert.doesNotThrow(() => animateTimelineDisclosure(paint, paint, new Map(), false));
	const css = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
	const stylesEntry = readFileSync("src/renderer/src/styles.css", "utf8");
	assert.equal(existsSync("src/renderer/src/components/session/turn/executionReveal.ts"), false);
	assert.doesNotMatch(css, /\[data-virtual-run-id\]/);
	assert.doesNotMatch(stylesEntry, /executionReveal\.css/);
});

test("execution disclosure animation tokens keep literal durations and easing", () => {
	const { animateTimelineDisclosure } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineDisclosureMotion.ts");
	const paint = (count) => ({ layout: { count, rowAt: () => "answer", topAt: () => count * 20, topOf: () => count * 20 }, scrollTop: 0, viewportHeight: 140, range: { start: 0, end: 1 } });
	const timings = [];
	const nodes = new Map([["answer", { animate: (_, options) => timings.push(options) }]]);
	animateTimelineDisclosure(paint(2), paint(3), nodes, false);
	animateTimelineDisclosure(paint(3), paint(2), nodes, false);
	assert.deepEqual(
		timings.map((t) => t.duration),
		[360, 200],
	);
	const tailwind = readFileSync("src/renderer/src/styles/tailwind.css", "utf8");
	assert.match(tailwind, /--animate-pideck-execution-expand:\s*pideck-collapsible-down 360ms cubic-bezier\(0\.3, 0\.85, 0\.35, 1\)\s*;/);
	assert.match(tailwind, /--animate-pideck-execution-collapse:\s*pideck-collapsible-up 200ms cubic-bezier\(0\.4, 0, 0\.2, 1\) forwards\s*;/);
});
