import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness(entry, readBodyPage) {
	let source = entry;
	let handle;
	const { registerSessionTimelineNodeIpc } = loadTsCommonJs("src/main/ipc/sessionTimelineNodeIpc.ts", {
		stubs: { electron: { ipcMain: { handle: (_channel, callback) => (handle = callback) } } },
	});
	registerSessionTimelineNodeIpc({ sessionCatalog: { get: () => ({ ...source }) }, agentManager: {} }, readBodyPage);
	return { read: (request) => handle(null, "session", request), switchSource: (next) => (source = next) };
}

test("assistant body requests use the same addressed history for SSH, ACP and DSH", async () => {
	for (const source of [
		{ locator: { kind: "ssh", hostId: "test", remotePath: "/session" } },
		{ backend: "acp", acpSessionId: "external" },
		{ backend: "dsh", dshSessionId: "external" },
	]) {
		const session = harness({ id: "session", ...source }, async (id, entryId, role) => {
			assert.equal(id, "session");
			assert.equal(entryId, "answer");
			assert.equal(role, "assistant");
			return { messages: [
				{ role: "tool", meta: { entryId: "answer" }, text: "unrelated" },
				{ role: "assistant", meta: { entryId: "answer" }, text: "final", thinking: "thought" },
			] };
		});
		const answer = await session.read({ kind: "assistant-body", entryId: "answer", part: "text" });
		const thought = await session.read({ kind: "assistant-body", entryId: "answer", part: "thinking" });
		assert.equal(answer.value.value.text, "final");
		assert.equal(thought.value.value.text, "thought");
	}
});

test("a body from the previous source cannot be applied after a catalog rebind", async () => {
	let respond;
	const session = harness({ id: "session", backend: "dsh", dshSessionId: "original" }, () => new Promise((resolve) => { respond = resolve; }));
	const pending = session.read({ kind: "tool-result", entryId: "tool" });
	session.switchSource({ id: "session", backend: "dsh", dshSessionId: "changed" });
	respond({ messages: [{ role: "tool", meta: { entryId: "tool" }, text: "old" }] });
	assert.equal((await pending).value.status, "stale");
});
