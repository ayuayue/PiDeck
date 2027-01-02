import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { shouldActivateAcpHistory, shouldApplyHistorySnapshot, isStaleAgainstLiveStream, decideHistorySnapshotApplication, catchUpRetryDelay, historyContainsReply, withExternalReply } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");

test("ACP 冷会话需要后台激活以恢复 agent 侧历史", () => {
	assert.equal(shouldActivateAcpHistory({ backend: "acp", hasRuntime: false, attempted: false }), true);
	assert.equal(shouldActivateAcpHistory({ backend: "acp", hasRuntime: true, attempted: false }), false, "已有 runtime 时由 session/load 自己重放");
	assert.equal(shouldActivateAcpHistory({ backend: "acp", hasRuntime: false, attempted: true }), false, "同一页面生命周期只尝试一次，轮询不得反复拉起 CLI");
	assert.equal(shouldActivateAcpHistory({ backend: "pi", hasRuntime: false, attempted: false }), false, "pi 历史在本地文件，不需要激活");
	assert.equal(shouldActivateAcpHistory({ backend: "dsh", hasRuntime: false, attempted: false }), false);
});

test("非 ACP 会话的空结果就是权威空历史", () => {
	assert.equal(shouldApplyHistorySnapshot({ backend: "pi", nextCount: 0, previousCount: 3, acpRuntimePending: false }), true);
	assert.equal(shouldApplyHistorySnapshot({ backend: "dsh", nextCount: 0, previousCount: 3, acpRuntimePending: false }), true);
	assert.equal(shouldApplyHistorySnapshot({ backend: undefined, nextCount: 0, previousCount: 0, acpRuntimePending: false }), true);
});

test("ACP runtime 未就绪时的空结果不得覆盖缓存或结束加载态", () => {
	// 冷会话首次打开：没有缓存也要继续 loading，等激活完成后重拉。
	assert.equal(shouldApplyHistorySnapshot({ backend: "acp", nextCount: 0, previousCount: 0, acpRuntimePending: true }), false);
	// 已有缓存：更不能用空结果抹掉。
	assert.equal(shouldApplyHistorySnapshot({ backend: "acp", nextCount: 0, previousCount: 5, acpRuntimePending: true }), false);
});

test("ACP 已有内容时瞬时空结果保留缓存（切会话/重开页面空白页的根因）", () => {
	assert.equal(shouldApplyHistorySnapshot({ backend: "acp", nextCount: 0, previousCount: 5, acpRuntimePending: false }), false);
	assert.equal(shouldApplyHistorySnapshot({ backend: "acp", nextCount: 0, previousCount: 0, acpRuntimePending: false }), true, "真正没有历史的 ACP 会话仍要落到空态");
	assert.equal(shouldApplyHistorySnapshot({ backend: "acp", nextCount: 2, previousCount: 5, acpRuntimePending: false }), true, "非空结果正常应用");
});

// 回归（用户报障：发消息后最新一条回复消失、过一会才又出现）：
// pi 落盘滞后于在途帧，本端 SSE 还在收帧时拉到的磁盘窗口可能比本地还短，
// 这种「落后快照」不得覆盖时间线，否则正在出的回复会被整段抹掉。
test("本端流还活着时，比本地短的磁盘快照不可用来覆盖", () => {
	assert.equal(isStaleAgainstLiveStream({ localStreamLive: true, nextCount: 3, previousCount: 5 }), true);
	assert.equal(isStaleAgainstLiveStream({ localStreamLive: true, nextCount: 5, previousCount: 5 }), false, "同长说明磁盘已追平");
	assert.equal(isStaleAgainstLiveStream({ localStreamLive: true, nextCount: 7, previousCount: 5 }), false, "磁盘更长说明本轮本地流已死，落盘追赶要生效");
	assert.equal(isStaleAgainstLiveStream({ localStreamLive: false, nextCount: 3, previousCount: 5 }), false, "本地流已结束时磁盘才是权威");
});

/* ── 历史快照落地护栏：异步快照不得回退本地更新的时间线 ── */

const msg = (id, role = "assistant", text = "") => ({ id, role, parts: text ? [{ type: "text", text }] : [] });

const assistant = (id, text) => msg(id, "assistant", text);
const user = (id, text) => msg(id, "user", text);

test("发送前取回的旧窗口（比本地短、且本地有快照外的消息）不得覆盖时间线", () => {
	// 本地：历史两条 + 本轮乐观用户消息 + 流式回复
	const localMessages = [msg("h1"), msg("h2"), msg("msg_live_user"), msg("msg_live_assistant")];
	const incomingMessages = [msg("h1"), msg("h2")];
	assert.equal(decideHistorySnapshotApplication({ localMessages, incomingMessages, localStreamLive: false, requestStartedWhileStreaming: false, hasOlderPagesLoaded: false, authoritative: false }), "skip");
});

