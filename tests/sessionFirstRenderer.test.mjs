import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const appSource = rendererAppSource;
const sessionRunControlSource = readFileSync("src/renderer/src/hooks/session/useSessionRunControl.ts", "utf8");
const sessionViewSource = readFileSync("src/renderer/src/components/session/SessionView.tsx", "utf8");
const sessionSurfaceSource = readFileSync("src/renderer/src/components/session/SessionSurfaceStage.tsx", "utf8");
const sessionActionsSource = readFileSync("src/renderer/src/hooks/useSessionActions.ts", "utf8");
const sessionHistoryMutationsSource = readFileSync("src/renderer/src/hooks/useSessionHistoryMutations.ts", "utf8");
const sessionSendSource = readFileSync("src/renderer/src/hooks/useSessionSend.ts", "utf8");
// 纯发送结果投影已拆到独立模块（useSessionSend 只再导出），回退判定在那边断言。
const composerSendGuardsSource = readFileSync("src/renderer/src/hooks/session/composerSendGuards.ts", "utf8");
const composerSource = readFileSync("src/renderer/src/components/session/ComposerArea.tsx", "utf8");
const drawerSurfaceSource = readFileSync("src/renderer/src/components/workspace/DrawerSurface.tsx", "utf8");
const outlineAtomsSource = readFileSync("src/renderer/src/atoms/session-outline-atoms.ts", "utf8");

function functionBody(name, source = appSource) {
	const marker = `function ${name}(`;
	const arrowMarker = `const ${name} =`;
	const start = source.indexOf(marker) >= 0 ? source.indexOf(marker) : source.indexOf(arrowMarker);
	assert.notEqual(start, -1, `${name} should exist`);
	const bodyStart = source.indexOf("{", start);
	let depth = 0;
	for (let index = bodyStart; index < source.length; index += 1) {
		const char = source[index];
		if (char === "{") depth += 1;
		if (char === "}") {
			depth -= 1;
			if (depth === 0) return source.slice(bodyStart + 1, index);
		}
	}
	throw new Error(`Could not parse ${name}`);
}

