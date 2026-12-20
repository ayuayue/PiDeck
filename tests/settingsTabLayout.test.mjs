import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";

// settingsTabLayout.ts 只含 type-only import（编译期擦除），无运行时依赖，可直接加载。
const { SETTINGS_TAB_LAYOUT, SETTINGS_TAB_IDS, HIDDEN_SETTINGS_TAB_IDS, RETIRED_SETTINGS_TAB_ALIASES } = loadTsCommonJs("src/renderer/src/components/app/settings/settingsTabLayout.ts");

test("布局覆盖全部 22 个可见 tab 且不重复", () => {
	// loadTsCommonJs 在 vm 里执行，数组原型属于另一 realm，先展开到测试侧再比较
	const ids = [...SETTINGS_TAB_LAYOUT.map((entry) => entry.id)];
	assert.equal(ids.length, 22);
	for (const id of ["phone", "web"]) {
		assert.equal(ids.includes(id), false);
		assert.equal(RETIRED_SETTINGS_TAB_ALIASES[id], "connections");
	}
	assert.equal(new Set(ids).size, ids.length);
	// SETTINGS_TAB_IDS 由布局派生，两者必须一致（单一事实来源）
	assert.deepEqual([...SETTINGS_TAB_IDS], ids);
	// 下架功能不得从任何入口漏回：侧栏与命令面板都消费 SETTINGS_TAB_IDS
	assert.deepEqual([...HIDDEN_SETTINGS_TAB_IDS], ["cloudsync"]);
	for (const id of HIDDEN_SETTINGS_TAB_IDS) assert.equal(ids.includes(id), false, `${id} 已下架，不应出现在设置布局里`);
});

test("展示顺序按 基础 → 扩展集成 → 开发者工具 → 开发与维护 排列", () => {
	assert.deepEqual([...SETTINGS_TAB_LAYOUT.map((entry) => entry.id)], ["common", "shortcuts", "notification", "appearance", "terminal", "memory", "proxy", "connections", "im", "pet", "vision", "imagegen", "videogen", "acp", "hostplugins", "editors", "git", "dev", "usage", "process", "storage", "backup"]);
});

test("分割线只出现在簇边界前，首项不带分割线", () => {
	assert.deepEqual([...SETTINGS_TAB_LAYOUT.filter((e) => e.dividerBefore).map((e) => e.id)], ["im", "editors", "dev"]);
	assert.equal(SETTINGS_TAB_LAYOUT[0].dividerBefore, undefined);
});

test("每个 tab 的中英标题都在两份词典里存在", () => {
	// 侧栏标题只从 SETTINGS_TAB_LABEL_KEYS 取；键缺失时界面会直接显示原始 key（settings.tabs.xxx），
	// 这类问题在代码里看不出来，只有比对词典才能发现。
	const { SETTINGS_TAB_LABEL_KEYS } = loadTsCommonJs("src/renderer/src/components/app/settings/settingsTabLayout.ts");
	// 先从**布局**取 tab 清单，而不是从 LABEL_KEYS 取：后者少一项时前者根本不会去看它，
	// 于是「删掉某个 tab 的标题映射」这种改动能整组通过（本用例曾被这个漏洞骗过）。
	const layoutIds = [...SETTINGS_TAB_LAYOUT.map((entry) => entry.id)];
	for (const id of layoutIds) {
		const key = SETTINGS_TAB_LABEL_KEYS[id];
		assert.ok(typeof key === "string" && key.length > 0, `${id} 在 SETTINGS_TAB_LABEL_KEYS 里没有标题映射`);
		assert.match(key, /^settings\.tabs\./, `${id} 的标题键必须以 settings.tabs. 开头`);
	}
	// phone 已并入连接，旧入口仍保留标题映射，必须一起检查双语文案。
	layoutIds.push("phone");
	assert.deepEqual([...Object.keys(SETTINGS_TAB_LABEL_KEYS)].sort(), [...layoutIds, ...HIDDEN_SETTINGS_TAB_IDS].sort());
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	for (const id of layoutIds) {
		const key = SETTINGS_TAB_LABEL_KEYS[id];
		assert.ok(zh.includes(`"${key}":`), `${id} 缺中文标题 ${key}`);
		assert.ok(en.includes(`"${key}":`), `${id} 缺英文标题 ${key}`);
	}
});

test("连接 tab 的每个主机状态都有中英文案", () => {
	// 状态文案由模板拼接（settings.connections.state.<state>），拼错只会静默回退成 key 本身。
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	const states = ["disconnected", "connecting", "probing", "bootstrapping", "ready", "degraded", "reconnecting", "offline", "needs-attention"];
	for (const state of states) {
		assert.ok(zh.includes(`"settings.connections.state.${state}":`), `缺中文状态文案 ${state}`);
		assert.ok(en.includes(`"settings.connections.state.${state}":`), `缺英文状态文案 ${state}`);
	}
	// 状态字面量必须与 shared 契约一致，否则 UI 会漏掉某个真实状态。
	const shared = readFileSync("src/shared/types/remoteHost.ts", "utf8");
	for (const state of states) assert.ok(shared.includes(`"${state}"`), `shared 契约里没有状态 ${state}`);
});

