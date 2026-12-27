import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { createDefaultAppSettings } = loadTsCommonJs("src/shared/types/settings.ts");

function makeStore(t) {
	const root = mkdtempSync(join(tmpdir(), "pideck-skill-sediment-settings-"));
	const userData = join(root, "userData");
	const home = join(root, "home");
	mkdirSync(userData);
	mkdirSync(home);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", {
		stubs: {
			electron: {
				app: { getPath: (key) => (key === "userData" ? userData : home) },
				BrowserWindow: class {},
				Menu: { setApplicationMenu: () => undefined },
			},
			"../logging/sharedLogger": { getAppLogger: () => undefined },
			"../git/gitExecutable": { setConfiguredGitPath: () => undefined },
		},
	});
	return { SettingsStore, filePath: join(userData, "settings.json") };
}

test("skillSediment defaults are conservative and disabled", async (t) => {
	assert.deepEqual(JSON.parse(JSON.stringify(createDefaultAppSettings().skillSediment)), {
		autoProposeEnabled: false,
		minToolCalls: 8,
		model: null,
	});
	const { SettingsStore } = makeStore(t);
	const store = new SettingsStore();
	assert.equal(store.get().skillSediment.autoProposeEnabled, false);
	await store.load();
	assert.deepEqual(JSON.parse(JSON.stringify(store.get().skillSediment)), {
		autoProposeEnabled: false,
		minToolCalls: 8,
		model: null,
	});
});

test("skillSediment persists valid updates and clamps/sanitizes invalid inputs", async (t) => {
	const { SettingsStore, filePath } = makeStore(t);
	writeFileSync(
		filePath,
		JSON.stringify({
			installationType: "installed",
			skillSediment: { autoProposeEnabled: "yes", minToolCalls: 999, model: { provider: " bad ", modelId: "m1" } },
		}),
	);
	const store = new SettingsStore();
	await store.load();
	assert.deepEqual(JSON.parse(JSON.stringify(store.get().skillSediment)), {
		autoProposeEnabled: false,
		minToolCalls: 50,
		model: null,
	});

	await store.update({
		skillSediment: { autoProposeEnabled: true, minToolCalls: 1, model: { provider: "anthropic", modelId: "claude-sonnet-4" } },
	});
	assert.deepEqual(JSON.parse(JSON.stringify(store.get().skillSediment)), {
		autoProposeEnabled: true,
		minToolCalls: 3,
		model: { provider: "anthropic", modelId: "claude-sonnet-4" },
	});

	// Non-object patch is ignored without clobbering existing config.
	await store.update({ skillSediment: "invalid" });
	assert.equal(store.get().skillSediment.autoProposeEnabled, true);
	assert.equal(JSON.parse(readFileSync(filePath, "utf8")).skillSediment.minToolCalls, 3);
});
