/**
 * 空闲回收节拍与两个惰性 TTL cache 的联动（2026-12 长跑内存轮）。
 *
 * 两个 cache 的 TTL 只在 get/put 时判断；长期无人访问的条目即使早已过期也会一直留引用。
 * 这里用真实 hook + 真实 cache 模块跑 sandbox：不调用 get/put，只推进注入时钟并触发
 * 既有 idle 回收节拍，验证过期条目被释放、未过期条目保留；同时确认 visible 会话状态
 * 的引用与草稿没有被改动，unmount 后节拍不再执行。释放引用不等于实际 PSS 收益。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const START = 1_000_000;

function createFakeClock(start) {
	let now = start;
	class FakeDate extends Date {
		constructor(...args) {
			super(...(args.length > 0 ? args : [now]));
		}
		static now() {
			return now;
		}
	}
	return {
		Date: FakeDate,
		get now() {
			return now;
		},
		advance(ms) {
			now += ms;
		},
	};
}

function createFakeWindow() {
	const timers = new Map();
	let nextId = 1;
	return {
		window: {
			setInterval(callback, ms) {
				const id = nextId++;
				timers.set(id, { callback, ms });
				return id;
			},
			clearInterval(id) {
				timers.delete(id);
			},
		},
		get timerCount() {
			return timers.size;
		},
		intervalMs() {
			return timers.values().next().value?.ms;
		},
		fire() {
			for (const timer of [...timers.values()]) timer.callback();
		},
	};
}

function createHarness() {
	const clock = createFakeClock(START);
	const timers = createFakeWindow();
	const host = quickMessageHookHost();
	const load = createTsSandbox({
		stubs: { react: host.react, "../desktopApi": { desktopApi: { sessions: {} } } },
		globals: { Date: clock.Date, window: timers.window },
	});
	const atoms = load("src/renderer/src/atoms/index.ts");
	const tokenCache = load("src/renderer/src/components/agents/agentCodeTokenCache.ts");
	const factsCache = load("src/renderer/src/hooks/session/sessionProcessFactsCache.ts");
	const { useIdleSessionReclaim } = load("src/renderer/src/hooks/useIdleSessionReclaim.ts");
	const store = createStore();
	return {
		clock,
		timers,
		host,
		atoms,
		tokenCache,
		factsCache,
		store,
		mount() {
			host.render(() => useIdleSessionReclaim(store));
		},
	};
}

test("idle 节拍无需 get/put 即释放过期 cache，保留未过期项且不动 visible 状态", () => {
	const h = createHarness();
	const t0 = h.clock.now;
	const staleAt = t0 - h.atoms.SESSION_IDLE_EVICTION_MS * 2;

	const visibleMessages = Object.freeze([{ id: "m-visible", text: "权威消息" }]);
	const visibleEntry = { messages: visibleMessages, revision: 2, source: "disk", updatedAt: staleAt };
	const staleEntry = { messages: [{ id: "m-stale" }], revision: 1, source: "disk", updatedAt: staleAt };
	h.store.set(h.atoms.currentSessionIdAtom, "visible");
	h.store.set(h.atoms.sessionMessagesCacheAtom, { visible: visibleEntry, stale: staleEntry });
	const visibleDraft = Object.freeze({ visible: "还没发出去的草稿" });
	h.store.set(h.atoms.sessionDraftByIdAtom, { visible: visibleDraft });

	const tokenLines = [[{ content: "const answer = 42", offset: 0 }]];
	h.tokenCache.cacheTokens("code-key", tokenLines);
	const factEvents = [{ id: "e1", kind: "custom", timestamp: 1, summary: "过程事件" }];
	const coverage = { fromStart: true, chainComplete: true, readComplete: true, eventsTrimmed: false };
	h.factsCache.rememberProcessFacts("session-a", factEvents, coverage);

	h.mount();
	// mount 的首次 tick 会真实回收未受保护的 stale 消息缓存；visible 条目按引用保留。
	assert.equal(h.timers.timerCount, 1, "复用既有 idle 节拍，只注册一个 timer");
	assert.equal(h.timers.intervalMs(), 5 * 60 * 1000);
	assert.deepEqual(Object.keys(h.store.get(h.atoms.sessionMessagesCacheAtom)), ["visible"]);
	assert.equal(h.store.get(h.atoms.sessionMessagesCacheAtom).visible, visibleEntry);
	assert.equal(visibleEntry.messages, visibleMessages);
	// TTL 未到：两个 cache 都保留，且没有被 get/put 触碰。
	assert.equal(h.tokenCache.tokenCacheSize(), 1);
	assert.equal(h.factsCache.processFactsCacheSize(), 1);

	h.clock.advance(h.factsCache.SESSION_FACTS_CACHE_TTL_MS + 1);
	h.timers.fire();
	assert.equal(h.factsCache.processFactsCacheSize(), 0, "事实缓存过期后无需访问即释放");
	assert.equal(h.tokenCache.tokenCacheSize(), 1, "尚未到 TTL 的高亮缓存保留");

	h.clock.advance(h.tokenCache.TOKEN_CACHE_TTL_MS + 1);
	h.timers.fire();
	assert.equal(h.tokenCache.tokenCacheSize(), 0, "高亮缓存过期后无需访问即释放");
	assert.equal(h.factsCache.processFactsCacheSize(), 0);

	// visible 状态、草稿、聚焦会话都没有被 sweep 改动。
	assert.equal(h.store.get(h.atoms.sessionMessagesCacheAtom).visible, visibleEntry);
	assert.equal(h.store.get(h.atoms.sessionMessagesCacheAtom).visible.messages, visibleMessages);
	assert.equal(visibleMessages[0].text, "权威消息");
	assert.equal(visibleEntry.revision, 2);
	assert.equal(h.store.get(h.atoms.sessionDraftByIdAtom).visible, visibleDraft);
	assert.equal(h.store.get(h.atoms.currentSessionIdAtom), "visible");

	// stop 后节拍不再执行：新写入的条目即使过期也不会被后续 tick 清掉。
	h.tokenCache.cacheTokens("after-stop", [[{ content: "x", offset: 0 }]]);
	h.host.unmount();
	assert.equal(h.timers.timerCount, 0, "unmount 清理 timer");
	h.clock.advance(h.tokenCache.TOKEN_CACHE_TTL_MS + 1);
	h.timers.fire();
	assert.equal(h.tokenCache.tokenCacheSize(), 1);
});
