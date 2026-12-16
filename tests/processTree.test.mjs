import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { collectAncestorPids, collectFallbackExcludedPids, collectTreePids } = loadTsCommonJs("e2e/process-tree.ts");

const PROJECT = "C:/Temp/pideck-mem-bench-project";
const USER_DATA = "C:/Temp/pideck-mem-bench-userdata";
const MARKERS = [PROJECT, USER_DATA];

function row(pid, parentPid, commandLine = null, name = "node") {
	return { ProcessId: pid, ParentProcessId: parentPid, Name: name, CommandLine: commandLine };
}

function collect(table, rootPid, runnerPid = 20) {
	return collectTreePids(table, rootPid, MARKERS, {
		excludePids: collectFallbackExcludedPids(table, rootPid, runnerPid),
	});
}

function pids(mapOrSet) {
	return [...mapOrSet.keys()].sort((a, b) => a - b);
}

test("root 的全部真实后代按 parent 保留，marker 命中的 node/cmd 子进程也不例外", () => {
	const table = [
		row(5, 1, `cmd /c cd /d ${PROJECT} && npx playwright test`, "cmd"),
		row(20, 5, `node playwright test e2e/memory-process-tree-benchmark.spec.ts --project=${PROJECT}`),
		row(100, 20),
		row(101, 100, `node agent.js --cwd ${PROJECT}`),
		row(102, 101, `cmd /c ${USER_DATA}`, "cmd"),
		row(103, 102, "node worker.js"),
	];

	const attached = collect(table, 100);

	assert.deepEqual(pids(attached), [100, 101, 102, 103]);
	for (const pid of pids(attached)) assert.equal(attached.get(pid), "parent");
});

test("root 祖先 cmd 命中 marker 时不附加父 shell 下的测试 runner 与其他实例", () => {
	const table = [
		row(5, 1, `cmd /c cd /d ${PROJECT} && npx playwright test`, "cmd"),
		row(20, 5, "node playwright test e2e/memory-process-tree-benchmark.spec.ts"),
		row(100, 20),
		row(101, 100),
		// 同一个父 shell 下另一个 PiDeck 实例；它的命令行不带隔离路径，只因父 shell
		// 命中 marker，若把 cmd 当种子就会被整棵子树附加。
		row(60, 5, "electron.exe PiDeck"),
		row(61, 60, "node agent.js"),
		row(62, 61, "node unrelated-worker.js"),
	];

	const attached = collect(table, 100);

	assert.deepEqual(pids(attached), [100, 101]);
	for (const pid of [20, 5, 60, 61, 62]) assert.equal(attached.has(pid), false);

	// 即使调用方忘了传 excludePids，root 祖先也不能作为兜底种子。
	assert.deepEqual(pids(collectTreePids(table, 100, MARKERS)), [100, 101]);
});

test("测试 runner 自身命中 marker 时不附加 runner 及其无关子树", () => {
	const table = [
		row(5, 1, "cmd /c npx playwright test", "cmd"),
		row(20, 5, `node playwright test e2e/memory-process-tree-benchmark.spec.ts --project=${PROJECT}`),
		row(100, 20),
		row(101, 100),
		// runner 的另一个子进程：与本次 Electron root 无关。
		row(90, 20, "node other-playwright-worker.js"),
		row(91, 90),
	];

	const attached = collect(table, 100);

	assert.deepEqual(pids(attached), [100, 101]);
	for (const pid of [20, 5, 90, 91]) assert.equal(attached.has(pid), false);
});

test("挂在被排除 runner 下的 marker 子进程仍按自身命令行附加，但不带上兄弟实例", () => {
	const table = [
		row(5, 1, `cmd /c npx playwright test --project=${PROJECT}`, "cmd"),
		row(20, 5, "node playwright test e2e/memory-process-tree-benchmark.spec.ts"),
		row(100, 20),
		row(101, 100),
		// runner 下与本次 Electron root 无关的兄弟实例。
		row(90, 20, "node other-playwright-worker.js"),
		row(91, 90),
		// 挂在这个 runner 下、但不在 Electron 父链上的 marker 子进程。
		row(500, 20, `node agent.js --cwd ${PROJECT}`, "node"),
		row(501, 500, "node agent-child.js", "node"),
	];

	const attached = collect(table, 100);

	assert.deepEqual(pids(attached), [100, 101, 500, 501]);
	for (const pid of [5, 20, 90, 91]) assert.equal(attached.has(pid), false);
});

