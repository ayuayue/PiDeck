import { projectFileKey } from "../utils/fileTreeLazy";
import { t as i18nT } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSetAtom, useStore } from "jotai";
import { activeEditorFileAtom } from "../atoms/app-ui-atoms";
import { projectByIdAtomFamily } from "../atoms/project-atoms";
import { desktopApi } from "../desktopApi";
import { remoteProjectFilePorts } from "../services/projectFileService";
import type { ProjectFileText, ProjectTextSaveReceipt } from "../services/projectServiceContracts";
import { isRemoteProject } from "../../../shared/projectLocation";
import type { AgentTab, CommitEntry, GitChangedFile, GitResourceGroupType, Project, ProjectFileAccessScope, ProjectFileTarget } from "../../../shared/types";
import type { WorkspaceContentOpenMode } from "../../../shared/types/settings";
import type { DrawerPanel, SessionModifiedFile } from "../components/app/AppParts";
import { openPermanentEditorTab, openPreviewEditorTab, promotePreviewEditorTab as nextPreviewAfterPromote, type EditorTabOpenMode } from "../utils/editorTabs";
import { resolveFileLinkPath } from "../utils/filePathLinks";
import { getRendererHomeDir } from "../utils/rendererHomeDir";

const EDITOR_TAB_LIMIT = 5;
const EDITOR_TAB_TEXT_BUDGET = 24 * 1024 * 1024;

interface EditorTab {
	id: string;
	filePath: string;
	fileTarget?: ProjectFileTarget;
	mode: "view" | "diff";
	originalContent: string;
	modifiedContent?: string;
	allowSave: boolean;
	tabKey?: string;
	label?: string;
	preserveDrawer?: boolean;
	/** 打开后滚动定位的目标行（1 起，来自 `path:line` 链接位置标记）；
	 * 仅显式携带时写入，普通重复点击不覆盖已有定位。 */
	initialLine?: number;
	/** 项目文件入口的读取授权；随 tab 固化，不能在加载时改读当前焦点项目。 */
	fileAccessScope?: ProjectFileAccessScope;
	lastAccess: number;
}

/**
 * 中间栏 Git Diff 的载荷：本机（IPC 取内容）与远端（helper 取内容）共用同一个形状。
 * 远端面板自己取内容后交给 `showGitDiff`，位置/布局规则因此只有一处。
 */
export interface GitDrawerDiff {
	projectId: string;
	target: ProjectFileTarget;
	filePath: string;
	originalContent: string;
	modifiedContent: string;
	label: string;
}

export interface UseFileEditorInput {
	preserveTabsForGit?: boolean;
	activeProjectId: string | undefined;
	activeProjectIdRef: React.MutableRefObject<string | undefined>;
	activeAgent: AgentTab | null;
	activeProject: Project | null;
	drawer: DrawerPanel | null;
	modifiedFiles: SessionModifiedFile[];
	setDrawer: (panel: DrawerPanel | null) => void;
	setDrawerCollapsed: (collapsed: boolean) => void;
	/** 设置中的默认打开方式；每次新打开文件/Diff 时采用 */
	contentOpenMode: WorkspaceContentOpenMode;
	showToast: (message: string, duration?: number) => void;
	/** 读取文件内容的 API；maxBytes 用于编辑器大文件前置拦截（主进程 stat 检查，不传输超限内容） */
	readFileContent: (path: string | ProjectFileTarget, maxBytes?: number, scope?: ProjectFileAccessScope) => Promise<string>;
	/** 读取 Git 原始内容的 API */
	readGitOriginalContent: (target: ProjectFileTarget) => Promise<string>;
	/** 保存文件内容的 API；项目来源的 tab 必须把同一授权 scope 带到写入边界 */
	writeFileContent: (path: string | ProjectFileTarget, content: string, scope?: ProjectFileAccessScope, expectedRevision?: string) => Promise<void>;
	/** 系统打开文件 */
	openFile: (path: string | ProjectFileTarget) => Promise<void>;
	/** 获取 Git 工作区差异 */
	workspaceFileDiff: (
		projectId: string,
		group: GitResourceGroupType,
		target: ProjectFileTarget,
		repoTarget?: ProjectFileTarget,
	) => Promise<{
		path: string;
		target: ProjectFileTarget;
		displayPath: string;
		originalContent: string;
		modifiedContent: string;
	} | null>;
	/** 获取 Git 提交文件差异 */
	commitFileDiff: (
		projectId: string,
		hash: string,
		target: ProjectFileTarget,
		originalTarget?: ProjectFileTarget,
		repoTarget?: ProjectFileTarget,
	) => Promise<{
		path: string;
		target: ProjectFileTarget;
		displayPath: string;
		originalContent: string;
		modifiedContent: string;
	} | null>;
	/** 翻译函数 */
	t: typeof i18nT;
}

