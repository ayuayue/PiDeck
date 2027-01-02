import assert from "node:assert/strict";
import { test } from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

/**
 * Web 时间线分组（groupTimelineEntries）回归：
 * 提升规则对齐桌面 buildTurnDisplay——流式中末段正文不提升为最终回答（挂 liveTextId
 * 容器外常显），回合结束且末段为正文才提升；末段为工具/思考时全部正文都是中间回复。
 * 背景（用户反馈）：流式期间先看到「中间回复」被提升，随后过程组出现在它上方，
 * 视觉顺序与桌面端不一致且反复跳动；2027-04 Web 端对齐桌面 isComplete 门控。
 */

const load = createTsSandbox();
const { projectTimelineRows } = load("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");
const visibleRows = (projection) => projectTimelineRows(projection.tree, new Set()).map(({ id }) => projection.rowById.get(id));
const { groupTimelineEntries } = load("src/renderer/src/web/webTimelineGrouping.ts");
// ── 回合前缀缓存（2027-02 性能治理）：流式期每帧只重分组当前回合 ──────────────
const { validTurnPrefix, turnPrefixBoundary, sliceEntriesToBoundary } = load("src/renderer/src/web/webTimelineGrouping.ts");

test("前缀缓存：引用稳定命中；流式中边界=当前回合起点；失稳回退全量", () => {
	const frame1 = [user("u1", "hi"), assistant("a1", [text("回答一")]), user("u2", "again"), assistant("a2", [text("正在打字…")])];
	const entries1 = groupTimelineEntries(frame1, { isStreaming: true });
	// 流式中可缓存边界 = u2 的下标（当前回合起点），不含 u2 气泡本身
	const boundary = turnPrefixBoundary(frame1, true);
	assert.equal(boundary, 2);
	const prefix1 = sliceEntriesToBoundary(entries1, boundary);
	assert.equal(prefix1.length, 2, "前缀 = u1 气泡 + 第一回合");
	const cache = { messages: frame1.slice(0, boundary), entries: prefix1, consumed: boundary };

	// 下一帧：流式尾消息对象重建，前缀引用稳定 → 命中
	const evolvedTail = assistant("a2", [text("正在打字…更长")]);
	const frame2 = [frame1[0], frame1[1], frame1[2], evolvedTail];
	const hit = validTurnPrefix(cache, frame2);
	assert.ok(hit, "前缀引用稳定必须命中");
	assert.equal(hit.consumed, 2);

	// 前缀失稳（u1 被编辑成新对象）：回退全量
	const editedFrame = [user("u1", "编辑后"), frame1[1], frame1[2], evolvedTail];
	assert.equal(validTurnPrefix(cache, editedFrame), null, "前缀失稳必须返回 null");

	// 非流式：边界 = 全量
	assert.equal(turnPrefixBoundary(frame2, false), 4);
	// 空数组/无 user 前导：流式边界为 0（无可缓存前缀）
	assert.equal(turnPrefixBoundary([assistant("a0", [text("x")])], true), 0);
});

test("前缀缓存的 suffix 重分组与全量分组结果一致（含 liveTextId 语义）", () => {
	const frame = [user("u1", "hi"), assistant("a1", [text("回答一")]), user("u2", "again"), assistant("a2", [tool("t2"), text("流式正文")])];
	const full = groupTimelineEntries(frame, { isStreaming: true });
	const boundary = turnPrefixBoundary(frame, true);
	const prefix = sliceEntriesToBoundary(full, boundary);
	const suffix = groupTimelineEntries(frame.slice(boundary), { isStreaming: true });
	const combined = [...prefix, ...suffix];
	assert.equal(combined.length, full.length);
	for (let i = 0; i < full.length; i += 1) {
		assert.equal(combined[i].kind, full[i].kind);
		assert.equal(combined[i].id, full[i].id);
		if (full[i].kind === "turn" && combined[i].kind === "turn") {
			assert.equal(combined[i].turn.finalText, full[i].turn.finalText);
			assert.equal(combined[i].turn.liveTextId, full[i].turn.liveTextId);
			assert.equal(combined[i].turn.segments.length, full[i].turn.segments.length);
		}
	}
});

