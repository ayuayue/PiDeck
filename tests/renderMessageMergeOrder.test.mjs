import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：合并「历史分页」与「当前窗口」后，时间线顺序必须按时间递增。
 *
 * 事故（真机 2026-12-06，用户截图）：会话里较新的提问排在较早的提问上方，
 * 看起来像「时间线混乱」。原因在 mergeRenderMessages：history 先铺、window 里
 * 与 history 身份对不上的条目一律 push 到末尾——加载更早的历史时，旧消息就被
 * 追加到了新消息下面。
 *
 * 反例（能红）：把末尾按时间重排去掉，第一条得到 ["newer","older"]。
 *
 * 注：被测模块在 vm 里执行，它返回的数组原型与本文件不同，所以比较 JSON 而不是 deepEqual。
 */
const merge = () => loadTsCommonJs("src/renderer/src/components/app/appUtils/renderMessageMerge.ts");
// 断层占位不是消息，单独标记出来，避免和消息 id 混在一起。
const ids = (merged) => JSON.stringify(Array.from(merged, (item) => (item.kind === "gap" ? "gap" : item.message.id)));

const msg = (id, timestamp, seq) => ({ kind: "message", message: { id, role: "user", text: id, timestamp, meta: { _piDeckMsgSeq: seq } } });

test("history 较新、window 较旧且身份对不上：合并后旧在前", () => {
	const { mergeRenderMessages } = merge();
	const merged = mergeRenderMessages([msg("newer", 1000, 3)], [msg("older", 3000, 1)]);
	assert.equal(ids(merged), JSON.stringify(["older", "gap", "newer"]), "按消息位置排序，即使时间戳反向");
	assert.equal(ids(mergeRenderMessages([msg("a", 9000)], [msg("b", 1)])), JSON.stringify(["a", "b"]));
});

test("身份对得上时仍原地合并，不改顺序", () => {
	const { mergeRenderMessages } = merge();
	const merged = mergeRenderMessages([msg("a", 1000), msg("b", 2000)], [msg("b", 2000)]);
	assert.equal(ids(merged), JSON.stringify(["a", "b"]), "实际 " + ids(merged));
});

test("有一项取不到时间时保持原顺序（不猜）", () => {
	const { mergeRenderMessages } = merge();
	const merged = mergeRenderMessages([msg("no-time", undefined, 1)], [msg("older", 1000, 3)]);
	assert.equal(ids(merged), JSON.stringify(["no-time", "gap", "older"]), "缺时间不排序，但两段分离仍要标断层，实际 " + ids(merged));
});

test("段内时间戳倒挂也不重排（真实会话里 /goal 23:56 在 /goal resume 23:55 之前）", () => {
	const { mergeRenderMessages } = merge();
	// 实测：117 条 23:56、118 条 23:55、119 条 23:56。渲染层不能按时间重排，
	// 否则倒挂那一条会被提到前面，用户看到的就是「时间线混乱」。
	const history = [msg("goal-117", 3000), msg("resume-118", 2000), msg("resume-119", 3000)];
	const merged = mergeRenderMessages(history, []);
	assert.equal(ids(merged), JSON.stringify(["goal-117", "resume-118", "resume-119"]), "段内顺序必须原样保留，实际 " + ids(merged));
});

test("两段身份有交集（同一批消息的两份快照）时不许出现断层占位", () => {
	const { mergeRenderMessages } = merge();
	// window 是 history 的子集：这是同一批消息的两份快照，中间没有缺口。
	const history = [msg("a", 1000), msg("b", 2000), msg("c", 3000)];
	const window_ = [msg("b", 2000), msg("c", 3000)];
	const merged = mergeRenderMessages(history, window_);
	assert.equal(ids(merged), JSON.stringify(["a", "b", "c"]), "重叠时不该插 gap，实际 " + ids(merged));
});

test("中位时间只差几百毫秒不翻转：同批消息的写盘与渲染时间不同源", () => {
	const { mergeRenderMessages } = merge();
	// history 中位 1300、window 中位 1000：差 300ms，属同一批消息的时间抖动。
	// 实测补进 512 条历史后中位只晚 279ms，若据此翻转，整段历史会被排到窗口之后。
	const merged = mergeRenderMessages([msg("h1", 1400, 1), msg("h2", 1200, 2)], [msg("w1", 1000, 4), msg("w2", 1001, 5)]);
	assert.equal(ids(merged), JSON.stringify(["h1", "h2", "gap", "w1", "w2"]), "差 300ms 不得翻转，实际 " + ids(merged));
});
