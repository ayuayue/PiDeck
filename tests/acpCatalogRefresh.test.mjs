import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const nativeProject = { id: "local", path: "/work/repo", environment: "native" };
const tool = { id: "native-tool", enabled: true };
const settings = { acpEnabled: true, acpShowDiscoveredSessions: true, acpTools: [tool] };
const session = { namespace: "codex", toolId: tool.id, sessionId: "thread-id", cwd: nativeProject.path };
const namespaces = new Map([[tool.id, "codex"]]);

function setup(overrides = {}) {
	const timers = [];
	const events = [];
	const state = { project: { ...nativeProject }, settings: { ...settings }, scans: 0, merges: 0, changed: true };
	const { createAcpCatalogRefresh } = loadTsCommonJs("src/main/sessions/catalog/catalogAcpRefresh.ts", {
		globals: {
			setTimeout(callback, delay) {
				const timer = { callback, delay, canceled: false, unref() {} };
				timers.push(timer);
				return timer;
			},
			clearTimeout(timer) {
				timer.canceled = true;
			},
		},
	});
	const deps = {
		projectStore: { get: () => state.project },
		settingsStore: { get: () => state.settings },
		acpAgentManager: {
			async discoverSessions(cwd, onBatch) {
				state.scans += 1;
				assert.equal(cwd, nativeProject.path);
				await onBatch([session], namespaces);
			},
		},
		sessionCatalog: {
			async mergeDiscoveredAcpSessions(projectId, sessions, tools, isCurrent) {
				state.merges += 1;
				assert.equal(projectId, nativeProject.id);
				assert.equal(sessions[0].sessionId, session.sessionId);
				assert.equal(tools.get(tool.id), "codex");
				assert.equal(isCurrent(), true);
				return state.changed;
			},
		},
		notifyCatalogRefreshed: (ids) => events.push(...ids),
		appLogger: { warn() {} },
		...overrides,
	};
	const schedule = createAcpCatalogRefresh(deps);
	return { timers, events, state, deps, schedule };
}

async function flush() {
	await new Promise((resolve) => setImmediate(resolve));
}

test("startup prewarm discovers and broadcasts native history without waiting for Pi scan or a catalog IPC request", async () => {
	const f = setup();
	const startupTimers = [];
	let piScheduled = false;
	const { startPrewarm } = loadTsCommonJs("src/main/startup/sessionCatalogPrewarm.ts", {
		stubs: {
			"../ipc/sessionIpc": {
				scheduleCatalogBackgroundScan() {
					piScheduled = true;
				},
			},
		},
		globals: {
			setTimeout(callback, delay) {
				startupTimers.push({ callback, delay });
				return { unref() {} };
			},
		},
	});
	startPrewarm({
		...f.deps,
		projectStore: { list: () => [nativeProject] },
		scheduleAcpCatalogRefresh: f.schedule,
		getExtensionManager: () => ({ warmPiVersionProbe() {}, list: async () => [] }),
	});
	startupTimers.shift().callback();
	startupTimers.shift().callback();
	assert.equal(piScheduled, true);
	assert.equal(f.state.scans, 0, "prewarm schedules discovery off the main callback");
	f.timers.shift().callback();
	await flush();
	assert.equal(f.state.scans, 1);
	assert.equal(f.state.merges, 1);
	assert.deepEqual(f.events, [nativeProject.id]);
});

test("prewarm and catalog triggers coalesce and unchanged scans do not broadcast", async () => {
	const f = setup();
	f.state.changed = false;
	f.schedule(nativeProject.id);
	f.schedule(nativeProject.id);
	assert.equal(f.timers.length, 1);
	f.timers.shift().callback();
	await flush();
	assert.equal(f.state.scans, 1);
	assert.deepEqual(f.events, []);
	assert.ok(f.timers.length <= 1, "a concurrent request can only queue one cooldown refresh");
});

test("background discovery skips disabled, SSH and WSL projects, including incomplete WSL identity", () => {
	for (const project of [
		{ ...nativeProject, environment: "wsl" },
		{ ...nativeProject, locator: { kind: "ssh", hostId: "remote", remotePath: "/repo" } },
	]) {
		const f = setup();
		f.state.project = project;
		f.schedule(project.id);
		assert.equal(f.timers.length, 0);
	}
	for (const changedSettings of [
		{ ...settings, acpEnabled: false },
		{ ...settings, acpShowDiscoveredSessions: false },
		{ acpEnabled: true, acpTools: [tool] },
		{ ...settings, acpTools: [{ ...tool, enabled: false }] },
	]) {
		const f = setup();
		f.state.settings = changedSettings;
		f.schedule(nativeProject.id);
		assert.equal(f.timers.length, 0);
	}
});

test("a project or settings change during discovery prevents stale native histories from being merged", async () => {
	for (const change of [
		(state) => {
			state.project = { ...nativeProject, path: "/another/repo" };
		},
		(state) => {
			state.settings = { ...settings, acpEnabled: false };
		},
	]) {
		const f = setup();
		f.deps.acpAgentManager.discoverSessions = async (_cwd, onBatch) => {
			change(f.state);
			await onBatch([session], namespaces);
		};
		f.schedule(nativeProject.id);
		f.timers.shift().callback();
		await flush();
		assert.equal(f.state.merges, 0);
		assert.deepEqual(f.events, []);
	}
});

test("unchanged ACP discovery rounds back off, while changed catalogs reset the cooldown", async () => {
	const f = setup();
	f.state.changed = false;
	f.schedule(nativeProject.id);
	assert.equal(f.timers[0].delay, 0, "first startup discovery should not wait");
	f.timers.shift().callback();
	await flush();

	const expectedDelays = [120_000, 240_000, 480_000, 600_000, 600_000, 600_000];
	for (const delay of expectedDelays) {
		f.schedule(nativeProject.id);
		const timer = f.timers.filter((entry) => !entry.canceled).at(-1);
		assert.ok(timer.delay <= delay && timer.delay >= delay - 100, `expected ~${delay}ms cooldown, got ${timer.delay}`);
		timer.callback();
		await flush();
	}
	assert.equal(f.state.scans, expectedDelays.length + 1);
	assert.deepEqual(f.events, []);

	f.state.changed = true;
	f.schedule(nativeProject.id);
	f.timers.shift().callback();
	await flush();
	f.schedule(nativeProject.id);
	assert.ok(f.timers.filter((entry) => !entry.canceled).at(-1).delay >= 59_900, "a changed catalog resets the next scan to base cooldown");
});

test("changing enabled ACP tools cancels an existing backoff and schedules discovery immediately", async () => {
	const f = setup();
	f.state.changed = false;
	f.schedule(nativeProject.id);
	f.timers.shift().callback();
	await flush();
	f.schedule(nativeProject.id);
	assert.ok(f.timers.filter((entry) => !entry.canceled).at(-1).delay >= 119_900);
	const staleTimer = f.timers.at(-1);
	f.state.settings = { ...settings, acpTools: [...settings.acpTools, { id: "second-tool", enabled: true }] };
	f.schedule(nativeProject.id);
	assert.equal(staleTimer.canceled, true, "the stale backoff timer is canceled");
	assert.equal(f.timers.at(-1).delay, 0);
});
