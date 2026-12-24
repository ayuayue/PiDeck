import { useMemo, type ReactNode } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Bot, File, Folder, FolderOpen, Gauge, GitBranch, ListChecks, Radar } from "lucide-react";
import { sessionRecordsAtom, sessionRuntimeByIdAtom } from "../../atoms";
import { sessionStatusRequestedTabAtom } from "../../atoms/right-sidebar-atoms";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import type { FileTreeNode, Project } from "../../../../shared/types";
import type { WorkspaceDrawerPanel } from "../../hooks/useWorkspacePanels";
import { Button } from "../ui-shadcn/button";
import { contextOccupancy, formatTokens } from "./SessionContextMeter";
import { SessionBackendMark } from "./SessionSourceBadge";
import { useSessionSubagentList } from "./SessionSubagentsStrip";
import { TodoItemRow, progressLabel, todoWidgetsToItems, useSessionTodoSources } from "./SessionTodoStrip";
import { formatPercent } from "./TimelineFormat";
import { collectOverviewBackgroundRows, isOverviewActiveStatus, overviewContextTone, overviewStatusDotClass, overviewStatusLabelKey } from "./sessionOverviewModel";
import { todoProgressBadge } from "./statusPanel/sessionStatusPanelModel";

const DIRECTORY_ENTRY_LIMIT = 6;
const TODO_PREVIEW_LIMIT = 3;
const SUBAGENT_PREVIEW_LIMIT = 3;

export type SessionOverviewPanelProps = {
	sessionId?: string;
	activeProject?: Project;
	gitBranch?: string | null;
	topLevelFiles?: readonly FileTreeNode[];
	enableGit?: boolean;
	onOpenPanel?: (panel: WorkspaceDrawerPanel) => void;
	onOpenSession?: (projectId: string, sessionId: string) => void;
};

function OverviewSection(props: { icon: ReactNode; title: string; badge?: ReactNode; action?: ReactNode; children: ReactNode }) {
	return (
		<section className="rounded-lg border border-border-subtle bg-bg-panel px-3 py-2.5">
			<div className="flex items-center gap-2">
				<span className="shrink-0 text-text-tertiary" aria-hidden="true">
					{props.icon}
				</span>
				<h3 className="min-w-0 flex-1 truncate text-micro font-medium text-text-secondary">{props.title}</h3>
				{props.badge}
				{props.action}
			</div>
			<div className="mt-2">{props.children}</div>
		</section>
	);
}

function SectionLink(props: { label: string; onClick: () => void }) {
	return (
		<Button type="button" variant="ghost" size="icon-xs" className="h-5 gap-0.5 px-1 text-micro text-text-tertiary hover:text-text-primary" title={props.label} aria-label={props.label} onClick={props.onClick}>
			{props.label}
		</Button>
	);
}

/**
 * 右侧抽屉首个 tab「概要」：把分散在文件树 / 上下文圆环 / 待办 / 子代理 / 后台会话里的
 * 关键信息收在一屏，分组卡片布局，有数据时给状态灯与计数，点标题/链接可跳到对应面板。
 *
 * 后台任务从全局 runtime 表汇聚（sessionRuntimeByIdAtom），因此能看见当前标签页之外
 * 仍在运行的会话与侧边任务；当前会话的 DSH 团队进行中任务也一并列在这里。
 */
