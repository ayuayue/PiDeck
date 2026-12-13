/**
 * useProviderUsageEntry 真实 hook 周期轮询回归测试（无 DOM、确定性虚拟时钟）。
 *
 * 锁定 PR #708 审查发现的缺陷：
 * 轮询 effect 此前用一次性 setTimeout 且依赖未含 entry.fetchedAt，导致第 1 次到期刷新后
 * 不再续排，持续打开会话 15 分钟仍停在旧值。本测试组直接驱动真实 useProviderUsageEntry +
 * 真实 Jotai store，覆盖：
 * - 连续多个刷新周期（挂载 → 5m → 10m → 15m）持续更新且始终只留 1 个活跃定时器；
 * - Date.now() 未推进（同毫秒结算）时仍能靠查询结束回调续排；
 * - 多组件同时挂载共享 in-flight 并发去重，不发双倍 IPC；
 * - 手动刷新后按最新 fetchedAt 重置下一次倒计时；
 * - 卸载（含请求在途期间卸载）彻底清理定时器，零残留；
 * - intervalMinutes=0 时只做首查，不排轮询定时器。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const MINUTE = 60_000;

/** 确定性虚拟时钟（同步管理定时器时间线与可选的 Date.now 推进）。 */
function createFakeClock(initialNow = 1_700_000_000_000, { advanceDate = true } = {}) {
	let timerNow = initialNow;
	let nextId = 1;
	const timers = new Map();

	const setTimeout = (fn, delay = 0) => {
		const id = nextId++;
		timers.set(id, { id, fn, runAt: timerNow + Math.max(0, Number(delay) || 0) });
		return id;
	};
	const clearTimeout = (id) => {
		timers.delete(id);
	};

	/** 推进虚拟时间并依次触发所有到期定时器（每次触发后微任务让 Promise/React 重渲染落地）。 */
	async function advanceBy(ms, afterTick) {
		const target = timerNow + ms;
		while (true) {
			let earliest = null;
			for (const entry of timers.values()) {
				if (entry.runAt <= target && (!earliest || entry.runAt < earliest.runAt || (entry.runAt === earliest.runAt && entry.id < earliest.id))) {
					earliest = entry;
				}
			}
			if (!earliest) break;
			timers.delete(earliest.id);
			timerNow = earliest.runAt;
			earliest.fn();
			await flushMicrotasks();
			afterTick?.();
			await flushMicrotasks();
			afterTick?.();
		}
		timerNow = target;
	}

	return {
		get now() {
			return advanceDate ? timerNow : initialNow;
		},
		get activeTimers() {
			return timers.size;
		},
		setTimeout,
		clearTimeout,
		advanceBy,
	};
}

async function flushMicrotasks(rounds = 8) {
	for (let i = 0; i < rounds; i += 1) {
		await Promise.resolve();
	}
}

