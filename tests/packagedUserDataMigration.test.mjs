import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness() {
	const calls = [];
	const result = { kind: "failed", reason: "locked", userDataPath: "C:/AppData/pi-desktop" };
	const { migratePackagedUserData } = loadTsCommonJs("src/main/projects/packagedUserDataMigration.ts", {
		stubs: {
			"./userDataNameMigration": {
				runUserDataNameMigration(input) {
					calls.push(input);
					return result;
				},
			},
		},
	});
	return { migratePackagedUserData, calls, result };
}

for (const overrides of [{ portableOrExplicit: true }, { explicitDir: "D:/test-profile" }, { isPackaged: false }]) {
	test(`packaged migration leaves isolated data roots untouched: ${JSON.stringify(overrides)}`, () => {
		const { migratePackagedUserData, calls } = harness();
		const result = migratePackagedUserData({ appDataDir: "C:/AppData", homeDir: "C:/Users/test", isPackaged: true, ...overrides });
		assert.equal(result, null);
		assert.equal(calls.length, 0);
	});
}

test("installed package keeps migration failure fallback", () => {
	const { migratePackagedUserData, calls, result } = harness();
	const input = { appDataDir: "C:/AppData", homeDir: "C:/Users/test", isPackaged: true };
	assert.equal(migratePackagedUserData(input), result);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].appDataDir, input.appDataDir);
});

test("portable startup keeps its own data root across repeated starts without changing installed data", async (testContext) => {
	const root = mkdtempSync(join(tmpdir(), "pideck-portable-startup-"));
	testContext.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
	const appDataDir = join(root, "AppData");
	const portableExeDir = join(root, "portable");
	const { migratePackagedUserData } = loadTsCommonJs("src/main/projects/packagedUserDataMigration.ts");
	const { resolveAppUserDataDir, resolvePackagedUserDataDir } = loadTsCommonJs("src/main/portableUserData.ts");
	const installedRoots = [join(appDataDir, "PiDeck"), join(appDataDir, "pi-desktop")];
	const portableDataDir = join(portableExeDir, "data");
	for (const dataDir of [...installedRoots, portableDataDir]) {
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ dataDir }));
	}
	for (const channel of ["stable", "dev"]) {
		for (let iteration = 0; iteration < 2; iteration += 1) {
			const migration = migratePackagedUserData({ appDataDir, homeDir: root, isPackaged: true, portableOrExplicit: true });
			const fallbackSharedDir = migration?.userDataPath ?? resolvePackagedUserDataDir({ appData: appDataDir, platform: "win32", env: { PORTABLE_EXECUTABLE_DIR: portableExeDir } });
			assert.equal(resolveAppUserDataDir({ isPackaged: true, unpackagedDevDir: "unused", channel, devDataMode: null, channelDevDataDir: "unused", fallbackSharedDir }), portableDataDir);
		}
	}
	for (const dataDir of [...installedRoots, portableDataDir]) {
		assert.equal(readFileSync(join(dataDir, "settings.json"), "utf8"), JSON.stringify({ dataDir }));
	}
});
