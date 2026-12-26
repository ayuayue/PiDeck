import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

/**
 * 一个沙箱实例 = 一份模块图。
 *
 * 相对 import 由它按源文件目录解析（含 .ts/.tsx 与目录 index），模块缓存在求值前入表，
 * 所以循环依赖（session-atoms 与 composer-atoms 互引）和菱形依赖（两个分支引同一个 leaf）
 * 拿到的都是同一份 exports。手写 require 桥做不到这两点：维护者实测目录导入报 EISDIR、
 * 菱形依赖的引用比较为 false。
 *
 * 需要替身的只有生产里会碰 IO 的探针：分段计时在关闭态是空函数，桩掉即可。
 */
function loadAtoms() {
	const load = createTsSandbox({ stubs: { "../utils/perfProbe": { perfSpan: () => () => undefined } } });
	return {
		...load("src/renderer/src/atoms/session-atoms.ts"),
		...load("src/renderer/src/atoms/composer-atoms.ts"),
		outlineProjectionCache: load("src/renderer/src/atoms/outlineProjectionCache.ts"),
		...load("src/renderer/src/atoms/sessionActivityAtoms.ts"),
	};
}

function session(id, projectId = "project-1", overrides = {}) {
	return {
		id,
		projectId,
		title: id,
		source: "pi",
		environment: "native",
		preview: "",
		messageCount: 0,
		status: "draft",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

function chatMessage(id, role, text, timestamp = 1) {
	return { id, agentId: "agent", role, text, timestamp };
}

test("stores catalog records and selection by stable session ID", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a"), session("session-b")],
	});
	store.set(atoms.currentSessionIdAtom, "session-b");
	assert.equal(store.get(atoms.currentSessionAtom).id, "session-b");
	assert.equal(store.get(atoms.sessionIdsByProjectAtom)["project-1"].join(","), "session-a,session-b");
});

test("clears current selection when a catalog refresh removes the current session", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a"), session("session-b")],
	});
	store.set(atoms.currentSessionIdAtom, "session-a");
	// 目录刷新：session-a 已不在磁盘（删除/归档/外部同步移除）
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-b")],
	});
	assert.equal(store.get(atoms.currentSessionIdAtom), undefined);
	assert.equal(store.get(atoms.sessionRecordsAtom)["session-a"], undefined);
	assert.equal(store.get(atoms.sessionRecordsAtom)["session-b"].id, "session-b");
});

test("keeps current selection when a catalog refresh removes a different session", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a"), session("session-b")],
	});
	store.set(atoms.currentSessionIdAtom, "session-a");
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a")],
	});
	assert.equal(store.get(atoms.currentSessionIdAtom), "session-a");
	assert.equal(store.get(atoms.sessionRecordsAtom)["session-a"].id, "session-a");
	assert.equal(store.get(atoms.sessionRecordsAtom)["session-b"], undefined);
});

test("removeSessionState clears the current selection together with the record", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a"), session("session-b")],
	});
	store.set(atoms.currentSessionIdAtom, "session-a");
	store.set(atoms.removeSessionStateAtom, "session-a");
	assert.equal(store.get(atoms.currentSessionIdAtom), undefined);
	assert.equal(store.get(atoms.sessionRecordsAtom)["session-a"], undefined);
});

test("keeps catalog atom identities stable when polling returns equivalent records", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a"), session("session-b")],
	});
	const recordsBefore = store.get(atoms.sessionRecordsAtom);
	const idsBefore = store.get(atoms.sessionIdsByProjectAtom);

	// Session scanners allocate fresh objects on every poll; equal values must not redraw the sidebar.
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a"), session("session-b")],
	});

	assert.equal(store.get(atoms.sessionRecordsAtom), recordsBefore);
	assert.equal(store.get(atoms.sessionIdsByProjectAtom), idsBefore);

	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a"), session("session-b", "project-1", { updatedAt: 2 })],
	});
	assert.notEqual(store.get(atoms.sessionRecordsAtom), recordsBefore);
	assert.notEqual(store.get(atoms.sessionIdsByProjectAtom), idsBefore);
});

test("keeps only the 8 most recently written session message caches", () => {
	const atoms = loadAtoms();
	const store = createStore();
	for (let index = 0; index < 9; index += 1) {
		store.set(atoms.cacheSessionMessagesAtom, {
			sessionId: `session-${index}`,
			messages: [{ id: `message-${index}`, role: "user", text: String(index) }],
			source: "disk",
		});
	}
	const cache = store.get(atoms.sessionMessagesCacheAtom);
	assert.equal(Object.keys(cache).length, 8);
	assert.equal(cache["session-0"], undefined);
	assert.equal(cache["session-8"].messages[0].text, "8");
});

test("message cache eviction releases the matching outline projection", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [chatMessage("a", "user", "A")],
		source: "runtime",
	});
	const first = store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	atoms.outlineProjectionCache.setSessionOutlineProjection("session-a", first.outlineRevision, [{ id: "a", role: "user", title: "A", time: "1" }]);

	for (let index = 0; index < 8; index += 1) {
		store.set(atoms.cacheSessionMessagesAtom, {
			sessionId: `session-${index}`,
			messages: [chatMessage(`message-${index}`, "assistant", String(index))],
			source: "runtime",
		});
	}

	assert.equal(atoms.outlineProjectionCache.getSessionOutlineProjection("session-a", first.outlineRevision), undefined);
});

test("estimateSessionCacheEntryBytes counts text, thinking, image base64 and history (utf-16 doubling)", () => {
	const atoms = loadAtoms();
	const message = (text, extras = {}) => ({ id: "m", agentId: "agent", role: "assistant", text, timestamp: 1, ...extras });
	const base = [message("ab")];
	// UTF-16 口径：字符数 × 2 + 每条固定开销 256（128 字符 × 2）
	assert.equal(atoms.estimateSessionCacheEntryBytes(base), (128 + 2) * 2);
	// thinking 与 images.data 都计入；图片 ref 形态按常量 64 字符计
	const withExtras = [message("ab", { thinking: "cd" }), message("e", { images: [{ type: "image", data: "Zm9v" }, { type: "image" }] })];
	assert.equal(atoms.estimateSessionCacheEntryBytes(withExtras), (128 + 2 + 2 + (128 + 1 + 4 + 64)) * 2);
	// history 前缀并入估算
	assert.equal(atoms.estimateSessionCacheEntryBytes(base, [message("xyz")]), (128 + 2 + (128 + 3)) * 2);
});

test("selectByteBudgetEvictions evicts oldest closed entries first and never touches open tabs", () => {
	const atoms = loadAtoms();
	const bytes = new Map([
		["open-big", 90],
		["closed-new", 40],
		["closed-old", 40],
	]);
	const opened = new Set(["open-big"]);
	// 布局 [...open, ...closed 新→旧]：尾部是 closed-old，预算 60 时先淘汰它
	// （vm realm 数组与字面量数组原型不同，先展开为本 realm 数组再比）
	const first = atoms.selectByteBudgetEvictions(["open-big", "closed-new", "closed-old"], bytes, opened, 60);
	assert.deepEqual([...first.retained], ["open-big", "closed-new"]);
	assert.deepEqual([...first.evicted], ["closed-old"]);
	// 关闭条目合计 ≤ 预算：原样返回（内容一致即可）
	const within = atoms.selectByteBudgetEvictions(["open-big", "closed-new"], bytes, opened, 60);
	assert.deepEqual([...within.retained], ["open-big", "closed-new"]);
	assert.deepEqual([...within.evicted], []);
	// 打开中的条目无论多大都不淘汰（无条件保护语义），哪怕预算已被它单独击穿
	const openOnly = atoms.selectByteBudgetEvictions(["open-big"], bytes, opened, 10);
	assert.deepEqual([...openOnly.retained], ["open-big"]);
	assert.deepEqual([...openOnly.evicted], []);
});

test("closed-tab cache entries over the byte budget are evicted oldest-first; open tabs survive", () => {
	const atoms = loadAtoms();
	const store = createStore();
	// 单条 32Mi 字符文本 ≈ 估算 64MiB+256B，两条即击穿 64MiB 关闭条目预算
	const bigText = "x".repeat(32 * 1024 * 1024);
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-closed",
		messages: [chatMessage("m1", "assistant", bigText)],
		source: "runtime",
	});
	store.set(atoms.sessionTabIdsAtom, ["session-open"]);
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-open",
		messages: [chatMessage("m2", "assistant", bigText)],
		source: "runtime",
	});
	const cache = store.get(atoms.sessionMessagesCacheAtom);
	assert.equal(cache["session-closed"], undefined, "超预算的已关闭条目按最旧先淘汰");
	assert.ok(cache["session-open"], "打开中的条目不受字节预算影响");
	assert.ok(cache["session-open"].bytes > 64 * 1024 * 1024, "写入条目随重建刷新字节估算");
});

test("selectSessionCacheProtectedIds drops stopped open tabs, keeps live tabs and the focused session", () => {
	const atoms = loadAtoms();
	// 运行时已停止的打开 Tab 不再受无条件保护；还有活跃运行时的 Tab 保持不变。
	const live = atoms.selectSessionCacheProtectedIds({ tabIds: ["live-a", "stopped-b"], stoppedIds: new Set(["stopped-b"]) });
	assert.deepEqual([...live].sort(), ["live-a"]);
	// 聚焦会话即使是停止态也保留：屏幕上正显示它的消息，清掉只会立刻触发重读盘。
	const focused = atoms.selectSessionCacheProtectedIds({ tabIds: ["live-a", "stopped-b"], stoppedIds: new Set(["stopped-b"]), focusedSessionId: "stopped-b" });
	assert.deepEqual([...focused].sort(), ["live-a", "stopped-b"]);
	assert.deepEqual([...atoms.selectSessionCacheProtectedIds({ tabIds: [], stoppedIds: new Set() })], []);
});

test("planSessionCacheTrim counts stopped open tabs as closed-class and reconciles missing LRU keys", () => {
	const atoms = loadAtoms();
	// s1 受保护（仍有运行时 / 聚焦），s2、s3 按已关闭口径只占剩余名额（limit 2 → 1 个）。
	const plan = atoms.planSessionCacheTrim({
		lruIds: ["s1", "s2", "s3"],
		cacheIds: ["s1", "s2", "s3"],
		protectedIds: new Set(["s1"]),
		limit: 2,
		bytesById: new Map(),
		closedByteBudget: 1024,
	});
	assert.deepEqual([...plan.retained], ["s1", "s2"]);
	assert.deepEqual([...plan.evicted], ["s3"]);
	// LRU 缺记录的条目按最旧处理：顺序表漏项不能让条目永久驻留。
	const missing = atoms.planSessionCacheTrim({
		lruIds: ["s1"],
		cacheIds: ["s1", "ghost"],
		protectedIds: new Set(),
		limit: 1,
		bytesById: new Map(),
		closedByteBudget: 1024,
	});
	assert.deepEqual([...missing.retained], ["s1"]);
	assert.deepEqual([...missing.evicted], ["ghost"]);
});

test("stopping a runtime stops protecting its open tab: over-budget stopped entries are evicted on trim", () => {
	const atoms = loadAtoms();
	const store = createStore();
	// 单条 20Mi 字符 ≈ 40MiB（估算口径 UTF-16 × 2），两条停掉的会话即击穿 64MiB 已关闭预算
	const bigText = "x".repeat(20 * 1024 * 1024);
	store.set(atoms.sessionTabIdsAtom, ["stopped-old", "stopped-new", "live"]);
	store.set(atoms.stoppedSessionIdsAtom, new Set(["stopped-old", "stopped-new"]));
	for (const sessionId of ["stopped-old", "stopped-new", "live"]) {
		store.set(atoms.cacheSessionMessagesAtom, { sessionId, messages: [chatMessage(`m-${sessionId}`, "assistant", bigText)], source: "runtime" });
	}
	// 写入路径仍按「打开的 Tab」全保护（既有语义不变），停止态只在裁剪时降级
	assert.ok(store.get(atoms.sessionMessagesCacheAtom)["stopped-old"]);

	store.set(atoms.trimSessionMessageCacheAtom);
	const after = store.get(atoms.sessionMessagesCacheAtom);
	assert.equal(after["stopped-old"], undefined, "停掉且最旧的条目按 64MiB 预算先淘汰");
	assert.ok(after["stopped-new"], "较新的停止条目仍在预算内");
	assert.ok(after["live"], "仍有运行时的打开 Tab 无条件保护");
});

test("trim keeps a stopped session while it is focused", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const bigText = "x".repeat(20 * 1024 * 1024);
	store.set(atoms.sessionTabIdsAtom, ["stopped-old", "stopped-new", "live"]);
	store.set(atoms.stoppedSessionIdsAtom, new Set(["stopped-old", "stopped-new"]));
	store.set(atoms.currentSessionIdAtom, "stopped-old");
	for (const sessionId of ["stopped-old", "stopped-new", "live"]) {
		store.set(atoms.cacheSessionMessagesAtom, { sessionId, messages: [chatMessage(`m-${sessionId}`, "assistant", bigText)], source: "runtime" });
	}
	// 聚焦的停止会话受保护，只剩一条停止条目计入预算（40MiB ≤ 64MiB）→ 不淘汰
	assert.equal(store.set(atoms.trimSessionMessageCacheAtom), false);
	const after = store.get(atoms.sessionMessagesCacheAtom);
	assert.ok(after["stopped-old"] && after["stopped-new"] && after["live"]);
});