test("落盘追平（同长或更长）时照常应用，完成乐观消息到历史 id 的归一", () => {
	const incomingMessages = [msg("h1"), msg("h2"), msg("h3"), msg("h4")];
	// 本地同样的四轮，但本轮用的是乐观/流式 id：快照更长 → 应用（收敛到磁盘真相）
	assert.equal(decideHistorySnapshotApplication({ localMessages: [msg("h1"), msg("h2"), msg("msg_u2"), msg("msg_a2")], incomingMessages, localStreamLive: false, requestStartedWhileStreaming: false, hasOlderPagesLoaded: false, authoritative: false }), "apply");
	// 同长也允许（内容以磁盘为准）
	assert.equal(decideHistorySnapshotApplication({ localMessages: incomingMessages, incomingMessages, localStreamLive: false, requestStartedWhileStreaming: false, hasOlderPagesLoaded: false, authoritative: false }), "apply");
});

test("本端流还活着时，比本地短的历史快照一律不落地", () => {
	assert.equal(decideHistorySnapshotApplication({ localMessages: [msg("a"), msg("b")], incomingMessages: [msg("a")], localStreamLive: true, requestStartedWhileStreaming: false, hasOlderPagesLoaded: false, authoritative: false }), "skip");
});

test("已向前翻过更早分页时，最新窗口不得覆盖（否则旧页与滚动位置丢失）", () => {
	assert.equal(decideHistorySnapshotApplication({ localMessages: [msg("old1"), msg("h1"), msg("h2")], incomingMessages: [msg("h1"), msg("h2")], localStreamLive: false, requestStartedWhileStreaming: false, hasOlderPagesLoaded: true, authoritative: false }), "skip");
});

test("显式重载 / ACP 权威重拉跳过护栏：内容确实变了就以磁盘为准", () => {
	const localMessages = [msg("h1"), msg("h2"), msg("msg_live")];
	const incomingMessages = [msg("h1")];
	assert.equal(decideHistorySnapshotApplication({ localMessages, incomingMessages, localStreamLive: false, requestStartedWhileStreaming: false, hasOlderPagesLoaded: true, authoritative: true }), "apply");
});

test("短快照但本地消息全在快照里（同窗口的裁剪）仍可应用", () => {
	// 反向保护：不要为了“短”而永远拒绝——本地没有快照外的消息时，短快照是同窗口的权威视图。
	assert.equal(decideHistorySnapshotApplication({ localMessages: [msg("h1")], incomingMessages: [msg("h1"), msg("h2")], localStreamLive: false, requestStartedWhileStreaming: false, hasOlderPagesLoaded: false, authoritative: false }), "apply");
});

test("流式期间发起的快照一律不落地：多工具回合里它可能比本地条数更多，却仍缺最终回复", () => {
	// 本地：用户消息 + 带工具片的回复（1 条 UI 消息）；流式中取回的磁盘窗口有 user + 2 条 tool
	assert.equal(
		decideHistorySnapshotApplication({
			localMessages: [msg("msg_u"), msg("msg_a")],
			incomingMessages: [msg("h_u"), msg("h_tool1"), msg("h_tool2")],
			localStreamLive: true,
			requestStartedWhileStreaming: true,
			hasOlderPagesLoaded: false,
			authoritative: false,
		}),
		"skip",
		"条数护栏拦不住工具行，必须按「请求发起时刻」拦截",
	);
});

test("手机补拉在磁盘落后时会等一会儿再试，不会无限等", () => {
	assert.equal(catchUpRetryDelay(0), 800);
	assert.equal(catchUpRetryDelay(3), 3200);
	assert.equal(catchUpRetryDelay(4), null);
});

test("切回时缓存的半条回复就是重放流本身，不能再追加同一个 id", () => {
	const question = user("u", "问题");
	const cached = assistant("same", "前半");
	const live = assistant("same", "前半和后半");
	const history = [question, cached];
	const merged = withExternalReply(history, live, cached.id);
	assert.deepEqual([...merged], [question, live]);
	assert.equal(history[1], cached);
	const replay = assistant("same", "前");
	assert.equal(withExternalReply(history, replay, cached.id), history);
	const next = assistant("next", "前半");
	assert.deepEqual([...withExternalReply(history, next, cached.id)], [question, cached, next]);
});

test("外部流与历史重叠时，工具卡之后的中间回答不会重复显示", () => {
	const live = assistant("stream-1", "最终答案");
	const history = [user("u1", "问题"), assistant("disk-1", "最终答案"), msg("tool-1", "assistant")];
	assert.equal(historyContainsReply(history, live, "u1"), true);
	const merged = withExternalReply(history, live, "u1");
	assert.equal(merged.length, 2);
	assert.equal(merged[0].id, "u1");
	assert.equal(merged[1], live);
});

