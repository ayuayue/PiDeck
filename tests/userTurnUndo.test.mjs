import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const fakeT = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key);
const { runUserTurnUndo, runInPlaceResend } = loadTsCommonJs("src/renderer/src/utils/userTurnUndo.ts", {
	stubs: { "../i18n": { t: fakeT } },
});

const msg = { id: "m-u2", role: "user", text: "继续", images: [{ type: "image", data: "AAA", mimeType: "image/png" }], timestamp: 2000, meta: { entryId: "entry-u2" } };
const target = { sessionId: "s1", agentId: "a1", runtimeGeneration: 5 };
const cp = { id: "cp-1", timestamp: 1500 };

function makeDeps(overrides = {}) {
	const calls = [];
	const deps = {
		sessionId: "s1",
		isLive: () => true,
		getLiveTarget: () => target,
		activateRuntime: async (sid) => {
			calls.push("activateRuntime");
			return { sessionId: sid, agentId: "a-live", runtimeGeneration: 9 };
		},
		listCheckpoints: async () => {
			calls.push("listCheckpoints");
			return [cp];
		},
		pickFileCheckpoint: (list) => list[0],
		restoreFiles: async (t, id) => {
			calls.push("restoreFiles:" + id);
		},
		treeRewind: async (t, entryId) => {
			calls.push("treeRewind:" + entryId);
			return { cancelled: false };
		},
		getForkMessages: async () => [{ entryId: "entry-u2", text: "继续" }],
		fillComposer: (text, images) => {
			calls.push("fillComposer:" + text + ":" + (images?.length ?? 0));
		},
		showToast: (m, dur, kind) => {
			calls.push("toast:" + m);
		},
		setOverlay: (kind) => {
			calls.push("overlay:" + kind);
		},
		formatError: (e) => (e instanceof Error ? e.message : String(e)),
		...overrides,
	};
	return { deps, calls };
}

test("默认只退对话（revertFiles=false）：不动检查点，原地 treeRewind 后回填原话和图片到当前输入框", async () => {
	const { deps, calls } = makeDeps();
	const outcome = await runUserTurnUndo(deps, { message: msg, revertFiles: false });
	assert.deepEqual(plain(outcome), { ok: true, revertedFiles: false });
	assert.ok(!calls.some((c) => c.startsWith("listCheckpoints") || c.startsWith("restoreFiles")));
	const idxRewind = calls.indexOf("treeRewind:entry-u2");
	const idxFill = calls.findIndex((c) => c.startsWith("fillComposer:继续:1"));
	assert.ok(idxRewind >= 0 && idxFill > idxRewind, "必须先回退对话成功后再回填输入框");
	assert.ok(calls.includes("toast:app.treeUndoDone"));
	assert.equal(calls.at(-1), "overlay:null");
});

test("勾选同时回滚代码：严格先 restoreFiles 后 treeRewind，再回填原话", async () => {
	const { deps, calls } = makeDeps();
	const outcome = await runUserTurnUndo(deps, { message: msg, revertFiles: true });
	assert.deepEqual(plain(outcome), { ok: true, revertedFiles: true });
	const iFile = calls.indexOf("restoreFiles:cp-1");
	const iConv = calls.indexOf("treeRewind:entry-u2");
	const iFill = calls.findIndex((c) => c.startsWith("fillComposer:"));
	assert.ok(iFile >= 0 && iConv > iFile && iFill > iConv, `顺序错误: ${calls.join(" → ")}`);
});

test("文件回滚失败直接中止：绝不动对话、绝不回填输入框（对称安全）", async () => {
	const { deps, calls } = makeDeps({
		restoreFiles: async () => {
			throw new Error("Branch mismatch");
		},
	});
	const outcome = await runUserTurnUndo(deps, { message: msg, revertFiles: true });
	assert.deepEqual(plain(outcome), { ok: false, filesRestored: false, reason: "file-failed" });
	assert.ok(!calls.some((c) => c.startsWith("treeRewind")));
	assert.ok(!calls.some((c) => c.startsWith("fillComposer")));
	assert.ok(calls.some((c) => c.includes("app.treeUndoFileFailed") && c.includes("Branch mismatch")));
	assert.equal(calls.at(-1), "overlay:null");
});

test("文件已回滚但对话回退失败/被取消：明确提示部分状态，不回填输入框", async () => {
	const { deps, calls } = makeDeps({
		treeRewind: async () => {
			throw new Error("In-place rewind was cancelled or did not complete");
		},
	});
	const outcome = await runUserTurnUndo(deps, { message: msg, revertFiles: true });
	assert.deepEqual(plain(outcome), { ok: false, filesRestored: true, reason: "conv-failed" });
	assert.ok(!calls.some((c) => c.startsWith("fillComposer")));
	assert.ok(calls.some((c) => c.includes("app.treeUndoFilesOnlyDone")));
	assert.equal(calls.at(-1), "overlay:null");
});

