import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness(entry, readBodyPage, readProcessIndex, timelineNodes) {
	let source = entry;
	let handle;
	const { registerSessionTimelineNodeIpc } = loadTsCommonJs("src/main/ipc/sessionTimelineNodeIpc.ts", {
		stubs: { electron: { ipcMain: { handle: (_channel, callback) => (handle = callback) } } },
	});
	registerSessionTimelineNodeIpc({ sessionCatalog: { get: () => ({ ...source }) }, agentManager: { timelineNodes } }, readBodyPage, readProcessIndex);
	return { read: (request) => handle(null, "session", request), switchSource: (next) => (source = next) };
}

test("assistant body requests use the same addressed history for SSH, ACP and DSH", async () => {
	for (const source of [{ locator: { kind: "ssh", hostId: "test", remotePath: "/session" } }, { backend: "acp", acpSessionId: "external" }, { backend: "dsh", dshSessionId: "external" }]) {
		const session = harness({ id: "session", ...source }, async (id, entryId, role) => {
			assert.equal(id, "session");
			assert.equal(entryId, "answer");
			assert.equal(role, "assistant");
			return {
				messages: [
					{ role: "tool", meta: { entryId: "answer" }, text: "unrelated" },
					{ role: "assistant", meta: { entryId: "answer" }, text: "final", thinking: "thought" },
				],
			};
		});
		const answer = await session.read({ kind: "assistant-body", entryId: "answer", part: "text" });
		const thought = await session.read({ kind: "assistant-body", entryId: "answer", part: "thinking" });
		assert.equal(answer.value.value.text, "final");
		assert.equal(thought.value.value.text, "thought");
	}
});

for (const source of [
	{ backend: "acp", acpSessionId: "source" },
	{ backend: "dsh", dshSessionId: "source" },
]) {
	test(`${source.backend} process nodes share one revision across groups, children, headers and bodies`, async () => {
		const { indexMaterializedTimelineProcesses } = loadTsCommonJs("src/main/sessions/materializedTimelineProcesses.ts");
		const make = (text) =>
			indexMaterializedTimelineProcesses([
				{ id: "u", role: "user", text: "go", timestamp: 1 },
				{ id: "tool", role: "tool", text: "summary", timestamp: 2, meta: { toolName: "read", fullText: text } },
				{ id: "done", role: "assistant", text: "done", timestamp: 3, stopReason: "stop" },
			]).index;
		let index = make("body");
		const session = harness(
			{ id: "session", ...source },
			() => assert.fail("process requests do not open another page"),
			async () => index,
		);
		const {
			value: [group],
		} = await session.read({ kind: "groups", replyId: "tool" });
		const ref = { groupId: group.groupId, revision: group.revision };
		const children = await session.read({ kind: "children", ...ref, start: 0, count: 2 });
		assert.equal(children.value.value.slots[0].entryId, "tool");
		const header = await session.read({ kind: "tool-header", ...ref, entryId: "tool" });
		assert.equal(header.value.value.toolName, "read");
		const body = await session.read({ kind: "tool-body", ...ref, entryId: "tool" });
		assert.equal(body.value.value.text, "body");
		index = make("revised");
		assert.equal((await session.read({ kind: "tool-header", ...ref, entryId: "tool" })).value.status, "stale");
	});
}
test("a body from the previous source cannot be applied after a catalog rebind", async () => {
	let respond;
	const session = harness(
		{ id: "session", backend: "dsh", dshSessionId: "original" },
		() =>
			new Promise((resolve) => {
				respond = resolve;
			}),
	);
	const pending = session.read({ kind: "tool-result", entryId: "tool" });
	session.switchSource({ id: "session", backend: "dsh", dshSessionId: "changed" });
	respond({ messages: [{ role: "tool", meta: { entryId: "tool" }, text: "old" }] });
	assert.equal((await pending).value.status, "stale");
});

test("DSH process address limit reaches the reader and the same request can recover", async () => {
	let limited = true;
	const session = harness({ id: "session", backend: "dsh", dshSessionId: "original" }, undefined, async (entry) => {
		assert.equal(entry.dshSessionId, "original");
		if (limited) throw new Error("DSH_TIMELINE_ADDRESS_WINDOW_LIMIT");
		return { groupsForReply: () => [] };
	});
	const request = { kind: "groups", replyId: "tool" };
	await assert.rejects(session.read(request), /DSH_TIMELINE_ADDRESS_WINDOW_LIMIT/);
	limited = false;
	assert.equal((await session.read(request)).value.length, 0);
});

test("SSH tool reads prefer the stored body to the status row", async () => {
	for (const [meta, expected] of [
		[{ result: "actual", detailText: "detail" }, "actual"],
		[{ fullText: "", result: "ignored" }, ""],
		[{ detailText: "explanation" }, "explanation"],
		[{}, "✓ read"],
	]) {
		const tool = { id: "tool", role: "tool", text: "✓ read", meta: { entryId: "tool", toolName: "read", ...meta } };
		const index = { toolHead: () => ({ status: "ok", value: { message: tool } }) };
		const session = harness(
			{ id: "session", locator: { kind: "ssh", hostId: "test", remotePath: "/session" } },
			async () => ({ messages: [tool] }),
			async () => index,
		);
		for (const request of [
			{ kind: "tool-result", entryId: "tool" },
			{ kind: "tool-body", entryId: "tool", groupId: "group", revision: "v" },
		]) {
			const reply = await session.read(request);
			assert.equal(reply.value.value.text, expected);
		}
	}
});

test("a scheduled tool body on a mixed session never falls through to the Pi file", async () => {
	const { automationMessageId } = loadTsCommonJs("src/shared/automationSessionEntries.ts");
	const id = automationMessageId("task-run", 1);
	const tool = { id, role: "tool", meta: { entryId: id, result: "transcript output" }, text: "✓ read" };
	const s = harness(
		{ id: "session", filePath: "older.jsonl", automationRun: { id: "task-run" } },
		async (_, address, role) => {
			assert.equal(address, id);
			assert.equal(role, "tool");
			return { messages: [tool] };
		},
		async (_, scheduled) => {
			assert.equal(scheduled, true);
			return { toolHead: () => ({ status: "ok", value: { message: tool } }) };
		},
	);
	for (const request of [
		{ kind: "tool-result", entryId: id },
		{ kind: "tool-body", entryId: id, groupId: id, revision: "rev" },
	])
		assert.equal((await s.read(request)).value.value.text, "transcript output");
});

test("local Pi does not return a delayed body after a catalog rebind", async () => {
	const h = harness({ id: "session", filePath: "a" }, undefined, undefined, {
		async readTimelineToolResult() {
			h.switchSource({ id: "session", filePath: "b" });
			return { status: "ok", value: { text: "old" } };
		},
	});
	assert.equal((await h.read({ kind: "tool-result", entryId: "x" })).value.status, "stale");
});
