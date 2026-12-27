import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildSessionChildIndex } = loadTsCommonJs("src/renderer/src/components/sidebar/sessionChildIndex.ts");

const REC = (id, projectId, filePath, extra = {}) => ({
	id,
	projectId,
	title: `标题-${id}`,
	filePath,
	updatedAt: 100,
	...extra,
});

function toPlain(index) {
	const idsOf = (rows) => [...rows].map((row) => row.id);
	const linked = {};
	for (const [parent, rows] of index.linkedChildrenByParent) linked[parent] = idsOf(rows);
	const pi = {};
	for (const [parent, rows] of index.piSubagentsByParentId) pi[parent] = idsOf(rows);
	const codex = {};
	for (const [parent, rows] of index.codexSubagentsByParentId) codex[parent] = idsOf(rows);
	return JSON.parse(JSON.stringify({ linked, linkedChildIds: [...index.linkedChildIds].sort(), pi, codex }));
}

test("pi 子会话按 parentSessionPath 归一路径挂到父会话 id（Windows 大小写与斜杠差异不影响）", () => {
	const records = [
		REC("parent", "p1", "C:\\work\\sessions\\parent.jsonl"),
		REC("sub1", "p1", "C:\\work\\sessions\\sub1.jsonl", { parentSessionPath: "c:/WORK/sessions/parent.jsonl", updatedAt: 20 }),
		REC("sub2", "p1", "C:\\work\\sessions\\sub2.jsonl", { parentSessionPath: "C:\\work\\sessions\\parent.jsonl", updatedAt: 30 }),
		// 父会话缺失的孤儿 subagent 不应错误挂到别的会话，也不该崩
		REC("orphan", "p1", "C:\\work\\sessions\\orphan.jsonl", { parentSessionPath: "C:\\work\\sessions\\missing.jsonl" }),
	];
	const index = buildSessionChildIndex(records, new Map());
	const plain = toPlain(index);
	assert.deepEqual(plain.pi, { parent: ["sub2", "sub1"] });
});

test("Codex 子代理按 codexParentThreadId 匹配父会话 codexSessionId（缺省回退父 id）", () => {
	const records = [
		REC("parent-codex", "p1", "D:\\codex\\p.jsonl", { codexSessionId: "thread-root", codexThreadSource: "user", updatedAt: 5 }),
		REC("parent-by-id", "p1", "D:\\codex\\p2.jsonl", { updatedAt: 5 }),
		REC("c1", "p1", "D:\\codex\\c1.jsonl", { codexThreadSource: "subagent", codexParentThreadId: "thread-root", codexSessionId: "thread-c1" }),
		REC("c2", "p1", "D:\\codex\\c2.jsonl", { codexThreadSource: "subagent", codexParentThreadId: "parent-by-id", codexSessionId: "thread-c2" }),
		// 非 subagent 的普通 Codex 会话（即使带 codexSessionId）自身不应被当成子代理挂出去
		REC("normal", "p1", "D:\\codex\\n.jsonl", { codexSessionId: "thread-normal", codexThreadSource: "user" }),
	];
	const plain = toPlain(buildSessionChildIndex(records, new Map()));
	assert.deepEqual(plain.codex, { "parent-codex": ["c1"], "parent-by-id": ["c2"] });
});