/** 构造隔离的真实 useProviderUsage 模块（真实 Jotai store + 多宿主渲染 + 虚拟时钟）。 */
function createUsageHookHarness({ fetchToolUsage, fetchUsage, listUsageProbeStates, advanceDate = true } = {}) {
	const clock = createFakeClock(1_700_000_000_000, { advanceDate });
	const store = createStore();
	class FakeDate extends Date {
		constructor(...args) {
			if (args.length === 0) super(clock.now);
			else super(...args);
		}
		static now() {
			return clock.now;
		}
	}

	const hosts = new Set();
	let activeHost = null;

	// 动态路由 React hook 到当前正在 render 的宿主实例（支持多组件同挂载测去重）。
	const reactProxy = new Proxy(
		{},
		{
			get(_target, prop) {
				if (activeHost && prop in activeHost.react) {
					return activeHost.react[prop];
				}
				return undefined;
			},
		},
	);

	const desktopApi = {
		acp: {
			fetchToolUsage: fetchToolUsage ?? (async () => ({ success: true, kind: "credits", credits: { windows: [{ key: "fiveHour", percent: 0 }] }, intervalMinutes: 5 })),
		},
		config: {
			fetchUsage: fetchUsage ?? (async () => ({ success: true, kind: "balance", balance: { value: 10, currency: "USD" }, intervalMinutes: 5 })),
			listUsageProbeStates: listUsageProbeStates ?? (async () => ({ providers: {}, errors: [] })),
		},
	};

	const setters = new Map();
	const jotaiStub = {
		useAtomValue: (atom) => store.get(atom),
		useSetAtom: (atom) => {
			let setter = setters.get(atom);
			if (!setter) {
				setter = (...args) => store.set(atom, ...args);
				setters.set(atom, setter);
			}
			return setter;
		},
	};

	const atoms = loadTsCommonJs("src/renderer/src/atoms/provider-usage-atoms.ts", {
		globals: { Date: FakeDate },
	});
	const mod = loadTsCommonJs("src/renderer/src/hooks/useProviderUsage.ts", {
		globals: {
			Date: FakeDate,
			window: {
				setTimeout: clock.setTimeout,
				clearTimeout: clock.clearTimeout,
			},
		},
		stubs: {
			react: reactProxy,
			jotai: jotaiStub,
			"../desktopApi": { desktopApi },
			"../atoms/provider-usage-atoms": atoms,
		},
	});

	function mount(renderFn) {
		const host = quickMessageHookHost();
		let lastValue;
		let mounted = true;
		const instance = {
			host,
			rerender() {
				if (!mounted) return lastValue;
				const prev = activeHost;
				activeHost = host;
				try {
					lastValue = host.render(renderFn);
				} finally {
					activeHost = prev;
				}
				return lastValue;
			},
			get value() {
				return lastValue;
			},
			unmount() {
				if (!mounted) return;
				mounted = false;
				hosts.delete(instance);
				const prev = activeHost;
				activeHost = host;
				try {
					host.unmount();
				} finally {
					activeHost = prev;
				}
			},
		};
		hosts.add(instance);
		instance.rerender();
		return instance;
	}

	function rerenderAll() {
		for (const instance of [...hosts]) instance.rerender();
	}

	async function settle() {
		await flushMicrotasks();
		rerenderAll();
		await flushMicrotasks();
		rerenderAll();
	}

	function cleanup() {
		for (const instance of [...hosts]) instance.unmount();
	}

	return { clock, mod, store, atoms, mount, rerenderAll, settle, cleanup };
}

test("Antigravity ACP 连续多个刷新周期（挂载 → 5m → 10m → 15m）持续轮询且始终保持单定时器", async () => {
	const percents = [10, 25, 40, 55];
	let calls = 0;
	const harness = createUsageHookHarness({
		fetchToolUsage: async () => {
			const percent = percents[calls++] ?? 99;
			return {
				success: true,
				kind: "credits",
				credits: { windows: [{ key: "fiveHour", group: "Gemini Models", percent }] },
				intervalMinutes: 5,
			};
		},
	});

	try {
		const consumer = harness.mount(() => harness.mod.useProviderUsageEntry("tool-agy-1", "acp"));
		await harness.settle();
		assert.equal(calls, 1, "初次挂载应触发第 1 次查询");
		assert.equal(consumer.value.result?.credits?.windows?.[0]?.percent, 10);
		assert.equal(harness.clock.activeTimers, 1, "首查完成后应排好下一轮定时器");

		await harness.clock.advanceBy(5 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 2, "5 分钟后应触发第 2 次查询");
		assert.equal(consumer.value.result?.credits?.windows?.[0]?.percent, 25);
		assert.equal(harness.clock.activeTimers, 1, "第 2 次查询完成后应继续保留 1 个待触发定时器");

		await harness.clock.advanceBy(5 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 3, "10 分钟后应触发第 3 次查询");
		assert.equal(consumer.value.result?.credits?.windows?.[0]?.percent, 40);
		assert.equal(harness.clock.activeTimers, 1);

		await harness.clock.advanceBy(5 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 4, "15 分钟后应触发第 4 次查询");
		assert.equal(consumer.value.result?.credits?.windows?.[0]?.percent, 55);
		assert.equal(harness.clock.activeTimers, 1);

		consumer.unmount();
		assert.equal(harness.clock.activeTimers, 0, "卸载后必须清掉定时器");
		await harness.clock.advanceBy(10 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 4, "卸载后不再触发查询");
	} finally {
		harness.cleanup();
	}
});

