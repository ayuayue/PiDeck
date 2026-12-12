import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts", { stubs: { "../logging/sharedLogger": { getAppLogger: () => null } } });
const { BackgroundScanCoordinator } = loadTsCommonJs("src/main/sessions/BackgroundScanCoordinator.ts");
const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");

function deferred() {
	let resolve;
	const promise = new Promise((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

async function setup(t, { scan = async () => [], projectWsl, seed = async () => [], remote = false } = {}) {
	const directory = await mkdtemp(join(tmpdir(), "pideck-catalog-list-runtime-"));
	const path = join(directory, "sessions.json");
	await writeFile(path, JSON.stringify({ version: 1, sessions: await seed(directory) }));
	const catalog = new SessionCatalog(path);
	await catalog.load();
	const handlers = new Map();
	const pushes = [];
	const warnings = [];
	const scanStarted = deferred();
	const refreshed = deferred();
	const scanCalls = [];
	const acpCalls = [];
	const live = new Set();
	let coordinator;
	const { registerSessionListIpc } = loadTsCommonJs("src/main/ipc/sessionListIpc.ts", {
		stubs: {
			electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler) } },
			"../wsl/WslProjectEnvironment": { resolveProjectWslIdentity: () => projectWsl },
			"../sessions/BackgroundScanCoordinator": {
				BackgroundScanCoordinator: class extends BackgroundScanCoordinator {
					constructor() {
						super(0);
						coordinator = this;
					}
				},
			},
		},
	});
	t.after(async () => {
		coordinator.dispose();
		await tick();
		await rm(directory, { recursive: true, force: true });
	});
	const project = remote ? { id: "project", locator: { kind: "ssh", hostId: "11111111-1111-4111-8111-111111111111", remotePath: "/repo" } } : { id: "project", path: "C:/repo" };
	registerSessionListIpc({
		projectStore: { get: (id) => (id === "project" ? project : undefined) },
		settingsStore: { get: () => ({}) },
		sessionScanner: {
			list: async (path) => {
				scanCalls.push(path);
				scanStarted.resolve();
				return scan();
			},
		},
		sessionCatalog: catalog,
		sessionRuntimeCoordinator: { attachCatalogRuntimes: () => [], hasLiveRuntime: (id) => live.has(id) },
		agentManager: { list: () => [] },
		appLogger: {
			info: async () => {},
			warn: async (...args) => {
				warnings.push(args);
			},
		},
		mainCopy: (key) => key,
		getMainWindow: () => ({
			isDestroyed: () => false,
			webContents: {
				send: (channel, payload) => {
					pushes.push({ channel, payload });
					refreshed.resolve();
				},
			},
		}),
		emitSessionRuntimeEvent: () => {},
		// 即使发现器挂起，调度读口也不应成为列表回包的 await 链。
		scheduleAcpCatalogRefresh: (id) => {
			acpCalls.push(id);
			return new Promise(() => {});
		},
	});
	return { catalog, directory, live, pushes, warnings, scanCalls, acpCalls, scanStarted, refreshed, list: (options) => handlers.get(ipcChannels.sessionsCatalogList)({}, "project", options) };
}

const entry = (id, patch = {}) => ({ id, projectId: "project", title: id, source: "pi", backend: "pi", environment: "native", status: "active", createdAt: 1, updatedAt: 1, ...patch });

test("cached and empty IPC replies do not wait for pending Pi scans or ACP handshakes", { timeout: 2000 }, async (t) => {
	const gate = deferred();
	const h = await setup(t, { scan: () => gate.promise });
	try {
		assert.equal((await h.list()).length, 0);
		await h.scanStarted.promise;
		const cached = h.catalog.createAnonymous({ projectId: "project", title: "Cached", environment: "native" });
		const rows = await h.list();
		assert.equal(rows[0].id, cached.id);
		assert.equal(h.scanCalls.length, 1, "a duplicate request cannot overlap the pending scan");
		assert.equal(h.pushes.length, 0, "unfinished discovery is not a completed refresh");
		assert.equal(h.acpCalls.length, 2);
	} finally {
		gate.resolve([]);
		await h.refreshed.promise;
	}
});

