import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { sessionIpcSource } from "./helpers/sessionIpcSources.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";

function loadTsModule(path, fileName, requireStub) {
	const output = ts.transpileModule(readFileSync(path, "utf8"), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
		fileName,
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(
		output,
		{
			module,
			exports: module.exports,
			JSON,
			Object,
			Set,
			Map,
			require: requireStub,
		},
		{ filename: fileName },
	);
	return module.exports;
}

function loadExpandedProjectsModule() {
	return loadTsModule("src/renderer/src/utils/sidebarExpandedProjects.ts", "sidebarExpandedProjects.ts", (specifier) => {
		throw new Error(`Unexpected import: ${specifier}`);
	});
}

function loadPillsModule() {
	return loadTsModule("src/renderer/src/sessionFilterPills.ts", "sessionFilterPills.ts", (specifier) => {
		throw new Error(`Unexpected import: ${specifier}`);
	});
}

function loadNavTabModule() {
	return loadTsModule("src/renderer/src/utils/sidebarNavTab.ts", "sidebarNavTab.ts", (specifier) => {
		throw new Error(`Unexpected import: ${specifier}`);
	});
}

function loadSharedSessionSortModule() {
	return loadTsModule("src/shared/sessionSort.ts", "sessionSort.ts", (specifier) => {
		throw new Error(`Unexpected import: ${specifier}`);
	});
}

function loadSessionSortModesModule() {
	return loadTsModule("src/renderer/src/sessionSortModes.ts", "sessionSortModes.ts", (specifier) => {
		if (specifier === "../../shared/sessionSort") return loadSharedSessionSortModule();
		throw new Error(`Unexpected import: ${specifier}`);
	});
}

function loadChildGroupStateModule() {
	return loadTsModule("src/renderer/src/utils/childGroupState.ts", "childGroupState.ts", (specifier) => {
		throw new Error(`Unexpected import: ${specifier}`);
	});
}

function loadSharedSidebarPagingModule() {
	return loadTsModule("src/shared/sidebarPaging.ts", "sidebarPaging.ts", (specifier) => {
		throw new Error(`Unexpected import: ${specifier}`);
	});
}

function loadControllerModule() {
	return loadTsModule("src/renderer/src/hooks/useSidebarController.ts", "useSidebarController.ts", (specifier) => {
		if (specifier === "react") return {};
		if (specifier === "jotai") return {};
		if (specifier === "../atoms") return {};
		if (specifier === "../utils/sidebarExpandedProjects") return loadExpandedProjectsModule();
		if (specifier === "../utils/sidebarNavTab") return loadNavTabModule();
		if (specifier === "../sessionFilterPills") return loadPillsModule();
		if (specifier === "../sessionSortModes") return loadSessionSortModesModule();
		if (specifier === "../utils/childGroupState") return loadChildGroupStateModule();
		if (specifier === "../../../shared/sidebarPaging") return loadSharedSidebarPagingModule();
		if (specifier === "./sidebar/useProjectSortMode") return {};
		throw new Error(`Unexpected import: ${specifier}`);
	});
}

test("source filters preserve all sources until the user narrows a project", () => {
	const { filterSidebarSessions, serializeSidebarSourceFilters, readSidebarSourceFilters } = loadControllerModule();
	const sessions = [{ source: "pi" }, { source: "codex" }, { source: "claude" }];
	assert.equal(filterSidebarSessions(sessions, null).length, 3);
	assert.deepEqual(filterSidebarSessions(sessions, new Set(["codex"])), [{ source: "codex" }]);
	const saved = new Map();
	const storage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
	storage.setItem("pideck-session-source-filter", serializeSidebarSourceFilters({ project: new Set(["pi", "codex"]) }));
	assert.deepEqual([...readSidebarSourceFilters(storage).project], ["pi", "codex"]);
});

test("sidebar filter attributes DSH/ACP sessions by backend, not by their pi source", () => {
	const { filterSidebarSessions } = loadControllerModule();
	const sessions = [
		{ id: "pi-1", source: "pi", backend: "pi" },
		{ id: "dsh-1", source: "pi", backend: "dsh" },
		{ id: "acp-1", source: "pi", backend: "acp" },
	];
	assert.equal(
		filterSidebarSessions(sessions, new Set(["pi"]))
			.map((s) => s.id)
			.join(","),
		"pi-1",
	);
	assert.equal(
		filterSidebarSessions(sessions, new Set(["dsh"]))
			.map((s) => s.id)
			.join(","),
		"dsh-1",
	);
	assert.equal(
		filterSidebarSessions(sessions, new Set(["acp"]))
			.map((s) => s.id)
			.join(","),
		"acp-1",
	);
	assert.equal(filterSidebarSessions(sessions, new Set(["pi", "dsh", "acp"])).length, 3);
});

test("legacy v1 filter storage migrates dsh/acp in for projects that included pi", () => {
	const { readSidebarSourceFilters } = loadControllerModule();
	const saved = new Map();
	const storage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
	// v1 格式：{ [projectId]: string[] | null }
	storage.setItem("pideck-session-source-filter", JSON.stringify({ project: ["pi", "codex"] }));
	assert.deepEqual([...readSidebarSourceFilters(storage).project].sort(), ["acp", "codex", "dsh", "pi"]);
	storage.setItem("pideck-session-source-filter", JSON.stringify({ project: ["codex"] }));
	assert.deepEqual([...readSidebarSourceFilters(storage).project], ["codex"]);
});

test("Sidebar controller derives catalog data from canonical atoms without a writable SessionSummary cache", () => {
	const source = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");
	assert.match(source, /useAtomValue\(sessionRecordsAtom\)/);
	assert.match(source, /useAtomValue\(sessionIdsByProjectAtom\)/);
	assert.match(source, /useAtomValue\(sidebarRuntimeAtom\)/);
	assert.doesNotMatch(source, /useState<[^>]*SessionSummary\[\]/);
});

test("Session tree keys use catalog SessionRecord identity, including child rows", () => {
	const source = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	const childRows = readFileSync("src/renderer/src/components/sidebar/SessionChildRows.tsx", "utf8");
	assert.match(source, /key=\{child\.session\.id\}/);
	// 子项身份同样按 catalog 会话 id，不用文件路径（路径在重命名/移动后会变）。
	assert.match(childRows, /key=\{record\.id\}/);
	assert.match(childRows, /key=\{`codex:\$\{session\.id\}`\}/);
	assert.doesNotMatch(source, /key=\{session\.filePath\}/);
	assert.doesNotMatch(source, /key=\{child\.session\.filePath\}/);
});

test("active sidebar rows use the bound catalog title before a transient AgentTab title", () => {
	const source = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	// 末尾 untitled 兜底：空标题不允许渲染成看不见的空横条（ACP 空标题反馈）
	assert.match(source, /const displayTitle = \(agentSession \? \("title" in agentSession \? agentSession\.title : agentSession\.name \|\| child\.agent\.title\) : child\.agent\.title\) \|\| t\("common\.untitled"\);/);
	assert.match(source, /<TitleScrollText text=\{displayTitle\} className="font-medium"/);
});

test("runtime context authorization uses the record binding instead of a same-path agent", () => {
	const { getBoundSidebarRuntimeAgent } = loadControllerModule();
	const catalog = {
		runtimeBySessionId: {
			"session-a": { agentId: "stale", status: "running" },
			"session-b": { agentId: "detached", status: "detached" },
			"session-c": { agentId: "live", status: "running" },
		},
		agents: [
			{ id: "stale", status: "closed", sessionPath: "C:/same.jsonl" },
			{ id: "same-path-but-unbound", status: "running", sessionPath: "C:/same.jsonl" },
			{ id: "detached", status: "running", sessionPath: "C:/other.jsonl" },
			{ id: "live", status: "running", sessionPath: "C:/live.jsonl" },
		],
	};
	assert.equal(getBoundSidebarRuntimeAgent(catalog, "session-a"), undefined);
	assert.equal(getBoundSidebarRuntimeAgent(catalog, "session-b"), undefined);
	assert.equal(getBoundSidebarRuntimeAgent(catalog, "session-c").id, "live");
	const source = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	const rowMenu = readFileSync("src/renderer/src/components/sidebar/sessionRowMenu.ts", "utf8");
	assert.match(source, /getBoundSidebarRuntimeAgent\(props\.controller\.catalog, child\.session\.id\)/);
	assert.match(rowMenu, /getBoundSidebarRuntimeAgent\(controller\.catalog, sessionId\)/);
	assert.doesNotMatch(source, /getAgentForSessionPath/);
	assert.doesNotMatch(rowMenu, /getAgentForSessionPath/);
});

test("request gate rejects stale menu results after a newer request or close", () => {
	const { createSidebarRequestGate } = loadControllerModule();
	const gate = createSidebarRequestGate();
	const menuA = gate.beginMenu();
	const menuB = gate.beginMenu();
	assert.equal(gate.isCurrentMenu(menuA), false);
	assert.equal(gate.isCurrentMenu(menuB), true);
	gate.cancelMenu();
	assert.equal(gate.isCurrentMenu(menuB), false);
	// RPC 日志弹窗自持数据订阅（打开/关闭只切换 agentId），不再需要独立请求门
	assert.equal(typeof gate.beginRpcLogs, "undefined");
});

test("unstarted drafts have an independent delete control and context menu", () => {
	const sessionTree = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	const content = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");
	const parts = readFileSync("src/renderer/src/components/sidebar/SidebarParts.tsx", "utf8");
	const components = readFileSync("src/renderer/src/components/sidebar/SidebarComponents.tsx", "utf8");
	const styles = readFileSync("src/renderer/src/styles/workspace.css", "utf8");

	assert.match(controller, /kind: "draft"/);
	// 草稿菜单判定收敛到共享 openSessionRowMenu（live runtime → Agent 菜单，无 live runtime 的草稿 → draft 菜单，
	// 其余 → session 菜单）；行为断言见 tests/sessionRowMenu.test.mjs。分组草稿行同样走这一入口。
	const groups = readFileSync("src/renderer/src/components/sidebar/SessionGroupsSection.tsx", "utf8");
	const rowMenu = readFileSync("src/renderer/src/components/sidebar/sessionRowMenu.ts", "utf8");
	assert.match(sessionTree, /draft-session-row/);
	assert.match(sessionTree, /onContextMenu=\{\(event\) => openSessionRowMenu\(props\.controller, event, props\.project\.id, session\.id, false\)\}/);
	assert.match(rowMenu, /session\.status === "draft" && !getBoundSidebarRuntimeAgent\(catalog, session\.id\)/);
	assert.match(groups, /shouldShowInlineDraftDelete\(session, props\.controller\.catalog\)/);
	assert.match(groups, /deleteDraft\(session\)/);
	assert.match(sessionTree, /<Button variant="ghost" size="icon"[\s\S]*className="draft-session-delete"/);
	assert.doesNotMatch(sessionTree, /<span className="project-action" role="button"/);
	assert.match(parts, /DraftSessionContextMenu/);
	assert.match(components, /export function DraftSessionContextMenu/);
	assert.match(content, /menu\?\.kind === "draft"/);
	assert.match(content, /onDeleteSession/);
	assert.match(content, /<DraftSessionContextMenu/);
	// draft 行布局改由 SessionTree Tailwind 承担（pure official P2-2）
	assert.match(sessionTree, /grid-cols-\[minmax\(0,1fr\)_2rem\]/);
	assert.match(styles, /\.draft-session-delete/);
});

test("session context menu exposes archive and restores refresh the manager project", () => {
	const components = readFileSync("src/renderer/src/components/sidebar/SidebarComponents.tsx", "utf8");
	const content = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	// 归档/删除族已从 App.tsx 迁至 hooks/sidebar/useSidebarArchiveActions.ts（域 owner）；App 只保留 sidebarActions 接线
	const app = readFileSync("src/renderer/src/hooks/sidebar/useSidebarArchiveActions.ts", "utf8");
	const appWiring = rendererAppSource;

	assert.match(components, /onArchiveSession: \(\) => void/);
	assert.match(components, /onSelect=\{props\.onArchiveSession\}/);
	assert.match(content, /actions\.sessions\.archive\(menu\.projectId, menuSession\)/);
	assert.match(content, /actions\.sessions\.unarchive\(archived, managerProject\.id\)/);
	// 恢复入口现在收**归档条目**（不是裸路径）：远端归档没有本机路径，必须由条目里的
	// `archivedRemoteSessionId` 决定走哪条通道（`restoreArchivedPiSession` 是唯一分流点）。
	// 归档/删除族已迁至 hooks/sidebar/useSidebarArchiveActions.ts（域 owner），App 只保留 action port
	// 接线；恢复实现可落在 hook（dev 结构）或 App 包装，但形状必须是「收条目 + 经唯一分流点」。
	const archiveSource = `${app}\n${appWiring}`;
	assert.match(archiveSource, /unarchiveSidebarSession\(archived: ArchivedPiSession, projectId = activeProjectId\)/);
	assert.match(archiveSource, /restoreArchivedPiSession\(archived, api\.sessions\)/);
	assert.match(appWiring, /await unarchiveSidebarSession\(archived, projectId\)/);
	assert.match(app, /archivedSessionsToastMessage\(/);
	assert.match(app, /ARCHIVED_SESSION_TOAST_MS/);
});

function appFunctionBlock(source, name, nextName) {
	// 定位不能假设两空格缩进（formatter 统一为 tab）；块边界用行首缩进无关的锚点。
	const start = source.search(new RegExp(`^[\\t ]*async function ${name}\\(`, "m"));
	const end = source.search(new RegExp(`^[\\t ]*async function ${nextName}\\(`, "m"));
	assert.notEqual(start, -1, `${name} implementation should be discoverable`);
	assert.notEqual(end, -1, `${nextName} boundary should be discoverable`);
	assert.ok(end > start, `${nextName} must come after ${name}`);
	return source.slice(start, end);
}

// 侧栏归档/删除与历史抽屉同一契约：先关 Tab 再清状态，并带走子 agent 树。
// 只 removeSessionState(session.id) 会在 currentSessionId 被清空后留下空态 Composer。
test("sidebar archive and delete dismiss nested subagent chats instead of leaving a composer", () => {
	const app = rendererAppSource;
	// 归档/删除族已迁至 hooks/sidebar/useSidebarArchiveActions.ts；App 只保留 chrome 接线
	const archiveHook = readFileSync("src/renderer/src/hooks/sidebar/useSidebarArchiveActions.ts", "utf8");
	const chrome = readFileSync("src/renderer/src/hooks/useSessionWorkspaceChrome.ts", "utf8");
	const ipc = sessionIpcSource;

	assert.match(chrome, /const closeTabs = useCallback\(\s*\(sessionIds: string\[\]\)/);
	assert.match(chrome, /closeTab = useCallback\(\s*\(sessionId: string\) => \{\s*closeTabs\(\[sessionId\]\)/);
	assert.match(app, /closeTabs: workspaceChrome\.closeTabs/);

	const batch = appFunctionBlock(archiveHook, "runSessionBatch(?:<[^>]*>)?", "refreshBatchProjects");
	assert.match(batch, /dismissSessionTree\(/, "batch session actions should dismiss the whole session tree");
	const remove = appFunctionBlock(archiveHook, "deleteSidebarSessions", "deleteSidebarSession");
	const archive = appFunctionBlock(archiveHook, "archiveSidebarSessions", "archiveSidebarSession");
	for (const [name, block] of [
		["delete", remove],
		["archive", archive],
	]) {
		assert.match(block, /runSessionBatch\(/, `${name} should go through the shared batch path`);
	}

	assert.match(ipc, /sessionsCatalogArchive[\s\S]*removeWithDescendants\(sessionId\)/);
	assert.match(ipc, /sessionsCatalogDelete[\s\S]*removeWithDescendants\(sessionId\)/);
});

test("worktree rows expose their child project context menu and loading projects keep a surface", () => {
	const worktree = readFileSync("src/renderer/src/components/sidebar/WorktreeTree.tsx", "utf8");
	const sessionTree = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");
	assert.match(worktree, /kind: "project",\s*projectId: childProject\.id/);
	assert.match(worktree, /className=\{cn\([\s\S]*worktree-workspace-header/);
	assert.match(worktree, /workspace-tree-row/);
	assert.match(worktree, /workspace-tree-expand/);
	assert.match(worktree, /workspace-tree-select/);
	assert.doesNotMatch(worktree, /toggleProjectExpanded/);
	assert.match(controller, /useAtomValue\(sessionCatalogLoadStateAtom\)/);
	assert.match(sessionTree, /catalogLoadStateByProject\[props\.project\.id\]\?\.status === "loading"/);
	assert.match(sessionTree, /displayedSessionIds\.has\(session\.id\)/);
	assert.match(sessionTree, /collectDisplayedSessionIds/);
	assert.match(sessionTree, /catalogLoading \|\| draftSessions\.length/);
	assert.match(sessionTree, /project-session-loading/);
});

test("sidebar expansion migration waits for authoritative settings before pruning projects", () => {
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");
	assert.match(controller, /if \(projects\.length === 0 \|\| !options\.settingsLoaded\) return;/);
	assert.match(controller, /commitExpandedProjectIds\(pruned\)/);
});

test("Sidebar leaf remains independent from App and keeps RPC logging query local", () => {
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");
	const content = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	assert.doesNotMatch(controller, /App\.tsx/);
	assert.doesNotMatch(content, /from "\.\.\/\.\.\/App"/);
	assert.match(controller, /getRpcLogging/);
	assert.match(controller, /setAgentRpcLoggingById/);
	// 日志面板迁到右侧抽屉：侧栏只留打开命令，不再挂查看器组件
	assert.doesNotMatch(content, /RpcLogViewer/);
	assert.match(content, /SessionManagerModal/);
	assert.match(content, /WorktreeCreateDialog/);
});

test("AppSidebar owns the controller while App keeps business actions as ports", () => {
	const app = rendererAppSource;
	const root = readFileSync("src/renderer/src/components/sidebar/AppSidebar.tsx", "utf8");
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
	assert.doesNotMatch(app, /useSidebarController/);
	assert.match(root, /const controller = useSidebarController\(/);
	assert.match(root, /getRpcLogging: props\.actions\.rpc\.getLogging/);
	assert.match(root, /controller=\{controller\}/);
	assert.match(app, /const sidebarActions: SidebarActions/);
	assert.match(app, /useAtomValue\(sidebarExpandedProjectIdsAtom\)/);
	assert.match(controller, /useAtom\(sidebarExpandedProjectIdsAtom\)/);
	assert.match(projectTree, /const canDragProjects = props\.controller\.projectSortMode === "manual" && !props\.controller\.search\.trim\(\);/);
	assert.match(projectTree, /if \(!canDragProjects\) return;/);
});

test("sidebar uses the dev-style source filter overlay and anonymous Session entry", () => {
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
	const sessionTree = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	const content = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");
	// 新建菜单收敛在 SessionTabsBar 的本地 NewSessionMenu（sidebar 同名孤儿组件已删）；
	// 匿名会话入口保留在侧栏项目右键菜单。
	const header = readFileSync("src/renderer/src/components/session/SessionHeader.tsx", "utf8");
	assert.doesNotMatch(projectTree, /sourceFilterOpenProjectId|session-source-filter-menu/);
	assert.match(projectTree, /sourceFilter !== null/);
	// 匿名会话入口：项目右键菜单（SidebarContent）保留 createAnonymous 调用
	assert.match(content, /createAnonymous\(menuProject\.id\)/);
	assert.match(content, /SessionSourceFilterMenu/);
	assert.match(controller, /toggleSourceFilter/);
	assert.match(sessionTree, /anonymous-indicator/);
	// Agent 行与会话的绑定统一走 resolveBoundSession（deckSessionId 优先，判 sessionPath 真值）
	assert.match(sessionTree, /resolveBoundSession\(child\.agent, props\.sessions, props\.controller\.catalog\.runtimeBySessionId\)/);
	assert.match(header, /anonymous-badge/);
});

test("Chat section keeps an independent collapse control after the parent project row is hidden", () => {
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
	const chatSection = projectTree.slice(projectTree.indexOf("const chatProjects"), projectTree.indexOf("    {workspaceProjects.length > 0"));

	// 内置 Chat 没有可点击的父项目行，折叠入口必须外露为显式按钮（否则展开后无法从标题栏恢复）。
	assert.match(chatSection, /isProjectCollapsed\(project\.id\)/);
	assert.match(chatSection, /aria-expanded=\{!collapsed\}/);
	assert.match(chatSection, /onClick=\{\(\) => props\.controller\.toggleProject\(project\.id\)\}/);
	assert.match(chatSection, /title=\{collapsed \? t\("app\.projectExpand"\) : t\("app\.projectCollapse"\)\}/);
	// 箭头随折叠态旋转（#387）：展开/折叠共用同一个静态图标时，用户无法区分「列表为空」与「分组被收起」。
	assert.match(chatSection, /<ChevronRight\s+size=\{14\}\s+className=\{cn\("transition-transform", !collapsed && "rotate-90"\)\}/);
	// 显式「+ 新建会话」按钮外露（最常用入口），匿名会话收进 ⋯ 项目菜单
	assert.match(chatSection, /aria-label=\{t\("app\.newNormalSession"\)\}/);
	assert.match(chatSection, /void props\.actions\.sessions\.createDraft\(project\.id\)/);
	// 匿名/目录设置等低频操作集中在 ⋯ 完整项目菜单（openMenu kind: "project"）
	assert.match(chatSection, /openMenu\(\{ kind: "project", projectId: project\.id/);
	assert.match(chatSection, /aria-label=\{t\("sidebar\.moreActions"\)\}/);
	assert.doesNotMatch(chatSection, /createAnonymous\(project\.id\)/);
	assert.doesNotMatch(chatSection, /changeChatPath/);
	// 新建 DSH 会话入口已收敛到会话内的后端选择器，Chat 标题栏不再提供独立机器人按钮
	assert.doesNotMatch(chatSection, /createDraftDsh\(project\.id\)/);
	assert.doesNotMatch(chatSection, /t\("app\.projectNewDshAgent"\)/);
	assert.match(chatSection, /<CollapseMotion\s+open=\{!collapsed\}[\s\S]*?<SessionTree/);
});

test("Projects section header provides batch collapse and refresh-all actions", () => {
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
	const sidebarContent = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	const app = rendererAppSource;
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");

	// 标题栏全部折叠/展开按钮外露，调用 controller 的批量切换，并给出折叠/展开文案。
	assert.match(projectTree, /toggleCollapseAllProjects\(\)/);
	assert.match(projectTree, /anyWorkspaceExpanded/);
	assert.match(projectTree, /title=\{anyWorkspaceExpanded \? t\("app\.projectCollapseAll"\) : t\("app\.projectExpandAll"\)\}/);
	assert.match(projectTree, /<ChevronsDownUp size=\{14\} aria-hidden="true" \/>/);
	// 显式「+ 添加项目」按钮外露（最常用入口）：本地/远端两个真实入口收进同一个菜单触发器，
	// 触发器仍带「添加项目」的 aria-label（已抽到 AddProjectMenu），侧栏仍经 action port 回调本地添加。
	assert.match(projectTree, /<AddProjectMenu onAddLocal=\{\(\) => void props\.actions\.projects\.add\(\)\} \/>/);
	assert.match(projectTree, /void props\.actions\.projects\.add\(\)/);
	const addProjectMenu = readFileSync("src/renderer/src/components/sidebar/AddProjectMenu.tsx", "utf8");
	assert.match(addProjectMenu, /aria-label=\{t\("app\.addProject"\)\}/);
	// 目录存在性重扫是低频维护动作：放入 ⋯ 菜单，并经窄 action port 回到 App/hook。
	assert.match(projectTree, /<DropdownMenuItem onSelect=\{\(\) => void props\.actions\.projects\.refreshAll\(\)\}>/);
	assert.match(projectTree, /t\("app\.projectRefreshAll"\)/);
	assert.match(projectTree, /<RefreshCw className="size-3\.5" aria-hidden="true" \/>/);
	assert.match(sidebarContent, /refreshAll: \(\) => Promise<void>;/);
	assert.match(app, /refreshAll: refreshAllProjects/);
	// 搜索无结果/清单为空时仍保留刷新入口，不能因 workspaceProjects.length === 0 隐藏维护动作。
	const emptySection = projectTree.slice(projectTree.indexOf("{workspaceProjects.length === 0"));
	assert.match(emptySection, /props\.actions\.projects\.refreshAll\(\)/);
	// controller 批量切换只作用于根工作区项目（排除 chat 与 worktree 子项目）。
	assert.match(controller, /toggleCollapseAllProjects/);
	assert.match(controller, /project\.kind !== "chat" && !project\.worktreeParentId/);
});

test("narrow project tree keeps root names from losing avoidable width", () => {
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");

	// 工作区根节点需要保留折叠层级，但不应把标题栏和名称再向右推一档；
	// 展开后的 SessionTree 不在这里断言，避免改变会话层级的视觉语义。
	// 赋值右侧/尾随空格可能被格式化调整：用 \s* 与容错字符类。
	assert.match(projectTree, /treeRowClass =\s*"[^"]*items-center[^"]*px-1 /);
	// 根节点名称行保留宽度让位类，仅手动排序且未搜索时显示拖拽光标。
	assert.match(projectTree, /"flex min-w-0 flex-1 select-none items-center gap-1 py-0 pr-1 text-left"/);
	assert.match(projectTree, /canDragProjects && "cursor-grab active:cursor-grabbing"/);
	// Chat 无标题父块：工具行保持 px-1 pb-1，sticky 附加样式不改变根名称可用宽度
	assert.match(projectTree, /className=\{cn\("flex items-center justify-between px-1 pb-1", stickyHeader && stickyGroupHeaderClass\)\}/);
});

test("ProjectTree shows the project directory name like the dev reference", () => {
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
	const rendererUtils = readFileSync("src/renderer/src/rendererUtils.ts", "utf8");
	// 显示名解析已收敛到 rendererUtils 单一来源（含重命名别名逻辑，见 projectDisplayName.test.mjs）；
	// ProjectTree 直接复用，保证侧栏/面包屑/搜索处处一致。
	assert.match(projectTree, /import \{ displayProjectDirectoryName, isChatProject \} from "\.\.\/\.\.\/rendererUtils"/);
	assert.match(projectTree, /const projectDirectoryName = displayProjectDirectoryName\(project\)/);
	assert.match(rendererUtils, /export function displayProjectDirectoryName\(project: Project\)/);
	// 显示名解析按 location 取路径：本机用 project.path，远端用 locator.remotePath（远端没有本机 path）。
	assert.match(rendererUtils, /isLocalProject\(project\) \? project\.path : project\.locator\.remotePath/);
	// 悬浮路径气泡已移除（仅能展示不能复制，且 bug 多）；项目行直接渲染目录名。
	assert.doesNotMatch(projectTree, /<PathTooltip/);
	assert.doesNotMatch(projectTree, /PathTooltip/);
	assert.match(projectTree, /\{projectDirectoryName\}/);
	assert.match(projectTree, /const relatedProjects = controller\.catalog\.projects\.filter/);
	assert.match(projectTree, /const rootProjectSessions = props\.controller\.catalog\.sessionsByProject\[project\.id\]/);
	assert.doesNotMatch(projectTree, /project-running-badge|project-session-count/);
});

test("sidebar uses one persisted project accordion without duplicating current project details", () => {
	const content = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
	const sessionTree = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");

	// SidebarContent owns one scroll surface only; every project and its content
	// are rendered together by ProjectTree instead of duplicating the selection below.
	assert.match(content, /conversation-list min-h-0 flex-1 overflow-x-hidden overflow-y-auto/);
	assert.match(content, /currentProjectId=\{currentRootProject\?\.id\}/);
	assert.doesNotMatch(content, /max-h-\[38%\]|<WorktreeTree|<SessionTree/);
	// 选中高亮只画在会话叶子上，不再把 selectedProjectId 传给工作区行。
	assert.doesNotMatch(content, /selectedProjectId/);

	// 项目主行与左侧箭头都可以展开/折叠；名称点击同时保持选择项目语义。
	assert.match(projectTree, /toggleProject\(project\.id\)/);
	assert.match(projectTree, /props\.actions\.projects\.select\(project\.id\)/);
	assert.doesNotMatch(projectTree, /setProjectExpanded\(project\.id, true\)/);
	assert.match(projectTree, /project\.worktreeEnabled[\s\S]*<WorktreeTree/);
	assert.match(projectTree, /<SessionTree/);
	assert.match(projectTree, /<CollapseMotion\s+open=\{!collapsed\}/);
	assert.doesNotMatch(projectTree, /grouped=|grouped\n/);

	// main 简单语义：项目下统一列表，不再拆“运行中/历史会话”分组标题；
	// Tab 栏同款状态点绑定具体 Agent/历史会话行，不显示项目级数量徽标。
	assert.doesNotMatch(sessionTree, /runningChildren|historyChildren|renderGroupLabel/);
	assert.doesNotMatch(sessionTree, /app\.sidebarActiveSessions/);
	assert.doesNotMatch(sessionTree, /app\.sidebarHistory/);
	// 易碎点：未启动的 catalog Agent/无 runtime 的会话行不得渲染状态点；
	// 已启动的会话行复用 Tab 栏蓝/黄/红状态点，而不是回退到项目头像。
	assert.doesNotMatch(sessionTree, /\?\? \"bg-muted-foreground\/50\"/);
	assert.doesNotMatch(sessionTree, /\?\? \"bg-border\"/);
	// 状态点实现提取到 SidebarStatusDot（项目树 / 分组树共用一套 label/脉动），调用点绑定具体 Agent/会话。
	const statusDot = readFileSync("src/renderer/src/components/sidebar/SidebarStatusDot.tsx", "utf8");
	assert.match(statusDot, /function SessionRuntimeStatusDot/);
	assert.match(statusDot, /if \(!dotClass\) return null/);
	assert.match(statusDot, /sessionStatusDotClass\(props\.status\)/);
	assert.match(sessionTree, /<SessionRuntimeStatusDot status=\{child\.agent\.status\} \/>/);
	assert.match(sessionTree, /<SessionRuntimeStatusDot status=\{runtimeSnapshot\?\.status\} \/>/);
	assert.match(sessionTree, /display\.visibleChildren\.map\(renderChild\)/);
	// 子项分组（关联子会话 + 子智能体）统一交给 SessionChildRows，父行不再各自渲染两套。
	assert.match(sessionTree, /<SessionChildBranch[\s\S]*?codexSubagents=\{child\.codexSubagents\}[\s\S]*?piSubagents=\{child\.piSubagents\}/);
});

test("sidebar splits Chats/Projects by navTab without duplicating list logic", () => {
	const content = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");

	// 分段切换入口：SidebarContent 的 Tabs 按 controller.navTab 驱动，值经 parseSidebarNavTab 收窄
	assert.match(content, /value=\{controller\.navTab\}/);
	assert.match(content, /parseSidebarNavTab\(value\)/);
	assert.match(content, /value="chats"/);
	assert.match(content, /value="projects"/);
	// ProjectTree 按 navTab 分流：active 渲染活动 Agent 页，chats 渲染 Chat 区，projects 渲染项目区。
	// 分组只出现在「聊天 / 项目」两个栏目，且各自只列本栏目范围的会话（活动栏目不挂分组）。
	// 所以按「分支切片」断言：切出 active / chats / projects 三段，逐个校验内容落在自己那段里。
	const activeAt = projectTree.indexOf('navTab === "active" ? (');
	const chatsAt = projectTree.indexOf('navTab === "chats" ? (');
	const projectsAt = projectTree.search(/\)\s*:\s*\(\s*\n\s*projectsSection/);
	assert.ok(activeAt > -1 && chatsAt > activeAt && projectsAt > chatsAt, "navTab 三分支（active / chats / projects）缺失或顺序改变");
	const activeBranch = projectTree.slice(activeAt, chatsAt);
	const chatsBranch = projectTree.slice(chatsAt, projectsAt);
	const projectsBranch = projectTree.slice(projectsAt);
	assert.match(activeBranch, /<ActiveSessionsTree[^>]*currentSessionId=\{props\.currentSessionId\}/, "active 分支应渲染活动会话树");
	assert.doesNotMatch(activeBranch, /groupsSection/, "活动栏目不挂分组（活动/最近会话本就是跨项目的实时视图）");
	assert.match(chatsBranch, /\{chatGroupsSection\}/, "chats 分支应挂聊天范围的分组区");
	assert.match(chatsBranch, /\{chatSection\}/, "chats 分支应渲染 Chat 区");
	assert.doesNotMatch(chatsBranch, /<ActiveSessionsTree/, "chats 分支不得重复渲染活动会话树");
	assert.match(projectsBranch, /projectsSection/, "projects 分支应渲染项目区");
	assert.doesNotMatch(projectsBranch, /<ActiveSessionsTree|\{chatSection\}/, "projects 分支不得夹带活动树 / Chat 区");
	// 两份节点用同一份数据按栏目裁剪：聊天只取 Chat 项目，项目只取工作区项目。
	assert.match(projectTree, /buildSessionGroupNodes\(sessionGroups, sessionRecords, projectsById, "chat"\)/);
	assert.match(projectTree, /buildSessionGroupNodes\(sessionGroups, sessionRecords, projectsById, "project"\)/);
	assert.match(projectTree, /<SessionGroupsSection\s+nodes=\{chatSessionGroupNodes\}[^>]*\bscope="chat"/);
	assert.match(projectTree, /<SessionGroupsSection\s+nodes=\{projectSessionGroupNodes\}[^>]*\bscope="project"/);
	assert.match(projectTree, /const chatSection = chatProjects\.map/);
	assert.match(projectTree, /const projectsSection = \(/);
	// 两区都不复制列表逻辑：会话树/项目行只出现一份
	assert.match(projectTree, /renderProject/);
	// controller 暴露 navTab + setNavTab
	assert.match(controller, /navTab: SidebarNavTab;/);
	assert.match(controller, /setNavTab: \(tab: SidebarNavTab\) => void/);
	// 光学对齐：品牌行字标 x=40 与动作行（px-2 + 16px 图标 + gap-2）同一基准；分段图标同 16px。
	const appSidebar = readFileSync("src/renderer/src/components/sidebar/AppSidebar.tsx", "utf8");
	assert.match(appSidebar, /pl-\[max\(0\.9375rem,var\(--traffic-lights-width,0px\)\)\]/);
	assert.match(appSidebar, /\[&_\.brand-lockup\]:gap-\[7px\]/);
	assert.match(content, /className=\{ACTION_ROW_CLASS\}/);
	assert.match(content, /className="size-4 shrink-0"/);
});

test("分组隐藏覆盖运行时 agent 行，分组行展示运行状态", () => {
	const sessionTree = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	const childRows = readFileSync("src/renderer/src/components/sidebar/SessionChildRows.tsx", "utf8");
	const groups = readFileSync("src/renderer/src/components/sidebar/SessionGroupsSection.tsx", "utf8");
	const statusDot = readFileSync("src/renderer/src/components/sidebar/SidebarStatusDot.tsx", "utf8");

	// 运行中的会话在项目列表里是 agent 行：已入组时与历史行同口径隐藏，
	// 否则任务跑起来后项目列表会再冒出一条同名行，看起来像分组没生效。
	assert.match(sessionTree, /\.filter\(\(agent\) => !shouldHideGroupedSession\(agent\.deckSessionId, props\.groupedSessionIds, search\)\)/);
	// 状态点只有一套实现（项目树 / 分组树共用），不在 SessionTree 内重复。
	assert.equal((sessionTree.match(/renderRuntimeStatusDot/g) ?? []).length, 0, "状态点实现应已提取到 SidebarStatusDot");
	// 子项行的状态点同样只走共享组件（关联子会话可能带失败/运行态）。
	assert.match(childRows, /<SessionRuntimeStatusDot status=\{props\.status\} \/>/);
	assert.match(statusDot, /export function SessionRuntimeStatusDot/);
	// agent 行被隐藏后，分组行就是该会话唯一的运行态入口（读同一 runtimeBySessionId 快照，走共享 SessionRuntimeStatusDot）。
	assert.match(groups, /runtimeBySessionId\[session\.id\]/);
	assert.match(groups, /<SessionRuntimeStatusDot\s+status=\{runtimeSnapshot\?\.status\}\s+\/>/);
});

test("sidebar nav rail stretches its tabs across the full width", () => {
	const content = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	// beUI pill 的 trigger 外包了一层 <div className="relative">（承载 layoutId 指示器），
	// 它才是轨道内的 flex item；只在 TabsTrigger 上写 w-full 只能撑满包层自身，
	// 侧栏拉宽时右侧会留空轨（对比下方 Dock 的 w-full justify-between 分发）。
	assert.match(content, /<TabsList[\s\S]{0,200}\[&>div\]:flex-1/);
	assert.match(content, /<TabsList[\s\S]{0,200}\[&>div\]:min-w-0/);
	// 三档 trigger 都要可收缩（min-w-0 + overflow-hidden），否则窄侧栏会被 nowrap 文案顶开。
	// 图标 16px 与动作行同档，间距/内距收敛使三段与上方动作行共用同一光学尺度。
	assert.equal((content.match(/className=\{cn\("w-full min-w-0 gap-1\.5 overflow-hidden px-1\.5 py-1 text-xs"/g) ?? []).length, 3);
	// 文案截断兜底（窄侧栏 / 英文长标签）：标签必须在 truncate span 内，裸文本会溢出胶囊。
	assert.equal((content.match(/<span className="truncate">\{t\("app\.sidebar(?:Active|Chats|Projects)"\)\}<\/span>/g) ?? []).length, 3);
});

test("expanded children can be collapsed back via sidebar controller", () => {
	const controller = readFileSync("src/renderer/src/hooks/useSidebarController.ts", "utf8");
	const sessionTree = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");

	// 收起 = 删除该项目的显式计数（回落到默认页大小），与 showMoreChildren 配对。
	assert.match(controller, /collapseChildren/);
	assert.match(controller, /delete next\[projectId\]/);
	// 展开过「查看更多」（存在显式计数）才显示收起入口，避免无谓的收起按钮。
	assert.match(controller, /hasExpandedChildren/);
	assert.match(controller, /visibleChildCountByProject\[projectId\] !== undefined/);
	// 还有隐藏项时也必须同时保留「查看更多」和「收起」，不能等到全部加载完才出现收起。
	assert.match(sessionTree, /const canCollapseChildren = props\.controller\.hasExpandedChildren\(props\.project\.id\)/);
	assert.match(sessionTree, /display\.hiddenChildCount > 0 \|\| canCollapseChildren/);
	assert.match(sessionTree, /const showMoreLabel = props\.nested[\s\S]*?app\.projectShowMoreChildren/);
	assert.match(sessionTree, /display\.hiddenChildCount > 0 && \([\s\S]*?onClick=\{props\.onShowMore/);
	assert.match(sessionTree, /canCollapseChildren && \([\s\S]*?collapseChildren\(props\.project\.id\)/);
	assert.match(sessionTree, /<ChevronUp size=\{12\}/);
	assert.match(sessionTree, /app\.projectCollapseChildren/);
	// 双语文案同步。
	assert.match(zh, /"app\.projectCollapseChildren": "收起"/);
	assert.match(en, /"app\.projectCollapseChildren": "Collapse"/);
});

test("show-more row inlines the count after the verb instead of floating it at the far right (#491)", () => {
	const sessionTree = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");

	// 可见文字：无计数的动词文案（复用 common.showMore），条数在 JSX 里紧跟其后内联成「查看更多 (12)」。
	assert.match(sessionTree, /const showMoreText = props\.nested \? showMoreLabel : t\("common\.showMore"\)/);
	assert.match(sessionTree, /\{!props\.nested && <span className="shrink-0 tabular-nums">\(\{display\.hiddenChildCount\}\)<\/span>\}/);
	// 回归 #491：数字不再用 ml-auto 推到按钮最右——ghost 无边框下紧贴「收起」，被读成「收起 12 项」或时间戳。
	assert.doesNotMatch(sessionTree, /ml-auto shrink-0 pl-1\.5 tabular-nums/);

	// 完整句子（含数字）仍用于 title/aria-label 的无障碍与悬停提示。
	assert.match(sessionTree, /const showMoreLabel = props\.nested[\s\S]*?app\.projectShowMoreChildren/);
	assert.match(zh, /"app\.projectShowMoreChildren": "查看更多 \{count\}"/);
	assert.match(en, /"app\.projectShowMoreChildren": "Show \{count\} more"/);

	// 嵌套文案（数字在句中：「还有 12 个会话…」）不拆数字，否则会出现「还有 个会话…」这种断句。
	// formatter 会把单元素三元/逻辑渲染的包裹括号去掉：断言只锁 !props.nested 门控。
	assert.match(sessionTree, /\{!props\.nested && \(?/);
	assert.match(sessionTree, /session-more-btn/);
});

test("activity page keeps failed/stopped agents visible (error/closed)", () => {
	const activeTree = readFileSync("src/renderer/src/components/sidebar/ActiveSessionsTree.tsx", "utf8");
	// 活动页是 runtime 会话入口：catalog 只含 runtime 绑定的 Agent（detached 已被排除），
	// 因此不能按 isLiveRuntimeStatus 过滤——否则 error/closed 的失败会话在活动页消失。
	assert.doesNotMatch(activeTree, /isLiveRuntimeStatus\(agent\.status\)/);
	// 终态 Agent 仍以状态点区分（error=红点），行主体与 live 行共用同一渲染路径。
	// 色点走共享 SidebarStatusDot（状态→颜色仍是 sessionStatusDotClass，见 agentListDisplay）；
	// 组件只在「没有色点语义」时整格不渲染，closed/detached 不再留空占位（#390）。
	assert.match(activeTree, /<SidebarStatusDot status=\{agent\.status\} \/>/);
	// 右键/重启入口不区分 live：失败会话也能从活动页菜单重启。
	assert.match(activeTree, /openMenu\(\{ kind: "agent", agentId: agent\.id/);
});

test("终态会话行的会话菜单保留「关闭 Agent」入口（不按 live 判据裁掉）", () => {
	// 回归（2026-10）：会话行用 getBoundSidebarRuntimeAgent 选菜单类型，而该函数把
	// error/closed 当「非 live」，报错会话因此退回会话菜单、丢掉「关闭 Agent」——
	// 恰好是最需要它的状态。修复：会话菜单补该入口，按「有 agentId 绑定」注入。
	const components = readFileSync("src/renderer/src/components/sidebar/SidebarComponents.tsx", "utf8");
	const content = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");
	const sessionMenu = components.slice(components.indexOf("export function SessionContextMenu"));

	assert.match(sessionMenu, /onCloseAgent\?:\s*\(\)\s*=>\s*void;/);
	assert.match(sessionMenu, /title=\{t\("menu\.closeAgentHint"\)\}/);
	assert.match(sessionMenu, /\{t\("menu\.closeAgent"\)\}/);
	assert.match(sessionMenu, /onSelect=\{props\.onCloseAgent\}/);
	// 归档入口不能被顶掉（agent 菜单没有归档，会话菜单必须保留）
	assert.match(sessionMenu, /onSelect=\{props\.onArchiveSession\}/);

	// 注入判定只看「有绑定」，不复用 RPC 日志的 live 判据
	const boundStart = content.indexOf("const boundAgentForSession");
	assert.ok(boundStart > 0, "SidebarContent 必须有独立的绑定判定");
	const boundBlock = content.slice(boundStart, boundStart + 400);
	assert.match(boundBlock, /runtimeBySessionId\[sessionId\]\?\.agentId/);
	assert.doesNotMatch(boundBlock, /getBoundSidebarRuntimeAgent/);
	assert.match(content, /onCloseAgent=\{\s*menuSessionBoundAgent/);

	// 草稿会话行同一缺口：报错草稿也走草稿菜单，必须同样保留入口
	const draftMenu = components.slice(components.indexOf("export function DraftSessionContextMenu"), components.indexOf("export function SessionContextMenu"));
	assert.match(draftMenu, /onCloseAgent\?:\s*\(\)\s*=>\s*void;/);
	assert.match(draftMenu, /onSelect=\{props\.onCloseAgent\}/);
	assert.match(content, /onCloseAgent=\{\s*menuDraftBoundAgent/);
});
