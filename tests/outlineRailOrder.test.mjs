import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：刻度（导轨）顺序必须等于「发送顺序」。
 *
 * 事故（2026-12 真机，用户原话「Goal 模式的消息一直是最后一条，这不符合我发送消息的顺序和轮次」）：
 * 还没写盘/目录还没刷新的 live 提问被一律追加到末尾，于是新发的提问排到了最后。
 *
 * 反面样本（能红）：把末尾改回 merged.concat([...loadedByKey.values()]) —— 第一条用例立即红。
 */

const load = () => loadTsCommonJs("src/renderer/src/components/session/timeline/outlineRailTicks.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));

const order = (merged) => plain(merged).map((item) => item.entryId ?? item.id);

test("未写盘的 live 提问按时间插到正确位置，不再排到最后", () => {
	const { mergeOutlineRailItems } = load();
	const directory = [
		{ entryId: "e1", messageTimestamp: 100, title: "第一问", time: "" },
		{ entryId: "e2", messageTimestamp: 200, title: "第二问", time: "" },
		{ entryId: "e3", messageTimestamp: 300, title: "第三问", time: "" },
	];
	// 用户刚发的这条（Goal 模式那条）：还没有 entryId，只有时间戳。
	const live = { id: "m-goal", role: "user", title: "Goal 模式那条", time: "", persistedTimestamp: 150 };
	const merged = mergeOutlineRailItems([live], directory);
	assert.deepEqual(order(merged), ["e1", "m-goal", "e2", "e3"]);
});

test("已写盘（有 entryId）的 live 项不重复，位置按目录", () => {
	const { mergeOutlineRailItems } = load();
	const directory = [
		{ entryId: "e1", messageTimestamp: 100, title: "第一问", time: "" },
		{ entryId: "e2", messageTimestamp: 200, title: "第二问", time: "" },
	];
	const merged = mergeOutlineRailItems(
		[
			{ id: "m1", entryId: "e1", role: "user", title: "第一问", time: "", persistedTimestamp: 100 },
			{ id: "m2", entryId: "e2", role: "user", title: "第二问", time: "", persistedTimestamp: 200 },
		],
		directory,
	);
	assert.deepEqual(order(merged), ["e1", "e2"]);
});

test("没有时间戳的 live 项：保持旧的「追加末尾」行为", () => {
	const { mergeOutlineRailItems } = load();
	const directory = [{ entryId: "e1", messageTimestamp: 100, title: "第一问", time: "" }];
	const merged = mergeOutlineRailItems([{ id: "m-x", role: "user", title: "无时间戳", time: "" }], directory);
	assert.deepEqual(order(merged), ["e1", "m-x"]);
});

test("多条未写盘提问：整体仍按时间升序", () => {
	const { mergeOutlineRailItems } = load();
	const directory = [
		{ entryId: "e1", messageTimestamp: 100, title: "第一问", time: "" },
		{ entryId: "e2", messageTimestamp: 400, title: "第四问", time: "" },
	];
	const merged = mergeOutlineRailItems(
		[
			{ id: "m-b", role: "user", title: "第三问", time: "", persistedTimestamp: 300 },
			{ id: "m-a", role: "user", title: "第二问", time: "", persistedTimestamp: 200 },
		],
		directory,
	);
	assert.deepEqual(order(merged), ["e1", "m-a", "m-b", "e2"]);
});
