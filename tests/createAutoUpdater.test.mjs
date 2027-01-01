/**
 * createAutoUpdater 辅助函数与兜底逻辑单元测试。
 * 验证 Windows 便携版及缺失 app-update.yml 场景下的自动配置生成与差量下载策略。
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { AppUpdater } from "electron-updater/out/AppUpdater.js";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const fakeApp = {
	isPackaged: true,
	getAppPath: () => "C:\\mock\\app",
	getPath: (name) => {
		if (name === "userData") return "C:\\mock\\userData";
		return "C:\\mock";
	},
};

const { DEFAULT_UPDATER_CACHE_DIR_NAME, FALLBACK_APP_UPDATE_CONFIG_FILENAME, generateFallbackAppUpdateConfigYaml, resolveDefaultAppUpdateConfigPath, ensureAppUpdateConfig, shouldDisableDifferentialDownload } = loadTsCommonJs("src/main/update/createAutoUpdater.ts", {
	stubs: {
		electron: { app: fakeApp },
	},
});

test("generateFallbackAppUpdateConfigYaml 生成合法的 GitHub provider 配置", () => {
	const yaml = generateFallbackAppUpdateConfigYaml();
	assert.match(yaml, /provider:\s*github/);
	assert.match(yaml, /owner:\s*ayuayue/);
	assert.match(yaml, /repo:\s*PiDeck/);
	assert.match(yaml, /updaterCacheDirName:\s*pideck-updater/);

	const customYaml = generateFallbackAppUpdateConfigYaml({
		owner: "test-owner",
		repo: "test-repo",
		updaterCacheDirName: "custom-updater",
	});
	assert.match(customYaml, /owner:\s*test-owner/);
	assert.match(customYaml, /repo:\s*test-repo/);
	assert.match(customYaml, /updaterCacheDirName:\s*custom-updater/);
});

test("resolveDefaultAppUpdateConfigPath 区分打包态与开发态路径", () => {
	const packagedPath = resolveDefaultAppUpdateConfigPath(true, "C:\\mock\\resources", "C:\\mock\\app");
	assert.equal(packagedPath, join("C:\\mock\\resources", "app-update.yml"));

	const devPath = resolveDefaultAppUpdateConfigPath(false, "C:\\mock\\resources", "C:\\mock\\app");
	assert.equal(devPath, join("C:\\mock\\app", "dev-app-update.yml"));
});

test("ensureAppUpdateConfig: 当默认配置已存在时返回 null，不重复生成", () => {
	let written = false;
	const result = ensureAppUpdateConfig({
		isPackaged: true,
		resourcesPath: "C:\\mock\\resources",
		appPath: "C:\\mock\\app",
		userDataPath: "C:\\mock\\userData",
		existsSync: (path) => path.endsWith("app-update.yml"),
		mkdirSync: () => {},
		writeFileSync: () => {
			written = true;
		},
	});
	assert.equal(result, null);
	assert.equal(written, false);
});

test("ensureAppUpdateConfig: 当默认配置缺失（如便携版）时在 userData 写入兜底配置并返回路径", () => {
	const writtenFiles = new Map();
	const result = ensureAppUpdateConfig({
		isPackaged: true,
		resourcesPath: "C:\\mock\\resources",
		appPath: "C:\\mock\\app",
		userDataPath: "C:\\mock\\userData",
		existsSync: () => false,
		mkdirSync: () => {},
		writeFileSync: (path, content) => {
			writtenFiles.set(path, content);
		},
	});

	const expectedFallbackPath = join("C:\\mock\\userData", FALLBACK_APP_UPDATE_CONFIG_FILENAME);
	assert.equal(result, expectedFallbackPath);
	assert.equal(writtenFiles.has(expectedFallbackPath), true);
	const content = writtenFiles.get(expectedFallbackPath);
	assert.match(content, /provider:\s*github/);
	assert.match(content, /updaterCacheDirName:\s*pideck-updater/);
});

test("shouldDisableDifferentialDownload: 便携版、缺失默认配置或 E2E 环境下必须禁用差量下载", () => {
	// 便携版
	assert.equal(shouldDisableDifferentialDownload({ isPortable: true, hasDefaultConfig: true }), true);
	// 缺失默认配置
	assert.equal(shouldDisableDifferentialDownload({ isPortable: false, hasDefaultConfig: false }), true);
	// E2E
	assert.equal(shouldDisableDifferentialDownload({ isE2E: true }), true);
	// 普通完整安装版
	assert.equal(shouldDisableDifferentialDownload({ isPortable: false, hasDefaultConfig: true, isE2E: false }), false);
});

function createUpdaterFixture(version, { autoDownload = true, minimumSystemVersion } = {}) {
	const realUpdater = new AppUpdater(null, { version: "0.9.8", isPackaged: true });
	let downloads = 0;
	const events = [];
	const feeds = [];
	realUpdater.setFeedURL = (options) => feeds.push(options);
	realUpdater.getUpdateInfoAndProvider = async () => ({ info: { version, files: [], minimumSystemVersion }, provider: {} });
	realUpdater.downloadUpdate = async () => {
		downloads += 1;
		return [];
	};
	const { createRealAutoUpdater } = loadTsCommonJs("src/main/update/createAutoUpdater.ts", {
		stubs: {
			electron: { app: fakeApp },
			"electron-updater": { autoUpdater: realUpdater },
			"node:fs": { existsSync: () => true },
		},
		globals: { process: { resourcesPath: "C:\\mock\\resources", env: {}, platform: "win32" } },
	});
	const updater = createRealAutoUpdater({ isAutoDownloadEnabled: () => autoDownload });
	updater.onEvents({
		onUpdateAvailable: (value) => events.push(`available:${value}`),
		onUpdateNotAvailable: () => events.push("not-available"),
	});
	return { updater, events, feeds, downloads: () => downloads };
}

test("pinned feeds only apply to one check, including after a mirror switch", async () => {
	const { updater, feeds } = createUpdaterFixture("0.9.9");
	const pinned = "https://github.com/ayuayue/PiDeck/releases/download/v0.9.9/";
	const mirror = "https://atomgit.com/ayuayue/PiDeck/releases/download/latest";
	await updater.checkForUpdates(pinned);
	await updater.checkForUpdates();
	updater.setFeedUrl(mirror);
	await updater.checkForUpdates(pinned);
	await updater.checkForUpdates();
	assert.deepEqual(
		feeds.map(({ provider, url }) => url ?? provider),
		[pinned, "github", mirror, pinned, mirror],
	);
});

for (const autoDownload of [true, false]) {
	for (const version of ["0.9.9", "1.0.0", "1.1.0-beta.1", "2.0.0", "2.0.1", "3.0.0", "2.0.0-beta.1"]) {
		test(`createRealAutoUpdater: ${version}, autoDownload=${autoDownload} respects the Electron version boundary`, async () => {
			const fixture = createUpdaterFixture(version, { autoDownload });
			await fixture.updater.checkForUpdates();
			const compatible = version === "0.9.9";
			assert.deepEqual(fixture.events, compatible ? [`available:${version}`] : ["not-available"]);
			assert.equal(fixture.downloads(), compatible && autoDownload ? 1 : 0);
		});
	}
}

test("createRealAutoUpdater preserves the minimum OS version check for Electron updates", async () => {
	const fixture = createUpdaterFixture("0.9.9", { minimumSystemVersion: "9999.0.0" });
	await fixture.updater.checkForUpdates();
	assert.deepEqual(fixture.events, ["not-available"]);
	assert.equal(fixture.downloads(), 0);
});