test("detach marks the session stopped and a rebind clears the mark", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const bind = (agentId, runtimeGeneration) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId,
			runtimeGeneration,
			sourceChannel: "agents:state",
			payload: { id: agentId, status: "running" },
		});

	bind("agent-a", 1);
	assert.equal(store.get(atoms.stoppedSessionIdsAtom).has("session-a"), false);
	store.set(atoms.applySessionRuntimeEventAtom, { kind: "detach", sessionId: "session-a", agentId: "agent-a", runtimeGeneration: 1, sourceChannel: "sessions:runtime-detach", payload: null });
	assert.equal(store.get(atoms.stoppedSessionIdsAtom).has("session-a"), true, "停进程后标记为已停止，缓存降级为可淘汰");
	bind("agent-b", 2);
	assert.equal(store.get(atoms.stoppedSessionIdsAtom).has("session-a"), false, "重新绑定运行时后恢复打开 Tab 保护");
});

test("does not let a stale disk write clobber a live runtime cache", () => {
	// A runtime→disk overwrite with fewer messages than currently cached is
	// treated as stale (e.g. anonymous sessions where disk always returns []).
	// This prevents the switch-back-empty-disk bug from wiping runtime messages.
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "runtime", role: "assistant", text: "live" }],
		source: "runtime",
		pageState: { hasMoreOld: false, hasMoreNew: false, loaded: "all" },
	});
	const applied = store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "disk", role: "assistant", text: "stale" }],
		source: "disk",
		expectedRevision: 0,
	});
	assert.equal(applied, false);
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)["session-a"].messages[0].text, "live");
});

test("force disk write replaces a live runtime cache after history mutation", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [
			{ id: "runtime-1", role: "user", text: "old" },
			{ id: "runtime-2", role: "assistant", text: "live" },
		],
		source: "runtime",
	});
	const applied = store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "disk", role: "user", text: "edited" }],
		source: "disk",
		expectedRevision: 0,
		force: true,
	});
	assert.equal(applied, true);
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)["session-a"].messages[0].text, "edited");
});

test("a late disk page cannot replace a non-empty runtime cache (fork mount race)", () => {
	// fork 换代后时间线挂载会发起初始磁盘读；若首个 runtime 快照已先到，迟到的磁盘页
	// 即使条数更多也不能把 source 切回 disk——否则后续增量 agents:message flush 全部
	// 被丢弃，界面表现为「正在执行但会话流不加载」，直到回合结束整窗重载才补齐。
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-b",
		messages: [{ id: "r1", role: "assistant", text: "live" }],
		source: "runtime",
		windowStart: 2,
		cardCount: 1,
	});
	const applied = store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-b",
		messages: [
			{ id: "d1", role: "user", text: "old" },
			{ id: "r1", role: "assistant", text: "live" },
		],
		source: "disk",
		expectedRevision: 0,
		page: { total: 20, nextBefore: 0 },
	});
	assert.equal(applied, false);
	const entry = store.get(atoms.sessionMessagesCacheAtom)["session-b"];
	assert.equal(entry.source, "runtime");
	assert.equal(entry.messages.length, 1);
	assert.equal(entry.windowStart, 2);
	assert.equal(entry.cardCount, 1);
});

test("rejects a late disk page continuation whose revision does not match", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-c",
		messages: [{ id: "m1", role: "user", text: "v1" }],
		source: "disk",
		revision: 2,
	});
	const applied = store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-c",
		messages: [{ id: "m1", role: "user", text: "v0" }],
		source: "disk",
		expectedRevision: 1,
	});
	assert.equal(applied, false);
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)["session-c"].messages[0].text, "v1");
});

test("promoteSessionMessagesCacheAtom moves the guide bootstrap bubble and leaves nothing behind for the next send", () => {
	// 回归：引导页虚拟会话 ID 是常量、永不经 removeSessionStateAtom 清理。此前提升只「拷」
	// 不「搬」，第 N 次从引导页发送时 useSessionSend 把残留缓存当 previousMessages 追加，
	// 新会话一开始就带着之前 N-1 条消息。
	const atoms = loadAtoms();
	const store = createStore();
	const GUIDE = "renderer:guide-bootstrap";
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: GUIDE, messages: [chatMessage("req-1", "user", "first")], source: "runtime" });
	store.set(atoms.promoteSessionMessagesCacheAtom, { fromSessionId: GUIDE, toSessionId: "session-1" });
	assert.deepEqual([...store.get(atoms.sessionMessagesCacheAtom)["session-1"].messages.map((m) => m.text)], ["first"]);
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)[GUIDE], undefined);
	assert.ok(!store.get(atoms.sessionMessageLruAtom).includes(GUIDE));

	// 第二次从引导页发送：模拟 useSessionSend 的 previousMessages 追加，然后再提升
	const leftovers = store.get(atoms.sessionMessagesCacheAtom)[GUIDE]?.messages ?? [];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: GUIDE, messages: [...leftovers, chatMessage("req-2", "user", "second")], source: "runtime" });
	store.set(atoms.promoteSessionMessagesCacheAtom, { fromSessionId: GUIDE, toSessionId: "session-2" });
	assert.deepEqual([...store.get(atoms.sessionMessagesCacheAtom)["session-2"].messages.map((m) => m.text)], ["second"]);
	assert.deepEqual([...store.get(atoms.sessionMessagesCacheAtom)["session-1"].messages.map((m) => m.text)], ["first"]);
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)[GUIDE], undefined);
});

test("promoteSessionMessagesCacheAtom is a no-op without a source cache and appends onto an existing target", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.promoteSessionMessagesCacheAtom, { fromSessionId: "ghost", toSessionId: "session-1" });
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)["session-1"], undefined);

	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "session-1", messages: [chatMessage("old", "assistant", "existing")], source: "runtime" });
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "virtual", messages: [chatMessage("new", "user", "incoming")], source: "runtime" });
	store.set(atoms.promoteSessionMessagesCacheAtom, { fromSessionId: "virtual", toSessionId: "session-1" });
	assert.deepEqual([...store.get(atoms.sessionMessagesCacheAtom)["session-1"].messages.map((m) => m.text)], ["existing", "incoming"]);
	assert.equal(store.get(atoms.sessionMessagesCacheAtom).virtual, undefined);
});

test("anonymous session switch-back does not wipe runtime messages via empty disk write", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "anon-42",
		messages: [{ id: "m1", role: "user", text: "hi" }],
		source: "runtime",
		revision: 1,
		pageState: { hasMoreOld: false, hasMoreNew: false, loaded: "all" },
	});
	const applied = store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "anon-42",
		messages: [],
		source: "disk",
		expectedRevision: 1,
	});
	assert.equal(applied, false);
	assert.deepEqual(store.get(atoms.sessionMessagesCacheAtom)["anon-42"].messages, [{ id: "m1", role: "user", text: "hi" }]);
});

test("runtime binding event advances an activating send state to sending (ACP first-turn fix)", () => {
	const atoms = loadAtoms();
	const store = createStore();
	// 首条消息发送：sendState 先置 activating（此时 runtime 尚未绑定）。
	store.set(atoms.sessionSendStateByIdAtom, { "session-a": { status: "activating", requestId: "req-1" } });
	// ACP 首回合：激活完成时先推 idle（绑定事件），回合派发后推 running。
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: { id: "agent-a", status: "idle" },
	});
	let sendState = store.get(atoms.sessionSendStateBySessionIdAtomFamily("session-a"));
	assert.equal(sendState.status, "sending");
	// requestId 必须保留：结算路径 isCurrentRequest() 靠它识别本次发送。
	assert.equal(sendState.requestId, "req-1");
	// running 事件不再重复改写（已不是 activating）。
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: { id: "agent-a", status: "running" },
	});
	sendState = store.get(atoms.sessionSendStateBySessionIdAtomFamily("session-a"));
	assert.equal(sendState.status, "sending");
	assert.equal(sendState.requestId, "req-1");
	// 终态事件（closed）不推进 activating（激活失败由 IPC 拒绝结果结算为 error）。
	store.set(atoms.sessionSendStateByIdAtom, { "session-b": { status: "activating", requestId: "req-2" } });
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-b",
		agentId: "agent-b",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: { id: "agent-b", status: "closed" },
	});
	assert.equal(store.get(atoms.sessionSendStateBySessionIdAtomFamily("session-b")).status, "activating");
	// 无发送中的会话不受影响。
	assert.equal(store.get(atoms.sessionSendStateBySessionIdAtomFamily("session-c")).status, "idle");
});

test("routes runtime payloads into session-keyed messages and state", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: { id: "agent-a", status: "running" },
	});
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: { agentId: "agent-a", messages: [{ id: "m1", role: "user", text: "hello" }] },
	});
	const runtime = store.get(atoms.sessionRuntimeByIdAtom)["session-a"];
	assert.equal(runtime.agentId, "agent-a");
	assert.equal(runtime.status, "running");
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)["session-a"].messages[0].text, "hello");
});

/** 等一个毫秒边界：计时点用 Date.now()，相邻断言隔开才能看出「有没有被推进」。 */
function tick(ms = 5) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

test("sidebar timing point advances only on turn start and turn end", async () => {
	const atoms = loadAtoms();
	const store = createStore();
	const send = (sourceChannel, payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel,
			payload,
		});
	const anchor = () => store.get(atoms.sessionActivityAnchorByIdAtom)["session-a"];

	// 首次观测到空闲：没有边界发生，不得写计时点（否则历史行全变成「刚刚」）。
	send("agents:state", { id: "agent-a", status: "idle" });
	assert.equal(anchor(), undefined);

	// 用户发消息 → 本轮开始：计时点推进到现在。
	await tick();
	send("agents:state", { id: "agent-a", status: "running" });
	const turnStart = anchor();
	assert.equal(typeof turnStart, "number");

	// 流式/工具调用等中间态不推进计时点（否则读不出「这轮跑了多久」）。
	await tick();
	send("agents:runtime-state", { agentId: "agent-a", state: { isStreaming: true, isExecutingTool: true, executingToolName: "bash" } });
	assert.equal(anchor(), turnStart);

	// turn 结束（agent_end 边沿）：新计时点。
	await tick();
	send("agents:runtime-state", { agentId: "agent-a", state: { isTurnActive: true } });
	send("agents:runtime-state", { agentId: "agent-a", state: { isStreaming: false, isExecutingTool: false } });
	assert.equal(anchor(), turnStart);
	await tick();
	send("agents:runtime-state", { agentId: "agent-a", state: { isTurnActive: false } });
	assert.ok(anchor() > turnStart);

	// 会话删除：计时点与其它 per-session 状态一起清掉。
	store.set(atoms.removeSessionStateAtom, "session-a");
	assert.equal(anchor(), undefined);
});

test("ignores late events from an older runtime generation", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-old",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			messages: [{ id: "old", role: "assistant", text: "old runtime" }],
		},
	});
	store.set(atoms.bindSessionRuntimeAtom, {
		sessionId: "session-a",
		agentId: "agent-new",
		runtimeGeneration: 2,
		status: "idle",
	});
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-old",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			messages: [{ id: "late", role: "assistant", text: "late old runtime" }],
		},
	});
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-old",
		runtimeGeneration: 2,
		sourceChannel: "agents:state",
		payload: { status: "closed" },
	});
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-new",
		runtimeGeneration: 2,
		sourceChannel: "agents:message",
		payload: {
			messages: [{ id: "new", role: "assistant", text: "new runtime" }],
		},
	});

	const runtime = store.get(atoms.sessionRuntimeByIdAtom)["session-a"];
	const messages = store.get(atoms.sessionMessagesCacheAtom)["session-a"].messages;
	assert.equal(runtime.agentId, "agent-new");
	assert.equal(runtime.runtimeGeneration, 2);
	assert.equal(runtime.status, "idle");
	assert.equal(messages.length, 1);
	assert.equal(messages[0].text, "new runtime");
});

test("bindSessionRuntimeAtom keeps session metadata so an active session cannot flash into recent (#492)", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-a", "project-1", { status: "active", filePath: "/tmp/session-a.jsonl", projectPath: "/repo/app" })],
	});
	// runtime 事件先建立完整绑定（真实流程里 agents:state 带全量会话元数据）。
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: {
			id: "agent-a",
			status: "idle",
			projectId: "project-1",
			cwd: "/repo/app",
			createdAt: 42,
			sessionPath: "/tmp/session-a.jsonl",
			deckSessionId: "session-a",
			backend: "pi",
		},
	});
	assert.equal(store.get(atoms.sessionRuntimeByIdAtom)["session-a"].projectId, "project-1");
	// 停止后再次发送：send 路径的轻量绑定刷新不得丢掉会话级元数据，
	// 否则 agentInventorySourceAtom 的非空守卫会把会话踢出活动区。
	store.set(atoms.bindSessionRuntimeAtom, { sessionId: "session-a", agentId: "agent-a", runtimeGeneration: 1, status: "running" });
	const runtime = store.get(atoms.sessionRuntimeByIdAtom)["session-a"];
	assert.equal(runtime.status, "running");
	assert.equal(runtime.projectId, "project-1");
	assert.equal(runtime.cwd, "/repo/app");
	assert.equal(runtime.createdAt, 42);
	assert.equal(runtime.sessionPath, "/tmp/session-a.jsonl");
	assert.equal(runtime.deckSessionId, "session-a");
	assert.equal(runtime.backend, "pi");
});

