import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const extDefault = loadTsCommonJs("resources/extensions/pi-deck-tree-rewind.ts").default;
const { executeTreeRewindRpc } = loadTsCommonJs("src/main/pi/treeRewindCommand.ts");

// ────────────────────────────────────────────────────────────
// 1. 扩展本体：单命令、参数白名单、idle 门控、固定 summarize:false
// ────────────────────────────────────────────────────────────
function loadExt() {
	const commands = new Map();
	const tools = [];
	const appended = [];
	const pi = {
		registerCommand: (name, options) => commands.set(name, options),
		registerTool: (def) => tools.push(def),
		appendEntry: (customType, data) => appended.push([customType, data]),
	};
	extDefault(pi);
	return { commands, tools, appended };
}

test("扩展只注册一个 pideck-tree-rewind 命令，不注册任何工具", () => {
	const { commands, tools } = loadExt();
	assert.deepEqual([...commands.keys()], ["pideck-tree-rewind"]);
	assert.equal(tools.length, 0);
});

test("扩展拒绝非法/注入型 entryId，不调用 ctx.navigateTree", async () => {
	const { commands } = loadExt();
	const cmd = commands.get("pideck-tree-rewind");
	for (const bad of ["", "   ", "abc def", "a; b", "id\nprompt", "x".repeat(129), "中文id"]) {
		let called = 0;
		await assert.rejects(
			() =>
				cmd.handler(bad, {
					isIdle: () => true,
					navigateTree: async () => {
						called += 1;
					},
				}),
			/Invalid entry ID/,
		);
		assert.equal(called, 0);
	}
});

test("扩展非 idle 拒绝执行；idle 时先 navigateTree(summarize:false) 再追加持久化 marker；取消时不追加 marker", async () => {
	const { commands, appended } = loadExt();
	const cmd = commands.get("pideck-tree-rewind");
	let busyCalls = 0;
	await assert.rejects(
		() =>
			cmd.handler("u2", {
				isIdle: () => false,
				navigateTree: async () => {
					busyCalls += 1;
				},
			}),
		/Wait for the current response/,
	);
	assert.equal(busyCalls, 0);

	const seen = [];
	const ctx = {
		isIdle: () => true,
		navigateTree: async (targetId, options) => {
			seen.push([targetId, options]);
			return { cancelled: false };
		},
	};
	await cmd.handler("  u2  ", ctx);
	assert.deepEqual(plain(seen), [["u2", { summarize: false }]]);
	assert.deepEqual(plain(appended), [["pi-deck-tree-rewind", { targetUserId: "u2" }]]);

	// 被 session_before_tree 扩展取消时：不追加持久化 marker（否则会把 leaf 错误持久化）
	appended.length = 0;
	await cmd.handler("u2", { isIdle: () => true, navigateTree: async () => ({ cancelled: true }) });
	assert.equal(appended.length, 0);
});

