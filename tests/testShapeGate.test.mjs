import assert from "node:assert/strict";
import test from "node:test";
import { findSourceOnlyBlocks, isSourceOnly, parseCliArgs } from "../scripts/check-test-shape.mjs";

test("describe() 内缩进的 test() 与 it() 块也能被块级检测抓到（堵住缩进盲区）", () => {
	const src = [
		'import { readFileSync } from "node:fs";',
		'import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";',
		'loadTsCommonJs("src/renderer/src/utils/format.ts");',
		'describe("suite", () => {',
		'\ttest("indented source-only test", () => {',
		'\t\tconst s = readFileSync("src/main/index.ts", "utf8");',
		"\t\tassert.match(s, /foo/);",
		"\t});",
		'\tit("indented source-only it", () => {',
		'\t\tconst s = readFileSync("src/main/index.ts", "utf8");',
		"\t\tassert.match(s, /bar/);",
		"\t});",
		"});",
	].join("\n");

	assert.equal(isSourceOnly(src), false, "文件级因有 loadTsCommonJs 放行");
	assert.deepEqual(findSourceOnlyBlocks(src), ["indented source-only test", "indented source-only it"]);
});

test("模块顶层 readFileSync 时，单个子块塞入 loadTsCommonJs 不得洗白其他兄弟块", () => {
	const src = [
		'import { readFileSync } from "node:fs";',
		'import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";',
		'const graph = readFileSync("src/renderer/src/components/app/git/GitGraph.tsx", "utf8");',
		'describe("washed", () => {',
		'\ttest("real runtime block", () => {',
		'\t\tconst mod = loadTsCommonJs("src/renderer/src/components/app/git/gitGraphFilter.ts");',
		"\t\tassert.ok(mod);",
		"\t});",
		'\ttest("sibling regex-only block", () => {',
		"\t\tassert.match(graph, /SourceControlGraph/);",
		"\t});",
		"});",
	].join("\n");

	assert.deepEqual(findSourceOnlyBlocks(src), ["sibling regex-only block"]);
});

test("模块顶层有 loadTsCommonJs 时，使用该模块的正常行为测试块不误报", () => {
	const src = [
		'import { readFileSync } from "node:fs";',
		'import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";',
		'const fixture = readFileSync("src/shared/ipc.ts", "utf8");',
		'const mod = loadTsCommonJs("src/main/foo.ts");',
		'test("calls real runtime module", () => {',
		"\tassert.ok(mod.run(fixture));",
		"});",
	].join("\n");

	assert.equal(isSourceOnly(src), false);
	assert.deepEqual(findSourceOnlyBlocks(src), []);
});

test("parseCliArgs 支持 --files 局部扫描参数", () => {
	assert.deepEqual(parseCliArgs(["--files", "tests/a.test.mjs", "tests/b.test.mjs"]), {
		update: false,
		scopedPaths: ["tests/a.test.mjs", "tests/b.test.mjs"],
	});
});
