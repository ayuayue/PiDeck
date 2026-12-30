import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const envKey = "PI_CODING_AGENT_DIR";

function setup(t, envPath) {
	// Windows 下 TEMP 可能是 8.3 短路径（ADMINI~1），与生产侧 native realpath 长路径对齐后再比较。
	const home = realpathSync.native(mkdtempSync(join(os.tmpdir(), "pideck-pi-agent-dir-")));
	const defaultDir = join(home, ".pi", "agent");
	const customDir = join(home, "custom Pi profile");
	const previous = process.env[envKey];
	t.after(() => {
		if (previous === undefined) delete process.env[envKey];
		else process.env[envKey] = previous;
		rmSync(home, { recursive: true, force: true });
	});
	if (envPath === undefined) delete process.env[envKey];
	else process.env[envKey] = envPath(customDir);

	for (const [dir, provider] of [
		[defaultDir, "default-provider"],
		[customDir, "custom-provider"],
	]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultProvider: provider }), "utf8");
		writeFileSync(join(dir, "models.json"), JSON.stringify({ providers: { [provider]: {} } }), "utf8");
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ [provider]: { type: "api_key", key: "fixture" } }), "utf8");
	}

	const load = (file, stubs = {}) =>
		loadTsCommonJs(file, {
			stubs: {
				"node:os": { ...os, homedir: () => home },
				electron: { app: { getPath: () => home }, net: {}, session: {} },
				...stubs,
			},
		});
	const { ConfigManager } = load("src/main/config/ConfigManager.ts");
	return { ConfigManager, home, defaultDir, customDir, load };
}

test("本机配置从 PI_CODING_AGENT_DIR 读取，保存也写回该目录", async (t) => {
	const { ConfigManager, customDir, defaultDir } = setup(t, (dir) => dir);
	const manager = new ConfigManager();

	assert.equal(manager.getConfigDir(), customDir);
	assert.equal((await manager.getSettingsConfig()).parsed.defaultProvider, "custom-provider");
	assert.deepEqual(Object.keys((await manager.getModelsConfig()).parsed.providers), ["custom-provider"]);
	assert.deepEqual(Object.keys((await manager.getAuthConfig()).parsed), ["custom-provider"]);
	assert.equal((await manager.saveSettingsConfig({ defaultProvider: "updated" })).valid, true);
	assert.equal(JSON.parse(readFileSync(join(customDir, "settings.json"), "utf8")).defaultProvider, "updated");
	assert.equal(JSON.parse(readFileSync(join(defaultDir, "settings.json"), "utf8")).defaultProvider, "default-provider");
});

test("切回本机时恢复自定义目录，WSL 使用发行版自己的目录", (t) => {
	const { ConfigManager, home, customDir } = setup(t, () => "~/custom Pi profile");
	const manager = new ConfigManager();
	const windowsHome = join(home, "wsl-home");

	assert.equal(manager.getConfigDir(), customDir);
	manager.configureWsl({ windowsHome });
	assert.equal(manager.getConfigDir(), join(windowsHome, ".pi", "agent"));
	assert.equal(manager.getLocalConfigDir(), customDir);
	manager.configureWsl(null);
	assert.equal(manager.getConfigDir(), customDir);
});

test("未设置环境变量时读取默认目录", async (t) => {
	const { ConfigManager, defaultDir } = setup(t);
	const manager = new ConfigManager();
	assert.equal(manager.getConfigDir(), defaultDir);
	assert.equal((await manager.getSettingsConfig()).parsed.defaultProvider, "default-provider");
});

test("本机 pi 子进程收到绝对配置路径，切换项目不会改变相对路径指向", (t) => {
	const { ConfigManager, customDir, load } = setup(t, (dir) => relative(process.cwd(), dir));
	const { createPiProcessEnv } = load("src/main/pi/piLocator/piLaunchEnv.ts");

	assert.equal(new ConfigManager().getConfigDir(), customDir);
	assert.equal(createPiProcessEnv(undefined, undefined, undefined, () => [])[envKey], customDir);
});

test("桌面的思考显示偏好读取自定义 settings.json", (t) => {
	const { customDir, defaultDir, load } = setup(t, (dir) => dir);
	writeFileSync(join(defaultDir, "settings.json"), '{"hideThinkingBlock":false}', "utf8");
	writeFileSync(join(customDir, "settings.json"), '{"hideThinkingBlock":true}', "utf8");
	const { SettingsStore } = load("src/main/settings/SettingsStore.ts");

	assert.equal(new SettingsStore().get().showThinking, false);
});

test("本机资源列表和 settings 显式路径使用自定义目录", async (t) => {
	const { customDir, home, load } = setup(t, (dir) => dir);
	const promptsDir = join(customDir, "prompts");
	const externalPrompt = join(customDir, "external.md");
	mkdirSync(promptsDir);
	writeFileSync(join(promptsDir, "review.md"), "Review the code.", "utf8");
	writeFileSync(externalPrompt, "Summarize the code.", "utf8");
	writeFileSync(join(customDir, "settings.json"), JSON.stringify({ prompts: ["./external.md"] }), "utf8");

	const { discoverPrompts } = load("src/main/resourceDiscovery.ts");
	const { PromptManager } = load("src/main/prompts/PromptManager.ts");
	const { SkillManager } = load("src/main/skills/SkillManager.ts");

	assert.equal((await new PromptManager().list()).templates[0]?.name, "review");
	const locations = new SkillManager().getLocations();
	assert.equal(locations.find(({ id }) => id === "pi-global")?.path, join(customDir, "skills"));
	assert.equal(locations.find(({ id }) => id === "agents-global")?.path, join(home, ".agents", "skills"));
	assert.deepEqual(
		Array.from(await discoverPrompts({ includeProjectResources: false }), ({ path }) => path),
		[externalPrompt],
	);
});

test("本机技能导入允许用户主目录以外的显式 Pi 配置目录", async (t) => {
	const { customDir, home, load } = setup(t, (dir) => dir);
	const separateHome = join(home, "home");
	const skills = join(customDir, "skills");
	mkdirSync(separateHome);
	mkdirSync(skills);
	const { SkillManager } = load("src/main/skills/SkillManager.ts", {
		"node:os": { ...os, homedir: () => separateHome },
	});

	assert.equal(await new SkillManager().resolveImportLocationPath("pi-global"), realpathSync(skills));
});
