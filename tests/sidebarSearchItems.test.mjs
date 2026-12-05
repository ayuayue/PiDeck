import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 不变量：**正文/DSH 命中的会话必须出现在命令面板项里，并带着跳转 id 打开**。
 *
 * 为什么值得单独锁：侧栏那两块命中列表在搜索遮罩下层点不到（见 SessionContentSearchResults
 * 与 DshSearchResults 的注释），面板是唯一可达入口。一旦注入逻辑回退（忘记传 contentHits、
 * 或 onSelect 不传 jumpMessageId），用户搜到正文里的词却永远只能在会话顶部落地。
 *
 * 反例（能红）：把 onSelect 里的 `fields.jumpMessageId` 删掉 → 第三条用例红。
 */
const { buildSidebarSearchItems } = loadTsCommonJs("src/renderer/src/components/sidebar/sidebarSearchItems.ts");

const project = { id: "p1", path: "/tmp/demo-project", name: "demo-project" };
const sessions = [
	{ id: "s-hit", title: "标题不含查询词", preview: "预览", projectId: "p1" },
	{ id: "s-plain", title: "普通会话", preview: "预览", projectId: "p1" },
	{ id: "s-dsh", title: "DSH 会话", preview: "预览", projectId: "p1", dshSessionId: "dsh-1" },
];

function build(overrides = {}) {
	const opened = [];
	const selected = [];
	const items = buildSidebarSearchItems({
		projects: [project],
		sessionsByProject: { p1: sessions },
		contentHits: new Map([["s-hit", { record: sessions[0], matchCount: 2, firstMessageId: "msg-42", snippet: "needle-42-unique 片段" }]]),
		onSelectProject: (p) => selected.push(p.id),
		onOpenSession: (projectId, sessionId, jumpMessageId) => opened.push({ projectId, sessionId, jumpMessageId }),
		...overrides,
	});
	return { items, opened, selected };
}

const byId = (items, id) => items.find((item) => item.id === "session:" + id);

test("每个会话都有一条面板项（含正文命中与 DSH 会话）", () => {
	const { items } = build();
	for (const session of sessions) assert.ok(byId(items, session.id), "缺少面板项：" + session.id);
});

test("正文命中：会话项保留，片段进 keywords，选中时带 jumpMessageId", () => {
	const { items, opened } = build();
	const item = byId(items, "s-hit");
	assert.ok(item.keywords.includes("needle-42-unique 片段"), "片段必须参与面板匹配");
	item.onSelect();
	assert.deepEqual(opened, [{ projectId: "p1", sessionId: "s-hit", jumpMessageId: "msg-42" }]);
});

test("DSH 命中：片段进 keywords，选中时打开会话且不伪造 jumpMessageId", () => {
	const { items, opened } = build({ dshSnippets: new Map([["s-dsh", "dsh 片段 dsh-hit"]]) });
	const item = byId(items, "s-dsh");
	assert.ok(item.keywords.includes("dsh 片段 dsh-hit"), "DSH 片段必须参与面板匹配");
	item.onSelect();
	assert.deepEqual(opened, [{ projectId: "p1", sessionId: "s-dsh", jumpMessageId: undefined }]);
});

test("项目项选中只走 onSelectProject，不打开任何会话", () => {
	const { items, opened, selected } = build();
	const projectItem = items.find((item) => item.id === "project:p1");
	projectItem.onSelect();
	assert.deepEqual(selected, ["p1"]);
	assert.deepEqual(opened, []);
});
