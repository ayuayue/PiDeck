import assert from "node:assert/strict";
import { mkdtemp, rm, readdir, readFile, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts");
const { AutomationStore } = loadTsCommonJs("src/main/automation/AutomationStore.ts");
const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
const handlers = new Map();
const { registerSessionMessageReadIpc } = loadTsCommonJs("src/main/ipc/sessionMessageReadIpc.ts", { stubs: { electron: { ipcMain: { handle: (key, fn) => handlers.set(key, fn) } } } });
const { createWebSurfaceDeps } = loadTsCommonJs("src/main/startup/webServiceDepsWeb.ts", { stubs: { electron: { app: {} }, "../web/MobileArchives": { MobileArchives: class {} } } });
const { WebApiReadRoutes } = loadTsCommonJs("src/main/web/WebApiReadRoutes.ts", { stubs: { electron: { app: {} } } });
const message = (text, i = 0) => ({ id: String(i), role: i % 2 ? "assistant" : "user", text, timestamp: 1000 + i, agentId: "a" });
async function fixture(t, Store = AutomationStore) {
	const root = await mkdtemp(join(tmpdir(), "pideck-runs-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const file = join(root, "automation.json");
	const store = new Store(file);
	await store.load();
	const catalog = new SessionCatalog(join(root, "catalog.json"));
	await catalog.load();
	catalog.setAutomationRuns(() => store.listRuns());
	const task = await store.createTask({ name: "one", projectId: "p", prompt: "hello", schedule: { type: "manual" } });
	let clock = 1000;
	async function add(messages, owner = task) {
		const run = await store.createRun({ task: owner, trigger: "manual" }, ++clock);
		const entry = await catalog.createDraft({ projectId: "p", source: "pi", environment: "native", title: "scheduled", automationRun: { id: run.id, queuedAt: run.queuedAt, taskId: owner.id, projectId: "p" } });
		const sessionId = entry.id;
		await store.updateRun(run.id, { sessionId, status: "running", agentId: "a", runtimeGeneration: 3, updatedAt: clock });
		if (messages) {
			await catalog.saveAutomationTurn(sessionId, run.id, messages);
			await store.updateRun(run.id, { status: "succeeded", updatedAt: clock });
		}
		return { id: run.id, sessionId };
	}
	let live;
	const runtime = { getRuntimeMessages: () => live };
	registerSessionMessageReadIpc({ sessionCatalog: catalog, sessionRuntimeCoordinator: runtime, agentManager: {}, appLogger: {} });
	const desktop = (session, run, before, size = 64) => handlers.get(ipcChannels.sessionsCatalogReadMessagePage)(null, session, before, size, { automationRunId: run });
	const surface = createWebSurfaceDeps({ getSessionCatalog: () => catalog, getSessionRuntimeCoordinator: () => runtime, shouldUseDevRendererUrl: () => false });
	const web = async (session, run, before, size = 64) => {
		const params = new URLSearchParams({ automationRunId: run, pageSize: String(size) });
		if (before !== undefined) params.set("before", String(before));
		let result;
		await WebApiReadRoutes.prototype.routeSessionMessagePage.call(
			{
				deps: surface,
				sendJson: (_, page) => {
					result = page;
				},
			},
			["", encodeURIComponent(session)],
			new URL("http://localhost/?" + params),
			{},
			{},
		);
		return result;
	};
	return {
		file,
		root,
		task,
		catalog,
		store,
		add,
		desktop,
		web,
		surface,
		setLive: (v) => {
			live = v;
		},
	};
}
test("desktop and web page the whole execution and never cross session or run boundaries", async (t) => {
	const f = await fixture(t);
	const peer = await f.store.createTask({ name: "one", projectId: "p", prompt: "other", schedule: { type: "manual" } });
	const other = await f.add([message("secret")], peer);
	const run = await f.add(Array.from({ length: 1702 }, (_, i) => message(i === 1701 ? "final" : "m" + i, i)));
	const last = await f.add([message("later")]);
	assert.equal(run.sessionId, last.sessionId);
	for (const read of [f.desktop, f.web]) {
		let before,
			all = [];
		do {
			const page = await read(run.sessionId, run.id, before, 1000);
			assert.ok(page.messages.length <= 128);
			assert.ok(page.messages.every((m) => m.meta.automationRunId === run.id));
			assert.equal(page.total, 1702);
			assert.ok(page.nextBefore === null || page.nextBefore < (before ?? page.total));
			all = [...page.messages, ...all];
			before = page.nextBefore;
		} while (before !== null);
		assert.equal(all.length, 1702);
		assert.equal(new Set(all.map((m) => m.id)).size, 1702);
		assert.equal(all.at(-1).text, "final");
		assert.equal(all[2].text, "m2");
		for (const [sid, id] of [
			[run.sessionId, other.id],
			[other.sessionId, run.id],
			[run.sessionId, "missing"],
			["missing", run.id],
		]) {
			const denied = await read(sid, id);
			assert.equal(denied.messages.length, 0);
			assert.equal(denied.unavailable, "automation-unavailable");
		}
	}
	assert.equal((await f.surface.readSessionMessages(run.sessionId)).messages.at(-1).text, "later");
	assert.equal((await f.surface.readSessionMessagePage(run.sessionId, undefined, 1)).messages.at(-1).text, "later");
});
test("ambiguous Web page parameters cannot trigger a fallback read", async () => {
	for (const query of ["before=-1", "before=1&before=2", "pageSize=0", "pageSize=2&pageSize=2", "automationRunId=a&automationRunId=b"]) {
		let page;
		await WebApiReadRoutes.prototype.routeSessionMessagePage.call(
			{
				deps: { readSessionMessagePage: () => assert.fail("unexpected read") },
				sendJson: (_, value) => {
					page = value;
				},
			},
			["", "s"],
			new URL("http://localhost/?" + query),
			{},
			{},
		);
		assert.equal(page.messages.length, 0);
		assert.equal(page.nextBefore, null);
	}
});
test("invalid run page requests never return the latest transcript", async (t) => {
	const f = await fixture(t);
	const { sessionId, id } = await f.add([message("private")]);
	for (const [run, before, size] of [
		[id, -1, 2],
		[id, 1.5, 2],
		[id, Number.MAX_SAFE_INTEGER + 1, 2],
		[id, undefined, 0],
		[id, undefined, 1001],
		[id, undefined, 1.5],
		[" ", undefined, 1],
		["x".repeat(257), undefined, 1],
	]) {
		await assert.rejects(f.desktop(sessionId, run, before, size), /INVALID_SESSION_PAGE/);
		assert.equal((await f.web(sessionId, run, before, size)).messages.length, 0);
		await assert.rejects(f.catalog.readAutomationRunPage(sessionId, run, before, size, {}), /INVALID_SESSION_PAGE/);
	}
});
test("active transcript needs a matching runtime generation", async (t) => {
	const f = await fixture(t);
	const { id, sessionId } = await f.add();
	for (const generation of [2, 3, 4]) {
		f.setLive({ target: { agentId: "a", sessionId, runtimeGeneration: generation }, value: [message("active")] });
		for (const read of [f.desktop, f.web]) assert.equal((await read(sessionId, id)).messages.length, generation === 3 ? 1 : 0);
	}
});
test("run retention removes only committed terminal segments and keeps live and retained references", async (t) => {
	const f = await fixture(t);
	await f.store.updateSettings({ historyLimit: 20 });
	const runs = [];
	for (let i = 0; i < 21; i++) runs.push(await f.add([message(String(i))]));
	const dir = join(f.root, "automation-history", (await readdir(join(f.root, "automation-history")))[0]);
	assert.equal((await readdir(dir)).length, 20);
	const active = await f.add();
	assert.equal(await f.store.deleteRuns([active.id, runs[1].id]), 1);
	assert.equal((await readdir(dir)).length, 19);
	await f.store.deleteTask(f.task.id);
	assert.equal((await f.desktop(runs[2].sessionId, runs[2].id)).messages.length, 1);
	await f.catalog.removeByProjectId("p");
	assert.equal((await f.web(runs[2].sessionId, runs[2].id)).messages.length, 0);
	assert.equal((await readdir(dir)).length, 19);
	await f.store.clearTerminalRuns();
	assert.equal((await readdir(dir)).length, 0);
	assert.equal(f.store.getRun(active.id).status, "running");
});
test("a failed durable write never removes a transcript", async (t) => {
	const f = await fixture(t);
	const { id } = await f.add([message("safe")]);
	const dir = join(f.root, "automation-history", (await readdir(join(f.root, "automation-history")))[0]);
	const backup = f.file + ".saved";
	await rename(f.file, backup);
	const { mkdir } = await import("node:fs/promises");
	await mkdir(f.file);
	await assert.rejects(f.store.deleteRuns([id]));
	assert.equal((await readdir(dir)).length, 1);
	await rm(f.file, { recursive: true });
	await rename(backup, f.file);
	await f.store.saveSchedulerCheckpoint(12345);
	assert.ok(f.store.getRun(id));
	assert.equal((await readdir(dir)).length, 1);
	const again = new AutomationStore(f.file);
	await again.load();
	assert.ok(again.getRun(id));
});

test("a corrupt sibling cannot block a scoped read and failed retirement is retried after restart", async (t) => {
	const f = await fixture(t);
	const first = await f.add([message("first")]);
	const second = await f.add([message("second")]);
	const dir = join(f.root, "automation-history", (await readdir(join(f.root, "automation-history")))[0]);
	const files = (await readdir(dir)).sort();
	const target = join(dir, files[0]);
	const original = await readFile(target);
	await writeFile(target, "{");
	assert.equal((await f.web(second.sessionId, second.id)).messages[0].text, "second");
	await f.store.deleteRuns([first.id]);
	assert.equal((await readdir(dir)).length, 2);
	await writeFile(target, original);
	const again = new AutomationStore(f.file);
	await again.load();
	assert.equal((await readdir(dir)).length, 1);
	assert.ok(again.getRun(second.id));
});
test("a missing session cannot be read, but surviving runs still own their data", async (t) => {
	const f = await fixture(t);
	const run = await f.add([message("saved")]);
	const dir = join(f.root, "automation-history", (await readdir(join(f.root, "automation-history")))[0]);
	assert.ok(await f.catalog.remove(run.sessionId));
	for (const read of [f.desktop, f.web]) {
		const page = await read(run.sessionId, run.id);
		assert.equal(page.messages.length, 0);
		assert.equal(page.unavailable, "automation-unavailable");
	}
	assert.equal((await readdir(dir)).length, 1);
	await f.store.deleteRuns([run.id]);
	assert.equal((await readdir(dir)).length, 0);
});

for (const op of ["delete", "clear", "trim"]) {
	test("an earlier checkpoint cannot publish a failed " + op, async (t) => {
		const real = loadTsCommonJs("src/main/persistence/durableJsonStore.ts");
		let remaining = Infinity;
		const { AutomationStore: FaultStore } = loadTsCommonJs("src/main/automation/AutomationStore.ts", {
			stubs: {
				"../persistence/durableJsonStore": {
					...real,
					writeDurableJsonFile: async (...args) => {
						if (--remaining === 0) throw Error("synthetic write failure");
						return real.writeDurableJsonFile(...args);
					},
				},
			},
		});
		const f = await fixture(t, FaultStore);
		const { id, sessionId } = await f.add([message("safe")]);
		if (op === "trim") for (let i = 0; i < 20; i++) await f.add([message(String(i))]);
		remaining = 2;
		const checkpoint = f.store.saveSchedulerCheckpoint(100);
		const removal = op === "trim" ? f.store.updateSettings({ historyLimit: 20 }) : op === "clear" ? f.store.clearTerminalRuns() : f.store.deleteRuns([id]);
		await Promise.all([checkpoint, assert.rejects(removal, /synthetic write failure/)]);
		for (const resave of [false, true]) {
			if (resave) await f.store.saveSchedulerCheckpoint(101);
			const again = new AutomationStore(f.file);
			await again.load();
			assert.ok(again.getRun(id));
			assert.equal((await f.desktop(sessionId, id)).messages[0]?.text, "safe");
		}
	});
}
test("parallel readers share one cold segment and release a failed read", async (t) => {
	const fs = await import("node:fs/promises");
	const root = await mkdtemp(join(tmpdir(), "pideck-cache-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	let reads = 0;
	const { readRunSlice, saveAutomationTurn } = loadTsCommonJs("src/main/automation/automationTranscript.ts", {
		stubs: {
			"node:fs/promises": {
				...fs,
				readFile: async (...args) => {
					if (++reads === 1) throw Error("cold failure");
					await new Promise((resolve) => setTimeout(resolve, 30));
					return fs.readFile(...args);
				},
			},
		},
	});
	const owner = { id: "r", queuedAt: 1, projectId: "p", taskId: "t" };
	await saveAutomationTurn(root, "s", owner, [message("one"), message("two", 1)]);
	const read = (before) => readRunSlice(root, "s", owner, before, 1);
	await assert.rejects(read(), /cold failure/);
	const [a, b] = await Promise.all([read(), read(1)]);
	assert.equal(a.messages[0].text, "two");
	assert.equal(b.messages[0].text, "one");
	await read();
	assert.equal(reads, 2);
});

for (const bulk of [false, true]) {
	test("failed read marker edits stay private across checkpoints and restart: " + bulk, async (t) => {
		const real = loadTsCommonJs("src/main/persistence/durableJsonStore.ts");
		const entered = Promise.withResolvers(),
			release = Promise.withResolvers();
		let fail = false;
		const { AutomationStore: FaultStore } = loadTsCommonJs("src/main/automation/AutomationStore.ts", {
			stubs: {
				"../persistence/durableJsonStore": {
					...real,
					writeDurableJsonFile: async (...args) => {
						if (fail) {
							fail = false;
							entered.resolve();
							await release.promise;
							throw Error("marker failure");
						}
						return real.writeDurableJsonFile(...args);
					},
				},
			},
		});
		const f = await fixture(t, FaultStore);
		const rows = [];
		for (let i = 0; i < (bulk ? 21 : 1); i++) rows.push(await f.add([message(String(i))]));
		if (bulk) assert.equal(await f.store.markRunsRead("all", true, "p", 1234), 21);
		const active = await f.add();
		const original = bulk ? 1234 : undefined;
		const revision = f.store.getSnapshot().revision;
		fail = true;
		const change = assert.rejects(f.store.markRunsRead(bulk ? "all" : [rows[0].id], !bulk, "p", 76543), /marker failure/);
		await entered.promise;
		const checkpoint = f.store.saveSchedulerCheckpoint(123);
		try {
			for (const { id } of rows) assert.equal(f.store.getRun(id).readAt, original);
		} finally {
			release.resolve();
		}
		await Promise.all([change, checkpoint]);
		assert.equal(f.store.getSnapshot().revision, revision);
		const again = new AutomationStore(f.file);
		await again.load();
		for (const { id } of rows) assert.equal(again.getRun(id).readAt, original);
		assert.equal(again.getRun(active.id).readAt, undefined);
		assert.equal(await f.store.markRunsRead("all", !bulk, "p", 76543), rows.length);
		assert.equal(f.store.getRun(active.id).readAt, undefined);
	});
}

test("unavailable automation storage never authorizes a transcript or publishes an empty store", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "automation-unavailable-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const store = new AutomationStore(join(dir, "automation.json"));
	assert.deepEqual(Array.from(store.transcriptRuns()), []);
	assert.throws(() => store.getSnapshot(), /unavailable/i);
	const { AutomationTranscriptReader } = loadTsCommonJs("src/main/automation/automationTranscript.ts");
	const reader = new AutomationTranscriptReader(
		dir,
		(id) => ({ id, projectId: "p", automationRun: { taskId: "t", projectId: "p" } }),
		() => store.transcriptRuns(),
	);
	const result = await reader.readAutomationRunPage("s", "run", undefined, 10, { getRuntimeMessages: () => assert.fail("no live fallback without an owner") });
	assert.equal(result.unavailable, "automation-unavailable");
	assert.equal((await reader.readAutomationTurns("s")).length, 0);
});

test("both clients query the executing generation, never a manual binding on the owner", async (t) => {
	const f = await fixture(t);
	const { sessionId, id } = await f.add();
	const exec = f.catalog.openAutomationExecution(sessionId, id, {});
	assert.throws(() => f.catalog.openAutomationExecution(sessionId, id, {}), /busy/);
	for (const read of [f.desktop, f.web]) {
		f.setLive({ target: { sessionId, agentId: "a", runtimeGeneration: 3 }, value: [message("private")] });
		assert.equal((await read(sessionId, id)).messages.length, 0);
		f.setLive({ target: { sessionId: exec, agentId: "a", runtimeGeneration: 3 }, value: [message("scheduled")] });
		assert.equal((await read(sessionId, id)).messages[0].text, "scheduled");
	}
	f.catalog.closeAutomationExecution(exec);
	assert.equal(f.catalog.get(exec), undefined);
});

test("successful publication survives temp cleanup failure without accepting overwrite", async () => {
	const fs = await import("node:fs/promises");
	const folder = await fs.mkdtemp((await import("node:path")).join((await import("node:os")).tmpdir(), "turn-cleanup-"));
	const { saveAutomationTurn, readAutomationTurns } = loadTsCommonJs("src/main/automation/automationTranscript.ts", {
		stubs: {
			"node:fs/promises": {
				...fs,
				unlink: async () => {
					throw new Error("busy temp");
				},
			},
		},
	});
	const owner = { id: "run", taskId: "task", projectId: "project", queuedAt: 42 };
	try {
		await saveAutomationTurn(folder, "s", owner, [{ role: "user", text: "first" }]);
		await assert.rejects(saveAutomationTurn(folder, "s", owner, [{ role: "user", text: "other" }]), { code: "EEXIST" });
		assert.equal((await readAutomationTurns(folder, "s"))[0].text, "first");
	} finally {
		await fs.rm(folder, { recursive: true, force: true });
	}
});
