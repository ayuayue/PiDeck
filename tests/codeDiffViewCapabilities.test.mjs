import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * CodeDiffView 大文件渲染能力回归测试。
 *
 * 约束：diff 视图必须保持「GitHub 式 hunk 折叠 + 虚拟化 + worker 高亮 + 纸墨语言」组合，
 * 否则大文件会退回纯文本提示或阻塞主线程。
 */

const source = readFileSync("src/renderer/src/components/app/CodeDiffView.tsx", "utf8");

function loadPierreSetup() {
	return loadTsCommonJs("src/renderer/src/utils/pierreDiffsSetup.ts", {
		stubs: {
			react: { useEffect: () => {}, useState: (init) => [typeof init === "function" ? init() : init, () => {}] },
			"@pierre/diffs/worker/worker.js?worker": function MockWorker() {},
		},
	});
}

test("renders diff computation and highlighting in a worker pool", () => {
	const { PIERRE_WORKER_POOL_OPTIONS } = loadPierreSetup();
	assert.ok(PIERRE_WORKER_POOL_OPTIONS.poolSize >= 1 && PIERRE_WORKER_POOL_OPTIONS.poolSize <= 4);
	assert.equal(typeof PIERRE_WORKER_POOL_OPTIONS.workerFactory, "function");
	assert.match(source, /WorkerPoolContextProvider poolOptions=\{PIERRE_WORKER_POOL_OPTIONS\} highlighterOptions=\{PIERRE_HIGHLIGHTER_OPTIONS\}/);
});

test("virtualizes rows so off-screen lines are not in the DOM", () => {
	assert.match(source, /Virtualizer/);
	assert.match(source, /overflow-auto/);
});

test("collapses unchanged regions into expandable separators (GitHub style)", () => {
	assert.match(source, /collapsedContextThreshold:\s*COLLAPSED_CONTEXT_THRESHOLD/);
	assert.match(source, /expandUnchanged:\s*false/);
	assert.match(source, /expansionLineCount:\s*plan\.expansionLineCount/);
	assert.match(source, /lineDiffType:\s*\(plan\.mode === "hunk" \? "word-alt" : "none"\)/);
});

test("limits syntax highlighting quota so huge files degrade to plain text", () => {
	assert.match(source, /tokenizeMaxLength/);
});

test("no longer hard-cuts files above 5000 lines", () => {
	assert.doesNotMatch(source, /5_000|5000/);
});

test("line counts feed the tiered render plan instead of a hard cutoff", () => {
	assert.match(source, /getDiffRenderPlan/);
	assert.match(source, /countLines\(props\.oldContent\)/);
	assert.match(source, /countLines\(props\.newContent\)/);
});

test("fallback hint is kept only for the beyond-limit tier", () => {
	assert.match(source, /plan\.mode === "fallback"/);
	assert.match(source, /editor\.diffTooLarge/);
});

test("worker theme registration matches the render theme", () => {
	const { PIERRE_THEME_PAIR, PIERRE_HIGHLIGHTER_OPTIONS } = loadPierreSetup();
	assert.equal(PIERRE_THEME_PAIR.dark, "one-dark-pro");
	assert.equal(PIERRE_THEME_PAIR.light, "one-light");
	assert.deepEqual(PIERRE_HIGHLIGHTER_OPTIONS.theme, PIERRE_THEME_PAIR);
	assert.match(source, /theme:\s*PIERRE_THEME_PAIR/);
});

test("diff 行文使用外观设置里的代码字体并包含词级强调与实色指示条（issue #481）", () => {
	const { buildPierreBaseCSS } = loadPierreSetup();
	const diffCss = buildPierreBaseCSS("diff");
	assert.match(diffCss, /--diffs-font-family:\s*var\(--font-family-mono\)/, "必须把库的字体 token 指回外观设置的代码字体");
	assert.match(diffCss, /--diffs-bg-addition-emphasis-override:/);
	assert.match(diffCss, /--diffs-bg-deletion-emphasis-override:/);
	assert.match(diffCss, /--diffs-bg-separator-override:\s*var\(--color-bg-muted\)/);
	assert.match(source, /buildPierreBaseCSS\("diff"\)/);
});