test("bindSessionRuntimeAtom backfills metadata from the catalog record on a first bind", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [session("session-b", "project-1", { title: "Deck session", status: "active", filePath: "/tmp/session-b.jsonl", projectPath: "/repo/app", createdAt: 7 })],
	});
	assert.equal(store.get(atoms.sessionRuntimeByIdAtom)["session-b"], undefined);
	store.set(atoms.bindSessionRuntimeAtom, { sessionId: "session-b", agentId: "agent-b", runtimeGeneration: 3 });
	const runtime = store.get(atoms.sessionRuntimeByIdAtom)["session-b"];
	assert.equal(runtime.status, "idle");
	assert.equal(runtime.runtimeGeneration, 3);
	assert.equal(runtime.projectId, "project-1");
	assert.equal(runtime.cwd, "/repo/app");
	assert.equal(runtime.createdAt, 7);
	assert.equal(runtime.title, "Deck session");
	assert.equal(runtime.deckSessionId, "session-b");
	assert.equal(runtime.sessionPath, "/tmp/session-b.jsonl");
});

test("anonymous detach clears its record and rejects a late catalog refresh", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const anonymous = session("anonymous-1", "project-1", {
		noSession: true,
		status: "active",
	});
	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [anonymous],
	});
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: anonymous.id,
		agentId: "anonymous-agent",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: {
			id: "anonymous-agent",
			projectId: "project-1",
			cwd: "C:/project",
			status: "idle",
			createdAt: 1,
			noSession: true,
		},
	});
	store.set(atoms.applySessionRuntimeEventAtom, {
		kind: "detach",
		sessionId: anonymous.id,
		agentId: "anonymous-agent",
		runtimeGeneration: 1,
		sourceChannel: "sessions:runtime-detach",
		payload: null,
	});
	assert.equal(store.get(atoms.sessionRecordsAtom)[anonymous.id], undefined);
	assert.equal(store.get(atoms.discardedTransientSessionIdsAtom).has(anonymous.id), true);

	store.set(atoms.replaceProjectSessionsAtom, {
		projectId: "project-1",
		sessions: [anonymous],
	});
	assert.equal(store.get(atoms.sessionRecordsAtom)[anonymous.id], undefined);
	assert.deepEqual(store.get(atoms.sessionIdsByProjectAtom)["project-1"], []);
});

test("incremental message flush merges tail upserts and discards non-contiguous deltas", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const readMessages = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"].messages;

	// 1) 全量基线（终态校准形态）
	emit({
		agentId: "agent-a",
		messages: [
			{ id: "m1", role: "user", text: "q" },
			{ id: "m2", role: "assistant", text: "a" },
		],
	});
	assert.equal(readMessages().length, 2);

	// 2) 纯 append：upsertFrom == 旧长度 → 尾部追加
	emit({ agentId: "agent-a", upsertFrom: 2, totalLength: 3, messages: [{ id: "m3", role: "tool", text: "tool" }] });
	// vm realm 数组与字面量数组原型不同，deepStrictEqual 会误判，展开为本 realm 数组再比
	assert.deepEqual([...readMessages().map((m) => m.id)], ["m1", "m2", "m3"]);

	// 3) 尾部替换：upsertFrom < 旧长度 → 从该处起覆盖（流式 delta 形态）
	emit({ agentId: "agent-a", upsertFrom: 2, totalLength: 3, messages: [{ id: "m3", role: "tool", text: "tool-done" }] });
	assert.equal(readMessages()[2].text, "tool-done");
	assert.equal(readMessages().length, 3);

	// 4) 长度不连续（upsertFrom > 旧长度，漏了事件）→ 丢弃，等终态全量
	emit({ agentId: "agent-a", upsertFrom: 9, totalLength: 10, messages: [{ id: "m10", role: "assistant", text: "lost" }] });
	assert.equal(readMessages().length, 3, "non-contiguous upsert must be discarded");

	// 5) totalLength 校验失败（本地合并后与主进程不一致）→ 丢弃
	emit({ agentId: "agent-a", upsertFrom: 2, totalLength: 99, messages: [{ id: "m3", role: "tool", text: "bad" }] });
	assert.equal(readMessages()[2].text, "tool-done", "totalLength mismatch must be discarded");

	// 6) 终态全量校准：一次 full 覆盖所有中间态
	emit({
		agentId: "agent-a",
		messages: [
			{ id: "m1", role: "user", text: "q" },
			{ id: "m2", role: "assistant", text: "final" },
		],
	});
	assert.deepEqual([...readMessages().map((m) => m.text)], ["q", "final"]);
});

test("absolute runtime upserts do not count or duplicate client-only pending users", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const sessionId = "session-a";
	const emit = (payload) => store.set(atoms.applySessionRuntimeEventAtom, { sessionId, agentId: "agent-a", runtimeGeneration: 1, sourceChannel: "agents:message", payload });
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	const before = chatMessage("old", "user", "Earlier question");
	const later = chatMessage("checkpoint", "user", "Runtime continuation");
	const optimistic = { ...chatMessage("request-1", "user", "Local submission"), meta: { pendingUserMessage: true, requestId: "request-1" } };
	emit({ agentId: "agent-a", windowStart: 5, totalLength: 6, messages: [before] });
	store.set(atoms.cacheSessionMessagesAtom, { ...entry(), sessionId, messages: [before, optimistic] });
	emit({ agentId: "agent-a", upsertFrom: 6, totalLength: 7, messages: [later] });
	assert.deepEqual([...entry().messages.map((m) => m.id)], ["old", "request-1", "checkpoint"]);
	emit({ agentId: "agent-a", upsertFrom: 7, totalLength: 8, messages: [chatMessage("answer", "assistant", "Answer")] });
	assert.deepEqual([...entry().messages.map((m) => m.id)], ["old", "request-1", "checkpoint", "answer"]);
});
test("runtime assistant tail upserts preserve the outline revision", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	emit({ agentId: "agent-a", messages: [chatMessage("first", "user", "First"), chatMessage("first-answer", "assistant", "Answer"), chatMessage("last", "user", "Last"), chatMessage("last-answer", "assistant", "Partial")] });
	const outlineRevision = entry().outlineRevision;

	emit({ agentId: "agent-a", upsertFrom: 3, totalLength: 4, messages: [chatMessage("last-answer", "assistant", "Completed")] });

	assert.equal(entry().outlineRevision, outlineRevision);
});

test("runtime upserts touching an earlier user checkpoint advance the outline revision", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	emit({ agentId: "agent-a", messages: [chatMessage("first", "user", "First"), chatMessage("first-answer", "assistant", "Answer"), chatMessage("last", "user", "Last"), chatMessage("last-answer", "assistant", "Partial")] });
	const outlineRevision = entry().outlineRevision;

	emit({ agentId: "agent-a", upsertFrom: 0, totalLength: 4, messages: [chatMessage("first", "user", "Edited first"), chatMessage("first-answer", "assistant", "Answer"), chatMessage("last", "user", "Last"), chatMessage("last-answer", "assistant", "Completed")] });

	assert.ok(entry().outlineRevision > outlineRevision);
});
test("history prefix loading and clearing advance the outline revision", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	emit({ agentId: "agent-a", messages: [chatMessage("latest-question", "user", "Latest"), chatMessage("latest-answer", "assistant", "Answer")] });
	const initialOutlineRevision = entry().outlineRevision;

	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: undefined,
			page: {
				messages: [chatMessage("older-question", "user", "Older")],
				total: 3,
				nextBefore: null,
			},
		}),
		true,
	);
	const afterPrependOutlineRevision = entry().outlineRevision;
	assert.ok(afterPrependOutlineRevision > initialOutlineRevision);

	assert.equal(store.set(atoms.clearSessionHistoryAtom, "session-a"), true);
	assert.ok(entry().outlineRevision > afterPrependOutlineRevision);
});
test("incremental upsert is ignored while cache holds disk-sourced messages", () => {
	const atoms = loadAtoms();
	const store = createStore();
	// 磁盘分页来源的缓存（激活前磁盘加载）：runtime 增量不可合入，防止错乱
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "d1", role: "user", text: "disk" }],
		source: "disk",
		page: { total: 1, nextBefore: null },
	});
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			agentId: "agent-a",
			upsertFrom: 0,
			totalLength: 2,
			messages: [
				{ id: "r1", role: "user", text: "runtime" },
				{ id: "r2", role: "assistant", text: "runtime-a" },
			],
		},
	});
	const entry = store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	assert.equal(entry.source, "disk", "disk entry must not be clobbered by runtime upsert");
	assert.equal(entry.messages.length, 1);

	// 随后的全量（激活完成）可以正常接管
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: { agentId: "agent-a", messages: [{ id: "r1", role: "user", text: "runtime" }] },
	});
	const next = store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	assert.equal(next.source, "runtime");
	assert.equal(next.messages[0].text, "runtime");
});

test("isolates composer state and only clears the submitted snapshot", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.setSessionDraftAtom, { sessionId: "session-a", value: "first" });
	store.set(atoms.setSessionDraftAtom, { sessionId: "session-b", value: "second" });
	store.set(atoms.currentSessionIdAtom, "session-a");
	assert.equal(store.get(atoms.currentSessionDraftAtom), "first");

	store.set(atoms.setSessionDraftAtom, { sessionId: "session-a", value: "new edit" });
	store.set(atoms.clearSessionComposerSnapshotAtom, {
		sessionId: "session-a",
		draft: "first",
		attachments: [],
	});
	assert.equal(store.get(atoms.sessionDraftByIdAtom)["session-a"], "new edit");
	assert.equal(store.get(atoms.sessionDraftByIdAtom)["session-b"], "second");
});

test("windowed full snapshot stores segment with windowStart and merges later upserts by window offset", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	// 窗口化全量：主进程数组 5 条，窗口起点 2 → 只下发 [2..5)
	emit({
		agentId: "agent-a",
		windowStart: 2,
		totalLength: 5,
		messages: [
			{ id: "m3", role: "user", text: "q3" },
			{ id: "m4", role: "assistant", text: "a3" },
			{ id: "m5", role: "assistant", text: "tail" },
		],
	});
	assert.equal(entry().windowStart, 2);
	assert.equal(entry().messages.length, 3);

	// 流式增量：upsertFrom=4 是绝对下标 → 窗口偏移 2，尾部替换；W+len===T 校验
	emit({ agentId: "agent-a", upsertFrom: 4, totalLength: 5, messages: [{ id: "m5", role: "assistant", text: "tail-longer" }] });
	assert.equal(entry().messages[2].text, "tail-longer");
	assert.equal(entry().messages.length, 3);

	// append 新消息：upsertFrom=5（绝对）→ offset 3 → 追加
	emit({ agentId: "agent-a", upsertFrom: 5, totalLength: 6, messages: [{ id: "m6", role: "tool", text: "tool" }] });
	assert.deepEqual([...entry().messages.map((m) => m.id)], ["m3", "m4", "m5", "m6"]);

	// 非法偏移（upsertFrom < windowStart）→ 丢弃，等窗口化全量校准
	emit({ agentId: "agent-a", upsertFrom: 1, totalLength: 6, messages: [{ id: "m2", role: "assistant", text: "out-of-window" }] });
	assert.equal(entry().messages.length, 4, "upsert before window start must be discarded");
});

test("ACP windowed session accepts the first history page at the window start", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	// ACP：消息没有 entryId，窗口从下标 100 开始（前 100 条只能靠分页翻回来）
	emit({
		agentId: "agent-a",
		windowStart: 100,
		totalLength: 110,
		messages: Array.from({ length: 10 }, (_, index) => ({ id: "w" + index, role: index % 2 === 0 ? "user" : "assistant", text: "x" })),
	});
	assert.equal(entry().windowStart, 100);

	// 首屏历史页游标 = 窗口起点：允许
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: 100,
			page: { messages: [{ id: "old-1", role: "user", text: "older" }], total: 110, nextBefore: 60 },
		}),
		true,
	);
	assert.equal(entry().history.messages.length, 1);
	assert.equal(entry().history.nextBefore, 60);

	// 续页必须沿用上一页游标：错游标一律拒绝（防止把别段历史拼进来）
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: 999,
			page: { messages: [{ id: "wrong", role: "user", text: "wrong" }], total: 110, nextBefore: 10 },
		}),
		false,
	);
	assert.equal(entry().history.messages.length, 1);
});

test("ACP windowed session rejects a wrong first-page cursor", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-b",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: { agentId: "agent-a", windowStart: 100, totalLength: 110, messages: [{ id: "w0", role: "user", text: "x" }] },
	});
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-b",
			expectedRevision: store.get(atoms.sessionMessagesCacheAtom)["session-b"].revision,
			before: 7,
			page: { messages: [{ id: "wrong", role: "user", text: "wrong" }], total: 110, nextBefore: 1 },
		}),
		false,
	);
});