test("外部流只替换 priorId 之后的当前回合，保留之前的历史", () => {
	const before = assistant("old", "上一轮");
	const live = assistant("stream-1", "当前答案");
	const history = [before, user("u1", "问题"), assistant("disk-1", "当前答案"), msg("tool-1")];
	const merged = withExternalReply(history, live, "old");
	assert.deepEqual(
		[...merged].map((message) => message.id),
		["old", "u1", "stream-1"],
	);
	assert.equal(merged[2], live);
});

test("a delayed reply cannot erase a later user turn", () => {
	const prior = user("u1", "one"),
		live = assistant("a1", "same"),
		u2 = user("u2", "two"),
		a2 = assistant("a2", "other");
	const rows = withExternalReply([prior, assistant("a1", "sa"), u2, a2], live, prior.id);
	assert.deepEqual(
		Array.from(rows, (m) => m.id),
		["u1", "a1", "u2", "a2"],
	);
});
test("a missing subscription boundary cannot credit old matching text", () => {
	const old = assistant("old", "same"),
		live = assistant("new", "same");
	assert.equal(historyContainsReply([old], live, "gone"), false);
	assert.deepEqual(
		Array.from(withExternalReply([old], live, "gone"), (m) => m.id),
		["old", "new"],
	);
});

test("partial history can merge without clearing the stream or losing tools", () => {
	const live = assistant("live", "answer");
	const tool = { id: "t", role: "assistant", parts: [{ type: "dynamic-tool", toolCallId: "call" }] };
	const rows = [user("u", "one"), assistant("disk", "ans"), tool, user("u2", "two"), assistant("a2", "answer")];
	assert.equal(historyContainsReply(rows, live, "u"), false);
	assert.deepEqual([...withExternalReply(rows, live, "u")], [rows[0], live, ...rows.slice(2)]);
	assert.equal(historyContainsReply(rows, live, "gone"), false);
	assert.equal(historyContainsReply(rows, rows[4], "gone"), true);
});

test("one row keeps stored tool outputs and waits for live results", () => {
	const tool = { type: "dynamic-tool", toolCallId: "call", state: "output-available", output: 42 };
	const pending = { type: "dynamic-tool", toolCallId: "call", state: "input-available" };
	const disk = assistant("same", "ans"),
		live = assistant("same", "answer");
	disk.parts.unshift(tool);
	const [merged] = withExternalReply([disk], live);
	assert.deepEqual([...merged.parts], [tool, ...live.parts]);
	live.parts.unshift(tool);
	disk.parts = [pending, ...live.parts.slice(1)];
	assert.equal(historyContainsReply([disk], live), false);
	assert.equal(withExternalReply([disk], live)[0].parts[0], tool);
	assert.equal(historyContainsReply([live], live), true);
});

test("moving windows require corroboration and reject tied timestamps", () => {
	const at = (id, timestamp) => ({ ...assistant(id, "answer"), metadata: { timestamp } });
	const live = at("live", 4);
	assert.equal(historyContainsReply([at("old", 2)], live, "gone"), false);
	assert.equal(historyContainsReply([at("old", 4), user("u", "q"), at("disk", 4)], live, "gone"), false);
	assert.equal(historyContainsReply([at("old", 2), user("u", "q"), at("disk", 4)], live, "gone"), true);
});

const { reconcileHistoryWindow, prependHistory } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
const { splitLiveOverlap } = loadTsCommonJs("src/renderer/src/atoms/historySeam.ts");
const stored = (id, entryId) => ({ ...user(id, "same"), metadata: { entryId } });
const paged = { total: 6, nextBefore: 2, paged: true };
const latest = { total: 7, nextBefore: 5 };
test("refresh joins stored entries across display aliases, never across conflicting entries", () => {
	const prefix = stored("first", "start"),
		prior = stored("alias", "e"),
		fresh = stored("runtime", "e"),
		tail = stored("tail", "t");
	const before = [prefix, prior];
	const joined = reconcileHistoryWindow(before, paged, [fresh, tail], latest, false);
	assert.deepEqual([...joined.messages], [prefix, fresh, tail]);
	assert.equal(joined.meta.nextBefore, 2);
	const other = stored("alias", "other");
	assert.deepEqual([...reconcileHistoryWindow(before, paged, [other, tail], latest, false).messages], [other, tail]);
	assert.equal(reconcileHistoryWindow(before, paged, [other], paged, false), null);
	assert.deepEqual([...reconcileHistoryWindow(before, paged, [fresh], latest, true).messages], [fresh]);
});
test("desktop and web share resident precedence, namespaces and within-page deduplication", () => {
	const desktop = (m) => ({ ...m, meta: m.metadata });
	const resident = stored("new", "entry");
	for (const [row, keep] of [
		[stored("old", "entry"), false],
		[stored("new", "other"), true],
		[user("entry", "same"), true],
		[user("new", "same"), true],
		[stored("entry", "different"), true],
	]) {
		const incoming = [row, { ...row }];
		const expected = keep ? [row] : [];
		assert.deepEqual([...splitLiveOverlap(incoming.map(desktop), [desktop(resident)]).messages], expected.map(desktop));
		assert.deepEqual([...prependHistory(incoming, [resident])], [...expected, resident]);
	}
});
test("external replies cannot steal a different persistent entry by id or text", () => {
	const disk = { ...assistant("shared", "same"), metadata: { entryId: "one" } };
	const live = { ...disk, metadata: { entryId: "two" } };
	assert.equal(historyContainsReply([disk], live), false);
	assert.deepEqual([...withExternalReply([disk], live)], [disk, live]);
	assert.equal(historyContainsReply([disk], { ...disk, id: "other" }, "gone"), true);
});

