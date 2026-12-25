import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePersistedPanelWidth } from "./usePersistedPanelWidth";
import type { BranchDiffResult, CommitDetail, CommitEntry, ExternalEditor, GitChangedFile, GitCommitFileDiff, GitResourceGroupType, GitResourceGroups, GitWorkspaceFileDiff, ProjectFileTarget } from "../../../shared/types";
import { addOpenPanel, isPersistableDrawerPanel, parseStoredDrawerState, removeOpenPanel, resolveDrawerOpenTarget, resolveNextPanelAfterClose, serializeStoredDrawerState, type PersistableDrawerPanel, type WorkspaceDrawerPanel, type WorkspacePanelTabId } from "../utils/rightSidebarTabs";

export type { WorkspaceDrawerPanel, WorkspacePanelTabId, PersistableDrawerPanel };

export const DRAWER_ANIMATION_MS = 120;
export const EDITOR_TAB_LIMIT = 5;
export const EDITOR_TAB_TEXT_BUDGET = 24 * 1024 * 1024;

export type WorkspaceEditorMode = "view" | "diff";

export type WorkspaceEditorTab = {
	id: string;
	filePath: string;
	fileTarget?: ProjectFileTarget;
	mode: WorkspaceEditorMode;
	originalContent: string;
	modifiedContent?: string;
	allowSave: boolean;
	tabKey?: string;
	label?: string;
	preserveDrawer?: boolean;
	lastAccess: number;
};

export type WorkspaceGitDiffSnapshot = GitWorkspaceFileDiff & {
	projectId: string;
	label: string;
};

export type GitDiffLifecycleState = {
	request: number;
	snapshot: WorkspaceGitDiffSnapshot | null;
	displayMode: "modal" | "drawer";
};

/** Closing or leaving Git invalidates both the snapshot and every in-flight response. */
export function invalidateGitDiffState(state: GitDiffLifecycleState): GitDiffLifecycleState {
	return {
		request: state.request + 1,
		snapshot: null,
		displayMode: "drawer",
	};
}

export function isCurrentGitDiffResponse(input: { request: number; currentRequest: number; responseProjectId: string; activeProjectId: string | null }) {
	return input.request === input.currentRequest && input.responseProjectId === input.activeProjectId;
}

/** The adapter deliberately mirrors GitPanel's resource boundary, without exposing renderer state. */
export type WorkspaceGitResourceAdapter = {
	commitLog: (projectId: string, options?: { maxEntries?: number; ref?: string; allBranches?: boolean }) => Promise<CommitEntry[]>;
	commitDetail: (projectId: string, ref: string) => Promise<CommitDetail | null>;
	branchCompare: (projectId: string, base: string, target: string) => Promise<BranchDiffResult>;
	getStatus: (projectId: string) => Promise<GitResourceGroups>;
	stageFiles: (projectId: string, targets: ProjectFileTarget[]) => Promise<void>;
	unstageFiles: (projectId: string, targets: ProjectFileTarget[]) => Promise<void>;
	discardFile: (projectId: string, group: "workingTree" | "untracked", target: ProjectFileTarget) => Promise<void>;
	commit: (projectId: string, message: string) => Promise<void>;
	workspaceFileDiff: (projectId: string, group: GitResourceGroupType, target: ProjectFileTarget, repoTarget?: ProjectFileTarget) => Promise<GitWorkspaceFileDiff | null>;
	commitFileDiff: (projectId: string, hash: string, target: ProjectFileTarget, originalTarget?: ProjectFileTarget, repoTarget?: ProjectFileTarget) => Promise<GitCommitFileDiff | null>;
};

export type WorkspaceExternalEditorAdapter = {
	list: () => Promise<ExternalEditor[]>;
	openProject: (editor: ExternalEditor, projectPath: string) => Promise<void>;
};

export const DEFAULT_OPEN_DRAWER_PANELS: PersistableDrawerPanel[] = [];
/** @deprecated Kept for callers referencing the old constant; defaults to empty under the launcher model. */
export const DEFAULT_PINNED_DRAWER_PANELS: WorkspaceDrawerPanel[] = DEFAULT_OPEN_DRAWER_PANELS;

