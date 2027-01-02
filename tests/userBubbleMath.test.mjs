import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { userFormulaRanges } = loadTsCommonJs("src/renderer/src/utils/normalizeMathDelimiters.ts");
test("user messages preserve aligned equations and inline delimiters without changing source offsets", () => {
	const source = String.raw`before \(A_t\) and
\[
\begin{aligned}
o_t&=H(W_t,A_t),\\
W_{t+1}&=F(W_t,A_t,a_t).
\end{aligned}
\]
after`;
	const ranges = userFormulaRanges(source);
	assert.equal(ranges.length, 2);
	assert.equal(ranges[0].tex, "A_t");
	assert.equal(ranges[0].display, false);
	assert.equal(ranges[1].display, true);
	assert.ok(ranges[1].tex.includes(String.raw`),\\`));
	for (const item of ranges) assert.equal(source.slice(item.start, item.end), item.raw);
});

test("code, escaped delimiters, unfinished formulas and prices do not become math", () => {
	const input = ["`\\(literal\\)`", "```tex", "\\[code\\]", "```", "    \\(indent\\)", "\\\\(escaped\\)", "$20 and $30", "\\[unfinished"].join("\n");
	assert.equal(userFormulaRanges(input).length, 0);
	assert.deepEqual(
		Array.from(userFormulaRanges("x $a+b$ and $$c=d$$"), (x) => x.tex),
		["a+b", "c=d"],
	);
});