test("a page repeating itself cannot claim a live join or drop a stored blank", () => {
	const a = { id: "a", meta: { entryId: "ea" } };
	const b = { id: "b", meta: { entryId: "eb" } };
	const alone = splitLiveOverlap([a, a], [b]);
	assert.equal(alone.joined, false);
	const joined = splitLiveOverlap([a, b, a, { id: "tail" }], [b]);
	assert.equal(joined.joined, true);
	assert.equal(joined.trailingCount, 1);
	const blank = { ...assistant("blank", ""), metadata: { entryId: "retained" } };
	assert.equal(withExternalReply([assistant("reply", "a"), blank], assistant("reply", "ab"))[1], blank);
});

test("materialized empty entries survive SDK conversion, streaming overlay, grouping and navigation", () => {
	const { materializedTimelinePage } = loadTsCommonJs("src/main/sessions/materializedTimelinePage.ts");
	const { chatMessagesToUiMessages } = loadTsCommonJs("src/renderer/src/web/webApi.ts");
	const { groupTimelineEntries } = loadTsCommonJs("src/renderer/src/web/webTimelineGrouping.ts");
	const { projectWebTimelineRows } = loadTsCommonJs("src/renderer/src/web/webTimelineRows.ts");
	const raw = ["A", "", "C"].map((text, i) => ({ id: "row" + i, role: "assistant", timestamp: i + 1, text }));
	const page = materializedTimelinePage(raw);
	const rows = chatMessagesToUiMessages(page.messages);
	const result = withExternalReply(rows, assistant("sse", "AB"));
	assert.deepEqual(
		Array.from(result, (m) => m.metadata.entryId),
		["row0", "row1", "row2"],
	);
	assert.equal(result[0].parts[0].text, "AB");
	assert.equal(result[1], rows[1]);
	const projection = projectWebTimelineRows(groupTimelineEntries(result), { empty: false, hasEarlier: false, busyTail: false });
	for (const row of rows) assert.equal(projection.rowByMessage.get(row.id), "web:entry:e:row0");
});
test("subscription boundary follows the stored entry across aliases and rejects a reused alias", () => {
	const { webKey } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
	const boundary = { key: webKey(stored("prior", "u")) };
	const live = assistant("stream", "same"),
		answer = assistant("disk", "same");
	assert.equal(historyContainsReply([stored("renamed", "u"), answer], live, boundary), true);
	assert.equal(historyContainsReply([stored("prior", "another"), answer], live, boundary), false);
});

test("an explicit SSE entry survives projection, resets, and cannot authorize an ambiguous mutation", () => {
	const { ExternalReplyMerger } = loadTsCommonJs("src/renderer/src/web/webExternalStream.ts");
	const { uniqueMessage } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
	const merger = new ExternalReplyMerger();
	merger.applyFrame({ type: "start", messageId: "live", messageMetadata: { entryId: "a", timestamp: 2 } });
	const live = merger.applyFrame({ type: "text-delta", delta: "same" }).message;
	const a = { ...assistant("shared", "same"), metadata: { entryId: "a" } },
		b = { ...a, metadata: { entryId: "b" } };
	assert.equal(live.metadata.entryId, "a");
	assert.equal(historyContainsReply([b], live), false);
	assert.equal(historyContainsReply([a], live), true);
	assert.equal(uniqueMessage([a, b], "shared"), undefined);
	assert.equal(uniqueMessage([a], "shared"), a);
	merger.reset();
	merger.applyFrame({ type: "start", messageId: "next" });
	assert.equal(merger.applyFrame({ type: "text-delta", delta: "same" }).message.metadata.entryId, undefined);
});

