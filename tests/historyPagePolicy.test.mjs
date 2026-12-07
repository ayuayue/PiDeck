import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const load = createTsSandbox();
const policy = load("src/renderer/src/components/session/timeline/historyPagePolicy.ts");

const user = { role: "user" };
const assistant = { role: "assistant" };
/** 造 n 轮「user + assistant」，与主进程按 turn 起点计数的口径一致。 */
function turns(n) {
	const out = [];
	for (let i = 0; i < n; i += 1) out.push(user, assistant);
	return out;
}

test("按钮翻页取 host 上限 10 轮，不是旧的 3 轮", () => {
	// 回归靶子：改回 3 时这条必红（真机症状「点一次只多一屏不到」）。
	assert.equal(policy.HISTORY_TURN_PAGE_SIZE, 10);
	assert.equal(policy.resolveHistoryPageSize("button"), 10);
});

test("滚动仍走 6 轮小步，按钮仍取 10", () => {
	// 滚动是连续事件：一次 10 轮会把视口顶出去，所以按钮的 10 不能顺手给滚动用。
	// 2026-12 用户要求「上下双向自动加载、多加载几轮」：滚动页从 3 提到 6。
	assert.equal(policy.resolveHistoryPageSize("scroll"), 6);
	assert.notEqual(policy.resolveHistoryPageSize("scroll"), policy.resolveHistoryPageSize("button"));
});

test("跳转补页（backfill）取 host 上限 200，一次覆盖整份长会话", () => {
	// 回归靶子：改回 3 或 10 时这条必红。
	// 真机症状（两轮）：147 轮会话点最上面的刻度，一根刻度背后差几十轮 ——
	// 每次补 3 轮要点十几次；改成 10 之后仍要 16 次，每次约 0.5s 读盘，
	// 用户看到的是「一直在加载、加载不出来」（2026-11）。
	// backfill 只有跳转这一个用途 —— 两个调用方都是刻度/pendingJump 补页。
	// 200 的推演见常量注释：156 轮会话 = 5156 条消息 = 每轮约 33 条，
	// 200 轮 ≈ 6600 条 ≈ 13-26MB，仍在渲染层 8000 条预算之内 —— 一次读盘读完整份会话。
	assert.equal(policy.HISTORY_BACKFILL_TURN_PAGE_SIZE, 200);
	assert.equal(policy.resolveHistoryPageSize("backfill"), 200);
});

test("窗口增长按页内实际轮数放，不再被钳到 3 轮", () => {
	// 页里带了 20 轮，窗口必须能开 10（不超过页大小），而不是旧的恒 ≤3。
	assert.equal(policy.resolvePageWindowGrowth(turns(20), 10), 10);
	assert.equal(policy.resolvePageWindowGrowth(turns(7), 10), 7);
});

test("窗口增长不超过页大小：数据只有 2 轮时不多开空窗口", () => {
	assert.equal(policy.resolvePageWindowGrowth(turns(2), 10), 2);
	assert.equal(policy.resolvePageWindowGrowth(turns(2), 3), 2);
});

test("空页不扩窗（0 轮）", () => {
	assert.equal(policy.resolvePageWindowGrowth([], 10), 0);
});

test("页非空但不由 user 开头时仍至少开 1 轮", () => {
	// disk 消息页可能在长回答中间切断：整页没有 user 消息，turn 计数为 0。
	// 若这里返回 0，新加载的轮会被尾部窗口裁掉——数据已加载但看不见。
	assert.equal(policy.resolvePageWindowGrowth([assistant, assistant], 10), 1);
});

test("growth 默认页大小与按钮一致（漏传参数时不会退回旧的 3）", () => {
	assert.equal(policy.resolvePageWindowGrowth(turns(20)), 10);
});

test("页大小 200 轮时 DOM 挂载仍封顶 10 轮（否则一次挂 200 轮 = 点了就卡死）", () => {
	// 回归靶子：把 mountedLimit 那一项从 min(...) 里去掉，这条必红。
	// 这是「数据」与「窗口」的分界：backfill 现在一次拿 200 轮数据，
	// 但真实挂载必须留在个位数，否则就是「点一次刻度整页卡住」。
	assert.equal(policy.HISTORY_MOUNTED_TURN_GROWTH_LIMIT, 10);
	assert.equal(policy.resolvePageWindowGrowth(turns(200), 200), 10);
	assert.equal(policy.resolvePageWindowGrowth(turns(3), 200), 3, "页内轮数比上限少时按实际轮数");
});

// ── 「加载更多对话」按钮与请求游标同源 ──
// 回归靶子（2026-12 真机）：会话已经翻到第一条消息，按钮还挂着，点一次界面毫无变化。
// 旧写法两处各判一份：按钮看 `nextBefore !== null` / `windowStart > 0`，
// 请求侧在拿不到锚点时静默 return —— 判定与能力不同源就会长出死按钮。
// 注意：策略模块在沙箱里加载，返回的对象原型不同，断言只比字段（不比 deepEqual）。

