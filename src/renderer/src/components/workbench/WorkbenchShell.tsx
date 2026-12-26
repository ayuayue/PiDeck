import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useMemo, type ComponentProps, type ReactNode, type RefObject } from "react";
import { isRemoteProject } from "../../../../shared/projectLocation";
import type { AgentTab, AppInfo, AppSettings, Project, SessionRecord } from "../../../../shared/types";
import { rightSidebarQuickBarPrefsAtom, toggleQuickBarPanelAtom } from "../../atoms/right-sidebar-atoms";
import { desktopApi as api } from "../../desktopApi";
import type { useDrawerPorts } from "../../hooks/useDrawerPorts";
import type { useQuickTask } from "../../hooks/useQuickTask";
import type { useScratchPad } from "../../hooks/useScratchPad";
import type { SideChatController } from "../../hooks/useSideChat";
import type { SideTaskController } from "../../hooks/useSideTasks";
import type { useSessionHistoryMutations } from "../../hooks/useSessionHistoryMutations";
import type { useSessionFileLinks } from "../../hooks/workspace/useSessionFileLinks";
import type { WorkspaceDrawerPanel, useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { t } from "../../i18n";
import type { NoticeKind } from "../../utils/notice";
import { AppBootstrap } from "../app/AppBootstrap";
import { AppShell } from "../app/AppShell";
import { QuickTaskSurface } from "../app/QuickTaskSurface";
import { WallpaperVideoLayer } from "../app/wallpaper/WallpaperVideoLayer";
import { MiniOverlaySurface } from "../mini-overlay/MiniOverlaySurface";
import { ChatSessionPane } from "../session/ChatSessionPane";
import { FileLinkBaseProvider } from "../session/FileLinkBase";
import { SessionPaneServicesProvider, type SessionPaneServices } from "../session/SessionPaneServices";
import { DrawerSurface } from "../workspace/DrawerSurface";
import { RightSidebarLauncher } from "../workspace/RightSidebarLauncher";
import { WorkspaceDrawerRail } from "../workspace/WorkspaceDrawerRail";
import { buildRightSidebarLauncherItems, buildRightSidebarTabs, getAvailableRightSidebarPanels } from "../workspace/rightSidebarTabAssembly";

type DrawerWorkspace = ReturnType<typeof useWorkspacePanels>;
type DrawerPorts = ReturnType<typeof useDrawerPorts>;
type ScratchPadController = ReturnType<typeof useScratchPad>;
type QuickTaskController = ReturnType<typeof useQuickTask>;
type SessionFileLinks = ReturnType<typeof useSessionFileLinks>;
type SessionHistoryMutations = ReturnType<typeof useSessionHistoryMutations>;

/** 右栏：开合控制器、当前面板与各面板 ports（DrawerSurface 要的整组）。 */
type WorkbenchDrawerSlot = {
	workspace: DrawerWorkspace;
	drawer: WorkspaceDrawerPanel | null;
	drawerCollapsed: boolean;
	drawerWidth: number;
	drawerPorts: DrawerPorts;
	scratchPad: ScratchPadController;
	sideTasks: SideTaskController;
	sideChat: SideChatController;
	forkAtEntry: SessionHistoryMutations["forkAtEntry"];
};

/** AppShell 内除右栏之外，由 App 注入的分区节点与会话级 ports。 */
type WorkbenchPaneSlots = {
	bootstrapProps: ComponentProps<typeof AppBootstrap>;
	quickTask: QuickTaskController;
	sessionPaneServices: SessionPaneServices;
	chatPaneRef: RefObject<HTMLElement | null>;
	terminalRowHeight: number;
	workbenchContentWidth: number;
	sidebarContentNode: ReactNode;
	chatPaneContentNode: ReactNode;
};

export interface WorkbenchShellProps {
	/**
	 * 身份：这层外壳绑定的代理/项目/会话快照 + 两个全局快照（设置、平台信息）。
	 * FileLinkBaseProvider 的兜底 cwd、mini 浮窗的项目上下文都从这取；外壳自己不订阅 atom。
	 */
	identity: {
		activeAgent?: AgentTab;
		activeProject?: Project;
		activeProjectId?: string;
		currentSession?: SessionRecord;
		currentSessionId?: string;
		projects: Project[];
		settings: AppSettings;
		appInfo: AppInfo;
	};
	/**
	 * chrome 开关：外壳长什么样——三形态（simple / compact / 常规）、左右两栏的尺寸与折叠、
	 * 抽屉当前面板，以及注入的分区节点。
	 */
	chrome: {
		simpleMode: boolean;
		listCollapsed: boolean;
		listWidth: number;
		drawer: WorkbenchDrawerSlot;
		panes: WorkbenchPaneSlots;
		/** 检查点/分支树面板的能力门控：非 pi 后端不声明 rewind。 */
		rewindSupported: boolean;
		/** RPC 日志 Tab 的目标 agent id：为空时该 Tab 不出现（门控计算见 App 的 rpcLogTabTargetAgentId）。 */
		rpcLogTabTargetAgentId?: string;
	};
	/** 事件入口：外壳自身的尺寸/折叠开关、抽屉动作，以及 App 注入的会话创建/选中回调。 */
	events: {
		showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
		setListCollapsed: (collapsed: boolean) => void;
		setListWidth: (width: number) => void;
		setDrawerCollapsed: (collapsed: boolean) => void;
		setDrawerWidth: (width: number) => void;
		toggleListCollapsed: () => void;
		toggleRightDrawer: () => void;
		handleToolDrawerAction: SessionFileLinks["handleToolDrawerAction"];
		focusSessionPane: (sessionId: string) => void;
		createSessionDraftWithTab: ComponentProps<typeof MiniOverlaySurface>["onCreateSession"];
		openSidebarSessionByIdWithTab: ComponentProps<typeof MiniOverlaySurface>["onOpenSession"];
	};
	/** AppShell 内、抽屉内容之后的应用级浮层（文件菜单 / 弹窗族），由 App 组合后注入。 */
	children?: ReactNode;
	/** AppShell 之外的根级常驻弹窗（命令面板 / 数据环境 / CUA 审批）。 */
	rootDialogs?: ReactNode;
}

/**
 * 工作台外壳装配层：身份绑定 + 三形态外壳 + 统一多 Tab 右侧边栏（Tab 栏 / 启动台 / 抽屉内容）。
 *
 * 只搬结构不持状态：状态与 handler 全部留在 App，经 identity / chrome / events 三组注入。
 */
export function WorkbenchShell({ identity, chrome, events, children, rootDialogs }: WorkbenchShellProps) {
	const { activeAgent, activeProject, activeProjectId, currentSession, currentSessionId, projects, settings, appInfo } = identity;
	const { simpleMode, listCollapsed, listWidth, drawer: drawerSlot, panes, rewindSupported, rpcLogTabTargetAgentId } = chrome;
	const { workspace, drawer, drawerCollapsed, drawerWidth, drawerPorts, scratchPad, sideTasks, sideChat, forkAtEntry } = drawerSlot;
	const { bootstrapProps, quickTask, sessionPaneServices, chatPaneRef, terminalRowHeight, workbenchContentWidth, sidebarContentNode, chatPaneContentNode } = panes;
	const { showToast, setListCollapsed, setListWidth, setDrawerCollapsed, setDrawerWidth, toggleListCollapsed, toggleRightDrawer, handleToolDrawerAction, focusSessionPane, createSessionDraftWithTab, openSidebarSessionByIdWithTab } = events;
	// 远端项目的根：远端项目没有本机 path，文件链接的基准与身份只能取 `locator.remotePath`。
	const activeRemoteRoot = activeProject !== undefined && isRemoteProject(activeProject) ? activeProject.locator.remotePath : undefined;
	// 供跨项目保留的预览/Diff Tab 按目标 projectId 解析真实归属，避免焦点切换后把远端 Tab 误判为本机。
	const projectsById = useMemo(() => {
		const map: Record<string, { projectRoot?: string; remoteRoot?: string }> = {};
		for (const project of projects) {
			map[project.id] = isRemoteProject(project) ? { remoteRoot: project.locator.remotePath } : { projectRoot: project.path };
		}
		return map;
	}, [projects]);
	const resolveProject = useCallback((projectId: string) => (Object.hasOwn(projectsById, projectId) ? projectsById[projectId] : undefined), [projectsById]);

	const availablePanels = getAvailableRightSidebarPanels({
		enableGit: settings.enableGitManagement,
		activeProjectId,
		rewindSupported,
		rpcLogTabTargetAgentId,
		hasSideTasks: sideTasks.ids.length > 0,
		drawer,
	});
	const quickBarPrefs = useAtomValue(rightSidebarQuickBarPrefsAtom);
	const toggleQuickBarPanel = useSetAtom(toggleQuickBarPanelAtom);
	const rightSidebarInput = {
		drawer,
		openPanels: workspace.openPanels,
		enableGit: settings.enableGitManagement,
		activeProjectId,
		rewindSupported,
		rpcLogTabTargetAgentId,
		sideChat,
		sideTasks,
		scratchPadOpen: scratchPad.isOpen,
		onActivatePanel: (panel: WorkspaceDrawerPanel) => {
			// 再点当前 Git 标签时先关闭差异视图，其他面板仍走统一的激活逻辑。
			if (panel === "git" && drawer === panel && !drawerCollapsed) handleToolDrawerAction(panel);
			else workspace.activateDrawerPanel(panel);
		},
		onClosePanelTab: (panel: Parameters<typeof workspace.closeDrawerTab>[0]) => workspace.closeDrawerTab(panel, sideChat.ids, availablePanels),
		onOpenRpcLog: (agentId: string) => {
			if (workspace.drawer === "rpcLog" && !workspace.drawerCollapsed) workspace.closeRpcLogPanel();
			else workspace.openRpcLogPanel(agentId);
		},
		onCloseRpcLog: workspace.closeRpcLogPanel,
		onOpenFiles: () => handleToolDrawerAction("files"),
		onCreateSideTask: () => {
			if (activeProjectId) void sideTasks.create({ projectId: activeProjectId });
		},
		pinnedQuickPanels: quickBarPrefs.panels,
		onToggleQuickPanel: toggleQuickBarPanel,
	};
	const drawerTabs = buildRightSidebarTabs(rightSidebarInput);
	const launcherItems = buildRightSidebarLauncherItems(rightSidebarInput);

	return (
		// 非会话静态区域使用当前焦点作为兜底；每个 SessionRuntimeInjector 会用本栏 cwd/project 覆盖。
		// 远端项目没有本机 path：项目根用 remotePath 兜底，否则相对路径解析不出基准。
		<FileLinkBaseProvider baseDir={activeAgent?.cwd ?? activeProject?.path ?? activeRemoteRoot} projectId={activeProject?.id} projectRoot={activeProject?.path} remoteRoot={activeRemoteRoot} sessionId={currentSessionId} resolveProject={resolveProject}>
			<>
				<WallpaperVideoLayer settings={settings} />
				<AppBootstrap {...bootstrapProps} />
				<AppShell
					simpleShell={simpleMode}
					compactContent={
						new URLSearchParams(window.location.search).get("mini-overlay") === "1" ? (
							<MiniOverlaySurface
								activeProjectId={activeProjectId}
								onCreateSession={createSessionDraftWithTab}
								onOpenSession={openSidebarSessionByIdWithTab}
								onSwitchToQuickTask={() => {
									const projectPath = currentSession ? projects.find((item) => item.id === currentSession.projectId)?.path : undefined;
									void api.miniOverlay.switchToQuickTask(projectPath).catch(() => showToast(t("miniOverlay.windowActionFailed"), 4000, "error"));
								}}
							>
								{currentSession ? (
									<SessionPaneServicesProvider value={sessionPaneServices}>
										<ChatSessionPane sessionId={currentSession.id} focused onFocusPane={() => focusSessionPane(currentSession.id)} splitPane={false} />
									</SessionPaneServicesProvider>
								) : null}
							</MiniOverlaySurface>
						) : quickTask.active ? (
							<QuickTaskSurface task={quickTask}>
								<SessionPaneServicesProvider value={sessionPaneServices}>{quickTask.session && <ChatSessionPane sessionId={quickTask.session.id} focused onFocusPane={() => focusSessionPane(quickTask.session!.id)} splitPane={false} />}</SessionPaneServicesProvider>
							</QuickTaskSurface>
						) : undefined
					}
					listCollapsed={listCollapsed}
					listWidth={listWidth}
					drawer={drawer}
					drawerCollapsed={drawerCollapsed}
					drawerWidth={drawerWidth}
					useNativeTitleBar={settings.useNativeTitleBar}
					platform={appInfo.platform}
					chatPaneRef={chatPaneRef}
					terminalRowHeight={terminalRowHeight}
					chatContentWidthPct={settings.chatContentWidthPct}
					outlineContentOffset={workbenchContentWidth}
					sidebarContent={sidebarContentNode}
					chatPaneContent={chatPaneContentNode}
					drawerRail={<WorkspaceDrawerRail tabs={drawerTabs} launcherActive={drawer === "launcher"} addLabel={t("drawer.addTab")} emptyTitle={t("drawer.launcherTitle")} onToggleLauncher={workspace.openLauncher} onClose={toggleRightDrawer} />}
					drawerContent={(visibleDrawerPanel) => (
						<DrawerSurface
							overview={{
								sessionId: currentSessionId,
								activeProject,
								gitBranch: drawerPorts.git.gitInfo.current,
								enableGit: settings.enableGitManagement,
								showToast,
								onOpenSession: (projectId, sessionId) => {
									void sessionPaneServices.openSidebarSessionById?.(projectId, sessionId);
								},
							}}
							drawer={visibleDrawerPanel}
							drawerCollapsed={drawerCollapsed}
							git={drawerPorts.git}
							chrome={drawerPorts.chrome}
							browser={drawerPorts.browser}
							files={drawerPorts.files}
							rpcLog={drawerPorts.rpcLog}
							scratchPad={scratchPad}
							sideTask={{ controller: sideTasks, paneServices: sessionPaneServices }}
							sideChat={{ controller: sideChat, paneServices: sessionPaneServices }}
							launcher={<RightSidebarLauncher items={launcherItems} canGoBack={drawerTabs.length > 0} onGoBack={workspace.openLauncher} />}
							branchTree={{ forkAtEntry: (entryId, fallbackText) => void forkAtEntry(entryId, fallbackText, `branch:${entryId}`) }}
						/>
					)}
					setListCollapsed={setListCollapsed}
					setListWidth={setListWidth}
					setDrawerCollapsed={setDrawerCollapsed}
					setDrawerWidth={setDrawerWidth}
					onToggleListCollapsed={toggleListCollapsed}
					drawerPinned={workspace.drawerPinned}
					onDrawerCollapse={workspace.collapseDrawer}
					onDrawerClose={workspace.closeDrawer}
					onDrawerRestore={() => workspace.expandDrawer()}
					onToggleDrawerPin={workspace.toggleDrawerPinned}
					toggleAlwaysOnTop={api.app.toggleAlwaysOnTopWindow}
					isWindowAlwaysOnTop={api.app.isWindowAlwaysOnTop}
					minimizeWindow={api.app.minimizeWindow}
					toggleMaximizeWindow={api.app.toggleMaximizeWindow}
					isWindowMaximized={api.app.isWindowMaximized}
					onWindowMaximizedChange={api.app.onWindowMaximizedChange}
					closeWindow={api.app.closeWindow}
				>
					{children}
				</AppShell>
				{rootDialogs}
			</>
		</FileLinkBaseProvider>
	);
}
