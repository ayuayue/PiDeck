import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { collectWindowsProcessTree, collectWindowsTreePids, isWindowsProcessTableRetryable, readWindowsProcessSnapshot, WindowsProcessTableError } = loadTsCommonJs("e2e/windows-process-table.ts");

const SNAPSHOT_AT = 1_700_000_000_000;

function row(pid, parentPid, name = "node.exe") {
	return { pid, parentPid, name };
}

function memoryOk(pid, workingSetBytes, privateBytes = workingSetBytes / 2) {
	return { pid, status: "ok", workingSetBytes, privateBytes, peakWorkingSetBytes: workingSetBytes };
}

function memoryExited(pid, win32Error = 87) {
	return { pid, status: "exited", win32Error };
}

function memoryFailed(pid, win32Error = 5) {
	return { pid, status: "failed", win32Error };
}

/** 注入式 reader：记录实际被请求的 pid，绝不接触原生层。 */
function createReader({ rows, results, capturedAtMs = SNAPSHOT_AT }) {
	const requested = [];
	return {
		requested,
		reader: {
			kind: "fake:toolhelp32+psapi",
			readSnapshot() {
				return { rows, capturedAtMs };
			},
			readMemory(pids) {
				requested.push([...pids]);
				return pids.map((pid) => {
					const value = results[pid];
					if (!value) throw new Error(`测试未提供 pid ${pid} 的内存结果`);
					return value;
				});
			},
		},
	};
}

function expectWindowsError(fn, code) {
	let caught;
	try {
		fn();
	} catch (error) {
		caught = error;
	}
	assert.ok(caught, `预期抛出 ${code}`);
	assert.equal(caught.code, code, caught.message);
	assert.ok(caught instanceof WindowsProcessTableError, "错误类型必须是 WindowsProcessTableError");
	return caught;
}

const TREE_ROWS = [row(100, 1, "electron.exe"), row(101, 100, "node.exe"), row(102, 100, "electron.exe"), row(103, 102, "node.exe"), row(200, 1, "unrelated.exe")];
const TREE_RESULTS = {
	100: memoryOk(100, 1000),
	101: memoryOk(101, 2000),
	102: memoryOk(102, 3000),
	103: memoryOk(103, 4000),
	200: memoryOk(200, 5000),
};

test("只有父树 pid 与声明的 appMetric 补充 pid 会读内存，整表其余 pid 不碰", () => {
	const { reader, requested } = createReader({ rows: TREE_ROWS, results: TREE_RESULTS });
	const sample = collectWindowsProcessTree({
		rootPid: 100,
		// 101 已在父树里 → 不应被当成补充；200 在表里但不是后代 → 按 app-metric 补充；
		// 300 不在快照里 → 记录缺失，不读；100 是 root → 去重。
		extraPids: [100, 101, 200, 300],
		reader,
		now: () => SNAPSHOT_AT + 7,
	});

	assert.deepEqual(requested, [[100, 101, 102, 103, 200]], "只请求目标 pid，且按 pid 升序");
	assert.deepEqual(
		[...sample.attached.keys()].sort((a, b) => a - b),
		[100, 101, 102, 103, 200],
	);
	for (const pid of [100, 101, 102, 103]) assert.equal(sample.attached.get(pid), "parent");
	assert.equal(sample.attached.get(200), "app-metric");

	const meta = sample.metadata;
	assert.equal(meta.mode, "fake:toolhelp32+psapi");
	assert.equal(meta.tableProcessCount, 5);
	assert.equal(meta.treePidCount, 4);
	assert.equal(meta.targetPidCount, 5);
	// vm 沙箱里的 Array 与宿主原型不同，先展开成宿主数组再 deepEqual。
	assert.deepEqual([...meta.appMetricRequestedPids], [200, 300]);
	assert.deepEqual([...meta.appMetricSupplementPids], [200]);
	assert.deepEqual([...meta.appMetricPidsMissingFromSnapshot], [300]);
	assert.equal(meta.memoryReadCount, 5);
	assert.deepEqual([...meta.exitedDuringSample], []);

	// 全表仍然只有 pid/ppid/name：内存只在 memory map 里，未读的 200 以外进程没有 0 值。
	assert.equal(sample.rows.length, 5);
	assert.deepEqual(Object.keys(sample.rows[0]).sort(), ["name", "parentPid", "pid"]);
	assert.equal(sample.memory.get(200).workingSetBytes, 5000);
});

