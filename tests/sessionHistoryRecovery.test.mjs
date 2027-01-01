import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
const load = createTsSandbox({ stubs: { "../utils/perfProbe": { perfSpan: () => () => undefined } } });
const atoms = load("src/renderer/src/atoms/session-atoms.ts");
const { resolveEarlierHistoryCursor } = load("src/renderer/src/components/session/timeline/historyPagePolicy.ts");
const sessionId = "reading";
const row = (n) => ({ id: "message-" + n, role: "assistant", text: "sample", meta: { entryId: "entry-" + n } });
const tool = (n) => ({ id: "tool-" + n, role: "tool", text: "result" });
const summary = { id: "summary", role: "system", text: "history", meta: { type: "compaction" } };

test("活动窗口的文件位置与运行时下标不一致时，读页和提交使用同一游标", () => {
	const store = createStore();
	const get = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "runtime", messages: [tool(1)], windowStart: 18, windowStartFilePos: 24 });
	const current = get();
	const cursor = resolveEarlierHistoryCursor({ ...current, windowMessages: current.messages });
	assert.equal(cursor.before, 24);
	const prepend = (before) => store.set(atoms.prependSessionHistoryPageAtom, { sessionId, before, expectedRevision: current.revision, page: { messages: [row(23)], total: 25, nextBefore: 23 } });
	assert.equal(prepend(22), false);
	assert.equal(prepend(cursor.before), true);
	assert.equal(get().history.messages[0].id, "message-23");
	assert.equal(prepend(24), false);
});

test("实时前缀达到预算，连续摘要和工具投影不能清空历史或中断下一次 flush", () => {
	const store = createStore();
	const get = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	const emit = (slideOut) => store.set(atoms.applySessionRuntimeEventAtom, { sessionId, agentId: "agent", runtimeGeneration: 1, sourceChannel: "agents:message", payload: { agentId: "agent", windowStart: 516, windowStartFilePos: 700, totalLength: 517, slideOut, messages: [row(900)] } });
	const slide = [row(1), row(2), summary, tool(3), ...Array.from({ length: 509 }, (_, i) => row(i + 4)), tool(800)];
	emit(slide);
	assert.equal(get().messages[0].id, "message-900");
	assert.equal(get().history.messages.length, 512);
	assert.equal(get().history.recoveryBeforeEntryId, "entry-4");
	emit([]);
	const current = get();
	const cursor = resolveEarlierHistoryCursor({ runtimeHistory: current.history, windowMessages: current.messages, windowStartFilePos: 0 });
	assert.equal(cursor.beforeEntryId, "entry-4");
	assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId, before: cursor.before, expectedRevision: current.revision, page: { messages: slide.slice(0, 4), total: 701, nextBefore: null } }), true);
	const history = get().history;
	assert.deepEqual(
		Array.from(history.messages.slice(0, 5), (m) => m.id),
		Array.from(slide.slice(0, 5), (m) => m.id),
	);
	assert.equal(history.nextAfterEntryId, "entry-511");
});

test("运行中超大页裁剪后保留更新端续页，不能跳过中间的工具结果", () => {
	const store = createStore();
	const get = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "runtime", messages: [row(800)], windowStart: 800 });
	const incoming = Array.from({ length: 800 }, (_, i) => row(i));
	incoming[511] = tool(511);
	const accepted = store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision: get().revision, page: { messages: incoming, total: 801, nextBefore: null } });
	assert.equal(accepted, true);
	assert.equal(get().history.nextAfterEntryId, "entry-510");
	const current = get();
	assert.equal(store.set(atoms.appendSessionMessagePageAtom, { sessionId, expectedRevision: current.revision, afterEntryId: current.history.nextAfterEntryId, page: { messages: incoming.slice(511, 600), total: 801, nextBefore: 511, nextAfterEntryId: "entry-599" } }), true);
	assert.equal(get().history.messages.filter((m) => m.id === "tool-511").length, 1);
	assert.equal(get().history.messages.at(-1).id, "message-599");
});