export type WorkspacePanelOptions = {
	projectId?: string | null;
	git?: WorkspaceGitResourceAdapter;
	editors?: WorkspaceExternalEditorAdapter;
	storage?: Pick<Storage, "getItem" | "setItem">;
	drawerStoragePrefix?: string;
	/** durable settings 读取器；localStorage 只作为首屏缓存/旧版本迁移来源。 */
	loadPersistedWidth?: () => Promise<unknown>;
	/** durable settings 写入器；失败不应影响拖拽布局。 */
	persistWidth?: (width: number) => void | Promise<unknown>;
};

function readDrawerState(storage: WorkspacePanelOptions["storage"], key: string) {
	if (!storage) return null;
	return parseStoredDrawerState(storage.getItem(key));
}

function writeDrawerState(storage: WorkspacePanelOptions["storage"], key: string, openPanels: readonly PersistableDrawerPanel[], activePanel: WorkspaceDrawerPanel | null, drawerPinned: boolean) {
	try {
		storage?.setItem(key, serializeStoredDrawerState({ openPanels, activePanel, drawerPinned }));
	} catch {
		// Storage is a convenience; panel commands must continue working when it is unavailable.
	}
}

/** 抽屉宽度默认值与可调范围（AppShell 布局约束同源，禁止两处漂移）。
 * 下限 240：抽屉承载 Git 面板（repo 切换 + 文件状态列 + 提交区）、文件树、
 * 浏览器等密集内容，180px 时文件名被状态徽标/操作按钮挤压，面板标题也放不下；
 * 240 保证内容面板在最小宽度下仍可完整操作，与左侧分段下限（208）同思路。
 * pin 状态额外要求更宽（MIN_PINNED 220→260）：钉住时是常驻工作区，不能太窄。
 * 上限 560→880：抽屉现在要承载整条会话渲染栈（侧边任务面板），时间线正文 +
 * 输入框在 560px 下每行只有几个字，读起来不像会话；880 在 1920 宽屏上仍给主区留 ~900px。 */
export const DEFAULT_DRAWER_WIDTH = 320;
export const DRAWER_WIDTH_MIN = 240;
export const DRAWER_WIDTH_MIN_PINNED = 260;
export const DRAWER_WIDTH_MAX = 880;
/** 抽屉宽度是全局布局偏好（与项目无关），不按项目拆分存储键。 */
export const DRAWER_WIDTH_STORAGE_KEY = "pid:drawer-width";

/** 将外部设置中的抽屉宽度规范化到面板可拖拽范围；非法值返回 null。 */
export function parseDrawerWidth(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	return Math.min(DRAWER_WIDTH_MAX, Math.max(DRAWER_WIDTH_MIN, Math.round(value)));
}

/** 读取持久化抽屉宽度：无存储/损坏/越界一律回退默认值，并 clamp 到可调范围。 */
export function readDrawerWidth(storage: WorkspacePanelOptions["storage"]): number {
	if (!storage) return DEFAULT_DRAWER_WIDTH;
	try {
		const raw = storage.getItem(DRAWER_WIDTH_STORAGE_KEY);
		if (raw === null) return DEFAULT_DRAWER_WIDTH;
		const width = Number(raw);
		if (!Number.isFinite(width)) return DEFAULT_DRAWER_WIDTH;
		return parseDrawerWidth(width) ?? DEFAULT_DRAWER_WIDTH;
	} catch {
		return DEFAULT_DRAWER_WIDTH;
	}
}

/** 写入持久化抽屉宽度；存储不可用时静默跳过，布局功能不受影响。 */
export function writeDrawerWidth(storage: WorkspacePanelOptions["storage"], width: number) {
	try {
		storage?.setItem(DRAWER_WIDTH_STORAGE_KEY, String(width));
	} catch {
		// Storage is a convenience; layout must keep working when it is unavailable.
	}
}

