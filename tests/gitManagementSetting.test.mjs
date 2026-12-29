import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { GitBranch } from "lucide-react";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { previewApiSource } from "./helpers/previewApiSources.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { settingsModalSource } from "./helpers/settingsModalSources.mjs";

const app = [rendererAppSource, readFileSync("src/renderer/src/components/workspace/DrawerSurface.tsx", "utf8"), readFileSync("src/renderer/src/hooks/useWorkspacePanels.ts", "utf8")].join("\n");
const appParts = readFileSync("src/renderer/src/components/session/SurfaceComponents.tsx", "utf8");
const settingsModal = settingsModalSource;
const commonTab = readFileSync("src/renderer/src/components/app/settings/CommonTab.tsx", "utf8");
const gitTab = readFileSync("src/renderer/src/components/app/settings/GitTab.tsx", "utf8");
const settingsStore = readFileSync("src/main/settings/SettingsStore.ts", "utf8");
const sharedTypes = [readFileSync("src/shared/types.ts", "utf8"), readFileSync("src/shared/types/settings.ts", "utf8")].join("\n");
const previewApi = previewApiSource;
const i18n = [readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8"), readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8")].join("\n");
const { buildRightSidebarTabs, buildRightSidebarLauncherItems } = loadTsCommonJs("src/renderer/src/components/workspace/rightSidebarTabAssembly.tsx", {
	stubs: { "../../i18n": { t: (key) => key }, "./SideChatSplitPane": {}, "../motion/animated-badge": {} },
});

describe("optional Git management entry", () => {
	test("persists an upgrade-safe enabled-by-default setting", () => {
		assert.match(sharedTypes, /enableGitManagement:\s*boolean/);
		assert.match(settingsStore, /enableGitManagement:\s*true/);
		assert.match(previewApi, /enableGitManagement:\s*true/);
		// App 首屏默认值已抽到 shared/types/settings.ts 的 createDefaultAppSettings（App.tsx 只调用工厂）
		assert.match(sharedTypes, /enableGitManagement:\s*true/);
	});

	test("exposes a localized settings switch", () => {
		// 开关位于独立 Git 设置 tab（GitTab，自常用设置拆分）
		assert.match(gitTab, /title=\{t\("settings\.gitManagement"\)\}/);
		assert.match(gitTab, /description=\{t\("settings\.gitManagementDesc"\)\}/);
		assert.match(gitTab, /updateDraft\(\{ enableGitManagement: checked \}\)/);
		assert.equal(i18n.match(/"settings\.gitManagement":/g)?.length, 2);
		assert.equal(i18n.match(/"settings\.gitManagementDesc":/g)?.length, 2);
	});

	test("Git entry lives in the drawer rail, not the floating conversation tools", () => {
		// 悬浮栏（outline）不再暴露 git 入口；git 收进抽屉活动栏，受同一开关门控
		// 悬浮栏已移除 files/git/browser action props；这些入口由抽屉活动栏统一承载
		assert.doesNotMatch(appParts, /\b(?:filesAction|gitAction|browserAction)\b/);
		assert.doesNotMatch(app, /(?:filesAction|gitAction|browserAction)=/);
		const activated = [];
		const input = { drawer: "git", openPanels: ["git"], enableGit: true, activeProjectId: "project", sideTasks: { ids: [] }, sideChat: { ids: [] }, onActivatePanel: (panel) => activated.push(panel) };
		const isGit = (item) => item.id === "git";
		for (const gated of [
			{ ...input, enableGit: false },
			{ ...input, activeProjectId: undefined },
		]) {
			assert.equal(buildRightSidebarLauncherItems(gated).some(isGit), false);
			assert.equal(buildRightSidebarTabs(gated).some(isGit), false);
		}
		const closed = { ...input, drawer: null, openPanels: [] };
		assert.equal(buildRightSidebarTabs(closed).some(isGit), false);
		const launcher = buildRightSidebarLauncherItems(closed).find(isGit);
		assert.equal(launcher.label, "drawer.sourceControl");
		assert.equal(launcher.icon.type, GitBranch);
		assert.equal(launcher.icon.props.size, 16);
		launcher.onSelect();
		const tab = buildRightSidebarTabs(input).find(isGit);
		assert.equal(tab.active, true);
		assert.equal(tab.fullLabel, "drawer.sourceControl");
		assert.equal(tab.icon.type, GitBranch);
		assert.equal(tab.icon.props.size, 14);
		tab.onClick();
		assert.deepEqual(activated, ["git", "git"]);
	});

	test("removes the old header button and guards the drawer", () => {
		assert.doesNotMatch(app, /title="Git History & Compare"/);
		assert.match(app, /if \(panel === "git" && !settings\.enableGitManagement\) return/);
		assert.match(app, /enableGitManagement && drawer === "git"/);
		assert.match(app, /current === "git" \? null : current/);
		assert.match(app, /filter\(\(\[, panel\]\) => panel !== "git"\)/);
	});
});
