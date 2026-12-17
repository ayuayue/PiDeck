import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const MIB = 1024 * 1024;

// e2e/*.ts 不进 typecheck，这里用与 tests/agent-runtime-state-performance.test.mjs
// 相同的方式转译后执行真模块，而不是只读源码做文本断言。
function loadModule(sourcePath) {
	const source = readFileSync(sourcePath, "utf8");
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true,
		},
	});
	const module = { exports: {} };
	const sandbox = { exports: module.exports, module, require };
	vm.runInNewContext(outputText, sandbox, { filename: sourcePath });
	return sandbox.module.exports;
}

const { buildProgressCheckpoint, createProgressPeaks, evaluatePhaseGate, gateBasisFor, mib, recordProgressPeak, summarizeSeries } = loadModule("e2e/memory-benchmark-report.ts");

function row(overrides = {}) {
	return {
		workingSetBytes: 0,
		rssBytes: 0,
		privateBytes: 0,
		processCount: 1,
		externalProcessCount: 0,
		externalNodeCount: 0,
		...overrides,
	};
}

const mibBytes = (value) => value * MIB;

test("gateBasisFor 按平台声明主门禁口径", () => {
	assert.equal(gateBasisFor("linux"), "pss");
	assert.equal(gateBasisFor("darwin"), "rss");
	assert.equal(gateBasisFor("win32"), "workingset");
	assert.equal(gateBasisFor("freebsd"), "workingset");
});

test("summarizeSeries 取 min/median/max/last 与进程计数峰值", () => {
	const summary = summarizeSeries([
		row({ workingSetBytes: mibBytes(100), rssBytes: mibBytes(110), privateBytes: mibBytes(10), processCount: 8, externalProcessCount: 2 }),
		row({ workingSetBytes: mibBytes(300), rssBytes: mibBytes(330), privateBytes: mibBytes(30), processCount: 12, externalProcessCount: 5, externalNodeCount: 1 }),
		row({ workingSetBytes: mibBytes(200), rssBytes: mibBytes(220), privateBytes: mibBytes(20), processCount: 10, externalProcessCount: 3 }),
	]);

	assert.equal(summary.samples, 3);
	// vm 沙箱里的对象原型与主 realm 不同，逐字段比较，避免深比较的原型约束。
	assert.equal(summary.workingSetMiB.min, 100);
	assert.equal(summary.workingSetMiB.median, 200);
	assert.equal(summary.workingSetMiB.max, 300);
	assert.equal(summary.workingSetMiB.last, 200);
	assert.equal(summary.rssMiB.min, 110);
	assert.equal(summary.rssMiB.median, 220);
	assert.equal(summary.rssMiB.max, 330);
	assert.equal(summary.rssMiB.last, 220);
	assert.equal(summary.privateMiB.median, 20);
	assert.equal(summary.privateMiB.max, 30);
	assert.equal(summary.maxProcessCount, 12);
	assert.equal(summary.maxExternalCount, 5);
	assert.equal(summary.maxExternalNodeCount, 1);
});

test("Linux 主门禁用 PSS，同时保留同阈值的 RSS 结果", () => {
	const gate = evaluatePhaseGate([row({ workingSetBytes: mibBytes(900), rssBytes: mibBytes(1100) })], 1000, "linux");

	assert.equal(gate.primary.metric, "pss");
	assert.equal(gate.primary.peakMiB, 900);
	assert.equal(gate.primary.pass, true);
	// 旧 RSS 门槛不能因为 PSS 通过而消失，也不能替换主门禁。
	assert.equal(gate.legacyRss.peakMiB, 1100);
	assert.equal(gate.legacyRss.pass, false);
	assert.equal(gate.legacyRss.targetMiB, 1000);
});

test("Linux PSS 超标时不会被 RSS 达标掩盖", () => {
	const gate = evaluatePhaseGate([row({ workingSetBytes: mibBytes(1100), rssBytes: mibBytes(900) })], 1000, "linux");

	assert.equal(gate.primary.metric, "pss");
	assert.equal(gate.primary.pass, false);
	assert.equal(gate.legacyRss.pass, true);
});