export function SessionOverviewPanel(props: SessionOverviewPanelProps) {
	const records = useAtomValue(sessionRecordsAtom);
	const runtimes = useAtomValue(sessionRuntimeByIdAtom);
	const setRequestedTab = useSetAtom(sessionStatusRequestedTabAtom);
	const sessionId = props.sessionId;
	const record = sessionId ? records[sessionId] : undefined;
	const runtime = sessionId ? runtimes[sessionId] : undefined;

	// 空 sessionId 时这几个 hook 会订阅空 family，返回空集合，不需要提前 return 破坏 hooks 顺序。
	const todoSources = useSessionTodoSources(sessionId ?? "");
	const todoItems = useMemo(() => todoWidgetsToItems(todoSources), [todoSources]);
	const subagents = useSessionSubagentList(sessionId ?? "");
	const occupancy = contextOccupancy(runtime?.state);
	const teamTasks = runtime?.backend === "dsh" ? runtime.state?.dshTeam?.tasks : undefined;
	const backgroundRows = useMemo(() => collectOverviewBackgroundRows({ currentSessionId: sessionId, records, runtimes, teamTasks }), [sessionId, records, runtimes, teamTasks]);
	const topFiles = (props.topLevelFiles ?? []).slice(0, DIRECTORY_ENTRY_LIMIT);
	const subagentPreview = useMemo(() => {
		const rows = subagents.isDsh ? subagents.dshEntries.map((entry) => ({ id: entry.id, label: entry.label || entry.id, status: entry.activity === "running" ? "running" : "inactive" })) : subagents.entries.map((entry) => ({ id: entry.id, label: entry.description || entry.type, status: entry.status }));
		return rows.sort((a, b) => Number(isOverviewActiveStatus(b.status)) - Number(isOverviewActiveStatus(a.status))).slice(0, SUBAGENT_PREVIEW_LIMIT);
	}, [subagents]);
	const contextTone = occupancy ? overviewContextTone(occupancy.percent) : "normal";
	const contextBarClass = contextTone === "danger" ? "bg-danger" : contextTone === "warning" ? "bg-warning" : "bg-primary";
	const requestTab = (tab: "todo" | "subagents") => setRequestedTab(tab);

	return (
		/* scroll-ok: bounded —— 每个分组有硬上限（目录 6 / 待办 3 / 子代理 3 / 后台任务 5），不随数据无限增长。 */
		<div data-testid="session-overview-panel" className="flex h-full min-h-0 flex-col overflow-y-auto overscroll-contain">
			<header className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-3 py-2.5">
				<div className="min-w-0 flex-1">
					<p className="truncate text-control font-medium text-foreground" title={record?.title ?? t("sessionOverview.title")}>
						{record?.title ?? t("sessionOverview.title")}
					</p>
					{runtime?.state?.modelName && <p className="truncate text-micro text-text-tertiary">{runtime.state.modelName}</p>}
				</div>
				{record && <SessionBackendMark backend={record.backend} className="h-4 shrink-0" />}
			</header>

			{!sessionId ? (
				<p className="px-3 py-6 text-center text-control text-text-tertiary">{t("sessionOverview.noSession")}</p>
			) : (
				<div className="flex flex-col gap-2 p-2.5">
					<OverviewSection icon={<FolderOpen size={14} />} title={t("sessionOverview.directory")} action={props.onOpenPanel ? <SectionLink label={t("sessionOverview.openFiles")} onClick={() => props.onOpenPanel?.("files")} /> : undefined}>
						<div className="flex flex-col gap-1.5">
							<div className="flex items-center gap-1.5">
								<p className="min-w-0 flex-1 truncate text-control text-foreground" title={props.activeProject?.name}>
									{props.activeProject?.name ?? "—"}
								</p>
								{props.gitBranch && props.enableGit && props.onOpenPanel ? (
									<button type="button" className="inline-flex max-w-[120px] shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-micro text-text-secondary hover:text-text-primary" title={t("sessionOverview.openGit")} onClick={() => props.onOpenPanel?.("git")}>
										<GitBranch size={11} aria-hidden="true" />
										<span className="truncate">{props.gitBranch}</span>
									</button>
								) : null}
							</div>
							{props.activeProject?.path && (
								<p className="truncate font-mono text-micro text-text-tertiary" title={props.activeProject.path}>
									{props.activeProject.path}
								</p>
							)}
							{topFiles.length > 0 && (
								<div className="flex flex-wrap gap-1 pt-0.5">
									{topFiles.map((node) => (
										<span key={node.relativePath} className="inline-flex max-w-[136px] items-center gap-1 rounded border border-border-subtle/70 bg-bg-muted/50 px-1.5 py-0.5 text-micro text-text-secondary" title={node.relativePath}>
											{node.type === "directory" ? <Folder size={11} className="shrink-0 text-text-tertiary" aria-hidden="true" /> : <File size={11} className="shrink-0 text-text-tertiary" aria-hidden="true" />}
											<span className="truncate">{node.name}</span>
										</span>
									))}
								</div>
							)}
						</div>
					</OverviewSection>

					<OverviewSection icon={<Gauge size={14} />} title={t("sessionOverview.context")} badge={occupancy ? <span className="shrink-0 tabular-nums text-micro text-text-secondary">{formatPercent(occupancy.percent)}%</span> : undefined}>
						{occupancy ? (
							<div className="flex flex-col gap-1.5">
								<div className="flex items-center justify-between gap-2 text-micro text-text-tertiary">
									<span>{t("sessionContext.used", { percent: formatPercent(occupancy.percent) })}</span>
									{occupancy.usedTokens != null && occupancy.contextWindow != null ? <span className="shrink-0 tabular-nums">{t("sessionContext.figures", { used: formatTokens(occupancy.usedTokens), window: formatTokens(occupancy.contextWindow) })}</span> : null}
								</div>
								<div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-muted">
									<div className={cn("h-full rounded-full", contextBarClass)} style={{ width: `${Math.min(100, Math.max(0, occupancy.percent))}%` }} />
								</div>
								{runtime?.state?.modelName && <p className="truncate text-micro text-text-tertiary">{runtime.state.modelName}</p>}
							</div>
						) : (
							<p className="text-micro text-text-tertiary">{t("sessionContext.unavailable")}</p>
						)}
					</OverviewSection>

					<OverviewSection
						icon={<ListChecks size={14} />}
						title={t("sessionOverview.todo")}
						badge={todoItems.length > 0 ? <span className="shrink-0 tabular-nums text-micro text-text-tertiary">{todoProgressBadge(todoItems)}</span> : undefined}
						action={todoItems.length > 0 ? <SectionLink label={t("sessionOverview.viewAll")} onClick={() => requestTab("todo")} /> : undefined}
					>
						{todoItems.length > 0 ? (
							<div className="flex flex-col gap-1.5">
								<p className="text-micro text-text-tertiary">{progressLabel(todoItems)}</p>
								<ul className="flex flex-col gap-1">
									{todoItems.slice(0, TODO_PREVIEW_LIMIT).map((item) => (
										<TodoItemRow key={item.id} item={item} />
									))}
								</ul>
								{todoItems.length > TODO_PREVIEW_LIMIT && <p className="text-micro text-text-tertiary">{t("sessionOverview.moreCount", { count: todoItems.length - TODO_PREVIEW_LIMIT })}</p>}
							</div>
						) : (
							<p className="text-micro text-text-tertiary">{t("sessionTodo.empty")}</p>
						)}
					</OverviewSection>

					<OverviewSection
						icon={<Bot size={14} />}
						title={t("sessionOverview.subagents")}
						badge={
							subagents.running > 0 ? (
								<span className="shrink-0 rounded bg-warning/15 px-1 py-0.5 text-micro leading-none text-warning">{t("sessionStatus.subagentsRunning", { count: subagents.running })}</span>
							) : subagents.total > 0 ? (
								<span className="shrink-0 tabular-nums text-micro text-text-tertiary">{subagents.total}</span>
							) : undefined
						}
						action={subagents.total > 0 ? <SectionLink label={t("sessionOverview.viewAll")} onClick={() => requestTab("subagents")} /> : undefined}
					>
						{subagentPreview.length > 0 ? (
							<ul className="flex flex-col gap-1.5">
								{subagentPreview.map((entry) => (
									<li key={entry.id} className="flex min-w-0 items-center gap-2 text-control text-text-secondary">
										<span className={cn("size-1.5 shrink-0 rounded-full", overviewStatusDotClass(entry.status))} aria-hidden="true" />
										<span className="min-w-0 flex-1 truncate" title={entry.label}>
											{entry.label}
										</span>
										<span className="shrink-0 text-micro text-text-tertiary">{t(overviewStatusLabelKey(entry.status))}</span>
									</li>
								))}
							</ul>
						) : (
							<p className="text-micro text-text-tertiary">{subagents.loading ? t("sessionSubagents.loading") : t("sessionSubagents.empty")}</p>
						)}
					</OverviewSection>

					<OverviewSection icon={<Radar size={14} />} title={t("sessionOverview.background")} badge={backgroundRows.length > 0 ? <span className="shrink-0 tabular-nums text-micro text-text-tertiary">{backgroundRows.length}</span> : undefined}>
						{backgroundRows.length > 0 ? (
							<ul className="flex flex-col gap-1.5">
								{backgroundRows.map((row) => (
									<li key={`${row.kind}:${row.id}`} className="flex min-w-0 items-center gap-2 text-control text-text-secondary">
										<span className={cn("size-1.5 shrink-0 rounded-full", overviewStatusDotClass(row.status))} aria-hidden="true" />
										{row.kind === "session" && props.onOpenSession ? (
											<button type="button" className="min-w-0 flex-1 truncate text-left hover:text-text-primary" title={row.title} onClick={() => props.onOpenSession?.(row.projectId, row.id)}>
												{row.title}
											</button>
										) : (
											<span className="min-w-0 flex-1 truncate" title={row.title}>
												{row.title}
											</span>
										)}
										<span className="shrink-0 text-micro text-text-tertiary">{t(overviewStatusLabelKey(row.status))}</span>
									</li>
								))}
							</ul>
						) : (
							<p className="text-micro text-text-tertiary">{t("sessionOverview.emptyBackground")}</p>
						)}
					</OverviewSection>
				</div>
			)}
		</div>
	);
}