test("a tool turn settles across real projected rows and never consumes the next turn", () => {
	const { chatMessagesToUiMessages } = loadTsCommonJs("src/renderer/src/web/webApi.ts");
	const { ExternalReplyMerger } = loadTsCommonJs("src/renderer/src/web/webExternalStream.ts");
	const merger = new ExternalReplyMerger();
	for (const frame of [
		{ type: "start", messageId: "live" },
		{ type: "text-delta", delta: "before" },
		{ type: "tool-input-available", toolName: "read", toolCallId: "call_1", input: {} },
		{ type: "tool-output-available", toolCallId: "call_1", output: 1 },
	])
		merger.applyFrame(frame);
	const live = merger.applyFrame({ type: "text-delta", delta: "after" }).message;
	const messages = [
		["user", "question"],
		["assistant", "before"],
		["tool", "result"],
		["assistant", "after"],
		["user", "next"],
		["assistant", "after"],
	].map(([role, text], i) => ({ role, text, id: "row" + i, meta: { entryId: "e" + i, ...(role === "tool" ? { toolCallId: "call_1", toolName: "read", result: 1 } : {}) } }));
	const rows = chatMessagesToUiMessages(messages);
	assert.equal(historyContainsReply(rows, live, "row0"), true);
	assert.equal(rows[2].parts[0].toolCallId, "call_1");
	assert.deepEqual([...withExternalReply(rows, live, "row0")], [...rows]);
	for (const n of [2, 3]) {
		const partial = rows.slice(0, n);
		assert.equal(historyContainsReply(partial, live, "row0"), false);
		const parts = withExternalReply(partial, live, "row0")
			.slice(1)
			.flatMap((row) => row.parts);
		assert.equal(parts.filter((p) => p.toolCallId).length, 1);
		assert.equal(
			parts
				.filter((p) => p.type === "text")
				.map((p) => p.text)
				.join(""),
			"beforeafter",
		);
	}
	assert.equal(historyContainsReply([...rows.slice(0, 3), ...rows.slice(4)], live, "row0"), false);
});

test("parallel tool order, pending output, missing IDs and later turns remain distinct", () => {
	const { chatMessagesToUiMessages } = loadTsCommonJs("src/renderer/src/web/webApi.ts");
	const { ExternalReplyMerger } = loadTsCommonJs("src/renderer/src/web/webExternalStream.ts");
	const tool = (toolCallId) => ({ role: "tool", id: "row-" + toolCallId, text: "ok", meta: { toolCallId, toolName: "read", result: 1 } });
	const text = (id, value) => ({ id, role: "assistant", text: value });
	for (const reverse of [true, false])
		for (const prose of [false, true]) {
			const merger = new ExternalReplyMerger();
			merger.applyFrame({ type: "start", messageId: "sse" });
			if (prose) merger.applyFrame({ type: "text-delta", delta: "first  " });
			for (const id of ["one", "two"]) merger.applyFrame({ type: "tool-input-available", toolCallId: id, toolName: "read" });
			for (const id of ["two", "one"]) merger.applyFrame({ type: "tool-output-available", toolCallId: id, output: 1 });
			if (prose) merger.applyFrame({ type: "text-delta", delta: " second" });
			const live = merger.finish().message;
			const cards = [tool("one"), tool("two")];
			if (reverse) cards.reverse();
			const rows = chatMessagesToUiMessages(prose ? [text("a", "first"), ...cards, text("b", "second")] : cards);
			assert.equal(historyContainsReply(rows, live), true);
			assert.equal(withExternalReply(rows, live), rows);
			const partial = rows.slice(0, prose ? 2 : 1);
			assert.equal(historyContainsReply(partial, live), false);
			const merged = withExternalReply(partial, live);
			assert.deepEqual(
				Array.from(merged)
					.flatMap((m) => Array.from(m.parts, (p) => p.toolCallId))
					.filter(Boolean)
					.sort(),
				["one", "two"],
			);
			assert.equal(historyContainsReply([...partial, user("next", "q"), ...rows.slice(partial.length)], live), false);
		}
	const [unknown] = chatMessagesToUiMessages([tool(undefined)]);
	assert.equal(unknown.parts[0].toolCallId, "hist-row-undefined");
});

