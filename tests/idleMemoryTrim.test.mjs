import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

// 真实执行 idleMemoryTrim.ts：用 fake electron（app/webContents 都是 EventEmitter）提供
// 窗口与进程快照，用注入的 startBackgroundTrim 捕获 isIdle/getPids 回调，再直接驱动这些
// 回调验证装配行为。时间来自注入的 Date，不等待真实计时器，也不启动 Electron。

const MODULE = "src/main/memory/idleMemoryTrim.ts";
const MiB = 1024 * 1024;

function fakeContents({ audible = false, loading = false } = {}) {
	const contents = new EventEmitter();
	const state = { audible, loading };
	contents.state = state;
	contents.isCurrentlyAudible = () => state.audible;
	contents.isLoading = () => state.loading;
	return contents;
}

function makeHarness(options = {}) {
	const clock = { now: 1_760_000_000_000 };
	class FakeDate extends Date {
		static now() {
			return clock.now;
		}
	}

	const app = new EventEmitter();
	const contents = [...(options.contents ?? [])];
	// 新建窗口在真实 Electron 里会先进入 getAllWebContents()，再广播 web-contents-created。
	const openWindow = (contentsOptions) => {
		const window = fakeContents(contentsOptions);
		contents.push(window);
		harness.app.emit("web-contents-created", {}, window);
		return window;
	};
	let metrics = [];
	app.getAppMetrics = () => metrics;

	const webContents = { getAllWebContents: () => contents.slice() };
	const startCalls = [];
	const stops = [];
	const backgroundTrim = {
		startBackgroundTrim(isIdle, getPids) {
			startCalls.push({ isIdle, getPids });
			return () => stops.push("stop");
		},
	};
	const fakeProcess = {
		platform: options.platform ?? "win32",
		pid: options.pid ?? 4242,
		env: {},
	};

	const load = createTsSandbox({
		stubs: {
			electron: { app, webContents },
			"./backgroundTrim": backgroundTrim,
		},
		globals: { Date: FakeDate, process: fakeProcess },
	});
	const module = load(MODULE);

	const harness = {
		app,
		clock,
		openWindow,
		startCalls,
		stops,
		setMetrics(next) {
			metrics = next;
		},
		start(startOptions) {
			return module.startIdleMemoryTrim(startOptions);
		},
	};
	return harness;
}

function idleProbe(harness) {
	assert.equal(harness.startCalls.length, 1, "startBackgroundTrim 应只装配一次");
	return harness.startCalls[0].isIdle;
}

function pidsProbe(harness) {
	assert.equal(harness.startCalls.length, 1, "startBackgroundTrim 应只装配一次");
	// 沙箱里的数组字面量属于 vm realm，取回时转成本 realm 的数组再比较。
	return () => Array.from(harness.startCalls[0].getPids());
}

function emitInput(contents, type, modifiers = []) {
	contents.emit("input-event", {}, { type, modifiers });
}

test("启动即监视已有窗口，后创建的窗口也接入 input-event", () => {
	const existing = fakeContents();
	const harness = makeHarness({ contents: [existing] });

	harness.start();
	assert.equal(existing.listenerCount("input-event"), 1);
	assert.equal(harness.app.listenerCount("web-contents-created"), 1);

	const createdLater = harness.openWindow();
	assert.equal(createdLater.listenerCount("input-event"), 1);
});

test("空闲门槛 30s；statuses 未装配（undefined）、running、starting 都拦住回收", () => {
	const harness = makeHarness({ contents: [fakeContents()] });
	let statuses;
	const dispose = harness.start({ listAgentStatuses: () => statuses });

	harness.clock.now += 29_999;
	assert.equal(idleProbe(harness)(), false, "29.999s 未达 30s 门槛");

	harness.clock.now += 1;
	assert.equal(idleProbe(harness)(), false, "网关未装配（undefined）按非空闲");

	statuses = ["idle", "running"];
	assert.equal(idleProbe(harness)(), false, "running 回合需要内存");
	statuses = ["idle", "starting"];
	assert.equal(idleProbe(harness)(), false, "starting 回合需要内存");

	statuses = ["idle", "idle"];
	assert.equal(idleProbe(harness)(), true, "全部 idle 且满 30s 才回收");
	dispose();
});

test("未提供 listAgentStatuses 时同样按未就绪处理", () => {
	const harness = makeHarness({ contents: [fakeContents()] });
	const dispose = harness.start();
	harness.clock.now += 30_000;
	assert.equal(idleProbe(harness)(), false);
	dispose();
});

test("键盘、点击、按住拖动刷新空闲计时；纯 hover 不刷新", () => {
	const contents = fakeContents();
	const harness = makeHarness({ contents: [contents] });
	const dispose = harness.start({ listAgentStatuses: () => ["idle"] });

	harness.clock.now += 30_000;
	assert.equal(idleProbe(harness)(), true);

	// hover：已空闲 40s 时只有 mouseMove，不刷新时间戳。
	harness.clock.now += 10_000;
	emitInput(contents, "mouseMove");
	harness.clock.now += 19_999;
	assert.equal(idleProbe(harness)(), true, "hover 不得刷新空闲计时");

	// 键盘：刷新后需重新等满 30s。
	emitInput(contents, "keyDown");
	harness.clock.now += 29_999;
	assert.equal(idleProbe(harness)(), false, "keyDown 刷新空闲计时");
	harness.clock.now += 1;
	assert.equal(idleProbe(harness)(), true);

	// 点击：mouseDown 在交互集合内。
	emitInput(contents, "mouseDown");
	harness.clock.now += 29_999;
	assert.equal(idleProbe(harness)(), false, "mouseDown 刷新空闲计时");
	harness.clock.now += 1;
	assert.equal(idleProbe(harness)(), true);

	// 拖拽：mouseMove 本身不算交互，但 Electron 的按键修饰符表明正在拖。
	emitInput(contents, "mouseMove", ["leftbuttondown"]);
	harness.clock.now += 29_999;
	assert.equal(idleProbe(harness)(), false, "按住左键拖动刷新空闲计时");
	harness.clock.now += 1;
	assert.equal(idleProbe(harness)(), true);
	dispose();
});

