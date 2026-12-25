import { useEffect, useMemo, useState, type ReactNode } from "react";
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
import { useSessionPaneActive } from "./sessionPaneActive";
import { collectOverviewToolActivities, isOverviewActiveStatus, overviewContextTone, overviewStatusDotClass, overviewStatusLabelKey, resolveOverviewSessionFile, todoProgressBadge, type OverviewToolActivity } from "./sessionOverviewModel";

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
		<section className="min-w-0 max-w-full rounded-lg border border-border-subtle bg-bg-panel px-2.5 py-2">
			<div className="flex min-w-0 items-center gap-1.5 border-b border-border-subtle/70 pb-1.5">
				<span className="shrink-0 text-text-tertiary" aria-hidden="true">
					{props.icon}
				</span>
				<h3 className="min-w-0 flex-1 truncate text-micro font-medium text-text-secondary">{props.title}</h3>
				{props.badge}
			</div>
			<div className="mt-2 min-w-0">{props.children}</div>
		</section>
	);
}

function OverviewCountBadge(props: { children: ReactNode }) {
	return <span className="shrink-0 rounded-full bg-bg-muted px-1.5 py-0.5 text-micro leading-none tabular-nums text-text-tertiary">{props.children}</span>;
}

function overviewToolIcon(toolName: string): ReactNode {
	const key = toolName.toLowerCase();
	if (key.includes("bash") || key.includes("shell") || key.includes("terminal") || key.includes("powershell")) return <Terminal size={12} />;
	if (key.includes("read") || key.includes("view")) return <FileText size={12} />;
	if (key.includes("write") || key.includes("edit") || key.includes("patch")) return <SquarePen size={12} />;
	if (key.includes("grep") || key.includes("search")) return <Search size={12} />;
	if (key.includes("task") || key.includes("agent") || key.includes("subagent")) return <Network size={12} />;
	return <Wrench size={12} />;
}