export function useWorkspacePanels(options: WorkspacePanelOptions = {}) {
	const projectId = options.projectId ?? null;
	const projectIdRef = useRef(projectId);
	const gitRef = useRef(options.git);
	const editorsRef = useRef(options.editors);
	const storageRef = useRef(options.storage ?? (typeof window !== "undefined" ? window.localStorage : undefined));
	const drawerPrefixRef = useRef(options.drawerStoragePrefix ?? "pid:project-drawer:");
	projectIdRef.current = projectId;
	gitRef.current = options.git;
	editorsRef.current = options.editors;
	storageRef.current = options.storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);

	const [gitDiff, setGitDiff] = useState<WorkspaceGitDiffSnapshot | null>(null);
	const [gitDiffDisplayMode, setGitDiffDisplayMode] = useState<"modal" | "drawer">("drawer");
	const gitRequestRef = useRef(0);
	const invalidateGitDiff = useCallback(() => {
		const next = invalidateGitDiffState({
			request: gitRequestRef.current,
			snapshot: null,
			displayMode: "drawer",
		});
		gitRequestRef.current = next.request;
		setGitDiff(next.snapshot);
		setGitDiffDisplayMode(next.displayMode);
	}, []);

	const [drawer, setDrawer] = useState<WorkspaceDrawerPanel | null>(null);
	const [drawerCollapsed, setDrawerCollapsed] = useState(false);
	// RPC 日志临时面板：agentId 绑定 + 打开前的面板（关闭还原，见 openRpcLogPanel / closeRpcLogPanel）
	const [rpcLogAgentId, setRpcLogAgentId] = useState<string>();
	const rpcLogPreviousPanelRef = useRef<WorkspaceDrawerPanel | null>(null);
	const launcherPreviousPanelRef = useRef<WorkspaceDrawerPanel | null>(null);
	const lastActivePanelRef = useRef<WorkspaceDrawerPanel | null>(null);
	// 抽屉宽度：全局布局偏好（与项目无关），先从 localStorage 恢复并 clamp，
	// 再由应用设置异步校准，解决开发 renderer origin 变化导致的缓存丢失。
	// 写入方：AppShell 只在用户拖拽/键盘调整完成后经 shouldCommitPanelPixels 回写。
	// 窗口/页面缩放不改变保存偏好，避免布局换算后的临时像素污染缓存。
	const [drawerWidth, setDrawerWidth] = useState(() => readDrawerWidth(storageRef.current));
	useEffect(() => {
		writeDrawerWidth(storageRef.current, drawerWidth);
	}, [drawerWidth]);
	usePersistedPanelWidth({
		width: drawerWidth,
		setWidth: setDrawerWidth,
		normalize: parseDrawerWidth,
		loadPersistedWidth: options.loadPersistedWidth,
		persistWidth: options.persistWidth,
	});
	const [drawerPinnedByProject, setDrawerPinnedByProject] = useState<Record<string, WorkspaceDrawerPanel>>({});
	const drawerRef = useRef<WorkspaceDrawerPanel | null>(null);
	const drawerPinnedByProjectRef = useRef<Record<string, WorkspaceDrawerPanel>>({});
	const [openPanelsByProject, setOpenPanelsByProject] = useState<Record<string, PersistableDrawerPanel[]>>({});
	const openPanelsByProjectRef = useRef<Record<string, PersistableDrawerPanel[]>>({});
	const drawerPinnedPanel = projectId ? drawerPinnedByProject[projectId] : undefined;
	const drawerPinned = Boolean(drawerPinnedPanel && drawer === drawerPinnedPanel);
	const drawerPinnedRef = useRef(false);
	drawerRef.current = drawer;
	drawerPinnedByProjectRef.current = drawerPinnedByProject;
	drawerPinnedRef.current = drawerPinned;
	openPanelsByProjectRef.current = openPanelsByProject;

	const loadDrawerState = useCallback((id: string) => readDrawerState(storageRef.current, `${drawerPrefixRef.current}${id}`), []);
	const saveDrawerState = useCallback((id: string, openPanels: readonly PersistableDrawerPanel[], activePanel: WorkspaceDrawerPanel | null, drawerPinned: boolean) => writeDrawerState(storageRef.current, `${drawerPrefixRef.current}${id}`, openPanels, activePanel, drawerPinned), []);
	const openPanels = projectId ? (openPanelsByProject[projectId] ?? DEFAULT_OPEN_DRAWER_PANELS) : DEFAULT_OPEN_DRAWER_PANELS;

	const ensureOpenPanel = useCallback((id: string, panel: WorkspaceDrawerPanel): PersistableDrawerPanel[] => {
		const current = openPanelsByProjectRef.current[id] ?? DEFAULT_OPEN_DRAWER_PANELS;
		if (!isPersistableDrawerPanel(panel)) return current;
		const next = addOpenPanel(current, panel);
		if (next.length !== current.length) {
			openPanelsByProjectRef.current = { ...openPanelsByProjectRef.current, [id]: next };
			setOpenPanelsByProject((all) => ({ ...all, [id]: next }));
		}
		return next;
	}, []);

	const prevProjectIdRef = useRef<string | null>(null);
	useEffect(() => {
		const prevProjectId = prevProjectIdRef.current;
		prevProjectIdRef.current = projectId;
		const isInitialHydration = prevProjectId === null;
		if (!projectId) {
			if (!isInitialHydration) {
				setDrawer(null);
				setDrawerCollapsed(false);
			}
			return;
		}
		const saved = loadDrawerState(projectId);
		const nextOpenPanels = saved?.openPanels ?? DEFAULT_OPEN_DRAWER_PANELS;
		if (!isInitialHydration || !drawerRef.current) {
			const restoredActive = saved?.activePanel ?? null;
			setDrawer(restoredActive);
			lastActivePanelRef.current = restoredActive;
			setDrawerCollapsed(false);
		}
		openPanelsByProjectRef.current = { ...openPanelsByProjectRef.current, [projectId]: nextOpenPanels };
		setOpenPanelsByProject((current) => ({ ...current, [projectId]: nextOpenPanels }));
		setDrawerPinnedByProject((current) => {
			const next = { ...current };
			const restoredPinned = saved?.drawerPinned === true && saved.activePanel && nextOpenPanels.includes(saved.activePanel) ? saved.activePanel : undefined;
			if (restoredPinned) next[projectId] = restoredPinned;
			else delete next[projectId];
			return next;
		});
	}, [loadDrawerState, projectId]);

	const activateDrawerPanel = useCallback(
		(panel: WorkspaceDrawerPanel) => {
			const id = projectIdRef.current;
			const pinnedPanel = id ? drawerPinnedByProjectRef.current[id] : undefined;
			if (pinnedPanel && pinnedPanel !== panel) return;
			if (panel !== "git") invalidateGitDiff();
			if (panel !== "launcher" && panel !== "rpcLog") lastActivePanelRef.current = panel;
			const nextOpenPanels = id ? ensureOpenPanel(id, panel) : DEFAULT_OPEN_DRAWER_PANELS;
			if (id && panel !== "rpcLog") saveDrawerState(id, nextOpenPanels, panel, drawerPinnedRef.current);
			setDrawer(panel);
			setDrawerCollapsed(false);
		},
		[ensureOpenPanel, invalidateGitDiff, saveDrawerState],
	);

	const openDrawer = useCallback(
		(panel: WorkspaceDrawerPanel) => {
			const pinnedPanel = projectIdRef.current ? drawerPinnedByProjectRef.current[projectIdRef.current] : undefined;
			if (pinnedPanel && pinnedPanel !== panel) return;
			const next = drawerRef.current === panel && !drawerPinnedRef.current ? null : panel;
			if (next !== "git") invalidateGitDiff();
			if (next === null) {
				const id = projectIdRef.current;
				if (id) saveDrawerState(id, openPanelsByProjectRef.current[id] ?? DEFAULT_OPEN_DRAWER_PANELS, null, false);
				setDrawer(null);
				return;
			}
			activateDrawerPanel(next);
		},
		[activateDrawerPanel, invalidateGitDiff, saveDrawerState],
	);

	const openDrawerForce = useCallback((panel: WorkspaceDrawerPanel) => activateDrawerPanel(panel), [activateDrawerPanel]);

	const openLauncher = useCallback(() => {
		const id = projectIdRef.current;
		if (id && drawerPinnedByProjectRef.current[id]) return;
		if (drawerRef.current === "launcher") {
			const previous = launcherPreviousPanelRef.current;
			launcherPreviousPanelRef.current = null;
			if (previous && previous !== "launcher" && (previous === "sideChat" || previous === "rpcLog" || (id && (openPanelsByProjectRef.current[id] ?? DEFAULT_OPEN_DRAWER_PANELS).includes(previous)))) {
				setDrawer(previous);
				setDrawerCollapsed(false);
			}
			return;
		}
		launcherPreviousPanelRef.current = drawerRef.current;
		invalidateGitDiff();
		setDrawer("launcher");
		setDrawerCollapsed(false);
	}, [invalidateGitDiff]);

	const openRightSidebar = useCallback(
		(visibleSideChatIds: readonly string[], availablePanels: ReadonlySet<WorkspacePanelTabId>) => {
			const id = projectIdRef.current;
			const target = resolveDrawerOpenTarget({ lastActivePanel: lastActivePanelRef.current, openPanels: id ? (openPanelsByProjectRef.current[id] ?? DEFAULT_OPEN_DRAWER_PANELS) : DEFAULT_OPEN_DRAWER_PANELS, visibleSideChatIds, availablePanels });
			if (target === "launcher") {
				invalidateGitDiff();
				setDrawer("launcher");
				setDrawerCollapsed(false);
				return;
			}
			activateDrawerPanel(target);
		},
		[activateDrawerPanel, invalidateGitDiff],
	);

	const syncDrawerForSessionSwitch = useCallback(
		(nextDrawer: WorkspaceDrawerPanel | null) => {
			const id = projectIdRef.current;
			if (drawerPinnedRef.current && nextDrawer !== drawerPinnedByProjectRef.current[id ?? ""]) return;
			if (nextDrawer !== "git") invalidateGitDiff();
			if (nextDrawer && nextDrawer !== "launcher" && nextDrawer !== "rpcLog") lastActivePanelRef.current = nextDrawer;
			if (id && nextDrawer !== "rpcLog") saveDrawerState(id, openPanelsByProjectRef.current[id] ?? DEFAULT_OPEN_DRAWER_PANELS, nextDrawer, drawerPinnedRef.current);
			setDrawer(nextDrawer);
			setDrawerCollapsed(false);
		},
		[invalidateGitDiff, saveDrawerState],
	);

	const openRpcLogPanel = useCallback(
		(agentId: string) => {
			if (drawerRef.current !== "rpcLog") rpcLogPreviousPanelRef.current = drawerRef.current;
			invalidateGitDiff();
			setRpcLogAgentId(agentId);
			setDrawer("rpcLog");
			setDrawerCollapsed(false);
		},
		[invalidateGitDiff],
	);

	const closeRpcLogPanel = useCallback(() => {
		const previous = rpcLogPreviousPanelRef.current;
		rpcLogPreviousPanelRef.current = null;
		setDrawer(previous ?? null);
	}, []);

	const closeDrawer = useCallback(() => {
		if (drawerPinnedRef.current) return;
		if (drawerRef.current === "rpcLog") return closeRpcLogPanel();
		if (drawerRef.current && drawerRef.current !== "launcher") lastActivePanelRef.current = drawerRef.current;
		invalidateGitDiff();
		if (projectIdRef.current) saveDrawerState(projectIdRef.current, openPanelsByProjectRef.current[projectIdRef.current] ?? DEFAULT_OPEN_DRAWER_PANELS, null, false);
		setDrawer(null);
	}, [closeRpcLogPanel, invalidateGitDiff, saveDrawerState]);

	const collapseDrawer = useCallback(() => {
		if (!drawerPinnedRef.current) setDrawerCollapsed(true);
	}, []);

	const expandDrawer = useCallback(() => setDrawerCollapsed(false), []);

	const closeDrawerTab = useCallback(
		(panel: WorkspacePanelTabId, visibleSideChatIds: readonly string[] = [], availablePanels?: ReadonlySet<WorkspacePanelTabId>) => {
			if (panel === "rpcLog") return closeRpcLogPanel();
			const id = projectIdRef.current;
			if (!id || (drawerPinnedRef.current && drawerPinnedByProjectRef.current[id] === panel)) return;
			const { openPanels: nextOpenPanels, nextDrawer } = resolveNextPanelAfterClose({ openPanels: openPanelsByProjectRef.current[id] ?? DEFAULT_OPEN_DRAWER_PANELS, closingPanel: panel, activePanel: drawerRef.current, visibleSideChatIds, availablePanels });
			if (panel === "git" && nextDrawer !== "git") invalidateGitDiff();
			openPanelsByProjectRef.current = { ...openPanelsByProjectRef.current, [id]: nextOpenPanels };
			setOpenPanelsByProject((all) => ({ ...all, [id]: nextOpenPanels }));
			if (lastActivePanelRef.current === panel) lastActivePanelRef.current = nextDrawer;
			setDrawer(nextDrawer);
			saveDrawerState(id, nextOpenPanels, nextDrawer, drawerPinnedRef.current && nextDrawer === drawerPinnedByProjectRef.current[id]);
		},
		[closeRpcLogPanel, invalidateGitDiff, saveDrawerState],
	);

	const toggleDrawerPanelPinned = useCallback(
		(panel: WorkspaceDrawerPanel) => {
			const id = projectIdRef.current;
			if (!id || panel === "rpcLog" || panel === "launcher" || panel === "sideChat") return;
			if ((openPanelsByProjectRef.current[id] ?? DEFAULT_OPEN_DRAWER_PANELS).includes(panel)) closeDrawerTab(panel);
			else activateDrawerPanel(panel);
		},
		[activateDrawerPanel, closeDrawerTab],
	);

	const toggleDrawerPinned = useCallback(() => {
		const id = projectIdRef.current;
		const currentDrawer = drawerRef.current;
		if (!id || !currentDrawer || !isPersistableDrawerPanel(currentDrawer)) return;
		const willPin = !drawerPinnedRef.current;
		setDrawerPinnedByProject((current) => {
			const next = { ...current };
			if (willPin) next[id] = currentDrawer;
			else delete next[id];
			return next;
		});
		const currentPanels = openPanelsByProjectRef.current[id] ?? DEFAULT_OPEN_DRAWER_PANELS;
		const nextPanels = willPin ? addOpenPanel(currentPanels, currentDrawer) : removeOpenPanel(currentPanels, currentDrawer);
		openPanelsByProjectRef.current = { ...openPanelsByProjectRef.current, [id]: nextPanels };
		setOpenPanelsByProject((all) => ({ ...all, [id]: nextPanels }));
		saveDrawerState(id, nextPanels, currentDrawer, willPin);
	}, [saveDrawerState]);

	const closeGitDiff = useCallback(() => {
		invalidateGitDiff();
	}, [invalidateGitDiff]);

	const openWorkspaceFileDiff = useCallback(
		async (group: GitResourceGroupType, target: ProjectFileTarget, repoTarget?: ProjectFileTarget) => {
			const id = projectIdRef.current;
			const request = ++gitRequestRef.current;
			const diff = id ? await gitRef.current?.workspaceFileDiff(id, group, target, repoTarget) : null;
			if (!id || !isCurrentGitDiffResponse({ request, currentRequest: gitRequestRef.current, responseProjectId: id, activeProjectId: projectIdRef.current })) return null;
			if (!diff) return null;
			ensureOpenPanel(id, "git");
			setDrawer("git");
			setDrawerCollapsed(false);
			setGitDiffDisplayMode("drawer");
			setGitDiff({ ...diff, projectId: id, label: diff.path.split(/[\\/]/).pop() ?? diff.path });
			return diff;
		},
		[ensureOpenPanel],
	);

	const openCommitFileDiff = useCallback(
		async (commit: CommitEntry, file: GitChangedFile) => {
			const id = projectIdRef.current;
			const request = ++gitRequestRef.current;
			const diff = id ? await gitRef.current?.commitFileDiff(id, commit.hash, file.target, file.originalTarget) : null;
			if (!id || !isCurrentGitDiffResponse({ request, currentRequest: gitRequestRef.current, responseProjectId: id, activeProjectId: projectIdRef.current })) return null;
			if (!diff) return null;
			ensureOpenPanel(id, "git");
			setDrawer("git");
			setDrawerCollapsed(false);
			setGitDiffDisplayMode("drawer");
			setGitDiff({ ...diff, projectId: id, label: `${diff.path.split(/[\\/]/).pop() ?? diff.path} (${commit.shortHash})` });
			return diff;
		},
		[ensureOpenPanel],
	);

	const toggleGitDiffDisplayMode = useCallback(() => {
		setGitDiffDisplayMode((mode) => {
			if (mode === "drawer") return "modal";
			setDrawer("git");
			setDrawerCollapsed(false);
			return "drawer";
		});
	}, []);

	const gitPanelAdapter = useMemo<WorkspaceGitResourceAdapter>(
		() => ({
			commitLog: (...args) => gitRef.current?.commitLog(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			commitDetail: (...args) => gitRef.current?.commitDetail(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			branchCompare: (...args) => gitRef.current?.branchCompare(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			getStatus: (...args) => gitRef.current?.getStatus(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			stageFiles: (...args) => gitRef.current?.stageFiles(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			unstageFiles: (...args) => gitRef.current?.unstageFiles(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			discardFile: (...args) => gitRef.current?.discardFile(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			commit: (...args) => gitRef.current?.commit(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			workspaceFileDiff: (...args) => gitRef.current?.workspaceFileDiff(...args) ?? Promise.reject(new Error("Git service is unavailable")),
			commitFileDiff: (...args) => gitRef.current?.commitFileDiff(...args) ?? Promise.reject(new Error("Git service is unavailable")),
		}),
		[],
	);

	const [browserFullscreen, setBrowserFullscreen] = useState(false);
	const openBrowser = useCallback(() => {
		invalidateGitDiff();
		if (projectIdRef.current) ensureOpenPanel(projectIdRef.current, "browser");
		setDrawer("browser");
		setDrawerCollapsed(false);
	}, [ensureOpenPanel, invalidateGitDiff]);
	const enterBrowserFullscreen = useCallback(() => setBrowserFullscreen(true), []);
	/**
	 * 关闭浏览器面板（全屏 X / 关闭最后一个 tab 统一入口）：
	 * 退出全屏并从打开的 Tab 中移除 browser；没有其他 Tab 时收起右侧边栏。
	 */
	const closeBrowser = useCallback(() => {
		setBrowserFullscreen(false);
		const pinnedPanel = projectIdRef.current ? drawerPinnedByProjectRef.current[projectIdRef.current] : undefined;
		// 外部入口临时打开浏览器时，不改写该工作区原本钉住的面板。
		if (pinnedPanel && pinnedPanel !== "browser" && drawerRef.current === "browser") {
			setDrawer(pinnedPanel);
			return;
		}
		closeDrawer();
	}, [closeDrawer]);
	const minimizeBrowser = useCallback(() => {
		setBrowserFullscreen(false);
		openBrowser();
	}, [openBrowser]);

	const [externalEditors, setExternalEditors] = useState<ExternalEditor[]>([]);
	const [externalEditorsOpen, setExternalEditorsOpen] = useState(false);
	const [externalEditorsAnchor, setExternalEditorsAnchor] = useState<{ x: number; y: number } | null>(null);
	const [externalEditorsTargetPath, setExternalEditorsTargetPath] = useState<string | null>(null);
	// 选择器的目标是项目目录还是单个文件：文件模式下编辑器打开该文件，不显示打开文件管理器入口。
	const [externalEditorsTargetKind, setExternalEditorsTargetKind] = useState<"project" | "file">("project");
	const editorRequestRef = useRef(0);
	const loadExternalEditors = useCallback(async (forProjectId = projectIdRef.current) => {
		const request = ++editorRequestRef.current;
		const list = await editorsRef.current?.list();
		if (request !== editorRequestRef.current || projectIdRef.current !== forProjectId) return [];
		const next = list ?? [];
		setExternalEditors(next);
		return next;
	}, []);
	const openExternalEditorChooser = useCallback(
		(projectPath: string, anchor?: { x: number; y: number }, targetKind: "project" | "file" = "project") => {
			setExternalEditorsTargetPath(projectPath);
			setExternalEditorsTargetKind(targetKind);
			setExternalEditorsAnchor(anchor ?? null);
			setExternalEditorsOpen(true);
			void loadExternalEditors();
		},
		[loadExternalEditors],
	);
	const closeExternalEditorChooser = useCallback(() => {
		editorRequestRef.current += 1;
		setExternalEditorsOpen(false);
		setExternalEditorsAnchor(null);
		setExternalEditorsTargetPath(null);
		setExternalEditorsTargetKind("project");
	}, []);
	const externalEditorsTargetPathRef = useRef<string | null>(null);
	externalEditorsTargetPathRef.current = externalEditorsTargetPath;
	const openProjectInExternalEditor = useCallback(async (editor: ExternalEditor) => {
		const id = projectIdRef.current;
		const path = externalEditorsTargetPathRef.current;
		const request = ++editorRequestRef.current;
		if (!path || !editorsRef.current) return;
		setExternalEditorsOpen(false);
		await editorsRef.current.openProject(editor, path);
		if (request !== editorRequestRef.current || projectIdRef.current !== id) return;
		setExternalEditorsAnchor(null);
		setExternalEditorsTargetPath(null);
		setExternalEditorsTargetKind("project");
	}, []);

	useEffect(() => {
		invalidateGitDiff();
		editorRequestRef.current += 1;
		setBrowserFullscreen(false);
		setExternalEditorsOpen(false);
		setExternalEditorsAnchor(null);
		setExternalEditorsTargetPath(null);
		setExternalEditorsTargetKind("project");
	}, [invalidateGitDiff, projectId]);

	return {
		drawer,
		drawerCollapsed,
		drawerWidth,
		setDrawerWidth,
		drawerPinned,
		drawerPinnedPanel,
		rpcLogAgentId,
		openRpcLogPanel,
		closeRpcLogPanel,
		openDrawer,
		openDrawerForce,
		activateDrawerPanel,
		openLauncher,
		openRightSidebar,
		syncDrawerForSessionSwitch,
		closeDrawer,
		closeDrawerTab,
		collapseDrawer,
		expandDrawer,
		toggleDrawerPinned,
		toggleDrawerPanelPinned,
		openPanels,
		pinnedPanels: openPanels,
		gitDiff,
		gitDiffDisplayMode,
		closeGitDiff,
		openWorkspaceFileDiff,
		openCommitFileDiff,
		toggleGitDiffDisplayMode,
		gitPanelAdapter,
		browserFullscreen,
		openBrowser,
		enterBrowserFullscreen,
		closeBrowser,
		minimizeBrowser,
		externalEditors,
		externalEditorsOpen,
		externalEditorsAnchor,
		externalEditorsTargetPath,
		externalEditorsTargetKind,
		loadExternalEditors,
		openExternalEditorChooser,
		closeExternalEditorChooser,
		openProjectInExternalEditor,
	};
}
