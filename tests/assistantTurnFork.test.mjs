import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const fakeT = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key);
const { runForkAfterAssistant } = loadTsCommonJs("src/renderer/src/utils/assistantTurnFork.ts", {
	stubs: { "../i18n": { t: fakeT } },
});

function makeDeps(overrides = {}) {
	const calls = { activate: [], fork: [], clone: [], open: [], toast: [], overlay: [], forkMessages: 0, fill: [] };
	const liveTarget = { sessionId: "s1", agentId: "a1", runtimeGeneration: 3 };
	const deps = {
		sessionId: "s1",
		projectId: "p1",
		isLive: () => true,
		getLiveTarget: () => liveTarget,
		activateRuntime: async (sessionId) => {
			calls.activate.push(sessionId);
			return { agentId: "a-new", runtimeGeneration: 9 };
		},
		forkRuntimeSession: async (target, entryId) => {
			calls.fork.push([target, entryId]);
			return { targetSessionId: "s-fork", text: "下一轮用户原文（不应回填输入框）" };
		},
		cloneRuntime: async (target) => {
			calls.clone.push(target);
			return { targetSessionId: "s-clone" };
		},
		getForkMessages: async () => {
			calls.forkMessages += 1;
			return [{ entryId: "e-fallback", text: "下一轮问题" }];
		},
		openSession: async (projectId, sessionId) => {
			calls.open.push([projectId, sessionId]);
		},
		fillComposerForSession: (sessionId, text, images) => {
			calls.fill.push([sessionId, text, images]);
		},
		showToast: (msg, dur, kind) => {
			calls.toast.push({ msg, dur, kind });
		},
		setOverlayKind: (kind) => {
			calls.overlay.push(kind);
		},
		...overrides,
	};
	return { deps, calls, liveTarget };
}

test("非最后一轮分叉：走 fork 并把下一轮原话（含图片）填入新会话输入框（不自动发），不开 clone", async () => {
	const { deps, calls, liveTarget } = makeDeps();
	const imgs = [{ type: "image", data: "AAAA", mimeType: "image/png" }];
	const nextUser = { id: "m-u2", role: "user", text: "下一轮问题", images: imgs, meta: { entryId: "entry-u2" } };
	const ok = await runForkAfterAssistant(deps, nextUser);
	assert.equal(ok, true);
	assert.equal(calls.activate.length, 0, "live 会话不重复激活");
	assert.equal(calls.clone.length, 0);
	assert.equal(calls.fork.length, 1);
	assert.equal(calls.fork[0][0], liveTarget);
	assert.equal(calls.fork[0][1], "entry-u2");
	// forkRuntimeSession 只接收 (target, entryId) 两个实参，绝不带 mutationFork
	assert.equal(calls.fork[0].length, 2);
	assert.equal(calls.forkMessages, 0, "meta.entryId 存在时不额外拉 get_fork_messages");
	assert.deepEqual(calls.open, [["p1", "s-fork"]]);
	assert.deepEqual(calls.fill, [["s-fork", "下一轮用户原文（不应回填输入框）", imgs]]);
	assert.equal(calls.overlay.at(-1), null);
	assert.equal(calls.toast.at(-1).msg, "app.forkFromReplyDoneWithDraft");
});

test("非末轮分叉 fork 返回 text 为空时兜底用下一条消息自身文本", async () => {
	const { deps, calls } = makeDeps({ forkRuntimeSession: async () => ({ targetSessionId: "s-fork", text: "" }) });
	const nextUser = { id: "m-u2", role: "user", text: "消息自身原文", meta: { entryId: "entry-u2" } };
	await runForkAfterAssistant(deps, nextUser);
	assert.deepEqual(calls.fill, [["s-fork", "消息自身原文", undefined]]);
});

test("entryId 缺失（live 消息 id）走 get_fork_messages 文本回退匹配到真实 entryId", async () => {
	const { deps, calls } = makeDeps();
	const nextUser = { id: "optimistic-random-uuid", role: "user", text: "  下一轮问题  " };
	const ok = await runForkAfterAssistant(deps, nextUser);
	assert.equal(ok, true);
	assert.equal(calls.forkMessages, 1);
	assert.equal(calls.fork[0][1], "e-fallback");
});

