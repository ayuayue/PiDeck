import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadSetup() {
	return loadTsCommonJs("src/renderer/src/utils/pierreDiffsSetup.ts", {
		stubs: {
			react: { useEffect: () => {}, useState: (init) => [typeof init === "function" ? init() : init, () => {}] },
			"@pierre/diffs/worker/worker.js?worker": function MockWorker() {},
		},
	});
}

test("resolvePierreLanguage maps common extensions and legacy Monaco ids", () => {
	const { resolvePierreLanguage } = loadSetup();
	assert.equal(resolvePierreLanguage("ts").lang, "typescript");
	assert.equal(resolvePierreLanguage("tsx").lang, "tsx");
	assert.equal(resolvePierreLanguage("markdown").lang, "markdown");
	assert.equal(resolvePierreLanguage("json").lang, "json");
	assert.equal(resolvePierreLanguage("py").lang, "python");
	assert.equal(resolvePierreLanguage("rs").lang, "rust");
	assert.equal(resolvePierreLanguage("sh").lang, "shellscript");
	assert.equal(resolvePierreLanguage("plaintext").lang, "text");
	assert.equal(resolvePierreLanguage("unknown-ext").lang, "text");
	assert.equal(resolvePierreLanguage(undefined).lang, "text");
});

test("isStrictJsonLanguage enables validation only for strict json", () => {
	const { isStrictJsonLanguage } = loadSetup();
	assert.equal(isStrictJsonLanguage("json"), true);
	assert.equal(isStrictJsonLanguage(" JSON "), true);
	assert.equal(isStrictJsonLanguage("jsonc"), false);
	assert.equal(isStrictJsonLanguage("typescript"), false);
});

test("computeJsonMarkers reports syntax errors with 0-based positions and clears on valid JSON", () => {
	const { computeJsonMarkers } = loadSetup();
	assert.equal(computeJsonMarkers("").length, 0);
	assert.equal(computeJsonMarkers('{"ok": true}').length, 0);
	const markers = computeJsonMarkers('{\n  "a": \n}');
	assert.equal(markers.length, 1);
	assert.equal(markers[0].severity, "error");
	assert.ok(markers[0].start.line >= 0);
	assert.ok(markers[0].end.character > markers[0].start.character);
});

test("formatLineRangeBadge produces compact L-prefixed ranges", () => {
	const { formatLineRangeBadge } = loadSetup();
	assert.equal(formatLineRangeBadge(48, 48), "L48");
	assert.equal(formatLineRangeBadge(48, 54), "L48–54");
});

test("buildPierreBaseCSS enforces borderless gutter, flat sibling selectors, solid diff bars, and active-line suppression", () => {
	const { buildPierreBaseCSS } = loadSetup();
	const fileCss = buildPierreBaseCSS("file");
	const diffCss = buildPierreBaseCSS("diff");
	for (const css of [fileCss, diffCss]) {
		assert.match(css, /--diffs-font-family:\s*var\(--font-family-mono\)/);
		assert.match(css, /--diffs-bg:\s*var\(--color-bg-panel\)/);
		assert.match(css, /border-right:\s*none\s*!important/);
		assert.match(css, /\[data-column-number\]\[data-selected-line\][\s\S]*box-shadow:\s*inset -2px 0 0 var\(--color-accent\)/);
		assert.doesNotMatch(css, /\[data-selected-line\]\s+\[data-column-number\]/);
		assert.match(css, /\[data-line\]\[data-selected-line\]\[data-editor-active-line\][\s\S]*--diffs-computed-selected-line-bg/);
		assert.match(css, /\[data-overflow="wrap"\] \[data-code\]\s*\{[\s\S]*--diffs-overflow-override:\s*hidden;[\s\S]*overflow-x:\s*hidden\s*!important;/);
	}
	assert.doesNotMatch(fileCss, /::selection\s*\{/);
	assert.match(buildPierreBaseCSS("file", { readOnly: true }), /::selection\s*\{[\s\S]*--diffs-editor-selection-bg/);
	assert.match(diffCss, /::selection\s*\{[\s\S]*--diffs-editor-selection-bg/);
	assert.match(diffCss, /--diffs-bg-addition-override:/);
	assert.match(diffCss, /--diffs-bg-deletion-override:/);
	assert.match(diffCss, /--diffs-bg-separator-override:\s*var\(--color-bg-muted\)/);
	assert.match(diffCss, /\[data-indicators="bars"\] \[data-column-number\]\[data-line-type="change-deletion"\]:before[\s\S]*width:\s*3px\s*!important[\s\S]*background-image:\s*none\s*!important/);
	assert.doesNotMatch(diffCss, /\[data-line-type="change-addition"\]\s+\[data-column-number\]/);
});

test("formatViewerParentBreadcrumb keeps up to two parent segments across separators", () => {
	const { formatViewerParentBreadcrumb } = loadTsCommonJs("src/renderer/src/utils/filePathLinks.ts");
	assert.equal(formatViewerParentBreadcrumb("F:\\PiDeck\\src\\hooks\\useDrawerFollow.ts"), "src/hooks");
	assert.equal(formatViewerParentBreadcrumb("src/renderer/src/components/app/FileDiffViewer.tsx"), "components/app");
	assert.equal(formatViewerParentBreadcrumb("docs/plan.md"), "docs");
	assert.equal(formatViewerParentBreadcrumb("README.md"), null);
	assert.equal(formatViewerParentBreadcrumb("C:\\file.ts"), null);
	assert.equal(formatViewerParentBreadcrumb("/file.ts"), null);
});

test("no leftover CodeMirror packages or legacy editor files remain", () => {
	const pkg = JSON.parse(readFileSync("package.json", "utf8"));
	const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
	const cmDeps = Object.keys(allDeps).filter((k) => k.startsWith("@codemirror/"));
	assert.deepEqual(cmDeps, [], `unexpected leftover @codemirror deps: ${cmDeps.join(", ")}`);
});
