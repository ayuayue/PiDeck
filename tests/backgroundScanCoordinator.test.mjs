import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

// BackgroundScanCoordinator：后台扫描去重/冷却/pending 合并的行为契约。
// 这是「展开项目卡顿」优化的核心安全阀——3 秒轮询触发不演变成并发重扫。

function loadCoordinator() {
	const source = readFileSync("src/main/sessions/BackgroundScanCoordinator.ts", "utf8");
	const output = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true,
		},
		fileName: "BackgroundScanCoordinator.ts",
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(
		output,
		{
			module,
			exports: module.exports,
			require: () => ({}),
			setTimeout,
			clearTimeout,
			Date,
			Map,
			Set,
		},
		{ filename: "BackgroundScanCoordinator.ts" },
	);
	return module.exports.BackgroundScanCoordinator;
}

test("a pending catalog request supersedes the prewarm callback instead of losing its completion notification", async () => {
	const coordinator = new BackgroundScanCoordinator(0);
	let release;
	let started = false;
	let prewarmRuns = 0;
	let notifications = 0;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	try {
		coordinator.schedule("project", async () => {
			prewarmRuns += 1;
			started = true;
			await gate;
		});
		await waitFor(() => started);
		coordinator.schedule("project", async () => {
			throw new Error("superseded pending callback must not run");
		});
		coordinator.schedule("project", async () => {
			notifications += 1;
		});
		release();
		await waitFor(() => notifications > 0);
		assert.equal(prewarmRuns, 1, "prewarm must not be repeated in place of the IPC refresh");
		assert.equal(notifications, 1);
	} finally {
		release();
		coordinator.dispose();
	}
});

test("a disposed in-flight task cannot clear or rerun a newly scheduled generation", async () => {
	const coordinator = new BackgroundScanCoordinator(0);
	let releaseOld;
	let releaseNew;
	let oldStarted = false;
	let newStarted = false;
	let unexpected = 0;
	let completed = 0;
	const oldGate = new Promise((resolve) => {
		releaseOld = resolve;
	});
	const newGate = new Promise((resolve) => {
		releaseNew = resolve;
	});
	try {
		coordinator.schedule("project", async () => {
			oldStarted = true;
			await oldGate;
		});
		await waitFor(() => oldStarted);
		coordinator.dispose();
		assert.equal(
			coordinator.schedule("project", async () => {
				newStarted = true;
				await newGate;
				completed += 1;
			}),
			true,
		);
		await waitFor(() => newStarted);
		releaseOld();
		await sleep(10);
		assert.equal(
			coordinator.schedule("project", async () => {
				unexpected += 1;
			}),
			false,
			"old finally must not remove the new in-flight marker",
		);
		coordinator.dispose();
		releaseNew();
		await waitFor(() => completed > 0);
		await sleep(10);
		assert.equal(unexpected, 0, "dispose drops all pending callbacks, even if old work settles later");
	} finally {
		releaseOld();
		releaseNew();
		coordinator.dispose();
	}
});

const BackgroundScanCoordinator = loadCoordinator();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 轮询等待条件成立（代替固定 sleep）：CI 全量并行时宏任务队列可能被抢占，
// 固定时长等待异步补跑会偶发 flaky（2026-09 实测 backgroundScan 并发用例在 CI 红）。
const waitFor = async (fn, timeoutMs = 1000, intervalMs = 2) => {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (fn()) return;
		await sleep(intervalMs);
	}
	throw new Error("waitFor timeout");
};

test("concurrent triggers for the same project collapse into one running scan + one pending rerun", async () => {
	const coordinator = new BackgroundScanCoordinator(0);
	let runs = 0;
	let resolveFirst;
	const firstGate = new Promise((r) => {
		resolveFirst = r;
	});
	const task = async () => {
		runs += 1;
		if (runs === 1) await firstGate; // 第一次扫描挂起，模拟慢扫描
	};

	assert.equal(coordinator.schedule("p1", task), true, "first trigger schedules");
	assert.equal(coordinator.schedule("p1", task), false, "second trigger during scan merges as pending");
	assert.equal(coordinator.schedule("p1", task), false, "third trigger also merges (no queue growth)");

	resolveFirst();
	await waitFor(() => runs >= 2); // 等第一次完成 + pending 补跑（不依赖固定时长）
	assert.equal(runs, 2, "pending reruns exactly once");

	coordinator.dispose();
});

test("different projects scan independently", async () => {
	const coordinator = new BackgroundScanCoordinator(0);
	const ran = [];
	const taskFor = (id) => async () => {
		ran.push(id);
	};
	coordinator.schedule("p1", taskFor("p1"));
	coordinator.schedule("p2", taskFor("p2"));
	await waitFor(() => ran.length >= 2);
	assert.deepEqual(ran.sort(), ["p1", "p2"]);
	coordinator.dispose();
});

test("cooldown delays a rescan that fires too soon after the previous completion", async () => {
	const coordinator = new BackgroundScanCoordinator(60);
	let runs = 0;
	const task = async () => {
		runs += 1;
	};

	coordinator.schedule("p1", task);
	await waitFor(() => runs >= 1); // 第一次完成
	assert.equal(runs, 1);

	coordinator.schedule("p1", task); // 立即再触发 → 应进入冷却延迟
	await sleep(20);
	assert.equal(runs, 1, "still within cooldown: must not have rescanned yet");
	await waitFor(() => runs >= 2); // 冷却结束后补跑

	coordinator.dispose();
});

test("dispose cancels pending cooldown timers", async () => {
	const coordinator = new BackgroundScanCoordinator(1000);
	let runs = 0;
	coordinator.schedule("p1", async () => {
		runs += 1;
	});
	coordinator.dispose();
	await sleep(30);
	assert.equal(runs, 0, "disposed coordinator never fires delayed scans");
});

test("dispose clears the scanning marker so a later schedule is not swallowed", async () => {
	// 回归：dispose 只清定时器/pending，不清 scanningProjects 的残留标记时，
	// 冷却等待期内 dispose 后再 schedule 会被判为“扫描中”合并进 pending，
	// 但已没有在跑循环会补跑它——项目永久卡在“扫描中”且永不扫描。
	const coordinator = new BackgroundScanCoordinator(10_000); // 长冷却：首调度停在延迟等待期
	let runs = 0;
	const task = async () => {
		runs += 1;
	};
	coordinator.schedule("p1", task);
	coordinator.dispose();

	// dispose 后重新调度必须能执行（true = 由本次调度执行扫描）
	const scheduled = coordinator.schedule("p1", task);
	assert.equal(scheduled, true, "schedule after dispose must not be merged into a dead pending queue");
	await waitFor(() => runs >= 1);
	coordinator.dispose();
});
