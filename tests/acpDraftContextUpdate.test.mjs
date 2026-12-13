import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts", { stubs: { "../logging/sharedLogger": { getAppLogger: () => null } } });
const { SessionContextUpdateGate } = loadTsCommonJs("src/main/sessions/SessionContextUpdateGate.ts");
const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");

async function setup(t) {
	const directory = await mkdtemp(join(tmpdir(), "pideck-acp-switch-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const catalogPath = join(directory, "sessions.json");
	const catalog = new SessionCatalog(catalogPath);
	await catalog.load();
	const gate = new SessionContextUpdateGate();
	const handlers = new Map();
	const cancellations = [];
	let onCancel = async () => {};
	const { registerSessionIpc } = loadTsCommonJs("src/main/ipc/sessionIpc.ts", {
		stubs: { electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, dialog: {}, app: { getPath: () => directory } } },
	});
	registerSessionIpc({
		projectStore: { get: () => ({ id: "project", name: "Project", locator: { kind: "local", environment: "native", path: directory } }) },
		sessionCatalog: catalog,
		sessionScanner: {},
		settingsStore: { get: () => ({}) },
		agentManager: { releaseStandbyAgent: () => {} },
		sessionRuntimeCoordinator: {
			getTarget: () => undefined,
			withRuntimeContextUpdate: (id, update) => gate.run(id, update),
			cancelActivation: async (id) => {
				cancellations.push(id);
				await onCancel(id);
			},
		},
		mainCopy: (key) => key,
		appLogger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
		getMainWindow: () => undefined,
	});
	const createDraft = async () => {
		const record = await catalog.createDraft({ projectId: "project", title: "Draft", environment: "native", backend: "acp", acpToolId: "qoder" });
		await catalog.attachRuntime({ sessionId: record.id, acpSessionId: "qoder-native-id", agentPreset: "qoder-mode" });
		return record.id;
	};
	return {
		catalog,
		catalogPath,
		gate,
		cancellations,
		createDraft,
		onCancel: (callback) => {
			onCancel = callback;
		},
		update: (id, patch) => handlers.get(ipcChannels.sessionsCatalogUpdate)({}, id, patch),
	};
}

test("ACP draft tool change clears the old native session identity and mode on disk", async (t) => {
	const h = await setup(t);
	const id = await h.createDraft();
	const updated = await h.update(id, { backend: "acp", acpToolId: "codebuddy" });
	assert.equal(updated.acpToolId, "codebuddy");
	assert.equal(updated.acpSessionId, undefined);
	assert.equal(updated.agentPreset, undefined);
	assert.deepEqual(h.cancellations, [id]);
	const reloaded = new SessionCatalog(h.catalogPath);
	await reloaded.load();
	assert.equal(reloaded.get(id).acpToolId, "codebuddy");
	assert.equal(reloaded.get(id).acpSessionId, undefined);
});

test("ACP draft backend change clears its old native identity", async (t) => {
	const h = await setup(t);
	const id = await h.createDraft();
	h.onCancel(async () => {
		assert.ok(h.gate.wait(id), "backend switch must block remounts before cancellation");
		assert.equal(h.catalog.get(id).backend, "acp", "cancel the old runtime before changing the backend");
	});
	const updated = await h.update(id, { backend: "pi" });
	assert.equal(updated.backend, "pi");
	assert.equal(updated.acpSessionId, undefined);
	assert.deepEqual(h.cancellations, [id]);
});

test("unchanged ACP tool retains the prewarmed identity without stopping it", async (t) => {
	const h = await setup(t);
	const id = await h.createDraft();
	const updated = await h.update(id, { backend: "acp", acpToolId: "qoder" });
	assert.equal(updated.acpSessionId, "qoder-native-id");
	assert.equal(updated.agentPreset, "qoder-mode");
	assert.deepEqual(h.cancellations, []);
});

test("IPC holds remount activations from cancellation through catalog commit", async (t) => {
	const h = await setup(t);
	const id = await h.createDraft();
	let resumedTool;
	let waiting;
	h.onCancel(async () => {
		const pending = h.gate.wait(id);
		assert.ok(pending, "the gate must already exist when cancellation emits detach");
		waiting = pending.then(() => {
			resumedTool = h.catalog.get(id).acpToolId;
		});
		await Promise.resolve();
		assert.equal(resumedTool, undefined);
		assert.equal(h.catalog.get(id).acpToolId, "qoder");
	});
	await h.update(id, { backend: "acp", acpToolId: "codebuddy" });
	await waiting;
	assert.equal(resumedTool, "codebuddy");
	assert.equal(h.gate.wait(id), undefined);
});

test("active ACP conversations reject both tool and backend changes before cancellation", async (t) => {
	const h = await setup(t);
	const id = await h.createDraft();
	await h.catalog.attachRuntime({ sessionId: id, acpSessionId: "qoder-native-id", promoteToActive: true });
	await assert.rejects(h.update(id, { backend: "acp", acpToolId: "codebuddy" }), /session.backendLocked/);
	await assert.rejects(h.update(id, { backend: "pi" }), /session.backendLocked/);
	assert.deepEqual(h.cancellations, []);
	assert.equal(h.catalog.get(id).acpSessionId, "qoder-native-id");
	assert.equal(h.catalog.get(id).acpToolId, "qoder");
});

test("native discovered ACP history keeps its original tool and identity without stopping", async (t) => {
	const h = await setup(t);
	await h.catalog.mergeDiscoveredAcpSessions("project", [{ namespace: "qoder", toolId: "qoder", sessionId: "native-history", cwd: "/repo", title: "History", createdAt: 1, updatedAt: 2 }], new Map([["qoder", "qoder"]]));
	const record = h.catalog.listEntries()[0];
	assert.ok(record.acpOrigin);
	await assert.rejects(h.update(record.id, { backend: "acp", acpToolId: "codebuddy" }), /session.backendLocked|bound to its original tool/);
	assert.deepEqual(h.cancellations, []);
	assert.equal(h.catalog.get(record.id).acpSessionId, "native-history");
	assert.equal(h.catalog.get(record.id).acpToolId, "qoder");
});
