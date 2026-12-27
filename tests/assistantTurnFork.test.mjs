import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const fakeT = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key);
const { runForkAfterAssistant, resolveUserForkAnchorId } = loadTsCommonJs("src/renderer/src/utils/assistantTurnFork.ts", {
	stubs: { "../i18n": { t: fakeT } },
});
const plain = (value) => JSON.parse(JSON.stringify(value));

function makeDeps(overrides = {}) {
	const calls = { fork: [], open: [], fill: [], toast: [], overlay: [] };
	const deps = {
		sessionId: "s-orig",
		projectId: "p1",
		forkIndependent: async (args) => {
			calls.fork.push(plain(args));
			return { targetSessionId: "s-new-branch" };
		},
		fillComposerForSession: (sid, text, images) => {
			calls.fill.push([sid, text, images ?? null]);
		},
		openSession: async (pid, sid) => {
			calls.open.push([pid, sid]);
		},
		showToast: (msg, dur, kind) => {
			calls.toast.push({ msg, kind });
		},
		setOverlayKind: (k) => {
			calls.overlay.push(k);
		},
		...overrides,
	};
	return { deps, calls };
}

test("非末轮独立分叉：只调独立分叉接口（不碰原会话 runtime），切到新会话并预填下一轮原话和图片（不自动发）", async () => {
	const imgs = [{ type: "image", data: "AAAA", mimeType: "image/png" }];
	const { deps, calls } = makeDeps();
	const nextUser = { id: "m-u2", role: "user", text: "第 4 轮提问", images: imgs, meta: { entryId: "entry-u2" } };
	const ok = await runForkAfterAssistant(deps, nextUser);
	assert.equal(ok, true);
	assert.deepEqual(calls.fork, [{ projectId: "p1", sourceSessionId: "s-orig", nextUser: { entryId: "entry-u2", text: "第 4 轮提问" } }]);
	assert.deepEqual(calls.open, [["p1", "s-new-branch"]]);
	assert.deepEqual(calls.fill, [["s-new-branch", "第 4 轮提问", imgs]]);
	assert.equal(calls.toast.at(-1).msg, "app.forkFromReplyDoneWithDraft");
	assert.deepEqual(calls.overlay, ["forking", null]);
});

test("末轮独立分叉：nextUser 传 undefined，输入框保持留空不预填", async () => {
	const { deps, calls } = makeDeps();
	const ok = await runForkAfterAssistant(deps, undefined);
	assert.equal(ok, true);
	assert.deepEqual(
		calls.fork,
		[{ projectId: "p1", sourceSessionId: "s-orig", nextUser: undefined }].map((x) => (x.nextUser === undefined ? { projectId: x.projectId, sourceSessionId: x.sourceSessionId } : x)),
	);
	assert.deepEqual(calls.fill, []);
	assert.equal(calls.toast.at(-1).msg, "app.forkFromReplyDone");
});

test("独立分叉失败：不切换会话、不填草稿、overlay 清理并提示失败", async () => {
	const { deps, calls } = makeDeps({
		forkIndependent: async () => {
			throw new Error("branch create failed");
		},
	});
	const ok = await runForkAfterAssistant(deps, { id: "u", role: "user", text: "下一轮" });
	assert.equal(ok, false);
	assert.deepEqual(calls.open, []);
	assert.deepEqual(calls.fill, []);
	assert.equal(calls.toast.at(-1).kind, "error");
	assert.match(calls.toast.at(-1).msg, /branch create failed/);
	assert.deepEqual(calls.overlay, ["forking", null]);
});

test("resolveUserForkAnchorId：meta.entryId 优先，缺失时走 get_fork_messages 文本匹配", async () => {
	const target = { sessionId: "s", agentId: "a", runtimeGeneration: 1 };
	assert.equal(await resolveUserForkAnchorId({ id: "x", role: "user", text: "hi", meta: { entryId: "e-9" } }, target, async () => []), "e-9");
	assert.equal(await resolveUserForkAnchorId({ id: "x", role: "user", text: "继续", meta: {} }, target, async () => [{ entryId: "e-2", text: "继续" }]), "e-2");
});