test("即使 Date.now 未推进（同毫秒结算）也能在连续周期内稳定续排并在卸载时清理", async () => {
	let calls = 0;
	const harness = createUsageHookHarness({
		advanceDate: false,
		fetchToolUsage: async () => {
			calls += 1;
			return { success: true, kind: "credits", credits: { windows: [{ key: "fiveHour", percent: calls * 10 }] }, intervalMinutes: 5 };
		},
	});

	try {
		const consumer = harness.mount(() => harness.mod.useProviderUsageEntry("tool-agy-1", "acp"));
		await harness.settle();
		assert.equal(calls, 1);
		assert.equal(harness.clock.activeTimers, 1);

		await harness.clock.advanceBy(5 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 2);
		assert.equal(harness.clock.activeTimers, 1);

		await harness.clock.advanceBy(10 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 4);
		assert.equal(harness.clock.activeTimers, 1);

		consumer.unmount();
		assert.equal(harness.clock.activeTimers, 0);
	} finally {
		harness.cleanup();
	}
});

test("双消费点（统计条 + 圆环弹层）同时挂载共享并发去重，不产生双倍 IPC", async () => {
	let calls = 0;
	const harness = createUsageHookHarness({
		fetchToolUsage: async () => {
			calls += 1;
			return { success: true, kind: "credits", credits: { windows: [{ key: "fiveHour", percent: calls * 5 }] }, intervalMinutes: 5 };
		},
	});

	try {
		const statsBar = harness.mount(() => harness.mod.useProviderUsageEntry("tool-agy-1", "acp"));
		const popover = harness.mount(() => harness.mod.useProviderUsageEntry("tool-agy-1", "acp"));
		await harness.settle();
		assert.equal(calls, 1, "双消费点首次挂载去重为 1 次 IPC");

		await harness.clock.advanceBy(5 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 2, "5 分钟轮询去重为 1 次 IPC");

		// 关闭圆环弹层，统计条继续轮询
		popover.unmount();
		assert.equal(harness.clock.activeTimers, 1);
		await harness.clock.advanceBy(5 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 3);

		statsBar.unmount();
		assert.equal(harness.clock.activeTimers, 0);
	} finally {
		harness.cleanup();
	}
});

test("手动刷新后按最新 fetchedAt 重置倒计时，不在原 5 分钟点重复撞查", async () => {
	let calls = 0;
	const harness = createUsageHookHarness({
		fetchToolUsage: async () => {
			calls += 1;
			return { success: true, kind: "credits", credits: { windows: [{ key: "fiveHour", percent: calls * 10 }] }, intervalMinutes: 5 };
		},
	});

	try {
		const consumer = harness.mount(() => ({
			entry: harness.mod.useProviderUsageEntry("tool-agy-1", "acp"),
			refresh: harness.mod.useProviderUsageRefresh(),
		}));
		await harness.settle();
		assert.equal(calls, 1);

		// 第 3 分钟手动刷新一次
		await harness.clock.advanceBy(3 * MINUTE, harness.rerenderAll);
		assert.equal(calls, 1);
		consumer.value.refresh("tool-agy-1", "acp");
		await harness.settle();
		assert.equal(calls, 2);
		assert.equal(harness.clock.activeTimers, 1);

		// 再过 3 分钟（总第 6 分钟，但距手动刷新仅 3 分钟）不应触发轮询
		await harness.clock.advanceBy(3 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 2);

		// 再过 2 分钟（距手动刷新满 5 分钟）触发第 3 次查询
		await harness.clock.advanceBy(2 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 3);
		assert.equal(harness.clock.activeTimers, 1);
	} finally {
		harness.cleanup();
	}
});