test("windowed full reconciles disk history prefix: seam dedupe by entryId and version-drop on compaction", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	// 基线：窗口段 + disk 前缀（前缀尾部 e3 与即将到达的窗口段首部重叠）
	emit({
		agentId: "agent-a",
		windowStart: 2,
		totalLength: 4,
		fileVersion: "100:2000",
		messages: [
			{ id: "r1", role: "user", text: "q", meta: { entryId: "e3" } },
			{ id: "r2", role: "assistant", text: "a", meta: { entryId: "e4" } },
		],
	});
	store.set(atoms.prependSessionHistoryPageAtom, {
		sessionId: "session-a",
		expectedRevision: entry().revision,
		before: undefined,
		page: {
			messages: [
				{ id: "h1", role: "user", text: "old-q", meta: { entryId: "e1" } },
				{ id: "h2", role: "assistant", text: "old-a", meta: { entryId: "e2" } },
				{ id: "h3", role: "user", text: "dup-q", meta: { entryId: "e3" } },
			],
			total: 4,
			nextBefore: 1,
			indexVersion: "100:2000",
		},
	});
	// 接缝去重：e3 在窗口段已存在（运行时权威）→ 前缀只剩 e1/e2
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["e1", "e2"]);

	// 窗口右移（新一轮对话后重载）：窗口段首部 e2 与前缀尾部重叠 → 前缀收缩为 e1
	emit({
		agentId: "agent-a",
		windowStart: 3,
		totalLength: 6,
		fileVersion: "100:2000",
		messages: [
			{ id: "r0", role: "assistant", text: "old-a", meta: { entryId: "e2" } },
			{ id: "r1", role: "user", text: "q", meta: { entryId: "e3" } },
			{ id: "r2", role: "assistant", text: "a", meta: { entryId: "e4" } },
		],
	});
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["e1"]);

	// 压缩改写 JSONL：fileVersion 变化 → 前缀整段失效
	emit({
		agentId: "agent-a",
		windowStart: 1,
		totalLength: 3,
		fileVersion: "200:800",
		messages: [
			{ id: "c1", role: "user", text: "after-compaction", meta: { entryId: "n1" } },
			{ id: "c2", role: "assistant", text: "a", meta: { entryId: "n2" } },
		],
	});
	assert.equal(entry().history, undefined, "compaction version change must drop the prefix");
	assert.equal(entry().windowStart, 1);
});

test("edit/delete fileVersion drop stale history even when the prefix has no version", () => {
	// 用户上滚补历史后，前缀可能还没带上 indexVersion。
	// 编辑/删除改了 JSONL 却只下发尾部 3 轮时，无 version 的旧前缀会把窗外旧文本继续拼回去，
	// 表现为「编辑了不刷新，再编一条才看到」。
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	emit({
		agentId: "agent-a",
		windowStart: 2,
		totalLength: 4,
		fileVersion: "100:2000",
		messages: [
			{ id: "r1", role: "user", text: "q", meta: { entryId: "e3" } },
			{ id: "r2", role: "assistant", text: "a", meta: { entryId: "e4" } },
		],
	});
	store.set(atoms.sessionMessagesCacheAtom, {
		...store.get(atoms.sessionMessagesCacheAtom),
		"session-a": {
			...entry(),
			history: {
				messages: [
					{ id: "h1", role: "user", text: "old-q", meta: { entryId: "e1" } },
					{ id: "h2", role: "assistant", text: "old-a", meta: { entryId: "e2" } },
				],
				nextBefore: null,
			},
		},
	});

	// 编辑落在窗口外：全量 flush 仍只带尾部 3 轮。旧前缀没有 version 时，
	// 不能继续按 entryId 拼回去，否则窗外那条永远是编辑前的文本。
	emit({
		agentId: "agent-a",
		windowStart: 2,
		totalLength: 4,
		fileVersion: "200:2100",
		messages: [
			{ id: "r1", role: "user", text: "q", meta: { entryId: "e3" } },
			{ id: "r2", role: "assistant", text: "a", meta: { entryId: "e4" } },
		],
	});
	assert.equal(entry().history, undefined, "versionless prefix must not survive a new fileVersion");
	assert.equal(
		entry().messages.some((message) => message.text === "old-a"),
		false,
		"stale edited text must not remain in the spliced timeline",
	);
});

test("incremental upsert offset accounts for leading compaction cards (H1 regression)", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	// 压缩会话：主进程数组 = [摘要卡片, q1..a8, q9..q12]（16 条），窗口起点 9（q9 起尾部 3 轮）；
	// 全量载荷 = [卡片, q9..q12 段]（8 条）→ 本地布局 [卡片, 段]，cardCount 由全量推导 = 1
	emit({
		agentId: "agent-a",
		windowStart: 9,
		totalLength: 16,
		messages: [
			{ id: "sum", role: "system", text: "compacted", meta: { type: "compaction" } },
			{ id: "m9", role: "user", text: "q9" },
			{ id: "m10", role: "assistant", text: "a9" },
			{ id: "m11", role: "user", text: "q10" },
			{ id: "m12", role: "assistant", text: "a10" },
			{ id: "m13", role: "user", text: "q11" },
			{ id: "m14", role: "assistant", text: "a11" },
			{ id: "m15", role: "user", text: "q12" },
		],
	});
	assert.equal(entry().cardCount, 1);
	assert.deepEqual([...entry().messages.map((m) => m.id)], ["sum", "m9", "m10", "m11", "m12", "m13", "m14", "m15"]);

	// 流式增量改写尾部：upsertFrom=14（main 绝对下标，m14 起）→ 本地偏移 = 14 − 9 + 卡片(1) = 6；
	// 修复前偏移 = 5：q11（m13）连同 m14/m15 一起被替换切掉（长度恒等式 W+len===T 恰好抵消）
	emit({
		agentId: "agent-a",
		upsertFrom: 14,
		totalLength: 16,
		messages: [
			{ id: "m14", role: "assistant", text: "a11-streaming" },
			{ id: "m15", role: "user", text: "q12" },
		],
	});
	assert.deepEqual([...entry().messages.map((m) => m.id)], ["sum", "m9", "m10", "m11", "m12", "m13", "m14", "m15"]);
	assert.equal(entry().messages[6].text, "a11-streaming", "q11 不得被静默切掉");

	// append 新消息：upsertFrom=16（绝对）→ 本地偏移 8 → 追加
	emit({ agentId: "agent-a", upsertFrom: 16, totalLength: 17, messages: [{ id: "m16", role: "assistant", text: "a12" }] });
	assert.deepEqual([...entry().messages.map((m) => m.id)], ["sum", "m9", "m10", "m11", "m12", "m13", "m14", "m15", "m16"]);
});

test("full flush merges trim slide-out turns into the history prefix (H2 regression)", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	// 基线：窗口段 [e5..e9]（main 数组 [m1..m9] 窗口起点 4）+ disk 前缀 [e1..e4]
	emit({
		agentId: "agent-a",
		windowStart: 4,
		totalLength: 9,
		messages: [
			{ id: "m5", role: "user", text: "q3", meta: { entryId: "e5" } },
			{ id: "m6", role: "assistant", text: "a3", meta: { entryId: "e6" } },
			{ id: "m7", role: "user", text: "q4", meta: { entryId: "e7" } },
			{ id: "m8", role: "assistant", text: "a4", meta: { entryId: "e8" } },
			{ id: "m9", role: "user", text: "q5", meta: { entryId: "e9" } },
		],
	});
	store.set(atoms.prependSessionHistoryPageAtom, {
		sessionId: "session-a",
		expectedRevision: entry().revision,
		before: undefined,
		page: {
			messages: [
				{ id: "h1", role: "user", text: "q1", meta: { entryId: "e1" } },
				{ id: "h2", role: "assistant", text: "a1", meta: { entryId: "e2" } },
				{ id: "h3", role: "user", text: "q2", meta: { entryId: "e3" } },
				{ id: "h4", role: "assistant", text: "a2", meta: { entryId: "e4" } },
			],
			total: 9,
			nextBefore: 1,
			indexVersion: "100:2000",
		},
	});
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["e1", "e2", "e3", "e4"]);

	// trim 窗口右移：新窗口起点 7（旧空间）→ 滑出 [e5, e6]（q3/a3）随全量 flush 下发
	emit({
		agentId: "agent-a",
		windowStart: 7,
		totalLength: 9,
		slideOut: [
			{ id: "m5", role: "user", text: "q3", meta: { entryId: "e5" } },
			{ id: "m6", role: "assistant", text: "a3", meta: { entryId: "e6" } },
		],
		messages: [
			{ id: "m7", role: "user", text: "q4", meta: { entryId: "e7" } },
			{ id: "m8", role: "assistant", text: "a4", meta: { entryId: "e8" } },
			{ id: "m9", role: "user", text: "q5", meta: { entryId: "e9" } },
		],
	});
	// 前缀 = 旧前缀 + 滑出轮 → e1..e6 连续无洞；窗口段 = [e7..e9]
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["e1", "e2", "e3", "e4", "e5", "e6"]);
	assert.deepEqual([...entry().messages.map((m) => m.meta.entryId)], ["e7", "e8", "e9"]);
	assert.equal(entry().windowStart, 7);

	// 滑出轮与窗口段重叠的防御去重：slideOut 尾部与段首部同 entryId → 前缀只留一份
	emit({
		agentId: "agent-a",
		windowStart: 8,
		totalLength: 9,
		slideOut: [{ id: "m7", role: "user", text: "q4", meta: { entryId: "e7" } }],
		messages: [
			{ id: "m8", role: "assistant", text: "a4", meta: { entryId: "e8" } },
			{ id: "m9", role: "user", text: "q5", meta: { entryId: "e9" } },
		],
	});
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["e1", "e2", "e3", "e4", "e5", "e6", "e7"]);
	assert.deepEqual([...entry().messages.map((m) => m.meta.entryId)], ["e8", "e9"]);

	// 压缩改写 + 滑出轮：文件版本变化 → 旧前缀整段失效，仅以滑出轮重建前缀
	emit({ agentId: "agent-a", windowStart: 1, totalLength: 3, fileVersion: "200:800", slideOut: [{ id: "m1", role: "user", text: "kept", meta: { entryId: "n1" } }], messages: [{ id: "c1", role: "user", text: "after-compaction", meta: { entryId: "n2" } }] });
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["n1"]);
});

test("streaming upsert does not reinsert a user message already present in the paged prefix", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	const emit = (payload) => store.set(atoms.applySessionRuntimeEventAtom, { sessionId: "session-a", agentId: "agent-a", runtimeGeneration: 1, sourceChannel: "agents:message", payload });
	const message = (id, role, entryId, text = id) => ({ id, role, text, meta: { entryId } });
	const live = message("running", "assistant", "e3");
	emit({ windowStart: 2, totalLength: 3, messages: [live] });
	const earlier = message("older", "user", "e1", "same text");
	const paged = message("page", "user", "e2", "same text");
	assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId: "session-a", expectedRevision: entry().revision, page: { messages: [earlier, paged], total: 3, nextBefore: null } }), true);
	emit({ upsertFrom: 2, totalLength: 4, messages: [live, message("live-user", "user", "e2", "same text")] });
	assert.deepEqual(
		[...entry().history.messages, ...entry().messages].map((m) => m.meta.entryId),
		["e1", "e3", "e2"],
	);
	assert.equal(entry().messages.at(-1).id, "page");
});

test("空历史页到文件头后保留终止游标，不因后续 flush 或回底清理反复出现加载入口", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});

	// 文件首条是隐藏的 system entry：第一条可见消息 e1 位于文件下标 1。
	emit({
		agentId: "agent-a",
		totalLength: 2,
		windowStartFilePos: 1,
		fileVersion: "100:2000",
		messages: [
			{ id: "m1", role: "user", text: "q1", meta: { entryId: "e1" } },
			{ id: "m2", role: "assistant", text: "a1", meta: { entryId: "e2" } },
		],
	});
	assert.equal(entry().history, undefined);
	assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId: "session-a", expectedRevision: entry().revision, before: undefined, page: { messages: [], total: 3, nextBefore: null, indexVersion: "100:2000" } }), true);
	assert.equal(entry().history?.nextBefore, null, "空页也必须记住已到文件头");
	assert.equal(entry().history?.messages.length, 0);
	assert.equal(entry().history?.nextBeforeEntryId, undefined);

	// 增量和全量刷新不能抹掉终止标记；回底只清理有内容的历史前缀。
	emit({ agentId: "agent-a", upsertFrom: 1, totalLength: 2, messages: [{ id: "m2", role: "assistant", text: "a1", meta: { entryId: "e2" } }] });
	assert.equal(entry().history?.nextBefore, null);
	emit({ agentId: "agent-a", totalLength: 2, windowStartFilePos: 1, fileVersion: "101:2100", messages: entry().messages });
	assert.equal(entry().history?.nextBefore, null);
	assert.equal(store.set(atoms.clearSessionHistoryAtom, "session-a"), false);
	assert.equal(entry().history?.nextBefore, null);

	// 文件重写后游标可能过期，按既有版本守卫丢弃终止标记。
	emit({ agentId: "agent-a", totalLength: 2, windowStartFilePos: 1, fileVersion: "102:1000", messages: entry().messages });
	assert.equal(entry().history, undefined);
});

