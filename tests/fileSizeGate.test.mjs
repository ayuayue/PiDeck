import assert from "node:assert/strict";
import test from "node:test";
import { HARD_GRACE_LINES, MAX_NEW, SOFT_NEW, computeUpdatedBaseline, countLines, evaluateFileSizes, isCheckedSourcePath, parseCliArgs } from "../scripts/check-file-size.mjs";

test("存量巨文件在 +HARD_GRACE_LINES 缓冲内放行并警告，超过缓冲才判红", () => {
	const baseline = { hard: { "src/a.ts": 800, "src/b.ts": 800, "src/c.ts": 800 }, soft: [] };
	const files = new Map([
		["src/a.ts", 800],
		["src/b.ts", 800 + HARD_GRACE_LINES],
		["src/c.ts", 800 + HARD_GRACE_LINES + 1],
	]);

	const res = evaluateFileSizes(files, baseline);
	assert.equal(res.warnings.length, 1);
	assert.match(res.warnings[0], /src\/b\.ts/);
	assert.equal(res.failures.length, 1);
	assert.match(res.failures[0], /src\/c\.ts/);
});

test("非基线文件超过 MAX_NEW 判红，超过 SOFT_NEW 记入提示；i18n 目录豁免", () => {
	const baseline = { hard: {}, soft: ["src/known-soft.ts"] };
	const files = new Map([
		["src/over-hard.ts", MAX_NEW + 1],
		["src/new-soft.ts", SOFT_NEW + 10],
		["src/known-soft.ts", SOFT_NEW + 10],
	]);

	const res = evaluateFileSizes(files, baseline);
	assert.equal(res.failures.length, 1);
	assert.match(res.failures[0], /src\/over-hard\.ts/);
	assert.equal(res.hints.length, 1);
	assert.match(res.hints[0], /src\/new-soft\.ts/);
	assert.equal(isCheckedSourcePath("src/renderer/src/i18n/rendererCopy.zh-CN.ts"), false);
	assert.equal(isCheckedSourcePath("src/main/foo.ts"), true);
});

test("scoped 模式不报告未传文件的 releasable / stale，避免局部检查噪音", () => {
	const baseline = { hard: { "src/other.ts": 900, "src/deleted.ts": 700 }, soft: [] };
	const files = new Map([["src/touched.ts", 120]]);
	const res = evaluateFileSizes(files, baseline, { scoped: true });
	assert.deepEqual(res.failures, []);
	assert.deepEqual(res.releasable, []);
	assert.deepEqual(res.stale, []);
});

test("computeUpdatedBaseline 只收紧不放松，并把跌回 <=MAX_NEW 的条目移出 hard", () => {
	const baseline = {
		hard: {
			"src/shrunk.ts": 900,
			"src/under-limit.ts": 650,
			"src/drifted-small.ts": 234,
			"src/grew-in-grace.ts": 800,
		},
		soft: [],
	};
	const files = new Map([
		["src/shrunk.ts", 850],
		["src/under-limit.ts", 520],
		["src/drifted-small.ts", 234],
		["src/grew-in-grace.ts", 820],
	]);

	const { nextBaseline, tightened, dropped } = computeUpdatedBaseline(files, baseline);
	assert.equal(nextBaseline.hard["src/shrunk.ts"], 850);
	assert.equal(nextBaseline.hard["src/grew-in-grace.ts"], 800, "缓冲内的增长不得自动抬高基线");
	assert.equal(nextBaseline.hard["src/under-limit.ts"], undefined);
	assert.equal(nextBaseline.hard["src/drifted-small.ts"], undefined);
	assert.ok(nextBaseline.soft.includes("src/under-limit.ts"));
	assert.deepEqual(tightened, [["src/shrunk.ts", 850]]);
	assert.deepEqual(dropped.sort(), ["src/drifted-small.ts", "src/under-limit.ts"]);
});

test("parseCliArgs 与 countLines 处理边界输入", () => {
	assert.deepEqual(parseCliArgs(["--files", "src/a.ts", "src/b.ts", "--verbose"]), {
		update: false,
		verbose: true,
		scopedPaths: ["src/a.ts", "src/b.ts"],
	});
	assert.equal(countLines(""), 0);
	assert.equal(countLines("a\nb\n"), 2);
	assert.equal(countLines("a\nb"), 2);
});