function projectedFixture(thinking = true) {
	const { AgentMessageProjector } = loadTsCommonJs("src/main/pi/AgentMessageProjector.ts");
	const { chatMessagesToUiMessages } = loadTsCommonJs("src/renderer/src/web/webApi.ts");
	const { ExternalReplyMerger } = loadTsCommonJs("src/renderer/src/web/webExternalStream.ts");
	const projector = new AgentMessageProjector({ translate: (key) => key, isAskAborted: () => false });
	const prose = (text) => [...(thinking ? [{ type: "thinking", thinking: "synthetic" }] : []), { type: "text", text }];
	const messages = projector.convert(
		"agent",
		[
			{ role: "user", content: "question", timestamp: 1 },
			{ role: "assistant", content: [...prose("checking"), { type: "toolCall", name: "read", id: "call_1", arguments: {} }], timestamp: 2, stopReason: "toolUse" },
			{ role: "toolResult", toolName: "read", toolCallId: "call_1", content: [{ type: "text", text: "ok" }], timestamp: 3, isError: false },
			{ role: "assistant", content: prose("done"), timestamp: 4, stopReason: "stop" },
		],
		["user", "before", "tool", "after"],
	);
	const rows = chatMessagesToUiMessages(messages);
	const merger = new ExternalReplyMerger();
	for (const frame of [
		{ type: "start", messageId: "sse" },
		{ type: "text-delta", delta: "checking" },
		{ type: "tool-input-available", toolName: "read", toolCallId: "call_1", input: {} },
		{ type: "tool-output-available", toolCallId: "call_1", output: "ok" },
		{ type: "text-delta", delta: "done" },
	])
		merger.applyFrame(frame);
	return { rows, live: merger.finish().message };
}
function visibleReply(rows) {
	return Array.from(rows)
		.filter((r) => r.role === "assistant")
		.flatMap((r) => Array.from(r.parts))
		.filter((p) => p.type === "text")
		.map((p) => p.text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, "").trim())
		.join("");
}
test("pi projection with reasoning settles once at every persisted prefix", () => {
	const { rows, live } = projectedFixture();
	assert.equal(rows.length, 4);
	assert.ok(rows[1].parts.some((p) => p.type === "text" && p.text.includes("<thinking>")));
	assert.equal(rows[2].parts[0].toolCallId, "call_1");
	for (let n = 1; n <= 4; n++) {
		const partial = rows.slice(0, n);
		const merged = withExternalReply(partial, live, rows[0].id);
		assert.equal(visibleReply(merged), "checkingdone", "prefix " + n);
		assert.equal(
			Array.from(merged)
				.flatMap((r) => Array.from(r.parts))
				.filter((p) => p.toolCallId).length,
			1,
		);
		assert.equal(historyContainsReply(partial, live, rows[0].id), n === 4);
	}
});
test("a missing subscription boundary does not fold the previous tail into an anchored tool run", () => {
	const { rows, live } = projectedFixture(false);
	const tail = { role: "assistant", id: "previous", parts: [{ type: "text", text: "old" }] };
	for (const n of [3, 4]) {
		const slice = [tail, ...rows.slice(1, n)];
		const merged = withExternalReply(slice, live, "evicted");
		assert.equal(merged[0], tail);
		assert.equal(visibleReply(merged), "oldcheckingdone");
		assert.equal(historyContainsReply(slice, live, "evicted"), n === 4);
	}
});
test("plain pi text with a reasoning block settles against visible text", () => {
	const { rows } = projectedFixture();
	assert.equal(historyContainsReply([rows[0], rows[3]], { role: "assistant", id: "sse", parts: [{ type: "text", text: "done" }] }, rows[0].id), true);
});

function reusedCallFixture() {
	const { chatMessagesToUiMessages } = loadTsCommonJs("src/renderer/src/web/webApi.ts");
	const { ExternalReplyMerger } = loadTsCommonJs("src/renderer/src/web/webExternalStream.ts");
	const merger = new ExternalReplyMerger();
	merger.applyFrame({ type: "start", messageId: "transport" });
	merger.applyFrame({ type: "tool-input-available", toolCallId: "shared", toolName: "read", input: {} });
	merger.applyFrame({ type: "tool-output-available", toolCallId: "shared", output: "first" });
	merger.applyFrame({ type: "text-delta", delta: "answer" });
	const card = (id) => chatMessagesToUiMessages([{ role: "tool", id, text: id, meta: { entryId: id, toolName: "read", toolCallId: "shared", result: id } }])[0];
	return { live: merger.finish().message, first: card("first"), second: card("second") };
}
test("a later tool call cannot complete or replace a partial subscription turn", () => {
	const { live, second } = reusedCallFixture();
	for (const tail of [[], [assistant("later", "answer")], [assistant("later", "different")]]) {
		const rows = [stored("renamed", "u"), assistant("partial", "ans"), user("next", "Q"), second, ...tail];
		const boundary = { key: "e:u" };
		assert.equal(historyContainsReply(rows, live, boundary), false);
		const merged = withExternalReply(rows, live, boundary);
		assert.deepEqual([...merged.slice(2)], rows.slice(2));
		assert.equal(visibleReply(merged.slice(0, 2)), "answer");
	}
});
test("reused tool IDs without a unique turn boundary cannot claim either reply", () => {
	const { live, first, second } = reusedCallFixture();
	for (const boundary of [undefined, { key: "e:evicted" }, "duplicate"]) {
		const rows = [user("duplicate", "Q"), first, assistant("before", "answer"), user("duplicate", "Q"), second];
		assert.equal(historyContainsReply(rows, live, boundary), false);
		assert.deepEqual([...withExternalReply(rows, live, boundary)], [...rows, live]);
	}
});
test("a known turn or stored identity still resolves a reused tool ID", () => {
	const { live, first, second } = reusedCallFixture();
	const rows = [user("a", "Q"), first, assistant("before", "answer"), user("b", "Q"), second];
	assert.equal(historyContainsReply(rows, live, "a"), true);
	for (const [reply, boundary] of [
		[live, "b"],
		[{ ...live, metadata: { entryId: "second" } }, "missing"],
	]) {
		const merged = withExternalReply(rows, reply, boundary);
		assert.deepEqual([...merged.slice(0, 4)], rows.slice(0, 4));
		assert.equal(visibleReply(merged.slice(4)), "answer");
		assert.equal(merged.length, 5);
	}
});

