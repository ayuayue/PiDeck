import assert from "node:assert/strict";
import test from "node:test";

import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

// 采样重试与缺口记账是纯逻辑；注入假时钟与 sleep，测试不真的等待 0.5s/1s。
// vm 沙箱不继承宿主 Date，记账用 ISO 字符串时必须显式提供。
const { createSamplingStats, DEFAULT_SAMPLE_RETRY, describeError, isTransientProcessSampleError, MAX_RECORDED_GAPS, parseWindowsProcessTableOutput, ProcessTableParseError, ProcessTableReadError, readWithRetry, recordSampleMiss, recordSampleRead, samplingMetadata } = loadTsCommonJs("e2e/process-sampling.ts", {
	globals: { Date },
});

test("Windows System Idle Process PID 0 是合法进程表行", () => {
	const rows = parseWindowsProcessTableOutput(
		JSON.stringify([
			{ ProcessId: 0, ParentProcessId: 0, Name: "System Idle Process", WorkingSetSize: 0 },
			{ ProcessId: 42, ParentProcessId: 4, Name: "electron.exe", WorkingSetSize: 1024 },
		]),
	);
	assert.equal(rows.length, 2);
	assert.equal(rows[0].ProcessId, 0);
	assert.equal(rows[1].ProcessId, 42);
	assert.throws(() => parseWindowsProcessTableOutput('{"ProcessId":-1,"ParentProcessId":0}'));
	assert.throws(() => parseWindowsProcessTableOutput('{"ProcessId":1.5,"ParentProcessId":0}'));
});

function createFakeClock(start = 1_770_000_000_000) {
	let current = start;
	const sleeps = [];
	return {
		start,
		sleeps,
		now: () => current,
		advance: (ms) => {
			current += ms;
		},
		sleep: async (ms) => {
			sleeps.push(ms);
			current += ms;
		},
	};
}

function transientCause(message = "Command failed: powershell.exe ... CLR HRESULT 0x80004005") {
	return Object.assign(new Error(message), {});
}

// vm 沙箱用自己的 Array/Object 原型，strict deepEqual 会因此判不等；只比较结构时先转成本 realm 的纯数据。
const toPlain = (value) => JSON.parse(JSON.stringify(value));

test("首次读取成功不重试，也不产生时间缺口", async () => {
	const clock = createFakeClock();
	let reads = 0;
	const outcome = await readWithRetry(
		() => {
			reads += 1;
			return "table";
		},
		{ sleep: clock.sleep, now: clock.now },
	);

	assert.equal(reads, 1);
	assert.equal(outcome.value, "table");
	assert.equal(outcome.attempts, 1);
	assert.equal(outcome.retries, 0);
	assert.deepEqual(toPlain(outcome.delaysMs), []);
	assert.deepEqual(clock.sleeps, []);

	const stats = createSamplingStats();
	assert.equal(recordSampleRead(stats, "s0", outcome), undefined);
	const meta = samplingMetadata(stats);
	assert.equal(meta.complete, true);
	assert.equal(meta.continuous, true);
	assert.equal(meta.timeGaps.count, 0);
	assert.equal(meta.samplesCaptured, 1);
	assert.match(meta.note, /无重试、无时间缺口/);
});

test("暂态失败按 0.5s/1s 重试且每次重新读取，成功记 recovered 时间缺口", async () => {
	const clock = createFakeClock();
	let reads = 0;
	const retryEvents = [];
	const outcome = await readWithRetry(
		() => {
			reads += 1;
			if (reads < 3) throw transientCause();
			return { rows: 2 };
		},
		{ label: "switch-1", sleep: clock.sleep, now: clock.now, onRetry: (event) => retryEvents.push(event) },
	);

	assert.equal(reads, 3);
	assert.equal(outcome.attempts, 3);
	assert.equal(outcome.retries, 2);
	assert.deepEqual(toPlain(outcome.delaysMs), [500, 1000]);
	assert.deepEqual(clock.sleeps, [500, 1000]);
	assert.deepEqual(
		retryEvents.map((event) => [event.attempt, event.maxAttempts, event.delayMs]),
		[
			[1, 3, 500],
			[2, 3, 1000],
		],
	);
	assert.deepEqual(outcome.value, { rows: 2 });

	const stats = createSamplingStats();
	const gap = recordSampleRead(stats, "switch-1", outcome);
	assert.equal(gap.recovered, true);
	assert.equal(gap.attempts, 3);
	assert.equal(gap.durationMs, 1500);
	const meta = samplingMetadata(stats);
	assert.equal(meta.complete, true);
	assert.equal(meta.continuous, false);
	assert.equal(meta.retries, 2);
	assert.equal(meta.retriedSamples, 1);
	assert.equal(meta.timeGaps.count, 1);
	assert.equal(meta.timeGaps.totalMs, 1500);
	assert.equal(meta.timeGaps.items[0].label, "switch-1");
	assert.match(meta.note, /覆盖不连续/);
});