test("空页结束前缀去重后不会把窗口首条重新判为可翻页", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const first = { id: "m1", role: "user", text: "q1", meta: { entryId: "e1" } };
	emit({ agentId: "agent-a", windowStart: 1, totalLength: 1, windowStartFilePos: 1, fileVersion: "100:2000", messages: [first] });
	store.set(atoms.prependSessionHistoryPageAtom, {
		sessionId: "session-a",
		expectedRevision: entry().revision,
		before: undefined,
		page: { messages: [first], total: 2, nextBefore: null, indexVersion: "100:2000" },
	});
	assert.equal(entry().history?.messages.length, 0);
	assert.equal(entry().history?.nextBefore, null);
	emit({ agentId: "agent-a", windowStart: 1, totalLength: 1, windowStartFilePos: 1, fileVersion: "101:2100", messages: [first] });
	assert.equal(entry().history?.messages.length, 0);
	assert.equal(entry().history?.nextBefore, null);
});

test("slideOut-only history keeps an entryId cursor so older pages stay reachable", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});

	// 基线窗口段：e5..e6（历史前缀尚未创建）
	emit({
		agentId: "agent-a",
		windowStart: 4,
		totalLength: 6,
		messages: [
			{ id: "m5", role: "user", text: "q3", meta: { entryId: "e5" } },
			{ id: "m6", role: "assistant", text: "a3", meta: { entryId: "e6" } },
		],
	});
	assert.equal(entry().history, undefined);

	// 窗口右移，e3..e4 作为 slideOut 单独重建前缀
	emit({
		agentId: "agent-a",
		windowStart: 6,
		totalLength: 6,
		slideOut: [
			{ id: "m3", role: "user", text: "q2", meta: { entryId: "e3" } },
			{ id: "m4", role: "assistant", text: "a2", meta: { entryId: "e4" } },
		],
		messages: [
			{ id: "m5", role: "user", text: "q3", meta: { entryId: "e5" } },
			{ id: "m6", role: "assistant", text: "a3", meta: { entryId: "e6" } },
		],
	});
	assert.equal(entry().history.nextBefore, null);
	assert.equal(entry().history.nextBeforeEntryId, "e3", "slideOut 最旧消息必须成为续页锚点");

	// 首次续页 before=null 必须被接受，并接在 slideOut 前缀之前
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: null,
			page: {
				messages: [
					{ id: "m1", role: "user", text: "q1", meta: { entryId: "e1" } },
					{ id: "m2", role: "assistant", text: "a1", meta: { entryId: "e2" } },
				],
				total: 6,
				nextBefore: 0,
				nextBeforeEntryId: "e1",
				indexVersion: "100:2000",
			},
		}),
		true,
	);
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["e1", "e2", "e3", "e4"]);
	assert.equal(entry().history.nextBefore, 0);
	assert.equal(entry().history.nextBeforeEntryId, "e1");
});

for (const direction of ["older", "newer"]) {
	test("runtime scroll retains the painted tool group and exact cursors: " + direction, () => {
		const atoms = loadAtoms();
		const store = createStore();
		const sessionId = "live-reader";
		const entry = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
		const older = direction === "older";
		const pin = older ? 895 : 10;
		const all = Array.from({ length: 1025 }, (_, i) => ({ id: "m" + i, role: i === pin ? "tool" : "assistant", text: "body", meta: { entryId: "e" + i, ...(i === pin ? { historyGroupId: "painted" } : {}) } }));
		store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "runtime", messages: all.slice(1024), windowStart: 1024 });
		const page = (start, end) => ({ messages: all.slice(start, end), total: all.length, nextBefore: start || null, nextBeforeEntryId: start ? "e" + start : undefined, nextAfterEntryId: "e" + (end - 1) });
		assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision: entry().revision, replace: true, page: older ? page(400, 912) : page(0, 512) }), true);
		const request = { sessionId, expectedRevision: entry().revision, scrolling: true, visibleMessageIds: ["painted"] };
		const accepted = older ? store.set(atoms.prependSessionHistoryPageAtom, { ...request, before: 400, page: page(0, 400) }) : store.set(atoms.appendSessionMessagePageAtom, { ...request, afterEntryId: "e511", page: page(512, 912) });
		assert.equal(accepted, true);
		const h = entry().history;
		const ids = Array.from(h.messages, (m) => m.id);
		assert.ok(ids.includes("m" + pin));
		const first = Number(ids[0].slice(1));
		assert.deepEqual(
			ids,
			all.slice(first, first + ids.length).map((m) => m.id),
		);
		assert.equal(h.nextBeforeEntryId, first ? "e" + first : undefined);
		assert.equal(h.nextAfterEntryId, "e" + (first + ids.length - 1));
		assert.ok(older ? first < 400 : first + ids.length > 512);
		assert.equal(entry().messages[0].id, "m1024");
	});
}

test("runtime reader crosses the budget in both directions without dropping requested rows", () => {
	const atoms = loadAtoms(),
		store = createStore();
	const all = Array.from({ length: 2048 }, (_, i) => ({ id: "m" + i, role: i % 2 ? "assistant" : "user", text: "body" + i, meta: { entryId: "e" + i } }));
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "session-a", messages: all.slice(2000), source: "runtime", windowStart: 2000, windowStartFilePos: 2000 });
	const visited = new Set();
	for (let end = 2000; end > 0; ) {
		const start = Math.max(0, end - 64),
			current = entry();
		assert.equal(
			store.set(atoms.prependSessionHistoryPageAtom, { sessionId: "session-a", expectedRevision: current.revision, before: current.history?.nextBefore, page: { messages: all.slice(start, end), total: all.length, nextBefore: start || null, nextBeforeEntryId: start ? "e" + start : undefined, indexVersion: "1:10000" } }),
			true,
		);
		const h = entry().history;
		assert.ok(h.messages.length <= 512);
		assert.equal(h.messages[0].meta.entryId, "e" + start, "requested oldest row must survive");
		for (const m of h.messages) visited.add(m.meta.entryId);
		end = start;
	}
	assert.equal(visited.size, 2000, "every older row was actually retained at least once");
	let last = -1;
	for (let attempts = 0; entry().history.nextAfterEntryId && attempts < 40; attempts++) {
		const current = entry(),
			afterEntryId = current.history.nextAfterEntryId,
			after = Number(afterEntryId.slice(1));
		assert.ok(after > last, "newer continuation strictly advances");
		last = after;
		const end = Math.min(all.length, after + 65);
		assert.equal(
			store.set(atoms.appendSessionMessagePageAtom, { sessionId: "session-a", expectedRevision: current.revision, afterEntryId, page: { messages: all.slice(after + 1, end), total: all.length, nextBefore: after + 1, nextAfterEntryId: end < all.length ? "e" + (end - 1) : undefined, indexVersion: "1:10000" } }),
			true,
		);
		assert.ok(entry().history.messages.length <= 512);
		const ids = entry().history.messages.map((m) => Number(m.meta.entryId.slice(1)));
		assert.equal(new Set(ids).size, ids.length);
		ids.forEach((id, i) => {
			if (i) assert.equal(id, ids[i - 1] + 1);
		});
	}
	assert.equal(entry().history.nextAfterEntryId, undefined, "reader rejoins live window");
	assert.equal(entry().messages[0].meta.entryId, "e2000");
});

test("disk jump atom replaces payload and both cursors together", () => {
	const atoms = loadAtoms(),
		store = createStore();
	const make = (n) => ({ ...chatMessage("m" + n, "user", "turn" + n), meta: { entryId: "e" + n } });
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "session-a", source: "disk", messages: [make(700)], page: { total: 1400, nextBefore: 1380, nextBeforeEntryId: "e691" } });
	const current = store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId: "session-a", expectedRevision: current.revision, replace: true, page: { total: 1400, messages: [make(99), make(100)], nextBefore: 196, nextBeforeEntryId: "e99", nextAfterEntryId: "e100", indexVersion: "1:10000" } }), true);
	const replaced = store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	assert.equal(replaced.page.nextBefore, 196);
	assert.equal(replaced.page.nextAfterEntryId, "e100");
	assert.equal(replaced.messages[1].meta.entryId, "e100");
});

test("runtime slideOut keeps growing history without rewriting the source cursor", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "w1", role: "user", text: "win", meta: { entryId: "we1" } }],
		source: "runtime",
		windowStart: 16_384,
		history: { messages: Array.from({ length: 16_384 }, (_, i) => ({ id: `e-${i}`, role: "user", text: "e", meta: { entryId: `e${i}` } })), nextBefore: 100, nextBeforeEntryId: "e0", version: "100:2000" },
	});
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			agentId: "agent-a",
			windowStart: 16_387,
			totalLength: 16_388,
			fileVersion: "100:2000",
			slideOut: [
				{ id: "s1", role: "user", text: "sl1", meta: { entryId: "sl1" } },
				{ id: "s2", role: "user", text: "sl2", meta: { entryId: "sl2" } },
			],
			messages: [
				{ id: "w2", role: "user", text: "win2", meta: { entryId: "we2" } },
				{ id: "w3", role: "user", text: "win3", meta: { entryId: "we3" } },
			],
		},
	});
	assert.equal(entry().history.messages.length, 512);
	assert.equal(entry().history.messages[0].meta.entryId, "e15874");
	assert.equal(entry().history.messages.at(-2).meta.entryId, "sl1");
	assert.equal(entry().history.messages.at(-1).meta.entryId, "sl2");
	assert.equal(entry().history.nextBefore, null);
	assert.equal(entry().history.nextBeforeEntryId, undefined);
	assert.equal(entry().history.recoveryBeforeEntryId, "e15874");
});

test("prependSessionHistoryPageAtom guards revision and cursor continuity, dedupes against segment", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			agentId: "agent-a",
			windowStart: 2,
			totalLength: 4,
			messages: [
				{ id: "r1", role: "user", text: "q", meta: { entryId: "e3" } },
				{ id: "r2", role: "assistant", text: "a", meta: { entryId: "e4" } },
			],
		},
	});

	// revision 不符 → 拒绝
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: 999,
			before: undefined,
			page: { messages: [{ id: "x", role: "user", text: "x" }], total: 4, nextBefore: 0 },
		}),
		false,
	);
	assert.equal(entry().history, undefined);

	// 首次加载：建立前缀（与窗口段去重：e3 已在段内，不入前缀）
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: undefined,
			page: {
				messages: [
					{ id: "h1", role: "user", text: "q1", meta: { entryId: "e1" } },
					{ id: "h3", role: "user", text: "q3", meta: { entryId: "e3" } },
				],
				total: 4,
				nextBefore: 1,
				indexVersion: "100:2000",
			},
		}),
		true,
	);
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["e1"]);
	assert.equal(entry().history.nextBefore, 1);

	// 游标不连续（before 与当前 nextBefore 不符）→ 拒绝
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: 0,
			page: { messages: [{ id: "h0", role: "user", text: "q0" }], total: 4, nextBefore: null },
		}),
		false,
	);

	// 续页：游标连续 → prepend
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: 1,
			page: {
				messages: [{ id: "h0", role: "user", text: "q0", meta: { entryId: "e0" } }],
				total: 4,
				nextBefore: null,
				indexVersion: "100:2000",
			},
		}),
		true,
	);
	assert.deepEqual([...entry().history.messages.map((m) => m.meta.entryId)], ["e0", "e1"]);
	assert.equal(entry().history.nextBefore, null);
});

test("saveSessionScrollAnchorAtom: per-session anchor save/clear with out-of-order protection", () => {
	const store = createStore();
	const atoms = loadAtoms();
	const anchor = (savedAt, messageId = "m1") => ({
		messageId,
		offsetTop: 120,
		windowTurns: 9,
		savedAt,
	});

	// 初始无锚点
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"], undefined);

	// 保存锚点
	store.set(atoms.saveSessionScrollAnchorAtom, { sessionId: "session-a", anchor: anchor(100) });
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"].messageId, "m1");

	// 更早的保存（savedAt 更小）不得覆盖更新的锚点（乱序滚动事件保护）
	store.set(atoms.saveSessionScrollAnchorAtom, { sessionId: "session-a", anchor: anchor(50, "m-stale") });
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"].messageId, "m1");

	// 更新的保存正常覆盖
	store.set(atoms.saveSessionScrollAnchorAtom, { sessionId: "session-a", anchor: anchor(150, "m2") });
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"].messageId, "m2");

	// 不同会话互不干扰
	store.set(atoms.saveSessionScrollAnchorAtom, { sessionId: "session-b", anchor: anchor(80, "mb") });
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"].messageId, "m2");
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-b"].messageId, "mb");

	// 传 null 清除（在底部跟流切走 → 切回继续跟底）
	store.set(atoms.saveSessionScrollAnchorAtom, { sessionId: "session-a", anchor: null });
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"], undefined);
	// 清除不误伤其他会话
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-b"].messageId, "mb");
});