test("a lone reused tool ID cannot replace a conflicting output after boundary eviction", () => {
	const { live, second } = reusedCallFixture();
	for (const boundary of [undefined, { key: "e:gone" }]) {
		for (const rows of [[second], [second, assistant("other", "answer")]]) {
			assert.deepEqual([...withExternalReply(rows, live, boundary)], [...rows, live]);
			assert.equal(historyContainsReply(rows, live, boundary), false);
		}
	}
});
test("known stored tool output survives a late frame with the same display ID", () => {
	const { live, second } = reusedCallFixture();
	for (const frame of [live, { ...live, id: second.id, metadata: second.metadata }]) {
		const merged = withExternalReply([user("a", "question"), second], frame, "a");
		assert.equal(merged.length, 2);
		assert.equal(merged[1].parts[0].output, "second");
		assert.equal(visibleReply(merged.slice(1)), "answer");
	}
});
test("stored identity beats a colliding transport alias on another tool row", () => {
	const { live, first, second } = reusedCallFixture();
	const rows = [first, user("next", "Q"), second];
	const reply = { ...live, id: first.id, metadata: second.metadata };
	const merged = withExternalReply(rows, reply);
	assert.equal(merged[0], first);
	assert.equal(merged[2].parts[0].output, "second");
	assert.equal(visibleReply(merged.slice(2)), "answer");
	assert.deepEqual([...withExternalReply(rows, { ...reply, metadata: { entryId: "third" } })].slice(0, 3), rows);
});

function finishedAnswer(text = "ans") {
	return { ...assistant("finished", text), metadata: { stopReason: "stop" } };
}
test("Web stop confines a late tool upgrade to its original answer", () => {
	const { live, first, second } = reusedCallFixture();
	const rows = [user("a", "Q"), first, finishedAnswer(), second, assistant("other", "wer")];
	for (const [frame, boundary] of [
		[live, "a"],
		[{ ...live, metadata: first.metadata }, "missing"],
	]) {
		assert.equal(historyContainsReply(rows, frame, boundary), false);
		const merged = withExternalReply(rows, frame, boundary);
		assert.equal(visibleReply(merged.slice(0, 3)), "answer");
		assert.equal(merged[3], second);
		assert.equal(merged[4], rows[4]);
	}
});
test("Web stop blocks a later tool ID even across empty records", () => {
	const { live, second } = reusedCallFixture();
	const rows = [user("a", "Q"), finishedAnswer(), { role: "assistant", id: "empty", parts: [], metadata: { entryId: "empty" } }, second];
	const merged = withExternalReply(rows, live, "a");
	assert.equal(merged[3], second);
	assert.equal(visibleReply(merged.slice(0, 2)), "answer");
	assert.equal(merged[1].metadata.stopReason, "stop");
});
test("Web stop prevents ambiguous reuse without a subscription anchor", () => {
	const { live, first } = reusedCallFixture();
	const rows = [first, finishedAnswer("answer"), { ...first, id: "later", metadata: { entryId: "later" } }];
	assert.equal(historyContainsReply(rows, live, "missing"), false);
	assert.deepEqual([...withExternalReply(rows, live, "missing")], [...rows, live]);
});
test("Web stop excludes previous matching text from an exact tool replay", () => {
	const { live, second } = reusedCallFixture();
	const frame = { ...live, metadata: second.metadata, parts: [...live.parts].reverse() };
	const rows = [finishedAnswer("answer"), second];
	assert.equal(historyContainsReply(rows, frame), false);
	assert.equal(visibleReply(withExternalReply(rows, frame).slice(1)), "answer");
});
test("Web stop still allows toolUse and unmarked continuations", () => {
	const { live, first } = reusedCallFixture();
	for (const stopReason of ["toolUse", undefined]) {
		const rows = [first, { ...assistant("part", "ans"), metadata: { stopReason } }, assistant("tail", "wer")];
		assert.equal(historyContainsReply(rows, live), true);
	}
});

