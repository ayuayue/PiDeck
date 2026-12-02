import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { findAgentRunIndexByItemId } = loadTsCommonJs("src/renderer/src/components/session/timeline/turnRenderWindow.ts");

// 时间线已由 VirtualRunList 保留完整坐标空间，不再在组件内取锚点窗口。
// 仍须守住原来的性能约束：同一数组只建一次身份索引，换数组后重新索引。
test("同一轮次数组上的锚点查询复用索引，数组变化后重新定位", () => {
	let reads = 0;
	const track = (items) =>
		new Proxy(items, {
			get(target, key, receiver) {
				if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
				return Reflect.get(target, key, receiver);
			},
		});
	const items = track(
		Array.from({ length: 50 }, (_, index) => ({
			kind: "agent-run",
			id: `run-${index}`,
			items: [{ kind: "message", message: { id: `message-${index}`, meta: { entryId: `entry-${index}` } } }],
		})),
	);

	assert.equal(findAgentRunIndexByItemId(items, "entry-49"), 49);
	const indexedReads = reads;
	assert.ok(indexedReads >= items.length, "首次查询必须为输入建立索引");
	for (const index of [0, 25, 49]) {
		assert.equal(findAgentRunIndexByItemId(items, `entry-${index}`), index);
		assert.equal(findAgentRunIndexByItemId(items, `message-${index}`), index);
	}
	assert.equal(findAgentRunIndexByItemId(items, "missing"), -1);
	assert.equal(reads, indexedReads, "重复查询不得重新遍历数组");

	const prepended = track([{ kind: "message", message: { id: "new-message" } }, ...items]);
	const readsBeforeNewArray = reads;
	assert.equal(findAgentRunIndexByItemId(prepended, "entry-49"), 50);
	assert.equal(findAgentRunIndexByItemId(prepended, "new-message"), 0);
	assert.ok(reads > readsBeforeNewArray, "新数组不得复用旧位置索引");
	const reindexedReads = reads;
	assert.equal(findAgentRunIndexByItemId(prepended, "entry-0"), 1);
	assert.equal(reads, reindexedReads, "新数组建好索引后也必须复用");
});