test("快照时间戳与读取完成时间分开记录，durationMs 由注入时钟决定", () => {
	const { reader } = createReader({ rows: TREE_ROWS, results: TREE_RESULTS });
	const sample = collectWindowsProcessTree({ rootPid: 100, reader, now: () => SNAPSHOT_AT + 7 });
	assert.equal(sample.snapshotAt, new Date(SNAPSHOT_AT).toISOString());
	assert.equal(sample.metadata.snapshotAtMs, SNAPSHOT_AT);
	assert.equal(sample.metadata.readFinishedAt, new Date(SNAPSHOT_AT + 7).toISOString());
	assert.equal(sample.metadata.durationMs, 7);
});

test("孤儿覆盖限制在 metadata 中显式声明为 not-covered，不静默消失", () => {
	const { reader } = createReader({ rows: TREE_ROWS, results: TREE_RESULTS });
	const meta = collectWindowsProcessTree({ rootPid: 100, reader, now: () => SNAPSHOT_AT }).metadata;
	assert.equal(meta.commandLineCoverage, "unavailable");
	assert.equal(meta.orphanCoverage, "not-covered");
	assert.match(meta.note, /孤儿/);
	assert.match(meta.note, /不携带命令行/);
	assert.match(meta.note, /孤儿不计入/);
});

test("主进程不在快照中 → ROOT_NOT_FOUND，且一次内存都不读", () => {
	const { reader, requested } = createReader({ rows: TREE_ROWS, results: TREE_RESULTS });
	const error = expectWindowsError(() => collectWindowsProcessTree({ rootPid: 999, reader, now: () => SNAPSHOT_AT }), "ROOT_NOT_FOUND");
	assert.equal(error.pid, 999);
	assert.deepEqual(requested, []);
	assert.equal(isWindowsProcessTableRetryable(error), true);
});

test("非法 root pid → INVALID_ROOT_PID", () => {
	const { reader } = createReader({ rows: TREE_ROWS, results: TREE_RESULTS });
	for (const rootPid of [0, -5, 1.5, Number.NaN]) {
		expectWindowsError(() => collectWindowsProcessTree({ rootPid, reader }), "INVALID_ROOT_PID");
	}
});

test("本树 pid 内存不可访问 → TREE_MEMORY_INACCESSIBLE，不按 0 放行", () => {
	const results = { ...TREE_RESULTS, 102: memoryFailed(102, 5) };
	const { reader } = createReader({ rows: TREE_ROWS, results });
	const error = expectWindowsError(() => collectWindowsProcessTree({ rootPid: 100, reader, now: () => SNAPSHOT_AT }), "TREE_MEMORY_INACCESSIBLE");
	assert.equal(error.pid, 102);
	assert.equal(error.win32Error, 5);
	assert.equal(isWindowsProcessTableRetryable(error), true);
});

test("主进程快照后退出 → ROOT_EXITED_DURING_SAMPLE", () => {
	const results = { ...TREE_RESULTS, 100: memoryExited(100) };
	const { reader } = createReader({ rows: TREE_ROWS, results });
	const error = expectWindowsError(() => collectWindowsProcessTree({ rootPid: 100, reader, now: () => SNAPSHOT_AT }), "ROOT_EXITED_DURING_SAMPLE");
	assert.equal(isWindowsProcessTableRetryable(error), true);
});