test("来页被半窗预算截短后不跨缺口拼回原前缀", () => {
	const store = createStore();
	const get = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "runtime", messages: [row(800)], windowStart: 800, history: { messages: [row(799)], nextBefore: 799 } });
	const page = { messages: Array.from({ length: 799 }, (_, i) => row(i)), total: 801, nextBefore: null };
	assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision: get().revision, before: 799, page }), true);
	const h = get().history;
	assert.equal(h.messages.length, 256);
	assert.equal(h.messages.at(-1).id, "message-255");
	assert.equal(h.nextAfterEntryId, "entry-255");
});
test("前缀全是未落盘投影时仍接收实时消息，用窗口原来的文件位置恢复", () => {
	const store = createStore();
	store.set(atoms.applySessionRuntimeEventAtom, { sessionId, agentId: "agent", runtimeGeneration: 1, sourceChannel: "agents:message", payload: { agentId: "agent", windowStart: 540, windowStartFilePos: 710, totalLength: 541, slideOut: Array.from({ length: 540 }, (_, i) => tool(i)), messages: [row(710)] } });
	const current = store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	assert.equal(current.messages[0].id, "message-710");
	assert.equal(resolveEarlierHistoryCursor({ ...current, runtimeHistory: current.history, windowMessages: current.messages }).beforeEntryId, "entry-710");
});

function streamingHistory() {
	const store = createStore();
	const get = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	const send = (payload = {}, runtimeGeneration = 1) =>
		store.set(atoms.applySessionRuntimeEventAtom, { sessionId, agentId: "agent", runtimeGeneration, sourceChannel: "agents:message", payload: { agentId: "agent", windowStart: 10, windowStartFilePos: 10, totalLength: 12, messages: [row(10), row(11)], fileVersion: "1:500", ...payload } });
	send();
	const page = { messages: [row(8), row(9)], total: 12, nextBefore: 8, indexVersion: "1:500" };
	const prepend = (expectedRevision, extra = {}) => store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision, page, ...extra });
	return { store, get, send, prepend };
}

test("重复页和乱序到达的旧页不能重复插入同一事件，也不能覆盖迟到的尾部更新", () => {
	const { get, send, prepend } = streamingHistory();
	const first = get().revision;
	const page = { messages: [row(8), row(9), { ...row(9), id: "alias" }, row(10)], nextBefore: 8, total: 12, indexVersion: "1:500" };
	send({ upsertFrom: 11, messages: [{ ...row(11), text: "new" }] });
	assert.equal(prepend(first, { before: 9, page }), false);
	assert.equal(prepend(first, { before: 10, page }), true);
	assert.equal(prepend(first, { before: 10, page }), false);
	assert.deepEqual(
		Array.from(get().history.messages, (message) => message.id),
		["message-8", "message-9"],
	);
	assert.equal(get().messages.at(-1).text, "new");
});

