import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：新索引层在「轮次起点、按轮取窗、取尾窗」三件事上与既有实现逐项同义；
 * 新增的「按轮为中心取窗」满足可核对的性质（含锚点、连续、不越界）。
 *
 * 反面样本（能红）：把 runStarts 末尾的 items.length 漏掉 —— 第一组随机对照立刻红。
 */

const plain = (value) => JSON.parse(JSON.stringify(value));

const build = () => {
	const timeline = loadTsCommonJs("src/shared/timeline/timelineIndex.ts");
	const window = loadTsCommonJs("src/renderer/src/components/session/timeline/turnRenderWindow.ts");
	return { timeline, window };
};

let seed = 20261210;
const rand = () => {
	seed = (seed * 1103515245 + 12345) % 2147483648;
	return seed / 2147483648;
};

const makeItems = (length) => {
	const items = [];
	for (let i = 0; i < length; i += 1) {
		const roll = rand();
		if (roll < 0.25) items.push({ kind: "agent-run", id: "run-" + i, items: [] });
		else if (roll < 0.9) items.push({ kind: "message", id: "m-" + i });
		else items.push({ kind: "diagnostic", id: "d-" + i });
	}
	return items;
};

test("空列表：没有轮、没有窗口，也不抛", () => {
	const { timeline } = build();
	const index = timeline.buildTimelineIndex([]);
	assert.equal(index.runs.length, 0);
	assert.deepEqual(plain([...index.runStarts]), [0]);
	assert.deepEqual(plain(timeline.sliceRunWindow(index, [], 0, 5)), []);
	assert.deepEqual(plain(timeline.sliceTailWindow(index, [], 5)), []);
	assert.equal(timeline.runOfItem(index, "nope"), -1);
});

test("50 组随机列表：轮次起点与旧实现全等", () => {
	const { timeline, window } = build();
	for (let round = 0; round < 50; round += 1) {
		const items = makeItems(Math.floor(rand() * 60) + 1);
		const index = timeline.buildTimelineIndex(items);
		assert.deepEqual(plain([...index.runStarts]), plain([...window.buildAgentRunStarts(items)]), "第 " + round + " 组起点不一致");
	}
});

test("按轮取窗：与旧 sliceByRunStarts 全等（含越界与 0 轮）", () => {
	const { timeline, window } = build();
	for (let round = 0; round < 40; round += 1) {
		const items = makeItems(Math.floor(rand() * 80) + 1);
		const index = timeline.buildTimelineIndex(items);
		const starts = window.buildAgentRunStarts(items);
		for (const startRun of [-2, 0, 1, 3, 7, 20]) {
			for (const turns of [-1, 0, 1, 2, 6, 30]) {
				assert.deepEqual(plain(timeline.sliceRunWindow(index, items, startRun, turns).map((item) => item.id)), plain(window.sliceByRunStarts(items, starts, startRun, turns).map((item) => item.id)), "取窗不一致 round=" + round + " startRun=" + startRun + " turns=" + turns);
			}
		}
	}
});

test("取尾窗：与旧 sliceLastAgentRuns 全等", () => {
	const { timeline, window } = build();
	for (let round = 0; round < 40; round += 1) {
		const items = makeItems(Math.floor(rand() * 80) + 1);
		const index = timeline.buildTimelineIndex(items);
		for (const turns of [-1, 0, 1, 3, 12]) {
			assert.deepEqual(plain(timeline.sliceTailWindow(index, items, turns).map((item) => item.id)), plain(window.sliceLastAgentRuns(items, turns).map((item) => item.id)), "尾窗不一致 round=" + round + " turns=" + turns);
		}
	}
});

test("按轮为中心取窗：含锚点、连续、不越界", () => {
	const { timeline } = build();
	for (let round = 0; round < 40; round += 1) {
		const items = makeItems(Math.floor(rand() * 80) + 2);
		const index = timeline.buildTimelineIndex(items);
		if (index.runs.length === 0) continue;
		const anchorRun = Math.floor(rand() * index.runs.length);
		const sliced = timeline.sliceAroundRun(index, items, anchorRun, 2, 3);
		assert.ok(sliced && sliced.length > 0, "锚点轮必须取到内容");
		const firstId = sliced[0].id;
		const lastId = sliced[sliced.length - 1].id;
		const allIds = items.map((item) => item.id);
		assert.ok(allIds.indexOf(lastId) >= allIds.indexOf(firstId), "窗口必须连续且有序");
		const anchorStart = index.runs[anchorRun].start;
		assert.ok(allIds.indexOf(firstId) <= anchorStart && allIds.indexOf(lastId) >= anchorStart, "窗口必须包住锚点轮");
	}
});

test("runOfItem：提问 id 能定位回它所在轮，未知 id 返回 -1", () => {
	const { timeline } = build();
	for (let round = 0; round < 30; round += 1) {
		const items = makeItems(Math.floor(rand() * 60) + 2);
		const index = timeline.buildTimelineIndex(items);
		for (const run of index.runs) {
			if (!run.userMessageId) continue;
			assert.equal(timeline.runOfItem(index, run.userMessageId), run.runIndex, "提问定位错轮");
		}
		assert.equal(timeline.runOfItem(index, "definitely-missing"), -1);
	}
});
