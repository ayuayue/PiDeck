import { useCallback, useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { AlertTriangle, ArrowLeft, FilePlus2, FileText, Folder, FolderPlus, Link2, Loader2, Plus, RefreshCw, Search, TerminalSquare, Trash2, Upload } from "lucide-react";
import type { FileTreeNode } from "../../../../shared/types";
import type { RemoteEntryKind } from "../../../../shared/types/remoteFiles";
import { isRemoteProject } from "../../../../shared/projectLocation";
import type { RemoteProject } from "../../../../shared/types/project";
import { projectByIdAtomFamily } from "../../atoms/project-atoms";
import { activeEditorFileAtom } from "../../atoms/app-ui-atoms";
import { useProjectServices } from "../../hooks/useProjectServices";
import { useRemoteProjectEntries } from "../../hooks/useRemoteProjectEntries";
import { useRemoteProjectSearch } from "../../hooks/useRemoteProjectSearch";
import { useRemoteContentSearch } from "../../hooks/useRemoteContentSearch";
import { RemoteContentSearchSection } from "./RemoteContentSearchSection";
import { RemoteProjectRowMenu } from "./RemoteProjectRowMenu";
import { RemoteDirWatchDegradedHint } from "../workspace/RemoteDirWatchDegradedHint";
import { useRemoteProjectTransfer } from "../../hooks/useRemoteProjectTransfer";
import { moveDestination, remoteDropOnBlankArea, remoteDropRoute, REMOTE_ENTRY_DRAG_TYPE } from "../../utils/remoteEntryDrag";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { isRemoteHostNotConnectedCode as isNotConnectedCode } from "./remoteProjectEntries";
import { createRequestGate } from "./remoteRequestGate";
import { RemoteFilePreviewPane } from "../workspace/RemoteFileEditor";
import { RemoteProjectEntryDialogs, type RemoteEntryDialog } from "./RemoteProjectEntryDialogs";
import { RemoteTrashPanel } from "./RemoteTrashPanel";
import { remoteFileEntryIsUnknown, remoteFileEntryKeepsInput } from "./remoteFileManagementState";
import { FileTreeNodeRow } from "./FileTreeRows";
import { useRemoteFileTree } from "../../hooks/useRemoteFileTree";
import { useFileTreeGitStatus } from "../../hooks/files/useFileTreeGitStatus";
import { fileTreeNodeKey, projectFileKey } from "../../utils/fileTreeLazy";
import type { RemoteSearchEntryView } from "./remoteProjectSearchState";
import { RemoteProjectSearchBar } from "./RemoteProjectSearchBar";
import { RemoteProjectTransferStatus } from "./RemoteProjectTransferStatus";
import { openRemoteFile, type RemoteFileOpenHandler, type RemoteFileOpenMode } from "./remoteFileOpenPlan";

/**
 * 远端项目目录浏览 + 文件名搜索 + 文件管理（Phase B：只消费 ProjectServices）。
 * 根来自 ProjectStore 的 canonical remotePath（跨重启恢复）；渲染层只给 projectId 与相对路径，
 * 主进程解析 host/root 并串行切换会话。数据入口统一为 `useProjectServices(project).files`：
 * 位置差异由 provider 负责，本组件只按 capabilities.files 决定入口可用性；文件管理状态机在
 * useRemoteProjectEntries（失败与空目录分开呈现），远端专属薄壳只剩回收站、图片预览与跨目录移动。
 * 点开文件与本机同一条主路径（remoteFileOpenPlan）：进中间栏阅读面，宿主没给入口才退回面板内。
 */
type RemoteProjectPanelProps = { projectId: string; projectName: string; onOpenTerminal?: () => void; onCreateSession?: () => void; onBack?: () => void; onOpenFile?: RemoteFileOpenHandler; onViewFile?: RemoteFileOpenHandler };

export function RemoteProjectPanel(props: RemoteProjectPanelProps) {
	const project = useAtomValue(projectByIdAtomFamily(props.projectId));
	// 项目清单尚未加载时宁可不渲染，也不拿“当前项目”或空 projectId 去建服务。
	if (project === undefined || !isRemoteProject(project)) return null;
	return <RemoteProjectPanelBody key={JSON.stringify([project.id, project.locator.hostId, project.locator.remotePath])} project={project} {...props} />;
}

function RemoteProjectPanelBody(props: RemoteProjectPanelProps & { project: RemoteProject }) {
	const services = useProjectServices(props.project);
	const tree = useRemoteFileTree(props.project, services);
	const treeGitStatus = useFileTreeGitStatus({ projectId: props.projectId, enabled: services.capabilities.git.read });
	const [file, setFile] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const [entryDialog, setEntryDialog] = useState<RemoteEntryDialog | null>(null);
	const [trashOpen, setTrashOpen] = useState(false);
	/** 行右键菜单：与本地文件树同一种交互（不再给每一行常驻一个「…」按钮）。 */
	const [rowMenu, setRowMenu] = useState<{ node: FileTreeNode; x: number; y: number } | null>(null);
	/** 内部拖动悬停的目录（只做视觉反馈；落点判定仍由行组件读 dataTransfer）。 */
	const [dragOverDir, setDragOverDir] = useState<string | null>(null);
	const [trashReloadToken, setTrashReloadToken] = useState(0);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	/** 请求代次闸门；组件卸载时作废所有在途结果。 */
	const gateRef = useRef(createRequestGate());
	/** 搜索状态机（自带代次闸门）；切项目由 hook 负责作废旧结果。 */
	const { state: search, run: runSearch, reset: resetSearch } = useRemoteProjectSearch(services);
	// 内容检索能力只读 S 的 capabilities.files.contentSearch（连接 hello 声明 + 位置判定已合成）。
	const contentSupported = services.capabilities.files.contentSearch;
	const contentSearch = useRemoteContentSearch({ services, supported: contentSupported });
	const canWrite = services.capabilities.files.write;
	const canTrash = services.capabilities.files.trash;
	// 行高亮跟随中间栏阅读面的活跃文件（与本地文件面板同一个 atom）；面板内兜底预览优先。
	const workbenchActiveFile = useAtomValue(activeEditorFileAtom);
	const activeFileKey = file !== null ? projectFileKey({ projectId: props.projectId, relativePath: file }) : workbenchActiveFile;

	useEffect(
		() => () => {
			gateRef.current.invalidate();
		},
		[],
	);

	const searching = search.phase !== "idle";
	const busy = tree.loadingDirs.size > 0;

	// 传输（上传/拖放/下载）整块在 hook 里：本文件已管导航、搜索、写弹框与回收站，再塞就越过行数目标。
	const transfer = useRemoteProjectTransfer({ services, directory: tree.currentDir, reload: () => tree.refresh(), setError, searching });

	const files = useRemoteProjectEntries({ services, reload: () => tree.refresh() });

	// 切换项目：树由 hook 自行重置，这里只清掉面板自己的临时状态。
	useEffect(() => {
		setFile(null);
		setError(null);
		setEntryDialog(null);
		setTrashOpen(false);
		setRowMenu(null);
	}, [props.projectId]);

	/** 搜索失败文案：稳定码；主机未连接另给可行动提示。 */
	const searchFailedText = (code: string | null): string => {
		if (code === null) return t("project.remote.requestFailed");
		return isNotConnectedCode(code) ? t("project.remote.notConnectedHint") : t("project.remote.searchFailed", { code });
	};

	/** 点开一个远端文件：宿主判据在 remoteFileOpenPlan（纯函数 + 单测），这里只喂它三件事。 */
	const viewRemoteFile = useCallback(
		(relativePath: string, openMode: RemoteFileOpenMode = "preview") => {
			gateRef.current.invalidate();
			setError(null);
			openRemoteFile({ target: { projectId: props.projectId, relativePath }, openMode, onViewFile: props.onViewFile, setInline: setFile });
		},
		[props.onViewFile, props.projectId],
	);

	/** 点开一条搜索结果：远端 path 本来就是相对项目根的，直接拆段导航；搜索态随之清空。 */
	const openResult = useCallback(
		(entry: RemoteSearchEntryView) => {
			resetSearch();
			setQuery("");
			if (entry.kind === "directory") {
				// 目录结果：在树里展开到它（含全部祖先），而不是切到一个只显示这一层的列表。
				void tree.reveal(entry.path);
				return;
			}
			viewRemoteFile(entry.path);
		},
		[resetSearch, tree, viewRemoteFile],
	);

	const bumpTrash = useCallback(() => setTrashReloadToken((value) => value + 1), []);
	/** 写失败按稳定码决定弹框去留（§10.3）：保留输入的码不关框，其余关闭；未知结果关框但照样刷新派生视图。 */
	const closeDialogAfter = useCallback((result: { ok: true } | { ok: false; code: string }, afterSuccess?: () => void) => {
		if (result.ok) {
			setEntryDialog(null);
			afterSuccess?.();
			return;
		}
		if (!remoteFileEntryKeepsInput(result.code)) setEntryDialog(null);
		if (remoteFileEntryIsUnknown(result.code)) afterSuccess?.(); // 写可能已落地：派生视图照样刷新。
	}, []);

	const submitNew = useCallback(
		(entryKind: RemoteEntryKind, parent: string, name: string) => {
			void files.createEntry(parent, entryKind, name).then((result) => closeDialogAfter(result));
		},
		[files, closeDialogAfter],
	);
	const submitRename = useCallback(
		(source: string, target: string) => {
			void files.renameEntry(source, target).then((result) => closeDialogAfter(result, bumpTrash));
		},
		[files, closeDialogAfter, bumpTrash],
	);
	const submitDelete = useCallback(
		(path: string) => {
			void files.deleteEntry(path).then((result) => closeDialogAfter(result, bumpTrash));
		},
		[files, closeDialogAfter, bumpTrash],
	);
	const submitPrune = useCallback(
		(ids: string[]) => {
			void files.pruneTrash(ids).then((result) => closeDialogAfter(result, bumpTrash));
		},
		[files, closeDialogAfter, bumpTrash],
	);
	const restoreTrash = useCallback(
		(trashId: string) => {
			void files.restoreTrash(trashId).then((result) => closeDialogAfter(result, bumpTrash));
		},
		[files, closeDialogAfter, bumpTrash],
	);

	/**
	 * 把拖动的条目移动到目标目录：复用 rename（同目录树内 rename），不新增 IPC、不放宽令牌。
	 * 拖到自身/子目录由服务端 `assertRemoteProjectEntryMove` 拒绝，这里只拦「拖到同一目录」。
	 */
	const moveInto = useCallback(
		(sourcePath: string, targetDirectory: string) => {
			const destination = moveDestination(sourcePath, targetDirectory);
			if (destination === null) return;
			void files.renameEntry(sourcePath, destination).then((result) => {
				if (result.ok) void tree.refresh();
			});
		},
		[files, tree],
	);

	const openRowDialog = (node: FileTreeNode, kind: "rename" | "delete"): void => {
		const path = node.relativePath;
		setEntryDialog(kind === "rename" ? { kind: "rename", source: path } : { kind: "delete", path, entryKind: node.type });
	};

	const dialogErrorText = files.outcome?.kind === "failed" && remoteFileEntryKeepsInput(files.outcome.code) ? files.outcome.text : null;
	const trashOutcomeText = files.outcome !== null && (files.outcome.operation === "restore" || files.outcome.operation === "prune") ? files.outcome : null;
	const fileOutcomeText = files.outcome !== null && files.outcome.operation !== "restore" && files.outcome.operation !== "prune" ? files.outcome.text : "";

	return (
		<div
			ref={scrollRef}
			className={`files-panel flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 py-3 ${transfer.dragActive ? "outline outline-2 -outline-offset-[var(--space-1)] outline-primary/60" : ""}`}
			data-testid="remote-project-drop"
			onDragOver={(event) => {
				// 内部拖动的空白 drop = 当前目录，属 no-op：既不显示禁止光标，也不会被当成上传。
				const route = remoteDropRoute({ hasFiles: event.dataTransfer.types.includes("Files"), hasEntryMarker: event.dataTransfer.types.includes(REMOTE_ENTRY_DRAG_TYPE) });
				if (route === "move") {
					event.preventDefault();
					event.dataTransfer.dropEffect = "move";
					return;
				}
				transfer.onDragOver(event);
			}}
			onDragLeave={transfer.onDragLeave}
			onDrop={(event) => {
				// 两条路径由纯函数判定（`remoteEntryDrag.ts`）：只有系统拖进来的文件才算上传。
				const route = remoteDropRoute({ hasFiles: event.dataTransfer.types.includes("Files"), hasEntryMarker: event.dataTransfer.types.includes(REMOTE_ENTRY_DRAG_TYPE) });
				if (remoteDropOnBlankArea(route)) {
					event.preventDefault();
					return;
				}
				transfer.onDrop(event);
			}}
		>
			{/* 工具行与本地文件面板同密度：图标按钮贴右，返回/新建会话/终端保留为图标动作，不额外做一条「远端项目」标题栏。 */}
			<div data-testid="remote-file-toolbar" className="flex h-8 shrink-0 items-center gap-1 border-b border-border/40 px-2">
				{props.onBack ? (
					<Button variant="ghost" size="icon-sm" data-testid="remote-project-back" aria-label={t("project.remote.back")} title={t("project.remote.back")} onClick={props.onBack}>
						<ArrowLeft className="size-4" aria-hidden="true" />
					</Button>
				) : null}
				{props.onCreateSession ? (
					<Button variant="ghost" size="icon-sm" data-testid="remote-project-new-session" aria-label={t("project.remote.newSession")} title={t("project.remote.newSession")} onClick={props.onCreateSession}>
						<Plus className="size-4" aria-hidden="true" />
					</Button>
				) : null}
				{props.onOpenTerminal ? (
					<Button variant="ghost" size="icon-sm" aria-label={t("app.terminal")} title={t("app.terminal")} onClick={props.onOpenTerminal}>
						<TerminalSquare className="size-4" aria-hidden="true" />
					</Button>
				) : null}
				<Button variant="ghost" size="icon-sm" data-testid="remote-file-root" aria-label="/" title={t("remoteFileEntry.root")} onClick={() => tree.setCurrentDir("")}>
					<span className="font-mono text-xs" aria-hidden="true">
						/
					</span>
				</Button>
				<span className="min-w-0 flex-1 truncate px-1 text-label text-muted-foreground">{props.projectName}</span>
				{!searching && !searchOpen ? (
					<>
						<Button type="button" size="icon-sm" variant="ghost" data-testid="remote-file-create" aria-label={t("remoteFileEntry.newFile")} title={t("remoteFileEntry.newFile")} disabled={files.busy || busy || !canWrite} onClick={() => setEntryDialog({ kind: "new", entryKind: "file", parent: tree.currentDir })}>
							<FilePlus2 className="size-4" />
						</Button>
						<Button type="button" size="icon-sm" variant="ghost" data-testid="remote-file-mkdir" aria-label={t("remoteFileEntry.newFolder")} title={t("remoteFileEntry.newFolder")} disabled={files.busy || busy || !canWrite} onClick={() => setEntryDialog({ kind: "new", entryKind: "directory", parent: tree.currentDir })}>
							<FolderPlus className="size-4" />
						</Button>
						{/* 上传硬限制（8 GiB / 单批 32 个 / 不支持文件夹）跟着上传按钮走：强制边界在主进程，
						   常驻一段说明会把目录树整体下挤，用户每次打开文件栏都要先读一遍规则。 */}
						<Button
							type="button"
							size="icon-sm"
							variant="ghost"
							data-testid="remote-file-upload"
							aria-label={t("remoteFileEntry.uploadAction")}
							title={`${t("remoteFileEntry.uploadAction")}\n${t("project.remote.uploadLimitHint")}`}
							disabled={files.busy || busy || !canWrite || !services.capabilities.files.upload}
							onClick={transfer.uploadFiles}
						>
							<Upload className="size-4" />
						</Button>
						<Button
							type="button"
							size="icon-sm"
							variant="ghost"
							aria-label={t("project.remote.searchPlaceholder")}
							title={t("project.remote.searchPlaceholder")}
							aria-pressed={searchOpen}
							disabled={busy}
							onClick={() => {
								setSearchOpen((open) => {
									if (open) {
										resetSearch();
										contentSearch.reset();
										setQuery("");
									}
									return !open;
								});
							}}
						>
							<Search className="size-4" />
						</Button>
						<Button type="button" size="icon-sm" variant="ghost" data-testid="remote-trash-toggle" aria-label={t("remoteTrash.title")} title={t("remoteTrash.title")} aria-expanded={trashOpen} disabled={files.busy || !canTrash} onClick={() => setTrashOpen((open) => !open)}>
							<Trash2 className="size-4" />
						</Button>
						<Button type="button" size="icon-sm" variant="ghost" aria-label={t("common.refresh")} title={t("common.refresh")} disabled={busy} onClick={() => void tree.refresh()}>
							<RefreshCw className="size-4" />
						</Button>
					</>
				) : null}
			</div>
			{searchOpen ? (
				<RemoteProjectSearchBar
					query={query}
					busy={busy}
					onQueryChange={setQuery}
					onSubmit={() => {
						void runSearch(query);
						// 名字搜索与内容搜索同一次提交、同一查询：先到的名字结果照常先渲染，内容命中稍后补上。
						void contentSearch.run(query);
					}}
					onClose={() => {
						resetSearch();
						contentSearch.reset();
						setQuery("");
						setSearchOpen(false);
					}}
				/>
			) : null}
			<RemoteProjectTransferStatus items={transfer.transfers} onCancel={transfer.cancelTransfer} onDismiss={transfer.dismissTransfer} />
			{/* 写操作结果/未知提示：固定单行高度，避免布局抖动；读失败只影响目录列表，不覆盖这条回执。 */}
			<p data-testid="remote-file-outcome" aria-live="polite" className="h-5 truncate text-label text-muted-foreground">
				{fileOutcomeText}
			</p>
			{/* 失败提示独立于空目录提示：列出失败时绝不显示「这个目录是空的」；搜索态下由搜索自己报告错误。 */}
			{error !== null && !searching ? <p className="text-label text-muted-foreground">{error}</p> : null}
			{!searching ? (
				<div className="flex flex-col">
					{/* 根层读失败：远端错误只报稳定码对应的人话，不伪造空目录。 */}
					{tree.error !== null ? <p className="px-2 py-1 text-label text-muted-foreground">{isNotConnectedCode(tree.error) ? t("project.remote.notConnectedHint") : t("project.remote.listFailed", { code: tree.error })}</p> : null}
					{tree.listed && tree.error === null && tree.nodes.length === 0 ? <p className="px-2 py-1 text-label text-muted-foreground">{t("project.remote.empty")}</p> : null}
					{tree.truncatedDirs.size > 0 ? (
						<p data-testid="remote-file-tree-truncated" className="px-2 py-1 text-label text-muted-foreground">
							{t("project.remote.directoryTruncated")}
						</p>
					) : null}
					{/* W3 深层 watch 降级提示：预算不够时目录仍可读但不会实时刷新，必须显式说明覆盖缺口。 */}
					<RemoteDirWatchDegradedHint dirWatch={tree.dirWatch} />
					{tree.nodes.map((node) => (
						<FileTreeNodeRow
							key={fileTreeNodeKey(node)}
							node={node}
							depth={0}
							expandedDirs={tree.expanded}
							// 活跃文件用项目作用域键比：远端没有本机绝对路径，之前传裸相对路径会让两边各用一套词。
							activeEditorFile={activeFileKey}
							onToggleDirectory={(key) => tree.toggle(key)}
							onFileContextMenu={(target, x, y) => setRowMenu({ node: target, x, y })}
							onViewFile={(target, openMode) => {
								// 远端节点的打开凭据是 target（项目作用域相对路径），不是本机 path。
								const relativePath = typeof target === "string" ? target : target.relativePath;
								if (relativePath.length === 0) return;
								viewRemoteFile(relativePath, openMode);
							}}
							onMoveFiles={(sourcePaths, targetDirectory) => {
								const source = sourcePaths[0];
								if (source !== undefined) moveInto(source, targetDirectory);
							}}
							dragOverDir={dragOverDir}
							onDragOverDirChange={setDragOverDir}
							scrollRef={scrollRef}
							remoteDragType={REMOTE_ENTRY_DRAG_TYPE}
							gitStatusOf={treeGitStatus.statusOf}
						/>
					))}
				</div>
			) : (
				<div className="flex flex-col gap-1">
					{search.phase === "searching" ? (
						<p className="flex items-center gap-1 text-label text-muted-foreground">
							<Loader2 className="size-3.5 animate-pideck-spin" />
							{t("project.remote.searching")}
						</p>
					) : null}
					{search.phase === "error" ? <p className="text-label text-muted-foreground">{searchFailedText(search.errorCode)}</p> : null}
					{search.phase === "empty" ? <p className="text-label text-muted-foreground">{t("project.remote.searchEmpty")}</p> : null}
					{search.phase === "results" ? (
						<>
							<p className="text-label text-muted-foreground">{t("project.remote.searchSummary", { count: search.entries.length, scanned: search.scanned })}</p>
							{/* truncated 如实来自主进程：被截断就必须明说，绝不呈现成完整结果。 */}
							{search.truncated ? (
								<p className="flex items-start gap-1 text-label text-muted-foreground">
									<AlertTriangle className="mt-1 size-3.5 shrink-0" />
									{t("project.remote.searchTruncated")}
								</p>
							) : null}
							<ul className="flex flex-col gap-1">
								{search.entries.map((entry) => (
									<li key={entry.path} className="shrink-0">
										<button type="button" className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-label hover:bg-muted/60" disabled={busy || entry.kind === "other"} onClick={() => openResult(entry)}>
											{entry.kind === "directory" ? <Folder className="size-3.5 shrink-0" /> : entry.kind === "file" ? <FileText className="size-3.5 shrink-0" /> : <Link2 className="size-3.5 shrink-0" />}
											<span className="min-w-0 flex-1 truncate">{entry.name}</span>
											<span className="min-w-0 max-w-[45%] truncate font-mono text-muted-foreground">{entry.path}</span>
											{entry.bytes !== undefined ? <span className="shrink-0 text-muted-foreground">{entry.bytes} B</span> : null}
											{entry.kind === "other" ? <span className="shrink-0 text-muted-foreground">{t("project.remote.linkNotFollowed")}</span> : null}
										</button>
									</li>
								))}
							</ul>
						</>
					) : null}
					<RemoteContentSearchSection
						supported={contentSupported}
						query={query}
						results={contentSearch.results}
						isSearching={contentSearch.isSearching}
						onOpenHit={(path) => {
							// 远端正文命中的 path 是项目相对路径：与名字搜索结果走同一个编辑器入口。
							resetSearch();
							contentSearch.reset();
							setQuery("");
							viewRemoteFile(path);
						}}
						onHitContextMenu={(node, x, y) => setRowMenu({ node: { name: node.name, path: node.path, relativePath: node.relativePath, type: "file" }, x, y })}
					/>
				</div>
			)}
			{rowMenu !== null ? (
				<RemoteProjectRowMenu
					menu={rowMenu}
					busy={files.busy || busy}
					onOpenInEditor={props.onOpenFile === undefined ? undefined : () => props.onOpenFile?.({ projectId: props.projectId, relativePath: rowMenu.node.relativePath })}
					canWrite={canWrite}
					canDownload={services.capabilities.files.read && services.capabilities.files.download}
					onClose={() => setRowMenu(null)}
					onDownload={() => {
						transfer.downloadFile(rowMenu.node.relativePath);
						setRowMenu(null);
					}}
					onRename={() => {
						openRowDialog(rowMenu.node, "rename");
						setRowMenu(null);
					}}
					onDelete={() => {
						openRowDialog(rowMenu.node, "delete");
						setRowMenu(null);
					}}
				/>
			) : null}
			{!searching ? <RemoteTrashPanel projectId={props.projectId} open={trashOpen} reloadToken={trashReloadToken} busy={files.busy} outcome={trashOutcomeText} onRestore={restoreTrash} onRequestPrune={(ids, count) => setEntryDialog({ kind: "prune", ids, count })} /> : null}
			{/* 兜底预览：只有宿主没给中间栏入口时才会出现（见 remoteFileOpenPlan）。 */}
			{file !== null ? <RemoteFilePreviewPane key={JSON.stringify([props.projectId, file])} services={services} path={file} canWrite={canWrite} /> : null}
			<RemoteProjectEntryDialogs dialog={entryDialog} busy={files.busy} errorText={dialogErrorText} onClose={() => setEntryDialog(null)} onCreate={submitNew} onRename={submitRename} onDelete={submitDelete} onPrune={submitPrune} />
		</div>
	);
}
