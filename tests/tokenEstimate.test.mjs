import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { estimateTokensFromText } = loadTsCommonJs("src/main/tokenEstimate.ts");

test("tool output token estimates preserve CJK weighting and count astral characters once", () => {
	const ascii = "const value = 42;\n".repeat(8192);
	assert.equal(estimateTokensFromText(ascii), Math.ceil(ascii.length / 4));
	assert.equal(estimateTokensFromText(""), 0);
	assert.equal(estimateTokensFromText("汉㐀、Ａカ한ᄀ".repeat(3)), 14);
	assert.equal(estimateTokensFromText("😀𠀀🙂🚀"), 1);
	assert.equal(estimateTokensFromText("\ud800a\udc00!"), 1);
	assert.equal(estimateTokensFromText(`${ascii}中文混😀`), Math.ceil(ascii.length / 4) + 3);
});
