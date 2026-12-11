import { performance } from "node:perf_hooks";
// Node 24 原生加载纯 TS，避免旧函数在主 realm、新函数在 vm realm 的跨 realm 调用偏差。
import { planSessionCacheTrim, selectRetainedCacheEntryIds, selectByteBudgetEvictions } from "../src/renderer/src/atoms/session-cache-policy.ts";

function oldPlan(input) {
	const cacheIds = new Set(input.cacheIds);
	const ordered = [...input.lruIds.filter((id) => cacheIds.has(id)), ...input.cacheIds.filter((id) => !input.lruIds.includes(id))];
	const retainedIds = selectRetainedCacheEntryIds(ordered, input.protectedIds, input.limit);
	const trimmed = selectByteBudgetEvictions(retainedIds, input.bytesById, input.protectedIds, input.closedByteBudget);
	const retained = new Set(trimmed.retained);
	return { retained: trimmed.retained, evicted: ordered.filter((id) => !retained.has(id)) };
}

function workload(size, lruSize, protectedCount) {
	const cacheIds = Array.from({ length: size }, (_, index) => `session-${index}`);
	// 包含正常对齐的 LRU、多开保护会话，以及 touch 后只剩短 LRU 的旧键对齐。
	const lruIds = cacheIds.slice(0, lruSize).reverse();
	return {
		lruIds,
		cacheIds,
		protectedIds: new Set(cacheIds.slice(0, protectedCount)),
		limit: 8,
		bytesById: new Map(cacheIds.map((id) => [id, 1024])),
		closedByteBudget: 64 * 1024 * 1024,
	};
}

let checksum = 0;
function measure(fn, input, iterations) {
	const start = performance.now();
	for (let index = 0; index < iterations; index += 1) {
		const result = fn(input);
		checksum += result.retained.length + result.evicted.length;
	}
	return performance.now() - start;
}

// 在独立、非计时调用中测量实际 LRU 元素读取次数（Proxy 有额外开销，绝不参与耗时样本）。
function countLruReads(fn, input) {
	let reads = 0;
	const lruIds = new Proxy(input.lruIds, {
		get(target, key, receiver) {
			if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
			return Reflect.get(target, key, receiver);
		},
	});
	fn({ ...input, lruIds });
	return reads;
}

for (const [size, lruSize, protectedCount, iterations] of [
	[8, 8, 8, 100_000],
	[128, 128, 128, 20_000],
	[128, 8, 8, 20_000],
]) {
	const input = workload(size, lruSize, protectedCount);
	const samples = { old: [], new: [] };
	// 先对照一次完整返回值，再交错测量，降低固定先后顺序及热身偏差。
	const old = oldPlan(input);
	const actual = planSessionCacheTrim(input);
	if (JSON.stringify(old) !== JSON.stringify({ retained: [...actual.retained], evicted: [...actual.evicted] })) throw new Error("旧新结果不一致");
	measure(oldPlan, input, 2_000);
	measure(planSessionCacheTrim, input, 2_000);
	for (let round = 0; round < 9; round += 1) {
		const order = round % 2 === 0 ? ["old", "new"] : ["new", "old"];
		for (const label of order) samples[label].push(measure(label === "old" ? oldPlan : planSessionCacheTrim, input, iterations));
	}
	const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
	console.log(
		JSON.stringify({
			node: process.version,
			platform: process.platform,
			size,
			lruSize,
			protectedCount,
			iterations,
			rounds: 9,
			order: "交替 old/new",
			oldLruElementReads: countLruReads(oldPlan, input),
			newLruElementReads: countLruReads(planSessionCacheTrim, input),
			oldMedianMs: +median(samples.old).toFixed(2),
			newMedianMs: +median(samples.new).toFixed(2),
			changePercent: +((median(samples.new) / median(samples.old) - 1) * 100).toFixed(1),
			oldMs: samples.old.map((value) => +value.toFixed(2)),
			newMs: samples.new.map((value) => +value.toFixed(2)),
		}),
	);
}