test("轮询请求在途期间卸载组件，请求结算后不遗留孤儿定时器", async () => {
	let calls = 0;
	let releaseSecond;
	const harness = createUsageHookHarness({
		fetchToolUsage: () => {
			calls += 1;
			if (calls === 1) {
				return Promise.resolve({ success: true, kind: "credits", credits: { windows: [{ key: "fiveHour", percent: 5 }] }, intervalMinutes: 5 });
			}
			return new Promise((resolve) => {
				releaseSecond = () => resolve({ success: true, kind: "credits", credits: { windows: [{ key: "fiveHour", percent: 15 }] }, intervalMinutes: 5 });
			});
		},
	});

	try {
		const consumer = harness.mount(() => harness.mod.useProviderUsageEntry("tool-agy-1", "acp"));
		await harness.settle();
		assert.equal(calls, 1);

		// 到 5 分钟发出第 2 次请求（挂起中）
		await harness.clock.advanceBy(5 * MINUTE, harness.rerenderAll);
		assert.equal(calls, 2);
		assert.equal(harness.clock.activeTimers, 0);

		// 在途期间卸载
		consumer.unmount();
		releaseSecond();
		await flushMicrotasks();
		assert.equal(harness.clock.activeTimers, 0, "卸载后在途请求结算不得再排新定时器");
	} finally {
		harness.cleanup();
	}
});

test("intervalMinutes=0 时只查首轮，不排任何轮询定时器", async () => {
	let calls = 0;
	const harness = createUsageHookHarness({
		fetchUsage: async () => {
			calls += 1;
			return { success: true, kind: "balance", balance: { value: 12, currency: "USD" }, intervalMinutes: 0 };
		},
		listUsageProbeStates: async () => ({
			providers: {
				deepseek: { enabled: true, configured: true, recognized: true, intervalMinutes: 0 },
			},
			errors: [],
		}),
	});

	try {
		harness.mount(() => harness.mod.useProviderUsageEntry("deepseek", "pi"));
		await harness.settle();
		assert.equal(calls, 1);
		assert.equal(harness.clock.activeTimers, 0);

		await harness.clock.advanceBy(15 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 1);
		assert.equal(harness.clock.activeTimers, 0);
	} finally {
		harness.cleanup();
	}
});

test("缓存仍新鲜时晚挂载的新消费点不重复首查，并按剩余新鲜时长对齐下一次轮询", async () => {
	let calls = 0;
	const harness = createUsageHookHarness({
		fetchToolUsage: async () => {
			calls += 1;
			return { success: true, kind: "credits", credits: { windows: [{ key: "fiveHour", percent: calls * 10 }] }, intervalMinutes: 5 };
		},
	});

	try {
		const statsBar = harness.mount(() => harness.mod.useProviderUsageEntry("tool-agy-1", "acp"));
		await harness.settle();
		assert.equal(calls, 1);

		// 2 分钟后打开圆环弹层：缓存仍新鲜，不应触发 mount 查询
		await harness.clock.advanceBy(2 * MINUTE, harness.rerenderAll);
		const popover = harness.mount(() => harness.mod.useProviderUsageEntry("tool-agy-1", "acp"));
		await harness.settle();
		assert.equal(calls, 1);

		// 卸载统计条，仅保留晚挂载的弹层；再过 3 分钟（距首查满 5 分钟）应准点触发第 2 次查询
		statsBar.unmount();
		assert.equal(harness.clock.activeTimers, 1);
		await harness.clock.advanceBy(3 * MINUTE, harness.rerenderAll);
		await harness.settle();
		assert.equal(calls, 2);
		assert.equal(popover.value.result?.credits?.windows?.[0]?.percent, 20);
		assert.equal(harness.clock.activeTimers, 1);
	} finally {
		harness.cleanup();
	}
});
