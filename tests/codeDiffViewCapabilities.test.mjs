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
const clientSource = readFileSync("src/renderer/src/utils/pierreDiffParseClient.ts", "utf8");
const parseSource = readFileSync("src/renderer/src/utils/pierreDiffParse.ts", "utf8");

function loadPierreSetup() {
	return loadTsCommonJs("src/renderer/src/utils/pierreDiffsSetup.ts", {
		stubs: {
			react: { useEffect: () => {}, useState: (init) => [typeof init === "function" ? init() : init, () => {}] },
			"@pierre/diffs/worker/worker.js?worker": function MockWorker() {},
		},
	});
}

test("renders diff computation and highlighting in a worker pool", () => {
	const { PIERRE_WORKER_POOL_OPTIONS, PIERRE_HIGHLIGHTER_OPTIONS, PIERRE_DIFF_PARSE_OPTIONS } = loadPierreSetup();
	assert.ok(PIERRE_WORKER_POOL_OPTIONS.poolSize >= 1 && PIERRE_WORKER_POOL_OPTIONS.poolSize <= 4);
	assert.equal(typeof PIERRE_WORKER_POOL_OPTIONS.workerFactory, "function");
	// diff 解析必须走专用 worker（库的 worker 池只负责 Shiki tokenize，不做 diff 计算）。
	assert.match(clientSource, /import PierreDiffParseWorker from "\.\.\/workers\/pierreDiffParseWorker\?worker"/);
	assert.match(clientSource, /new PierreDiffParseWorker\(\)/);
	assert.match(clientSource, /target\.postMessage\(request\)/);
	assert.match(clientSource, /current\.terminate\(\)/);
	assert.match(source, /requestDiffParse\(/);
	assert.doesNotMatch(source, /MultiFileDiff/);
	assert.match(source, /<FileDiff fileDiff=\{parsedDiff\}/);
	// Provider 必须在所有状态分支之外，不能随 loading/fallback 卸载。
	assert.match(source, /<WorkerPoolContextProvider poolOptions=\{PIERRE_WORKER_POOL_OPTIONS\} highlighterOptions=\{PIERRE_HIGHLIGHTER_OPTIONS\}>\s*\{body\}\s*<\/WorkerPoolContextProvider>/);
	// 解析与词级 diff 都必须走 WASM 版 @pierre/patches，不能默认回落 jsdiff。
	assert.equal(PIERRE_DIFF_PARSE_OPTIONS.preferredDiffLib, "@pierre/patches");
	assert.equal(PIERRE_DIFF_PARSE_OPTIONS.context, 0);
	assert.equal(PIERRE_HIGHLIGHTER_OPTIONS.preferredDiffLib, "@pierre/patches");
	assert.match(source, /parseOptions: PIERRE_DIFF_PARSE_OPTIONS/);
	assert.match(source, /parseDiffOptions: PIERRE_DIFF_PARSE_OPTIONS/);
	// 两侧 cacheKey 必须带文件名（不同语言/文件同内容不能共享高亮缓存）。
	assert.match(parseSource, /cacheKey: `old:\$\{fileName\}:/);
	assert.match(parseSource, /cacheKey: `new:\$\{fileName\}:/);
});

test("parse runs off the render thread with timeout, retry and stale-result guard", () => {
	assert.match(source, /DIFF_PARSE_TIMEOUT_MS/);
	assert.match(source, /SYNC_PARSE_MAX_LINES/);
	assert.match(source, /parseDiffWithCacheKeys\(/);
	assert.match(source, /setTimeout\(\(\) => finish\(/);
	assert.match(source, /cancelRequest\?\.\(\)/);
	assert.match(source, /setRetryNonce\(\(n\) => n \+ 1\)/);
	assert.match(clientSource, /event\.data\?\.id !== task\.id/);
	assert.match(clientSource, /if \(active === task\) \{\s*active = null;\s*disposeWorker\(\);/);
});

test("virtualizes rows so off-screen lines are not in the DOM", () => {
	assert.match(source, /Virtualizer/);
	assert.match(source, /overflow-auto/);
});

test("collapses unchanged regions into expandable separators (GitHub style)", () => {
	assert.match(source, /collapsedContextThreshold:\s*COLLAPSED_CONTEXT_THRESHOLD/);
	assert.match(source, /expandUnchanged:\s*false/);
	assert.match(source, /expansionLineCount:\s*plan\.expansionLineCount/);
	// 注意：有 worker 池时库读池级 lineDiffType（word-alt）；这里的 per-view 值只在池不可用走本地渲染时生效，
	// hunk-limited 的真实降级是 tokenizeMaxLength = 0 + expansionLineCount（见 diffRenderPlan 单测）。
	assert.match(source, /lineDiffType:\s*\(plan\.mode === "hunk" \? "word-alt" : "none"\)/);
});

test("limits syntax highlighting quota so huge files degrade to plain text", () => {
	assert.match(source, /tokenizeMaxLength:\s*plan\.tokenizeMaxLength/);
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
	assert.match(source, /plan\??\.mode === "fallback"/);
	assert.match(source, /editor\.diffTooLarge/);
	assert.match(source, /editor\.diffComputing/);
	assert.match(source, /editor\.diffComputeTimeout/);
	assert.match(source, /editor\.diffComputeFailed/);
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

test("virtualized metrics match the CSS line height and hunk separator height", () => {
	// 库默认 metrics 是 lineHeight 20 / 分隔条 32，PiDeck CSS 是 22 / 28。
	// 不一致时逐行测量会在底部持续修正 scrollHeight，滚到最底端会被往上顶（底部小幅上弹）。
	const { PIERRE_DIFF_METRICS } = loadPierreSetup();
	assert.equal(PIERRE_DIFF_METRICS.lineHeight, 22);
	assert.equal(PIERRE_DIFF_METRICS.hunkSeparatorHeight, 28);
	const { buildPierreBaseCSS } = loadPierreSetup();
	const diffCss = buildPierreBaseCSS("diff");
	assert.match(diffCss, /--diffs-line-height:\s*22px/);
	assert.match(diffCss, /\[data-separator="line-info"\][\s\S]*height:\s*28px/);
	assert.match(source, /metrics=\{PIERRE_DIFF_METRICS\}/);
});
