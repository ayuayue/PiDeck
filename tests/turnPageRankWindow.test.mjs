import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：按名次取一页时，取回条数必须接近请求的 pageSize。
 *
 * 背景（实测）：跳转后窗口只有 2 轮、滚动条缩成一截。链路是
 *   readRecordMessagePage(before = rank + size, pageSize = size, { beforeRank })
 *     → readTurnPageCore(boundedBefore = rank + size, turnCount = size)
 *       → findTurnPageStart(entries, before, turnCount) → clampTurnWindowStart
 *         → slice(start, before)
 * 这里把最后两步单独钉住：给定 400 条（200 轮）消息，取「第 40 条之前、最多 40 轮」，
 * 必须拿到 40 条，而不是 3 条。
 *
 * 反面样本（能红）：把 turnCount 当成「消息条数」而不是「轮数」，或把 before 当成
 * 页首下标——两种写法都会让页变小一个数量级。
 */
const { findTurnPageStart, clampTurnWindowStart } = loadTsCommonJs("src/main/pi/sessionReader/sessionTurnWindow.ts");

/** 200 轮：每轮 1 条 user + 1 条 assistant。 */
const buildEntries = (rounds) => {
	const out = [];
	for (let i = 0; i < rounds; i += 1) {
		out.push({ id: "u" + i, role: "user" });
		out.push({ id: "a" + i, role: "assistant" });
	}
	return out;
};

const sliceCount = (entries, before, turnCount) => {
	const start = clampTurnWindowStart(findTurnPageStart(entries, before, turnCount), before);
	return Math.max(0, Math.min(entries.length, before) - start);
};

test("按名次取一页：before=40/size=40 轮 取到 20 轮 = 40 条（不足 40 轮，从会话头起）", () => {
	const entries = buildEntries(200);
	assert.equal(sliceCount(entries, 40, 40), 40);
});

test("靠近会话头也不塌成几条", () => {
	const entries = buildEntries(200);
	// 第 10 条之前最多 10 轮 = 20 条（不足 40 轮），从会话头起算
	assert.equal(sliceCount(entries, 10, 40), 10);
});

test("窗口上限只有几条时才是几条（对照：证明上一条不是恒等于 before）", () => {
	const entries = buildEntries(200);
	assert.equal(sliceCount(entries, 40, 1), 2);
});

test("跳到末尾：before=总长取满一页", () => {
	const entries = buildEntries(200);
	// 末尾：40 轮 × 2 条 = 80 条
	assert.equal(sliceCount(entries, entries.length, 40), 80);
});