test("cold Web history can remove stale interior rows only between the same anchors", () => {
	const u = { id: "question" },
		p = { id: "partial" },
		tail = { id: "old", metadata: { entryId: "end", historyError: true } };
	const disk = { ...tail, id: "new" };
	const input = { localMessages: [u, p, tail], incomingMessages: [u, disk], localStreamLive: false, requestStartedWhileStreaming: false, hasOlderPagesLoaded: false, authoritative: false, completeCacheRefresh: true };
	assert.equal(decideHistorySnapshotApplication(input), "apply");
	assert.equal(decideHistorySnapshotApplication({ ...input, localMessages: [u, tail, tail] }), "apply", "deduplicate when every key remains");
	for (const diff of [
		{ completeCacheRefresh: false },
		{ localStreamLive: true },
		{ requestStartedWhileStreaming: true },
		{ hasOlderPagesLoaded: true },
		{ incomingMessages: [u, { id: "old" }] },
		{ incomingMessages: [u, { id: "old", metadata: { entryId: "other" } }] },
		{ incomingMessages: [{ id: "another" }, disk] },
		{ localMessages: [u, tail, p] },
		{ localMessages: [u, p, tail, tail] },
		{ localMessages: [u, p, { id: "b" }, tail], incomingMessages: [u, { id: "c" }, disk] },
	]) {
		assert.equal(decideHistorySnapshotApplication({ ...input, ...diff }), "skip", JSON.stringify(diff));
	}
});

test("mixed refresh preserves a verified native prefix and drops a rewritten prefix", async () => {
	const { verifyMixedPrefix } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
	const { firstAutomationCursor } = loadTsCommonJs("src/shared/automationSessionEntries.ts");
	const meta = { ...paged, indexVersion: "1:200", appendOrigin: "1:200" };
	const latest = { nextBefore: firstAutomationCursor, total: 2 };
	const old = stored("legacy", "legacy"),
		head = stored("a", "a"),
		tail = stored("b", "b");
	const fresh = await verifyMixedPrefix(meta, latest, async (before) => {
		assert.equal(before, firstAutomationCursor);
		return meta;
	});
	const joined = reconcileHistoryWindow([old, head], meta, [head, tail], fresh, false);
	assert.deepEqual([...joined.messages], [old, head, tail]);
	assert.equal(joined.meta.nextBefore, meta.nextBefore);
	const changed = await verifyMixedPrefix(meta, latest, async () => ({ ...meta, indexVersion: "2:200" }));
	assert.deepEqual([...reconcileHistoryWindow([old, head], meta, [head, tail], changed, false).messages], [head, tail]);
});
test("a shared Web seam cannot retain rows across a rewrite, even with a larger file", () => {
	const old = { ...paged, indexVersion: "1:100", appendOrigin: "1:100" };
	const prev = [stored("obsolete", "b"), stored("shared", "c")];
	const next = [stored("shared", "c"), stored("new", "d")];
	const { canExtendWebHistory, canPrependWebHistory } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
	for (const indexVersion of ["2:100", "2:120", "2:80"]) {
		const page = { ...latest, indexVersion, appendOrigin: indexVersion };
		assert.deepEqual([...reconcileHistoryWindow(prev, old, next, page, false).messages], next);
		assert.equal(canExtendWebHistory(old, page), false);
	}
	const append = { ...latest, indexVersion: "2:120", appendOrigin: "1:100" };
	assert.equal(canExtendWebHistory(old, append), true);
	assert.equal(reconcileHistoryWindow(prev, old, next, append, false).messages[0], prev[0]);
	assert.equal(canExtendWebHistory(append, old), false);
	const { firstAutomationCursor } = loadTsCommonJs("src/shared/automationSessionEntries.ts");
	assert.equal(canPrependWebHistory({ nextBefore: firstAutomationCursor, total: 1 }, old), true);
	assert.equal(canPrependWebHistory({ nextBefore: 3, total: 5 }, old), false);
});

test("a retired run must not survive a shared Web seam or a shorter snapshot", () => {
	const { canExtendWebHistory, canPrependWebHistory, webPageMeta, webHistoryChanged } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
	const prior = { ...paged, automationVersion: "old" };
	const page = { ...latest, automationVersion: "new" };
	const current = stored("current", "current");
	assert.equal(canExtendWebHistory(prior, page), false);
	assert.equal(canPrependWebHistory(prior, page), false);
	assert.equal(canExtendWebHistory(prior, { total: 0, nextBefore: null }), false);
	assert.deepEqual([...reconcileHistoryWindow([stored("deleted", "deleted"), current], prior, [current], page, false).messages], [current]);
	assert.equal(webPageMeta(page).automationVersion, "new");
	const { automationMessageId, firstAutomationCursor } = loadTsCommonJs("src/shared/automationSessionEntries.ts");
	const cached = stored("cache", automationMessageId("removed", 0));
	assert.ok(webHistoryChanged(undefined, { total: 0, nextBefore: null }, [cached]));
	assert.equal(webHistoryChanged(undefined, page, [current]), false);
	for (const indexVersion of [undefined, "1:100"]) {
		const native = { nextBefore: 3, total: 4, indexVersion };
		assert.ok(canPrependWebHistory({ ...prior, nextBefore: firstAutomationCursor }, native));
		const mixed = { ...webPageMeta(native, prior), paged: true };
		assert.equal(mixed.automationVersion, "old");
		assert.ok(canPrependWebHistory(mixed, { ...native, nextBefore: null }));
		assert.equal(canExtendWebHistory(mixed, page), false);
	}
});
