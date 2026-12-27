import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const loadPolicy = createTsSandbox();
const { planSessionCacheTrim, selectRetainedCacheEntryIds, selectByteBudgetEvictions, selectIdleCacheEntryIds, estimateSessionCacheEntryBytes, SESSION_IDLE_EVICTION_MS, SESSION_CACHE_CLOSED_ENTRY_BYTE_BUDGET } = loadPolicy("src/renderer/src/atoms/session-cache-policy.ts");

function oldPlan(input) {
	const cacheIds = new Set(input.cacheIds);
	const ordered = [...input.lruIds.filter((id) => cacheIds.has(id)), ...input.cacheIds.filter((id) => !input.lruIds.includes(id))];
	const retainedIds = selectRetainedCacheEntryIds(ordered, input.protectedIds, input.limit);
	const trimmed = selectByteBudgetEvictions(retainedIds, input.bytesById, input.protectedIds, input.closedByteBudget);
	const retained = new Set(trimmed.retained);
	return { retained: trimmed.retained, evicted: ordered.filter((id) => !retained.has(id)) };
}

function compare(input) {
	const actual = planSessionCacheTrim(input);
	const expected = oldPlan(input);
	assert.deepEqual([...actual.retained], [...expected.retained]);
	assert.deepEqual([...actual.evicted], [...expected.evicted]);
}

test("planSessionCacheTrim preserves ordering and duplicate/missing IDs", () => {
	compare({
		lruIds: ["b", "a", "b", "ghost", ""],
		cacheIds: ["a", "c", "c", "b", "", "orphan"],
		protectedIds: new Set(["b", "c"]),
		limit: 2,
		bytesById: new Map([
			["a", 20],
			["b", 50],
			["c", 50],
			["orphan", 20],
		]),
		closedByteBudget: 0,
	});
	compare({ lruIds: [], cacheIds: ["x", "x", "y"], protectedIds: new Set(), limit: -2, bytesById: new Map(), closedByteBudget: -1 });
	const largeIds = Array.from({ length: 40 }, (_, index) => `id-${index}`);
	compare({ lruIds: [...largeIds].reverse(), cacheIds: largeIds, protectedIds: new Set(largeIds), limit: 8, bytesById: new Map(), closedByteBudget: 0 });
});

test("planSessionCacheTrim preserves sparse inputs and numeric boundaries on both membership paths", () => {
	for (const length of [0, 8, 16, 17, 64]) {
		const lruIds = Array.from({ length }, (_, index) => `s-${index}`);
		if (length > 0) delete lruIds[0];
		const cacheIds = ["s-2", "s-1", "s-2", "unknown", ""];
		const input = {
			lruIds: Object.freeze(lruIds),
			cacheIds: Object.freeze(cacheIds),
			protectedIds: new Set(["s-2", "absent"]),
			bytesById: new Map([
				["s-1", 10],
				["s-2", Infinity],
				["unknown", NaN],
			]),
		};
		for (const limit of [-1, 0, 1.5, 8, Infinity, NaN]) {
			for (const closedByteBudget of [-1, 0, 10, Infinity, NaN]) compare({ ...input, limit, closedByteBudget });
		}
	}
});

test("planSessionCacheTrim has no stale membership after callers change the same arrays", () => {
	const input = { lruIds: Array.from({ length: 32 }, (_, index) => `s-${index}`), cacheIds: ["s-0", "orphan"], protectedIds: new Set(), limit: 1, bytesById: new Map(), closedByteBudget: 100 };
	assert.deepEqual([...planSessionCacheTrim(input).retained], ["s-0"]);
	input.lruIds[0] = "orphan";
	assert.deepEqual([...planSessionCacheTrim(input).retained], ["orphan"]);
	const result = planSessionCacheTrim(input);
	result.retained.push("poison");
	assert.deepEqual([...planSessionCacheTrim(input).retained], ["orphan"]);
});