test("saveSessionScrollAnchorAtom: identical content skips write (stable reference for subscribers)", () => {
	const store = createStore();
	const atoms = loadAtoms();
	const anchor = (savedAt) => ({
		messageId: "m1",
		offsetTop: 120,
		windowTurns: 9,
		savedAt,
	});

	store.set(atoms.saveSessionScrollAnchorAtom, { sessionId: "session-a", anchor: anchor(100) });
	const first = store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"];
	assert.equal(first.messageId, "m1");

	// 内容相同（仅 savedAt 不同）：引用必须保持稳定，订阅者零重渲染
	store.set(atoms.saveSessionScrollAnchorAtom, { sessionId: "session-a", anchor: anchor(200) });
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"], first);

	// 窗口轮数变化同样必须覆盖：否则切回时会继续使用旧窗口，锚点仍可能被裁掉。
	store.set(atoms.saveSessionScrollAnchorAtom, {
		sessionId: "session-a",
		anchor: { messageId: "m1", offsetTop: 120, windowTurns: 12, savedAt: 300 },
	});
	assert.notEqual(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"], first);
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"].windowTurns, 12);

	// 偏移变化仍会覆盖。
	store.set(atoms.saveSessionScrollAnchorAtom, {
		sessionId: "session-a",
		anchor: { messageId: "m1", offsetTop: 300, windowTurns: 12, savedAt: 400 },
	});
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"].offsetTop, 300);
});

test("saveSessionScrollAnchorAtom: reprojected same-entryId anchor overwrites so restore finds the current id", () => {
	const store = createStore();
	const atoms = loadAtoms();

	// pi 预热重投影：同一消息（entryId 不变）投影 id 前缀被改写。锚点必须覆盖写入，
	// 否则切回时恢复路径按旧 id 查不到，降级跳顶丢阅读位置。
	store.set(atoms.saveSessionScrollAnchorAtom, {
		sessionId: "session-a",
		anchor: { messageId: "_viewer-history-9", entryId: "e9", offsetTop: 120, windowTurns: 9, savedAt: 100 },
	});
	store.set(atoms.saveSessionScrollAnchorAtom, {
		sessionId: "session-a",
		anchor: { messageId: "agent-history-9", entryId: "e9", offsetTop: 120, windowTurns: 9, savedAt: 200 },
	});
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"].messageId, "agent-history-9");

	// 同 id 同 entryId（仅 savedAt 变化）仍跳过：引用稳定语义不变。
	const current = store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"];
	store.set(atoms.saveSessionScrollAnchorAtom, {
		sessionId: "session-a",
		anchor: { messageId: "agent-history-9", entryId: "e9", offsetTop: 120, windowTurns: 9, savedAt: 300 },
	});
	assert.equal(store.get(atoms.sessionScrollAnchorByIdAtom)["session-a"], current);
});

test("opened tabs survive cache LRU eviction (switch-back must not re-read disk)", () => {
	const atoms = loadAtoms();
	const store = createStore();
	// 生图会话：无 runtime 事件持续 touch，切走期间最容易被挤出 8 槽；
	// 但它的 Tab 仍打开着——被挤出后切回会重读盘并闪「正在加载历史」骨架。
	store.set(atoms.sessionTabIdsAtom, ["imagegen-session"]);
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "imagegen-session",
		messages: [{ id: "img1", role: "assistant", text: "", meta: { imageGen: { status: "complete", prompt: "猫" } } }],
		source: "runtime",
	});
	// 连续写入 8 个其它会话（模拟分屏常驻 + 预览 + 流式写入），均不在 Tab
	for (let i = 0; i < 8; i += 1) {
		const id = `other-${i}`;
		store.set(atoms.cacheSessionMessagesAtom, {
			sessionId: id,
			messages: [{ id: `m${i}`, role: "user", text: String(i) }],
			source: "runtime",
		});
		assert.ok(store.get(atoms.sessionMessagesCacheAtom)[id], `other-${i} cached`);
	}
	// 打开着 Tab 的会话不应被挤出：切回时缓存条目仍在，不重新读盘、不闪骨架
	assert.ok(store.get(atoms.sessionMessagesCacheAtom)["imagegen-session"], "session with an open tab must survive LRU eviction");
	// 关闭 Tab 后不再受保护：按普通 LRU 顺序继续写，占满 8 槽后即可被淘汰（缓存可回收）
	store.set(atoms.sessionTabIdsAtom, []);
	for (let i = 0; i < 8; i += 1) {
		store.set(atoms.cacheSessionMessagesAtom, {
			sessionId: `new-${i}`,
			messages: [{ id: `n${i}`, role: "user", text: `n${i}` }],
			source: "runtime",
		});
	}
	assert.ok(!store.get(atoms.sessionMessagesCacheAtom)["imagegen-session"], "closed tab is evictable once cache refills");
});

test("open tabs are never evicted even when tab count exceeds the cache limit (restart multi-tab recovery)", () => {
	const atoms = loadAtoms();
	const store = createStore();
	// 重启后恢复大量 Tab（分屏 + 常驻 + 预览），超过 8 槽上限：已打开的会话
	// 是用户正在引用的，绝不能因其它会话写入被挤出（挤掉 → 重读盘 → 再挤掉 = 闪循环）。
	const opened = Array.from({ length: 10 }, (_, i) => `tab-${i}`);
	store.set(atoms.sessionTabIdsAtom, opened);
	for (const id of opened) {
		store.set(atoms.cacheSessionMessagesAtom, {
			sessionId: id,
			messages: [{ id: `x-${id}`, role: "user", text: id }],
			source: "runtime",
		});
	}
	// 未打开的会话再写入：只挤未打开的部分，已打开的 10 个全部保留
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "not-opened",
		messages: [{ id: "n1", role: "user", text: "n1" }],
		source: "runtime",
	});
	for (const id of opened) {
		assert.ok(store.get(atoms.sessionMessagesCacheAtom)[id], `opened tab ${id} must never be evicted`);
	}
});

test("clearSessionHistoryAtom drops browsed history on bottom-settle, keeps runtime window", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "w1", role: "user", text: "window", meta: { entryId: "e9" } }],
		source: "runtime",
		windowStart: 0,
		history: {
			messages: [{ id: "h1", role: "user", text: "history", meta: { entryId: "e1" } }],
			nextBefore: 0,
			nextBeforeEntryId: "e1",
		},
	});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	assert.ok(entry().history, "history present before clear");
	assert.equal(store.set(atoms.clearSessionHistoryAtom, "session-a"), true);
	assert.equal(entry().history, undefined, "history cleared");
	assert.equal(entry().messages.length, 1, "runtime window segment kept");
	assert.equal(entry().messages[0].id, "w1");

	// 幂等：无 history 时返回 false
	assert.equal(store.set(atoms.clearSessionHistoryAtom, "session-a"), false);
});

test("clearSessionHistoryAtom ignores disk-source caches", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-b",
		messages: [{ id: "d1", role: "user", text: "disk" }],
		source: "disk",
		page: { total: 1, nextBefore: null },
	});
	assert.equal(store.set(atoms.clearSessionHistoryAtom, "session-b"), false);
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)["session-b"].messages.length, 1);
});

test("windowed full flush stores windowStartFilePos and preserves it through prepend/clear", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (payload) =>
		store.set(atoms.applySessionRuntimeEventAtom, {
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:message",
			payload,
		});
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	// 窗口化全量携带文件消息下标游标（大历史 skipEntries 路径的数值锚点）
	emit({
		agentId: "agent-a",
		windowStart: 18,
		totalLength: 24,
		windowStartFilePos: 24,
		messages: [
			{ id: "q13", role: "user", text: "q13" },
			{ id: "a13", role: "assistant", text: "a13" },
		],
	});
	assert.equal(entry().windowStartFilePos, 24);

	// 增量 flush 不携带该字段 → 保留旧值
	emit({ agentId: "agent-a", upsertFrom: 20, totalLength: 24, messages: [{ id: "tail", role: "assistant", text: "tail" }] });
	assert.equal(entry().windowStartFilePos, 24);

	// prepend 历史页与回底清理都不丢游标
	store.set(atoms.prependSessionHistoryPageAtom, {
		sessionId: "session-a",
		expectedRevision: entry().revision,
		before: undefined,
		page: { messages: [{ id: "h1", role: "user", text: "old" }], total: 24, nextBefore: 12, indexVersion: "1:1" },
	});
	store.set(atoms.clearSessionHistoryAtom, "session-a");
	assert.equal(entry().windowStartFilePos, 24, "clear must not drop the numeric cursor");
});

test("late continuation page after bottom-settle clear is rejected; fresh first page still applies", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			agentId: "agent-a",
			windowStart: 2,
			totalLength: 4,
			messages: [
				{ id: "r1", role: "user", text: "q", meta: { entryId: "e3" } },
				{ id: "r2", role: "assistant", text: "a", meta: { entryId: "e4" } },
			],
		},
	});
	// 先建立历史前缀（before=undefined 首次页）
	store.set(atoms.prependSessionHistoryPageAtom, {
		sessionId: "session-a",
		expectedRevision: entry().revision,
		before: undefined,
		page: {
			messages: [{ id: "h1", role: "user", text: "q1", meta: { entryId: "e1" } }],
			total: 4,
			nextBefore: 1,
			indexVersion: "100:2000",
		},
	});
	assert.ok(entry().history);

	// 回底清理触发（1.5s 定时器）→ history 清空
	assert.equal(store.set(atoms.clearSessionHistoryAtom, "session-a"), true);
	assert.equal(entry().history, undefined);

	// 迟到的续页（before=1，旧游标）必须被拒绝，不得复活 history
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: 1,
			page: { messages: [{ id: "h0", role: "user", text: "q0" }], total: 4, nextBefore: null, indexVersion: "100:2000" },
		}),
		false,
	);
	assert.equal(entry().history, undefined, "late continuation page must not resurrect history");

	// 用户再次上翻的合法首次页（before=undefined）仍可建立前缀
	assert.equal(
		store.set(atoms.prependSessionHistoryPageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: undefined,
			page: {
				messages: [{ id: "h2", role: "user", text: "q2", meta: { entryId: "e2" } }],
				total: 4,
				nextBefore: 2,
				indexVersion: "100:2000",
			},
		}),
		true,
	);
	assert.equal(entry().history.messages.length, 1);
});

test("force disk write bypasses the revision guard on disk-sourced caches (edit/delete regression)", () => {
	// 回归场景（用户反馈「删除后消息没有删除、还重复了」）：
	// 运行过的会话继承 runtime 递增的 revision；首次编辑/删除后缓存切到 disk 源但 revision
	// 不清零（disk 写保留 revision）。reloadTimelineFromDisk 恒传 expectedRevision: 0 + force，
	// 修复前 revision 守卫不看 force，把之后的每一次编辑/删除重载都吞掉：
	// 文件已改、时间线永不刷新。force 语义 =「disk 是权威快照」，必须豁免守卫。
	const atoms = loadAtoms();
	const store = createStore();
	const cache = (sessionId) => store.get(atoms.sessionMessagesCacheAtom)[sessionId];

	// 1) 运行中：runtime 快照（revision 递增到 1）
	store.set(atoms.applySessionRuntimeEventAtom, {
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			agentId: "agent-a",
			messages: [
				{ id: "m1", role: "user", text: "q1" },
				{ id: "m2", role: "assistant", text: "a1" },
				{ id: "m3", role: "user", text: "q2" },
				{ id: "m4", role: "assistant", text: "a2" },
			],
		},
	});
	assert.equal(cache("session-a").revision, 1);

	// 2) 首次删除后的 force disk 重载：文件里 m3/m4 已墓碑，disk 为权威 → 生效
	assert.equal(
		store.set(atoms.cacheSessionMessagesAtom, {
			sessionId: "session-a",
			messages: [
				{ id: "m1", role: "user", text: "q1" },
				{ id: "m2", role: "assistant", text: "a1" },
			],
			source: "disk",
			expectedRevision: 0,
			page: { total: 2, nextBefore: null },
			force: true,
		}),
		true,
	);
	assert.equal(cache("session-a").source, "disk");
	assert.equal(cache("session-a").revision, 1, "disk 写保留 revision，不归零");

	// 3) 再删一条（第二次 mutation）：disk→disk、expectedRevision 0 ≠ revision 1。
	//    修复前守卫返回 false → 时间线停留在旧内容（「删除没反应」）。
	assert.equal(
		store.set(atoms.cacheSessionMessagesAtom, {
			sessionId: "session-a",
			messages: [{ id: "m1", role: "user", text: "q1" }],
			source: "disk",
			expectedRevision: 0,
			page: { total: 1, nextBefore: null },
			force: true,
		}),
		true,
		"force disk 写必须绕过 revision 守卫",
	);
	assert.deepEqual([...cache("session-a").messages.map((m) => m.id)], ["m1"]);
});