test("非暂态失败立即明确失败，不重试也不当 0 计", async () => {
	const clock = createFakeClock();
	let reads = 0;
	const cause = Object.assign(new Error("spawnSync powershell.exe ENOENT"), { code: "ENOENT" });
	await assert.rejects(
		readWithRetry(
			() => {
				reads += 1;
				throw cause;
			},
			{ label: "loop-7", sleep: clock.sleep, now: clock.now },
		),
		(error) => {
			assert.ok(error instanceof ProcessTableReadError);
			assert.equal(error.name, "ProcessTableReadError");
			assert.equal(error.label, "loop-7");
			assert.equal(error.attempts, 1);
			assert.equal(error.transient, false);
			assert.deepEqual(toPlain(error.delaysMs), []);
			assert.match(error.message, /非暂态错误，未重试/);
			assert.match(error.message, /ENOENT/);
			return true;
		},
	);
	assert.equal(reads, 1);
	assert.deepEqual(clock.sleeps, []);

	const stats = createSamplingStats();
	const gap = recordSampleMiss(stats, "loop-7", new ProcessTableReadError({ label: "loop-7", attempts: 1, transient: false, startedAt: clock.start, failedAt: clock.start, delaysMs: [], cause }), clock.now());
	assert.equal(gap.recovered, false);
	assert.equal(gap.attempts, 1);
	assert.equal(gap.durationMs, 0);
	assert.equal(stats.samplesMissed, 1);
	assert.equal(stats.samplesCaptured, 0);
	assert.equal(samplingMetadata(stats).complete, false);
});

test("暂态错误重试耗尽后抛错并记账，不返回 0 或旧采样", async () => {
	const clock = createFakeClock();
	let reads = 0;
	await assert.rejects(
		readWithRetry(
			() => {
				reads += 1;
				throw transientCause("CLR HRESULT 80004005");
			},
			{ sleep: clock.sleep, now: clock.now },
		),
		(error) => {
			assert.equal(error.name, "ProcessTableReadError");
			assert.equal(error.attempts, 3);
			assert.equal(error.transient, true);
			assert.deepEqual(toPlain(error.delaysMs), [500, 1000]);
			assert.equal(error.failedAt - error.startedAt, 1500);
			assert.match(error.message, /尝试 3 次后仍失败/);
			return true;
		},
	);
	assert.equal(reads, 3);
	assert.deepEqual(clock.sleeps, [500, 1000]);

	const stats = createSamplingStats();
	const miss = new ProcessTableReadError({ label: "soak", attempts: 3, transient: true, startedAt: 0, failedAt: 1500, delaysMs: [500, 1000], cause: new Error("CLR HRESULT 80004005") });
	const gap = recordSampleMiss(stats, "soak", miss, 3000);
	assert.equal(gap.recovered, false);
	assert.equal(gap.durationMs, 1500);
	assert.equal(stats.retries, 2);
	assert.equal(stats.maxAttemptsUsed, 3);
	const meta = samplingMetadata(stats);
	assert.equal(meta.complete, false);
	assert.equal(meta.samplesMissed, 1);
	assert.equal(meta.samplesCaptured, 0);
	assert.match(meta.note, /运行必须判失败/);
});

test("只有暂态 exec / parse 失败被判定为可重试", () => {
	// execFileSync 可能把 UTF-16LE 的 PowerShell 错误按 UTF-8 解码，字符间夹 NUL。
	const clrMojibake = "/T\u0000R \u0000C\u0000L\u0000R\u0000 \u0000H\u0000R\u0000E\u0000S\u0000U\u0000L\u0000T\u0000 \u00008\u00000\u00000\u00000\u00004\u00000\u00000\u00000\u00005\u0000";

	assert.equal(isTransientProcessSampleError(new ProcessTableParseError("PowerShell 未返回输出")), true);
	assert.equal(isTransientProcessSampleError(Object.assign(new Error(`Command failed: powershell.exe ${clrMojibake}`), {})), true);
	assert.equal(isTransientProcessSampleError(Object.assign(new Error("spawnSync powershell.exe ETIMEDOUT"), { code: "ETIMEDOUT" })), true);
	assert.equal(isTransientProcessSampleError({ message: "killed", signal: "SIGTERM" }), true);
	// 非暂态：重试不会变好，必须立刻失败。
	assert.equal(isTransientProcessSampleError(Object.assign(new Error("spawnSync powershell.exe ENOENT"), { code: "ENOENT" })), false);
	assert.equal(isTransientProcessSampleError(Object.assign(new Error("spawnSync powershell.exe ENOBUFS"), { code: "ENOBUFS" })), false);
	assert.equal(isTransientProcessSampleError(new Error("Command failed: powershell.exe exit code 1")), false);
});