test("连接面板引用的每个 i18n key 都在两份词典里存在", () => {
	// 文案键拼错时界面会直接显示原始 key（settings.connections.xxx），代码里完全看不出来；
	// 而这两个面板的文案量最大（添加主机 / 修复），所以单独守一道。
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	const panels = ["src/renderer/src/components/app/settings/ConnectionsTab.tsx", "src/renderer/src/components/app/settings/AddHostDialog.tsx", "src/renderer/src/components/app/settings/RepairPanel.tsx"];
	const keys = new Set();
	for (const file of panels) for (const match of readFileSync(file, "utf8").matchAll(/(?<![A-Za-z0-9_$])t\("([^"]+)"\)/g)) keys.add(match[1]);
	assert.ok(keys.size > 20, "expected the connection panels to reference a substantial set of keys");
	for (const key of keys) {
		assert.ok(zh.includes(`"${key}":`), `缺中文文案 ${key}`);
		assert.ok(en.includes(`"${key}":`), `缺英文文案 ${key}`);
	}
});

test("修复面板只提供会执行的动作，并把只读/人工动作显示为说明", () => {
	// 修复会写 store 或删信任锚，因此只有白名单里的动作可以做成按钮；其余只呈现说明。
	// 主进程还会再校验一次，界面不是权威——但界面也不该给出点了没用的按钮。
	const panel = readFileSync("src/renderer/src/components/app/settings/RepairPanel.tsx", "utf8");
	assert.match(panel, /const EXECUTABLE: ReadonlySet<RemoteHostRepairAction> = new Set\(\["complete-activation-from-pin", "discard-orphan-pin", "clear-stale-lock", "clear-rebind-lock", "forget-trust-anchor"\]\)/);
	// 动作文案必须是显式映射：远端回来的字符串拼出的 key 不存在。
	assert.match(panel, /function actionLabel\(action: RemoteHostRepairAction\): string \{[\s\S]{0,200}?switch \(action\)/);
	// 确认推送必须订阅且退订。
	assert.match(panel, /const unsubscribe = desktopApi\.remoteHosts\.onRepairConfirm/);
	assert.match(panel, /return unsubscribe;/);
});

test("远端工作区的临时设置页面板已删除：设置页只管理设备", () => {
	// 交接文档 §3 B：设置页只管主机添加/信任/连接/诊断/修复；临时只读浏览面板与其旧 IPC 一并移除。
	assert.equal(existsSync("src/renderer/src/components/app/settings/RemoteWorkspacePanel.tsx"), false, "RemoteWorkspacePanel 必须删除");
	const connections = readFileSync("src/renderer/src/components/app/settings/ConnectionsTab.tsx", "utf8");
	assert.doesNotMatch(connections, /RemoteWorkspacePanel/);
	// 旧浏览入口的通道名/订阅也不得残留在设置面板里（旧 IPC 由集成负责人删除）。
	assert.doesNotMatch(connections, /listWorkspace|readWorkspaceFile|onWorkspaceRootConfirm|resolveWorkspaceRoot/);
});

test("侧栏「+」提供本地与远端两个真实入口，登记弹框全应用只挂一处", () => {
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
	const menu = readFileSync("src/renderer/src/components/sidebar/AddProjectMenu.tsx", "utf8");
	const app = rendererAppSource;
	const hook = readFileSync("src/renderer/src/hooks/useRemoteProjectEnroll.ts", "utf8");
	// 侧栏两处「添加项目」（分组标题栏 + 空态）共用同一个菜单组件，本地行为保持不变。
	assert.equal([...projectTree.matchAll(/<AddProjectMenu /g)].length, 2);
	assert.match(projectTree, /onAddLocal=\{\(\) => void props\.actions\.projects\.add\(\)\}/);
	// 菜单两项必须指向不同行为：本地目录选择 vs 远端登记；不能都调同一个命令。
	assert.equal([...menu.matchAll(/<DropdownMenuItem /g)].length, 2);
	assert.match(menu, /onSelect=\{\(\) => props\.onAddLocal\(\)\}/);
	assert.match(menu, /onSelect=\{\(\) => setRemoteOpen\(true\)\}/);
	assert.match(menu, /remoteEnrollDialogOpenAtom/);
	// 登记弹框只能挂一处（App 装配层），侧栏只写开关 atom。
	assert.equal([...app.matchAll(/<RemoteProjectEnrollDialog/g)].length, 1);
	// 登记成功后必须显式刷新项目清单再选中返回的 projectId，且不创建本地会话。
	assert.match(app, /onEnrolled=\{\(projectId\) => \{[\s\S]{0,240}?refreshProjects\(\)[\s\S]{0,120}?selectProjectCommand\(projectId\)/);
	// 确认推送必须订阅且退订（窗口销毁后不得继续回答确认）；登记与新建两种确认各有独立通道。
	assert.match(hook, /desktopApi\.remoteHosts\.onProjectEnrollConfirm/);
	assert.match(hook, /desktopApi\.remoteHosts\.onProjectCreateConfirm/);
	assert.match(hook, /return \(\) => \{[\s\S]{0,120}?unsubscribeEnroll\(\);[\s\S]{0,120}?unsubscribeCreate\(\);/);
});

test("远端登记入口的每个 i18n key 都在两份词典里存在", () => {
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	const files = ["src/renderer/src/components/sidebar/AddProjectMenu.tsx", "src/renderer/src/components/sidebar/RemoteProjectEnrollDialog.tsx", "src/renderer/src/components/session/ProjectEmptyState.tsx"];
	const keys = new Set();
	// 带参数的 t("key", { code }) 也要收集，否则拼错的模板 key 不会被发现。
	for (const file of files) for (const match of readFileSync(file, "utf8").matchAll(/(?<![A-Za-z0-9_$])t\("([^"]+)"/g)) keys.add(match[1]);
	assert.ok(keys.size > 20, "expected the remote entry surfaces to reference a substantial set of keys");
	for (const key of keys) {
		assert.ok(zh.includes('"' + key + '":'), "缺中文文案 " + key);
		assert.ok(en.includes('"' + key + '":'), "缺英文文案 " + key);
	}
});
