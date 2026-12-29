import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { stripCodeComments } from "./_sourceContract.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { sessionTabsBarSource } from "./helpers/sessionTabsBarSources.mjs";
import { settingsModalSource } from "./helpers/settingsModalSources.mjs";

/**
 * 页面式工作区（定时任务 / 智能体）的装配契约：
 * 两者都是会话 Tab 栏里的专属页面 Tab（不是弹窗、也不是会话 Tab）；
 * 切会话只失活、关闭才卸载；标题固定走 i18n，不参与 pi 的自动会话标题。
 */
const read = (path) => readFileSync(path, "utf8");
const app = rendererAppSource;
const tabsBar = sessionTabsBarSource;
const automationPage = read("src/renderer/src/components/automation/AutomationPage.tsx");
const automationWorkspace = read("src/renderer/src/components/automation/AutomationWorkspace.tsx");
const agentPage = read("src/renderer/src/components/agents/AgentMarketPage.tsx");
const agentHeader = read("src/renderer/src/components/agents/market/AgentMarketHeader.tsx");
const agentWorkspace = read("src/renderer/src/components/agents/market/AgentMarketWorkspace.tsx");
const automationAtoms = read("src/renderer/src/atoms/automation-atoms.ts");
const agentAtoms = read("src/renderer/src/atoms/agent-atoms.ts");
const workspaceAtoms = read("src/renderer/src/atoms/workspace-page-atoms.ts");
const workspaceUtil = read("src/renderer/src/utils/workspacePageTabs.ts");
const hostPluginAtomsSrc = read("src/renderer/src/atoms/host-plugin-atoms.ts");
const zh = read("src/renderer/src/i18n/rendererCopy.zh-CN.ts");
const en = read("src/renderer/src/i18n/rendererCopy.en-US.ts");

test("会话 Tab 栏渲染页面式工作区 Tab（可选中/可关闭，不参与会话拖拽）", () => {
	assert.match(tabsBar, /pageTabs\?\s*:\s*readonly WorkspacePageTabItem\[\]/, "SessionTabsBar 必须声明 pageTabs prop");
	assert.match(tabsBar, /data-workspace-page-tab=\{tab\.id\}/, "页面 Tab 必须带稳定的数据属性（e2e/测试锚点）");
	assert.match(tabsBar, /props\.pageTabs[\s\S]*?WorkspacePageTab/, "SessionTabsBar 必须在提供 pageTabs 时渲染页面 Tab");
	// 页面 Tab 不能复用会话语义：不得出现 draggable / onDragStart / data-session-id。
	const pageTabStart = tabsBar.indexOf("function WorkspacePageTab");
	const pageTabEnd = tabsBar.indexOf("function GroupCapsuleButton");
	assert.ok(pageTabStart > -1 && pageTabEnd > pageTabStart, "WorkspacePageTab 组件必须存在");
	const pageTabComponent = tabsBar.slice(pageTabStart, pageTabEnd);
	assert.doesNotMatch(pageTabComponent, /draggable|onDragStart|data-session-id/, "页面 Tab 不得参与会话拖拽/会话身份");
});

test("App 把四个页面挂进会话 Tab 栏，并用当前页面决定会话选中态", () => {
	assert.match(app, /const workspacePageTabItems: WorkspacePageTabItem\[\] = sortWorkspacePageIds\(openWorkspacePageIds\)\.map/, "App 必须从页面 Tab 状态装配 Tab 项（固定展示顺序）");
	assert.match(app, /pageTabs=\{workspacePageTabItems\}/, "App 必须把页面 Tab 传给 SessionTabsBar");
	assert.match(app, /currentSessionId=\{activeWorkspacePage \|\| hostPluginPageTab \? undefined : currentSessionId\}/, "页面打开时会话 Tab 不得显示选中态");
	assert.match(app, /<AutomationPage\s+active=\{activeWorkspacePage === "automation"\}/, "定时任务页面必须按激活态挂载");
	assert.match(app, /<AgentMarketPage active=\{activeWorkspacePage === "agents"\}/, "智能体页面必须按激活态挂载");
	assert.match(app, /<FavoritesPage active=\{activeWorkspacePage === "favorites"\}/, "收藏页面必须按激活态挂载");
	assert.match(app, /<SettingsFeatureRoot[\s\S]{0,600}?closeRequestRef=\{settingsCloseRequestRef\}/, "设置页面（会话列内）必须拿到关闭守卫 ref");
});