/** 概览是摘要，不需要 100ms 秒表；1s 粒度且 inactive 栏不跑定时器，避免布局频繁抖动。 */
function OverviewElapsed(props: { startedAt: number }) {
	const [now, setNow] = useState(() => Date.now());
	const active = useSessionPaneActive();
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [active]);
	const seconds = Math.max(0, Math.floor((now - props.startedAt) / 1000));
	return <>{seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60}s`}</>;
}

/** 命令本身已作主标题时不再重复展示同一句 description。 */
function hasDistinctDetail(activity: OverviewToolActivity): boolean {
	if (!activity.detail || activity.detail === "in_progress") return false;
	const title = activity.title.toLowerCase();
	const detail = activity.detail.toLowerCase();
	return detail !== title && !title.includes(detail) && !detail.includes(title);
}

function PathRow(props: { label: string; path: string; openLabel?: string; showToast?: (message: string, duration?: number) => void }) {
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
		<div className="flex min-w-0 w-full items-center gap-1 rounded-md bg-bg-muted/60 px-1.5 py-1">
			<span className="shrink-0 text-micro text-text-tertiary">{props.label}</span>
			<span className="block min-w-0 flex-1 truncate font-mono text-micro text-text-secondary" title={props.path}>
				{props.path}
			</span>
			<Button type="button" variant="ghost" size="icon-xs" className="size-5 shrink-0 rounded text-text-tertiary hover:text-text-primary" title={t("common.copy")} aria-label={`${t("common.copy")} ${props.label}`} onClick={() => void copy()}>
				<Copy size={11} aria-hidden="true" />
			</Button>
			<Button type="button" variant="ghost" size="icon-xs" className="size-5 shrink-0 rounded text-text-tertiary hover:text-text-primary" title={props.openLabel ?? t("sessionOverview.openDir")} aria-label={`${props.openLabel ?? t("sessionOverview.openDir")} ${props.label}`} onClick={open}>
				<ExternalLink size={11} aria-hidden="true" />
			</Button>
		</div>
	);
}

/**
 * 右侧抽屉首个 tab「概要」：把分散在目录 / 上下文 / 待办 / 子代理 / 后台任务里的
 * 关键信息收在一屏。顶部只保留紧凑身份栏，内容按分组限宽展示，避免长命令撑破抽屉；
 * 后台任务行高固定、耗时按秒更新，不触发滚动锚定抖动。启动后随 runtime 与消息缓存自动刷新。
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
	const sessionFile = resolveOverviewSessionFile(record, runtime);
	const subagentPreview = useMemo(() => {
		const rows = subagents.isDsh ? subagents.dshEntries.map((entry) => ({ id: entry.id, label: entry.label || entry.id, status: entry.activity === "running" ? "running" : "inactive" })) : subagents.entries.map((entry) => ({ id: entry.id, label: entry.description || entry.type, status: entry.status }));
		return rows.sort((a, b) => Number(isOverviewActiveStatus(b.status)) - Number(isOverviewActiveStatus(a.status))).slice(0, SUBAGENT_PREVIEW_LIMIT);
	}, [subagents]);
	const contextTone = occupancy ? overviewContextTone(occupancy.percent) : "normal";
	const contextBarClass = contextTone === "danger" ? "bg-danger" : contextTone === "warning" ? "bg-warning" : "bg-primary";
	const sessionTitle = record?.title ?? t("sessionOverview.title");
	const modelName = runtime?.state?.modelName;

	return (
		<div data-testid="session-overview-panel" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
			<header className="shrink-0 border-b border-border-subtle bg-bg-page px-3 py-2">
				<div className="flex min-w-0 items-center gap-2">
					<LayoutDashboard size={13} className="shrink-0 text-text-tertiary" aria-hidden="true" />
					<span className="shrink-0 text-micro font-medium tracking-wide text-text-tertiary uppercase">{t("sessionOverview.eyebrow")}</span>
					<span className="h-3 w-px shrink-0 bg-border-subtle" aria-hidden="true" />
					<h2 className="min-w-0 flex-1 truncate text-control font-semibold text-foreground">{t("sessionOverview.title")}</h2>
					{record && <SessionBackendMark backend={record.backend} className="h-3.5 shrink-0" />}
				</div>
				<p className="mt-0.5 truncate text-micro text-text-tertiary" title={t("sessionOverview.subtitle")}>
					{t("sessionOverview.subtitle")}
				</p>
			</header>

			{!sessionId ? (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
					<span className="grid size-9 place-items-center rounded-full bg-bg-muted text-text-tertiary" aria-hidden="true">
						<LayoutDashboard size={16} />
					</span>
					<p className="text-control text-text-tertiary">{t("sessionOverview.noSession")}</p>
				</div>
			) : (
				/* scroll-ok: bounded —— 每个分组有硬上限（待办 4 / 子代理 3 / 后台任务 6），不随数据无限增长；
				   关掉滚动锚定并锁死横向溢出，避免实时耗时/后台任务增删引发视口抽搐。 */
				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]">
					<div className="flex min-w-0 flex-col gap-2 p-2.5">
						{(record || modelName) && (
							<div className="flex min-w-0 items-center gap-1.5 rounded-lg border border-border-subtle bg-bg-panel px-2 py-1.5">
								<MessageSquareText size={12} className="shrink-0 text-text-tertiary" aria-hidden="true" />
								<span className="block min-w-0 flex-1 truncate text-control font-medium text-foreground" title={sessionTitle}>
									{sessionTitle}
								</span>
								{modelName && (
									<span className="inline-flex max-w-[45%] shrink-0 items-center gap-1 rounded bg-bg-muted px-1.5 py-0.5 text-micro text-text-tertiary" title={modelName}>
										<Cpu size={10} aria-hidden="true" />
										<span className="block min-w-0 truncate">{modelName}</span>
									</span>
								)}
							</div>
						)}

						<OverviewSection
							icon={<FolderOpen size={12} />}
							title={t("sessionOverview.directory")}
							badge={
								props.gitBranch && props.enableGit ? (
									<span className="inline-flex max-w-[110px] shrink-0 items-center gap-1 rounded-full bg-bg-muted px-1.5 py-0.5 text-micro text-text-secondary" title={props.gitBranch}>
										<GitBranch size={10} aria-hidden="true" />
										<span className="block min-w-0 truncate">{props.gitBranch}</span>
									</span>
								) : undefined
							}
						>
							<div className="flex min-w-0 flex-col gap-1">
								<p className="min-w-0 truncate px-0.5 text-control font-medium text-foreground" title={props.activeProject?.name}>
									{props.activeProject?.name ?? "—"}
								</p>
								{props.activeProject?.path && <PathRow label={t("sessionOverview.projectDir")} path={props.activeProject.path} showToast={props.showToast} />}
								{sessionFile ? <PathRow label={t("sessionOverview.sessionDir")} path={sessionFile} openLabel={t("common.open")} showToast={props.showToast} /> : <p className="px-0.5 text-micro text-text-tertiary">{t("sessionOverview.sessionDirUnavailable")}</p>}
							</div>
						</OverviewSection>

						<OverviewSection icon={<Gauge size={12} />} title={t("sessionOverview.context")}>
							{occupancy ? (
								<div className="flex min-w-0 flex-col gap-1.5">
									<div className="flex min-w-0 items-center justify-between gap-2 text-micro text-text-tertiary">
										<span className="min-w-0 truncate">{t("sessionContext.used", { percent: formatPercent(occupancy.percent) })}</span>
										{occupancy.usedTokens != null && occupancy.contextWindow != null ? <span className="shrink-0 tabular-nums">{t("sessionContext.figures", { used: formatTokens(occupancy.usedTokens), window: formatTokens(occupancy.contextWindow) })}</span> : null}
									</div>
									<div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-muted">
										<div className={cn("h-full rounded-full", contextBarClass)} style={{ width: `${Math.min(100, Math.max(0, occupancy.percent))}%` }} />
									</div>
								</div>
							) : (
								<div className="flex min-w-0 flex-col gap-1 text-micro text-text-tertiary">
									<span className="truncate">{runtime ? t("sessionContext.unavailable") : t("sessionOverview.contextWait")}</span>
									{loadedMessages > 0 && (
										<span className="inline-flex min-w-0 items-center gap-1">
											<FileText size={11} aria-hidden="true" />
											{t("sessionOverview.messagesLoaded", { count: loadedMessages })}
										</span>
									)}
								</div>
							)}
						</OverviewSection>

						<OverviewSection icon={<ListChecks size={12} />} title={t("sessionOverview.todo")} badge={todoItems.length > 0 ? <OverviewCountBadge>{todoProgressBadge(todoItems)}</OverviewCountBadge> : undefined}>
							{todoItems.length > 0 ? (
								<div className="flex min-w-0 flex-col gap-1">
									<p className="truncate text-micro text-text-tertiary">{progressLabel(todoItems)}</p>
									<ul className="flex min-w-0 flex-col gap-1">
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
							icon={<Bot size={12} />}
							title={t("sessionOverview.subagents")}
							badge={subagents.running > 0 ? <span className="shrink-0 rounded-full bg-warning/15 px-1.5 py-0.5 text-micro leading-none text-warning">{t("sessionStatus.subagentsRunning", { count: subagents.running })}</span> : subagents.total > 0 ? <OverviewCountBadge>{subagents.total}</OverviewCountBadge> : undefined}
						>
							{subagentPreview.length > 0 ? (
								<ul className="flex min-w-0 flex-col gap-1">
									{subagentPreview.map((entry) => (
										<li key={entry.id} className="flex min-w-0 items-center gap-1.5 px-0.5 text-control text-text-secondary">
											<span className={cn("size-1.5 shrink-0 rounded-full", overviewStatusDotClass(entry.status))} aria-hidden="true" />
											<span className="block min-w-0 flex-1 truncate" title={entry.label}>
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

						<OverviewSection icon={<Radar size={12} />} title={t("sessionOverview.background")} badge={toolActivity.total > 0 ? <OverviewCountBadge>{toolActivity.total}</OverviewCountBadge> : undefined}>
							{toolActivity.rows.length > 0 ? (
								<div className="flex min-w-0 flex-col gap-1">
									<ul className="flex min-w-0 flex-col gap-1">
										{toolActivity.rows.map((activity) => {
											const kindLabel = activity.kind === "background-command" ? t("sessionOverview.backgroundCommand") : activity.kind === "team-task" ? t("sessionOverview.teamTask") : activity.toolName;
											const detailVisible = hasDistinctDetail(activity) && !activity.jobId;
											return (
												<li key={`${activity.kind}:${activity.id}`} className="min-w-0 rounded-md bg-bg-muted/60 px-2 py-1.5">
													<div className="flex min-w-0 items-center gap-1.5">
														<span className="shrink-0 text-text-tertiary" aria-hidden="true">
															{activity.kind === "background-command" ? <Terminal size={12} /> : activity.kind === "team-task" ? <Network size={12} /> : overviewToolIcon(activity.toolName)}
														</span>
														<span className={cn("block min-w-0 flex-1 truncate text-micro text-foreground", activity.kind === "background-command" && "font-mono")} title={activity.title}>
															{activity.title}
														</span>
														{typeof activity.startedAt === "number" && activity.startedAt > 0 && (
															<span className="w-10 shrink-0 text-right text-micro tabular-nums text-text-tertiary">
																<OverviewElapsed startedAt={activity.startedAt} />
															</span>
														)}
													</div>
													<div className="mt-0.5 flex min-w-0 items-center gap-1 whitespace-nowrap text-micro text-text-tertiary">
														<span className={cn("size-1.5 shrink-0 rounded-full", overviewStatusDotClass("running"))} aria-hidden="true" />
														<span className="shrink-0 text-warning">{t(overviewStatusLabelKey("running"))}</span>
														<span className="shrink-0 opacity-60" aria-hidden="true">
															·
														</span>
														<span className="block min-w-0 flex-1 truncate" title={kindLabel}>
															{kindLabel}
														</span>
														{activity.jobId && (
															<>
																<span className="shrink-0 opacity-60" aria-hidden="true">
																	·
																</span>
																<span className="block min-w-0 max-w-[40%] truncate font-mono" title={activity.jobId}>
																	{t("sessionOverview.jobId", { id: activity.jobId })}
																</span>
															</>
														)}
														{detailVisible && (
															<>
																<span className="shrink-0 opacity-60" aria-hidden="true">
																	·
																</span>
																<span className="block min-w-0 max-w-[40%] truncate" title={activity.detail}>
																	{activity.detail}
																</span>
															</>
														)}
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
