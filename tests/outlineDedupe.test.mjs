import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { dedupeMessagesById } = loadTsCommonJs("src/renderer/src/components/app/appUtils/outline.ts");

const msg = (id, text) => ({ id, role: "user", text });

test("无重叠：原样返回（不复制、不重排）", () => {
	const input = [msg("a", "1"), msg("b", "2")];
	assert.equal(dedupeMessagesById(input), input);
});

test("history 尾部与窗口头部重叠：同一轮只留一份，且保留较新那条", () => {
	const history = [msg("a", "旧1"), msg("b", "旧2")];
	const window = [msg("b", "新2"), msg("c", "3")];
	const merged = dedupeMessagesById([...history, ...window]);
	// 跨 vm realm 的数组原型不同，deepEqual 会误判；用 join 比较内容。
	assert.equal(merged.map((m) => m.id).join(","), "a,b,c", "同一 id 只出现一次，顺序按首次出现");
	assert.equal(merged[1].text, "新2", "重复项保留较新的内容");
});

test("整段重叠（跳转 replace 后）：仍然一轮一项", () => {
	const page = [msg("a", "1"), msg("b", "2"), msg("c", "3")];
	const merged = dedupeMessagesById([...page, ...page]);
	assert.equal(merged.length, page.length);
});