test("late runtime snapshot after detach is dropped (deleted message must not resurrect)", () => {
	// stop 流程：主进程先发 detach（status→detached、agentId 清除，同代守卫随之失效），
	// 节流 50ms 的最终 messages flush 可能晚于渲染层对 JSONL 的编辑/删除重载到达。
	// 迟到快照会覆盖刚写回的 disk 缓存（已删消息复活）——terminal 状态必须拒绝同代写入。
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (event) => store.set(atoms.applySessionRuntimeEventAtom, event);

	// 绑定运行中 runtime（gen 1, agent-a）
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: { id: "agent-a", status: "idle" },
	});

	// detach：agent 停止 → 状态 detached、agentId 移除
	emit({
		kind: "detach",
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "sessions:runtime-detach",
		payload: null,
	});
	assert.equal(store.get(atoms.sessionRuntimeByIdAtom)["session-a"].status, "detached");

	// 删除消息已生效：渲染层 force disk 重载写入（缓存内容 = 删除后的文件）
	assert.equal(
		store.set(atoms.cacheSessionMessagesAtom, {
			sessionId: "session-a",
			messages: [{ id: "m1", role: "user", text: "kept" }],
			source: "disk",
			expectedRevision: 0,
			force: true,
		}),
		true,
	);

	// 迟到的同代全量快照（包含已删的 m2）必须被丢弃
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			agentId: "agent-a",
			messages: [
				{ id: "m1", role: "user", text: "kept" },
				{ id: "m2", role: "assistant", text: "deleted-but-resurrecting" },
			],
		},
	});
	const entry = store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	assert.equal(entry.source, "disk", "迟到快照不得覆盖 disk 缓存");
	assert.deepEqual([...entry.messages.map((m) => m.id)], ["m1"]);

	// 新代际（restart）的消息快照不受影响：bindingChanged=true → 正常接管
	emit({
		sessionId: "session-a",
		agentId: "agent-b",
		runtimeGeneration: 2,
		sourceChannel: "agents:state",
		payload: { id: "agent-b", status: "running" },
	});
	emit({
		sessionId: "session-a",
		agentId: "agent-b",
		runtimeGeneration: 2,
		sourceChannel: "agents:message",
		payload: {
			agentId: "agent-b",
			messages: [
				{ id: "m1", role: "user", text: "kept" },
				{ id: "n1", role: "assistant", text: "fresh turn" },
			],
		},
	});
	const afterRestart = store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	assert.equal(afterRestart.source, "runtime", "新代际快照正常接管");
	assert.deepEqual([...afterRestart.messages.map((m) => m.id)], ["m1", "n1"]);
});

test("same-generation snapshots keep flowing while the binding is alive", () => {
	// 守卫只针对「绑定已消失（detach 清掉 agentId）+ 同代际」的迟到快照；
	// 正常流式中绑定仍在（agentId 存在），同代际快照必须照常写入。
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (event) => store.set(atoms.applySessionRuntimeEventAtom, event);
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: { id: "agent-a", status: "running" },
	});
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: { agentId: "agent-a", messages: [{ id: "m1", role: "user", text: "q" }] },
	});
	// 流式增量（同代际、绑定未消失）：照常合并
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: { agentId: "agent-a", upsertFrom: 1, totalLength: 2, messages: [{ id: "m2", role: "assistant", text: "a" }] },
	});
	assert.deepEqual([...store.get(atoms.sessionMessagesCacheAtom)["session-a"].messages.map((m) => m.id)], ["m1", "m2"]);

	// closed 状态但绑定未清除（agentId 仍在）：写入仍被接受——主进程 stop/close 路径
	// 已通过 cancelMessageEmit 取消节流定时器，不会发出迟到快照，渲染层无需额外拦截。
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:state",
		payload: { id: "agent-a", status: "closed" },
	});
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: {
			agentId: "agent-a",
			messages: [
				{ id: "m1", role: "user", text: "q" },
				{ id: "m2", role: "assistant", text: "final" },
			],
		},
	});
	assert.equal(store.get(atoms.sessionMessagesCacheAtom)["session-a"].messages[1].text, "final");
});

test("scroll pages retain nine turns and can reverse direction at either edge", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const all = Array.from({ length: 40 }, (_, i) => ({ id: "m" + i, role: i % 2 ? "assistant" : "user", text: "body", meta: { entryId: "e" + i } }));
	const sessionId = "session-a";
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "disk", messages: all.slice(22), page: { total: 40, nextBefore: 22, nextBeforeEntryId: "e22" } });
	assert.equal(store.set(atoms.prependSessionMessagePageAtom, { sessionId, before: 22, expectedRevision: entry().revision, scrolling: true, page: { total: 40, messages: all.slice(18, 22), nextBefore: 18, nextBeforeEntryId: "e18" } }), true);
	assert.equal(entry().page.nextAfterEntryId, "e35");
	assert.deepEqual(
		Array.from(entry().messages, (m) => m.id),
		all.slice(18, 36).map((m) => m.id),
	);
	assert.equal(store.set(atoms.appendSessionMessagePageAtom, { sessionId, afterEntryId: "e35", expectedRevision: entry().revision, scrolling: true, page: { total: 40, messages: all.slice(36), nextBefore: 36 } }), true);
	assert.equal(entry().page.nextBeforeEntryId, "e22");
	assert.deepEqual(
		Array.from(entry().messages, (m) => m.id),
		all.slice(22).map((m) => m.id),
	);
});

test("prepending a visible reply fragment marks its join without rewriting source messages", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const sessionId = "session";
	const part = (id) => ({ id, role: "tool", text: id, meta: { entryId: id, historyReplyId: "reply" } });
	const older = part("older");
	const painted = part("painted");
	const original = [painted, part("latest")];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "disk", messages: original, page: { total: 3, nextBefore: 1, nextBeforeEntryId: "painted" } });
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	const actual = store.set(atoms.prependSessionMessagePageAtom, { sessionId, before: 1, scrolling: true, visibleMessageIds: ["painted"], expectedRevision: entry().revision, page: { total: 3, messages: [older], nextBefore: null } });
	assert.equal(actual, true);
	assert.deepEqual(
		Array.from(entry().messages, (m) => [m.id, m.meta.historyViewportSeam === true]),
		[
			["older", false],
			["painted", true],
			["latest", false],
		],
	);
	assert.equal(painted.meta.historyViewportSeam, undefined);
});
test("disk paging can temporarily retain the visible turns outside the normal nine-turn window", () => {
	const atoms = loadAtoms();
	const all = Array.from({ length: 40 }, (_, i) => ({ id: "m" + i, role: i % 2 ? "assistant" : "user", text: "body", meta: { entryId: "e" + i } }));
	const sessionId = "session";
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];

	store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "disk", messages: all.slice(22), page: { total: 40, nextBefore: 22, nextBeforeEntryId: "e22" } });
	assert.equal(store.set(atoms.prependSessionMessagePageAtom, { sessionId, before: 22, expectedRevision: entry().revision, scrolling: true, visibleMessageIds: ["m38", "m39"], page: { total: 40, messages: all.slice(18, 22), nextBefore: 18, nextBeforeEntryId: "e18" } }), true);
	assert.deepEqual(
		Array.from(entry().messages, (m) => m.id),
		all.slice(18).map((m) => m.id),
	);
	assert.equal(entry().page.nextBeforeEntryId, "e18");
	assert.equal(entry().page.nextAfterEntryId, undefined);

	store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "disk", messages: all.slice(18, 36), page: { total: 40, nextBefore: 18, nextBeforeEntryId: "e18", nextAfterEntryId: "e35" } });
	assert.equal(store.set(atoms.appendSessionMessagePageAtom, { sessionId, afterEntryId: "e35", expectedRevision: entry().revision, scrolling: true, visibleMessageIds: ["msg-thinking-m19", "m20"], page: { total: 40, messages: all.slice(36), nextBefore: 36 } }), true);
	assert.deepEqual(
		Array.from(entry().messages, (m) => m.id),
		all.slice(19).map((m) => m.id),
	);
	assert.equal(entry().page.nextBeforeEntryId, "e19");
	assert.equal(entry().page.nextAfterEntryId, undefined);
});

test("forward disk paging evicts complete turns and retains the previous cursor", () => {
	const atoms = loadAtoms(),
		store = createStore();
	const all = Array.from({ length: 40 }, (_, i) => ({ id: "m" + i, role: i % 2 ? "assistant" : "user", text: "body", meta: { entryId: "e" + i } }));
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "session-a", messages: all.slice(0, 36), source: "disk", page: { total: 40, nextBefore: null, nextAfterEntryId: "e35" } });
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	assert.equal(store.set(atoms.appendSessionMessagePageAtom, { sessionId: "session-a", expectedRevision: entry().revision, afterEntryId: "e35", page: { messages: all.slice(36), total: 40, nextBefore: 36 } }), true);
	assert.deepEqual(
		Array.from(entry().messages, (m) => m.id),
		all.slice(4).map((m) => m.id),
	);
	assert.equal(entry().page.nextBeforeEntryId, "e4");
});

test("disk history sliding window preserves requested pages and both recovery edges", () => {
	const atoms = loadAtoms(),
		store = createStore();
	const all = Array.from({ length: 4096 }, (_, i) => ({ id: "m" + i, role: "user", text: "body", meta: { entryId: "e" + i } }));
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "session-a", messages: all.slice(-64), source: "disk", page: { total: all.length, nextBefore: 4032, nextBeforeEntryId: "e4032" } });
	const visited = new Set(entry().messages.map((m) => m.meta.entryId));
	while (entry().page.nextBefore) {
		const current = entry(),
			end = Number(current.page.nextBeforeEntryId?.slice(1) ?? current.page.nextBefore),
			start = Math.max(0, end - 64);
		assert.equal(store.set(atoms.prependSessionMessagePageAtom, { sessionId: "session-a", expectedRevision: current.revision, before: current.page.nextBefore, page: { messages: all.slice(start, end), total: all.length, nextBefore: start || null, nextBeforeEntryId: start ? "e" + start : undefined } }), true);
		assert.equal(entry().messages[0].meta.entryId, "e" + start);
		assert.ok(entry().messages.length <= 512);
		entry().messages.forEach((m) => visited.add(m.meta.entryId));
	}
	assert.equal(visited.size, all.length);
	let previous = -1;
	for (let n = 0; entry().page.nextAfterEntryId && n < 100; n++) {
		const current = entry(),
			afterEntryId = current.page.nextAfterEntryId,
			after = Number(afterEntryId.slice(1)),
			end = Math.min(all.length, after + 65);
		assert.ok(after > previous);
		previous = after;
		assert.equal(store.set(atoms.appendSessionMessagePageAtom, { sessionId: "session-a", expectedRevision: current.revision, afterEntryId, page: { messages: all.slice(after + 1, end), total: all.length, nextBefore: after + 1, nextAfterEntryId: end < all.length ? "e" + (end - 1) : undefined } }), true);
		assert.ok(entry().messages.length <= 512);
		const ids = entry().messages.map((m) => Number(m.meta.entryId.slice(1)));
		ids.forEach((id, i) => {
			if (i) assert.equal(id, ids[i - 1] + 1);
		});
	}
	assert.equal(entry().page.nextAfterEntryId, undefined);
	assert.equal(entry().messages.at(-1).meta.entryId, "e4095");
	assert.ok(entry().page.nextBeforeEntryId);
});

test("a clipped forward page exposes an unmounted suffix without skipping its entries", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const sessionId = "session-remainder";
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	const row = (i) => ({ id: "m" + i, role: i % 2 ? "assistant" : "user", text: "x".repeat(96_000), meta: { entryId: "e" + i } });
	const all = Array.from({ length: 33 }, (_, i) => row(i));
	store.set(atoms.cacheSessionMessagesAtom, { sessionId, messages: all.slice(0, 1), source: "disk", page: { total: all.length, nextBefore: null, nextAfterEntryId: "e0", indexVersion: "1:20000" } });
	const remainder = {};
	assert.equal(store.set(atoms.appendSessionMessagePageAtom, { sessionId, afterEntryId: "e0", expectedRevision: entry().revision, scrolling: true, page: { messages: all.slice(1), total: all.length, nextBefore: 1, indexVersion: "1:20000" }, remainder }), true);
	assert.ok(remainder.value);
	assert.equal(remainder.value.cursor, entry().page.nextAfterEntryId);
	assert.equal(remainder.value.revision, entry().revision);
	const start = Number(remainder.value.cursor.slice(1)) + 1;
	assert.deepEqual(
		Array.from(remainder.value.page.messages, (m) => m.id),
		all.slice(start).map((m) => m.id),
	);
	assert.equal(store.set(atoms.appendSessionMessagePageAtom, { sessionId, afterEntryId: remainder.value.cursor, expectedRevision: remainder.value.revision, scrolling: true, page: remainder.value.page }), true);
	assert.equal(entry().page.nextAfterEntryId, undefined);
	assert.equal(entry().messages.at(-1).id, "m32");
});
test("bidirectional disk page merge advances only the entry anchor and preserves the older cursor", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "session-a", messages: [{ id: "m2", role: "assistant", text: "a1", meta: { entryId: "e2" } }], source: "disk", page: { total: 6, nextBefore: 2, nextAfterEntryId: "e2" } });
	assert.equal(
		store.set(atoms.appendSessionMessagePageAtom, {
			sessionId: "session-a",
			afterEntryId: "e2",
			expectedRevision: entry().revision,
			page: {
				total: 6,
				nextBefore: 2,
				nextAfterEntryId: "e4",
				messages: [
					{ id: "m3", role: "user", text: "q2", meta: { entryId: "e3" } },
					{ id: "m4", role: "assistant", text: "a2", meta: { entryId: "e4" } },
				],
			},
		}),
		true,
	);
	assert.deepEqual([...entry().messages.map((message) => message.meta.entryId)], ["e2", "e3", "e4"]);
	assert.equal(entry().page.nextBefore, 2);
	assert.equal(entry().page.nextAfterEntryId, "e4");
	assert.equal(store.set(atoms.appendSessionMessagePageAtom, { sessionId: "session-a", afterEntryId: "e2", expectedRevision: entry().revision, page: { total: 6, nextBefore: 2, messages: [{ id: "duplicate", role: "user", text: "q2", meta: { entryId: "e3" } }] } }), false);
});