test("planSessionCacheTrim matches the previous algorithm for randomized inputs", () => {
	let seed = 0x51c0ffee;
	const random = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 0x1_0000_0000;
	};
	const pick = (values) => values[Math.floor(random() * values.length)];
	for (let run = 0; run < 1500; run += 1) {
		const pool = ["a", "b", "c", "d", "", "missing"];
		const ids = () => Array.from({ length: Math.floor(random() * 80) }, () => pick(pool));
		const cacheIds = ids();
		const bytesById = new Map(pool.filter(() => random() < 0.7).map((id) => [id, Math.floor(random() * 100)]));
		compare({
			lruIds: ids(),
			cacheIds,
			protectedIds: new Set(pool.filter(() => random() < 0.35)),
			limit: Math.floor(random() * 12) - 2,
			bytesById,
			closedByteBudget: Math.floor(random() * 300) - 20,
		});
	}
});

test("selectIdleCacheEntryIds only drops unprotected entries past the idle window", () => {
	const now = 10_000_000;
	const idleMs = SESSION_IDLE_EVICTION_MS;
	const entries = [
		{ id: "stale", updatedAt: now - idleMs },
		{ id: "stale-older", updatedAt: now - idleMs * 3 },
		{ id: "fresh", updatedAt: now - idleMs + 1 },
		{ id: "just-written", updatedAt: now },
	];
	assert.deepEqual([...selectIdleCacheEntryIds({ entries, protectedIds: new Set(), idleMs, now })], ["stale", "stale-older"]);
	assert.deepEqual([...selectIdleCacheEntryIds({ entries, protectedIds: new Set(["stale"]), idleMs, now })], ["stale-older"]);
	assert.deepEqual([...selectIdleCacheEntryIds({ entries, protectedIds: new Set(entries.map((entry) => entry.id)), idleMs, now })], []);
});

test("selectIdleCacheEntryIds keeps the safe side of unknown age and clock skew", () => {
	const now = 5_000;
	const entries = [
		{ id: "future", updatedAt: now + 60_000 },
		{ id: "missing-time", updatedAt: undefined },
		{ id: "nan-time", updatedAt: Number.NaN },
		{ id: "infinite-time", updatedAt: Number.POSITIVE_INFINITY },
		{ id: "never-touched", updatedAt: 0 },
	];
	assert.deepEqual([...selectIdleCacheEntryIds({ entries, protectedIds: new Set(), idleMs: 1_000, now })], ["never-touched"]);
	// idleMs / now 非法时不判空闲（宁可多留一轮，也不能按坏时钟清活跃会话）
	for (const idleMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
		assert.deepEqual([...selectIdleCacheEntryIds({ entries, protectedIds: new Set(), idleMs, now })], []);
	}
	assert.deepEqual([...selectIdleCacheEntryIds({ entries, protectedIds: new Set(), idleMs: 1_000, now: Number.NaN })], []);
	assert.deepEqual([...selectIdleCacheEntryIds({ entries: [], protectedIds: new Set(), idleMs: 1_000, now })], []);
});

test("estimateSessionCacheEntryBytes counts nested meta strings and triggers closed byte budget eviction", () => {
	const bigOld = "a".repeat(700_000);
	const bigNew = "b".repeat(700_000);
	const detail = "c".repeat(10_000);
	const acpTool = {
		id: "t1",
		agentId: "acp:1",
		role: "tool",
		text: "edit",
		timestamp: 1,
		meta: {
			args: { filePath: "/repo/a.ts", oldText: bigOld, newText: bigNew },
			detailText: detail,
			fullText: "d".repeat(5_000),
		},
	};
	const estimated = estimateSessionCacheEntryBytes([acpTool]);
	assert.ok(estimated >= (bigOld.length + bigNew.length + detail.length) * 2, `expected meta strings counted, got ${estimated}`);
	// Repeated ACP-like sessions exceed the 64 MiB closed budget and evict oldest first.
	const perSession = estimateSessionCacheEntryBytes(Array.from({ length: 16 }, () => acpTool));
	const bytesById = new Map([
		["closed-new", perSession],
		["closed-old", perSession],
	]);
	assert.ok(perSession * 2 > SESSION_CACHE_CLOSED_ENTRY_BYTE_BUDGET);
	const evicted = selectByteBudgetEvictions(["closed-new", "closed-old"], bytesById, new Set(), SESSION_CACHE_CLOSED_ENTRY_BYTE_BUDGET);
	assert.deepEqual([...evicted.retained], ["closed-new"]);
	assert.deepEqual([...evicted.evicted], ["closed-old"]);
});
