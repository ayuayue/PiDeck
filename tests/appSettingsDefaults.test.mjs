import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { previewApiSource } from "./helpers/previewApiSources.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { mainIpcSource } from "./helpers/mainIpcSources.mjs";
import { sessionTabsBarSource } from "./helpers/sessionTabsBarSources.mjs";
// 默认值「三处同源」契约：设置的实际默认值分布在渲染层 atom / 主进程 SettingsStore /
// 预览 mock 三条独立通路里。任何一处漏改或写成相反值，都会出现「首屏/预览窗口与真实设置不一致」
// 的闪变（最新过程组自动展开默认关：三处必须一致，否则首屏会先自己弹开再折回去）。
// 正则必须空白容忍：仓库格式化基线不做折行，但 `:` 前后与逗号间距仍可能被调整。
const read = (path) => readFileSync(path, "utf8");
const appUiAtoms = read("src/renderer/src/atoms/app-ui-atoms.ts");
const settingsStore = read("src/main/settings/SettingsStore.ts");

const previewApi = previewApiSource;
test("expandLatestProcessGroup defaults to false in all three default-value sources", () => {
	const sources = [
		["src/renderer/src/atoms/app-ui-atoms.ts", appUiAtoms],
		["src/main/settings/SettingsStore.ts", settingsStore],
		["src/renderer/src/previewApi.ts", previewApi],
	];
	for (const [path, source] of sources) {
		assert.match(source, /expandLatestProcessGroup\s*:\s*false\b/, `${path} 应把 expandLatestProcessGroup 默认值设为 false`);
		// 默认展开会让长过程把结论顶出屏幕（用户决策：默认全部折叠，点开哪个看哪个）。
		assert.doesNotMatch(source, /expandLatestProcessGroup\s*:\s*true\b/, `${path} 不得把 expandLatestProcessGroup 默认值改为 true`);
	}
});

test("expandLatestProcessGroup is part of the shared Settings and TurnFlowSettings contracts", () => {
	const sharedSettings = read("src/shared/types/settings.ts");
	assert.match(sharedSettings, /expandLatestProcessGroup\s*:\s*boolean\s*;/, "Settings 需要 expandLatestProcessGroup: boolean");
	assert.match(appUiAtoms, /expandLatestProcessGroup\s*:\s*boolean\s*;/, "TurnFlowSettings 需要 expandLatestProcessGroup: boolean");
});

test("expandLatestProcessGroup is synced from settings into turnFlowSettingsAtom with its dependency", () => {
	// App 的同步 effect 必须带上新字段本身与依赖数组项，否则设置页改动不会即时反映到时间线。
	const app = rendererAppSource;
	const syncStart = app.indexOf("setTurnFlowSettings({");
	assert.ok(syncStart > 0, "App 中存在 turnFlowSettingsAtom 同步 effect");
	const syncBlock = app.slice(syncStart, syncStart + 700);
	assert.match(syncBlock, /expandLatestProcessGroup\s*:\s*settings\.expandLatestProcessGroup/, "同步 effect 应写入 settings.expandLatestProcessGroup");
	assert.match(syncBlock, /settings\.expandLatestProcessGroup\s*,/, "同步 effect 依赖数组应包含 settings.expandLatestProcessGroup");
});

test("processGroupDisplay 已被彻底移除（平铺渲染下线），旧磁盘字段在加载时丢弃", () => {
	// 平铺渲染与它的开关一并下线：任何源码处再出现这个字段就是没拆干净。
	for (const path of [
		"src/shared/types/settings.ts",
		"src/renderer/src/atoms/app-ui-atoms.ts",
		"src/renderer/src/components/app/settings/CommonTab.tsx",
		"src/renderer/src/components/app/settings/unsavedChangesSummary.ts",
		"src/renderer/src/utils/settingsFieldAnchors.ts",
		"src/renderer/src/components/session/turn/TurnRow.tsx",
	]) {
		assert.doesNotMatch(read(path), /processGroupDisplay/, `${path} 不应再引用 processGroupDisplay`);
	}
	// 旧 settings.json 里的开关不会被回读，也不会被下一次保存带回来。
	assert.match(settingsStore, /delete \(this\.settings as AppSettings & \{ processGroupDisplay\?: unknown \}\)\.processGroupDisplay;/);
});

test("acpEnabled is opt-in: default false, migration and patch strictly coerce to boolean", () => {
	// ACP 是 opt-in 总开关：默认必须 false（pi 用户零运行时成本——主进程关闭时不创建 AcpAgentManager）。
	// 迁移/update 均须 `=== true` 收窄，防旧数据里 truthy 字符串意外开启。
	assert.match(settingsStore, /acpEnabled\s*:\s*false\b/, "SettingsStore 默认值应为 false（opt-in）");
	assert.match(settingsStore, /this\.settings\.acpEnabled\s*=\s*parsed\.acpEnabled\s*===\s*true\b/, "迁移必须 === true 收窄");
	assert.match(settingsStore, /safePatch\.acpEnabled\s*=\s*safePatch\.acpEnabled\s*===\s*true\b/, "update patch 必须 === true 收窄");
	const sharedSettings = read("src/shared/types/settings.ts");
	assert.match(sharedSettings, /acpEnabled\?:\s*boolean\s*;/, "Settings 需要 acpEnabled?: boolean");
	// 主进程装配按开关门控注册 ACP 网关：关闭时零成本的关键路径。
	const mainIndex = mainIpcSource;
	assert.match(mainIndex, /settingsStore\.get\(\)\.acpEnabled\s*===\s*true\b/, "index.ts 装配必须以 acpEnabled === true 为门");
	// 渲染层菜单门控：关闭时隐藏 ACP 入口（acpEnabledAtom）。
	// 真正挂载的新建会话菜单是 SessionTabsBar 内部 NewSessionMenu（sidebar/同名组件已删，历史孤儿）。
	const menu = sessionTabsBarSource;
	assert.match(menu, /acpEnabledAtom/, "SessionTabsBar 新建菜单必须读 acpEnabledAtom");
	assert.match(menu, /acpVisible/, "SessionTabsBar 新建菜单必须以开关+工具表门控 ACP 组");
});