test("关联子会话只在同项目内挂靠：跨项目子会话保持独立入口，归档与环不挂靠", () => {
	const records = [REC("p1", "proj-a", "C:\\a\\p1.jsonl"), REC("c1", "proj-a", "C:\\a\\c1.jsonl"), REC("c2", "proj-a", "C:\\a\\c2.jsonl"), REC("cross", "proj-b", "C:\\b\\cross.jsonl"), REC("arch", "proj-a", "C:\\a\\arch.jsonl"), REC("loop-a", "proj-a", "C:\\a\\la.jsonl"), REC("loop-b", "proj-a", "C:\\a\\lb.jsonl")];
	const links = new Map([
		["c1", { childSessionId: "c1", parentSessionId: "p1", projectId: "proj-a", createdAt: 10, archived: false }],
		["c2", { childSessionId: "c2", parentSessionId: "p1", projectId: "proj-a", createdAt: 20, archived: false }],
		["cross", { childSessionId: "cross", parentSessionId: "p1", projectId: "proj-b", createdAt: 5, archived: false }],
		["arch", { childSessionId: "arch", parentSessionId: "p1", projectId: "proj-a", createdAt: 5, archived: true }],
		["loop-a", { childSessionId: "loop-a", parentSessionId: "loop-b", projectId: "proj-a", createdAt: 1, archived: false }],
		["loop-b", { childSessionId: "loop-b", parentSessionId: "loop-a", projectId: "proj-a", createdAt: 2, archived: false }],
	]);
	const plain = toPlain(buildSessionChildIndex(records, links));
	assert.deepEqual(plain.linked, { p1: ["c1", "c2"] });
	assert.deepEqual(plain.linkedChildIds, ["c1", "c2"]);
});

test("分组父会话索引独立于父会话是否在顶层列表：同一份记录即可同时取出三类子项", () => {
	const parentPath = "D:\\proj\\parent.jsonl";
	const records = [REC("p", "proj", parentPath), REC("pi-sub", "proj", "D:\\proj\\sub.jsonl", { parentSessionPath: parentPath }), REC("cx-sub", "proj", "D:\\proj\\cx.jsonl", { codexThreadSource: "subagent", codexParentThreadId: "p" }), REC("linked", "proj", "D:\\proj\\linked.jsonl")];
	const links = new Map([["linked", { childSessionId: "linked", parentSessionId: "p", projectId: "proj", createdAt: 1, archived: false }]]);
	const index = buildSessionChildIndex(records, links);
	const plain = toPlain(index);
	assert.deepEqual(plain.linked.p, ["linked"]);
	assert.deepEqual(plain.pi.p, ["pi-sub"]);
	assert.deepEqual(plain.codex.p, ["cx-sub"]);
});

test("链接表仍写草稿期旧 childSessionId 时按 mergedSessionIds 归一：计数与 SessionChildBranch 取 link 的键一致", () => {
	const records = [REC("p", "proj", "D:\\proj\\p.jsonl"), REC("child-live", "proj", "D:\\proj\\c.jsonl", { mergedSessionIds: ["child-old-draft"] })];
	const links = new Map([["child-old-draft", { childSessionId: "child-old-draft", parentSessionId: "p", projectId: "proj", createdAt: 1, archived: false, state: "idle", turnCount: 2 }]]);
	const index = buildSessionChildIndex(records, links);
	assert.deepEqual(toPlain(index).linked, { p: ["child-live"] });
	assert.equal(index.linkByChildId.get("child-live")?.turnCount, 2, "SessionChildBranch 按 record.id 取 link 必须命中");
});

test("POSIX 路径不归一大小写：/home/dev/P.jsonl 与 /home/dev/p.jsonl 是两个不同父会话", () => {
	const records = [REC("upper", "proj", "/home/dev/P.jsonl"), REC("lower", "proj", "/home/dev/p.jsonl"), REC("sub", "proj", "/home/dev/sub.jsonl", { parentSessionPath: "/home/dev/p.jsonl" })];
	const index = buildSessionChildIndex(records, new Map());
	assert.equal(index.piSubagentsByParentId.get("upper"), undefined);
	assert.deepEqual(
		[...(index.piSubagentsByParentId.get("lower") ?? [])].map((row) => row.id),
		["sub"],
	);
});

test("无 filePath 的不可显示记录不产生摘要子项，也不影响其他父会话", () => {
	const records = [REC("p", "proj", "D:\\proj\\p.jsonl"), REC("draft-no-path", "proj", undefined, { parentSessionPath: "D:\\proj\\p.jsonl", filePath: undefined })];
	const index = buildSessionChildIndex(records, new Map());
	assert.equal(index.piSubagentsByParentId.get("p"), undefined);
});
