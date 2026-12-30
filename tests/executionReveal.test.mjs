import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("the timeline does not retain the old execution reveal engine or virtual-run styles", () => {
	const css = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
	const stylesEntry = readFileSync("src/renderer/src/styles.css", "utf8");
	assert.equal(existsSync("src/renderer/src/components/session/turn/executionReveal.ts"), false);
	assert.doesNotMatch(css, /\[data-virtual-run-id\]/);
	assert.doesNotMatch(stylesEntry, /executionReveal\.css/);
});

test("execution disclosure animation tokens keep literal durations and easing", () => {
	const tailwind = readFileSync("src/renderer/src/styles/tailwind.css", "utf8");
	assert.match(tailwind, /--animate-pideck-execution-expand:\s*pideck-collapsible-down 360ms cubic-bezier\(0\.3, 0\.85, 0\.35, 1\)\s*;/);
	assert.match(tailwind, /--animate-pideck-execution-collapse:\s*pideck-collapsible-up 200ms cubic-bezier\(0\.4, 0, 0\.2, 1\) forwards\s*;/);
});