test("缓存页给出的 nextBefore 为 0 视为文件头：没有更早历史", () => {
	// 主进程缓存命中路径曾把「锚点就在文件第一条」回成 0，0 !== null 让按钮常驻。
	assert.equal(policy.resolveEarlierHistoryCursor({ runtimeHistory: { nextBefore: 0 }, windowMessages: [] }), null);
	assert.equal(policy.resolveEarlierHistoryCursor({ runtimeHistory: { nextBefore: 0, nextBeforeEntryId: "e1" }, windowMessages: [] }), null);
});

test("nextBefore > 0 时带上 entryId 锚点，两字段与旧请求一致", () => {
	const withEntry = policy.resolveEarlierHistoryCursor({ runtimeHistory: { nextBefore: 7, nextBeforeEntryId: "e8" }, windowMessages: [] });
	assert.equal(withEntry.before, 7);
	assert.equal(withEntry.beforeEntryId, "e8");
	const withoutEntry = policy.resolveEarlierHistoryCursor({ runtimeHistory: { nextBefore: 7, nextBeforeEntryId: null }, windowMessages: [] });
	assert.equal(withoutEntry.before, 7);
	assert.equal(withoutEntry.beforeEntryId, undefined);
});

test("nextBefore 为 null 但 entryId 锚点仍在：before 必须是 null 而不是 undefined", () => {
	// prependSessionHistoryPageAtom 用 `history.nextBefore !== input.before` 做前置，
	// 把 null 换成 undefined 会让每一页都被当成「缓存已变」而拒绝。
	const cursor = policy.resolveEarlierHistoryCursor({ runtimeHistory: { nextBefore: null, nextBeforeEntryId: "e3" }, windowMessages: [] });
	assert.equal(cursor.before, null);
	assert.equal(cursor.beforeEntryId, "e3");
	assert.equal(policy.resolveEarlierHistoryCursor({ runtimeHistory: { nextBefore: null, nextBeforeEntryId: null }, windowMessages: [] }), null);
	assert.equal(policy.resolveEarlierHistoryCursor({ runtimeHistory: { nextBefore: null }, windowMessages: [{ meta: { entryId: "e1" } }], windowStartFilePos: 1 }), null, "空页证实到头后不能按窗口锚点重复请求");
});

test("未翻过页：跳过无 entryId 的摘要卡片，取窗口内第一条带 entryId 的消息", () => {
	const cursor = policy.resolveEarlierHistoryCursor({ windowMessages: [{ meta: {} }, { meta: { entryId: "e9" } }, { meta: { entryId: "e10" } }] });
	assert.equal(cursor.beforeEntryId, "e9");
	assert.equal(cursor.before, undefined);
});

test("文件窗口已经从 0 开始时，即使首条有 entryId 也没有更早历史", () => {
	const windowMessages = [{ meta: {} }, { meta: { entryId: "e1" } }]; // 摘要卡片 + 文件首条
	assert.equal(policy.resolveEarlierHistoryCursor({ windowMessages, windowStartFilePos: 0, windowStart: 1 }), null);
	assert.equal(policy.resolveEarlierHistoryCursor({ runtimeHistory: { nextBefore: null, nextBeforeEntryId: "e1", recoveryBeforeEntryId: "e1" }, windowMessages, windowStartFilePos: 0 }).beforeEntryId, "e1", "恢复游标优先于过时的窗口起点；淘汰后仍可向更早重取");
	assert.equal(policy.resolveEarlierHistoryCursor({ windowMessages, windowStartFilePos: 4 }).beforeEntryId, "e1", "非文件头仍按 entryId 翻页");
});

test("整段窗口缺 entryId：退化为 windowStartFilePos", () => {
	assert.equal(policy.resolveEarlierHistoryCursor({ windowMessages: [{ meta: {} }], windowStartFilePos: 42 }).before, 42);
});

test("没有任何游标时返回 null：宁可不出按钮，也不出点了没反应的按钮", () => {
	// 无文件/匿名会话（headOffset = -1）不只缺 entryId，windowStartFilePos 也缺席；
	// 旧兜底 `(windowStart ?? 0) > 0` 会在这里显示一个永远点不动的按钮。
	assert.equal(policy.resolveEarlierHistoryCursor({ windowMessages: [{ meta: {} }], windowStartFilePos: 0 }), null);
	assert.equal(policy.resolveEarlierHistoryCursor({ windowMessages: [], windowStartFilePos: undefined }), null);
});

test("ACP：无会话文件、无 entryId 时用投递窗口起点当游标", () => {
	// ACP 的历史在 agent CLI 侧，主进程 acpMessagePage 的游标就是数组下标 = windowStart
	assert.equal(policy.resolveEarlierHistoryCursor({ windowMessages: [{ meta: {} }], windowStart: 100 }).before, 100);
	// 0 是窗口头（整段都在窗口里）：没有更早历史，按钮不能常驻
	assert.equal(policy.resolveEarlierHistoryCursor({ windowMessages: [{ meta: {} }], windowStart: 0 }), null);
	// entryId 仍然优先（本地/DSH 路径行为不变）
	assert.equal(policy.resolveEarlierHistoryCursor({ windowMessages: [{ meta: { entryId: "e1" } }], windowStart: 100 }).beforeEntryId, "e1");
});