test("页面不是会话 Tab：不进 sessionTabIds，切会话只失活、关闭才卸载", () => {
	assert.doesNotMatch(workspaceAtoms, /sessionTabIdsAtom|registerOpenSession/, "页面 Tab 状态不得写入会话 Tab 列表");
	assert.doesNotMatch(workspaceUtil, /^\s*import\s/m, "页面 Tab 纯逻辑必须零依赖（离开 React/atoms 可单测）");
	assert.match(app, /onSelect=\{\(sessionId\) => \{[\s\S]{0,120}?deactivateWorkspacePage\(\);[\s\S]{0,120}?workspaceChrome\.selectTab\(sessionId\)/, "点会话 Tab 必须先让页面失活");
	assert.match(automationAtoms, /set\(openWorkspacePageAtom, "automation"\)/);
	assert.match(automationAtoms, /set\(closeWorkspacePageAtom, "automation"\)/);
	assert.match(agentAtoms, /set\(openWorkspacePageAtom, "agents"\)/);
	assert.match(agentAtoms, /set\(closeWorkspacePageAtom, "agents"\)/);
});

test("页面标题固定走 i18n：标题/图标统一由 WORKSPACE_PAGE_TAB_META 提供，不参与自动会话标题", () => {
	assert.match(app, /const WORKSPACE_PAGE_TAB_META: Record<WorkspacePageId, \{ titleKey: TranslationKey; icon: LucideIcon \}>/);
	assert.match(app, /title: t\(WORKSPACE_PAGE_TAB_META\[pageId\]\.titleKey\)/);
	assert.match(zh, /"settings\.title": "设置"/);
	assert.match(zh, /"favorites\.title": "收藏"/);
	assert.match(en, /"favorites\.title": "Favorites"/);
	assert.match(zh, /"automation\.title": "定时任务"/);
	assert.match(zh, /"agentMarket\.title": "智能体"/);
	assert.match(en, /"agentMarket\.title": "Agents"/);
	assert.ok(!zh.includes('"智能体市场"'), "用户可见文案不得再出现「智能体市场」");
});

test("定时任务页面化：复用原管理界面、不再有 Dialog 弹框", () => {
	assert.match(automationPage, /<AutomationWorkspace/, "页面内部复用 AutomationWorkspace（页面逻辑不变）");
	assert.ok(!/ui-shadcn\/dialog/.test(automationPage), "页面宿主不得再引入 Dialog");
	assert.match(automationPage, /absolute inset-0 z-30 flex flex-col bg-background/);
	assert.match(automationPage, /!props\.active && "hidden"/, "失活时保持挂载并隐藏（切回来状态不丢）");
	assert.equal(existsSync("src/renderer/src/components/automation/AutomationModal.tsx"), false, "旧弹框宿主必须删除");
});

test("设置页：会话列页面 Tab，关闭叉先走未保存确认，Esc 只由当前页面响应", () => {
	// 用户反馈：设置弹框挡着后面的东西不好操作，改成会话列里的页面 Tab（m00001）。
	const root = read("src/renderer/src/components/app/SettingsFeatureRoot.tsx");
	const modal = settingsModalSource;
	assert.match(root, /absolute inset-0 z-30 flex flex-col bg-background/, "用与其它工作区页面同构的页面壳");
	assert.match(root, /!active && "hidden"/, "失活时保持挂载并隐藏（草稿/滚动位置不丢）");
	assert.match(root, /closeRequestRef: props\.closeRequestRef/);
	assert.doesNotMatch(root, /<Dialog/, "页面壳不得再包 Radix Dialog（portal 会浮在隐藏容器之上）");
	assert.match(app, /settingsCloseRequestRef\.current\(\);/, "Tab 关闭叉必须先把关闭请求交给页面（带未保存确认）");
	assert.match(modal, /closeRequestRef\.current = handleClose/);
	assert.match(modal, /if \(!props\.active\) return;/);
	assert.match(modal, /if \(event\.key !== "Escape" \|\| event\.defaultPrevented\) return;/, "Radix 弹层已 preventDefault 时不得重复关页面");
});

test("Ask 「前往会话」先让页面失活：目标会话已是 currentSessionId 时 scope 不变", () => {
	// 用户反馈：停在设置页 Tab 上时点 Ask toast「前往会话」没反应。
	// 页面盖在会话列上，而页面失活只由「projectId|sessionId」scope 变化触发（App 的兜底 effect）；
	// 在会话里触发 ask → 切到设置页 → 点「前往会话」，目标会话就是当前会话，scope 压根不变。
	const code = stripCodeComments(app);
	const start = code.indexOf("const jumpToAskSession = useCallback(");
	assert.ok(start > -1, "App 必须有 jumpToAskSession（后台 Ask 通知「前往会话」的唯一入口）");
	const block = code.slice(start, code.indexOf("\t);", start));
	assert.match(block, /deactivateWorkspacePage\(\);[\s\S]*?selectSessionCommand\(/, "跳 ask 会话前必须先让页面失活，且要在选会话之前（与点会话 Tab 同约定）");
	assert.match(block, /\[[^\]]*deactivateWorkspacePage[^\]]*\]/, "useCallback 依赖数组必须带上 deactivateWorkspacePage");
});

test("页面式插件面板与工作区页面互斥：打开面板时让页面失活（否则面板会被立刻关掉）", () => {
	// 用户反馈：停在定时任务/智能体页面时点侧栏「会话分组」没反应——面板被打开了，又被互斥 effect 关掉。
	assert.match(hostPluginAtomsSrc, /export const openHostPluginPanelAtom/, "打开面板必须走统一入口，所有入口共用同一条互斥逻辑");
	assert.match(hostPluginAtomsSrc, /if \(target && isHostPluginPagePanel\(target, get\(hostPluginCatalogAtom\)\.catalog\)\) set\(deactivateWorkspacePageAtom\)/, "打开页面式面板时要在本动作内就让页面失活（同一帧内完成，避免被 effect 反手关掉）");
	assert.match(app, /if \(isHostPluginPagePanel\(hostPluginPanel, store\.get\(hostPluginCatalogAtom\)\.catalog\)\) setHostPluginPanel\(null\)/, "反方向只收起页面式面板，对话框/浮层不占会话列");
});

test("页面关闭统一由会话 Tab 管理：页面头部不再渲染关闭叉", () => {
	// 用户反馈：既然会话 Tab 能关闭页面，就不需要页面里再点叉。
	assert.doesNotMatch(automationWorkspace, /drawer\.closePanel/, "定时任务页面头部不得再有关闭按钮");
	assert.doesNotMatch(automationWorkspace, /onClose/, "定时任务工作区不再接收 onClose（关闭只走 Tab）");
	assert.doesNotMatch(agentHeader, /common\.close|<X\s/, "智能体页面头部不得再有关闭按钮/X 图标");
	assert.doesNotMatch(agentWorkspace, /common\.close|<X\s/, "智能体编辑器子页头部不得再有关闭按钮/X 图标");
});

test("智能体页面：改名后的页面 Tab，失活隐藏、关闭卸载、Esc 只由当前页面响应", () => {
	assert.match(agentPage, /active: boolean/);
	assert.match(agentPage, /!active && "hidden"/);
	assert.match(agentPage, /if \(!open \|\| !active\) return;/);
	assert.match(agentPage, /if \(!open\) return null;/);
});
