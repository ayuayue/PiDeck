import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { dedupeMessagesById, buildOutline } = loadTsCommonJs("src/renderer/src/components/app/appUtils/outline.ts");

const user = (id, text) => ({ id, role: "user", text, timestamp: 1_700_000_000_000 });
const assistant = (id, text) => ({ id, role: "assistant", text, timestamp: 1_700_000_001_000 });

test("无重叠：原样返回（不复制、不重排）", () => {
	const input = [user("a", "1"), user("b", "2")];
	assert.equal(dedupeMessagesById(input), input);
});

test("history 尾部与窗口头部重叠：同一轮只留一份，且保留较新那条", () => {
	const history = [user("a", "旧1"), user("b", "旧2")];
	const window = [user("b", "新2"), user("c", "3")];
	const merged = dedupeMessagesById([...history, ...window]);
	// 跨 vm realm 的数组原型不同，deepEqual 会误判；用 join 比较内容。
	assert.equal(merged.map((m) => m.id).join(","), "a,b,c", "同一 id 只出现一次，顺序按首次出现");
	assert.equal(merged[1].text, "新2", "重复项保留较新的内容");
});

test("整段重叠（跳转 replace 后）：仍然一轮一项", () => {
	const page = [user("a", "1"), user("b", "2"), user("c", "3")];
	const merged = dedupeMessagesById([...page, ...page]);
	assert.equal(merged.length, page.length);
});

test("真实目录构造器：history+window 重叠时刻度数等于去重后的轮次数", () => {
	// 复现用户实测（第 90 项标题与内容错位）：分页/跳转后目录由两段拼接而成，
	// 重叠区若不先按 id 去重，同一轮会被 buildOutline 算两次，此后整体错位。
	const history = [user("u1", "第一问"), assistant("a1", "答"), user("u2", "第二问"), assistant("a2", "答")];
	const window = [user("u2", "第二问"), assistant("a2", "答"), user("u3", "第三问")];
	const naive = buildOutline([...history, ...window]).length;
	const fixed = buildOutline(dedupeMessagesById([...history, ...window])).length;
	assert.equal(naive, 4, "未去重时重叠区把同一轮算两次（u2 出现两遍）");
	assert.equal(fixed, 3, "去重后一轮一项");
	assert.equal(fixed, buildOutline([...history, user("u3", "第三问")]).length, "去重结果与无重叠输入等价");
});