test("an oversized newer page cannot skip its unseen prefix or consume a stalled cursor", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	const message = (index, text) => ({ id: `m${index}`, role: "assistant", text, meta: { entryId: `e${index}` } });
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "session-a", source: "disk", messages: [message(1, "old")], page: { total: 4, nextBefore: null, nextAfterEntryId: "e1" } });
	const largeText = "x".repeat(3 * 1024 * 1024);
	const append = (page) => store.set(atoms.appendSessionMessagePageAtom, { sessionId: "session-a", expectedRevision: entry().revision, afterEntryId: entry().page.nextAfterEntryId, page });
	const before = entry();
	assert.equal(append({ total: 4, nextBefore: 1, nextAfterEntryId: "e1", messages: [] }), false);
	assert.strictEqual(entry(), before);
	assert.equal(append({ total: 4, nextBefore: 1, messages: [message(2, largeText), message(3, largeText), message(4, "tail")] }), true);
	assert.deepEqual(
		Array.from(entry().messages, (item) => item.id),
		["m1", "m2"],
	);
	assert.equal(entry().page.nextAfterEntryId, "e2");
	assert.equal(append({ total: 4, nextBefore: 2, messages: [message(3, largeText), message(4, "tail")] }), true);
	assert.deepEqual(
		Array.from(entry().messages, (item) => item.id),
		["m3", "m4"],
	);
	assert.equal(entry().page.nextBeforeEntryId, "e3");
	assert.equal(entry().page.nextAfterEntryId, undefined);
});

test("prependSessionMessagePageAtom dedupes overlapping pages by entryId", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];

	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [
			{ id: "m1", role: "user", text: "q1", meta: { entryId: "e1" } },
			{ id: "m2", role: "assistant", text: "a1", meta: { entryId: "e2" } },
		],
		source: "disk",
		page: { total: 4, nextBefore: 2 },
	});

	// 页尾 e1/e2 与缓存头部重复（游标回退场景）→ 只并入新的 e0
	assert.equal(
		store.set(atoms.prependSessionMessagePageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: 2,
			page: {
				messages: [
					{ id: "m0", role: "user", text: "q0", meta: { entryId: "e0" } },
					{ id: "m1", role: "user", text: "q1", meta: { entryId: "e1" } },
					{ id: "m2", role: "assistant", text: "a1", meta: { entryId: "e2" } },
				],
				total: 4,
				nextBefore: 0,
			},
		}),
		true,
	);
	// vm realm 数组与字面量数组原型不同，需展开为本 realm 数组再比
	assert.deepEqual([...entry().messages.map((m) => m.meta.entryId)], ["e0", "e1", "e2"], "重叠部分按 entryId 去重，不重复显示");
	assert.equal(entry().messages.length, 3);
	assert.equal(entry().page.nextBefore, 0);
});

test("detach 收口 live 正文：history 未接管时转 held，已接管时丢弃", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (event) => store.set(atoms.applySessionRuntimeEventAtom, event);
	const bind = () =>
		emit({
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:state",
			payload: { id: "agent-a", status: "running" },
		});
	const text = (done) =>
		emit({
			sessionId: "session-a",
			agentId: "agent-a",
			runtimeGeneration: 1,
			sourceChannel: "agents:text-stream",
			payload: { agentId: "agent-a", text: "partial", done },
		});
	const detach = () => emit({ kind: "detach", sessionId: "session-a", agentId: "agent-a", runtimeGeneration: 1, sourceChannel: "sessions:runtime-detach", payload: null });

	// 主进程 stop 路径直接清通道、不发 done：history 还没有本轮正文时必须保留已生成内容，
	// 但不能再假装「正在流式」（否则切回会重复挂载 live 气泡）。
	bind();
	text(false);
	assert.equal(store.get(atoms.streamingTextByIdAtom)["session-a"].streaming, true);
	detach();
	// vm 沙箱对象与本 realm 原型不同：逐字段断言。
	const held = store.get(atoms.streamingTextByIdAtom)["session-a"];
	assert.equal(held.content, "partial");
	assert.equal(held.streaming, false);
	assert.equal(held.held, true);

	// history 已接管（缓存里有助手正文）→ 直接丢掉 live 槽，避免同段正文重复。
	bind();
	text(false);
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "m1", role: "assistant", text: "partial" }],
		source: "disk",
		expectedRevision: 0,
		force: true,
	});
	detach();
	assert.equal(store.get(atoms.streamingTextByIdAtom)["session-a"], undefined);
});

test("detach 时历史只有当前用户消息：部分回答保留为 held，不误删", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (event) => store.set(atoms.applySessionRuntimeEventAtom, event);
	emit({ sessionId: "session-a", agentId: "agent-a", runtimeGeneration: 1, sourceChannel: "agents:state", payload: { id: "agent-a", status: "running" } });
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:text-stream",
		payload: { agentId: "agent-a", text: "partial", done: false },
	});
	// 回合进行中：历史里只有用户消息，助手正文尚未落盘。
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "u1", role: "user", text: "check these files" }],
		source: "disk",
		expectedRevision: 0,
		force: true,
	});
	emit({ kind: "detach", sessionId: "session-a", agentId: "agent-a", runtimeGeneration: 1, sourceChannel: "sessions:runtime-detach", payload: null });
	const held = store.get(atoms.streamingTextByIdAtom)["session-a"];
	assert.equal(held.content, "partial");
	assert.equal(held.streaming, false);
	assert.equal(held.held, true);
});

test("换绑新 agent 时清空旧 live 正文（防止新回合 delta 追加到旧内容）", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (event) => store.set(atoms.applySessionRuntimeEventAtom, event);
	emit({ sessionId: "session-a", agentId: "agent-a", runtimeGeneration: 1, sourceChannel: "agents:state", payload: { id: "agent-a", status: "running" } });
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:text-stream",
		payload: { agentId: "agent-a", text: "old turn", done: false },
	});
	assert.equal(store.get(atoms.streamingTextByIdAtom)["session-a"].content, "old turn");
	emit({ sessionId: "session-a", agentId: "agent-b", runtimeGeneration: 2, sourceChannel: "agents:state", payload: { id: "agent-b", status: "running" } });
	assert.equal(store.get(atoms.streamingTextByIdAtom)["session-a"], undefined);
});

test("done 才到且本地没有 live 槽时不新建 held 槽（后台会话不膨胀）", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const emit = (event) => store.set(atoms.applySessionRuntimeEventAtom, event);
	emit({ sessionId: "session-a", agentId: "agent-a", runtimeGeneration: 1, sourceChannel: "agents:state", payload: { id: "agent-a", status: "running" } });
	emit({
		sessionId: "session-a",
		agentId: "agent-a",
		runtimeGeneration: 1,
		sourceChannel: "agents:text-stream",
		payload: { agentId: "agent-a", text: "final answer", done: true },
	});
	assert.equal(store.get(atoms.streamingTextByIdAtom)["session-a"], undefined);
});

test("聊天栏卸载清 live 正文：只删本会话，不动其它会话", () => {
	const atoms = loadAtoms();
	const store = createStore();
	store.set(atoms.streamingTextByIdAtom, {
		"session-a": { content: "a", streaming: true },
		"session-b": { content: "b", streaming: true },
	});
	store.set(atoms.clearSessionLiveTextAtom, "session-a");
	assert.equal(store.get(atoms.streamingTextByIdAtom)["session-a"], undefined);
	assert.equal(store.get(atoms.streamingTextByIdAtom)["session-b"].content, "b");
});

test("prependSessionMessagePageAtom accepts remote pages and preserves continuation metadata", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "m2", role: "user", text: "m2", meta: { entryId: "e2" } }],
		source: "remote",
		page: { total: 3, nextBefore: 2000, nextBeforeEntryId: "e1", indexVersion: "remote:42:1700000000:900" },
	});
	assert.equal(
		store.set(atoms.prependSessionMessagePageAtom, {
			sessionId: "session-a",
			expectedRevision: entry().revision,
			before: 2000,
			page: {
				messages: [{ id: "m1", role: "user", text: "m1", meta: { entryId: "e1" } }],
				total: 3,
				nextBefore: 1000,
				nextBeforeEntryId: "e0",
				indexVersion: "remote:42:1700000001:950",
			},
		}),
		true,
	);
	assert.deepEqual([...entry().messages.map((message) => message.meta.entryId)], ["e1", "e2"]);
	assert.equal(entry().page.nextBefore, 1000);
	assert.equal(entry().page.nextBeforeEntryId, "e0");
	assert.equal(entry().page.indexVersion, "remote:42:1700000001:950", "同 inode 追加时允许续页并更新真实体积");
});

test("prependSessionMessagePageAtom rejects a remote page from another file generation", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	store.set(atoms.cacheSessionMessagesAtom, {
		sessionId: "session-a",
		messages: [{ id: "newer", role: "assistant", text: "newer", meta: { entryId: "a2" } }],
		source: "remote",
		page: { total: 3, nextBefore: 2000, nextBeforeEntryId: "a1", indexVersion: "remote:42:1700000000:900" },
	});
	const revision = entry().revision;
	for (const version of ["remote:43:1700000000:1200", "remote:42:1700000000:899", "remote:42:1700000001:900"]) {
		assert.equal(
			store.set(atoms.prependSessionMessagePageAtom, {
				sessionId: "session-a",
				expectedRevision: revision,
				before: 2000,
				page: {
					messages: [{ id: "older", role: "user", text: "older", meta: { entryId: "a1" } }],
					total: 3,
					nextBefore: 1000,
					nextBeforeEntryId: "a0",
					indexVersion: version,
				},
			}),
			false,
			`reject stale remote generation ${version}`,
		);
	}
	assert.deepEqual([...entry().messages.map((message) => message.meta.entryId)], ["a2"]);
	assert.equal(entry().page.nextBefore, 2000);
	assert.equal(entry().page.indexVersion, "remote:42:1700000000:900");
});

test("remote pages preserve byte cursors when older history is prepended", () => {
	const atoms = loadAtoms();
	const store = createStore();
	const messages = (start, count) => Array.from({ length: count }, (_, i) => ({ id: `m${start + i}`, role: "user", text: "m", meta: { entryId: `e${start + i}` } }));
	store.set(atoms.cacheSessionMessagesAtom, { sessionId: "session-a", messages: messages(0, 128), source: "remote", page: { total: 130, nextBefore: 9000, nextBeforeEntryId: "e0", indexVersion: "remote:42:1700000000:10000" } });
	assert.equal(
		store.set(atoms.prependSessionMessagePageAtom, { sessionId: "session-a", expectedRevision: store.get(atoms.sessionMessagesCacheAtom)["session-a"].revision, before: 9000, page: { messages: messages(-2, 2), total: 130, nextBefore: 8000, nextBeforeEntryId: "root", indexVersion: "remote:42:1700000001:11000" } }),
		true,
	);
	const entry = store.get(atoms.sessionMessagesCacheAtom)["session-a"];
	assert.equal(entry.messages.length, 130);
	assert.equal(entry.page.nextBefore, 8000, "byte cursor is copied, never adjusted by message counts");
	assert.equal(entry.page.nextBeforeEntryId, "root");
});

test("jump replacement is atomic and a page issued before clear cannot revive history", () => {
	const atoms = loadAtoms(),
		store = createStore(),
		sessionId = "session-jump";
	const msg = (id) => ({ id, role: "user", text: id, meta: { entryId: id } });
	const entry = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	store.set(atoms.cacheSessionMessagesAtom, { sessionId, messages: [msg("w1")], source: "runtime", windowStart: 900 });
	const page = { messages: [msg("h1")], total: 902, nextBefore: 500, nextBeforeEntryId: "h1", nextAfterEntryId: "h1", indexVersion: "1:1000" };
	assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision: entry().revision, page }), true);
	const oldRevision = entry().revision;
	const jumpPage = { ...page, messages: [msg("target")], nextBefore: 120, nextBeforeEntryId: "target", nextAfterEntryId: "target" };
	assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision: oldRevision, page: jumpPage, replace: true }), true);
	assert.deepEqual(
		Array.from(entry().history.messages, (m) => m.id),
		["target"],
	);
	assert.equal(entry().history.nextAfterEntryId, "target");
	assert.equal(store.set(atoms.clearSessionHistoryAtom, sessionId), true);
	assert.equal(store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision: oldRevision, page }), false);
	assert.equal(entry().history, undefined);
});
