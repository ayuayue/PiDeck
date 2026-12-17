import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * #539 的尾项：归档/删除已成功、但平铺子会话文件没处理掉时，用户要能看见。
 * 能力本身（catalog 子树 + 文件处理）在 sessionSubtreeFiles.test.mjs 里；这里只管提示送达。
 */
const { sendAgentsNotice } = loadTsCommonJs("src/main/ipc/agentsNotice.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));

function fakeSender({ destroyed = false } = {}) {
	const sent = [];
	return { sent, isDestroyed: () => destroyed, send: (channel, payload) => sent.push({ channel, payload }) };
}

test("提示走 sessions:runtime-event 的 agents:notice 信封（渲染层直接弹 toast）", () => {
	const sender = fakeSender();
	sendAgentsNotice(sender, { sessionId: "session-1", i18nKey: "notice.subtreeArchiveLeftover", i18nParams: { count: 2 }, message: "fallback copy" });
	assert.equal(sender.sent.length, 1);
	assert.equal(sender.sent[0].channel, "sessions:runtime-event");
	const envelope = plain(sender.sent[0].payload);
	assert.equal(envelope.sourceChannel, "agents:notice");
	assert.equal(envelope.sessionId, "session-1");
	assert.deepEqual(envelope.payload, { i18nKey: "notice.subtreeArchiveLeftover", i18nParams: { count: 2 }, kind: "warning", duration: 8000, message: "fallback copy" });
});

test("窗口已销毁时静默，不抛错（归档结果已经落定，提示不能反过来打断返回）", () => {
	const sender = fakeSender({ destroyed: true });
	assert.doesNotThrow(() => sendAgentsNotice(sender, { i18nKey: "notice.subtreeDeleteLeftover", message: "x" }));
	assert.deepEqual(sender.sent, []);
});

const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
for (const [domain, channel, key] of [
	["Archive", ipcChannels.sessionsCatalogArchive, "notice.subtreeArchiveLeftover"],
	["Write", ipcChannels.sessionsCatalogDelete, "notice.subtreeDeleteLeftover"],
]) {
	test(`${channel} 仅向发起窗口提示实际剩余数量，窗口异常不影响摘除记录`, async () => {
		const handlers = new Map();
		const electron = { ipcMain: { handle: (name, handler) => handlers.set(name, handler) } };
		const module = loadTsCommonJs(`src/main/ipc/sessionCatalog${domain}Ipc.ts`, { stubs: { electron } });
		const removed = [];
		let failures = 2;
		const operate = async (path) => {
			if (failures && /child[12]\.jsonl$/.test(path)) throw new Error("busy");
			return path;
		};
		module[`registerSessionCatalog${domain}Ipc`]({
			sessionCatalog: {
				get: () => ({ environment: "windows" }),
				getLocalFilePath: (id) => `C:/test/${id}.jsonl`,
				listSubtreeEntries: () => ["parent", "child1", "child2", "child3"].map((id) => ({ id })),
				removeWithDescendants: async (id) => removed.push(id),
			},
			sessionRuntimeCoordinator: { getTarget: () => undefined, isActivating: () => false, releaseRuntimeForDelete: async () => {} },
			agentManager: { list: () => [] },
			sessionScanner: { archive: operate, delete: operate },
			appLogger: { info() {}, warn() {}, error() {} },
		});
		const invoke = (sender) => handlers.get(channel)({ sender }, "parent");
		const first = fakeSender();
		const second = fakeSender();
		assert.equal(await invoke(first), true);
		assert.equal(first.sent.length, 1);
		assert.equal(first.sent[0].channel, "sessions:runtime-event");
		const envelope = plain(first.sent[0].payload);
		assert.equal(envelope.sessionId, "parent");
		assert.equal(envelope.sourceChannel, "agents:notice");
		assert.equal(envelope.payload.i18nKey, key);
		assert.deepEqual(envelope.payload.i18nParams, { count: 2 });
		assert.equal(second.sent.length, 0);
		assert.equal(await invoke(second), true);
		assert.equal(second.sent.length, 1);
		let attempts = 0;
		assert.equal(
			await invoke({
				isDestroyed: () => false,
				send() {
					attempts++;
					throw new Error("closed");
				},
			}),
			true,
		);
		assert.equal(attempts, 1);
		assert.equal(await invoke(fakeSender({ destroyed: true })), true);
		failures = 0;
		assert.equal(await invoke(first), true);
		assert.equal(first.sent.length, 1);
		assert.equal(second.sent.length, 1);
		assert.deepEqual(removed, Array(5).fill("parent"));
	});
}
