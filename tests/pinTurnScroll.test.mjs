import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { pinScrollDurationMs, pinScrollEase } = loadTsCommonJs("src/renderer/src/lib/pinTurnScroll.ts");
const distance = 2400;
const duration = pinScrollDurationMs(distance);

test("the shared viewport's send easing starts gently on a long journey", () => {
	const step = distance * pinScrollEase(16 / duration);
	assert.ok(step > 0 && step < 20, `first frame moves ${step}px`);
	assert.ok(duration <= 720);
});

test("send easing is monotonic and clamps exactly to its finish", () => {
	let previous = 0;
	for (let time = 0; time <= duration; time += 16) {
		const sample = pinScrollEase(time / duration);
		assert.ok(sample >= previous && sample <= 1);
		previous = sample;
	}
	assert.equal(pinScrollEase(-1), 0);
	assert.equal(pinScrollEase(1), 1);
	assert.equal(pinScrollEase(2), 1);
});
