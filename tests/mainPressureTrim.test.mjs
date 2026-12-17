import assert from "node:assert/strict";
import test from "node:test";

import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

// 真实执行 mainPressureTrim.ts：stub electron 的 webContents 与 backgroundTrim 的
// 原生工厂，再注入 clock / timer / RSS / 回收函数。不等待真实计时器，也不启动 Electron。

const MODULE = "src/main/memory/mainPressureTrim.ts";
const MiB = 1024 * 1024;

function fakeContents({ audible = false, loading = false } = {}) {
	const state = { audible, loading };
	return {
		state,
		isCurrentlyAudible: () => state.audible,
		isLoading: () => state.loading,
	};
}

function fakeTimers() {
	let nextId = 1;
	const pending = new Map();
	const runs = [];
	return {
		runs,
		setInterval(run, ms) {
			const id = nextId++;
			runs.push(run);
			pending.set(id, { run, ms });
			return { id, unref() {} };
		},
		clearInterval(handle) {
			pending.delete(handle.id);
		},
		tick() {
			for (const { run } of [...pending.values()]) run();
		},
		get count() {
			return pending.size;
		},
	};
}

function makeHarness(overrides = {}) {
	const clock = { now: 1_000_000 };
	const timers = fakeTimers();
	const contents = overrides.contents ?? [];
	const state = {
		rss: 200 * MiB,
		statuses: overrides.statuses ?? ["idle"],
	};
	const calls = [];
	const warns = [];
	let loads = 0;
	const env = overrides.env ?? { PIDECK_MAIN_PRESSURE_TRIM: "1" };
	const platform = overrides.platform ?? "win32";

	const electron = { webContents: { getAllWebContents: () => contents.slice() } };
	const load = createTsSandbox({
		stubs: {
			electron,
			"./backgroundTrim": { windowsWorkingSetTrim: () => () => {} },
		},
	});
	const module = load(MODULE);

	const harness = {
		clock,
		calls,
		contents,
		state,
		timers,
		warns,
		get loads() {
			return loads;
		},
		start(extra = {}) {
			return module.startMainPressureTrim({
				platform,
				env,
				now: () => clock.now,
				readRss: () => state.rss,
				listAgentStatuses: () => state.statuses,
				loadTrim: () => {
					loads += 1;
					if (overrides.loadError) throw overrides.loadError;
					return (pid) => calls.push(pid);
				},
				setInterval: timers.setInterval,
				clearInterval: timers.clearInterval,
				warn: (message, error) => warns.push([message, error]),
				...extra,
			});
		},
	};
	return harness;
}

test("默认关闭与非 Windows 不建计时器、不加载原生、stop 可重复", () => {
	for (const scenario of [
		{ name: "win32 默认关闭", platform: "win32", env: {} },
		{ name: "linux 即使开关打开", platform: "linux", env: { PIDECK_MAIN_PRESSURE_TRIM: "1" } },
	]) {
		const harness = makeHarness(scenario);
		const stop = harness.start();
		harness.state.rss = 900 * MiB;
		harness.timers.tick();
		harness.timers.tick();
		assert.equal(harness.timers.count, 0, scenario.name);
		assert.equal(harness.loads, 0, scenario.name);
		assert.deepEqual(harness.calls, [], scenario.name);
		assert.doesNotThrow(() => {
			stop();
			stop();
		});
	}
});

test("阈值边界：连续两个 >=192MiB 的 tick 才回收，第一次不加载原生", () => {
	const harness = makeHarness();
	const stop = harness.start();

	harness.state.rss = 192 * MiB - 1;
	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "低于 192MiB 不回收");
	assert.equal(harness.loads, 0);

	harness.state.rss = 192 * MiB;
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "第一次达到阈值只累计，不回收");
	assert.equal(harness.loads, 0, "未到第二次不得加载原生");

	harness.timers.tick();
	assert.deepEqual(harness.calls, [process.pid], "只回收主进程自身");
	assert.equal(harness.loads, 1);
	stop();
});

test("RSS 回落会清零连续计数，需要重新连续两次", () => {
	const harness = makeHarness();
	const stop = harness.start();

	harness.state.rss = 300 * MiB;
	harness.timers.tick();
	harness.state.rss = 100 * MiB;
	harness.timers.tick();
	harness.state.rss = 300 * MiB;
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "回落之后只算一次高压 tick");

	harness.timers.tick();
	assert.deepEqual(harness.calls, [process.pid]);
	stop();
});

test("busy / 状态未知都算不明确空闲，并清零已累计的 tick", () => {
	const harness = makeHarness();
	const stop = harness.start();

	harness.state.statuses = ["idle", "running"];
	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "running 阻止回收");

	harness.state.statuses = undefined;
	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "状态未装配按未知处理");

	harness.state.statuses = ["idle"];
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "busy/unknown 已清零连续计数");
	harness.timers.tick();
	assert.deepEqual(harness.calls, [process.pid]);
	stop();
});

test("出声窗口阻止回收；解除后重新累计两次", () => {
	const window = fakeContents({ audible: true });
	const harness = makeHarness({ contents: [window] });
	const stop = harness.start();

	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "audible 窗口不允许回收");
	assert.equal(harness.loads, 0);

	window.state.audible = false;
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "恢复安静后重新累计");
	harness.timers.tick();
	assert.deepEqual(harness.calls, [process.pid]);
	stop();
});

test("加载中的窗口阻止回收；解除后重新累计两次", () => {
	const window = fakeContents({ loading: true });
	const harness = makeHarness({ contents: [window] });
	const stop = harness.start();

	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "loading 窗口不允许回收");

	window.state.loading = false;
	harness.timers.tick();
	assert.equal(harness.calls.length, 0, "加载完成后重新累计");
	harness.timers.tick();
	assert.deepEqual(harness.calls, [process.pid]);
	stop();
});

test("最少 5 分钟冷却；冷却结束后重新连续两次才可再次回收", () => {
	const harness = makeHarness();
	const stop = harness.start();

	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.calls.length, 1);

	// 冷却期内即使一直高压也不重复回收。
	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.calls.length, 1);

	harness.clock.now += 5 * 60_000 - 1;
	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.calls.length, 1, "差 1ms 仍在冷却期");

	harness.clock.now += 1;
	harness.timers.tick();
	assert.equal(harness.calls.length, 1, "冷却刚结束仍需第一次高压 tick");
	harness.timers.tick();
	assert.deepEqual(harness.calls, [process.pid, process.pid]);
	stop();
});

test("原生不可用只警告一次并停用计时器", () => {
	const harness = makeHarness({ loadError: new Error("koffi missing") });
	const stop = harness.start();

	harness.timers.tick();
	harness.timers.tick();
	assert.equal(harness.loads, 1);
	assert.equal(harness.warns.length, 1, "只警告一次");
	assert.equal(harness.timers.count, 0, "停用计时器");
	assert.deepEqual(harness.calls, []);

	harness.timers.tick();
	assert.equal(harness.loads, 1, "停用后不再尝试加载");
	assert.equal(harness.warns.length, 1);
	assert.doesNotThrow(() => {
		stop();
		stop();
	});
});

test("stop 幂等，且 clear 之后残留回调不会再回收", () => {
	const harness = makeHarness();
	const stop = harness.start();
	assert.equal(harness.timers.count, 1);

	stop();
	stop();
	assert.equal(harness.timers.count, 0);

	// 直接驱动已创建的回调，模拟事件循环里已排队的 tick。
	harness.timers.runs.forEach((run) => run());
	assert.deepEqual(harness.calls, []);
	assert.equal(harness.loads, 0);
});
