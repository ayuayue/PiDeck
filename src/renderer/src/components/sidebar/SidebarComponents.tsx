import { useState, useRef, useEffect, useMemo, type ReactNode } from "react";
import {
	Archive,
	Boxes,
	Check,
	CircleAlert,
	CircleDot,
	CircleStop,
	Clock,
	Code2,
	Copy,
	Download,
	FileDown,
	FileText,
	Filter,
	Fingerprint,
	Folder,
	FolderSearch,
	GitBranch,
	Link2,
	List,
	LoaderCircle,
	ArrowUpDown,
	MessageCircle,
	Pencil,
	Pin,
	PinOff,
	Play,
	Plus,
	PanelRight,
	ListRestart,
	RefreshCcw,
	Radio,
	RefreshCw,
	RotateCw,
	ScrollText,
	Settings2,
	SquarePen,
	Star,
	StarOff,
	Trash2,
	UserPlus,
	XCircle,
} from "lucide-react";
import { t } from "../../i18n";
import { copyTextWithCopiedNotice } from "../../utils/clipboardNotice";
import { canRunSessionAction, type SessionReloadMode, type SessionRunAction, type SessionRunCapabilities } from "../../utils/sessionCommands";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui-shadcn/alert-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui-shadcn/dialog";
import { X } from "lucide-react";
import { cn } from "../../lib/utils";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import { Button } from "../ui-shadcn/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui-shadcn/table";
import type { SessionSummary, Project, AgentTab, ArchivedDshSession, ArchivedPiSession, RemoteArchivedSessionDeleteAnswerResult, RemoteArchivedSessionDeleteRequestResult, SessionSortModeId } from "../../../../shared/types";
import { SESSION_SORT_MODES, resolveSessionSortMode } from "../../sessionSortModes";
import { worktreeSlugify } from "../../../../shared/worktreeSlug";
import { SessionSourceBadge, SessionBackendMark, SessionChannelMark, SideTaskMark, DshSourceBadge, AcpSourceBadge, ImageGenSourceBadge } from "../session/SessionSourceBadge";
import { SOURCE_FILTER_LABELS } from "./sourceFilterLabels";
import { Checkbox } from "../ui-shadcn/checkbox";
import { Input } from "../ui-shadcn/input";
import { Label } from "../../components/ui-shadcn/label";
import { SESSION_FILTER_PILLS, filterSessionsByPills, pillsPresentIn, type SessionFilterPill } from "../../sessionFilterPills";
import {
	archivedDshWorkspaceLabel,
	archivedPiWorkspaceLabel,
	canDeleteManagerArchivedRow,
	filterArchivedDshByFamily,
	filterArchivedPiByFamily,
	isRemoteArchivedPiRow,
	managerArchivedDshLabel,
	managerArchivedRowKey,
	mergeManagerArchived,
	sessionManagerRowKey,
	sessionWorkspaceLabel,
	worktreeFamilyProjects,
	type ManagerArchivedRow,
} from "../../sessionManagerModel";
import { remoteArchivedDeleteErrorKey, remoteArchivedDeleteRowPhase } from "../../utils/remoteArchivedDeleteState";
import { ManagerArchivedLoadErrorRow } from "./ManagerArchivedLoadErrorRow";
import { shouldShowWorktreeMenuEntry } from "../../utils/worktreeEntryGate";
import { useRemoteArchivedSessionDelete } from "../../hooks/useRemoteArchivedSessionDelete";
import { DiscoveredAcpCount } from "./DiscoveredAcpCount";
import { AcpImportMenuEntry } from "./AcpImportMenuEntry";
/**
 * 工作区标签（会话管理弹窗内复用）：worktree 家族聚合后，非主工作区会话
 * 用它标注所属工作区目录名，让用户在列表里一眼区分。
 */
function WorkspaceTag(props: { label: string }) {
	return (
		<span className="inline-flex shrink-0 items-center gap-1 rounded-xs border border-border-subtle bg-bg-muted px-1 py-px text-micro text-muted-foreground" title={t("sessionManager.workspaceTag", { name: props.label })}>
			<GitBranch size={10} strokeWidth={2} aria-hidden="true" />
			<span className="max-w-24 truncate">{props.label}</span>
		</span>
	);
}