// ────────────────────────────────────────────────────────────
// 2. 主进程 executeTreeRewindRpc：来源核验 + 裸 prompt + leafId 权威核验
// ────────────────────────────────────────────────────────────
function makeRpcHost(overrides = {}) {
	const log = [];
	const state = {
		leafId: "a2",
		sessionId: "sid-1",
		sessionFile: "/repo/s.jsonl",
		isStreaming: false,
		isCompacting: false,
		commands: [{ name: "pideck-tree-rewind", source: "extension", sourceInfo: { path: "/app/resources/extensions/pi-deck-tree-rewind.ts" } }],
		lastPersisted: { type: "message", parentId: "u2" },
		entries: [
			{ type: "message", id: "u1", parentId: null, message: { role: "user", content: "第一句" } },
			{ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: "第一答" } },
			{ type: "message", id: "u2", parentId: "a1", message: { role: "user", content: "继续" } },
			{ type: "message", id: "a2", parentId: "u2", message: { role: "assistant", content: "第二答" } },
		],
	};
	let live = true;
	const host = {
		isLive: () => live,
		getTabStatus: () => state.tabStatus ?? "idle",
		hasPendingUI: () => state.hasPendingUI === true,
		lookupTarget: async (entryId) => {
			log.push("lookupTarget");
			const t = state.entries.find((e) => e.id === entryId);
			if (!t) return undefined;
			// 活动链判断：从 state.leafId 沿 parentId 回溯（简化为取默认主链 u1->a1->u2->a2）
			const mainIds = ["u1", "a1", "u2", "a2"];
			const isActive = mainIds.includes(entryId);
			return { isUserOnActiveBranch: t.message?.role === "user" && isActive, parentId: t.parentId ?? null };
		},
		readLastPersistedEntry: async () => {
			log.push("readLastPersistedEntry");
			return state.lastPersisted;
		},
		request: async (cmd) => {
			log.push(cmd.type === "prompt" ? `prompt:${cmd.message}` : cmd.type);
			if (cmd.type === "get_state") {
				return { success: true, data: { isStreaming: state.isStreaming, isCompacting: state.isCompacting, sessionId: state.sessionId, sessionFile: state.sessionFile } };
			}
			if (cmd.type === "clear_queue") {
				return { success: true, data: {} };
			}
			if (cmd.type === "abort") {
				state.isStreaming = false;
				state.tabStatus = "idle";
				return { success: true, data: {} };
			}
			if (cmd.type === "get_commands") {
				return { success: true, data: { commands: state.commands } };
			}
			if (cmd.type === "prompt") {
				if (state.promptResponse) return state.promptResponse;
				const entryId = String(cmd.message).split(" ").pop();
				const target = state.entries.find((e) => e.id === entryId);
				const parentId = target ? target.parentId : null;
				// 模拟扩展写入：文件末尾最后一条非 session 记录就是这条 custom marker（parentId = 目标父节点）
				state.lastPersisted = overrides.omitMarker ? state.lastPersisted : { type: "custom", customType: "pi-deck-tree-rewind", parentId, targetUserId: entryId };
				if (overrides.wrongMarkerParent) state.lastPersisted = { type: "custom", customType: "pi-deck-tree-rewind", parentId: "u1", targetUserId: entryId };
				if (overrides.newSessionIdAfter) state.sessionId = overrides.newSessionIdAfter;
				return { success: true, data: { disposition: "handled" } };
			}
			throw new Error("unexpected RPC command: " + cmd.type);
		},
		reloadMessages: async () => {
			log.push("reloadMessages");
		},
		_state: state,
		setLive: (v) => {
			live = v;
		},
	};
	return {
		host,
		log,
		state,
		setLive: (v) => {
			live = v;
		},
	};
}

test("主进程成功路径：来源核验 → 裸 prompt → leafId 精确核对 → 身份核对 → reloadMessages，全程不碰文件写命令", async () => {
	const { host, log } = makeRpcHost();
	const result = await executeTreeRewindRpc("u2", host);
	assert.deepEqual(plain(result), { cancelled: false, leafId: "a1" });
	const promptIdx = log.indexOf("prompt:/pideck-tree-rewind u2");
	assert.ok(promptIdx >= 0, "必须发送裸 prompt 执行内部扩展命令");
	const afterPrompt = log.slice(promptIdx + 1);
	assert.deepEqual(afterPrompt, ["readLastPersistedEntry", "get_state", "reloadMessages"]);
	assert.ok(log.indexOf("lookupTarget") < promptIdx, "lookupTarget 必须在发送命令之前");
	for (const entry of log) {
		assert.ok(["get_state", "get_commands", "lookupTarget", "readLastPersistedEntry", "reloadMessages", "prompt:/pideck-tree-rewind u2"].includes(entry), "unexpected entry: " + entry);
	}
	assert.ok(!log.includes("get_entries"), "禁止使用全量 get_entries RPC");
});

test("目标为第一条用户消息（parentId=null）时，marker.parentId=null 判定成功", async () => {
	const { host, state } = makeRpcHost();
	state.entries = [{ type: "message", id: "u1", parentId: null, message: { role: "user", content: "第一句" } }];
	state.lastPersisted = { type: "message", parentId: null };
	const r = await executeTreeRewindRpc("u1", host);
	assert.deepEqual(plain(r), { cancelled: false, leafId: null });
});

test("扩展被取消/未持久化标记（prompt 返回 handled 但文件末尾无 marker）或 marker 挂错父节点：返回 cancelled:true 且不重载", async () => {
	const { host, log } = makeRpcHost({ omitMarker: true });
	const r1 = await executeTreeRewindRpc("u2", host);
	assert.equal(r1.cancelled, true);
	assert.ok(!log.includes("reloadMessages"));
	const wrong = makeRpcHost({ wrongMarkerParent: true });
	const r2 = await executeTreeRewindRpc("u2", wrong.host);
	assert.equal(r2.cancelled, true);
	assert.ok(!wrong.log.includes("reloadMessages"));
});

test("sessionId 被换掉（意外走了 fork 新文件）：判定身份漂移失败，不刷新消息", async () => {
	const { host, log } = makeRpcHost({ newSessionIdAfter: "sid-other" });
	await assert.rejects(() => executeTreeRewindRpc("u2", host), /Session identity changed unexpectedly/);
	assert.ok(!log.includes("reloadMessages"));
});

