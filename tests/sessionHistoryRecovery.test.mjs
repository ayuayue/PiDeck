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