test("出声或加载中的窗口（含后创建的）不允许回收", () => {
	const first = fakeContents();
	const harness = makeHarness({ contents: [first] });
	const dispose = harness.start({ listAgentStatuses: () => ["idle"] });

	harness.clock.now += 30_000;
	assert.equal(idleProbe(harness)(), true);

	first.state.audible = true;
	assert.equal(idleProbe(harness)(), false, "audible 窗口不回收");
	first.state.audible = false;
	first.state.loading = true;
	assert.equal(idleProbe(harness)(), false, "loading 窗口不回收");
	first.state.loading = false;

	const late = harness.openWindow({ loading: true });
	assert.equal(idleProbe(harness)(), false, "后创建的 loading 窗口同样拦住");
	late.state.loading = false;
	late.state.audible = true;
	assert.equal(idleProbe(harness)(), false, "后创建的 audible 窗口同样拦住");
	late.state.audible = false;
	assert.equal(idleProbe(harness)(), true);
	dispose();
});

test("Windows 只挑工作集大于 64MiB 的 Browser/Tab/GPU", () => {
	const harness = makeHarness({ platform: "win32", pid: 900 });
	const dispose = harness.start();
	harness.setMetrics([
		{ pid: 1, type: "Browser", memory: { workingSetSize: 64 * 1024 } },
		{ pid: 2, type: "Browser", memory: { workingSetSize: 64 * 1024 + 1 } },
		{ pid: 3, type: "Tab", memory: { workingSetSize: 200 * 1024 } },
		{ pid: 4, type: "GPU", memory: { workingSetSize: 65 * 1024 } },
		{ pid: 5, type: "Utility", memory: { workingSetSize: 300 * 1024 } },
		{ pid: 6, type: "Tab", memory: { workingSetSize: 63 * 1024 } },
	]);

	assert.deepEqual(pidsProbe(harness)(), [2, 3, 4]);
	dispose();
});

test("Windows 额外合并 listExtraPids 中的合法 PID 并吞掉枚举异常；Unix 忽略它", () => {
	const win = makeHarness({ platform: "win32", pid: 900 });
	let extra = [undefined, 0, -5, 1.5, 5555, 6666];
	const disposeWin = win.start({ listExtraPids: () => extra });
	win.setMetrics([{ pid: 3, type: "Tab", memory: { workingSetSize: 200 * 1024 } }]);
	assert.deepEqual(pidsProbe(win)(), [3, 5555, 6666]);

	const broken = makeHarness({ platform: "win32", pid: 900 });
	const disposeBroken = broken.start({
		listExtraPids: () => {
			throw new Error("boom");
		},
	});
	broken.setMetrics([{ pid: 4, type: "GPU", memory: { workingSetSize: 200 * 1024 } }]);
	assert.deepEqual(pidsProbe(broken)(), [4]);
	disposeWin();
	disposeBroken();

	const linux = makeHarness({ platform: "linux", pid: 777 });
	const disposeLinux = linux.start({ listExtraPids: () => [5555] });
	assert.deepEqual(pidsProbe(linux)(), [777]);
	disposeLinux();
});

test("Unix 只回收主进程 pid，不读 app metrics", () => {
	for (const platform of ["linux", "darwin"]) {
		const harness = makeHarness({ platform, pid: 777 });
		const dispose = harness.start();
		harness.setMetrics([
			{ pid: 11, type: "Browser", memory: { workingSetSize: 999 * MiB } },
			{ pid: 12, type: "Tab", memory: { workingSetSize: 999 * MiB } },
		]);
		assert.deepEqual(pidsProbe(harness)(), [777], platform);
		dispose();
	}
});

test("dispose 停止回收、移除所有监听；重复 dispose 安全", () => {
	const first = fakeContents();
	const harness = makeHarness({ contents: [first] });
	const dispose = harness.start({ listAgentStatuses: () => ["idle"] });
	const late = harness.openWindow();

	harness.clock.now += 30_000;
	assert.equal(idleProbe(harness)(), true);
	assert.equal(first.listenerCount("input-event"), 1);
	assert.equal(late.listenerCount("input-event"), 1);
	assert.equal(harness.app.listenerCount("web-contents-created"), 1);

	dispose();
	assert.equal(harness.stops.length, 1, "dispose 必须停止后台回收");
	assert.equal(first.listenerCount("input-event"), 0);
	assert.equal(late.listenerCount("input-event"), 0);
	assert.equal(harness.app.listenerCount("web-contents-created"), 0);

	// 已解除监视：dispose 之后再有输入，不能把空闲计时重新拉回 30s 以内。
	harness.clock.now += 1_000;
	emitInput(first, "keyDown");
	harness.clock.now += 29_000;
	assert.equal(idleProbe(harness)(), true, "dispose 后 input 监听必须失效");

	// 后创建的窗口也不再挂监听。
	const after = harness.openWindow();
	assert.equal(after.listenerCount("input-event"), 0);

	assert.doesNotThrow(() => dispose());
	assert.equal(first.listenerCount("input-event"), 0);
	assert.equal(late.listenerCount("input-event"), 0);
	assert.equal(harness.app.listenerCount("web-contents-created"), 0);
});
