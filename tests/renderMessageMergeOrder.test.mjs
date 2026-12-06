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
const ids = (merged) => JSON.stringify(Array.from(merged, (item) => item.message.id));

const msg = (id, timestamp) => ({ kind: "message", message: { id, role: "user", text: id, timestamp } });

test("history 较新、window 较旧且身份对不上：合并后旧在前", () => {
	const { mergeRenderMessages } = merge();
	const merged = mergeRenderMessages([msg("newer", 3000)], [msg("older", 1000)]);
	assert.equal(ids(merged), JSON.stringify(["older", "newer"]), "应按时间递增，实际 " + ids(merged));
});

test("身份对得上时仍原地合并，不改顺序", () => {
	const { mergeRenderMessages } = merge();
	const merged = mergeRenderMessages([msg("a", 1000), msg("b", 2000)], [msg("b", 2000)]);
	assert.equal(ids(merged), JSON.stringify(["a", "b"]), "实际 " + ids(merged));
});

test("有一项取不到时间时保持原顺序（不猜）", () => {
	const { mergeRenderMessages } = merge();
	const merged = mergeRenderMessages([msg("no-time", undefined)], [msg("older", 1000)]);
	assert.equal(ids(merged), JSON.stringify(["no-time", "older"]), "缺时间不排序，实际 " + ids(merged));
});