export interface UseFileEditorOutput {
	/** 中间栏内容布局：分屏或占满中间栏（不再进侧栏抽屉） */
	editorMode: WorkspaceContentOpenMode;
	toggleEditorMode: () => void;
	editorTabs: EditorTab[];
	activeTabId: string | null;
	activeTab: EditorTab | null;
	editorTabAccessSequenceRef: React.MutableRefObject<number>;
	readEditorFileContent: (path: string | ProjectFileTarget, maxBytes?: number, scope?: ProjectFileAccessScope) => Promise<string | ProjectFileText>;
	readEditorOriginalContent: (target?: ProjectFileTarget) => Promise<string>;
	saveEditorFileContent: (path: string | ProjectFileTarget, content: string, scope?: ProjectFileAccessScope, expectedRevision?: string) => Promise<void | ProjectTextSaveReceipt>;
	openEditorTab: (path: string | ProjectFileTarget, mode: "view" | "diff", originalContent?: string, modifiedContent?: string, allowSave?: boolean, tabKey?: string, label?: string, preserveDrawer?: boolean, openMode?: EditorTabOpenMode, initialLine?: number, fileAccessScope?: ProjectFileAccessScope) => void;
	closeEditorTab: (tabId: string) => void;
	selectEditorTab: (tabId: string) => void;
	/** dirty 翻转上报（Wave 5 关闭保护） */
	markEditorTabDirty: (tabId: string, dirty: boolean) => void;
	isEditorTabDirty: (tabId: string) => boolean;
	dirtyEditorTabIds: ReadonlySet<string>;
	/** 双击预览 Tab → 常驻 */
	promotePreviewEditorTab: (tabId: string) => void;
	/** 只读 tab（项目外文件）由用户显式「转为可编辑」后补上保存能力 */
	allowSaveEditorTab: (tabId: string) => void;
	/** VS Code 式预览 Tab id（斜体）；至多一个 */
	previewEditorTabId: string | null;
	openFilePath: (path: string | ProjectFileTarget) => void;
	/** 单击默认 preview；双击传 permanent。readOnly=true 时不提供保存/自动保存（项目外文件）。远端文件入口用 ProjectFileTarget。 */
	viewFilePath: (path: string | ProjectFileTarget, openMode?: EditorTabOpenMode, initialLine?: number, fileAccessScope?: ProjectFileAccessScope, readOnly?: boolean) => void;
	diffFilePath: (path: string, originalContent?: string, content?: string) => void;
	openWorkspaceFileDiff: (group: GitResourceGroupType, target: ProjectFileTarget, repoTarget?: ProjectFileTarget) => Promise<void>;
	openCommitFileDiff: (commit: CommitEntry, file: GitChangedFile, repoTarget?: ProjectFileTarget) => Promise<void>;
	closeGitDiff: () => void;
	/** 仅关闭 Git Diff，保留所有文件 tab。closeGitDiff 会同时关闭已保存的 tab。 */
	dismissGitDiff: () => void;
	gitDiffDisplayMode: WorkspaceContentOpenMode;
	gitDrawerDiff: GitDrawerDiff | null;
	/** 中间栏展示一份 Git Diff（内容可由远端服务提供）；布局取设置内容打开方式。 */
	showGitDiff: (diff: GitDrawerDiff) => void;
	toggleGitDiffDisplayMode: () => void;
	prevDrawerPanelRef: React.MutableRefObject<DrawerPanel | null>;
	clearEditorBack: () => DrawerPanel | null;
	gitDiffRequestSequenceRef: React.MutableRefObject<number>;
}

