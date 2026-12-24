/**
 * 「有新内容，移动到最新」提示判定契约：
 * 只在离开底部后实际出现新输出才亮；用户上滚时本来就在流式中不能立刻误报。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { createNewOutputSnapshot, hasNewOutputSince, newOutputTailKey } = loadTsCommonJs("src/renderer/src/utils/newOutputHint.ts");

test("baseline: 未变化时不报新内容（已在流式中的文本不因上滚立刻误报）", () => {
	const baseline = createNewOutputSnapshot({
		tail: { id: "msg-1", role: "assistant", text: "abc" },
		liveText: "abc",
		liveThinking: "think",
	});
	assert.equal(hasNewOutputSince(baseline, { liveText: "abc", liveThinking: "think" }), false);
	assert.equal(hasNewOutputSince(baseline, { tailKey: newOutputTailKey({ id: "msg-1", role: "assistant", text: "abc" }) }), false);
});

test("live 正文出现或有增量才算新内容；流式结束清空不算", () => {
	const baseline = createNewOutputSnapshot({ tail: { id: "u1", role: "user", text: "hi" }, liveText: "", liveThinking: "" });
	assert.equal(hasNewOutputSince(baseline, { liveText: "新" }), true, "开始出现正文");
	const streaming = createNewOutputSnapshot({ tail: { id: "u1", role: "user", text: "hi" }, liveText: "已有", liveThinking: "" });
	assert.equal(hasNewOutputSince(streaming, { liveText: "已有" }), false);
	assert.equal(hasNewOutputSince(streaming, { liveText: "已有更多" }), true, "正文继续增长");
	assert.equal(hasNewOutputSince(streaming, { liveText: "" }), false, "流式结束清空不得误报");
});

test("思考流增量同理，不依赖 streaming 布尔位", () => {
	const baseline = createNewOutputSnapshot({ liveThinking: "" });
	assert.equal(hasNewOutputSince(baseline, { liveThinking: "思考" }), true);
	const ongoing = createNewOutputSnapshot({ liveThinking: "思考中" });
	assert.equal(hasNewOutputSince(ongoing, { liveThinking: "思考中" }), false);
	assert.equal(hasNewOutputSince(ongoing, { liveThinking: "思考中更多" }), true);
	assert.equal(hasNewOutputSince(ongoing, { liveThinking: "" }), false);
});

test("尾部消息指纹：新消息/文本增长才变，纯对象替换但内容相同不算", () => {
	const before = newOutputTailKey({ id: "a1", role: "assistant", text: "12345", thinking: "xx" });
	const sameContentNewObject = newOutputTailKey({ id: "a1", role: "assistant", text: "12345", thinking: "xx" });
	const longer = newOutputTailKey({ id: "a1", role: "assistant", text: "123456", thinking: "xx" });
	const appended = newOutputTailKey({ id: "a2", role: "assistant", text: "12345", thinking: "xx" });
	assert.equal(before, sameContentNewObject);
	assert.notEqual(before, longer);
	assert.notEqual(before, appended);
	const baseline = createNewOutputSnapshot({ tail: { id: "a1", role: "assistant", text: "12345", thinking: "xx" } });
	assert.equal(hasNewOutputSince(baseline, { tailKey: longer }), true);
	assert.equal(hasNewOutputSince(baseline, { tailKey: sameContentNewObject }), false);
});