test("父链断裂的 marker 孤儿及其子树被附加，重复 marker 去重且不按进程名过滤", () => {
	const table = [
		row(100, 20),
		row(101, 100),
		row(20, 5, "node playwright test e2e/memory-process-tree-benchmark.spec.ts"),
		row(5, 1, `cmd /c npx playwright test --project=${PROJECT}`, "cmd"),
		// 父进程 999 已退出：父链断裂，只能靠隔离路径兜底。
		row(500, 999, `node agent.js --cwd ${PROJECT}`, "node"),
		// 自己也命中 marker：已被 500 的子树附加，不能再记一次。
		row(501, 500, `node child.js --cwd ${PROJECT}`, "node"),
		row(502, 501, `cmd /c ${USER_DATA}`, "cmd"),
		row(600, 998, "cmd /c unrelated", "cmd"),
		row(601, 600),
	];

	const attached = collect(table, 100);

	assert.deepEqual(pids(attached), [100, 101, 500, 501, 502]);
	assert.equal(attached.get(100), "parent");
	assert.equal(attached.get(101), "parent");
	assert.equal(attached.get(500), "commandline");
	assert.equal(attached.get(501), "commandline");
	assert.equal(attached.get(502), "commandline");
	assert.equal(attached.has(600), false);
	assert.equal(attached.has(601), false);
});

test("父链成环或父进程已退出时祖先收集会终止，并保护环上 shell 的子树", () => {
	const table = [
		row(100, 20),
		row(101, 100),
		row(20, 10, "node playwright test"),
		// 20 ↔ 10 成环：祖先遍历不能死循环。
		row(10, 20, `cmd /c npx playwright test --project=${PROJECT}`, "cmd"),
		row(60, 10, "electron.exe PiDeck"),
		row(61, 60, "node agent.js"),
	];

	assert.deepEqual(pids(collectAncestorPids(table, 100)), [10, 20]);
	assert.deepEqual(pids(collectFallbackExcludedPids(table, 100, 20)), [10, 20]);

	const attached = collect(table, 100);
	assert.deepEqual(pids(attached), [100, 101]);
	for (const pid of [10, 20, 60, 61]) assert.equal(attached.has(pid), false);

	// 父进程不在进程表（已退出）时祖先集合为空，不抛错。
	assert.deepEqual(pids(collectAncestorPids([row(300, 555)], 300)), []);
});

test("root 的父进程已退出时仍排除测试 runner 的祖先 shell", () => {
	const table = [
		row(5, 1, `cmd /c npx playwright test --project=${PROJECT}`, "cmd"),
		row(20, 5, "node playwright test e2e/memory-process-tree-benchmark.spec.ts"),
		// Electron main 的父 pid 已退出：root 自身祖先链断开。
		row(100, 777),
		row(101, 100),
		row(60, 5, "electron.exe PiDeck"),
		row(61, 60, "node agent.js"),
	];

	assert.deepEqual(pids(collectAncestorPids(table, 100)), []);
	assert.deepEqual(pids(collectFallbackExcludedPids(table, 100, 20)), [5, 20]);

	const attached = collect(table, 100);
	assert.deepEqual(pids(attached), [100, 101]);
	for (const pid of [5, 20, 60, 61]) assert.equal(attached.has(pid), false);
});

test("root 不在进程表中时仍然显式失败", () => {
	assert.throws(() => collectTreePids([row(1, 0)], 999, MARKERS), /Electron main pid 999 不在进程表中/);
});

test("空的 marker 不会匹配所有进程", () => {
	const table = [row(100, 1), row(101, 100), row(500, 999, "node agent.js", "node")];
	assert.deepEqual(pids(collectTreePids(table, 100, ["", ""])), [100, 101]);
});
