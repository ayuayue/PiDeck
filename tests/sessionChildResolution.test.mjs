import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const handlers = new Map();
const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
const { registerSessionMessageReadIpc } = loadTsCommonJs("src/main/ipc/sessionMessageReadIpc.ts", { stubs: { electron: { ipcMain: { handle: (k, fn) => handlers.set(k, fn) } } } });
const child = (id, path = id + ".jsonl", parentSessionPath = "parent") => ({ id, title: "worker#12345678", parentSessionPath, locator: { kind: "local", filePath: path } });
async function locate(children, childSessionPath, environment = "native", record = { id: "12345678abc", type: "worker", childSessionPath, status: "completed" }) {
	registerSessionMessageReadIpc({
		sessionRuntimeCoordinator: { getTarget: () => undefined, isActivating: () => false },
		sessionCatalog: { get: () => ({ filePath: "parent", environment }), listEntries: () => children, getRecord: (id) => children.find((c) => c.id === id) },
		agentManager: { readSessionSubagentRecords: async () => [record] },
	});
	const [row] = await handlers.get(ipcChannels.sessionsListSubagents)(null, "parent");
	return row.childSessionId;
}
test("subagents: exact file wins in either catalog order, including Windows path variants", async () => {
	const a = child("a"),
		b = child("b", "C:/Dir/B.jsonl");
	for (const order of [
		[a, b],
		[b, a],
	])
		assert.equal(await locate(order, "c:\\dir\\b.jsonl"), "b");
});
test("subagents: ambiguous paths or names and stale or foreign hints do not guess", async () => {
	const a = child("a"),
		b = child("b");
	assert.equal(await locate([a, b]), undefined);
	assert.equal(await locate([a, child("alias", "a.jsonl")], "a.jsonl"), undefined);
	assert.equal(await locate([a, child("b", "b.jsonl", "other")], "b.jsonl"), undefined);
	assert.equal(await locate([a], "gone.jsonl"), undefined);
	assert.equal(await locate([a]), "a");
	assert.equal(await locate([a, { ...b, title: "renamed" }], "b.jsonl"), "b");
});

test("a resolved child is not written back into the cached record", async () => {
	const record = { id: "12345678abc", type: "worker", status: "completed" };
	assert.equal(await locate([child("a")], undefined, "native", record), "a");
	assert.equal(record.childSessionPath, undefined);
	assert.equal(record.childSessionId, undefined);
	assert.equal(await locate([child("a"), child("b")], undefined, "native", record), undefined);
});