const user = (id, text) => ({ id, role: "user", parts: [{ type: "text", text }] });
const assistant = (id, parts) => ({ id, role: "assistant", parts });
const text = (t) => ({ type: "text", text: t });

test("Web prepends older pages without changing the shared geometry anchor", () => {
	const { projectWebTimelineRows } = load("src/renderer/src/web/webTimelineRows.ts");
	const { buildTimelineRowLayout, readTimelineLayoutAnchor, planTimelineLayoutCommit, timelineScrollTopForRow } = load("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const options = { hasEarlier: true, empty: false, busyTail: false };
	const current = [user("active-u", "read this"), assistant("active-a", [text("active")]), assistant("detail-a", [text("continued")])];
	const earlier = [user("older-u", "before"), assistant("older-a", [text("older")])];
	const first = projectWebTimelineRows(groupTimelineEntries(current, { isStreaming: false }), options);
	const next = projectWebTimelineRows(groupTimelineEntries([...earlier, ...current], { isStreaming: false }), options);
	const row = next.rowByMessage.get("detail-a");
	assert.ok(row);
	assert.equal(row, next.rowByMessage.get("active-a"));
	assert.equal(row, first.rowByMessage.get("detail-a"));
	assert.equal(visibleRows(next)[0].kind, "leading");
	assert.equal(visibleRows(next).at(-1).kind, "tail");
	const previousLayout = buildTimelineRowLayout(visibleRows(first), () => undefined);
	const newLayout = buildTimelineRowLayout(visibleRows(next), () => undefined);
	const anchor = readTimelineLayoutAnchor(previousLayout, previousLayout.topOf(row) + 17);
	assert.equal(anchor.rowId, row);
	const committed = planTimelineLayoutCommit(newLayout, anchor, 100);
	assert.equal(committed.scrollTop, newLayout.topOf(row) + 17);
	assert.equal(timelineScrollTopForRow(newLayout, row, 0, 100, "start"), newLayout.topOf(row));
});

test("Web empty state and the ask/status tail use the same row plan", () => {
	const { projectWebTimelineRows } = load("src/renderer/src/web/webTimelineRows.ts");
	const empty = projectWebTimelineRows([], { hasEarlier: false, empty: true, busyTail: true });
	assert.equal(Array.from(visibleRows(empty), (row) => row.kind).join(","), "leading,empty,tail");
	assert.equal(empty.rowByMessage.size, 0);
	assert.equal(empty.rowById.get("web:tail").kind, "tail");
});

test("the newer-page control stays after the rows without requiring an anchor reserve", () => {
	const { buildTimelineRowLayout, timelineNewerControlSpace, timelinePaintWindow, TIMELINE_NEWER_CONTROL_PX } = load("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const { FlatTimelineRows } = load("src/renderer/src/components/session/timeline/FlatTimelineRows.tsx");
	const viewportHeight = 400;
	const unloadedTail = "Load newer";
	for (const height of [180, 780]) {
		const layout = buildTimelineRowLayout([{ id: "message", estimatedHeight: height }], () => height);
		assert.equal(layout.height, height);
		const direct = timelinePaintWindow(layout, 0, viewportHeight);
		assert.equal(direct.trailingSpacePx, undefined);
		assert.equal(FlatTimelineRows({ window: direct, renderRow: () => null }).props.children[1], null);
		const reserve = timelineNewerControlSpace(layout, viewportHeight);
		const tailScrollTop = Math.max(0, layout.height + reserve - viewportHeight);
		const paint = timelinePaintWindow(layout, tailScrollTop, viewportHeight, 0, reserve);
		const rendered = FlatTimelineRows({ window: paint, renderRow: () => null, unloadedTail });
		const tail = rendered.props.children[1];
		assert.equal(paint.scrollTop, tailScrollTop);
		assert.equal(rendered.props.style.height, height + reserve);
		assert.equal(tail.props.children, unloadedTail);
		assert.equal(tail.props.style.top, height);
		assert.equal(tail.props.style.paddingTop, Math.max(0, viewportHeight - height - TIMELINE_NEWER_CONTROL_PX));
		assert.equal(tail.props.style.height - tail.props.style.paddingTop, TIMELINE_NEWER_CONTROL_PX);
	}
});

test("a pending Web ask form retains its row offscreen without widening the viewport paint range", () => {
	const { projectWebTimelineRows, WEB_TIMELINE_TAIL_ROW } = load("src/renderer/src/web/webTimelineRows.ts");
	const { buildTimelineRowLayout, timelinePaintWindow } = load("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const { FlatTimelineRows } = load("src/renderer/src/components/session/timeline/FlatTimelineRows.tsx");
	const messages = Array.from({ length: 30 }, (_, i) => user(`u${i}`, "History"));
	const projection = projectWebTimelineRows(groupTimelineEntries(messages, { isStreaming: false }), { hasEarlier: false, empty: false, busyTail: true });
	const layout = buildTimelineRowLayout(visibleRows(projection), () => undefined);
	const paint = timelinePaintWindow(layout, 20, 110, 0);
	assert.ok(paint.range.end < visibleRows(projection).length - 1);
	const renderRow = () => null;
	const normal = FlatTimelineRows({ window: paint, renderRow }).props.children[0];
	const retained = FlatTimelineRows({ window: paint, renderRow, retainedRows: [WEB_TIMELINE_TAIL_ROW, "missing", WEB_TIMELINE_TAIL_ROW] }).props.children[0];
	assert.equal(retained.length, normal.length + 1);
	assert.equal(retained.at(-1).props.id, WEB_TIMELINE_TAIL_ROW);
	assert.equal(retained.at(-1).props.top, layout.topOf(WEB_TIMELINE_TAIL_ROW));
});
const reasoning = (t, state = "done") => ({ type: "reasoning", text: t, state });
const tool = (callId, state = "output") => ({ type: "tool-bash", toolCallId: callId, toolName: "bash", state, input: {} });

const turnOf = (entries, index) => entries.filter((entry) => entry.kind === "turn")[index]?.turn;

test("回合结束：末段正文提升为 finalText 并从过程组剔除", () => {
	const entries = groupTimelineEntries([user("u1", "hi"), assistant("a1", [tool("t1"), text("最终回答")])]);
	const turn = turnOf(entries, 0);
	assert.equal(turn.finalText, "最终回答");
	assert.equal(turn.interimCount, 0);
	assert.ok(!turn.segments.some((segment) => segment.kind === "interim" && segment.text === "最终回答"));
	assert.equal(turn.toolCount, 1);
});

test("流式中：末段正文不提升，改挂 liveTextId（桌面 isComplete 门控）", () => {
	const streaming = groupTimelineEntries([user("u1", "hi"), assistant("a1", [tool("t1"), text("正在打字…")])], { isStreaming: true });
	const turn = turnOf(streaming, 0);
	assert.equal(turn.finalText, "", "流式中不得提升 finalText");
	assert.equal(turn.liveTextId, "a1:p1");
	assert.equal(turn.interimCount, 1, "live 文本仍在过程组参与计数");
	// 同一数据流结束后重分组 → 提升，且过程组剔除
	const settled = groupTimelineEntries([user("u1", "hi"), assistant("a1", [tool("t1"), text("正在打字…")])]);
	const settledTurn = turnOf(settled, 0);
	assert.equal(settledTurn.finalText, "正在打字…");
	assert.equal(settledTurn.liveTextId, undefined);
});

test("末段是工具时：无论是否流式都不提升（工具回合中的文本都是中间回复）", () => {
	for (const isStreaming of [false, true]) {
		const entries = groupTimelineEntries([user("u1", "hi"), assistant("a1", [text("中间说明"), tool("t1", "input")])], { isStreaming });
		const turn = turnOf(entries, 0);
		assert.equal(turn.finalText, "", `isStreaming=${isStreaming} 末段为工具不提升`);
		assert.equal(turn.liveTextId, undefined);
		assert.equal(turn.interimCount, 1);
	}
});

test("用户消息断开的完整回合不受后续流式影响（提升正常）", () => {
	const entries = groupTimelineEntries([user("u1", "hi"), assistant("a1", [text("回答一")]), user("u2", "again"), assistant("a2", [reasoning("想"), text("流式中…")])], { isStreaming: true });
	const first = turnOf(entries, 0);
	const second = turnOf(entries, 1);
	assert.equal(first.finalText, "回答一", "被用户消息断开的回合视为完成");
	assert.equal(second.finalText, "");
	assert.equal(second.liveTextId, "a2:p1");
});

test("跨消息连续 reasoning 合并同一思考块，状态取最后一个 part", () => {
	const entries = groupTimelineEntries([user("u1", "hi"), assistant("a1", [reasoning("第一段", "done")]), assistant("a2", [reasoning("第二段", "streaming")])]);
	const turn = turnOf(entries, 0);
	const thinking = turn.segments.filter((segment) => segment.kind === "thinking");
	assert.equal(thinking.length, 1);
	assert.deepEqual([...thinking[0].texts], ["第一段", "第二段"]);
	assert.equal(thinking[0].running, true, "新 part 仍在流 → 合并块继续 sweep");
	assert.equal(turn.thinkingCount, 2);
	assert.equal(turn.messageIds.length, 2);
});

test("末段是思考块时不提升（正文全部是中间回复）", () => {
	const entries = groupTimelineEntries([user("u1", "hi"), assistant("a1", [text("中间"), reasoning("还在想", "streaming")])], { isStreaming: true });
	const turn = turnOf(entries, 0);
	assert.equal(turn.finalText, "");
	assert.equal(turn.liveTextId, undefined);
	assert.equal(turn.interimCount, 1);
});

/** 给消息补 UIMessage.metadata（历史转换写入 timestamp/endedAt/model 的位置）。 */
const withMeta = (message, metadata) => ({ ...message, metadata });

test("回合时间与模型：起点取触发用户消息、终点取最后消息 endedAt、模型取最后带 model 的段", () => {
	const frame = [
		withMeta(user("u1", "问题"), { timestamp: 1000 }),
		withMeta(assistant("a1", [text("中间回答")]), { timestamp: 1100, endedAt: 2500 }),
		withMeta(assistant("a2", [tool("t2"), text("最终回答")]), { timestamp: 2600, endedAt: 4200 }),
		withMeta(assistant("a3", [text("补充")]), { timestamp: 4300, endedAt: 6000, model: { provider: "anthropic", modelId: "claude-sonnet-4-5" } }),
	];
	const turn = turnOf(groupTimelineEntries(frame), 0);
	assert.equal(turn.startedAt, 1000, "回合起点用触发它的用户消息时间，不是首条 assistant 时间");
	assert.equal(turn.endedAt, 6000, "回合终点取最后一条消息的结束点（pi 终态 meta.endedAt）");
	assert.deepEqual(JSON.parse(JSON.stringify(turn.model)), { provider: "anthropic", modelId: "claude-sonnet-4-5" });
});

test("回合时间在缺元数据时退化：无用户时间用首条 assistant，缺 endedAt 用 timestamp", () => {
	// 完全没有时间元数据（旧服务端/实时帧）→ 不显示时间，也不伪造 0
	const bare = turnOf(groupTimelineEntries([assistant("a1", [text("无提问")]), assistant("a2", [text("继续")])]), 0);
	assert.equal(bare.startedAt, undefined);
	assert.equal(bare.endedAt, undefined);
	assert.equal(bare.model, undefined);

	// 没有用户消息时间：起点回退第一条带时间的 assistant
	const noUser = [withMeta(assistant("n1", [text("答")]), { timestamp: 2100 }), withMeta(assistant("n2", [text("续")]), { timestamp: 3000 })];
	const fallback = turnOf(groupTimelineEntries(noUser), 0);
	assert.equal(fallback.startedAt, 2100);
	assert.equal(fallback.endedAt, 3000);

	const withTimestamps = [withMeta(assistant("b1", [text("答")]), { timestamp: 5000 }), withMeta(assistant("b2", [text("续")]), { timestamp: 6800 })];
	const timed = turnOf(groupTimelineEntries(withTimestamps), 0);
	assert.equal(timed.startedAt, 5000);
	assert.equal(timed.endedAt, 6800, "缺 endedAt 时回退消息时间戳");

	// 模型取最后一条带 model 的 assistant（前面段有、后面段缺也保留）
	const modelCarried = [withMeta(assistant("c1", [text("答")]), { timestamp: 1, model: { provider: "p", modelId: "m" } }), withMeta(assistant("c2", [text("续")]), { timestamp: 2 })];
	assert.deepEqual(JSON.parse(JSON.stringify(turnOf(groupTimelineEntries(modelCarried), 0).model)), { provider: "p", modelId: "m" });
});

test("Web process groups retain prose boundaries and separate the latest automatic group from older tools", () => {
	const { groupWebProcessSegments } = load("src/renderer/src/web/webTimelineGrouping.ts");
	const segments = [
		{ kind: "thinking", id: "plan", texts: ["plan"] },
		{ kind: "tool", id: "one", part: { type: "tool-read" } },
		{ kind: "interim", id: "middle", text: "checkpoint" },
		{ kind: "tool", id: "two", part: { type: "tool-bash" } },
		{ kind: "tool", id: "three", part: { type: "tool-read" } },
	];
	const groups = groupWebProcessSegments(segments);
	assert.deepEqual(
		Array.from(groups, (g) => g.id),
		["web-group:plan", "middle", "web-group:two"],
	);
	assert.deepEqual(
		Array.from(
			groups.flatMap((group) => group.steps ?? [group]),
			(step) => step.id,
		),
		segments.map((s) => s.id),
	);
	assert.equal(groupWebProcessSegments(segments.slice(0, 4)).at(-1).id, groups.at(-1).id);
});

test("ambiguous display ids keep separate rows without a misleading jump target", () => {
	const { projectWebTimelineRows } = load("src/renderer/src/web/webTimelineRows.ts");
	const messages = ["a", "b"].map((entryId) => ({ ...user("same", entryId), metadata: { entryId } }));
	const projection = projectWebTimelineRows(groupTimelineEntries(messages), { hasEarlier: false, empty: false, busyTail: false });
	assert.equal(projection.rowById.size, 4);
	assert.equal(projection.rowByMessage.has("same"), false);
	assert.deepEqual(
		Array.from(visibleRows(projection).slice(1, -1), (row) => row.entry.message.metadata.entryId),
		["a", "b"],
	);
	const [entry] = groupTimelineEntries([assistant("dup", [text("first")]), assistant("dup", [text("final")])]);
	assert.equal(entry.turn.finalText, "final");
	assert.equal(entry.turn.segments[0].text, "first");
});

test("persisted user and turn anchors survive projection renames and prepend collisions", () => {
	const { projectWebTimelineRows } = load("src/renderer/src/web/webTimelineRows.ts");
	const project = (messages) => projectWebTimelineRows(groupTimelineEntries(messages), { hasEarlier: false, empty: false, busyTail: false });
	const records = (id) => [
		{ ...user(id + "-user", "q"), metadata: { entryId: "u" } },
		{ ...assistant(id, [text("answer")]), metadata: { entryId: "a" } },
	];
	const first = project(records("viewer")),
		second = project(records("runtime"));
	for (const suffix of ["", "-user"]) assert.equal(first.rowByMessage.get("viewer" + suffix), second.rowByMessage.get("runtime" + suffix));
	const more = project([user("viewer-user", "old"), ...records("viewer")]);
	assert.ok(more.rowById.has(first.rowByMessage.get("viewer-user")));
	assert.ok(more.ambiguous.has("viewer-user"));
});

test("raw search entries locate projected rows, including a non-leading empty assistant", () => {
	const { projectWebTimelineRows } = load("src/renderer/src/web/webTimelineRows.ts");
	const messages = [user("viewer-u", "question"), assistant("viewer-a", [text("answer")]), assistant("viewer-b", [])].map((m, i) => ({ ...m, metadata: { entryId: "raw" + i } }));
	const project = (rows) => projectWebTimelineRows(groupTimelineEntries(rows), { hasEarlier: false, empty: false, busyTail: false });
	const { rowByMessage } = project(messages);
	for (const [i, m] of messages.entries()) {
		assert.ok(rowByMessage.has("raw" + i));
		assert.equal(rowByMessage.get("raw" + i), rowByMessage.get(m.id));
	}
	assert.equal(project([user("raw2", "different"), ...messages]).rowByMessage.has("raw2"), false);
});

test("Web process heading follows the active tool then failure without changing group boundaries", () => {
	const { webToolActivity, webGroupActivity, groupWebProcessSegments } = load("src/renderer/src/web/webTimelineGrouping.ts");
	const tool = (id, state) => ({ kind: "tool", id, part: { type: "tool-" + id, state } });
	const steps = [tool("read", "input-available"), tool("bash", "output-error"), tool("edit", "output-available")];
	const [g] = groupWebProcessSegments(steps);
	assert.deepEqual({ ...webGroupActivity(g.steps) }, { name: "read", status: "running" });
	steps[0].part.state = "output-available";
	assert.deepEqual({ ...webGroupActivity(g.steps) }, { name: "bash", status: "error" });
	steps[1].part.state = "output-available";
	assert.equal(webGroupActivity(g.steps), undefined);
	assert.equal(webToolActivity({ type: "dynamic-tool", toolName: "read", state: "output-error", aborted: true }).status, "aborted");
	assert.equal(webToolActivity({ type: "tool-read", state: "input-available", errorText: "failed" }).status, "error");
});

function legacyDiffSlot(id = "t:diff:b", timestamp = 500) {
	return { role: "assistant", id, metadata: { entryId: id, ptcNested: true, toolName: "edit", toolCallId: id, timestamp }, parts: [] };
}
test("legacy diff slot alone consumes history without a timestamp row", () => {
	const { projectWebTimelineRows } = load("src/renderer/src/web/webTimelineRows.ts");
	const slot = legacyDiffSlot(),
		entries = groupTimelineEntries([slot]);
	assert.equal(sliceEntriesToBoundary(entries, 1).length, 1);
	for (const hasEarlier of [true, false]) {
		const projection = projectWebTimelineRows(entries, { hasEarlier, empty: false, busyTail: false });
		assert.equal(projection.rowByMessage.has(slot.id), false);
		assert.deepEqual(
			Array.from(visibleRows(projection), (r) => r.kind),
			hasEarlier ? ["leading", "tail"] : ["leading", "empty", "tail"],
		);
	}
});
test("legacy diff slot cannot lend its timestamp or identity to a visible answer", () => {
	const { projectWebTimelineRows } = load("src/renderer/src/web/webTimelineRows.ts");
	const answer = { ...assistant("answer", [text("yes")]), metadata: { entryId: "stable", timestamp: 200 } };
	const entries = groupTimelineEntries([legacyDiffSlot("one", 100), answer, legacyDiffSlot("two", 500)]);
	const turn = entries[0].turn;
	assert.equal(turn.id, "answer");
	assert.equal(turn.startedAt, 200);
	assert.equal(turn.endedAt, 200);
	assert.equal(turn.finalText, "yes");
	const projection = projectWebTimelineRows(entries, { hasEarlier: false, empty: false, busyTail: false });
	for (const id of ["one", "two", "answer", "stable"]) assert.equal(projection.rowByMessage.get(id), "web:entry:e:stable");
});
test("legacy diff slot cannot redirect jumps into the next turn or hide real placeholders", () => {
	const { projectWebTimelineRows } = load("src/renderer/src/web/webTimelineRows.ts");
	const rows = [legacyDiffSlot(), user("q", "hello"), assistant("pending", [])];
	const entries = groupTimelineEntries(rows, { isStreaming: true });
	assert.equal(sliceEntriesToBoundary(entries, turnPrefixBoundary(rows, true)).length, 1);
	const projection = projectWebTimelineRows(entries, { hasEarlier: false, empty: false, busyTail: true });
	assert.equal(projection.rowByMessage.has(rows[0].id), false);
	assert.ok(projection.rowByMessage.has("pending"));
	assert.ok(projection.rowByMessage.has("q"));
});

test("asymmetric live suffixes reuse precisely the completed Web turns", () => {
	for (const [previous, current] of [
		[1, 2],
		[2, 1],
		[1, 3],
		[3, 1],
	]) {
		const frame = [];
		for (let i = 0; i < previous + 1; i++) {
			frame.push(user("u" + i, "question"));
			for (let j = 0; j < (i === previous ? current : 1); j++) frame.push(assistant("a" + i + "-" + j, [text("body" + j)]));
		}
		const boundary = turnPrefixBoundary(frame, true);
		const prefix = sliceEntriesToBoundary(groupTimelineEntries(frame, { isStreaming: true }), boundary);
		assert.ok(prefix);
		const next = [...frame.slice(0, -1), assistant("updated", [text("fresh")])];
		const hit = validTurnPrefix({ messages: frame.slice(0, boundary), entries: prefix, consumed: boundary }, next);
		const combined = [...hit.entries, ...groupTimelineEntries(next.slice(hit.consumed), { isStreaming: true })];
		assert.deepEqual(combined, [...groupTimelineEntries(next, { isStreaming: true })]);
	}
	const one = groupTimelineEntries([assistant("a", [text("x")]), assistant("b", [text("y")])]);
	assert.equal(sliceEntriesToBoundary(one, 1), null);
});

for (const scenario of ["append", "restart", "timestamp", "next user"])
	test("Web cached tail matches full grouping: " + scenario, () => {
		const question = { ...user("new", "Q"), metadata: { timestamp: 100 } };
		const frame = [user("old", "first"), assistant("answer", [text("done")]), question];
		if (scenario !== "timestamp") frame.push(assistant("a", [text("before")]));
		const entries = groupTimelineEntries(frame);
		const cache = { messages: [...frame], entries, consumed: frame.length };
		const next = scenario === "restart" ? frame : [...frame, assistant("late", [text("after")])];
		if (scenario === "next user") next.push(user("last", "again"), assistant("last-a", [text("last")]));
		const isStreaming = scenario === "restart" || scenario === "next user";
		const hit = validTurnPrefix(cache, next, isStreaming);
		assert.ok(hit);
		assert.equal(hit.entries[1], entries[1]);
		const actual = [...hit.entries, ...groupTimelineEntries(next.slice(hit.consumed), { isStreaming })];
		assert.deepEqual(actual, [...groupTimelineEntries(next, { isStreaming })]);
		assert.equal(hit.consumed, 2);
		const independent = validTurnPrefix(cache, [...frame, user("another", "separate")], true);
		assert.equal(independent.consumed, frame.length);
		assert.equal(independent.entries, entries);
	});

test("settled history stops stale tool activity without losing failures or mutating the stream", () => {
	const { webGroupActivity } = load("src/renderer/src/web/webTimelineGrouping.ts");
	const steps = [
		{ kind: "tool", id: "failed", part: { type: "tool-bash", state: "output-error" } },
		{ kind: "tool", id: "live", part: { type: "tool-read", state: "input-available" } },
	];
	const call = { role: "assistant", id: "t", parts: steps.map((s) => s.part) };
	for (const [reason, streaming, expected] of [
		["stop", false, "error"],
		["pending", false, "running"],
		[undefined, true, "running"],
		[undefined, false, "error"],
	]) {
		const answer = { id: "a", role: "assistant", metadata: { stopReason: reason }, parts: [{ type: "text", text: "answer" }] };
		const turn = groupTimelineEntries([call, answer], { isStreaming: streaming })[0].turn;
		assert.equal(webGroupActivity(steps, false, turn.stoppedTools)?.status, expected);
		assert.equal(webGroupActivity(steps.slice(1), false, turn.stoppedTools)?.status, expected === "error" ? undefined : "running");
		assert.equal(call.parts[1].state, "input-available");
	}
});
