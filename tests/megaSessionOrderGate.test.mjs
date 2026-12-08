import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { detectBackwardsJump } = loadTsCommonJs("src/shared/timelineOrderGate.ts");

/**
 * 向上翻时「画面有没有往新处跳」的判据，用构造数据钉死。
 *
 * 为什么要单独测：这条判据我自己写反过一次——把「向上翻序号应当变小」写成变大，
 * 结果正常路径反而报违规（1200 轮 e2e 里表现为「往回退了：上一屏第 1198 问，这一屏第 1199 问」）。
 * 真实场景很难稳定造出乱序，只有构造数据能守住这个判据本身。
 */

test("向上翻、序号变小：不算跳", () => {
	assert.equal(detectBackwardsJump(1198, 1192), null);
	assert.equal(detectBackwardsJump(500, 1), null);
});

test("向上翻、序号变大：判为往新处跳", () => {
	assert.match(String(detectBackwardsJump(1192, 1198)), /往新处跳/);
	assert.match(String(detectBackwardsJump(1, 500)), /往新处跳/);
});

test("序号不变：不算跳（同一屏重复采样很常见）", () => {
	assert.equal(detectBackwardsJump(1192, 1192), null);
});

test("首屏或空屏：不参与判断", () => {
	assert.equal(detectBackwardsJump(undefined, 5), null);
	assert.equal(detectBackwardsJump(5, undefined), null);
});