export function SessionManagerModal(props: {
	sessions: SessionSummary[];
	/** 弹窗项目上下文（worktree 家族聚合 + 归档按家族过滤 + 行工作区标签所需）。 */
	projects: readonly Project[];
	/** 触发打开弹窗的项目 id（家族根或 worktree 子项目均可）。 */
	projectId: string;
	onClose: () => void;
	onRename: (session: SessionSummary) => void;
	onExport: (session: SessionSummary) => void;
	onDelete: (sessions: SessionSummary[]) => void;
	/** 归档会话（可恢复）；运行中的会话由主进程拒绝，失败已由 action 层 toast、弹窗保持打开 */
	onArchive: (sessions: SessionSummary[]) => Promise<void>;
	/** 恢复归档会话 */
	onUnarchive: (session: ArchivedPiSession) => Promise<void>;
	/** 列出已归档会话（含归档前原始路径，供按家族归属过滤） */
	listArchived: () => Promise<ArchivedPiSession[]>;
	/** 永久删除已归档会话（pi 文件归档：移入回收站并移出索引） */
	deleteArchived: (archivedPath: string) => Promise<void>;
	/** 列出 DSH 归档会话（归档视图用；host 目录已移入 .pideck-archive，含标题） */
	listArchivedDsh: () => Promise<ArchivedDshSession[]>;
	/** 恢复 DSH 归档会话（主进程移回 sessions 树并重建 catalog 记录） */
	onUnarchiveDsh: (dshSessionId: string) => Promise<void>;
	/** 永久删除已归档 DSH 会话（host 目录移入回收站） */
	deleteArchivedDsh: (dshSessionId: string) => Promise<void>;
	/**
	 * 远端归档行「永久删除」第一步：只传本机 catalog 会话 id（远端路径永不过 IPC）。
	 * main 校验运行态/归档索引后返回一次性确认 requestId；此调用本身不删任何远端数据。
	 */
	requestDeleteArchivedRemote: (sessionId: string) => Promise<RemoteArchivedSessionDeleteRequestResult>;
	/** 第二步：回答一次性确认；只有 approve 才执行不可恢复的远端删除（id 已由 main 绑定）。 */
	answerDeleteArchivedRemote: (requestId: string, choice: "approve" | "deny") => Promise<RemoteArchivedSessionDeleteAnswerResult>;
}) {
	// 弹窗项目上下文 = 整个 worktree 家族（根 + 全部子工作区），与侧栏工作区树语义一致。
	const family = useMemo(() => worktreeFamilyProjects(props.projects, props.projectId), [props.projects, props.projectId]);
	// 过滤 pill 集合：来源（pi/codex/claude/opencode）+ DSH 后端。
	// DSH 会话 source 恒为 "pi"，归属判定必须按 backend 优先（见 sessionFilterPills）。
	const [activePills, setActivePills] = useState<Set<SessionFilterPill>>(new Set(SESSION_FILTER_PILLS));
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [selectAll, setSelectAll] = useState(false);
	// 已归档视图：true 时展示归档会话并提供恢复；数据打开弹窗时按需拉取。
	const [showArchived, setShowArchived] = useState(false);
	const [archivedRows, setArchivedRows] = useState<ManagerArchivedRow[] | null>(null);
	/** 归档列表拉取失败：与「确实没有归档」区分开，给重试入口（#538 尾项）。 */
	const [archivedError, setArchivedError] = useState(false);
	// 已归档视图选中集合（行身份 = managerArchivedRowKey，与主列表 selected 独立）。
	const [archivedSelected, setArchivedSelected] = useState<Set<string>>(new Set());
	const [archivedSelectAll, setArchivedSelectAll] = useState(false);
	// 选中仅用于删除：远端归档行不得进入单行、全选或批量删除集合。
	const deletableArchivedRows = useMemo(() => (archivedRows ?? []).filter(canDeleteManagerArchivedRow), [archivedRows]);
	// 已归档行待删除确认：单行/批量均收敛到这里（数组）；确认后调主进程删除并刷新归档列表。
	const [pendingDeleteArchived, setPendingDeleteArchived] = useState<ManagerArchivedRow[] | null>(null);
	// 远端归档行的「永久删除」：页面级内联确认 + main 一次性确认（两步 IPC）。列表刷新只由成功/确定失败触发；
	// RESULT_UNCONFIRMED 时状态机停在 unconfirmed，避免刷新把「可能已删除」的证据冲掉。
	const remoteArchivedDelete = useRemoteArchivedSessionDelete({
		request: props.requestDeleteArchivedRemote,
		answer: props.answerDeleteArchivedRemote,
		onDeleted: () => loadArchivedRows(),
		onDefiniteFailure: () => loadArchivedRows(),
	});

	// 按 pill 过滤（一个会话只归属一个 pill，DSH 不与 Pi 重复计数）
	const filteredSessions = useMemo(() => filterSessionsByPills(props.sessions, activePills), [props.sessions, activePills]);

	const togglePill = (pill: SessionFilterPill) => {
		setActivePills((prev) => {
			const next = new Set(prev);
			if (next.has(pill)) {
				next.delete(pill);
			} else {
				next.add(pill);
			}
			return next;
		});
		setSelected(new Set());
		setSelectAll(false);
	};

	// 全选/取消全选（只在当前过滤后的范围内；行身份用稳定记录 id，DSH 无 filePath 不冲突）
	const handleToggleAll = () => {
		if (selectAll) {
			setSelected(new Set());
		} else {
			setSelected(new Set(filteredSessions.map((s) => s.id)));
		}
		setSelectAll(!selectAll);
	};

	const handleToggle = (sessionId: string) => {
		setSelected((prev) => {
			const next = new Set(prev);
			if (next.has(sessionId)) {
				next.delete(sessionId);
			} else {
				next.add(sessionId);
			}
			setSelectAll(next.size === filteredSessions.length);
			return next;
		});
	};

	// 批量归档选中行（与删除同粒度）；运行中会话由主进程拒绝并交给 action 层 toast。
	// 归档成功后弹窗保持打开：用户通常要连续清理或接着切到归档视图核对，关掉等于丢上下文。
	const handleArchiveSelected = () => {
		const toArchive = props.sessions.filter((s) => selected.has(s.id));
		if (toArchive.length === 0) return;
		void props
			.onArchive(toArchive)
			// 失败原因已由 action 层 toast；这里消费 rejection，避免落到全局「未处理异常」。
			// 成败都清空选中：已归档行不能再留着勾选，批量计数也不能虚高。
			.catch(() => undefined)
			.finally(() => {
				setSelected(new Set());
				setSelectAll(false);
			});
	};

	const handleDeleteSelected = () => {
		const toDelete = props.sessions.filter((s) => selected.has(s.id));
		if (toDelete.length === 0) return;
		props.onDelete(toDelete);
	};

	// 归档视图数据：pi（文件归档）+ DSH（host 目录归档）按家族归属过滤后合并。
	// 弹窗按项目上下文（整个 worktree 家族）展示归档，不再全量跨项目。
	// 调用点只有三类：进入归档视图（每次都拉）、恢复/永久删除之后（重新拉）、远端删除回执。
	const loadArchivedRows = () => {
		void Promise.all([props.listArchived(), props.listArchivedDsh()])
			.then(([piSessions, dshItems]) => {
				setArchivedRows(mergeManagerArchived(filterArchivedPiByFamily(piSessions, family), filterArchivedDshByFamily(dshItems, family)));
				// 数据刷新后清空选中，避免删除/恢复后残留全选或计数。
				setArchivedSelected(new Set());
				setArchivedSelectAll(false);
				setArchivedError(false);
			})
			.catch(() => {
				// 失败不能伪装成「没有归档会话」：给错误态与重试入口（#538 尾项）。
				setArchivedRows([]);
				setArchivedError(true);
			});
	};

	// 归档视图全选/取消全选（行身份 = managerArchivedRowKey；数据刷新后置空）。
	const handleToggleAllArchived = () => {
		if (archivedSelectAll) {
			setArchivedSelected(new Set());
		} else {
			setArchivedSelected(new Set(deletableArchivedRows.map(managerArchivedRowKey)));
		}
		setArchivedSelectAll(!archivedSelectAll);
	};

	const handleToggleArchived = (key: string) => {
		if (!deletableArchivedRows.some((row) => managerArchivedRowKey(row) === key)) return;
		setArchivedSelected((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			setArchivedSelectAll(next.size === deletableArchivedRows.length);
			return next;
		});
	};

	// 批量删除已归档行：把选中的行收敛到确认弹窗（单行删除也走这里，数组长度 1）。
	const handleDeleteArchivedSelected = () => {
		const rows = deletableArchivedRows.filter((row) => archivedSelected.has(managerArchivedRowKey(row)));
		if (rows.length === 0) return;
		setPendingDeleteArchived(rows);
	};

	return (
		<Dialog open onOpenChange={(next) => !next && props.onClose()}>
			<DialogContent showCloseButton={false} size="xl" className={cn("flex flex-col gap-0 overflow-hidden p-0")}>
				<DialogHeader className="flex-row items-center justify-between px-4 py-3">
					<DialogTitle>{t("menu.manageSessions")}</DialogTitle>
					<div className="flex items-center gap-2">
						<small className="text-muted-foreground">
							{filteredSessions.length} / {props.sessions.length} sessions <DiscoveredAcpCount projects={props.projects} projectId={props.projectId} />
						</small>
						<Button variant="ghost" size="icon" aria-label={t("common.close")} title={t("common.close")} data-testid="session-manager-close" onClick={props.onClose}>
							<X size={18} strokeWidth={2.2} aria-hidden="true" />
						</Button>
					</div>
				</DialogHeader>
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden border-none bg-transparent shadow-none">
					<div className="flex shrink-0 items-center justify-between border-b border-border-subtle bg-bg-muted px-5 py-2">
						<div className="flex items-center gap-3">
							{!showArchived && (
								<>
									<Label className="flex cursor-pointer items-center gap-2 text-control text-text-secondary select-none">
										<Checkbox checked={selectAll} onCheckedChange={handleToggleAll} className="m-0 size-[15px] cursor-pointer accent-[var(--color-accent)]" />
										{t("common.selectAll")}
									</Label>
									<div className="flex items-center gap-1">
										{/* 只渲染当前会话实际存在的类别（Chat 区通常只有 pi/生图，不摆空导入 pill） */}
										{pillsPresentIn(props.sessions).map((pill) => (
											<Button
												key={pill}
												variant="outline"
												size="sm"
												className={`h-auto rounded-full border border-border-subtle bg-transparent px-3 py-1 text-caption font-medium text-text-tertiary transition-colors duration-fast hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]${activePills.has(pill) ? " border-[var(--color-accent)] bg-bg-active font-semibold text-[var(--color-accent)]" : ""}`}
												onClick={() => togglePill(pill)}
											>
												{t(pill === "dsh" ? "sessionBackend.dsh" : pill === "acp" ? "sessionBackend.acp" : pill === "imagegen" ? "sessionBackend.imagegen" : `sessionSource.${pill}`)}
											</Button>
										))}
									</div>
								</>
							)}
							{showArchived && (
								<Label className="flex cursor-pointer items-center gap-2 text-control text-text-secondary select-none">
									<Checkbox checked={archivedSelectAll} disabled={deletableArchivedRows.length === 0} onCheckedChange={handleToggleAllArchived} className="m-0 size-[15px] cursor-pointer accent-[var(--color-accent)]" />
									{t("common.selectAll")}
								</Label>
							)}
						</div>
						<div className="flex items-center gap-2">
							{!showArchived && selected.size > 0 && (
								<Button variant="outline" size="sm" className="h-auto gap-1 border border-border-subtle px-3 py-1 text-caption font-medium text-text-tertiary transition-colors duration-fast hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]" onClick={handleArchiveSelected}>
									{t("sessionManager.archiveSelected", { count: selected.size })}
								</Button>
							)}
							{!showArchived && selected.size > 0 && (
								<Button
									variant="outline"
									size="sm"
									className="h-auto gap-1 border border-[color-mix(in_srgb,var(--color-danger)_28%,transparent)] px-3 py-1 text-caption font-medium text-[var(--color-danger)] shadow-none transition-colors duration-fast hover:border-[var(--color-danger)] hover:bg-[var(--color-danger-soft)]"
									onClick={handleDeleteSelected}
								>
									{t("common.deleteSelected", { count: selected.size })}
								</Button>
							)}
							{showArchived && archivedSelected.size > 0 && (
								<Button
									variant="outline"
									size="sm"
									className="h-auto gap-1 border border-[color-mix(in_srgb,var(--color-danger)_28%,transparent)] px-3 py-1 text-caption font-medium text-[var(--color-danger)] shadow-none transition-colors duration-fast hover:border-[var(--color-danger)] hover:bg-[var(--color-danger-soft)]"
									onClick={handleDeleteArchivedSelected}
								>
									{t("common.deleteSelected", { count: archivedSelected.size })}
								</Button>
							)}
							<Button
								variant="outline"
								size="sm"
								className={`h-auto gap-1 rounded-full border border-border-subtle bg-transparent px-3 py-1 text-caption font-medium transition-colors duration-fast hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]${showArchived ? " border-[var(--color-accent)] bg-bg-active font-semibold text-[var(--color-accent)]" : " text-text-tertiary"}`}
								onClick={() => {
									if (showArchived) {
										setShowArchived(false);
										// 离开归档视图清空选中，避免下次进来残留高亮/批量计数。
										setArchivedSelected(new Set());
										setArchivedSelectAll(false);
									} else {
										// 每次进入都重新拉取归档列表（pi 文件归档 + DSH host 目录归档）。
										// 不缓存：归档/恢复/永久删除都会同时改动两侧列表，上一次的缓存必然过期，
										// 复用它的表现是「刚归档的会话在已归档里看不到」（#538）。代价只是一次 IPC。
										setArchivedRows(null);
										loadArchivedRows();
										setShowArchived(true);
									}
								}}
							>
								<Archive size={13} aria-hidden="true" />
								{t("sessionManager.archived")}
							</Button>
						</div>
					</div>

					{/* scroll-ok: nested —— 行列表在子组件里（本层只是滚动窗），虚拟化要先把行模型提到这一层。 */}
					<div className="flex-1 overflow-y-auto bg-bg-muted [scrollbar-gutter:stable]">
						{showArchived ? (
							<Table>
								<TableHeader>
									<TableRow className="bg-bg-muted hover:bg-bg-muted">
										<TableHead className="w-10" />
										<TableHead className="w-full">{t("sessionManager.session")}</TableHead>
										<TableHead className="w-40 text-right">{t("sessionManager.actions")}</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{archivedError ? (
										<ManagerArchivedLoadErrorRow
											colSpan={3}
											onRetry={() => {
												setArchivedRows(null);
												loadArchivedRows();
											}}
										/>
									) : archivedRows === null ? (
										<TableRow>
											<TableCell colSpan={3} className="py-6 text-center text-caption text-muted-foreground">
												…
											</TableCell>
										</TableRow>
									) : archivedRows.length === 0 ? (
										<TableRow>
											<TableCell colSpan={3} className="py-6 text-center text-caption text-muted-foreground">
												{t("sessionManager.archivedEmpty")}
											</TableCell>
										</TableRow>
									) : (
										archivedRows.map((row) => {
											// 归档行工作区标签：worktree 子项目会话打「目录名」标（与主列表同策略），主工作区不打。
											const workspaceLabel = row.kind === "pi" ? archivedPiWorkspaceLabel(row.item, family) : archivedDshWorkspaceLabel(row.item, family);
											const rowKey = managerArchivedRowKey(row);
											const isChecked = archivedSelected.has(rowKey);
											// 远端归档行：删除必须走 main 的 id-only 一次性确认；进行中禁用恢复，避免同一文件被并发移动/删除。
											const remoteSessionId = row.kind === "pi" ? row.item.archivedRemoteSessionId : undefined;
											const remotePhase = remoteSessionId === undefined ? "other" : remoteArchivedDeleteRowPhase(remoteArchivedDelete.state, remoteSessionId);
											const remoteBusy = remotePhase === "requesting" || remotePhase === "confirming" || remotePhase === "deleting";
											return (
												<TableRow key={rowKey} className="group bg-bg-panel" data-state={isChecked ? "selected" : undefined}>
													<TableCell className="w-10">
														<Label className="flex shrink-0 cursor-pointer items-center">
															<Checkbox checked={isChecked} disabled={!canDeleteManagerArchivedRow(row)} onCheckedChange={() => handleToggleArchived(rowKey)} className="m-0 size-[15px] cursor-pointer accent-[var(--color-accent)]" />
														</Label>
													</TableCell>
													<TableCell className="w-full max-w-0">
														{row.kind === "pi" ? (
															<div className="flex min-w-0 items-center gap-2">
																<span className="truncate text-control text-text-primary">{row.item.summary.name || row.item.summary.preview?.slice(0, 60) || t("common.untitled")}</span>
																{workspaceLabel && <WorkspaceTag label={workspaceLabel} />}
																{row.item.summary.source && row.item.summary.source !== "pi" && <SessionSourceBadge source={row.item.summary.source} />}
															</div>
														) : (
															// DSH 归档行：manifest/日志折叠标题 > cwd 末段 > host id（managerArchivedDshLabel 纯策略）。
															// 不展示 cwd 路径（同家族下路径信息无益；cwd 末段兜底已含区分能力）。
															<div className="flex min-w-0 items-center gap-2">
																<span className="truncate text-control text-text-primary">
																	<span className="font-medium">{managerArchivedDshLabel(row)}</span>
																</span>
																{workspaceLabel && <WorkspaceTag label={workspaceLabel} />}
																<SessionBackendMark backend="dsh" />
															</div>
														)}
													</TableCell>
													<TableCell className="w-40 text-right">
														<div className="flex flex-col items-end gap-1">
															<div className="flex items-center justify-end gap-1">
																<Button
																	variant="ghost"
																	size="sm"
																	disabled={remoteBusy}
																	className="h-auto gap-1 rounded-xs px-2 text-caption text-text-tertiary transition-colors duration-fast hover:bg-bg-hover hover:text-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-50"
																	onClick={() => {
																		// 恢复后重新拉取归档列表（主列表由 catalog refresh 自动更新）
																		const restored = row.kind === "pi" ? props.onUnarchive(row.item) : props.onUnarchiveDsh(row.item.dshSessionId);
																		void restored.then(loadArchivedRows).catch(loadArchivedRows);
																	}}
																	title={t("sessionManager.restore")}
																>
																	{t("sessionManager.restore")}
																</Button>
																{canDeleteManagerArchivedRow(row) && (
																	<Button variant="ghost" size="sm" className="h-auto gap-1 rounded-xs px-2 text-caption text-text-tertiary transition-colors duration-fast hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]" onClick={() => setPendingDeleteArchived([row])} title={t("common.delete")}>
																		<Trash2 size={12} aria-hidden="true" />
																		{t("common.delete")}
																	</Button>
																)}
																{remoteSessionId !== undefined && remotePhase === "idle" && (
																	<Button
																		variant="ghost"
																		size="sm"
																		disabled={remoteArchivedDelete.state.phase !== "idle"}
																		data-testid="remote-archived-delete"
																		className="h-auto gap-1 rounded-xs px-2 text-caption text-text-tertiary transition-colors duration-fast hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]"
																		onClick={() => void remoteArchivedDelete.request(remoteSessionId)}
																		title={t("sessionManager.remoteArchivedDelete")}
																	>
																		<Trash2 size={12} aria-hidden="true" />
																		{t("sessionManager.remoteArchivedDelete")}
																	</Button>
																)}
															</div>
															{remotePhase === "confirming" && (
																<div className="flex max-w-72 flex-col items-end gap-1" data-testid="remote-archived-delete-confirm">
																	<p className="text-caption leading-snug text-[var(--color-danger)]">{t("sessionManager.remoteArchivedDeleteConfirm", { name: row.kind === "pi" ? row.item.summary.name || t("common.untitled") : "" })}</p>
																	<div className="flex items-center gap-1">
																		<Button variant="ghost" size="sm" data-testid="remote-archived-delete-cancel" className="h-auto rounded-xs px-2 text-caption" onClick={() => remoteArchivedDelete.cancel()}>
																			{t("common.cancel")}
																		</Button>
																		<Button size="sm" data-testid="remote-archived-delete-confirm-action" className="h-auto rounded-xs bg-[var(--color-danger)] px-2 text-caption text-white hover:bg-[var(--color-danger)]" onClick={() => void remoteArchivedDelete.confirm()}>
																			{t("sessionManager.remoteArchivedDeleteAction")}
																		</Button>
																	</div>
																</div>
															)}
															{(remotePhase === "requesting" || remotePhase === "deleting") && (
																<span className="text-caption text-text-tertiary" data-testid="remote-archived-delete-busy">
																	{t("sessionManager.remoteArchivedDeleteDeleting")}
																</span>
															)}
															{remotePhase === "unconfirmed" && (
																<div className="flex max-w-72 flex-col items-end gap-1" data-testid="remote-archived-delete-unconfirmed">
																	<p className="text-caption leading-snug text-[var(--color-danger)]">{t("sessionManager.remoteArchivedDeleteUnconfirmed")}</p>
																	<Button variant="ghost" size="sm" data-testid="remote-archived-delete-dismiss" className="h-auto rounded-xs px-2 text-caption" onClick={() => remoteArchivedDelete.acknowledge()}>
																		{t("sessionManager.remoteArchivedDeleteDismiss")}
																	</Button>
																</div>
															)}
															{remotePhase === "failed" && (
																<div className="flex max-w-72 flex-col items-end gap-1" data-testid="remote-archived-delete-error">
																	<p className="text-caption leading-snug text-[var(--color-danger)]">
																		{(() => {
																			const code = remoteArchivedDelete.state.phase === "failed" ? remoteArchivedDelete.state.code : "";
																			const key = remoteArchivedDeleteErrorKey(code);
																			return key === undefined ? t("sessionManager.remoteArchivedDeleteFailedCode", { code }) : t(key);
																		})()}
																	</p>
																	<Button variant="ghost" size="sm" data-testid="remote-archived-delete-dismiss" className="h-auto rounded-xs px-2 text-caption" onClick={() => remoteArchivedDelete.acknowledge()}>
																		{t("sessionManager.remoteArchivedDeleteDismiss")}
																	</Button>
																</div>
															)}
														</div>
													</TableCell>
												</TableRow>
											);
										})
									)}
								</TableBody>
							</Table>
						) : (
							<Table>
								<TableHeader>
									<TableRow className="bg-bg-muted hover:bg-bg-muted">
										<TableHead className="w-10" />
										<TableHead className="w-full">{t("sessionManager.session")}</TableHead>
										<TableHead className="w-40 text-right">{t("sessionManager.actions")}</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{filteredSessions.map((session) => {
										const isChecked = selected.has(session.id);
										return (
											<TableRow key={sessionManagerRowKey(session)} className="group bg-bg-panel" data-state={isChecked ? "selected" : undefined}>
												<TableCell className="w-10">
													<Label className="flex shrink-0 cursor-pointer items-center">
														<Checkbox checked={isChecked} onCheckedChange={() => handleToggle(session.id)} className="m-0 size-[15px] cursor-pointer accent-[var(--color-accent)]" />
													</Label>
												</TableCell>
												<TableCell className="w-full max-w-0">
													<div className="flex min-w-0 cursor-pointer items-center gap-2" onClick={() => handleToggle(session.id)}>
														<span className="truncate text-control text-text-primary">{session.name || session.preview?.slice(0, 60) || t("common.untitled")}</span>
														{/* worktree 家族聚合：非主工作区会话打目录名标签，让用户一眼区分会话属于哪个工作区 */}
														{sessionWorkspaceLabel(session.projectId, family) && <WorkspaceTag label={sessionWorkspaceLabel(session.projectId, family)!} />}
														{session.backend === "dsh" || session.backend === "imagegen" || session.backend === "acp" ? (
															// DSH/生图会话无来源徽标（source 恒为 pi），用后端徽标区分（与侧栏树一致）
															<SessionBackendMark backend={session.backend} />
														) : (
															session.source && session.source !== "pi" && <SessionSourceBadge source={session.source} />
														)}
														{/* 外部连接（微信/飞书）入口标志：这类会话 source 恒为 pi，用渠道徽标区分消息从哪来 */}
														{session.channel && <SessionChannelMark channel={session.channel} />}
														{session.sideTask && <SideTaskMark />}
													</div>
												</TableCell>
												<TableCell className="w-40 text-right">
													<div className="flex items-center justify-end gap-1">
														<Button variant="ghost" size="sm" className="h-auto gap-1 rounded-xs px-2 text-caption text-text-tertiary transition-colors duration-fast hover:bg-bg-hover hover:text-[var(--color-accent)]" onClick={() => props.onRename(session)} title={t("common.rename")}>
															{t("common.rename")}
														</Button>
														<Button variant="ghost" size="sm" className="h-auto gap-1 rounded-xs px-2 text-caption text-text-tertiary transition-colors duration-fast hover:bg-bg-hover hover:text-[var(--color-accent)]" onClick={() => props.onExport(session)} title={t("menu.exportHtml")}>
															{t("menu.exportHtml")}
														</Button>
														<Button variant="ghost" size="sm" className="h-auto gap-1 rounded-xs px-2 text-caption text-text-tertiary transition-colors duration-fast hover:bg-bg-hover hover:text-[var(--color-accent)]" onClick={() => props.onArchive([session])} title={t("sessionManager.archiveAction")}>
															<Archive size={12} aria-hidden="true" />
															{t("sessionManager.archiveAction")}
														</Button>
														<Button variant="ghost" size="sm" className="h-auto gap-1 rounded-xs px-2 text-caption text-text-tertiary transition-colors duration-fast hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]" onClick={() => props.onDelete([session])} title={t("common.delete")}>
															{t("common.delete")}
														</Button>
													</div>
												</TableCell>
											</TableRow>
										);
									})}
								</TableBody>
							</Table>
						)}
					</div>
				</div>
			</DialogContent>
			{/* 已归档行「删除」确认：删除不可恢复，danger 强调；确认后删除并刷新归档列表。
			    单行/批量统一收敛到数组：length===1 显示会话名，多条显示计数。 */}
			<AlertDialog
				open={pendingDeleteArchived !== null}
				onOpenChange={(next) => {
					if (!next) setPendingDeleteArchived(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t("sessionManager.deleteArchivedTitle")}</AlertDialogTitle>
						<AlertDialogDescription>
							{pendingDeleteArchived !== null && pendingDeleteArchived.length > 1
								? t("sessionManager.deleteArchivedBodyMany", { count: pendingDeleteArchived.length })
								: t("sessionManager.deleteArchivedBody", {
										name:
											pendingDeleteArchived === null || pendingDeleteArchived.length === 0
												? ""
												: pendingDeleteArchived[0].kind === "pi"
													? pendingDeleteArchived[0].item.summary.name || pendingDeleteArchived[0].item.summary.preview?.slice(0, 60) || t("common.untitled")
													: managerArchivedDshLabel(pendingDeleteArchived[0]),
									})}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
						<AlertDialogAction
							className="bg-[var(--color-danger)] text-white hover:bg-[var(--color-danger)]"
							onClick={() => {
								const pending = pendingDeleteArchived;
								setPendingDeleteArchived(null);
								if (!pending || pending.length === 0) return;
								const deleting = Promise.all(pending.filter(canDeleteManagerArchivedRow).map((row) => (row.kind === "pi" ? props.deleteArchived(row.item.summary.filePath) : props.deleteArchivedDsh(row.item.dshSessionId))));
								void deleting.then(loadArchivedRows).catch(() => loadArchivedRows());
							}}
						>
							{t("common.delete")}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Dialog>
	);
}

/**
 * 侧栏使用非模态菜单，避免打开时锁住整个长会话。
 * 不可见触发器提供右键坐标，Radix 负责视口避让和 ESC 关闭。
 */
function MenuShell(props: { x: number; y: number; onClose: () => void; className?: string; children: ReactNode }) {
	return (
		<DropdownMenu
			// 侧栏菜单不应锁住右侧的长会话，避免整页重算指针和滚动样式。
			modal={false}
			open
			onOpenChange={(open) => {
				if (!open) props.onClose();
			}}
		>
			<DropdownMenuTrigger aria-hidden tabIndex={-1} style={{ position: "fixed", left: props.x, top: props.y, width: 0, height: 0, padding: 0, border: 0, background: "transparent", pointerEvents: "none" }} />
			<DropdownMenuContent align="start" side="bottom" className={props.className}>
				{props.children}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function SessionSourceFilterMenu(props: { menu: { projectId: string; x: number; y: number }; filter: ReadonlySet<SessionFilterPill> | null; onToggleSource: (source: SessionFilterPill) => void; onClear: () => void; onClose: () => void }) {
	// 过滤类别 = 来源 + DSH/ACP 后端（DSH/ACP 会话 source 恒为 pi，必须按 backend 独立归类，
	// 否则「只选 Pi」会继续显示 DSH/ACP 会话，用户无法单独过滤）。
	const sources = SESSION_FILTER_PILLS;
	// 过滤菜单需要连续勾选，onSelect preventDefault 保持菜单打开
	return (
		<MenuShell x={props.menu.x} y={props.menu.y} onClose={props.onClose} className="min-w-44">
			<DropdownMenuLabel>{t("menu.filterSessions")}</DropdownMenuLabel>
			<DropdownMenuCheckboxItem
				checked={props.filter === null}
				onSelect={(event) => event.preventDefault()}
				onCheckedChange={(checked) => {
					if (checked) props.onClear();
				}}
			>
				{t("menu.filterSourceAll")}
			</DropdownMenuCheckboxItem>
			<DropdownMenuSeparator />
			{sources.map((pill) => (
				<DropdownMenuCheckboxItem key={pill} checked={props.filter !== null && props.filter.has(pill)} onSelect={(event) => event.preventDefault()} onCheckedChange={() => props.onToggleSource(pill)}>
					{pill === "dsh" ? <DshSourceBadge /> : pill === "acp" ? <AcpSourceBadge /> : pill === "imagegen" ? <ImageGenSourceBadge /> : <SessionSourceBadge source={pill} />}
					<span className="text-body">{SOURCE_FILTER_LABELS[pill]}</span>
				</DropdownMenuCheckboxItem>
			))}
		</MenuShell>
	);
}

export function ProjectContextMenu(props: {
	menu: { x: number; y: number; project: Project };
	onClose: () => void;
	onNewSession: () => void;
	onNewAnonymousSession: () => void;
	onRevealProject: () => void;
	onOpenWithEditor: () => void;
	onImportCodexSessions: () => void;
	onImportClaudeSessions: () => void;
	onImportQoderSessions: () => void;
	onImportOpenCodeSessions: () => void;
	onImportZCodeSessions: () => void;
	onImportWorkBuddySessions: () => void;
	/** 导入 CodeBuddy（腾讯 CodeBuddy Code CLI）会话；数据目录固定 ~/.codebuddy/projects。 */
	onImportCodeBuddySessions: () => void;
	onImportCursorSessions: () => void;
	onImportKimiSessions: () => void;
	/** 导入 Kimi Work（kimi-desktop 桌面版）会话；数据目录位置由探测链/手动指定决定。 */
	onImportKimiWorkSessions: () => void;
	/** 导入 MinimaxCode（CLI）会话；数据目录固定 ~/.minimax/v2/sessions。 */
	onImportMinimaxSessions: () => void;
	/** 导入其他目录的会话（项目目录被移动/改名后找回历史） */
	onImportDirectorySessions: () => void;
	/** 导入 ~/.omp/agent/sessions。本机没有 omp 会话根时不传，菜单项随之消失。 */
	onImportOmpSessions?: () => void;
	onManageProjectResources: () => void;
	/** 定时任务模块被隐藏时传 undefined：入口随之消失（只是隐藏 UI，任务照常调度）。 */
	onManageAutomations?: () => void;
	onManageSessions: () => void;
	onFilterSessions: () => void;
	onToggleWorktree: () => void;
	onRefreshProject: () => void;
	onCopyProjectPath: () => void;
	onRemoveProject: () => void;
	/** 重命名项目显示名（仅改 label，不动磁盘目录）；Chat / worktree 子项目不展示。 */
	onRenameProject: () => void;
	/** 置顶/取消置顶：仅普通顶级项目展示（Chat 恒置顶、worktree 子项目固定跟随父项目）。 */
	isPinned?: boolean;
	onTogglePin?: () => void;
	/** 会话排序模式（全局设置，项目菜单作统一入口）；未传时隐藏子菜单。 */
	sessionSortMode?: SessionSortModeId;
	onSetSessionSortMode?: (mode: SessionSortModeId) => void;
	/** worktree 子项目删除必须走 Git worktree 清理流程，不能只移除目录记录。 */
	onRemoveWorktree?: () => void;
	/** 聊天项目目录设置（仅内置 Chat 项目展示；调整会话存储目录，主进程校验不与已注册项目重叠）。 */
	onChatSettings?: () => void;
}) {
	const isWorktreeEnabled = props.menu.project.worktreeEnabled ?? false;
	return (
		<MenuShell x={props.menu.x} y={props.menu.y} onClose={props.onClose} className="min-w-56">
			{/* 新建：把原先项目行上的 + 下拉并入「⋯」菜单，收敛为统一的总操作入口 */}
			<DropdownMenuLabel>{t("menu.group.create")}</DropdownMenuLabel>
			<DropdownMenuItem onSelect={props.onNewSession}>
				<SquarePen className="size-3.5" aria-hidden="true" />
				{t("app.newNormalSession")}
			</DropdownMenuItem>
			<DropdownMenuItem onSelect={props.onNewAnonymousSession}>
				<UserPlus className="size-3.5" aria-hidden="true" />
				{t("app.newAnonymousSession")}
			</DropdownMenuItem>
			<DropdownMenuSeparator />
			{/* 打开/定位：使用频率最高的入口置顶（定位、换编辑器、复制路径） */}
			<DropdownMenuLabel>{t("menu.group.open")}</DropdownMenuLabel>
			<DropdownMenuItem onSelect={props.onRevealProject}>
				<FolderSearch className="size-3.5" aria-hidden="true" />
				{t("menu.revealProject")}
			</DropdownMenuItem>
			<DropdownMenuItem onSelect={props.onOpenWithEditor}>
				<Code2 className="size-3.5" aria-hidden="true" />
				{t("app.openWithEditor")}
			</DropdownMenuItem>
			<DropdownMenuItem onSelect={props.onCopyProjectPath}>
				<Link2 className="size-3.5" aria-hidden="true" />
				{t("menu.copyProjectPath")}
			</DropdownMenuItem>
			<DropdownMenuSeparator />
			{/* 项目管理：会话/资源/过滤/工作区/刷新集中一组，删除式操作不混入 */}
			<DropdownMenuLabel>{t("menu.group.manage")}</DropdownMenuLabel>
			{/* 置顶与重命名同组：高频、非破坏性操作靠前 */}
			{props.onTogglePin && (
				<DropdownMenuItem onSelect={props.onTogglePin}>
					{props.isPinned ? <PinOff className="size-3.5" aria-hidden="true" /> : <Pin className="size-3.5" aria-hidden="true" />}
					{t(props.isPinned ? "menu.unpinProject" : "menu.pinProject")}
				</DropdownMenuItem>
			)}
			{/* 重命名仅对普通顶级项目开放：聊天项目名固定、worktree 子项目 name 承载 git 分支名 */}
			{!props.menu.project.kind && !props.menu.project.worktreeParentId && (
				<DropdownMenuItem onSelect={props.onRenameProject}>
					<Pencil className="size-3.5" aria-hidden="true" />
					{t("menu.renameProject")}
				</DropdownMenuItem>
			)}
			{/* 聊天项目固定名但目录可迁移：目录设置仅对 Chat 展示，其余项目没有此入口 */}
			{props.menu.project.kind === "chat" && props.onChatSettings && (
				<DropdownMenuItem onSelect={props.onChatSettings}>
					<Settings2 className="size-3.5" aria-hidden="true" />
					{t("app.chatProjectSettings")}
				</DropdownMenuItem>
			)}
			<DropdownMenuItem onSelect={props.onManageSessions}>
				<List className="size-3.5" aria-hidden="true" />
				{t("menu.manageSessions")}
			</DropdownMenuItem>
			{props.onManageAutomations && (
				<DropdownMenuItem onSelect={props.onManageAutomations}>
					<Clock className="size-3.5" aria-hidden="true" />
					{t("automation.title")}
				</DropdownMenuItem>
			)}
			{/* 内置聊天项目没有 .pi/.agents 资源目录，不暴露项目管理入口，避免打开即报
			    "Chat 项目不支持项目级资源"（由弹窗本体兜底） */}
			{props.menu.project.kind !== "chat" && (
				<DropdownMenuItem onSelect={props.onManageProjectResources}>
					<Boxes className="size-3.5" aria-hidden="true" />
					{t("menu.projectResources")}
				</DropdownMenuItem>
			)}
			<DropdownMenuItem onSelect={props.onFilterSessions}>
				<Filter className="size-3.5" aria-hidden="true" />
				{t("menu.filterSessions")}
			</DropdownMenuItem>
			{/* 会话排序（全局）：与过滤同组；选项由策略目录驱动，扩展时只改 sessionSortModes */}
			{props.onSetSessionSortMode && (
				<DropdownMenuSub>
					<DropdownMenuSubTrigger>
						<ArrowUpDown className="size-3.5" aria-hidden="true" />
						{t("menu.sessionSortMode")}
					</DropdownMenuSubTrigger>
					<DropdownMenuSubContent>
						<DropdownMenuRadioGroup value={props.sessionSortMode} onValueChange={(value) => props.onSetSessionSortMode?.(resolveSessionSortMode(value))}>
							{SESSION_SORT_MODES.map((option) => (
								<DropdownMenuRadioItem key={option.id} value={option.id}>
									{t(option.labelKey)}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
			)}
			<DropdownMenuItem onSelect={props.onRefreshProject}>
				<RefreshCw className="size-3.5" aria-hidden="true" />
				{t("app.projectRefresh")}
			</DropdownMenuItem>
			{/* Chat 内置项目没有 Git 工作区概念（存储目录即会话宿主目录）；远端项目没有本机 Git 目录。
			    两者都不展示工作区开关，避免点击后才收到主进程的 UNSUPPORTED_PROJECT_LOCATION。 */}
			{shouldShowWorktreeMenuEntry(props.menu.project) && (
				<DropdownMenuItem onSelect={props.onToggleWorktree}>
					<GitBranch className="size-3.5" aria-hidden="true" />
					{isWorktreeEnabled ? t("menu.disableWorktree") : t("menu.enableWorktree")}
				</DropdownMenuItem>
			)}
			{/* 导入：外部会话迁移入口（Codex/Claude/OpenCode/ZCode），二级菜单收拢，避免主菜单过长。
			    Chat 项目没有工作目录可扫描外部会话库，移除与删除对 Chat 一并隐藏（内置项目不可删）。 */}
			{props.menu.project.kind !== "chat" && (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuSub>
						<DropdownMenuSubTrigger>
							<Download className="size-3.5" aria-hidden="true" />
							{t("menu.importSessions")}
						</DropdownMenuSubTrigger>
						<DropdownMenuSubContent>
							<AcpImportMenuEntry project={props.menu.project} />
							<DropdownMenuItem onSelect={props.onImportCodexSessions}>{t("menu.importCodex")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportClaudeSessions}>{t("menu.importClaude")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportQoderSessions}>{t("menu.importQoder")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportOpenCodeSessions}>{t("menu.importOpenCode")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportZCodeSessions}>{t("menu.importZCode")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportWorkBuddySessions}>{t("menu.importWorkBuddy")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportCodeBuddySessions}>{t("menu.importCodeBuddy")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportCursorSessions}>{t("menu.importCursor")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportKimiSessions}>{t("menu.importKimi")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportKimiWorkSessions}>{t("menu.importKimiWork")}</DropdownMenuItem>
							<DropdownMenuItem onSelect={props.onImportMinimaxSessions}>{t("menu.importMinimax")}</DropdownMenuItem>
							{/* 目录移动/改名后找回历史（源目录现选，不复制文件）。 */}
							<DropdownMenuSeparator />
							<DropdownMenuItem onSelect={props.onImportDirectorySessions}>{t("menu.importDirectorySessions")}</DropdownMenuItem>
							{props.onImportOmpSessions && <DropdownMenuItem onSelect={props.onImportOmpSessions}>{t("menu.importOmp")}</DropdownMenuItem>}
						</DropdownMenuSubContent>
					</DropdownMenuSub>
					<DropdownMenuSeparator />
					{/* 危险区：worktree 子项目经 Git worktree 清理流程。 */}
					<DropdownMenuItem variant="destructive" onSelect={props.onRemoveWorktree ?? props.onRemoveProject}>
						<Trash2 className="size-3.5" aria-hidden="true" />
						{props.onRemoveWorktree ? t("app.worktreeRemoveConfirmTitle") : t("menu.removeProject")}
					</DropdownMenuItem>
				</>
			)}
		</MenuShell>
	);
}

/** 侧栏菜单的运行控制项：与 Tab 下拉共用同一套策略结论（全状态可用）。 */
export type SidebarRunControl = {
	capabilities: SessionRunCapabilities;
	busy?: boolean;
	/** 关闭 Agent 进行中（closeAgent 期间）：菜单项据此显示进度文案。 */
	isStopping?: boolean;
	isRestarting?: boolean;
	isReloading?: boolean;
	/** 重载入口语义：pi 热重载 / DSH host 重启 / 不提供。 */
	reloadMode?: SessionReloadMode;
	/**
	 * 当前绑定运行实例的 agentId（pi 每次 spawn 随机生成）。
	 * 只服务于「复制 Agent ID」：排查问题时要把它贴进日志/工单，而它与会话记录 id
	 * 不是一回事（SessionRecord.id 跨重启稳定，agentId 每次启动都换）。
	 * 无绑定（从未启动/已解绑）时为 undefined，菜单项随之隐藏。
	 */
	agentId?: string;
	onAction: (action: SessionRunAction) => void;
};

/** 复制 Agent ID 并提示：主进程剪贴板优先，避免窗口失焦时 Web API 抛异常。 */
async function copyAgentIdToClipboard(agentId: string) {
	await copyTextWithCopiedNotice(agentId);
}

/**
 * 运行控制菜单组（侧栏通用）：任意状态都渲染，按策略置灰。
 * 主控项在未启动/失败/已关闭时显示「启动 Agent」，live 时显示「重启会话」。
 */
function SidebarRunControlItems(props: { runControl: SidebarRunControl }) {
	const { runControl } = props;
	const capabilities = runControl.capabilities;
	const disabled = Boolean(runControl.busy) || capabilities.pending;

	const primaryDisabled = disabled || !canRunSessionAction(capabilities, "start");
	const abortDisabled = disabled || !canRunSessionAction(capabilities, "abort");
	const reloadMode = runControl.reloadMode ?? "none";
	const reloadEntryDisabled = disabled || !canRunSessionAction(capabilities, "reloadResources") || Boolean(runControl.isReloading);
	const reloadDisabled = disabled || !canRunSessionAction(capabilities, "reload") || Boolean(runControl.isReloading);

	const primaryLabel = runControl.isRestarting ? t("app.restarting") : capabilities.primaryAction === "start" ? t("menu.startAgent") : t("menu.restartSession");

	// 先取成局部常量：直接在 onSelect 闭包里读 runControl.agentId 会丢掉窄化
	const agentId = runControl.agentId;

	return (
		<>
			<DropdownMenuSeparator />
			<DropdownMenuItem disabled={primaryDisabled} style={primaryDisabled ? { opacity: 0.4 } : undefined} onSelect={() => runControl.onAction(capabilities.primaryAction)}>
				<span className="inline-flex items-center gap-2">
					{capabilities.primaryAction === "start" ? <Play className="size-3.5" aria-hidden="true" /> : <RotateCw className="size-3.5" aria-hidden="true" />}
					{primaryLabel}
				</span>
			</DropdownMenuItem>
			<DropdownMenuItem
				disabled={abortDisabled}
				style={abortDisabled ? { opacity: 0.4 } : undefined}
				// 「停止回答」= abort：只中断当前正在跑的回合，进程与绑定保留；
				// 杀进程的入口是菜单底部的「关闭 Agent」（两者语义不同，别合并）。
				title={t("menu.stopAnswerHint")}
				onSelect={() => runControl.onAction("abort")}
			>
				<span className="inline-flex items-center gap-2">
					<CircleStop className="size-3.5" aria-hidden="true" />
					{t("menu.stopAnswer")}
				</span>
			</DropdownMenuItem>
			{reloadMode === "resources" ? (
				<DropdownMenuItem disabled={reloadEntryDisabled} style={reloadEntryDisabled ? { opacity: 0.4 } : undefined} title={t("menu.reloadResourcesHint")} onSelect={() => runControl.onAction("reloadResources")}>
					<span className="inline-flex items-center gap-2">
						<RefreshCcw className={cn("size-3.5", runControl.isReloading && "animate-pideck-spin")} aria-hidden="true" />
						{runControl.isReloading ? t("app.reloading") : t("menu.reloadResources")}
					</span>
				</DropdownMenuItem>
			) : null}
			<DropdownMenuItem disabled={reloadDisabled} style={reloadDisabled ? { opacity: 0.4 } : undefined} title={t("menu.reloadMessagesHint")} onSelect={() => runControl.onAction("reload")}>
				<span className="inline-flex items-center gap-2">
					<ListRestart className={cn("size-3.5", runControl.isReloading && "animate-pulse")} aria-hidden="true" />
					{runControl.isReloading ? t("app.reloading") : t("menu.reloadMessages")}
				</span>
			</DropdownMenuItem>
			{/* 复制 Agent ID：与运行控制同组——它标识的就是「当前绑定的那个进程实例」，
			    没有绑定（从未启动/已解绑）时不渲染，避免复制一个不存在的 id。 */}
			{agentId ? (
				<DropdownMenuItem onSelect={() => void copyAgentIdToClipboard(agentId)}>
					<span className="inline-flex items-center gap-2">
						<Fingerprint className="size-3.5" aria-hidden="true" />
						{t("menu.copyAgentId")}
					</span>
				</DropdownMenuItem>
			) : null}
		</>
	);
}

export function AgentContextMenu(props: {
	menu: { x: number; y: number; agent: AgentTab };
	actionLoading?: "copy" | "export" | null;
	onClose: () => void;
	onRename: () => void;
	isPinned?: boolean;
	onTogglePinned?: () => void;
	/** 会话收藏态与开关（入口与置顶同级）。 */
	isSessionFavorited?: boolean;
	onToggleSessionFavorite?: () => void;
	onExport: () => void;
	onCopySession: () => void;
	onCopySessionFilePath: () => void;
	/** 打开 RPC 日志：未开启时先开启记录，再弹“已打开”提醒框（含查看入口） */
	onOpenRpcLogging?: () => void;
	/** 切换式 RPC 日志开关（SidebarContent 当前实现），与 onOpenRpcLogging 兼容共存 */
	onToggleRpcLogging?: () => void;
	/** 未启动（无 live runtime）的 agent 不能开启记录：菜单项置灰并给出说明 */
	rpcToggleDisabled?: boolean;
	isRpcLogging?: boolean;
	/** 打开实时日志查看弹窗（仅开启记录后可用） */
	onOpenLogs?: () => void;
	onOpenSessionFile?: () => void;
	/** 运行控制（全状态：启动/停止/重启/重载，能力由调用方按状态算好）。 */
	runControl?: SidebarRunControl;
	/** 打开当前 agent 对应会话的代理设置弹框（网络代理）；宿主在 App 层。 */
	onOpenProxySetting?: () => void;
	/** 在该 agent 对应会话所属项目新建一条侧边任务（右侧抽屉「侧边任务」面板承载）。 */
	onCreateSideTask?: () => void;
	onCloseAgent: () => void;
	/** 运行中也可删：主进程先停后删，不必先关 Agent。 */
	onDeleteSession?: () => void;
	/** 这条会话是**远端记录**（ssh locator）：删除只能移除本机记录，远端文件保留（文案如实）。 */
	isRemoteSession?: boolean;
}) {
	const busy = Boolean(props.actionLoading);
	return (
		<MenuShell x={props.menu.x} y={props.menu.y} onClose={props.onClose}>
			<DropdownMenuItem disabled={busy} onSelect={props.onRename}>
				<Pencil className="size-3.5" aria-hidden="true" />
				{t("common.rename")}
			</DropdownMenuItem>
			{props.onTogglePinned && (
				<DropdownMenuItem disabled={busy} onSelect={props.onTogglePinned}>
					{props.isPinned ? <PinOff className="size-3.5" aria-hidden="true" /> : <Pin className="size-3.5" aria-hidden="true" />}
					{t(props.isPinned ? "menu.unpinSession" : "menu.pinSession")}
				</DropdownMenuItem>
			)}
			{props.onToggleSessionFavorite && (
				<DropdownMenuItem disabled={busy} onSelect={props.onToggleSessionFavorite}>
					{props.isSessionFavorited ? <StarOff className="size-3.5" aria-hidden="true" /> : <Star className="size-3.5" aria-hidden="true" />}
					{t(props.isSessionFavorited ? "favorites.unsaveSession" : "favorites.saveSession")}
				</DropdownMenuItem>
			)}
			{/* 侧边任务：与历史会话菜单同源入口，项目归属由宿主按 agent 对应会话算好。 */}
			{props.onCreateSideTask && (
				<DropdownMenuItem disabled={busy} onSelect={props.onCreateSideTask}>
					<PanelRight className="size-3.5" aria-hidden="true" />
					{t("menu.createSideTask")}
				</DropdownMenuItem>
			)}
			{/* DSH 复制走 clone、导出走 host 投影；ACP 没有对应能力，入口仍隐藏。 */}
			{props.menu.agent.backend !== "acp" && (
				<DropdownMenuItem disabled={busy} onSelect={props.onCopySession}>
					{props.actionLoading === "copy" && <span className="mini-loader animate-pideck-spin" />}
					<Copy className="size-3.5" aria-hidden="true" />
					{props.actionLoading === "copy" ? t("menu.copying") : t("menu.copySession")}
				</DropdownMenuItem>
			)}
			{(!props.menu.agent.backend || props.menu.agent.backend === "pi" || props.menu.agent.backend === "dsh") && (
				<DropdownMenuItem disabled={busy} onSelect={props.onExport}>
					{props.actionLoading === "export" && <span className="mini-loader animate-pideck-spin" />}
					<FileDown className="size-3.5" aria-hidden="true" />
					{props.actionLoading === "export" ? t("menu.exporting") : t("menu.exportHtml")}
				</DropdownMenuItem>
			)}
			{props.menu.agent.sessionPath && (
				<>
					<DropdownMenuItem disabled={busy} onSelect={props.onCopySessionFilePath}>
						<Link2 className="size-3.5" aria-hidden="true" />
						{t("menu.copySessionFilePath")}
					</DropdownMenuItem>
					{/* DSH 会话文件是 zstd 压缩的持久化日志，系统默认程序打开无意义：只留复制 */}
					{props.menu.agent.backend !== "dsh" && (
						<DropdownMenuItem disabled={busy} onSelect={props.onOpenSessionFile}>
							<FileText className="size-3.5" aria-hidden="true" />
							{t("menu.openAgentSessionFile")}
						</DropdownMenuItem>
					)}
				</>
			)}
			{/* 会话运行控制：全状态可用（启动/停止/重载三项按策略置灰） */}
			{props.runControl && <SidebarRunControlItems runControl={props.runControl} />}
			{/* 会话代理：与 Session 菜单同源（同一弹框宿主），agent 入口此前缺失导致「Chat 里找不到代理」；
			    ACP 子进程不消费会话代理（仅 pi spawn 读取），隐藏（审计发现 H） */}
			{props.onOpenProxySetting && props.menu.agent.backend !== "acp" && (
				<DropdownMenuItem disabled={busy} onSelect={props.onOpenProxySetting}>
					<Settings2 className="size-3.5" aria-hidden="true" />
					{t("menu.sessionProxy")}
				</DropdownMenuItem>
			)}
			<DropdownMenuSeparator />
			<DropdownMenuItem
				disabled={busy || props.rpcToggleDisabled}
				// 置灰时仍给出原因提示，避免用户以为功能坏了
				title={props.rpcToggleDisabled ? t("menu.rpcLoggingRequiresRuntime") : undefined}
				onSelect={props.onToggleRpcLogging ?? props.onOpenRpcLogging}
			>
				<Radio className="size-3.5" aria-hidden="true" />
				{props.isRpcLogging ? t("menu.rpcLoggingOn") : t("menu.rpcLogging")}
			</DropdownMenuItem>
			{props.isRpcLogging && (
				<DropdownMenuItem disabled={busy} onSelect={props.onOpenLogs}>
					<ScrollText className="size-3.5" aria-hidden="true" />
					{t("menu.rpcLogView")}
				</DropdownMenuItem>
			)}
			<DropdownMenuSeparator />
			<DropdownMenuItem variant="destructive" disabled={busy} title={t("menu.closeAgentHint")} onSelect={props.onCloseAgent}>
				<XCircle className="size-3.5" aria-hidden="true" />
				{t("menu.closeAgent")}
			</DropdownMenuItem>
			{props.onDeleteSession && (
				<DropdownMenuItem variant="destructive" disabled={busy} title={props.isRemoteSession ? t("menu.removeRemoteRecordHint") : undefined} onSelect={props.onDeleteSession}>
					<Trash2 className="size-3.5" aria-hidden="true" />
					{t(props.isRemoteSession ? "menu.removeRemoteRecord" : "common.delete")}
				</DropdownMenuItem>
			)}
		</MenuShell>
	);
}

export function DraftSessionContextMenu(props: {
	menu: { x: number; y: number };
	onClose: () => void;
	/** 草稿会话也能直接启动 Agent（不必先打开会话发消息）——全状态可操作的补齐点。 */
	runControl?: SidebarRunControl;
	/** 关闭 Agent：草稿会话仍持有绑定（含 error/closed 终态）时由宿主注入，理由同 SessionContextMenu。 */
	onCloseAgent?: () => void;
	onDelete: () => void;
}) {
	return (
		<MenuShell x={props.menu.x} y={props.menu.y} onClose={props.onClose}>
			{props.runControl && (
				<>
					<SidebarRunControlItems runControl={props.runControl} />
					<DropdownMenuSeparator />
				</>
			)}
			{props.onCloseAgent && (
				<>
					<DropdownMenuItem variant="destructive" title={t("menu.closeAgentHint")} onSelect={props.onCloseAgent}>
						<XCircle className="size-3.5" aria-hidden="true" />
						{t("menu.closeAgent")}
					</DropdownMenuItem>
					<DropdownMenuSeparator />
				</>
			)}
			<DropdownMenuItem variant="destructive" onSelect={props.onDelete}>
				<Trash2 className="size-3.5" aria-hidden="true" />
				{t("common.delete")}
			</DropdownMenuItem>
		</MenuShell>
	);
}

export function SessionContextMenu(props: {
	menu: { x: number; y: number; session: SessionSummary };
	actionLoading?: "copy" | "export" | null;
	onClose: () => void;
	onRename: () => void;
	isPinned?: boolean;
	onTogglePinned?: () => void;
	/** 会话收藏态与开关（入口与置顶同级）。 */
	isSessionFavorited?: boolean;
	onToggleSessionFavorite?: () => void;
	onExport: () => void;
	onCopySession: () => void;
	onCopySessionFilePath: () => void;
	onOpenSessionFile?: () => void;
	/** 运行控制（全状态：启动/停止/重启/重载，能力由调用方按状态算好）。 */
	runControl?: SidebarRunControl;
	/** 打开会话代理设置弹框（菜单项「会话代理」） */
	onOpenProxySetting?: () => void;
	/** 在该会话所属项目新建一条侧边任务（右侧抽屉「侧边任务」面板承载）；undefined 时隐藏入口 */
	onCreateSideTask?: () => void;
	/** 会话是否有文件路径（DSH 会话无 pi 会话文件：隐藏「复制路径/打开文件」） */
	hasFilePath?: boolean;
	/** RPC 日志菜单组（与 AgentContextMenu 同语义）：仅会话有 live runtime 时显示 */
	canRpcLog?: boolean;
	rpcToggleDisabled?: boolean;
	isRpcLogging?: boolean;
	/** 打开 RPC 日志：未开启时先开启记录，再弹“已打开”提醒框（含查看入口） */
	onOpenRpcLogging?: () => void;
	/** 切换式 RPC 日志开关（SidebarContent 当前实现），与 onOpenRpcLogging 兼容共存 */
	onToggleRpcLogging?: () => void;
	onOpenLogs?: () => void;
	/**
	 * 关闭 Agent：会话行仍持有绑定（含 error/closed 终态）时由宿主注入。
	 * 终态绑定不满足 RPC 日志的 live 判据，但报错态恰恰是最需要关闭入口的状态：
	 * 拿 getBoundSidebarRuntimeAgent 的结果选菜单时它会退回会话菜单，入口就断了。
	 */
	onCloseAgent?: () => void;
	onArchiveSession: () => void;
	onDeleteSession: () => void;
	/** 这条会话是**远端记录**（ssh locator）：删除只是「从列表移除」，远端文件保留（文案如实）。 */
	isRemoteSession?: boolean;
}) {
	const busy = Boolean(props.actionLoading);
	// 历史会话（无 runtime）不展示 RPC 日志项：没有运行中的 pi 子进程就无日志可记/可看
	const showRpcGroup = Boolean(props.canRpcLog);
	return (
		<MenuShell x={props.menu.x} y={props.menu.y} onClose={props.onClose}>
			<DropdownMenuItem disabled={busy} onSelect={props.onRename}>
				<Pencil className="size-3.5" aria-hidden="true" />
				{t("common.rename")}
			</DropdownMenuItem>
			{props.onTogglePinned && (
				<DropdownMenuItem disabled={busy} onSelect={props.onTogglePinned}>
					{props.isPinned ? <PinOff className="size-3.5" aria-hidden="true" /> : <Pin className="size-3.5" aria-hidden="true" />}
					{t(props.isPinned ? "menu.unpinSession" : "menu.pinSession")}
				</DropdownMenuItem>
			)}
			{props.onToggleSessionFavorite && (
				<DropdownMenuItem disabled={busy} onSelect={props.onToggleSessionFavorite}>
					{props.isSessionFavorited ? <StarOff className="size-3.5" aria-hidden="true" /> : <Star className="size-3.5" aria-hidden="true" />}
					{t(props.isSessionFavorited ? "favorites.unsaveSession" : "favorites.saveSession")}
				</DropdownMenuItem>
			)}
			{/* 侧边任务：在该会话所属项目另开一条轻量会话，落在右侧抽屉「侧边任务」面板，不动主区 Tab。 */}
			{props.onCreateSideTask && (
				<DropdownMenuItem disabled={busy} onSelect={props.onCreateSideTask}>
					<PanelRight className="size-3.5" aria-hidden="true" />
					{t("menu.createSideTask")}
				</DropdownMenuItem>
			)}
			{/* 运行控制：全状态可用（历史会话未启动时主控项即「启动 Agent」） */}
			{props.runControl && <SidebarRunControlItems runControl={props.runControl} />}
			{/* DSH 历史不提供文件复制，但导出可以从 host 读取投影；ACP 仍无导出能力。 */}
			{/* 会话代理：同 agent 菜单；ACP 子进程不消费会话代理，隐藏（审计发现 H） */}
			{props.onOpenProxySetting && props.menu.session.backend !== "acp" && (
				<DropdownMenuItem disabled={busy} onSelect={props.onOpenProxySetting}>
					<Settings2 className="size-3.5" aria-hidden="true" />
					{t("menu.sessionProxy")}
				</DropdownMenuItem>
			)}
			{props.menu.session.backend !== "dsh" && props.menu.session.backend !== "acp" && (
				<DropdownMenuItem disabled={busy} onSelect={props.onCopySession}>
					{props.actionLoading === "copy" && <span className="mini-loader animate-pideck-spin" />}
					<Copy className="size-3.5" aria-hidden="true" />
					{props.actionLoading === "copy" ? t("menu.copying") : t("menu.copySession")}
				</DropdownMenuItem>
			)}
			{(!props.menu.session.backend || props.menu.session.backend === "pi" || props.menu.session.backend === "dsh") && (
				<DropdownMenuItem disabled={busy} onSelect={props.onExport}>
					{props.actionLoading === "export" && <span className="mini-loader animate-pideck-spin" />}
					<FileDown className="size-3.5" aria-hidden="true" />
					{props.actionLoading === "export" ? t("menu.exporting") : t("menu.exportHtml")}
				</DropdownMenuItem>
			)}
			{props.hasFilePath !== false && (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuItem disabled={busy} onSelect={props.onCopySessionFilePath}>
						<Link2 className="size-3.5" aria-hidden="true" />
						{t("menu.copySessionFilePath")}
					</DropdownMenuItem>
					{/* DSH 会话文件是 zstd 压缩的持久化日志，系统默认程序打开无意义：只留复制 */}
					{props.menu.session.backend !== "dsh" && (
						<DropdownMenuItem disabled={busy} onSelect={props.onOpenSessionFile}>
							<FileText className="size-3.5" aria-hidden="true" />
							{t("menu.openSessionFile")}
						</DropdownMenuItem>
					)}
				</>
			)}
			{showRpcGroup && (
				<>
					<DropdownMenuItem
						disabled={busy || props.rpcToggleDisabled}
						// 置灰时仍给出原因提示，避免用户以为功能坏了
						title={props.rpcToggleDisabled ? t("menu.rpcLoggingRequiresRuntime") : undefined}
						onSelect={props.onToggleRpcLogging ?? props.onOpenRpcLogging}
					>
						<Radio className="size-3.5" aria-hidden="true" />
						{props.isRpcLogging ? t("menu.rpcLoggingOn") : t("menu.rpcLogging")}
					</DropdownMenuItem>
					{props.isRpcLogging && (
						<DropdownMenuItem disabled={busy} onSelect={props.onOpenLogs}>
							<ScrollText className="size-3.5" aria-hidden="true" />
							{t("menu.rpcLogView")}
						</DropdownMenuItem>
					)}
				</>
			)}
			<DropdownMenuSeparator />
			{/* 关闭 Agent：与 AgentContextMenu 同位（底部危险组），终态会话也不会丢这个出口 */}
			{props.onCloseAgent && (
				<DropdownMenuItem variant="destructive" disabled={busy} title={t("menu.closeAgentHint")} onSelect={props.onCloseAgent}>
					<XCircle className="size-3.5" aria-hidden="true" />
					{t("menu.closeAgent")}
				</DropdownMenuItem>
			)}
			{/* ACP 无宿主文件可归档（主进程直接回 false，行会被刷新带回、toast 假成功）：
			    隐藏入口（审计发现 J）。DSH 归档走 host 目录分支，保留 */}
			{props.menu.session.backend !== "acp" && (
				<DropdownMenuItem disabled={busy} onSelect={props.onArchiveSession}>
					<Archive className="size-3.5" aria-hidden="true" />
					{t("menu.archiveSession")}
				</DropdownMenuItem>
			)}
			<DropdownMenuItem variant="destructive" disabled={busy} title={props.isRemoteSession ? t("menu.removeRemoteRecordHint") : undefined} onSelect={props.onDeleteSession}>
				<Trash2 className="size-3.5" aria-hidden="true" />
				{t(props.isRemoteSession ? "menu.removeRemoteRecord" : "common.delete")}
			</DropdownMenuItem>
		</MenuShell>
	);
}
export function ProjectAvatar(props: { name: string; kind?: "chat" | "project"; status?: "idle" | "running" | "starting" | "error" }) {
	const StatusIcon = props.status === "running" ? LoaderCircle : props.status === "starting" ? CircleDot : props.status === "error" ? CircleAlert : null;
	return (
		<div className={cn("conversation-avatar project-avatar relative", props.kind === "chat" && "chat-avatar", props.status && `avatar-status-${props.status}`)} title={t("app.projectAvatarTitle", { name: props.name })} data-avatar-status={props.status ?? "idle"}>
			{props.kind === "chat" ? <MessageCircle size={16} strokeWidth={1.9} /> : <Folder size={16} strokeWidth={1.8} />}
			{StatusIcon && (
				<span className="avatar-status-indicator" aria-label={props.status}>
					<StatusIcon size={8} strokeWidth={2.5} className={props.status === "running" ? "animate-pideck-spin" : undefined} />
				</span>
			)}
		</div>
	);
}

type EntryAction = {
	active?: boolean;
	label: string;
	onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
	icon: ReactNode;
};
export function WorktreeCreateDialog(props: { projectId: string; creating: boolean; onCreate: (branchName: string) => void; onClose: () => void }) {
	const [name, setName] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	// 预览最终创建的分支名：与后端 WorktreeService 共用 worktreeSlugify（shared 纯函数），
	// 避免输入与最终分支名脱节（issue #166）。
	const previewSlug = useMemo(() => worktreeSlugify(name), [name]);

	// #115 U5：外壳换 shadcn Dialog；分支名预览逻辑不变
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) props.onClose();
			}}
		>
			<DialogContent className="sm:max-w-sm worktree-create-dialog">
				<DialogHeader>
					<DialogTitle>{t("app.worktreeCreateTitle")}</DialogTitle>
				</DialogHeader>
				<Input
					ref={inputRef}
					type="text"
					className="worktree-create-input"
					placeholder={t("app.worktreeCreatePlaceholder")}
					value={name}
					onChange={(e) => setName(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && name.trim()) {
							props.onCreate(name.trim());
						}
						if (e.key === "Escape") props.onClose();
					}}
					disabled={props.creating}
				/>
				{name.trim() && <p className="worktree-create-preview">{t("app.worktreeBranchPreview", { name: previewSlug })}</p>}
				<DialogFooter>
					<Button variant="outline" onClick={props.onClose} disabled={props.creating}>
						{t("common.cancel")}
					</Button>
					<Button disabled={!name.trim() || props.creating} onClick={() => props.onCreate(name.trim())}>
						{props.creating ? t("app.worktreeCreating") : t("app.worktreeCreate")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