test("停止后尾部快照向前多覆盖一轮，只消除接缝重复，不裁掉已经读到的开头", () => {
	const { reconcileHistoryPrefix } = load("src/renderer/src/atoms/session-history-atoms.ts");
	const messages = Array.from({ length: 72 }, (_, i) => ({ ...row(i), role: i % 2 ? "assistant" : "user" }));
	const history = { messages, nextBefore: null, version: "1:500" };
	const segment = [...messages.slice(-2), row(72)];
	const result = reconcileHistoryPrefix(history, segment, "1:500");
	assert.deepEqual(
		Array.from([...result.messages, ...segment], (m) => m.id),
		[...messages, row(72)].map((m) => m.id),
	);
	assert.equal(result.nextBefore, null);
	assert.equal(result.recoveryBeforeEntryId, undefined);
	assert.equal(reconcileHistoryPrefix(history, segment, "2:400"), undefined);
});
test("同代历史按方向只接受第一个有效提交，流式追加和重复投递不改变顺序", () => {
	function* permutations(remaining) {
		if (!remaining.length) yield [];
		for (const event of remaining) {
			for (const rest of permutations(remaining.filter((other) => other !== event))) yield [event, ...rest];
		}
	}
	for (const events of permutations(["older", "newer", "duplicate", "stream"])) {
		const { get, store, send, prepend } = streamingHistory();
		const version = { total: 12, indexVersion: "1:500" };
		const initial = get().revision;
		assert.equal(prepend(initial, { replace: true, targetEntryId: "entry-5", page: { ...version, messages: [row(5), row(6)], nextBefore: 5, nextAfterEntryId: "entry-6" } }), true);
		const revision = get().revision;
		let winner;
		let tail = "sample";
		for (const event of events) {
			if (event === "stream") {
				tail = "streamed";
				send({ upsertFrom: 11, messages: [{ ...row(11), text: tail }] });
			} else {
				const accepted =
					event === "older"
						? prepend(revision, { before: 5, page: { ...version, messages: [row(4), row(4), row(5)], nextBefore: 4 } })
						: store.set(atoms.appendSessionMessagePageAtom, { sessionId, expectedRevision: revision, afterEntryId: "entry-6", page: { ...version, messages: [row(6), row(7), row(7)], nextBefore: 6, nextAfterEntryId: "entry-7" } });
				assert.equal(accepted, !winner, events.join(","));
				winner ??= event === "older" ? "older" : "newer";
			}
			const expected = winner === "older" ? [4, 5, 6] : winner === "newer" ? [5, 6, 7] : [5, 6];
			assert.deepEqual(
				Array.from(get().history.messages, (message) => message.meta.entryId),
				expected.map((n) => row(n).meta.entryId),
			);
			assert.equal(get().messages.at(-1).text, tail);
		}
	}
});

test("连续输出只改末尾，不能让在途的历史页、定位和向后翻页一直失效", () => {
	const { store, get, send, prepend } = streamingHistory();
	const first = get().revision;
	for (let i = 0; i < 12; i++) send({ upsertFrom: 11, messages: [{ ...row(11), text: String(i) }] });
	assert.ok(get().revision > first);
	assert.equal(prepend(first), true);
	assert.equal(get().messages.at(-1).text, "11");
	assert.equal(prepend(first, { replace: true }), false);
	const next = get().revision;
	send({ messages: [row(10), row(11), row(12)], totalLength: 13, fileVersion: "2:600" });
	assert.equal(prepend(next, { replace: true, targetEntryId: "entry-2", page: { messages: [row(2), row(3)], nextBefore: 2, nextAfterEntryId: "entry-3", total: 12, indexVersion: "1:500" } }), true);
	const jump = get().revision;
	send({ upsertFrom: 12, totalLength: 13, messages: [{ ...row(12), text: "late" }], fileVersion: "2:600" });
	const append = () => store.set(atoms.appendSessionMessagePageAtom, { sessionId, expectedRevision: jump, afterEntryId: "entry-3", page: { messages: [row(4)], total: 13, nextBefore: 4, nextAfterEntryId: "entry-4", indexVersion: "2:600" } });
	assert.equal(append(), true);
	assert.equal(append(), false);
	assert.deepEqual(
		Array.from(get().history.messages, (m) => m.id),
		["message-2", "message-3", "message-4"],
	);
	assert.equal(get().messages.at(-1).text, "late");
	assert.equal(store.set(atoms.clearSessionHistoryAtom, sessionId), true);
	assert.equal(prepend(jump, { replace: true }), false);
});

test("更换运行实例、改写文件、窗口边界变化不能放行旧请求", () => {
	for (const [patch, generation] of [[{}, 2], [{ fileVersion: "2:100" }], [{ fileVersion: "2:500" }], [{ messages: [row(7), row(11)] }], [{ windowStartFilePos: 9 }], [{ windowStart: 9 }]]) {
		const { get, send, prepend } = streamingHistory();
		const old = get().revision;
		send(patch, generation);
		assert.equal(prepend(old, { replace: true }), false, JSON.stringify(patch));
	}
});