export function useFileEditor(input: UseFileEditorInput): UseFileEditorOutput {
	const { activeProjectId, activeProjectIdRef, activeAgent, activeProject, drawer, modifiedFiles, setDrawer, setDrawerCollapsed, contentOpenMode, showToast, readFileContent, readGitOriginalContent, writeFileContent, openFile, workspaceFileDiff, commitFileDiff, t } = input;

	const contentOpenModeRef = useRef(contentOpenMode);
	const preserveTabsForGitRef = useRef(input.preserveTabsForGit);
	preserveTabsForGitRef.current = input.preserveTabsForGit;
	contentOpenModeRef.current = contentOpenMode;

	// ---- 中间栏内容布局（split | maximize）----
	const [editorMode, setEditorMode] = useState<WorkspaceContentOpenMode>(contentOpenMode);
	const editorModeRef = useRef<WorkspaceContentOpenMode>(contentOpenMode);
	const toggleEditorMode = useCallback(() => {
		const next: WorkspaceContentOpenMode = editorModeRef.current === "maximize" ? "split" : "maximize";
		editorModeRef.current = next;
		setEditorMode(next);
	}, []);

	// ---- Git diff state（展示在中间栏 ContentHost，不再叠在抽屉里）----
	const gitDiffRequestSequenceRef = useRef(0);
	const [gitDrawerDiff, setGitDrawerDiff] = useState<GitDrawerDiff | null>(null);
	const [gitDiffDisplayMode, setGitDiffDisplayMode] = useState<WorkspaceContentOpenMode>(contentOpenMode);

	const toggleGitDiffDisplayMode = useCallback(() => {
		setGitDiffDisplayMode((mode) => (mode === "maximize" ? "split" : "maximize"));
	}, []);

	useEffect(() => {
		gitDiffRequestSequenceRef.current += 1;
		setGitDrawerDiff(null);
		setGitDiffDisplayMode(contentOpenModeRef.current);
	}, [activeProjectId]);

	// ---- editor tabs ----
	const editorTabAccessSequenceRef = useRef(0);
	const [editorTabs, setEditorTabs] = useState<EditorTab[]>([]);
	// 有未保存改动的 tab id 集合（Wave 5 关闭保护）：FileDiffViewer 的 dirty 翻转上报维护。
	// 用 ref 存真值 + state 只为触发渲染面（tab 黄点/关闭确认取值都走 ref 读最新）。
	const [dirtyEditorTabIds, setDirtyEditorTabIds] = useState<ReadonlySet<string>>(() => new Set());
	const dirtyEditorTabIdsRef = useRef<Set<string>>(new Set());
	const [activeTabId, setActiveTabId] = useState<string | null>(null);
	/** VS Code 式预览 Tab：至多一个；单击打开会替换它 */
	const [previewEditorTabId, setPreviewEditorTabId] = useState<string | null>(null);
	// tabs / preview 同步 ref：openEditorTab/closeEditorTab 需要在 updater 外计算 next——
	// StrictMode 双调用 updater 内的 crypto.randomUUID/setActiveTabId 会产生两个
	// 不同 id，导致 activeTabId 与 editorTabs 不一致 → 首次打开文件空白
	const editorTabsRef = useRef<EditorTab[]>([]);
	editorTabsRef.current = editorTabs;
	const previewEditorTabIdRef = useRef<string | null>(null);
	previewEditorTabIdRef.current = previewEditorTabId;
	const activeTab = useMemo(() => editorTabs.find((t) => t.id === activeTabId) ?? null, [editorTabs, activeTabId]);
	// 活跃文件路径同步到 atom：文件抽屉树行高亮「当前预览/编辑中的文件」（含预览 tab），
	// tab 全关时回写 null 让高亮消失。见 activeEditorFileAtom 注释。
	const setActiveEditorFile = useSetAtom(activeEditorFileAtom);
	useEffect(() => {
		// 身份优先用项目作用域键（W1）：tab 有 fileTarget 时它就是与位置无关的身份，
		// 树行判活跃只用这一种；没有 target 的 tab（从 chip / Git 面板直接打开）仍回落到 filePath。
		const target = activeTab?.fileTarget;
		setActiveEditorFile(target === undefined ? (activeTab?.filePath ?? null) : projectFileKey(target));
	}, [activeTab, setActiveEditorFile]);

	/** 仅关掉 Git Diff，保留文件 tab（打开文件时不应毁掉已有预览/常驻栏） */
	const dismissGitDiffOnly = useCallback(() => {
		gitDiffRequestSequenceRef.current += 1;
		setGitDrawerDiff(null);
		setGitDiffDisplayMode(contentOpenModeRef.current);
	}, []);

	// 未落盘的正文和待执行的保存都在 viewer 内，必须保留对应 tab 的实例。
	const dismissCleanEditorTabs = useCallback(() => {
		const remaining = editorTabsRef.current.filter((tab) => dirtyEditorTabIdsRef.current.has(tab.id));
		setEditorTabs(remaining);
		setActiveTabId((current) => (remaining.some((tab) => tab.id === current) ? current : (remaining.at(-1)?.id ?? null)));
		setPreviewEditorTabId(null);
	}, []);

	/**
	 * 在中间栏展示一份 Git Diff。本机与远端同一条出口：布局取设置里的 workspaceContentOpenMode，
	 * 不再由调用方自带 displayMode（远端曾把 diff 塞进抽屉里一小块，与本机两种位置）。
	 */
	const showGitDiff = useCallback(
		(diff: GitDrawerDiff) => {
			const mode = contentOpenModeRef.current;
			// 简洁模式保留文件列表；标签模式打开 Git 时收起已保存的文件。
			if (!preserveTabsForGitRef.current) {
				dismissCleanEditorTabs();
			}
			editorModeRef.current = mode;
			setEditorMode(mode);
			setGitDiffDisplayMode(mode);
			setGitDrawerDiff(diff);
		},
		[dismissCleanEditorTabs],
	);

	/** 关闭 Git Diff，保留仍有未保存内容的编辑器。 */
	const dismissWorkbenchContent = useCallback(() => {
		gitDiffRequestSequenceRef.current += 1;
		setGitDrawerDiff(null);
		setGitDiffDisplayMode(contentOpenModeRef.current);
		dismissCleanEditorTabs();
		editorModeRef.current = contentOpenModeRef.current;
		setEditorMode(contentOpenModeRef.current);
	}, [dismissCleanEditorTabs]);

	// ---- IO callbacks ----
	// 隐藏标签也可能自动保存。按标签自己的项目取远端文本端口，不能跟随焦点项目。
	const store = useStore();
	const remoteText = useCallback(
		(target: string | ProjectFileTarget, scope?: ProjectFileAccessScope) => {
			if (typeof target === "string" || scope !== undefined) return;
			const project = store.get(projectByIdAtomFamily(target.projectId));
			if (project && isRemoteProject(project)) return { target, port: remoteProjectFilePorts(target.projectId, desktopApi) };
		},
		[store],
	);
	const readEditorFileContent = useCallback<UseFileEditorOutput["readEditorFileContent"]>(
		(path, maxBytes, scope) => {
			const remote = remoteText(path, scope);
			return remote ? remote.port.readText(remote.target, { maxBytes }) : readFileContent(path, maxBytes, scope);
		},
		[remoteText, readFileContent],
	);
	const readEditorOriginalContent = useCallback((target?: ProjectFileTarget) => (target ? readGitOriginalContent(target) : Promise.resolve("")), [readGitOriginalContent]);
	const saveEditorFileContent = useCallback<UseFileEditorOutput["saveEditorFileContent"]>(
		(path, content, scope, expectedRevision) => {
			const remote = remoteText(path, scope);
			return remote ? remote.port.writeText(remote.target, content, expectedRevision) : writeFileContent(path, content, scope, expectedRevision);
		},
		[remoteText, writeFileContent],
	);

	// ---- tab management helpers ----
	const editorTabTextBytes = (tab: EditorTab) => (tab.originalContent.length + (tab.modifiedContent?.length ?? 0)) * 2;

	const trimEditorTabs = (tabs: EditorTab[], protectedId: string) => {
		const next = [...tabs];
		let textBytes = next.reduce((sum, tab) => sum + editorTabTextBytes(tab), 0);
		while (next.length > 1 && (next.length > EDITOR_TAB_LIMIT || textBytes > EDITOR_TAB_TEXT_BUDGET)) {
			const candidates = next.filter((tab) => tab.id !== protectedId && !dirtyEditorTabIdsRef.current.has(tab.id));
			if (candidates.length === 0) break;
			const oldest = candidates.reduce((left, right) => (left.lastAccess <= right.lastAccess ? left : right));
			const index = next.findIndex((tab) => tab.id === oldest.id);
			const [removed] = next.splice(index, 1);
			if (removed) textBytes -= editorTabTextBytes(removed);
		}
		return next;
	};

	const openEditorTab = useCallback(
		(path: string | ProjectFileTarget, mode: "view" | "diff", originalContent?: string, modifiedContent?: string, allowSave = true, tabKey?: string, label?: string, preserveDrawer = false, openMode: EditorTabOpenMode = "permanent", initialLine?: number, fileAccessScope?: ProjectFileAccessScope) => {
			const fileTarget = typeof path === "string" ? undefined : path;
			const filePath = typeof path === "string" ? path : path.relativePath;
			// updater 纯化：StrictMode 双调用下，updater 内 crypto.randomUUID/嵌套
			// setState 会产生两个不同 id → activeTabId 与 editorTabs 不一致 → 首次空白。
			// 改为在闭包内读同步 ref 计算 next，setState 传值（幂等，双调用安全）
			// 预览/常驻名单由 editorTabs 纯策略决定；内容字段再写回 active tab。
			const prev = editorTabsRef.current;
			const previewId = previewEditorTabIdRef.current;
			const candidate: EditorTab = {
				id: crypto.randomUUID(),
				filePath,
				fileTarget,
				mode,
				originalContent: originalContent ?? "",
				modifiedContent,
				allowSave,
				tabKey,
				label,
				preserveDrawer,
				...(initialLine !== undefined ? { initialLine } : {}),
				fileAccessScope,
				lastAccess: ++editorTabAccessSequenceRef.current,
			};
			const strategy = openMode === "preview" ? openPreviewEditorTab(prev, previewId, candidate) : openPermanentEditorTab(prev, previewId, candidate);

			let nextTabs = strategy.tabs.map((tab) =>
				tab.id === strategy.activeId
					? {
							...tab,
							mode,
							originalContent: originalContent ?? "",
							modifiedContent,
							allowSave,
							tabKey,
							label,
							preserveDrawer,
							...(initialLine !== undefined ? { initialLine } : {}),
							fileTarget,
							fileAccessScope,
							lastAccess: candidate.lastAccess,
						}
					: tab,
			);
			nextTabs = trimEditorTabs(nextTabs, strategy.activeId);
			// trim 可能挤掉预览 Tab；预览 id 必须以仍在列表中的为准
			const nextPreview = strategy.previewId && nextTabs.some((tab) => tab.id === strategy.previewId) ? strategy.previewId : null;

			setEditorTabs(nextTabs);
			setActiveTabId(strategy.activeId);
			setPreviewEditorTabId(nextPreview);
		},
		[],
	);

	/**
	 * 只读 tab「转为可编辑」：只读用 allowSave=false 表达，这里只在用户显式确认后
	 * 把它翻成 true，FileDiffViewer 才会挂上自动保存与 Ctrl+S。
	 * 只改目标 tab，不碰 scope——项目外文件仍然没有 projectId 边界，与打开时一致。
	 */
	const allowSaveEditorTab = useCallback((tabId: string) => {
		const prev = editorTabsRef.current;
		const target = prev.find((tab) => tab.id === tabId);
		if (!target || target.allowSave) return;
		setEditorTabs(prev.map((tab) => (tab.id === tabId ? { ...tab, allowSave: true } : tab)));
	}, []);

	/** dirty 翻转上报（Wave 5）：只登记/摘除集合成员，真值留在 FileDiffViewer。 */
	const markEditorTabDirty = useCallback((tabId: string, dirty: boolean) => {
		const prev = dirtyEditorTabIdsRef.current;
		const has = prev.has(tabId);
		if (dirty === has) return;
		const next = new Set(prev);
		if (dirty) next.add(tabId);
		else next.delete(tabId);
		dirtyEditorTabIdsRef.current = next;
		setDirtyEditorTabIds(next);
	}, []);

	const isEditorTabDirty = useCallback((tabId: string) => dirtyEditorTabIdsRef.current.has(tabId), []);

	const closeEditorTab = useCallback(
		(tabId: string) => {
			// updater 纯化（同上）：副作用移出
			const prev = editorTabsRef.current;
			const idx = prev.findIndex((t) => t.id === tabId);
			if (idx < 0) return;
			const next = prev.filter((t) => t.id !== tabId);
			if (dirtyEditorTabIdsRef.current.has(tabId)) markEditorTabDirty(tabId, false);
			setEditorTabs(next);
			setPreviewEditorTabId((current) => (current === tabId ? null : current));
			if (next.length === 0) {
				setActiveTabId(null);
				setPreviewEditorTabId(null);
				// 关闭最后一个 tab 后复位为设置默认布局，避免残留 maximize
				editorModeRef.current = contentOpenModeRef.current;
				setEditorMode(contentOpenModeRef.current);
			} else if (tabId === activeTabId) {
				const neighborIdx = Math.min(idx, next.length - 1);
				setActiveTabId(next[neighborIdx].id);
			}
		},
		[activeTabId],
	);

	const selectEditorTab = useCallback((tabId: string) => {
		setEditorTabs((current) => current.map((tab) => (tab.id === tabId ? { ...tab, lastAccess: ++editorTabAccessSequenceRef.current } : tab)));
		setActiveTabId(tabId);
	}, []);

	/** 双击预览 Tab → 常驻（清 preview 标记） */
	const promotePreviewEditorTab = useCallback((tabId: string) => {
		setPreviewEditorTabId((current) => nextPreviewAfterPromote(current, tabId));
	}, []);

	// ---- drawer panel restore ref ----
	const prevDrawerPanelRef = useRef<DrawerPanel | null>(null);

	const clearEditorBack = useCallback(() => {
		const prev = prevDrawerPanelRef.current;
		prevDrawerPanelRef.current = null;
		setActiveTabId(null);
		setEditorTabs([]);
		setPreviewEditorTabId(null);
		return prev;
	}, []);

	// 注意：不要在 tab 清空时自动 setDrawer(null)。编辑器 rail 仍是活动栏入口，
	// 空 tab 时由 DrawerSurface 渲染空状态引导；阅读面已迁到中间栏 ContentHost。

	// ---- file actions ----
	const openFilePath = useCallback(
		(path: string | ProjectFileTarget) => {
			const displayPath = typeof path === "string" ? path : path.relativePath;
			// `~/x` 先展开成家目录绝对路径（issue #426），否则编辑器 / 文件面板会拿到字面 `~` 路径
			const resolvedPath = typeof path === "string" ? resolveFileLinkPath(path, activeAgent?.cwd ?? activeProject?.path, undefined, getRendererHomeDir()) : path;
			if (!resolvedPath) {
				showToast(t("app.fileLinkCannotResolve", { path: displayPath }));
				return;
			}
			void openFile(resolvedPath).catch((error) => {
				showToast(
					t("app.openFileFailed", {
						error: error instanceof Error ? error.message : String(error),
					}),
				);
			});
		},
		[activeAgent?.cwd, activeProject?.path, openFile, showToast, t],
	);

	const viewFilePath = useCallback(
		(path: string | ProjectFileTarget, openMode: EditorTabOpenMode = "preview", initialLine?: number, fileAccessScope?: ProjectFileAccessScope, readOnly = false) => {
			// 只清 Git Diff，保留已有文件 tab——否则预览/多 tab 无法成立
			dismissGitDiffOnly();
			// readOnly 用 allowSave=false 表达：FileDiffViewer 只在该值为真时才挂保存与自动保存，
			// 因此项目外文件确认后的「只读查看」不会变成「可写任意路径」。
			openEditorTab(path, "view", undefined, undefined, !readOnly, undefined, undefined, false, openMode, initialLine, fileAccessScope);
			const mode = contentOpenModeRef.current;
			editorModeRef.current = mode;
			setEditorMode(mode);
			// 阅读面进中间栏；抽屉保持文件树导航，不再切到 editor 面板
			prevDrawerPanelRef.current = drawer;
		},
		[drawer, openEditorTab, dismissGitDiffOnly],
	);

	const diffFilePath = useCallback(
		(path: string, originalContent?: string, content?: string) => {
			const modified = modifiedFiles.find((f) => f.path === path);
			const resolvedOriginal = originalContent ?? modified?.originalContent ?? "";
			const resolvedModified = content ?? modified?.content ?? undefined;
			dismissGitDiffOnly();
			const mode = contentOpenModeRef.current;
			editorModeRef.current = mode;
			setEditorMode(mode);
			// Diff 来自明确意图（消息/工具），按常驻打开，避免被下次单击预览挤掉
			openEditorTab(path, "diff", resolvedOriginal, resolvedModified, true, undefined, undefined, false, "permanent");
		},
		[modifiedFiles, dismissGitDiffOnly, openEditorTab],
	);

	const openWorkspaceFileDiffFn = useCallback(
		async (group: GitResourceGroupType, target: ProjectFileTarget, repoTarget?: ProjectFileTarget) => {
			if (!activeProjectId) return;
			const projectId = activeProjectId;
			const request = ++gitDiffRequestSequenceRef.current;
			try {
				// repoPath 来自 Git 侧栏当前选中仓库；缺省仍读项目根，兼容单仓。
				const diff = await workspaceFileDiff(projectId, group, target, repoTarget);
				if (activeProjectIdRef.current !== projectId || request !== gitDiffRequestSequenceRef.current) return;
				if (!diff) {
					showToast(t("git.workspaceDiffUnavailable"));
					return;
				}
				const groupLabel = group === "index" ? t("git.stagedChanges") : group === "merge" ? t("git.mergeChanges") : t("git.changes");
				showGitDiff({
					projectId,
					target: diff.target,
					filePath: diff.path,
					originalContent: diff.originalContent,
					modifiedContent: diff.modifiedContent,
					label: `${diff.displayPath.split(/[/\\]/).pop() ?? diff.displayPath} (${groupLabel})`,
				});
			} catch (error) {
				if (activeProjectIdRef.current === projectId && request === gitDiffRequestSequenceRef.current) {
					showToast(error instanceof Error ? error.message : String(error));
				}
			}
		},
		[activeProjectId, activeProjectIdRef, workspaceFileDiff, showToast, t, showGitDiff],
	);

	const openCommitFileDiffFn = useCallback(
		async (commit: CommitEntry, file: GitChangedFile, repoTarget?: ProjectFileTarget) => {
			if (!activeProjectId) return;
			const projectId = activeProjectId;
			const request = ++gitDiffRequestSequenceRef.current;
			try {
				const diff = await commitFileDiff(projectId, commit.hash, file.target, file.originalTarget, repoTarget);
				if (activeProjectIdRef.current !== projectId || request !== gitDiffRequestSequenceRef.current) return;
				if (!diff) {
					showToast(t("git.fileDiffUnavailable"));
					return;
				}
				showGitDiff({
					projectId,
					target: diff.target,
					filePath: diff.path,
					originalContent: diff.originalContent,
					modifiedContent: diff.modifiedContent,
					label: `${diff.displayPath.split(/[/\\]/).pop() ?? diff.displayPath} (${commit.shortHash})`,
				});
			} catch (error) {
				if (activeProjectIdRef.current === projectId && request === gitDiffRequestSequenceRef.current) {
					showToast(error instanceof Error ? error.message : String(error));
				}
			}
		},
		[activeProjectId, activeProjectIdRef, commitFileDiff, showToast, t, showGitDiff],
	);

	return {
		editorMode,
		toggleEditorMode,
		editorTabs,
		activeTabId,
		activeTab,
		editorTabAccessSequenceRef,
		readEditorFileContent,
		readEditorOriginalContent,
		saveEditorFileContent,
		openEditorTab,
		closeEditorTab,
		selectEditorTab,
		markEditorTabDirty,
		isEditorTabDirty,
		dirtyEditorTabIds,
		promotePreviewEditorTab,
		allowSaveEditorTab,
		previewEditorTabId,
		openFilePath,
		viewFilePath,
		diffFilePath,
		openWorkspaceFileDiff: openWorkspaceFileDiffFn,
		openCommitFileDiff: openCommitFileDiffFn,
		showGitDiff,
		// 阅读面关闭钮：清 Diff + 文件 tab，避免「关不完」
		closeGitDiff: dismissWorkbenchContent,
		// 与新打开文件 tab 同时使用时只清 Diff：Diff 在阅读面独占优先级，不清的话新 tab 被压住看起来“打不开”。
		dismissGitDiff: dismissGitDiffOnly,
		gitDiffDisplayMode,
		gitDrawerDiff,
		toggleGitDiffDisplayMode,
		gitDiffRequestSequenceRef,
		prevDrawerPanelRef,
		clearEditorBack,
	};
}