test("子进程快照后正常退出：从附加集合排除并单独计数，不产生 0 字节样本", () => {
	const results = { ...TREE_RESULTS, 103: memoryExited(103) };
	const { reader } = createReader({ rows: TREE_ROWS, results: { ...results, 200: undefined } });
	// 200 不是本次目标：目标只有父树，不需要它的结果。
	const sample = collectWindowsProcessTree({ rootPid: 100, reader, now: () => SNAPSHOT_AT });
	assert.deepEqual([...sample.metadata.exitedDuringSample], [103]);
	assert.equal(sample.attached.has(103), false);
	assert.equal(sample.memory.has(103), false);
	assert.equal(sample.metadata.memoryReadCount, 3);
	assert.equal(sample.metadata.targetPidCount, 4);
	for (const value of sample.memory.values()) assert.ok(value.workingSetBytes > 0, "退出进程不能被写成 0");
});

test("reader 漏掉目标 pid 或返回重复 pid → MEMORY_RESULT_INCOMPLETE", () => {
	const missingReader = {
		kind: "fake",
		readSnapshot: () => ({ rows: TREE_ROWS, capturedAtMs: SNAPSHOT_AT }),
		readMemory: (pids) => pids.slice(0, -1).map((pid) => memoryOk(pid, 1)),
	};
	expectWindowsError(() => collectWindowsProcessTree({ rootPid: 100, reader: missingReader }), "MEMORY_RESULT_INCOMPLETE");

	const duplicateReader = {
		kind: "fake",
		readSnapshot: () => ({ rows: TREE_ROWS, capturedAtMs: SNAPSHOT_AT }),
		readMemory: (pids) => [memoryOk(pids[0], 1), memoryOk(pids[0], 1), ...pids.slice(2).map((pid) => memoryOk(pid, 1))],
	};
	expectWindowsError(() => collectWindowsProcessTree({ rootPid: 100, reader: duplicateReader }), "MEMORY_RESULT_INCOMPLETE");
});

test("collectWindowsTreePids 处理重复 pid / 自环，不重复计数也不死循环", () => {
	const rows = [row(100, 1), row(101, 100), row(101, 100), row(102, 102), row(103, 102)];
	const tree = collectWindowsTreePids(rows, 100);
	assert.deepEqual(
		[...tree].sort((a, b) => a - b),
		[100, 101],
	);
	assert.equal(isWindowsProcessTableRetryable({ code: "ROOT_NOT_FOUND" }), false, "非本模块错误不判定为可重试");
});

test("win32 真实 Toolhelp 快照：本进程 pid/ppid 可读，WorkingSet 与 process.memoryUsage.rss 同量级，且只读本树", { skip: process.platform !== "win32" ? "仅 Windows 有 Toolhelp/psapi" : false }, () => {
	const snapshot = readWindowsProcessSnapshot();
	assert.ok(snapshot.rows.length > 10, `本机进程数异常：${snapshot.rows.length}`);
	const self = snapshot.rows.find((entry) => entry.pid === process.pid);
	assert.ok(self, "当前测试进程必须出现在 Toolhelp 快照里");
	assert.equal(self.parentPid, process.ppid);
	assert.match(self.name, /^node(\.exe)?$/i);

	const before = Date.now();
	const sample = collectWindowsProcessTree({ rootPid: process.pid });
	const after = Date.now();
	assert.equal(sample.memory.size, sample.metadata.treePidCount);
	assert.deepEqual([...sample.metadata.appMetricRequestedPids], []);
	assert.ok(sample.metadata.snapshotAtMs >= before && sample.metadata.snapshotAtMs <= after);
	assert.ok(sample.metadata.durationMs >= 0);

	const own = sample.memory.get(process.pid);
	assert.ok(own, "根进程内存必须读到，不能按 0 放行");
	const rss = process.memoryUsage.rss();
	assert.ok(own.workingSetBytes > 0 && rss > 0);
	// WorkingSetSize 与 Node 的 rss 都是工作集口径；允许页抖动/查询时间差。
	const ratio = own.workingSetBytes / rss;
	assert.ok(ratio > 0.75 && ratio < 1.25, `WorkingSet ${own.workingSetBytes} 与 rss ${rss} 偏差过大（ratio ${ratio}）`);
	assert.ok(own.privateBytes > 0 && own.privateBytes <= own.workingSetBytes + 64 * 1024 * 1024, "PrivateUsage 应与工作集同量级");
});
