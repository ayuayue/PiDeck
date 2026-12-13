import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：跳表（Redis ZSET 语义）与「排序数组模型」逐步对照，零差异。
 *
 * 反面样本（能红）：把 add 里的 span 维护写错（少了 rank 差值），
 * rangeByRank 会漏条目或错位 —— 随机对照必然红。
 */

const plain = (value) => JSON.parse(JSON.stringify(value));

const loadIndex = () => loadTsCommonJs("src/shared/indexing/skipList.ts");

const model = new Map();

const orderCompare = (a, b) => (a.score !== b.score ? a.score - b.score : a.member < b.member ? -1 : a.member > b.member ? 1 : 0);

const sortedModel = () => [...model.entries()].map(([member, score]) => ({ member, score })).sort(orderCompare);

const modelRange = (start, stop) => {
	const all = sortedModel();
	if (all.length === 0) return [];
	const from = start < 0 ? Math.max(0, all.length + start) : start;
	const to = stop < 0 ? all.length + stop : stop;
	if (from > to || from >= all.length) return [];
	return all.slice(from, Math.min(to, all.length - 1) + 1);
};

test("空索引：没有名次、没有条目", () => {
	const { SkipListIndex } = loadIndex();
	const index = new SkipListIndex();
	assert.equal(index.size, 0);
	assert.equal(index.rankOf("nope"), -1);
	assert.equal(index.at(0), undefined);
	assert.deepEqual(plain(index.rangeByRank(0, -1)), []);
});

test("顺序与 Redis 一致：先分数后成员字典序", () => {
	const { SkipListIndex } = loadIndex();
	const index = new SkipListIndex();
	index.add("b", 2);
	index.add("a", 2);
	index.add("c", 1);
	assert.deepEqual(plain(index.toArray()), [
		{ member: "c", score: 1 },
		{ member: "a", score: 2 },
		{ member: "b", score: 2 },
	]);
	assert.equal(index.rankOf("a"), 1);
	assert.equal(index.at(-1)?.member, "b");
});

test("重复写同一成员同分数：不算新增", () => {
	const { SkipListIndex } = loadIndex();
	const index = new SkipListIndex();
	assert.equal(index.add("m", 5), true);
	assert.equal(index.add("m", 5), false);
	assert.equal(index.size, 1);
});

test("改分数：名次跟着变，总数不变", () => {
	const { SkipListIndex } = loadIndex();
	const index = new SkipListIndex();
	for (const member of ["a", "b", "c"]) index.add(member, 10);
	index.add("c", 1);
	assert.deepEqual(
		plain(index.toArray()).map((entry) => entry.member),
		["c", "a", "b"],
	);
	assert.equal(index.size, 3);
	assert.equal(index.rankOf("c"), 0);
});

test("随机 2000 次操作与数组模型逐步一致", () => {
	const { SkipListIndex } = loadIndex();
	const index = new SkipListIndex();
	model.clear();
	let seed = 20261210;
	const rand = () => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed / 2147483648;
	};
	const members = Array.from({ length: 300 }, (_, i) => "m" + i);
	for (let step = 0; step < 2000; step += 1) {
		const member = members[Math.floor(rand() * members.length)];
		if (rand() < 0.68) {
			const score = Math.floor(rand() * 101) - 50;
			index.add(member, score);
			model.set(member, score);
		} else {
			const existed = model.delete(member);
			const removed = index.remove(member);
			assert.equal(removed, existed, "remove 返回值与模型不一致（member=" + member + "）");
		}
		assert.equal(index.size, model.size, "第 " + step + " 步 size 不一致");
	}
	assert.deepEqual(plain(index.toArray()), sortedModel(), "全量顺序与模型不一致");
	for (let probe = 0; probe < 60; probe += 1) {
		const member = members[Math.floor(rand() * members.length)];
		const expected = sortedModel().findIndex((entry) => entry.member === member);
		assert.equal(index.rankOf(member), expected, "名次不一致（member=" + member + "）");
	}
	for (let probe = 0; probe < 60; probe += 1) {
		const start = Math.floor(rand() * 20) - 10;
		const stop = start + Math.floor(rand() * 40);
		assert.deepEqual(plain(index.rangeByRank(start, stop)), modelRange(start, stop), "名次区间不一致（" + start + "," + stop + "）");
	}
	const sorted = sortedModel();
	if (sorted.length > 2) {
		const min = sorted[0].score;
		const max = sorted[sorted.length - 1].score;
		assert.deepEqual(plain(index.rangeByScore(min, max)), sorted, "分数区间全量不一致");
	}
	assert.ok(index.maxLevel <= 32, "层数超过上限：" + index.maxLevel);
});

test("一万条顺序插入：层数受控、名次仍正确", () => {
	const { SkipListIndex } = loadIndex();
	const index = new SkipListIndex();
	for (let i = 0; i < 10000; i += 1) index.add("k" + i, i);
	assert.equal(index.size, 10000);
	assert.ok(index.maxLevel <= 32, "层数超过上限：" + index.maxLevel);
	assert.equal(index.rankOf("k0"), 0);
	assert.equal(index.rankOf("k9999"), 9999);
	assert.deepEqual(
		plain(index.rangeByRank(9998, -1)).map((entry) => entry.member),
		["k9998", "k9999"],
	);
	assert.deepEqual(
		plain(index.rangeByRank(-2, -1)).map((entry) => entry.member),
		["k9998", "k9999"],
	);
});
