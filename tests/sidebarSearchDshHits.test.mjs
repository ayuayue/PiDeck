import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * DSH 全文命中进命令面板：侧栏那块命中列表在搜索遮罩下层点不到，
 * 面板是唯一可达入口。判据是「命中会话不能从面板里消失」，靠 keywords 携带片段。
 *
 * 反例（能红）：把 sessionSearchItemFields 的 dshSnippet 分支删掉——只有 DSH 命中、
 * 标题不含查询词的会话不会出现在面板里，也就永远打不开。
 *
 * 布尔格上的三种输入组合（有无正文命中 / 有无 DSH 片段）逐项判，不抽样。
 */

const { sessionSearchItemFields } = loadTsCommonJs("src/renderer/src/utils/sessionContentSearchHits.ts");

const hit = { snippet: "正文片段 body-hit", firstMessageId: "m-1", record: { id: "s-1" }, matchCount: 2, snippetHtml: "" };

test("只有 DSH 命中：片段进 description 与 keywords，不伪造 jumpMessageId", () => {
	const fields = sessionSearchItemFields("预览文字", undefined, "DSH 片段 dsh-hit");
	assert.equal(fields.description, "DSH 片段 dsh-hit");
	assert.deepEqual([...fields.keywords], ["DSH 片段 dsh-hit"]);
	assert.equal(fields.jumpMessageId, undefined);
});

test("正文命中 + DSH 命中：正文片段优先解释来源，两个片段都参与匹配，跳转 id 来自正文", () => {
	const fields = sessionSearchItemFields("预览文字", hit, "DSH 片段 dsh-hit");
	assert.equal(fields.description, "正文片段 body-hit");
	assert.deepEqual([...fields.keywords], ["正文片段 body-hit", "DSH 片段 dsh-hit"]);
	assert.equal(fields.jumpMessageId, "m-1");
});

test("同一片段（两路命中同一句）不重复进 keywords", () => {
	const fields = sessionSearchItemFields("预览文字", hit, "正文片段 body-hit");
	assert.deepEqual([...fields.keywords], ["正文片段 body-hit"]);
});

test("都没有：退回会话预览，不产生任何 keywords", () => {
	const fields = sessionSearchItemFields("预览文字", undefined, undefined);
	assert.equal(fields.description, "预览文字");
	assert.deepEqual([...fields.keywords], []);
});

test("空白 DSH 片段按没有处理（不会把空串塞进 keywords）", () => {
	const fields = sessionSearchItemFields("预览文字", undefined, "   ");
	assert.equal(fields.description, "预览文字");
	assert.deepEqual([...fields.keywords], []);
});