test("scan:false projects scoped persisted and transient records without per-ID lookups or scanning", async (t) => {
	const h = await setup(t, { seed: async () => [entry("disk", { backend: "dsh" }), entry("neighbor", { projectId: "other", backend: "dsh" }), entry("replaced", { backend: "dsh", supersededBy: "disk" })] });
	const transient = h.catalog.createAnonymous({ projectId: "project", title: "Transient", environment: "native" });
	h.catalog.getRecord = () => {
		throw new Error("quadratic lookup path must not be used");
	};
	const rows = await h.list({ scan: false });
	assert.deepEqual(
		Array.from(rows, (row) => row.id),
		[transient.id, "disk"],
	);
	rows[0].title = "changed outside catalog";
	assert.equal((await h.list({ scan: false }))[0].title, "Transient");
	await tick();
	assert.equal(h.scanCalls.length, 0);
	assert.equal(h.acpCalls.length, 0);
	assert.equal(h.pushes.length, 0);
});

test("native cache keeps dead-link protection and runtime, DSH, ACP and UNC exemptions", async (t) => {
	const h = await setup(t, {
		seed: async (dir) => {
			const present = join(dir, "present.jsonl");
			await writeFile(present, '{"type":"session"}\n');
			return [
				entry("present", { filePath: present, updatedAt: 2 }),
				entry("missing", { filePath: join(dir, "missing.jsonl"), updatedAt: 100 }),
				entry("live", { filePath: join(dir, "standby.jsonl"), updatedAt: 3 }),
				entry("dsh", { backend: "dsh", filePath: join(dir, "host.zstd") }),
				entry("acp", { backend: "acp", acpSessionId: "source", acpToolId: "tool" }),
				entry("unc", { filePath: "\\\\offline\\share\\session.jsonl" }),
				entry("wsl", { environment: "wsl", wslDistro: "Ubuntu", wslUser: "u", filePath: "/home/u/session.jsonl" }),
			];
		},
	});
	h.live.add("live");
	assert.deepEqual(
		Array.from(await h.list({ scan: false }), (row) => row.id),
		["live", "present", "dsh", "acp", "unc"],
	);
});

test("WSL cache does not probe Linux paths on the host or expose native ACP discoveries", async (t) => {
	const h = await setup(t, {
		projectWsl: { distro: "Ubuntu", user: "u" },
		seed: async () => [entry("wsl", { environment: "wsl", wslDistro: "Ubuntu", wslUser: "u", filePath: "/home/u/session.jsonl" }), entry("acp", { backend: "acp", acpToolId: "tool", acpSessionId: "source", acpOrigin: { namespace: "codex", sessionId: "source", cwd: "C:/repo" } })],
	});
	assert.deepEqual(
		Array.from(await h.list({ scan: false }), (row) => row.id),
		["wsl"],
	);
});

test("a failed background scan releases loading via a notification without clearing cached sessions", { timeout: 2000 }, async (t) => {
	const h = await setup(t, {
		scan: async () => {
			throw new Error("scanner offline");
		},
	});
	const cached = h.catalog.createAnonymous({ projectId: "project", title: "Cached", environment: "native" });
	assert.equal((await h.list())[0].id, cached.id);
	await h.refreshed.promise;
	assert.equal(h.warnings.length, 1);
	assert.equal(h.pushes[0].channel, ipcChannels.sessionsCatalogRefreshed);
	assert.equal(h.pushes[0].payload.projectId, "project");
	assert.equal((await h.list({ scan: false }))[0].id, cached.id);
	await tick();
	assert.equal(h.pushes.length, 1, "silent re-pull must not feed a push/list loop");
});

test("successful background merge incrementally becomes visible without a blocking initial request", { timeout: 2000 }, async (t) => {
	const gate = deferred();
	const h = await setup(t, { scan: () => gate.promise });
	const file = join(h.directory, "found.jsonl");
	await writeFile(file, '{"type":"session"}\n');
	assert.equal((await h.list()).length, 0);
	gate.resolve([{ id: file, filePath: file, name: "Discovered title", source: "pi", updatedAt: 2, messageCount: 1, preview: "" }]);
	await h.refreshed.promise;
	const rows = await h.list({ scan: false });
	assert.equal(rows.length, 1);
	assert.equal(rows[0].title, "Discovered title");
	assert.equal(h.scanCalls.length, 1);
});