test("opening a sidebar history selects a SessionRecord without creating an Agent", () => {
	const body = functionBody("openSidebarSession", sessionActionsSource);
	assert.match(body, /await refreshProjectSessions\(projectId, true\)/);
	assert.match(body, /commitSessionSelection\(projectId, record\.id, true\)/);
	assert.doesNotMatch(body, /listCatalog|bindSessionRuntime|createAgent\(/);
});

test("the history drawer uses the lazy Session open path", () => {
	assert.match(drawerSurfaceSource, /onOpenSession=\{/);
});

test("App routes project and Session selection through the command owner", () => {
	assert.match(appSource, /selectProject: selectProjectCommand/);
	assert.match(appSource, /selectSession: selectSessionCommand/);
	assert.match(appSource, /selectSessionCommand\(session\.projectId, session\.id, false\)/);
	// 重启/克隆后拉起新会话的路径已迁入 useSessionRunControl（App 只接线）
	assert.match(sessionRunControlSource, /selectSessionCommand\(projectId, targetSessionId, true\)/);
	// select 口只负责选中 + 交给统一的按需加载入口，「什么时候该扫、什么时候该跳过」
	// 的规则留在 ensureProjectCatalogLoaded 一处，不在 select 口重复一份（防止规则漂移）。
	// 侧栏 select 已迁入 useAppSidebarActions：命令入口以 selectProject 注入，选中后仍按需加载 catalog。
	assert.match(appSource, /select: \(projectId\) => \{\s*selectProject\(projectId\);[\s\S]*?ensureProjectCatalogLoaded\(projectId\);/);
	assert.match(
		appSource,
		/ensureProjectCatalogLoaded = useCallback\(\s*\(projectId: string, silent = false\) => \{[\s\S]*?if \(projects\.some\(\(project\) => project\.id === projectId && isRemoteProject\(project\)\)\) return;\s*const loadState = store\.get\(sessionCatalogLoadStateAtom\)\[projectId\];\s*if \(loadState\?\.status === "loading" \|\| loadState\?\.status === "ready"\) return;/,
	);
	assert.doesNotMatch(appSource, /setCurrentSessionId\(/);
});

test("first Session send is request-addressed and restores rejected snapshots", () => {
	assert.match(sessionSendSource, /requestId = crypto\.randomUUID\(\)/);
	assert.match(sessionSendSource, /options\.sendPrompt\(\{/);
	assert.match(sessionSendSource, /if \(ownsSendLock\) activeSendRequestIdsRef\.current\.set\(sourceSessionId, requestId\)/);
	assert.match(sessionSendSource, /activeSendRequestIdsRef\.current\.get\(sourceSessionId\) === requestId/);
	assert.match(composerSendGuardsSource, /result\.delivery === "unknown"/);
	assert.match(sessionSendSource, /\[message, current\]/);
	assert.match(sessionSendSource, /\.\.\.imageSnapshot, \.\.\.current/);
});

test("the dev workspace toolbar persists for inactive agents and the empty state", () => {
	// 轨迹浮层已下沉到每个会话表面，空会话与非聚焦会话都由同一挂载点承载。
	assert.match(sessionSurfaceSource, /<ConversationOutline[\s\S]*items=\{railItems\}/);
	// 导轨条目来自「已加载大纲 + 索引目录」的合并结果（S4），不再直接用 outlineItems。
	// 目录项先把索引 preview 归一成展示标题（directoryRailItems），再交给合并函数。
	assert.match(sessionSurfaceSource, /mergeOutlineRailItems\(\s*outlineItems\s*,\s*directoryRailItems\s*\)/);
	assert.doesNotMatch(sessionSurfaceSource, /hasActiveConversation/);
	// 工具开关统一由 SessionTabsBar 接收，终端目标可由 agent 或项目提供。
	assert.match(appSource, /const sessionToolActions: SessionToolAction\[\] = \[/);
	assert.match(appSource, /id: "terminal"/);
	assert.match(appSource, /toolActions=\{sessionToolActions\}/);
	// 空抽屉从启动页打开工具，已打开的工具由活动栏承载。两处均按设置和项目过滤 Git。
	assert.match(appSource, /const\s+drawerTabs\s*=\s*buildRightSidebarTabs\(rightSidebarInput\)/);
	assert.match(appSource, /<WorkspaceDrawerRail\s+tabs=\{drawerTabs\}/);
	assert.match(appSource, /const\s+launcherItems\s*=\s*buildRightSidebarLauncherItems\(rightSidebarInput\)/);
	assert.match(appSource, /<RightSidebarLauncher\s+items=\{launcherItems\}/);
	const { buildRightSidebarTabs, buildRightSidebarLauncherItems } = loadTsCommonJs("src/renderer/src/components/workspace/rightSidebarTabAssembly.tsx", {
		stubs: { "../../i18n": { t: (key) => key }, "./SideChatSplitPane": {}, "../motion/animated-badge": {} },
	});
	for (const [enableGit, activeProjectId, expected] of [
		[true, "project", ["files", "git", "browser"]],
		[false, "project", ["files", "browser"]],
		[true, undefined, ["files", "browser"]],
	]) {
		const input = { enableGit, activeProjectId, drawer: null, sideChat: { ids: [] }, sideTasks: { ids: [] }, rewindSupported: false };
		const tools = ["files", "git", "browser"];
		const launcher = buildRightSidebarLauncherItems({ ...input, openPanels: [] });
		assert.deepEqual(
			tools.filter((id) => launcher.some((item) => item.id === id && !item.disabled)),
			expected,
		);
		assert.deepEqual(
			Array.from(buildRightSidebarTabs({ ...input, openPanels: tools }), (tab) => tab.id),
			expected,
		);
	}
});

test("typing in the current Composer prewarms its runtime once", () => {
	assert.match(composerSource, /desktopApi\.sessions\.activateRuntime\(props\.sessionId\)/);
	assert.match(composerSource, /prewarmStartedForSessionRef/);
	assert.match(composerSource, /composer\.draft\.trim\(\)/);
	assert.match(composerSource, /composer\.attachments\.length === 0/);
});

test("forking a user message opens the new session as a permanent tab", () => {
	// fork 做于 Tab 栏之前：只刷新列表不切焦点/不登记，新会话会出现但点 Tab 对不上 runtime。
	// fork 结果统一交给会话工作区 chrome 登记永久 Tab，并切换到新会话。
	// 消息锚点与分支树条目共用同一生命周期，登记/切换不分叉为两条路径。
	assert.match(sessionHistoryMutationsSource, /const\s+forkFromUserMessage\s*=\s*useCallback\(\s*\(message:\s*ChatMessage\)\s*=>\s*runExplicitFork\(message,\s*message\.text,\s*message\.id,\s*message\.images\)/);
	assert.match(sessionHistoryMutationsSource, /const\s+forkAtEntry\s*=\s*useCallback\(\s*\(entryId:\s*string,\s*fallbackText:\s*string,\s*busyKey:\s*string,\s*images\?:\s*ImageContent\[\]\)\s*=>\s*runExplicitFork\(entryId,\s*fallbackText,\s*busyKey,\s*images\)/);
	assert.match(functionBody("runExplicitFork", sessionHistoryMutationsSource), /await\s+latest\.openReplacedRuntimeSession\(projectId,\s*targetSessionId\)/);
	assert.match(functionBody("openReplacedRuntimeSession", sessionRunControlSource), /registerOpenSession\(targetSessionId, "permanent"\)/);
	assert.match(functionBody("openReplacedRuntimeSession", sessionRunControlSource), /selectSessionCommand\(projectId, targetSessionId, true\)/);
	assert.match(functionBody("cloneAgentSession", sessionRunControlSource), /openReplacedRuntimeSession\(/);
});

test("active Agent identity is derived from the selected Session runtime", () => {
	assert.match(appSource, /const activeAgentId = useAtomValue\(activeAgentIdAtom\)/);
	assert.doesNotMatch(appSource, /setActiveAgentId/);
	assert.doesNotMatch(appSource, /useState<[^>]*>\([^)]*\).*activeAgentId/);
});

test("Session messages and composer render without an active Agent", () => {
	// 会话渲染由 currentSessionId 驱动（App 不再持有 hasActiveConversation 变量，
	// 该语义下沉到 SessionView 的 prop），无 active agent 时 composer 仍渲染；
	// 仅无消息的空会话例外——起始页（SessionStartSurface）在 timeline 内居中挂同一
	// ComposerArea，底部面板不重复渲染
	assert.match(sessionViewSource, /bottomComposerVisible && \([\s\S]*<ComposerArea[\s\S]*sessionId=\{sessionId\}/);
	assert.match(composerSource, /useSessionComposerController\(/);
	assert.match(composerSource, /sessionId=\{props\.sessionId\}/);
	// 消息来自当前会话 atom / 栏内 timeline，不再依赖 activeAgent 兜底；
	// 大纲/文件清单消费链（session-outline-atoms）仍以 currentSessionMessagesAtom 为源
	assert.match(outlineAtomsSource, /currentSessionMessagesAtom/);
	assert.doesNotMatch(appSource, /currentSession \|\| activeAgent/);
});