test("DSH 消息 id（dsh:<seq>）直接解析为 seq:<n> 锚点，不走文本匹配", async () => {
	const { deps, calls } = makeDeps();
	const nextUser = { id: "dsh:42", role: "user", text: "重复文本" };
	await runForkAfterAssistant(deps, nextUser);
	assert.equal(calls.fork[0][1], "seq:42");
	assert.equal(calls.forkMessages, 0);
});

test("找不到分叉锚点时清晰提示，不调 fork 也不切会话，overlay 仍复位", async () => {
	const { deps, calls } = makeDeps({ getForkMessages: async () => [] });
	const ok = await runForkAfterAssistant(deps, { id: "x", role: "user", text: "空" });
	assert.equal(ok, false);
	assert.equal(calls.fork.length, 0);
	assert.equal(calls.open.length, 0);
	assert.equal(calls.toast.at(-1).msg, "app.forkMissingEntryId");
	assert.equal(calls.overlay.at(-1), null);
});

test("最后一轮回复分叉（无下一条用户消息）：走 cloneRuntime，不调 fork", async () => {
	const { deps, calls } = makeDeps();
	const ok = await runForkAfterAssistant(deps, undefined);
	assert.equal(ok, true);
	assert.equal(calls.fork.length, 0);
	assert.equal(calls.clone.length, 1);
	assert.deepEqual(calls.open, [["p1", "s-clone"]]);
	assert.equal(calls.fill.length, 0, "最后一轮 clone 分叉没有下一轮原话，输入框留空");
	assert.equal(calls.overlay.at(-1), null);
});

test("冷会话分叉：先 activateRuntime，再用新 runtime target 执行 fork/clone", async () => {
	const { deps, calls } = makeDeps({ isLive: () => false, getLiveTarget: () => ({ sessionId: "s1", agentId: "dead", runtimeGeneration: 1 }) });
	const ok = await runForkAfterAssistant(deps, undefined);
	assert.equal(ok, true);
	assert.deepEqual(calls.activate, ["s1"]);
	assert.equal(calls.clone[0].agentId, "a-new");
	assert.equal(calls.clone[0].runtimeGeneration, 9);
	assert.ok(calls.overlay.includes("activating"));
	assert.equal(calls.overlay.at(-1), null);
});

test("扩展取消 fork（cancelled: true）：提示取消、不打开新会话、不报错", async () => {
	const { deps, calls } = makeDeps({ cloneRuntime: async () => ({ cancelled: true }) });
	const ok = await runForkAfterAssistant(deps, undefined);
	assert.equal(ok, false);
	assert.equal(calls.open.length, 0);
	assert.equal(calls.toast.at(-1).msg, "app.forkCancelled");
	assert.equal(calls.overlay.at(-1), null);
});

test("fork RPC 抛错或 activate 失败：提示 forkFailed、不切会话、overlay 必清", async () => {
	const { deps, calls } = makeDeps({
		forkRuntimeSession: async () => {
			throw new Error("session_before_fork cancelled by disk");
		},
	});
	const ok = await runForkAfterAssistant(deps, { id: "u2", role: "user", text: "t", meta: { entryId: "e2" } });
	assert.equal(ok, false);
	assert.equal(calls.open.length, 0);
	assert.match(calls.toast.at(-1).msg, /app\.forkFailed/);
	assert.match(calls.toast.at(-1).msg, /session_before_fork/);
	assert.equal(calls.toast.at(-1).kind, "error");
	assert.equal(calls.overlay.at(-1), null);

	const cold = makeDeps({
		isLive: () => false,
		activateRuntime: async () => {
			throw new Error("boot timeout");
		},
	});
	const coldOk = await runForkAfterAssistant(cold.deps, undefined);
	assert.equal(coldOk, false);
	assert.equal(cold.calls.fork.length, 0);
	assert.equal(cold.calls.clone.length, 0);
	assert.equal(cold.calls.overlay.at(-1), null);
});
