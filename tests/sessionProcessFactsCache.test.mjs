/**
 * sessionProcessFactsCache 单测 —— 条目/估算字节双预算、LRU、惰性 TTL 与不变量。
 *
 * 预算值是估算（UTF-16 字符 + 固定开销），不是实际堆/PSS 测量；这里只断言
 * 记账与淘汰行为，不对真实内存占用做任何断言。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	MAX_SESSION_FACTS_CACHE_BYTES,
	MAX_SESSION_FACTS_CACHE_ENTRIES,
	SESSION_FACTS_CACHE_TTL_MS,
	clearProcessFactsCache,
	createSessionProcessFactsCache,
	estimateProcessEventBytes,
	estimateProcessFactsBytes,
	getCachedProcessFacts,
	processFactsCacheBytes,
	processFactsCacheSize,
	rememberProcessFacts,
	sweepExpiredProcessFactsCache,
} from "../src/renderer/src/hooks/session/sessionProcessFactsCache.ts";

function makeCoverage(overrides = {}) {
	return { fromStart: true, chainComplete: true, readComplete: true, eventsTrimmed: false, ...overrides };
}

function makeEvent(id, overrides = {}) {
	return { id, kind: "custom", timestamp: 1_000, summary: `summary-${id}`, ...overrides };
}

const unitEvents = [makeEvent("e1")];
const unitCoverage = makeCoverage();
const unitBytes = estimateProcessFactsBytes(unitEvents, unitCoverage);

test("默认实例写入后可读回，clear 清空", () => {
	clearProcessFactsCache();
	const events = [makeEvent("a")];
	const coverage = makeCoverage({ readComplete: false, reason: "budget" });
	rememberProcessFacts("session-a", events, coverage);

	const cached = getCachedProcessFacts("session-a");
	assert.ok(cached);
	assert.equal(cached.events, events);
	assert.equal(cached.coverage, coverage);
	assert.equal(processFactsCacheSize(), 1);
	assert.ok(processFactsCacheBytes() > 0);

	clearProcessFactsCache();
	assert.equal(processFactsCacheSize(), 0);
	assert.equal(processFactsCacheBytes(), 0);
	assert.equal(getCachedProcessFacts("session-a"), undefined);
});

test("未命中返回 undefined（调用方照常发 IPC）", () => {
	assert.equal(getCachedProcessFacts("session-missing"), undefined);
});

test("字节估算随明细/提示词正文/工具清单增长，且不修改入参", () => {
	const base = makeEvent("p", { kind: "systemPrompt" });
	const withPrompt = makeEvent("p", {
		kind: "systemPrompt",
		prompt: { kind: "initial", text: "You are pi.", tools: ["read", "bash"] },
	});
	const withBiggerPrompt = makeEvent("p", {
		kind: "systemPrompt",
		prompt: {
			kind: "update",
			text: "You are pi.".repeat(50),
			tools: ["read", "bash"],
			toolsAdded: ["edit"],
			sectionsAdded: ["tools"],
		},
	});
	const withDetail = makeEvent("d", { detail: "x".repeat(4_000) });

	assert.ok(estimateProcessEventBytes(base) > 0);
	assert.ok(estimateProcessEventBytes(withPrompt) > estimateProcessEventBytes(base));
	assert.ok(estimateProcessEventBytes(withBiggerPrompt) > estimateProcessEventBytes(withPrompt));
	assert.ok(estimateProcessEventBytes(withDetail) > estimateProcessEventBytes(base));
	assert.ok(estimateProcessFactsBytes([withDetail], unitCoverage) > estimateProcessFactsBytes([base], unitCoverage));

	const frozenEvent = Object.freeze({
		id: "frozen",
		kind: "systemPrompt",
		timestamp: 2,
		summary: "s",
		prompt: Object.freeze({ kind: "initial", text: "abc", tools: Object.freeze(["read"]) }),
	});
	assert.ok(estimateProcessEventBytes(frozenEvent) > 0);
	assert.equal(frozenEvent.prompt.text, "abc");
	assert.deepEqual(frozenEvent.prompt.tools, ["read"]);
});

test("条目上限按 LRU 淘汰：get 命中会提位，最久未使用的先出", () => {
	const cache = createSessionProcessFactsCache({ maxEntries: 3, maxBytes: 1_000_000, ttlMs: 0 });
	cache.put("a", unitEvents, unitCoverage);
	cache.put("b", unitEvents, unitCoverage);
	cache.put("c", unitEvents, unitCoverage);

	// 读取 a 使其成为最近使用；随后 b 应是最久未使用的条目。
	assert.ok(cache.get("a"));
	cache.put("d", unitEvents, unitCoverage);

	assert.equal(cache.get("b"), undefined);
	assert.ok(cache.get("a"));
	assert.ok(cache.get("c"));
	assert.ok(cache.get("d"));
	assert.equal(cache.size(), 3);
});

test("字节预算超出时淘汰最旧条目，记账不重复", () => {
	const cache = createSessionProcessFactsCache({ maxEntries: 10, maxBytes: unitBytes * 2, ttlMs: 0 });
	cache.put("a", unitEvents, unitCoverage);
	cache.put("b", unitEvents, unitCoverage);
	assert.equal(cache.bytes(), unitBytes * 2);

	cache.put("c", unitEvents, unitCoverage);
	assert.equal(cache.size(), 2);
	assert.equal(cache.get("a"), undefined);
	assert.ok(cache.get("b"));
	assert.ok(cache.get("c"));
	assert.equal(cache.bytes(), unitBytes * 2);
});

test("单份事实超过总预算时不入缓存，也不清空既有条目", () => {
	const cache = createSessionProcessFactsCache({ maxEntries: 10, maxBytes: unitBytes * 4, ttlMs: 0 });
	cache.put("keep", unitEvents, unitCoverage);
	assert.equal(cache.get("keep").events, unitEvents);

	const huge = [makeEvent("huge", { detail: "x".repeat(200_000) })];
	assert.ok(estimateProcessFactsBytes(huge, unitCoverage) > unitBytes * 4);
	assert.equal(cache.put("huge", huge, unitCoverage), false);

	assert.equal(cache.get("huge"), undefined);
	assert.equal(cache.get("keep").events, unitEvents);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), unitBytes);
});

test("同 key 写入超预算：先撤旧账，不留下陈旧的小条目", () => {
	const cache = createSessionProcessFactsCache({ maxEntries: 10, maxBytes: unitBytes * 4, ttlMs: 0 });
	cache.put("same", unitEvents, unitCoverage);
	const huge = [makeEvent("huge", { detail: "x".repeat(200_000) })];
	assert.equal(cache.put("same", huge, unitCoverage), false);
	assert.equal(cache.get("same"), undefined);
	assert.equal(cache.size(), 0);
	assert.equal(cache.bytes(), 0);
});

test("同 key 更新只保留一份，并按新值重新记账", () => {
	const small = [makeEvent("k")];
	const large = [makeEvent("k", { detail: "a".repeat(2_000) })];
	const smallBytes = estimateProcessFactsBytes(small, unitCoverage);
	const largeBytes = estimateProcessFactsBytes(large, unitCoverage);
	assert.ok(largeBytes > smallBytes);

	const cache = createSessionProcessFactsCache({ maxEntries: 10, maxBytes: 1_000_000, ttlMs: 0 });
	assert.equal(cache.put("k", large, unitCoverage), true);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), largeBytes);

	assert.equal(cache.put("k", small, unitCoverage), true);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), smallBytes);
	assert.equal(cache.get("k").events, small);

	assert.equal(cache.put("k", large, unitCoverage), true);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), largeBytes);
	assert.equal(cache.get("k").events, large);
});

test("TTL 从写入时算，过期在 get/put 时惰性失效（不注册定时器）", () => {
	let now = 1_000;
	const cache = createSessionProcessFactsCache({ maxEntries: 10, maxBytes: 1_000_000, ttlMs: 100, now: () => now });
	cache.put("a", unitEvents, unitCoverage);

	now = 1_099;
	assert.ok(cache.get("a"));
	now = 1_100;
	assert.equal(cache.get("a"), undefined);
	assert.equal(cache.size(), 0);
	assert.equal(cache.bytes(), 0);

	cache.put("b", unitEvents, unitCoverage);
	const eventsC = [makeEvent("c")];
	now = 1_199;
	cache.put("c", eventsC, unitCoverage);
	now = 1_200;
	// put 时清理过期条目：b 已过期，c 尚未过期。
	cache.put("d", unitEvents, unitCoverage);
	assert.equal(cache.get("b"), undefined);
	assert.equal(cache.get("c").events, eventsC);
	assert.equal(cache.get("d").events, unitEvents);
	assert.equal(cache.size(), 2);
});

test("sweepExpired 不依赖 get/put 释放过期条目，未过期条目及其引用保留", () => {
	let now = 10_000;
	const cache = createSessionProcessFactsCache({ maxEntries: 10, maxBytes: 1_000_000, ttlMs: 100, now: () => now });
	const expiredEvents = [makeEvent("expired")];
	const keptEvents = [makeEvent("kept")];
	cache.put("expired", expiredEvents, unitCoverage);
	now = 10_050;
	cache.put("kept", keptEvents, unitCoverage);

	now = 10_100;
	// 只 sweep，不做任何 get/put 触发惰性过期。
	assert.equal(cache.sweepExpired(), 1);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), estimateProcessFactsBytes(keptEvents, unitCoverage));
	assert.equal(cache.get("expired"), undefined);
	assert.equal(cache.get("kept").events, keptEvents);
	assert.equal(expiredEvents[0].summary, "summary-expired", "淘汰只释放缓存引用，不改调用方持有的对象");
});

test("sweepExpiredProcessFactsCache 可直接清理默认实例的过期条目", () => {
	clearProcessFactsCache();
	rememberProcessFacts("default-sweep", unitEvents, unitCoverage);
	assert.equal(processFactsCacheSize(), 1);

	assert.equal(sweepExpiredProcessFactsCache(Date.now() + SESSION_FACTS_CACHE_TTL_MS + 1), 1);
	assert.equal(processFactsCacheSize(), 0);
	assert.equal(processFactsCacheBytes(), 0);
	clearProcessFactsCache();
});

test("读命不续期：TTL 只从写入算", () => {
	let now = 5_000;
	const cache = createSessionProcessFactsCache({ maxEntries: 10, maxBytes: 1_000_000, ttlMs: 100, now: () => now });
	cache.put("a", unitEvents, unitCoverage);
	now = 5_090;
	assert.ok(cache.get("a"));
	now = 5_100;
	assert.equal(cache.get("a"), undefined);
});

test("ttlMs <= 0 关闭时间过期；maxEntries/maxBytes <= 0 时不入缓存", () => {
	const immortal = createSessionProcessFactsCache({ maxEntries: 1, maxBytes: 1_000_000, ttlMs: 0, now: () => 10 ** 9 });
	immortal.put("a", unitEvents, unitCoverage);
	assert.ok(immortal.get("a"));

	const disabledByEntries = createSessionProcessFactsCache({ maxEntries: 0, maxBytes: 1_000_000, ttlMs: 0 });
	assert.equal(disabledByEntries.put("a", unitEvents, unitCoverage), false);
	assert.equal(disabledByEntries.get("a"), undefined);

	const disabledByBytes = createSessionProcessFactsCache({ maxEntries: 10, maxBytes: 0, ttlMs: 0 });
	assert.equal(disabledByBytes.put("a", unitEvents, unitCoverage), false);
	assert.equal(disabledByBytes.size(), 0);
});

test("默认实例的预算常量有界，写入多于条目上限的会话后仍守约", () => {
	clearProcessFactsCache();
	assert.equal(MAX_SESSION_FACTS_CACHE_ENTRIES, 8);
	assert.ok(MAX_SESSION_FACTS_CACHE_BYTES > 0);
	assert.ok(SESSION_FACTS_CACHE_TTL_MS > 0);

	for (let i = 0; i < MAX_SESSION_FACTS_CACHE_ENTRIES * 3; i++) {
		rememberProcessFacts(`s-${i}`, [makeEvent(`e-${i}`)], unitCoverage);
	}
	assert.ok(processFactsCacheSize() <= MAX_SESSION_FACTS_CACHE_ENTRIES);
	assert.ok(processFactsCacheBytes() <= MAX_SESSION_FACTS_CACHE_BYTES);
	// 最近写入的会话仍命中（淘汰的是最旧的）。
	assert.ok(getCachedProcessFacts(`s-${MAX_SESSION_FACTS_CACHE_ENTRIES * 3 - 1}`));
	assert.equal(getCachedProcessFacts("s-0"), undefined);
	clearProcessFactsCache();
});

test("不同实例互不共享条目", () => {
	const first = createSessionProcessFactsCache({ maxEntries: 4, maxBytes: 1_000_000, ttlMs: 0 });
	const second = createSessionProcessFactsCache({ maxEntries: 4, maxBytes: 1_000_000, ttlMs: 0 });
	first.put("a", unitEvents, unitCoverage);
	assert.ok(first.get("a"));
	assert.equal(second.get("a"), undefined);
	second.put("a", unitEvents, unitCoverage);
	first.clear();
	assert.ok(second.get("a"));
	assert.equal(first.size(), 0);
});

test("缓存读写与淘汰不修改调用方的数组/覆盖范围（抽屉首帧按引用铺底）", () => {
	const events = Object.freeze([Object.freeze(makeEvent("frozen"))]);
	const coverage = Object.freeze(makeCoverage());
	const cache = createSessionProcessFactsCache({ maxEntries: 1, maxBytes: 1_000_000, ttlMs: 0 });

	cache.put("a", events, coverage);
	const cached = cache.get("a");
	assert.equal(cached.events, events);
	assert.equal(cached.coverage, coverage);
	cache.put("b", unitEvents, unitCoverage);
	assert.equal(cache.get("a"), undefined);
	assert.equal(events[0].summary, "summary-frozen");
	assert.equal(coverage.fromStart, true);
});
