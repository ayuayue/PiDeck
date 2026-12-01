import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mkdtempSync } from "./helpers/tempDir.mjs";

/**
 * 侧栏分页步长（settings.sidebarSessionPageSize / settings.sidebarRecentPageSize）：
 * 默认 5 / 10，0 = 一次展开全部。历史实现把 5 和 10 写死在 hook 与模型里，
 * 会话一多就要反复点「查看更多」（用户反馈）。
 */

const { DEFAULT_SESSION_PAGE_SIZE, MAX_SIDEBAR_PAGE_SIZE, canCollapseVisible, growVisibleCount, initialVisibleCount, normalizeSidebarPageSize, resolveVisibleCount } = loadTsCommonJs("src/shared/sidebarPaging.ts");

function makeStore() {
	const userData = mkdtempSync(join(tmpdir(), "pideck-sidebar-paging-user-"));
	const home = mkdtempSync(join(tmpdir(), "pideck-sidebar-paging-home-"));
	const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", {
		stubs: {
			electron: {
				app: { getPath: (key) => (key === "userData" ? userData : key === "home" ? home : tmpdir()) },
				BrowserWindow: class {},
				Menu: { setApplicationMenu: () => undefined },
			},
			"../logging/sharedLogger": { getAppLogger: () => undefined },
			"../git/gitExecutable": { setConfiguredGitPath: () => undefined },
		},
	});
	return { SettingsStore, userData };
}

function seed(userData, extra) {
	writeFileSync(join(userData, "settings.json"), JSON.stringify({ installationType: "installed", chatContentWidthPct: 80, ...extra }));
}

const read = (file) => readFileSync(file, "utf8");
const controller = read("src/renderer/src/hooks/useSidebarController.ts");
const sidebarListSettings = read("src/renderer/src/components/app/settings/SidebarListSettings.tsx");
const sidebarAnchors = read("src/renderer/src/utils/settingsFieldAnchorsSidebar.ts");
const unsavedSummary = read("src/renderer/src/components/app/settings/unsavedChangesSummary.ts");
const appSource = read("src/renderer/src/App.tsx");
const appSidebar = read("src/renderer/src/components/sidebar/AppSidebar.tsx");
const zhCopy = read("src/renderer/src/i18n/rendererCopy.zh-CN.ts");
const enCopy = read("src/renderer/src/i18n/rendererCopy.en-US.ts");

it("步长语义：0 = 一次展开全部，>0 首屏即一页", () => {
	assert.equal(DEFAULT_SESSION_PAGE_SIZE, 5);
	assert.equal(initialVisibleCount(5), 5);
	assert.equal(initialVisibleCount(0), Number.MAX_SAFE_INTEGER);
	assert.equal(growVisibleCount(5, 5, 100), 10);
	assert.equal(initialVisibleCount(0), Number.MAX_SAFE_INTEGER);
});

it("步长归一化：非数字回落默认值，负数夹到 0，超上限夹到 MAX", () => {
	assert.equal(normalizeSidebarPageSize(undefined, 5), 5);
	assert.equal(normalizeSidebarPageSize(Number.POSITIVE_INFINITY, 5), 5);
	assert.equal(normalizeSidebarPageSize(-2, 5), 0);
	assert.equal(normalizeSidebarPageSize(3.7, 5), 3);
	assert.equal(normalizeSidebarPageSize(MAX_SIDEBAR_PAGE_SIZE + 1, 5), MAX_SIDEBAR_PAGE_SIZE);
});

it("收起入口只在分页模式下有意义（步长 0 时不出现）", () => {
	assert.equal(canCollapseVisible(5, 5), false);
	assert.equal(canCollapseVisible(5, 10), true);
	assert.equal(canCollapseVisible(0, 9999), false);
});

it("步长改成 0 时压过手动展开过的条数（否则设置看起来没生效）", () => {
	assert.equal(resolveVisibleCount(undefined, 5), 5);
	assert.equal(resolveVisibleCount(20, 5), 20);
	assert.equal(resolveVisibleCount(20, 0), Number.MAX_SAFE_INTEGER);
	assert.equal(resolveVisibleCount(undefined, 0), Number.MAX_SAFE_INTEGER);
});

it("设置默认值：会话列表 5 条（与历史行为一致）", async () => {
	const { SettingsStore, userData } = makeStore();
	seed(userData, {});
	const store = new SettingsStore();
	await store.load();
	assert.equal(store.get().sidebarSessionPageSize, DEFAULT_SESSION_PAGE_SIZE);
});

it("设置写入：0 合法（= 全部），超上限被夹，非法类型不覆盖已保存值", async () => {
	const { SettingsStore, userData } = makeStore();
	seed(userData, {});
	const store = new SettingsStore();
	await store.load();
	assert.equal((await store.update({ sidebarSessionPageSize: 0 })).sidebarSessionPageSize, 0);
	assert.equal((await store.update({ sidebarSessionPageSize: 99999 })).sidebarSessionPageSize, MAX_SIDEBAR_PAGE_SIZE);
	assert.equal((await store.update({ sidebarSessionPageSize: "8" })).sidebarSessionPageSize, MAX_SIDEBAR_PAGE_SIZE);
	const reloaded = new SettingsStore();
	await reloaded.load();
	assert.equal(reloaded.get().sidebarSessionPageSize, MAX_SIDEBAR_PAGE_SIZE);
});

it("旧配置里的脏值在载入时被夹回可用步长", async () => {
	const { SettingsStore, userData } = makeStore();
	seed(userData, { sidebarSessionPageSize: "many" });
	const store = new SettingsStore();
	await store.load();
	assert.equal(store.get().sidebarSessionPageSize, DEFAULT_SESSION_PAGE_SIZE);
});

it("侧栏控制器按设置驱动首屏/展开/收起，不再写死 5", () => {
	assert.match(controller, /const pageSize = normalizeSidebarPageSize\(options\.pageSize, SIDEBAR_PROJECT_CHILD_PAGE_SIZE\)/);
	assert.match(controller, /visibleChildCountFor: \(projectId\) => resolveVisibleCount\(visibleChildCountByProject\[projectId\], pageSize\)/);
	assert.match(controller, /\[projectId\]: growVisibleCount\(current\[projectId\] \?\? initialVisibleCount\(pageSize\), pageSize\)/);
	assert.match(controller, /pageSize > 0 && visibleChildCountByProject\[projectId\] !== undefined/);
});

it("设置值从 App 传到侧栏控制器", () => {
	assert.match(appSource, /sessionPageSize=\{settings\.sidebarSessionPageSize\}/);
	assert.match(appSidebar, /pageSize: props\.sessionPageSize/);
});

it("步长设置项、搜索索引与未保存提示齐全", () => {
	assert.match(sidebarListSettings, /anchor="appearance-sidebar-session-page-size"/);
	assert.match(sidebarAnchors, /slug: "appearance-sidebar-session-page-size"/);
	assert.match(unsavedSummary, /field: "sidebarSessionPageSize"/);
	for (const copy of [zhCopy, enCopy]) {
		for (const key of ["settings.sidebarSessionPageSize", "settings.sidebarSessionPageSizeDesc"]) assert.match(copy, new RegExp(`"${key.replace(/\./g, "\\.")}":`));
	}
});