test("macOS 主门禁按 RSS 判定", () => {
	const gate = evaluatePhaseGate([row({ workingSetBytes: mibBytes(1200), rssBytes: mibBytes(800) })], 1000, "darwin");

	assert.equal(gate.primary.metric, "rss");
	assert.equal(gate.primary.peakMiB, 800);
	assert.equal(gate.primary.pass, true);
});

test("Windows 主门禁按 WorkingSet 判定", () => {
	const gate = evaluatePhaseGate([row({ workingSetBytes: mibBytes(1200), rssBytes: mibBytes(800) })], 1000, "win32");

	assert.equal(gate.primary.metric, "workingset");
	assert.equal(gate.primary.peakMiB, 1200);
	assert.equal(gate.primary.pass, false);
});

test("空序列不能按 0 字节放行", () => {
	const gate = evaluatePhaseGate([], 400, "linux");

	assert.equal(gate.primary.pass, false);
	assert.equal(gate.legacyRss.pass, false);
	assert.equal(summarizeSeries([]).samples, 0);
	assert.equal(mib(mibBytes(1.5)), 1.5);
});

function progressMeta(overrides = {}) {
	return {
		label: "soak",
		status: "running",
		startedAt: "2026-01-01T00:00:00.000Z",
		now: Date.parse("2026-01-01T01:30:00.000Z"),
		platform: "linux",
		versions: { electron: "43.8.7", chrome: "142.0.0.0", node: "24.13.0" },
		outMtime: "2026-01-01T00:00:00.000Z",
		configuredMinutes: 4320,
		completedSwitches: 0,
		completedLoops: 0,
		gateBasis: "pss",
		idleTargetMiB: 400,
		activeTargetMiB: 1024,
		pageErrors: [],
		...overrides,
	};
}

test("进度峰值 O(1) 增量维护，只保留最大值与最后值", () => {
	const peaks = createProgressPeaks();
	recordProgressPeak(peaks, row({ workingSetBytes: mibBytes(100), rssBytes: mibBytes(110), privateBytes: mibBytes(10), processCount: 8, externalProcessCount: 2 }));
	recordProgressPeak(peaks, row({ workingSetBytes: mibBytes(300), rssBytes: mibBytes(330), privateBytes: mibBytes(30), processCount: 12, externalProcessCount: 5 }));
	recordProgressPeak(peaks, row({ workingSetBytes: mibBytes(200), rssBytes: mibBytes(220), privateBytes: mibBytes(20), processCount: 10, externalProcessCount: 3 }));

	assert.equal(peaks.samples, 3);
	assert.equal(peaks.peakWorkingSetBytes, mibBytes(300));
	assert.equal(peaks.peakRssBytes, mibBytes(330));
	assert.equal(peaks.peakPrivateBytes, mibBytes(30));
	assert.equal(peaks.peakProcessCount, 12);
	assert.equal(peaks.peakExternalCount, 5);
	assert.equal(peaks.lastWorkingSetBytes, mibBytes(200));
	assert.equal(peaks.lastRssBytes, mibBytes(220));
	// 峰值容器本身不能积攒采样序列，否则 72 小时 soak 会二次复杂度。
	assert.equal(Object.values(peaks).filter(Array.isArray).length, 0);
});

test("长测 checkpoint 不随采样数增长，只报当前峰值", () => {
	const peaks = createProgressPeaks();
	for (let index = 0; index < 5000; index += 1) {
		recordProgressPeak(peaks, row({ workingSetBytes: mibBytes(600 + (index % 7)), rssBytes: mibBytes(700 + (index % 5)) }));
	}
	const checkpoint = buildProgressCheckpoint(progressMeta({ completedSwitches: 5000, completedLoops: 313 }), peaks);

	assert.equal(checkpoint.samples, 5000);
	assert.equal(checkpoint.completedSwitches, 5000);
	assert.equal(checkpoint.peakWorkingSetMiB, 606);
	assert.equal(checkpoint.lastWorkingSetMiB, 601);
	// 5000 个样本仍然只落一份常量大小的 JSON（没有 series/points 字段）。
	assert.ok(JSON.stringify(checkpoint).length < 3000);
	assert.equal("series" in checkpoint, false);
	assert.equal("points" in checkpoint, false);
});

