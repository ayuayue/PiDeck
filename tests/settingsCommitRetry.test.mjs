import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mkdtempSync } from "./helpers/tempDir.mjs";

async function setup(extraStubs = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-settings-retry-"));
	const file = join(dir, "settings.json");
	writeFileSync(file, JSON.stringify({ installationType: "installed", chatContentWidthPct: 80, cuaEnabled: true, closeToTray: true }));
	const handlers = new Map();
	const errors = [];
	const stubs = {
		electron: { app: { getPath: () => dir, isPackaged: false }, ipcMain: { on() {}, handle: (key, fn) => handlers.set(key, fn) }, Menu: { setApplicationMenu() {} } },
		"../logging/sharedLogger": { getAppLogger: () => ({ error: (...args) => errors.push(args), info() {}, warn() {} }) },
		"../appWindowLogo": {},
		"../appTaskbarIdentity": {},
		"../git/gitExecutable": { setConfiguredGitPath() {} },
		...extraStubs,
	};
	const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", { stubs });
	const store = new SettingsStore();
	await store.load();
	await store.flushPendingSave();
	return { file, store, handlers, stubs, errors };
}

function registerSettingsIpc({ store, stubs, handlers }, applySettings) {
	const { registerSystemStack } = loadTsCommonJs("src/main/startup/ipcStacks/systemStack.ts", { stubs });
	registerSystemStack({ settingsStore: store, getMainWindow: () => null, getPetSystem: () => null, syncSelectionToolShortcut() {}, getCuaService: () => ({ applySettings }) });
	const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
	return (patch) => handlers.get(ipcChannels.settingsUpdate)(null, patch);
}

test("settings IPC keeps the committed CUA state on write failure and applies the same-value retry once", async () => {
	const fixture = await setup();
	const { file, store } = fixture;
	const applied = [];
	const update = registerSettingsIpc(fixture, (settings) => applied.push(settings.cuaEnabled));
	const disk = () => JSON.parse(readFileSync(file, "utf8"));
	mkdirSync(file + ".tmp");
	const toggle = update({ cuaEnabled: false });
	const other = update({ closeToTray: false });
	const pendingValue = store.get().cuaEnabled;
	const results = await Promise.allSettled([toggle, other, store.flushPendingSave()]);
	assert.deepEqual(
		results.map((r) => r.status),
		["rejected", "rejected", "rejected"],
	);
	assert.equal(pendingValue, true);
	assert.equal(results[0].reason, results[1].reason);
	assert.equal(results[0].reason, results[2].reason);
	assert.equal(store.get().cuaEnabled, true);
	assert.equal(disk().cuaEnabled, true);
	assert.deepEqual(applied, []);
	rmdirSync(file + ".tmp");
	await store.flushPendingSave();
	assert.equal(disk().cuaEnabled, true);
	await update({ cuaEnabled: false });
	assert.equal(store.get().cuaEnabled, false);
	assert.equal(disk().cuaEnabled, false);
	assert.equal(disk().closeToTray, true);
	assert.deepEqual(applied, [false]);
});

test("quit flush reports the write failure and continues with the remaining cleanup", async () => {
	const { file, store, stubs, errors } = await setup();
	const { QuitCleanupRegistry } = loadTsCommonJs("src/main/lifecycle/QuitCleanupRegistry.ts", { stubs });
	const registry = new QuitCleanupRegistry();
	let cleaned = false;
	registry.register("settings-flush", () => store.flushPendingSave());
	registry.register("later", () => {
		cleaned = true;
	});
	mkdirSync(file + ".tmp");
	const update = store.update({ cuaEnabled: false });
	const result = await Promise.allSettled([update, registry.runAll()]);
	assert.deepEqual(
		result.map((r) => r.status),
		["rejected", "fulfilled"],
	);
	assert.equal(cleaned, true);
	assert.equal(errors[0][1], "cleanup failed: settings-flush");
	assert.equal(JSON.parse(readFileSync(file, "utf8")).cuaEnabled, true);
});

test("a batch queued during a failed write only commits its own patch", async () => {
	const started = Promise.withResolvers();
	const resume = Promise.withResolvers();
	let pause = false;
	const { file, store } = await setup({
		"node:fs/promises": {
			...fs,
			async writeFile(...args) {
				if (pause) {
					pause = false;
					started.resolve();
					await resume.promise;
					try {
						await fs.writeFile(...args);
					} finally {
						rmdirSync(args[0]);
					}
					return;
				}
				return fs.writeFile(...args);
			},
		},
	});
	mkdirSync(file + ".tmp");
	pause = true;
	const first = Promise.allSettled([store.update({ cuaEnabled: false }), store.flushPendingSave()]);
	await started.promise;
	const second = Promise.all([store.update({ closeToTray: false }), store.flushPendingSave()]);
	resume.resolve();
	assert.deepEqual(
		(await first).map((r) => r.status),
		["rejected", "rejected"],
	);
	const [saved] = await second;
	assert.equal(saved.cuaEnabled, true);
	assert.equal(saved.closeToTray, false);
	const disk = JSON.parse(readFileSync(file, "utf8"));
	assert.equal(disk.cuaEnabled, true);
	assert.equal(disk.closeToTray, false);
});

test("coalesced toggles apply once and a later commit waits for the first runtime transition", async () => {
	const fixture = await setup();
	const entered = Promise.withResolvers();
	const resume = Promise.withResolvers();
	const applied = [];
	const update = registerSettingsIpc(fixture, async ({ cuaEnabled }) => {
		if (!cuaEnabled) {
			entered.resolve();
			await resume.promise;
		}
		applied.push(cuaEnabled);
	});
	const first = Promise.all([update({ cuaEnabled: false }), update({ cuaEnabled: false }), fixture.store.flushPendingSave()]);
	await entered.promise;
	const next = update({ cuaEnabled: true });
	await fixture.store.flushPendingSave();
	assert.deepEqual(applied, []);
	resume.resolve();
	await Promise.all([first, next]);
	assert.deepEqual(applied, [false, true]);
	assert.equal(fixture.store.get().cuaEnabled, true);
});

test("backup creation and pre-restore abort on a failed settings flush, then read the committed snapshot after recovery", async () => {
	const { file, store, handlers, stubs } = await setup();
	const { registerBackupIpc } = loadTsCommonJs("src/main/ipc/backupIpc.ts", { stubs });
	const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
	const copies = [];
	const copy = () => {
		copies.push(JSON.parse(readFileSync(file, "utf8")).cuaEnabled);
		return { ok: true };
	};
	registerBackupIpc({ configBackupManager: { create: copy, restore: copy }, appLogger: { info() {} }, flushSettings: () => store.flushPendingSave() });
	const create = () => handlers.get(ipcChannels.configBackupCreate)(null);
	const restore = () => handlers.get(ipcChannels.configBackupRestore)(null, "backup-1.json");
	mkdirSync(file + ".tmp");
	const failed = await Promise.allSettled([store.update({ cuaEnabled: false }), create(), restore()]);
	assert.deepEqual(
		failed.map((r) => r.status),
		["rejected", "rejected", "rejected"],
	);
	assert.deepEqual(copies, []);
	rmdirSync(file + ".tmp");
	await create();
	assert.deepEqual(copies, [true]);
});
