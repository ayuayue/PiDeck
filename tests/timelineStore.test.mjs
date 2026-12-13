import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：滑动窗口（startRun + turns）是纯值，所有取窗只经过 slice；
 * 平移、夹紧、以锚点取窗的性质可逐条核对，并与旧 sliceTailWindow 逐项一致。
 *
 * 反面样本（能红）：把 clampWindow 写成「只夹 turns 不夹 startRun」——
 * 平移越过两端后 startRun 变负，窗口会取到空数组，第 3 条断言立刻红。
 */

const load = () => {
	const store = loadTsCommonJs("src/shared/timeline/timelineStore.ts");
	const index = loadTsCommonJs("src/shared/timeline/timelineIndex.ts");
	return { store, index };
};

const plain = (value) => JSON.parse(JSON.stringify(value));

let seed = 424242;
const rand = () => {
	seed = (seed * 1103515245 + 12345) % 2147483648;
	return seed / 2147483648;
};

const makeItems = (length) => {
	const items = [];
	for (let i = 0; i < length; i += 1) {
		const roll = rand();
		if (roll < 0.22) items.push({ kind: "agent-run", id: "run-" + i, items: [] });
		else items.push({ kind: "message", id: "m-" + i });
	}
	return items;
};

test("空列表：没有轮，窗口退化为 0 轮，取窗为空", () => {
	const { store } = load();
	const timeline = new store.TimelineStore([]);
	assert.equal(timeline.runCount, 0);
	assert.deepEqual(plain(timeline.tailWindow(5)), { startRun: 0, turns: 0 });
	assert.deepEqual(plain(timeline.sliceTail(5)), []);
	assert.deepEqual(plain(timeline.windowEdges({ startRun: 0, turns: 0 })), { atStart: true, atEnd: true });
});

test("尾窗与旧 sliceTailWindow 逐项一致", () => {
	const { store, index } = load();
	for (let round = 0; round < 30; round += 1) {
		const items = makeItems(Math.floor(rand() * 70) + 1);
		const timeline = new store.TimelineStore(items);
		const legacy = index.buildTimelineIndex(items);
		for (const turns of [0, 1, 2, 5, 20, 200]) {
			assert.deepEqual(plain(timeline.sliceTail(turns).map((item) => item.id)), plain(index.sliceTailWindow(legacy, items, turns).map((item) => item.id)), "尾窗不一致 round=" + round + " turns=" + turns);
		}
	}
});

test("窗口平移：不越界、不平移出内容", () => {
	const { store } = load();
	const items = makeItems(40);
	const timeline = new store.TimelineStore(items);
	assert.ok(timeline.runCount > 2, "样本要有足够轮次");
	let window = timeline.tailWindow(3);
	for (let step = 0; step < 12; step += 1) {
		window = timeline.moveWindow(window, -1);
		const slice = timeline.slice(window);
		assert.equal(slice.length > 0, true, "平移后窗口不该取到空内容 step=" + step);
		const edges = timeline.windowEdges(window);
		if (edges.atStart) assert.equal(window.startRun, 0, "到起点后 startRun 必须为 0");
	}
	for (let step = 0; step < 20; step += 1) window = timeline.moveWindow(window, 2);
	const edges = timeline.windowEdges(window);
	assert.equal(edges.atEnd, true, "一直往后滑必须到末端");
	assert.ok(window.startRun + window.turns <= timeline.runCount, "窗口不能越过总轮数");
});

test("以锚点取窗：锚点轮始终在窗口内，轮数符合请求", () => {
	const { store } = load();
	for (let round = 0; round < 25; round += 1) {
		const items = makeItems(Math.floor(rand() * 60) + 3);
		const timeline = new store.TimelineStore(items);
		if (timeline.runCount === 0) continue;
		const anchor = Math.floor(rand() * timeline.runCount);
		const turns = Math.min(timeline.runCount, 2 + Math.floor(rand() * 4));
		const window = timeline.windowAroundRun(anchor, turns, 1);
		assert.ok(anchor >= window.startRun && anchor < window.startRun + window.turns, "锚点轮不在窗口内");
		assert.equal(window.turns, turns, "窗口轮数必须等于请求轮数（未触边界时）");
		assert.ok(window.startRun >= 0 && window.startRun + window.turns <= timeline.runCount, "窗口越界");
	}
});

test("clampWindow：非法输入一律夹成合法值", () => {
	const { store } = load();
	const timeline = new store.TimelineStore(makeItems(12));
	assert.deepEqual(plain(timeline.clampWindow({ startRun: -5, turns: 3 })), { startRun: 0, turns: 3 });
	assert.equal(timeline.clampWindow({ startRun: 999, turns: 3 }).startRun + 3 <= timeline.runCount, true);
	assert.deepEqual(plain(timeline.clampWindow({ startRun: 0, turns: -2 })), { startRun: 0, turns: 0 });
	const nanWindow = timeline.clampWindow({ startRun: Number.NaN, turns: Number.NaN });
	assert.equal(Number.isFinite(nanWindow.startRun) && Number.isFinite(nanWindow.turns), true);
});

test("runOf：与索引层的名次查询一致", () => {
	const { store, index } = load();
	const items = makeItems(50);
	const timeline = new store.TimelineStore(items);
	const legacy = index.buildTimelineIndex(items);
	for (const item of items) {
		assert.equal(timeline.runOf(item.id), index.runOfItem(legacy, item.id), "轮定位不一致 id=" + item.id);
	}
	assert.equal(timeline.runOf("missing-id"), -1);
});
