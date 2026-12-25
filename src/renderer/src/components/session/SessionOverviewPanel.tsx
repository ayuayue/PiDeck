import { useMemo, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { Bot, Copy, Cpu, ExternalLink, FileText, FolderOpen, Gauge, GitBranch, LayoutDashboard, ListChecks, MessageSquareText, Network, Radar, Search, SquarePen, Terminal, Wrench } from "lucide-react";
import { sessionMessageCacheBySessionIdAtomFamily, sessionRecordsAtom, sessionRuntimeByIdAtom } from "../../atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import type { ChatMessage, Project } from "../../../../shared/types";
import { Button } from "../ui-shadcn/button";
import { contextOccupancy, formatTokens } from "./SessionContextMeter";
import { SessionBackendMark } from "./SessionSourceBadge";
import { useSessionSubagentList } from "./SessionSubagentsStrip";
import { TodoItemRow, progressLabel, todoWidgetsToItems, useSessionTodoSources } from "./SessionTodoStrip";
import { formatPercent } from "./TimelineFormat";
import { LiveDuration } from "./LiveDuration";
import { collectOverviewToolActivities, isOverviewActiveStatus, overviewContextTone, overviewStatusDotClass, overviewStatusLabelKey, resolveOverviewSessionDirectory, todoProgressBadge } from "./sessionOverviewModel";

const TODO_PREVIEW_LIMIT = 4;
const SUBAGENT_PREVIEW_LIMIT = 3;
const TOOL_ACTIVITY_PREVIEW_LIMIT = 6;
const EMPTY_MESSAGES: ChatMessage[] = [];

export type SessionOverviewPanelProps = {
	sessionId?: string;
	activeProject?: Project;
	gitBranch?: string | null;
	enableGit?: boolean;
	showToast?: (message: string, duration?: number) => void;
	onOpenSession?: (projectId: string, sessionId: string) => void;
};

function OverviewSection(props: { icon: ReactNode; title: string; badge?: ReactNode; children: ReactNode }) {
	return (
		<section className="rounded-xl border border-border-subtle bg-bg-panel px-3 py-2.5">
			<div className="flex items-center gap-2.5">
				<span className="grid size-6 shrink-0 place-items-center rounded-md bg-bg-muted text-text-tertiary" aria-hidden="true">
					{props.icon}
				</span>
				<h3 className="min-w-0 flex-1 truncate text-caption font-semibold text-text-secondary">{props.title}</h3>
				{props.badge}
			</div>
			<div className="mt-2.5">{props.children}</div>
		</section>
	);
}

function OverviewCountBadge(props: { children: ReactNode }) {
	return <span className="shrink-0 rounded-full bg-bg-muted px-1.5 py-0.5 text-micro leading-none tabular-nums text-text-tertiary">{props.children}</span>;
}

function overviewToolIcon(toolName: string): ReactNode {
	const key = toolName.toLowerCase();
	if (key.includes("bash") || key.includes("shell") || key.includes("terminal") || key.includes("powershell")) return <Terminal size={13} />;
	if (key.includes("read") || key.includes("view")) return <FileText size={13} />;
	if (key.includes("write") || key.includes("edit") || key.includes("patch")) return <SquarePen size={13} />;
	if (key.includes("grep") || key.includes("search")) return <Search size={13} />;
	if (key.includes("task") || key.includes("agent") || key.includes("subagent")) return <Network size={13} />;
	return <Wrench size={13} />;
}

function PathRow(props: { label: string; path: string; showToast?: (message: string, duration?: number) => void }) {
	const copy = async () => {
		try {
			await desktopApi.clipboard.writeText(props.path);
			props.showToast?.(t("common.copied"));
		} catch {
			// 剪贴板不可用时保持静默，路径本身仍可选中复制。
		}
	};
	const open = () => {
		void desktopApi.files.open(props.path).catch((error: unknown) => {
			props.showToast?.(t("app.openFileFailed", { error: error instanceof Error ? error.message : String(error) }), 4000);
		});
	};
	return (
		<div className="flex min-w-0 items-center gap-1.5 rounded-lg border border-border-subtle/60 bg-bg-muted/25 px-2 py-1.5">
			<span className="shrink-0 text-micro text-text-tertiary">{props.label}</span>
			<span className="min-w-0 flex-1 truncate font-mono text-micro text-text-secondary" title={props.path}>
				{props.path}
			</span>
			<Button type="button" variant="ghost" size="icon-xs" className="size-6 shrink-0 rounded-md text-text-tertiary hover:text-text-primary" title={t("common.copy")} aria-label={`${t("common.copy")} ${props.label}`} onClick={() => void copy()}>
				<Copy size={11} aria-hidden="true" />
			</Button>
			<Button type="button" variant="ghost" size="icon-xs" className="size-6 shrink-0 rounded-md text-text-tertiary hover:text-text-primary" title={t("sessionOverview.openDir")} aria-label={`${t("sessionOverview.openDir")} ${props.label}`} onClick={open}>
				<ExternalLink size={11} aria-hidden="true" />
			</Button>
		</div>
	);
}

/**
 * 右侧抽屉首个 tab「概要」：把分散在目录 / 上下文 / 待办 / 子代理 / 后台任务里的
 * 关键信息收在一屏，顶部给出清晰的页面身份与当前会话上下文，分组卡片统一排版，
 * 启动后随 runtime 与消息缓存自动刷新。
 *
 * 后台任务只汇总本会话：正在执行的工具调用、由本会话启动且仍在后台运行的命令
 * （run_in_background / background job / background shell），以及当前会话的进行中团队任务；
 * 其它会话仍在运行属于侧栏会话列表的职责，不在这里出现。
 */
export function SessionOverviewPanel(props: SessionOverviewPanelProps) {
	const records = useAtomValue(sessionRecordsAtom);
	const runtimes = useAtomValue(sessionRuntimeByIdAtom);
	const sessionId = props.sessionId;
	const record = sessionId ? records[sessionId] : undefined;
	const runtime = sessionId ? runtimes[sessionId] : undefined;
	const cachedMessages = useAtomValue(sessionMessageCacheBySessionIdAtomFamily(sessionId ?? ""))?.messages;
	const messages = cachedMessages ?? EMPTY_MESSAGES;
	const loadedMessages = messages.length;

	// 空 sessionId 时这几个 hook 会订阅空 family，返回空集合，不需要提前 return 破坏 hooks 顺序。
	const todoSources = useSessionTodoSources(sessionId ?? "");
	const todoItems = useMemo(() => todoWidgetsToItems(todoSources), [todoSources]);
	const subagents = useSessionSubagentList(sessionId ?? "");
	const occupancy = contextOccupancy(runtime?.state);
	const teamTasks = runtime?.backend === "dsh" ? runtime.state?.dshTeam?.tasks : undefined;
	const toolActivity = useMemo(
		() =>
			collectOverviewToolActivities({
				messages,
				live: Boolean(runtime),
				teamTasks,
				limit: TOOL_ACTIVITY_PREVIEW_LIMIT,
			}),
		[messages, runtime, teamTasks],
	);
	const sessionDir = resolveOverviewSessionDirectory(record, runtime);
	const subagentPreview = useMemo(() => {
		const rows = subagents.isDsh ? subagents.dshEntries.map((entry) => ({ id: entry.id, label: entry.label || entry.id, status: entry.activity === "running" ? "running" : "inactive" })) : subagents.entries.map((entry) => ({ id: entry.id, label: entry.description || entry.type, status: entry.status }));
		return rows.sort((a, b) => Number(isOverviewActiveStatus(b.status)) - Number(isOverviewActiveStatus(a.status))).slice(0, SUBAGENT_PREVIEW_LIMIT);
	}, [subagents]);
	const contextTone = occupancy ? overviewContextTone(occupancy.percent) : "normal";
	const contextBarClass = contextTone === "danger" ? "bg-danger" : contextTone === "warning" ? "bg-warning" : "bg-primary";
	const sessionTitle = record?.title ?? t("sessionOverview.title");

	return (
		<div data-testid="session-overview-panel" className="flex h-full min-h-0 flex-col overflow-hidden">
			<header className="relative shrink-0 overflow-hidden border-b border-border-subtle bg-bg-panel px-4 py-4">
				<div className="pointer-events-none absolute -top-14 -right-10 size-36 rounded-full bg-accent-soft blur-2xl" aria-hidden="true" />
				<div className="relative flex items-start gap-3">
					<span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border-subtle bg-accent-soft text-primary shadow-sm" aria-hidden="true">
						<LayoutDashboard size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-start gap-2">
							<div className="min-w-0 flex-1">
								<p className="text-micro font-semibold tracking-[0.18em] text-text-tertiary uppercase">{t("sessionOverview.eyebrow")}</p>
								<h2 className="mt-0.5 truncate text-heading leading-tight font-semibold text-foreground">{t("sessionOverview.title")}</h2>
							</div>
							{record && <SessionBackendMark backend={record.backend} className="mt-0.5 h-4 shrink-0" />}
						</div>
						<p className="mt-1 text-caption leading-relaxed text-text-secondary">{t("sessionOverview.subtitle")}</p>
					</div>
				</div>
				{(record || runtime?.state?.modelName) && (
					<div className="relative mt-3 flex flex-wrap items-center gap-1.5">
						{record && (
							<span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-border-subtle bg-bg-panel/80 px-2 py-0.5 text-micro text-text-secondary" title={sessionTitle}>
								<MessageSquareText size={11} className="shrink-0 text-text-tertiary" aria-hidden="true" />
								<span className="truncate">{sessionTitle}</span>
							</span>
						)}
						{runtime?.state?.modelName && (
							<span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border-subtle bg-bg-panel/80 px-2 py-0.5 text-micro text-text-secondary" title={runtime.state.modelName}>
								<Cpu size={11} className="shrink-0 text-text-tertiary" aria-hidden="true" />
								<span className="truncate">{runtime.state.modelName}</span>
							</span>
						)}
					</div>
				)}
			</header>

			{!sessionId ? (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
					<span className="grid size-9 place-items-center rounded-full bg-bg-muted text-text-tertiary" aria-hidden="true">
						<LayoutDashboard size={16} />
					</span>
					<p className="text-control text-text-tertiary">{t("sessionOverview.noSession")}</p>
				</div>
			) : (
				/* scroll-ok: bounded —— 每个分组有硬上限（待办 4 / 子代理 3 / 后台任务 6），不随数据无限增长。 */
				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
					<div className="flex flex-col gap-2.5 p-3">
						<OverviewSection icon={<FolderOpen size={14} />} title={t("sessionOverview.directory")}>
							<div className="flex flex-col gap-1.5">
								<div className="flex items-center gap-2 px-0.5">
									<p className="min-w-0 flex-1 truncate text-control font-medium text-foreground" title={props.activeProject?.name}>
										{props.activeProject?.name ?? "—"}
									</p>
									{props.gitBranch && props.enableGit && (
										<span className="inline-flex max-w-[120px] shrink-0 items-center gap-1 rounded-full border border-border-subtle bg-bg-muted/50 px-1.5 py-0.5 text-micro text-text-secondary" title={props.gitBranch}>
											<GitBranch size={11} aria-hidden="true" />
											<span className="truncate">{props.gitBranch}</span>
										</span>
									)}
								</div>
								{props.activeProject?.path && <PathRow label={t("sessionOverview.projectDir")} path={props.activeProject.path} showToast={props.showToast} />}
								{sessionDir ? <PathRow label={t("sessionOverview.sessionDir")} path={sessionDir} showToast={props.showToast} /> : <p className="px-0.5 text-micro text-text-tertiary">{t("sessionOverview.sessionDirUnavailable")}</p>}
							</div>
						</OverviewSection>

						<OverviewSection icon={<Gauge size={14} />} title={t("sessionOverview.context")} badge={occupancy ? <OverviewCountBadge>{formatPercent(occupancy.percent)}%</OverviewCountBadge> : undefined}>
							{occupancy ? (
								<div className="flex flex-col gap-2">
									<div className="flex items-center justify-between gap-2 text-micro text-text-tertiary">
										<span>{t("sessionContext.used", { percent: formatPercent(occupancy.percent) })}</span>
										{occupancy.usedTokens != null && occupancy.contextWindow != null ? <span className="shrink-0 tabular-nums">{t("sessionContext.figures", { used: formatTokens(occupancy.usedTokens), window: formatTokens(occupancy.contextWindow) })}</span> : null}
									</div>
									<div className="h-2 w-full overflow-hidden rounded-full bg-bg-muted">
										<div className={cn("h-full rounded-full", contextBarClass)} style={{ width: `${Math.min(100, Math.max(0, occupancy.percent))}%` }} />
									</div>
								</div>
							) : (
								<div className="flex flex-col gap-1 text-micro text-text-tertiary">
									<span>{runtime ? t("sessionContext.unavailable") : t("sessionOverview.contextWait")}</span>
									{loadedMessages > 0 && (
										<span className="inline-flex items-center gap-1">
											<FileText size={11} aria-hidden="true" />
											{t("sessionOverview.messagesLoaded", { count: loadedMessages })}
										</span>
									)}
								</div>
							)}
						</OverviewSection>

						<OverviewSection icon={<ListChecks size={14} />} title={t("sessionOverview.todo")} badge={todoItems.length > 0 ? <OverviewCountBadge>{todoProgressBadge(todoItems)}</OverviewCountBadge> : undefined}>
							{todoItems.length > 0 ? (
								<div className="flex flex-col gap-1.5">
									<p className="text-micro text-text-tertiary">{progressLabel(todoItems)}</p>
									<ul className="flex flex-col gap-1.5">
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
							badge={subagents.running > 0 ? <span className="shrink-0 rounded-full bg-warning/15 px-1.5 py-0.5 text-micro leading-none text-warning">{t("sessionStatus.subagentsRunning", { count: subagents.running })}</span> : subagents.total > 0 ? <OverviewCountBadge>{subagents.total}</OverviewCountBadge> : undefined}
						>
							{subagentPreview.length > 0 ? (
								<ul className="flex flex-col gap-1.5">
									{subagentPreview.map((entry) => (
										<li key={entry.id} className="flex min-w-0 items-center gap-2 px-0.5 text-control text-text-secondary">
											<span className={cn("size-1.5 shrink-0 rounded-full", overviewStatusDotClass(entry.status))} aria-hidden="true" />
											<span className="min-w-0 flex-1 truncate" title={entry.label}>
												{entry.label}
											</span>
											<span className="shrink-0 text-micro text-text-tertiary">{t(overviewStatusLabelKey(entry.status))}</span>
										</li>
									))}
								</ul>
							) : (
								<p className="text-micro text-text-tertiary">{subagents.loading ? t("sessionSubagents.loading") : runtime ? t("sessionSubagents.empty") : t("sessionOverview.subagentsWait")}</p>
							)}
						</OverviewSection>

						<OverviewSection icon={<Radar size={14} />} title={t("sessionOverview.background")} badge={toolActivity.total > 0 ? <OverviewCountBadge>{toolActivity.total}</OverviewCountBadge> : undefined}>
							{toolActivity.rows.length > 0 ? (
								<div className="flex flex-col gap-1.5">
									<ul className="flex flex-col gap-1.5">
										{toolActivity.rows.map((activity) => {
											const kindLabel = activity.kind === "background-command" ? t("sessionOverview.backgroundCommand") : activity.kind === "team-task" ? t("sessionOverview.teamTask") : activity.toolName;
											return (
												<li key={`${activity.kind}:${activity.id}`} className="flex min-w-0 items-start gap-2 rounded-lg border border-border-subtle/60 bg-bg-muted/25 px-2 py-1.5">
													<span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border border-border-subtle/60 bg-bg-panel text-text-secondary" aria-hidden="true">
														{activity.kind === "background-command" ? <Terminal size={13} /> : activity.kind === "team-task" ? <Network size={13} /> : overviewToolIcon(activity.toolName)}
													</span>
													<div className="min-w-0 flex-1">
														<p className={cn("truncate text-micro text-foreground", activity.kind === "background-command" && "font-mono")} title={activity.title}>
															{activity.title}
														</p>
														<div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-micro text-text-tertiary">
															<span className="shrink-0 font-medium text-text-secondary">{kindLabel}</span>
															<span className="inline-flex shrink-0 items-center gap-1 text-warning">
																<span className={cn("size-1.5 rounded-full", overviewStatusDotClass("running"))} aria-hidden="true" />
																{t(overviewStatusLabelKey("running"))}
															</span>
															{activity.jobId && (
																<span className="min-w-0 truncate font-mono" title={activity.jobId}>
																	{t("sessionOverview.jobId", { id: activity.jobId })}
																</span>
															)}
															{activity.detail && activity.detail !== "in_progress" && (
																<span className="min-w-0 truncate" title={activity.detail}>
																	{activity.detail}
																</span>
															)}
															{typeof activity.startedAt === "number" && activity.startedAt > 0 && (
																<span className="ml-auto shrink-0 tabular-nums">
																	<LiveDuration startedAt={activity.startedAt} isStreaming />
																</span>
															)}
														</div>
													</div>
												</li>
											);
										})}
									</ul>
									{toolActivity.total > toolActivity.rows.length && <p className="text-micro text-text-tertiary">{t("sessionOverview.moreCount", { count: toolActivity.total - toolActivity.rows.length })}</p>}
								</div>
							) : (
								<p className="text-micro text-text-tertiary">{t("sessionOverview.emptyBackground")}</p>
							)}
						</OverviewSection>
					</div>
				</div>
			)}
		</div>
	);
}
