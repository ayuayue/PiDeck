import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { atom, createStore } from "jotai";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadLock() {
	const records = atom({});
	const messages = atom({});
	const send = atom({ status: "idle" });
	const { sessionComposerContextLockedAtomFamily } = loadTsCommonJs("src/renderer/src/atoms/session-composer-context-atoms.ts", {
		stubs: {
			"./session-state-atoms": { sessionRecordsAtom: records, sessionMessagesCacheAtom: messages },
			"./composer-atoms": { sessionSendStateBySessionIdAtomFamily: () => send },
			"./session-family-registry": { registerSessionFamilyForDisposal: (family) => family },
		},
	});
	return { store: createStore(), records, messages, send, locked: sessionComposerContextLockedAtomFamily("session-1") };
}

async function fixture(t) {
	const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts", { stubs: { "../logging/sharedLogger": { getAppLogger: () => null } } });
	const dir = await mkdtemp(join(tmpdir(), "pideck-backend-draft-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const path = join(dir, "catalog.json");
	const catalog = new SessionCatalog(path);
	await catalog.load();
	const draft = await catalog.createDraft({ projectId: "project-1", title: "Draft", environment: "native", backend: "pi" });
	const handlers = new Map();
	const { registerSessionCatalogWriteIpc } = loadTsCommonJs("src/main/ipc/sessionCatalogWriteIpc.ts", {
		stubs: { electron: { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } } },
	});
	let cancellations = 0;
	const coordinator = {
		cancelActivation: async () => {
			cancellations++;
		},
		getTarget: () => undefined,
		withRuntimeContextUpdate: (_id, task) => task(),
	};
	registerSessionCatalogWriteIpc({
		sessionCatalog: catalog,
		sessionRuntimeCoordinator: coordinator,
		agentManager: { releaseStandbyAgent: () => {} },
		mainCopy: (key) => key,
	});
	const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
	const update = (patch) => handlers.get(ipcChannels.sessionsCatalogUpdate)(null, draft.id, patch);
	return { catalog, draft, dir, path, update, coordinator, cancellations: () => cancellations };
}

function scan(filePath, messageCount = 0) {
	return { id: filePath, filePath, name: "Draft", preview: "", updatedAt: 1, source: "pi", messageCount };
}

test("renderer: drafts, empty runtime and system metadata remain switchable; sends and history lock", () => {
	const { store, records, messages, send, locked } = loadLock();
	store.set(records, { "session-1": { status: "draft", backend: "pi", piSessionId: "prewarm", filePath: "empty.jsonl", messageCount: 0 } });
	store.set(messages, {
		"session-1": {
			messages: [
				{ role: "system", text: "runtime ready" },
				{ role: "error", text: "startup failed" },
			],
		},
	});
	assert.equal(store.get(locked), false, "runtime identity and system events are not a send");
	for (const status of ["activating", "sending", "unknown"]) {
		store.set(send, { status });
		assert.equal(store.get(locked), true, status);
	}
	store.set(send, { status: "idle" });
	assert.equal(store.get(locked), false, "definite rejection before any user message permits retry/switch");
	store.set(messages, { "session-1": { messages: [{ role: "user", text: "sent" }] } });
	assert.equal(store.get(locked), true, "user message remains locked even after a failed response");
	store.set(messages, {});
	store.set(records, { "session-1": { status: "active", messageCount: 0 } });
	assert.equal(store.get(locked), true, "active history stays locked even when cache is unloaded");
	store.set(records, { "session-1": { status: "draft", messageCount: 3 } });
	assert.equal(store.get(locked), true, "nonempty history summary locks before cache loads");
});

test("IPC: first switch, A → B → A and repeated Pi/DSH/ACP tool switches preserve the unsent draft", async (t) => {
	const f = await fixture(t);
	const originalFile = join(f.dir, "prewarm.jsonl").replace(/\\/g, "/");
	const metadata = '{"type":"session"}\n{"type":"model_change","modelId":"test"}\n';
	await writeFile(originalFile, metadata);
	await f.catalog.attachRuntime({ sessionId: f.draft.id, filePath: originalFile, piSessionId: "pi-empty" });
	assert.equal(f.catalog.get(f.draft.id).status, "draft", "Pi prewarm must not lock the first switch");
	await f.catalog.mergeScanned("project-1", [scan(originalFile)]);
	assert.equal(f.catalog.get(f.draft.id).status, "draft", "metadata-only scan must not lock");
	for (const patch of [{ backend: "dsh" }, { backend: "pi" }, { backend: "acp", acpToolId: "codex" }, { backend: "acp", acpToolId: "claude" }, { backend: "dsh" }, { backend: "pi" }]) {
		if (f.catalog.get(f.draft.id).backend === "dsh") {
			await f.catalog.attachRuntime({ sessionId: f.draft.id, dshSessionId: "empty-dsh" });
			const discovered = await f.catalog.createDraft({ projectId: "project-1", title: "Draft", environment: "native", backend: "dsh", dshSessionId: "empty-dsh" });
			assert.equal(discovered.id, f.draft.id);
			assert.equal(discovered.status, "draft", "automatic host metadata discovery cannot end the draft");
		}
		if (f.catalog.get(f.draft.id).backend === "acp") {
			await f.catalog.attachRuntime({ sessionId: f.draft.id, acpSessionId: "empty-acp" });
			const toolId = f.catalog.get(f.draft.id).acpToolId;
			await f.catalog.mergeDiscoveredAcpSessions("project-1", [{ namespace: "codex", sessionId: "empty-acp", toolId, cwd: f.dir, title: "Runtime ready" }], new Map([[toolId, "codex"]]));
			assert.equal(f.catalog.get(f.draft.id).acpOrigin, undefined, "discovering an empty runtime cannot bind a draft as imported history");
		}
		const record = await f.update(patch);
		assert.equal(record.backend, patch.backend);
		assert.equal(record.status, "draft");
		const entry = f.catalog.get(f.draft.id);
		assert.equal(entry.filePath, undefined);
		assert.equal(entry.piSessionId, undefined);
		assert.equal(entry.dshSessionId, undefined);
		assert.equal(entry.acpSessionId, undefined, "old tool session cannot be resumed by a new tool");
	}
	assert.ok(f.cancellations() >= 6);
	assert.equal(await readFile(originalFile, "utf8"), metadata, "switching must not clear/delete any history file");
});

test("catalog: actual dispatch promotes and locks, including restored nonempty history", async (t) => {
	const f = await fixture(t);
	const file = join(f.dir, "history.jsonl").replace(/\\/g, "/");
	const history = '{"type":"session"}\n{"type":"message","message":{"role":"user","content":"hello"}}\n';
	await writeFile(file, history);
	await f.catalog.attachRuntime({ sessionId: f.draft.id, filePath: file, piSessionId: "sent", promoteToActive: true });
	assert.equal(f.catalog.get(f.draft.id).status, "active");
	await assert.rejects(f.update({ backend: "dsh" }), /session.backendLocked/);
	await f.catalog.mergeScanned("project-1", [scan(file)]);
	assert.equal(f.catalog.get(f.draft.id).status, "active", "an empty/light scan must never unlock history");
	const restored = new f.catalog.constructor(f.path);
	await restored.load();
	assert.equal(restored.get(f.draft.id).status, "active");
	const other = join(f.dir, "discovered.jsonl").replace(/\\/g, "/");
	await writeFile(other, history);
	const rows = await f.catalog.mergeScanned("project-1", [scan(file, 1), scan(other, 1)]);
	assert.equal(rows.find((row) => row.filePath === other).status, "active", "newly discovered history is not a draft");
	assert.equal(await readFile(file, "utf8"), history);
	const existingDraft = await fixture(t);
	const draftFile = join(existingDraft.dir, "already-sent.jsonl").replace(/\\/g, "/");
	await writeFile(draftFile, history);
	await existingDraft.catalog.attachRuntime({ sessionId: existingDraft.draft.id, filePath: draftFile });
	await existingDraft.catalog.mergeScanned("project-1", [scan(draftFile, 1)]);
	await assert.rejects(existingDraft.update({ backend: "acp", acpToolId: "codex" }), /session.backendLocked/);
	const imported = await existingDraft.catalog.createDraft({ projectId: "project-1", title: "Imported", environment: "native", backend: "dsh", dshSessionId: "existing-host-history" });
	assert.equal(imported.status, "active", "unknown host histories remain locked on import");
});

test("IPC: active ACP tool and a send finishing during cancellation cannot switch", async (t) => {
	const f = await fixture(t);
	await f.update({ backend: "acp", acpToolId: "codex" });
	await f.catalog.attachRuntime({ sessionId: f.draft.id, acpSessionId: "sent-acp", promoteToActive: true });
	await assert.rejects(f.update({ acpToolId: "claude" }), /session.backendLocked/);
	assert.equal(f.catalog.get(f.draft.id).acpSessionId, "sent-acp");
	const fresh = await fixture(t);
	fresh.coordinator.cancelActivation = async () => {
		await fresh.catalog.promoteToActive(fresh.draft.id);
	};
	await assert.rejects(fresh.update({ backend: "dsh" }), /session.backendLocked/);
	assert.equal(fresh.catalog.get(fresh.draft.id).backend, "pi");
});