test("describeError 剥掉 NUL 交错的控制字符并限长", () => {
	assert.equal(describeError(Object.assign(new Error("a\u0000b\u0000c"), {})), "abc");
	assert.equal(describeError({ message: "  spaced\t\n out  " }), "spaced out");
	assert.equal(describeError({}), "unknown error");
	const long = describeError(new Error("x".repeat(1000)));
	assert.equal(long.length, 301);
	assert.equal(long.endsWith("…"), true);
});

test("解析 Windows 进程表输出：单对象 / 数组 / BOM 都能读", () => {
	const rows = parseWindowsProcessTableOutput(`\uFEFF${JSON.stringify([{ ProcessId: 10, ParentProcessId: 4, Name: "node.exe", WorkingSetSize: 1048576, PrivatePageCount: 524288, CommandLine: "node main.js" }])}`);
	assert.deepEqual(toPlain(rows), [{ ProcessId: 10, ParentProcessId: 4, Name: "node.exe", WorkingSetSize: 1048576, PrivatePageCount: 524288, CommandLine: "node main.js" }]);

	const single = parseWindowsProcessTableOutput(JSON.stringify({ ProcessId: 7, ParentProcessId: 1, Name: "electron.exe" }));
	assert.equal(single.length, 1);
	assert.equal(single[0].WorkingSetSize, 0);
	assert.equal(single[0].PrivatePageCount, 0);
	assert.equal(single[0].CommandLine, null);
});

test("空输出 / 截断 JSON / 空表 / 非法 pid 抛可重试的 parse 错误", () => {
	for (const raw of ["", "   ", "\uFEFF", "{ not json", "[]", "null"]) {
		assert.throws(
			() => parseWindowsProcessTableOutput(raw),
			(error) => {
				assert.ok(error instanceof ProcessTableParseError);
				assert.equal(error.name, "ProcessTableParseError");
				assert.match(error.message, /进程表输出解析失败/);
				return true;
			},
			`raw=${JSON.stringify(raw)}`,
		);
	}
	for (const row of [{ ProcessId: -1, ParentProcessId: 1 }, { ProcessId: "abc", ParentProcessId: 1 }, { ProcessId: 5, ParentProcessId: -1 }, "row"]) {
		assert.throws(() => parseWindowsProcessTableOutput(JSON.stringify([row])), ProcessTableParseError);
	}
});

test("缺口明细有上限，元数据大小不随采样数增长", () => {
	const stats = createSamplingStats();
	const miss = (index) => new ProcessTableReadError({ label: `miss-${index}`, attempts: 3, transient: true, startedAt: index * 1000, failedAt: index * 1000 + 1500, delaysMs: [500, 1000], cause: new Error("CLR HRESULT 80004005") });
	for (let index = 0; index < 60; index += 1) recordSampleMiss(stats, `miss-${index}`, miss(index), index * 1000 + 1500);

	const meta = samplingMetadata(stats);
	assert.equal(MAX_RECORDED_GAPS, 50);
	assert.equal(meta.timeGaps.count, 60);
	assert.equal(meta.timeGaps.recorded, 50);
	assert.equal(meta.timeGaps.omitted, 10);
	assert.equal(meta.timeGaps.totalMs, 90_000);
	assert.equal(meta.timeGaps.maxMs, 1500);
	assert.equal(meta.samplesMissed, 60);
	const size = JSON.stringify(meta).length;
	assert.ok(size < 20_000, `metadata size ${size}`);

	// 继续漏采时明细不再增长，只增加计数。
	for (let index = 60; index < 300; index += 1) recordSampleMiss(stats, `miss-${index}`, miss(index), index * 1000 + 1500);
	const later = samplingMetadata(stats);
	assert.equal(later.timeGaps.count, 300);
	assert.equal(later.timeGaps.recorded, 50);
	assert.equal(later.timeGaps.omitted, 250);
	assert.ok(JSON.stringify(later).length < 20_000);
});

test("默认重试策略与文档一致：最多 3 次、间隔 0.5s/1s", () => {
	assert.equal(DEFAULT_SAMPLE_RETRY.maxAttempts, 3);
	assert.deepEqual([...DEFAULT_SAMPLE_RETRY.delaysMs], [500, 1000]);
	assert.deepEqual(toPlain(createSamplingStats().policy), { maxAttempts: 3, delaysMs: [500, 1000] });
});