test("扩展未加载或来源文件不匹配（防用户同名命令冒充）：绝不发送 prompt（不把命令发给模型）", async () => {
	for (const cmds of [[], [{ name: "pideck-tree-rewind", source: "extension", sourceInfo: { path: "/user/extensions/fake-copy.ts" } }]]) {
		const { host, log, state } = makeRpcHost();
		state.commands = cmds;
		await assert.rejects(() => executeTreeRewindRpc("u2", host), /extension is not loaded/);
		assert.ok(!log.some((l) => l.startsWith("prompt:")), "未找到本扩展命令时绝不能发 prompt");
	}
});

test("运行中 / 流式中 / 挂起 UI 请求时拒绝执行且不发 prompt", async () => {
	for (const mutate of [
		(s) => {
			s.tabStatus = "running";
		},
		(s) => {
			s.isStreaming = true;
		},
		(s) => {
			s.hasPendingUI = true;
		},
	]) {
		const { host, log, state } = makeRpcHost();
		mutate(state);
		await assert.rejects(() => executeTreeRewindRpc("u2", host), /Wait for|Answer or dismiss/);
		assert.ok(!log.some((l) => l.startsWith("prompt:")));
	}
});

test("目标不是当前活动分支上的 user 消息时拒绝执行（防误退别的分支或 assistant）", async () => {
	for (const targetId of ["a1", "ghost-id"]) {
		const { host, log } = makeRpcHost();
		await assert.rejects(() => executeTreeRewindRpc(targetId, host), /not a user message on the active branch/);
		assert.ok(!log.some((l) => l.startsWith("prompt:")));
	}
	// 旁支上的 user 消息（parentId 不在当前活动链上）
	const { host, log, state } = makeRpcHost();
	state.entries.push({ type: "message", id: "u-side", parentId: "u1", message: { role: "user", content: "旧分支" } });
	await assert.rejects(() => executeTreeRewindRpc("u-side", host), /not a user message on the active branch/);
	assert.ok(!log.some((l) => l.startsWith("prompt:")));
});

test("parseLastNonSessionEntry：跳过首行半截截断与 session 头，正确取最后一条非 session 条目", () => {
	const { parseLastNonSessionEntry } = loadTsCommonJs("src/main/pi/treeRewindCommand.ts");
	const text = '{"type":"session","id":"header"}\n{"type":"message","id":"a1","parentId":"u1"}\n{"type":"custom","customType":"pi-deck-tree-rewind","parentId":"a1","data":{"targetUserId":"u2"}}\n';
	assert.deepEqual(plain(parseLastNonSessionEntry(text)), { type: "custom", customType: "pi-deck-tree-rewind", parentId: "a1", targetUserId: "u2" });
	// 首行是半截 JSON 时也能从第二行完整 JSON 恢复解析
	const brokenFirst = '...半截截断","id":"bad"}\n{"type":"label","id":"l1","parentId":"a1"}\n';
	assert.deepEqual(plain(parseLastNonSessionEntry(brokenFirst)), { type: "label", parentId: "a1" });
});

test("运行中撤销（stopIfRunning:true）：先 clear_queue + abort 并确认空闲后才发原地回退命令，且 sessionId/sessionFile 仍用停前身份核验", async () => {
	const { host, log, state } = makeRpcHost();
	state.isStreaming = true;
	state.tabStatus = "running";
	let abortedCb = 0;
	host.onAborted = () => {
		abortedCb += 1;
	};
	const r = await executeTreeRewindRpc("u2", host, { stopIfRunning: true });
	assert.equal(r.cancelled, false);
	assert.equal(abortedCb, 1);
	const iClear = log.indexOf("clear_queue");
	const iAbort = log.indexOf("abort");
	const iPrompt = log.indexOf("prompt:/pideck-tree-rewind u2");
	assert.ok(iClear >= 0 && iAbort > iClear && iPrompt > iAbort, "顺序必须为 clear_queue → abort → 回退命令: " + log.join(","));
});

test("运行中未确认（stopIfRunning 未传或 false）：拒绝执行且绝不发 abort", async () => {
	const { host, log, state } = makeRpcHost();
	state.isStreaming = true;
	await assert.rejects(() => executeTreeRewindRpc("u2", host, { stopIfRunning: false }), /Wait for/);
	assert.ok(!log.includes("abort") && !log.some((l) => l.startsWith("prompt:")));
});
