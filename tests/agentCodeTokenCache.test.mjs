/**
 * agentCodeTokenCache 单测 —— 条目/字节双预算、LRU、TTL 与巨型输入的真实运行时行为。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_TOKEN_CACHE_BYTES, MAX_TOKEN_CACHE_ENTRIES, TOKEN_CACHE_TTL_MS, cacheTokens, clearTokenCache, createTokenCache, estimateTokenLinesBytes, getCachedTokens, sweepExpiredTokenCache, tokenCacheBytes, tokenCacheSize } from "../src/renderer/src/components/agents/agentCodeTokenCache.ts";

function makeLines(content) {
	return [[{ content, offset: 0 }]];
}

function makeManyLines(count, content) {
	return Array.from({ length: count }, (_, index) => [{ content, offset: index }]);
}

test("cacheTokens 写入后可读回，clearTokenCache 清空冷缓存", () => {
	clearTokenCache();
	const lines = makeLines("const a = 1");
	cacheTokens("json\u0000{}", lines);
	assert.equal(getCachedTokens("json\u0000{}"), lines);
	assert.equal(tokenCacheSize(), 1);
	assert.ok(tokenCacheBytes() > 0);

	clearTokenCache();
	assert.equal(tokenCacheSize(), 0);
	assert.equal(tokenCacheBytes(), 0);
	assert.equal(getCachedTokens("json\u0000{}"), undefined);
});

test("未命中的 key 返回 undefined（调用方走完整高亮）", () => {
	assert.equal(getCachedTokens("nope\u0000nothing"), undefined);
});

test("默认缓存同时受条目数和估算字节预算约束", () => {
	clearTokenCache();
	const lines = makeLines("x");
	for (let i = 0; i < MAX_TOKEN_CACHE_ENTRIES * 2; i++) {
		cacheTokens(`k-${i}`, lines);
	}
	assert.ok(tokenCacheSize() <= MAX_TOKEN_CACHE_ENTRIES, `size=${tokenCacheSize()} 超过上限 ${MAX_TOKEN_CACHE_ENTRIES}`);
	assert.ok(tokenCacheBytes() <= MAX_TOKEN_CACHE_BYTES, `bytes=${tokenCacheBytes()} 超过预算 ${MAX_TOKEN_CACHE_BYTES}`);
	assert.ok(getCachedTokens(`k-${MAX_TOKEN_CACHE_ENTRIES * 2 - 1}`));
	clearTokenCache();
});

test("达到条目上限时按 LRU 淘汰最久未使用的条目", () => {
	const cache = createTokenCache({ maxEntries: 3, maxBytes: 1_000_000, ttlMs: 0 });
	cache.put("a", makeLines("a"));
	cache.put("b", makeLines("b"));
	cache.put("c", makeLines("c"));

	// 读取 a 使它成为最近使用；随后 b 应是最久未使用的条目。
	assert.ok(cache.get("a"));
	cache.put("d", makeLines("d"));

	assert.equal(cache.get("b"), undefined);
	assert.ok(cache.get("a"));
	assert.ok(cache.get("c"));
	assert.ok(cache.get("d"));
	assert.equal(cache.size(), 3);
});

test("字节预算超出时淘汰最旧条目，且记账不重复", () => {
	const lines = makeLines("0123456789");
	const unit = estimateTokenLinesBytes(lines);
	assert.ok(unit > 0);
	const cache = createTokenCache({ maxEntries: 10, maxBytes: unit * 2, ttlMs: 0 });

	cache.put("a", lines);
	cache.put("b", lines);
	assert.equal(cache.bytes(), unit * 2);

	cache.put("c", lines);
	assert.equal(cache.size(), 2);
	assert.equal(cache.get("a"), undefined);
	assert.ok(cache.get("b"));
	assert.ok(cache.get("c"));
	assert.equal(cache.bytes(), unit * 2);
});

test("单条超过总预算的巨型代码不进入缓存，也不清空既有条目", () => {
	const small = makeLines("x");
	const smallBytes = estimateTokenLinesBytes(small);
	const cache = createTokenCache({ maxEntries: 10, maxBytes: smallBytes * 4, ttlMs: 0 });
	cache.put("keep", small);
	assert.equal(cache.get("keep"), small);

	const huge = makeManyLines(5_000, "x".repeat(120));
	assert.ok(estimateTokenLinesBytes(huge) > smallBytes * 4);
	cache.put("huge", huge);

	assert.equal(cache.get("huge"), undefined);
	assert.equal(cache.get("keep"), small);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), smallBytes);
});

test("sweepExpired 不依赖 get/put 释放过期条目，未过期条目及其引用保留", () => {
	let now = 10_000;
	const cache = createTokenCache({ maxEntries: 10, maxBytes: 1_000_000, ttlMs: 100, now: () => now });
	const expired = makeLines("expired");
	const kept = makeLines("kept");
	cache.put("expired", expired);
	now = 10_050;
	cache.put("kept", kept);

	now = 10_100;
	// 只 sweep，不做任何 get/put 触发惰性过期。
	assert.equal(cache.sweepExpired(), 1);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), estimateTokenLinesBytes(kept));
	assert.equal(cache.get("expired"), undefined);
	assert.equal(cache.get("kept"), kept);
	assert.equal(expired[0][0].content, "expired", "淘汰只释放缓存引用，不改调用方持有的对象");
});

test("sweepExpiredTokenCache 可直接清理默认实例的过期条目", () => {
	clearTokenCache();
	cacheTokens("default-sweep", makeLines("z"));
	assert.equal(tokenCacheSize(), 1);

	assert.equal(sweepExpiredTokenCache(Date.now() + TOKEN_CACHE_TTL_MS + 1), 1);
	assert.equal(tokenCacheSize(), 0);
	assert.equal(tokenCacheBytes(), 0);
	clearTokenCache();
});

test("TTL 从写入时算，过期在 get/put 时惰性失效", () => {
	let now = 1_000;
	const cache = createTokenCache({ maxEntries: 10, maxBytes: 1_000_000, ttlMs: 100, now: () => now });
	cache.put("a", makeLines("a"));

	now = 1_099;
	assert.ok(cache.get("a"));
	now = 1_100;
	assert.equal(cache.get("a"), undefined);
	assert.equal(cache.size(), 0);

	cache.put("b", makeLines("b"));
	now = 1_199;
	cache.put("c", makeLines("c"));
	now = 1_200;
	// put 时清理过期条目：b 已过期，c 尚未过期。
	cache.put("d", makeLines("d"));
	assert.equal(cache.get("b"), undefined);
	assert.ok(cache.get("c"));
	assert.ok(cache.get("d"));
	assert.equal(cache.size(), 2);
});

test("相同 key 更新只保留一份，并按新值重新计算字节数", () => {
	const large = makeLines("a".repeat(512));
	const small = makeLines("b");
	const largeBytes = estimateTokenLinesBytes(large);
	const smallBytes = estimateTokenLinesBytes(small);
	assert.ok(largeBytes > smallBytes);

	const cache = createTokenCache({ maxEntries: 10, maxBytes: 1_000_000, ttlMs: 0 });
	cache.put("k", large);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), largeBytes);

	cache.put("k", small);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), smallBytes);
	assert.equal(cache.get("k"), small);

	// 再更新回较大值：预算记账应回到新值，而不是两份叠加。
	cache.put("k", large);
	assert.equal(cache.size(), 1);
	assert.equal(cache.bytes(), largeBytes);
	assert.equal(cache.get("k"), large);
});

test("缓存读写与淘汰不修改调用方的 token 对象", () => {
	const token = Object.freeze({ content: "const a = 1", offset: 0, light: "#111111", dark: "#eeeeee" });
	const lines = Object.freeze([Object.freeze([token])]);
	const cache = createTokenCache({ maxEntries: 1, maxBytes: 1_000_000, ttlMs: 0 });

	cache.put("a", lines);
	assert.equal(cache.get("a"), lines);
	cache.put("b", lines);
	assert.equal(cache.get("a"), undefined);
	assert.equal(cache.get("b"), lines);

	assert.equal(token.content, "const a = 1");
	assert.equal(token.light, "#111111");
	assert.equal(token.dark, "#eeeeee");
	assert.equal(lines[0][0], token);
});