test("勾选回滚但无可用检查点：仍回退对话，toast 如实告知代码未改动", async () => {
	const { deps, calls } = makeDeps({
		listCheckpoints: async () => [],
		pickFileCheckpoint: () => undefined,
	});
	const outcome = await runUserTurnUndo(deps, { message: msg, revertFiles: true });
	assert.deepEqual(plain(outcome), { ok: true, revertedFiles: false });
	assert.ok(!calls.some((c) => c.startsWith("restoreFiles")));
	assert.ok(calls.includes("treeRewind:entry-u2"));
	assert.ok(calls.includes("toast:app.treeUndoDoneNoCheckpoint"));
});

test("冷会话（非 live）先 activateRuntime 拿到新 target 再原地回退，仍不换 sessionId", async () => {
	const { deps, calls } = makeDeps({
		isLive: () => false,
		getLiveTarget: () => undefined,
	});
	const outcome = await runUserTurnUndo(deps, { message: msg, revertFiles: false });
	assert.equal(outcome.ok, true);
	const iAct = calls.indexOf("activateRuntime");
	const iRewind = calls.indexOf("treeRewind:entry-u2");
	assert.ok(iAct >= 0 && iRewind > iAct);
});

test("缺 meta.entryId 时走 getForkMessages 文本匹配解析锚点；解析不到则不执行", async () => {
	const { deps, calls } = makeDeps();
	const noMetaMsg = { id: "optimistic-uuid", role: "user", text: "  继续 ", timestamp: 2000 };
	const r = await runUserTurnUndo(deps, { message: noMetaMsg, revertFiles: false });
	assert.equal(r.ok, true);
	assert.ok(calls.includes("treeRewind:entry-u2"));

	const empty = makeDeps({ getForkMessages: async () => [] });
	const r2 = await runUserTurnUndo(empty.deps, { message: noMetaMsg, revertFiles: false });
	assert.equal(r2.ok, false);
	assert.equal(r2.reason, "missing-entry");
	assert.ok(!empty.calls.some((c) => c.startsWith("treeRewind")));
});

test("activateRuntime 失败时不调用 treeRewind 且清理遮罩", async () => {
	const { deps, calls } = makeDeps({
		isLive: () => false,
		activateRuntime: async () => {
			throw new Error("boot failed");
		},
	});
	const r = await runUserTurnUndo(deps, { message: msg, revertFiles: false });
	assert.equal(r.ok, false);
	assert.equal(r.reason, "not-activated");
	assert.ok(!calls.some((c) => c.startsWith("treeRewind")));
	assert.equal(calls.at(-1), "overlay:null");
});

test("原地重发：先原地 treeRewind 再自动 submitPrompt 原话，不回填输入框、不换会话", async () => {
	const order = [];
	const target = { sessionId: "s1", agentId: "a1", runtimeGeneration: 2 };
	const deps = {
		sessionId: "s1",
		isLive: () => true,
		getLiveTarget: () => target,
		activateRuntime: async () => {
			order.push("activate");
			return target;
		},
		treeRewind: async (t, entryId) => {
			order.push("rewind:" + entryId);
			return { cancelled: false };
		},
		getForkMessages: async () => [{ entryId: "entry-u2", text: "继续" }],
		submitPrompt: async (text, images) => {
			order.push("submit:" + text + ":" + (images?.length ?? 0));
			return true;
		},
		showToast: () => {
			order.push("toast");
		},
		setOverlay: (k) => {
			order.push("ov:" + k);
		},
		formatError: String,
	};
	const ok = await runInPlaceResend(deps, msg);
	assert.equal(ok, true);
	const iR = order.indexOf("rewind:entry-u2");
	const iS = order.findIndex((x) => x.startsWith("submit:"));
	assert.ok(iR >= 0 && iS > iR, "必须先原地回退成功再投递原话");
	assert.equal(
		order.find((x) => x.startsWith("submit:")),
		"submit:继续:1",
	);
});

test("原地重发：回退失败时不投递原话，且不谎报成功", async () => {
	let submitted = 0;
	const target = { sessionId: "s1", agentId: "a1", runtimeGeneration: 2 };
	const deps = {
		sessionId: "s1",
		isLive: () => true,
		getLiveTarget: () => target,
		activateRuntime: async () => target,
		treeRewind: async () => {
			throw new Error("rewind failed");
		},
		getForkMessages: async () => [],
		submitPrompt: async () => {
			submitted++;
			return true;
		},
		showToast: () => {},
		setOverlay: () => {},
		formatError: (e) => e.message,
	};
	const ok = await runInPlaceResend(deps, msg);
	assert.equal(ok, false);
	assert.equal(submitted, 0);
});
