import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mkdtempSync } from "./helpers/tempDir.mjs";

/**
 * 侧栏滚动条设置（settings.sidebarShowScrollbar）：默认显示、只接受布尔值、
 * 关闭时才隐藏滚动条。
 *
 * 历史实现用 `scrollbar-width: none` 常驻关掉整条侧栏的滚动条，长列表只能滚轮
 * （用户反馈无法拖动）。现在由 html[data-sidebar-scrollbar] 开关控制，与代码块换行
 * 同一套「设置 → data 属性 → CSS」链路，不再逐组件传 prop。
 */

function makeStore() {
	const userData = mkdtempSync(join(tmpdir(), "pideck-sidebar-scrollbar-user-"));
	const home = mkdtempSync(join(tmpdir(), "pideck-sidebar-scrollbar-home-"));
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

/** 预置最小 settings.json：installationType / chatContentWidthPct 让 load 尾部的迁移钩子无需额外补字段。 */
function seed(userData, extra) {
	writeFileSync(join(userData, "settings.json"), JSON.stringify({ installationType: "installed", chatContentWidthPct: 80, ...extra }));
}

const foundationCss = readFileSync("src/renderer/src/styles/foundation.css", "utf8");
const appearance = readFileSync("src/renderer/src/hooks/appearance/useAppAppearance.ts", "utf8");
const sidebarListSettings = readFileSync("src/renderer/src/components/app/settings/SidebarListSettings.tsx", "utf8");
const sidebarAnchors = readFileSync("src/renderer/src/utils/settingsFieldAnchorsSidebar.ts", "utf8");
const unsavedSummary = readFileSync("src/renderer/src/components/app/settings/unsavedChangesSummary.ts", "utf8");
const zhCopy = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
const enCopy = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");

it("默认显示滚动条（缺字段的老配置也按显示处理）", async () => {
	const { SettingsStore, userData } = makeStore();
	seed(userData, {});
	const store = new SettingsStore();
	await store.load();
	assert.equal(store.get().sidebarShowScrollbar, true);
});

it("脏值不覆盖内存：非布尔值不生效，重复载入仍归一成布尔 true", async () => {
	const { SettingsStore, userData } = makeStore();
	seed(userData, { sidebarShowScrollbar: "false" });
	const store = new SettingsStore();
	await store.load();
	assert.equal(store.get().sidebarShowScrollbar, true);
	const saved = await store.update({ sidebarShowScrollbar: "false" });
	assert.equal(saved.sidebarShowScrollbar, true);
	// 磁盘上的旧脏值即使残留也不用担心：下一次载入仍然归一成布尔 true（幂等）。
	const reloaded = new SettingsStore();
	await reloaded.load();
	assert.equal(reloaded.get().sidebarShowScrollbar, true);
});

it("关闭后写入磁盘，重新加载仍是关闭（可回退到旧观感）", async () => {
	const { SettingsStore, userData } = makeStore();
	seed(userData, {});
	const store = new SettingsStore();
	await store.load();
	await store.update({ sidebarShowScrollbar: false });
	const reloaded = new SettingsStore();
	await reloaded.load();
	assert.equal(reloaded.get().sidebarShowScrollbar, false);
});

it("CSS 默认跟随全局 thin 滚动条，只有 data 属性为 off 时才隐藏", () => {
	const listRuleStart = foundationCss.indexOf(".conversation-list {");
	assert.ok(listRuleStart !== -1, "缺少 .conversation-list 规则");
	const listRule = foundationCss.slice(listRuleStart, foundationCss.indexOf("}", listRuleStart));
	assert.doesNotMatch(listRule, /scrollbar-width:\s*none/, "滚动条不能常驻隐藏——长列表要能拖动");
	assert.match(foundationCss, /\[data-sidebar-scrollbar="off"\] \.conversation-list \{[^}]*scrollbar-width: none;/);
});

it("设置只在关闭时写 off，默认写 on（缺字段/非布尔都算显示）", () => {
	assert.match(appearance, /root\.dataset\.sidebarScrollbar = settings\.sidebarShowScrollbar === false \? "off" : "on";/);
});

it("设置项、搜索索引、未保存提示与三语文案齐全", () => {
	assert.match(sidebarListSettings, /anchor="appearance-sidebar-scrollbar"/);
	assert.match(sidebarListSettings, /checked=\{draft\.sidebarShowScrollbar !== false\}/);
	assert.match(sidebarAnchors, /slug: "appearance-sidebar-scrollbar"/);
	assert.match(unsavedSummary, /field: "sidebarShowScrollbar"/);
	for (const copy of [zhCopy, enCopy]) {
		assert.match(copy, /"settings\.sidebarShowScrollbar":/);
		assert.match(copy, /"settings\.sidebarShowScrollbarDesc":/);
	}
});