test("running 检查点明确标 incomplete，不能充当最终通过", () => {
	const peaks = createProgressPeaks();
	recordProgressPeak(peaks, row({ workingSetBytes: mibBytes(900), rssBytes: mibBytes(1000) }));
	const checkpoint = buildProgressCheckpoint(progressMeta({ completedSwitches: 160, completedLoops: 10, pageErrors: ["boom"] }), peaks);

	assert.equal(checkpoint.status, "running");
	assert.equal(checkpoint.incomplete, true);
	assert.equal(checkpoint.verdict, "incomplete");
	assert.match(checkpoint.note, /NOT a final pass/);
	assert.equal(checkpoint.elapsedSec, 5400);
	assert.equal(checkpoint.elapsedMinutes, 90);
	assert.equal(checkpoint.configuredMinutes, 4320);
	assert.equal(checkpoint.gateBasis, "pss");
	assert.equal(checkpoint.peakWorkingSetMiB, 900);
	assert.equal(checkpoint.peakRssMiB, 1000);
	assert.equal(checkpoint.budget.idleMiB, 400);
	assert.equal(checkpoint.budget.activeMiB, 1024);
	assert.deepEqual([...checkpoint.pageErrors], ["boom"]);
	assert.equal("finalReportPath" in checkpoint, false);
});

test("completed 检查点保留 finalReportPath，failed 保留错误但仍 incomplete", () => {
	const peaks = createProgressPeaks();
	recordProgressPeak(peaks, row({ workingSetBytes: mibBytes(512), rssBytes: mibBytes(700) }));
	const completed = buildProgressCheckpoint(progressMeta({ status: "completed", completedSwitches: 2048, finalReportPath: ".tmp/memory-benchmark/soak-final.json" }), peaks);

	assert.equal(completed.status, "completed");
	assert.equal(completed.incomplete, false);
	assert.equal(completed.verdict, "final");
	assert.equal(completed.finalReportPath, ".tmp/memory-benchmark/soak-final.json");
	assert.equal(completed.peakWorkingSetMiB, 512);

	const failed = buildProgressCheckpoint(progressMeta({ status: "failed", completedSwitches: 640, error: "pageerror: boom" }), peaks);
	assert.equal(failed.status, "failed");
	assert.equal(failed.incomplete, true);
	assert.equal(failed.verdict, "incomplete");
	assert.equal(failed.error, "pageerror: boom");
	assert.equal(failed.peakWorkingSetMiB, 512);
});

test("时钟异常时 elapsed 不出现负值", () => {
	const peaks = createProgressPeaks();
	const checkpoint = buildProgressCheckpoint(progressMeta({ startedAt: "not-a-date" }), peaks);
	const skewed = buildProgressCheckpoint(progressMeta({ now: Date.parse("2025-12-31T23:00:00.000Z") }), peaks);

	assert.equal(checkpoint.elapsedSec, 0);
	assert.equal(checkpoint.elapsedMinutes, 0);
	assert.equal(skewed.elapsedSec, 0);
});

test("检查点透传采样缺口元数据，未提供时保持旧格式", () => {
	const peaks = createProgressPeaks();
	const sampling = {
		complete: false,
		continuous: false,
		samplesRequested: 2700,
		samplesCaptured: 2699,
		samplesMissed: 1,
		retries: 2,
		retriedSamples: 1,
		maxAttemptsUsed: 3,
		retryPolicy: { maxAttempts: 3, delaysMs: [500, 1000] },
		timeGaps: { count: 2, recorded: 2, omitted: 0, totalMs: 2500, maxMs: 1500, items: [] },
		note: "采样不完整：1 次进程表读取在重试后仍失败…",
	};
	const checkpoint = buildProgressCheckpoint(progressMeta({ status: "failed", sampling, error: "进程表采样失败" }), peaks);

	assert.equal(checkpoint.incomplete, true);
	assert.equal(checkpoint.sampling.complete, false);
	assert.equal(checkpoint.sampling.samplesMissed, 1);
	assert.equal(checkpoint.sampling.timeGaps.maxMs, 1500);

	const legacy = buildProgressCheckpoint(progressMeta(), peaks);
	assert.equal("sampling" in legacy, false);
});
