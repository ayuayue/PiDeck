import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness(entry) {
	const handlers = new Map();
	const calls = [];
	const { registerSessionTimelineNodeIpc } = loadTsCommonJs("src/main/ipc/sessionTimelineNodeIpc.ts", {
		stubs: { electron: { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } } },
	});
	registerSessionTimelineNodeIpc({
		sessionCatalog: { get: (id) => (id === "session" ? entry : undefined) },
		agentManager: {
			timelineNodes: {
				readTimelineProcessChildren: (path, ref, start, count) => {
					calls.push([path, ref.groupId, ref.revision, start, count]);
					return { status: "not-found" };
				},
			},
		},
	});
	const handler = handlers.get("sessions:catalog-read-timeline-node");
	assert.equal(typeof handler, "function");
	return { invoke: (id, request) => handler(null, id, request), calls };
}
const pageRequest = { kind: "children", groupId: "g", revision: "v", start: 8, count: 16 };

test("node IPC takes the registered local session path, not a renderer-supplied filename", async () => {
	const { invoke, calls } = harness({ filePath: "catalog-history.jsonl", backend: "pi" });
	const response = await invoke("session", { ...pageRequest, filePath: "different.jsonl" });
	assert.deepEqual(structuredClone(response), { kind: "children", value: { status: "not-found" } });
	assert.deepEqual(calls, [["catalog-history.jsonl", "g", "v", 8, 16]]);
	await assert.rejects(invoke("session", { ...pageRequest, count: 129 }), /SESSION_TIMELINE_NODE_INVALID_REQUEST/);
	await assert.rejects(invoke("session", { ...pageRequest, start: -1 }), /SESSION_TIMELINE_NODE_INVALID_REQUEST/);
	assert.equal(calls.length, 1);
});

test("node IPC never reads files for non-Pi, remote, or unmatched catalog entries", async () => {
	for (const entry of [{ backend: "acp", filePath: "acp.jsonl" }, { backend: "pi", filePath: "preview.jsonl", locator: { kind: "ssh" } }, undefined]) {
		const { invoke, calls } = harness(entry);
		assert.deepEqual(structuredClone(await invoke("session", pageRequest)), { kind: "unsupported" });
		assert.deepEqual(calls, []);
	}
});