test("resident jump invalidates old history generations and late page tickets", () => {
	for (const version of ["1:500", "2:300"]) {
		const { get, prepend } = streamingHistory();
		assert.equal(prepend(get().revision), true);
		const old = get().revision;
		const jump = prepend(old, { replace: true, targetEntryId: "entry-10", page: { messages: [row(10)], total: 12, nextBefore: 10, indexVersion: version } });
		assert.equal(jump, true);
		assert.equal(get().history?.version, version === "1:500" ? "1:500" : undefined);
		assert.ok(get().revision > old);
		assert.equal(prepend(old, { before: 8, page: { messages: [row(7)], nextBefore: 7, total: 12, indexVersion: "1:500" } }), false);
	}
});
test("an outline jump back into the runtime tail must not publish an empty detached history", () => {
	const { get, prepend } = streamingHistory();
	const jump = (n) => prepend(get().revision, { replace: true, targetEntryId: "entry-" + n, page: { messages: [row(n)], total: 12, nextBefore: n, nextAfterEntryId: "entry-" + n, indexVersion: "1:500" } });
	assert.equal(jump(2), true);
	assert.equal(get().history.messages[0].id, "message-2");
	assert.equal(jump(10), true);
	assert.equal(get().history, undefined);
	const current = get();
	const visible = current.history?.nextAfterEntryId ? current.history.messages : [...(current.history?.messages ?? []), ...current.messages];
	assert.deepEqual(
		Array.from(visible, (m) => m.id),
		["message-10", "message-11"],
	);
});

test("a jump recovers from an empty detached page without discarding an attached prefix", () => {
	const { store, get, prepend } = streamingHistory();
	const jump = () => prepend(get().revision, { replace: true, targetEntryId: "entry-11", page: { messages: [row(11)], total: 12, nextBefore: 11, indexVersion: "1:500" } });
	assert.equal(prepend(get().revision), true);
	const attached = get().history;
	assert.equal(jump(), true);
	assert.equal(get().history, attached);
	const old = get().revision;
	store.set(atoms.sessionMessagesCacheAtom, { [sessionId]: { ...get(), history: { messages: [], nextBefore: null, nextAfterEntryId: "entry-11" } } });
	assert.equal(jump(), true);
	assert.equal(get().history, undefined);
	assert.equal(prepend(old), false);
});

for (const [grow, version, keep] of [
	[false, "3:700", true],
	[true, "3:700", false],
	[true, "3:1000", false],
	[true, "3:1100", true],
	[false, "3:500", false],
]) {
	test(`resident jump checks both prefix and runtime version: ${grow} -> ${version}`, () => {
		const { get, send, prepend } = streamingHistory();
		assert.equal(prepend(get().revision), true);
		if (grow) send({ fileVersion: "2:1000" });
		const before = get();
		assert.equal(prepend(before.revision, { replace: true, targetEntryId: "entry-10", page: { messages: [row(10)], total: 12, nextBefore: 10, indexVersion: version } }), true);
		assert.equal(!!get().history, keep);
		assert.equal(prepend(before.revision), false);
	});
}

test("a new local generation drops the retained page even when mtime and size repeat", () => {
	const { get, send, prepend } = streamingHistory();
	const version = (letter) => "1:g" + letter.repeat(64) + ":500";
	const page = { messages: [row(8), row(9)], total: 12, nextBefore: 8, indexVersion: version("a") };
	send({ fileVersion: version("a"), fileVersionSource: "runtime-load", snapshotSequence: 1 });
	assert.ok(prepend(get().revision, { page }));
	const old = get().revision;
	send({ fileVersion: version("b"), fileVersionSource: "runtime-load", snapshotSequence: 2 });
	assert.equal(get().history, undefined);
	assert.equal(prepend(old, { page }), false);
	assert.ok(prepend(get().revision, { page: { ...page, indexVersion: version("b"), messages: [{ ...row(8), text: "corrected" }, row(9)] } }));
	assert.equal(get().history.messages[0].text, "corrected");
	send({ fileVersion: version("a"), fileVersionSource: "runtime-load", snapshotSequence: 1 });
	assert.equal(get().history.messages[0].text, "corrected");
});
