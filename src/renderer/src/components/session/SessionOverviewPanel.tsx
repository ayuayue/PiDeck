import { useMemo, useState, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { Bot, ChevronDown, ChevronUp, CircleGauge, Copy, Cpu, ExternalLink, FileText, FolderOpen, Gauge, GitBranch, ListChecks, Network, Radar, Search, SquarePen, Terminal, Wrench } from "lucide-react";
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
import { collectOverviewToolActivities, isOverviewActiveStatus, overviewContextTone, overviewStatusDotClass, overviewStatusLabelKey, resolveOverviewSessionFile, todoProgressBadge } from "./sessionOverviewModel";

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

/** 检验器分组：非空态展示标题行 + 内容区；空态自动折叠为单行安静键值条，消除多张空卡片堆叠的视觉噪音。 */
function InspectorSection(props: { icon: ReactNode; title: string; badge?: ReactNode; emptyText?: string; children?: ReactNode }) {
	if (props.emptyText !== undefined) {
		return (
			<section className="flex min-w-0 items-center gap-2 py-2">
				<span className="shrink-0 text-text-faint" aria-hidden="true">
					{props.icon}
				</span>
				<h3 className="shrink-0 text-micro font-medium text-text-tertiary">{props.title}</h3>
				<p className="min-w-0 flex-1 truncate text-right text-micro text-text-faint" title={props.emptyText}>
					{props.emptyText}
				</p>
			</section>
		);
	}
	return (
		<section className="min-w-0 py-3">
			<div className="flex min-w-0 items-center gap-2">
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

function OverviewCountBadge(props: { children: ReactNode; tone?: "neutral" | "success" }) {
	return <span className={cn("shrink-0 rounded-md px-1.5 py-0.5 text-micro font-medium leading-none tabular-nums", props.tone === "success" ? "bg-success-soft text-success-strong" : "bg-surface-ink text-text-secondary")}>{props.children}</span>;
}

/** 形状区分状态（避免仅靠颜色）：等待=空心环、活跃=方点、异常=菱形、空闲/完成=圆点。 */
function overviewStatusDotShapeClass(status?: string): string {
	if (status === "waiting") return "rounded-full border-[1.5px] border-warning bg-warning/15";
	if (status && isOverviewActiveStatus(status)) return "rounded-[1px]";
	if (status === "error" || status === "stopped" || status === "aborted") return "rotate-45 rounded-[1px]";
	return "rounded-full";
}

type OverviewExpandableGroup = "todo" | "subagents" | "background";

function OverviewMoreButton(props: { remaining: number; expanded: boolean; onClick: () => void }) {
	return (
		<button type="button" className="mt-1 inline-flex min-w-0 items-center gap-1 self-start rounded-md px-1.5 py-0.5 text-micro font-medium text-text-tertiary transition-colors hover:bg-surface-ink-subtle hover:text-text-primary" onClick={props.onClick}>
			{props.expanded ? <ChevronUp size={11} aria-hidden="true" /> : <ChevronDown size={11} aria-hidden="true" />}
			<span>{props.expanded ? t("sessionOverview.collapse") : t("sessionOverview.moreCount", { count: props.remaining })}</span>
		</button>
	);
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

/** 子代理状态标签轻语义配色：运行中琥珀、完成绿、异常红、其余中性。 */
function subagentStatusPillClass(status: string): string {
	if (isOverviewActiveStatus(status)) return "bg-warning/12 text-warning";
	if (status === "completed") return "bg-success-soft text-success-strong";
	if (status === "error" || status === "stopped" || status === "aborted") return "bg-danger-soft text-danger";
	return "bg-surface-ink-subtle text-text-tertiary";
}

/** 双行路径块：标签与快捷操作占顶栏，路径独占整行宽度，窄抽屉下也能看清目录与文件名。 */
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
		<div className="group flex min-w-0 w-full flex-col gap-1 rounded-lg bg-surface-ink-subtle/80 px-3 py-2 transition-colors hover:bg-surface-ink">
			<div className="flex min-w-0 items-center justify-between gap-1">
				<span className="min-w-0 truncate text-micro text-text-tertiary">{props.label}</span>
				<div className="flex shrink-0 items-center gap-1">
					<Button type="button" variant="ghost" size="icon-xs" className="size-5 shrink-0 rounded text-text-tertiary hover:bg-bg-hover hover:text-text-primary" title={t("common.copy")} aria-label={`${t("common.copy")} ${props.label}`} onClick={() => void copy()}>
						<Copy size={11} aria-hidden="true" />
					</Button>
					<Button type="button" variant="ghost" size="icon-xs" className="size-5 shrink-0 rounded text-text-tertiary hover:bg-bg-hover hover:text-text-primary" title={props.openLabel ?? t("sessionOverview.openDir")} aria-label={`${props.openLabel ?? t("sessionOverview.openDir")} ${props.label}`} onClick={open}>
						<ExternalLink size={11} aria-hidden="true" />
					</Button>
				</div>
			</div>
			<span className="block min-w-0 w-full truncate font-mono text-micro leading-4 text-text-secondary select-all" title={props.path}>
				{props.path}
			</span>
		</div>
	);
}

/**
 * 右侧抽屉首个 tab「概要」：以检验器（Inspector）层级组织当前会话的实时态势与工作区定位。
 *
 * 布局原则：
 * - 顶部直出会话身份（标题 + 运行指示灯 + 后端标 + 模型/分支元信息），去掉与抽屉 tab 重复的假大标题栏；
 * - 上下文占用作为唯一抬升指标卡置顶，建立清晰视觉主次，其余分组走无框细分割线；
 * - 实时动态分组（待办 / 子代理 / 后台任务）置前且空态自动压成单行，静态工作区路径收底并给路径留足整行宽度；
 * - 后台任务只列本会话的运行中工具、后台命令与进行中团队任务，只展命令文本、不宣称运行状态，也不混入其它会话。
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
	// 展开态按 sessionId 区分，切会话不继承展开状态；用 key 字符串记账，不额外起 effect。
	const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
	const isExpanded = (group: OverviewExpandableGroup) => expandedKeys.has(`${sessionId ?? ""}:${group}`);
	const toggleGroup = (group: OverviewExpandableGroup) => {
		const key = `${sessionId ?? ""}:${group}`;
		setExpandedKeys((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	};
	const todoExpanded = isExpanded("todo");
	const subagentsExpanded = isExpanded("subagents");
	const backgroundExpanded = isExpanded("background");
	const toolActivity = useMemo(
		() =>
			collectOverviewToolActivities({
				messages,
				live: Boolean(runtime),
				teamTasks,
				limit: backgroundExpanded ? Number.MAX_SAFE_INTEGER : TOOL_ACTIVITY_PREVIEW_LIMIT,
			}),
		[messages, runtime, teamTasks, backgroundExpanded],
	);
	const sessionFile = resolveOverviewSessionFile(record, runtime);
	const subagentRows = useMemo(() => {
		const rows = subagents.isDsh ? subagents.dshEntries.map((entry) => ({ id: entry.id, label: entry.label || entry.id, status: entry.activity === "running" ? "running" : "inactive" })) : subagents.entries.map((entry) => ({ id: entry.id, label: entry.description || entry.type, status: entry.status }));
		return rows.sort((a, b) => Number(isOverviewActiveStatus(b.status)) - Number(isOverviewActiveStatus(a.status)));
	}, [subagents]);
	const subagentPreview = subagentsExpanded ? subagentRows : subagentRows.slice(0, SUBAGENT_PREVIEW_LIMIT);
	const contextTone = occupancy ? overviewContextTone(occupancy.percent) : "normal";
	const contextBarClass = contextTone === "danger" ? "bg-danger" : contextTone === "warning" ? "bg-warning" : "bg-primary";
	const contextPercentClass = contextTone === "danger" ? "text-danger" : contextTone === "warning" ? "text-warning" : "text-foreground";
	const todoCompletedCount = useMemo(() => todoItems.filter((item) => item.status === "completed").length, [todoItems]);
	const todoAllCompleted = todoItems.length > 0 && todoCompletedCount === todoItems.length;
	const todoPercent = todoItems.length > 0 ? Math.round((todoCompletedCount / todoItems.length) * 100) : 0;
	const sessionTitle = record?.title ?? t("sessionOverview.title");
	const modelName = runtime?.state?.modelName;
	const visibleBranch = props.gitBranch && props.enableGit ? props.gitBranch : undefined;
	const hasHeaderMeta = Boolean(modelName || visibleBranch || props.activeProject?.name);
	const runtimeActive = isOverviewActiveStatus(runtime?.status);
	const runtimeStatusLabel = runtime?.status === "error" ? t("app.statusError") : runtimeActive ? t("app.statusRunning") : runtime?.status ? t("app.statusIdle") : undefined;

	return (
		<div data-testid="session-overview-panel" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-bg-page-raised">
			{!sessionId ? (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
					<span className="grid size-10 place-items-center rounded-xl border border-border-subtle/80 bg-bg-panel text-text-tertiary shadow-xs" aria-hidden="true">
						<CircleGauge size={17} />
					</span>
					<div className="flex flex-col gap-1">
						<p className="text-control font-medium text-foreground">{t("sessionOverview.title")}</p>
						<p className="max-w-[200px] text-micro leading-4 text-text-tertiary">{t("sessionOverview.noSession")}</p>
					</div>
				</div>
			) : (
				<>
					<header className="shrink-0 border-b border-border-subtle/70 px-3 py-2">
						<div className="flex min-w-0 items-center gap-2">
							{runtime && <span role="img" aria-label={runtimeStatusLabel} title={runtimeStatusLabel} className={cn("size-1.5 shrink-0", runtimeActive ? "bg-warning animate-pulse" : runtime.status === "error" ? "bg-danger" : "bg-success/80", overviewStatusDotShapeClass(runtime.status))} />}
							<h2 className="min-w-0 flex-1 truncate text-control font-semibold leading-5 text-foreground" title={sessionTitle}>
								{sessionTitle}
							</h2>
							{record && <SessionBackendMark backend={record.backend} className="h-3.5 shrink-0 opacity-85" />}
						</div>
						{hasHeaderMeta && (
							<div className="mt-2 flex min-w-0 items-center gap-2">
								{modelName && (
									<span className="inline-flex min-w-0 max-w-[62%] items-center gap-1 rounded-md bg-surface-ink-subtle px-1.5 py-0.5 text-micro leading-4 text-text-secondary" title={modelName}>
										<Cpu size={10} className="shrink-0 text-text-tertiary" aria-hidden="true" />
										<span className="block min-w-0 truncate">{modelName}</span>
									</span>
								)}
								{visibleBranch && (
									<span className="inline-flex min-w-0 max-w-[45%] items-center gap-1 rounded-md bg-surface-ink-subtle px-1.5 py-0.5 text-micro leading-4 text-text-secondary" title={visibleBranch}>
										<GitBranch size={10} className="shrink-0 text-text-tertiary" aria-hidden="true" />
										<span className="block min-w-0 truncate">{visibleBranch}</span>
									</span>
								)}
								{!modelName && !visibleBranch && props.activeProject?.name && (
									<span className="inline-flex min-w-0 items-center gap-1 text-micro leading-4 text-text-tertiary" title={props.activeProject.name}>
										<FolderOpen size={10} className="shrink-0" aria-hidden="true" />
										<span className="block min-w-0 truncate">{props.activeProject.name}</span>
									</span>
								)}
							</div>
						)}
					</header>

					{/* scroll-ok: bounded —— 默认预览有硬上限（待办 4 / 子代理 3 / 后台任务 6）；
					   展开全部由用户显式触发，条目数受单会话数据约束。关掉滚动锚定并锁死横向溢出。 */}
					<div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]">
						{/* 上下文占用：唯一抬升指标卡，作为全页视觉锚点 */}
						<section className="mx-3 mt-3 min-w-0 rounded-xl border border-border-subtle/80 bg-bg-panel p-3">
							<div className="flex min-w-0 items-center justify-between gap-2">
								<div className="flex min-w-0 items-center gap-2">
									<Gauge size={12} className="shrink-0 text-text-tertiary" aria-hidden="true" />
									<h3 className="min-w-0 truncate text-micro font-medium text-text-secondary">{t("sessionOverview.context")}</h3>
								</div>
								{occupancy?.usedTokens != null && occupancy.contextWindow != null ? (
									<span className="shrink-0 font-mono text-micro tabular-nums text-text-tertiary">{t("sessionContext.figures", { used: formatTokens(occupancy.usedTokens), window: formatTokens(occupancy.contextWindow) })}</span>
								) : loadedMessages > 0 ? (
									<span className="shrink-0 text-micro tabular-nums text-text-tertiary">{t("sessionOverview.messagesLoaded", { count: loadedMessages })}</span>
								) : null}
							</div>

							{occupancy ? (
								<>
									<div className="mt-2 flex min-w-0 items-baseline justify-between gap-2">
										<span className={cn("text-heading font-semibold leading-none tracking-tight tabular-nums", contextPercentClass)}>{formatPercent(occupancy.percent)}%</span>
										{loadedMessages > 0 && <span className="min-w-0 truncate text-micro tabular-nums text-text-tertiary">{t("sessionOverview.messagesLoaded", { count: loadedMessages })}</span>}
									</div>
									<div role="progressbar" aria-label={t("sessionContext.used", { percent: formatPercent(occupancy.percent) })} aria-valuenow={Math.round(occupancy.percent)} aria-valuemin={0} aria-valuemax={100} className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-bg-muted/80">
										<div className={cn("h-full rounded-full transition-[width] duration-slow ease-out", contextBarClass)} style={{ width: `${Math.min(100, Math.max(0, occupancy.percent))}%` }} />
									</div>
								</>
							) : (
								<>
									<div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-bg-muted/60" aria-hidden="true" />
									<p className="mt-2 truncate text-micro text-text-tertiary">{runtime ? t("sessionContext.unavailable") : t("sessionOverview.contextWait")}</p>
								</>
							)}
						</section>

						{/* 其余四组采用细分割线检验器布局：实时态势优先，目录参考置底 */}
						<div className="mt-2 flex min-w-0 flex-col divide-y divide-border-subtle/60 px-3 pb-4">
							<InspectorSection
								icon={<ListChecks size={12} />}
								title={t("sessionOverview.todo")}
								badge={todoItems.length > 0 ? <OverviewCountBadge tone={todoAllCompleted ? "success" : "neutral"}>{todoProgressBadge(todoItems)}</OverviewCountBadge> : undefined}
								emptyText={todoItems.length === 0 ? t("sessionTodo.empty") : undefined}
							>
								<div className="flex min-w-0 flex-col gap-2">
									<div className="flex min-w-0 items-center gap-2">
										<div className="h-[3px] min-w-0 flex-1 overflow-hidden rounded-full bg-bg-muted/80" aria-hidden="true">
											<div className="h-full rounded-full bg-success transition-[width] duration-slow ease-out" style={{ width: `${todoPercent}%` }} />
										</div>
										<p className="shrink-0 truncate text-micro text-text-tertiary">{progressLabel(todoItems)}</p>
									</div>
									<ul className="flex min-w-0 flex-col gap-1">
										{(todoExpanded ? todoItems : todoItems.slice(0, TODO_PREVIEW_LIMIT)).map((item) => (
											<TodoItemRow key={item.id} item={item} />
										))}
									</ul>
									{todoItems.length > TODO_PREVIEW_LIMIT && <OverviewMoreButton remaining={todoItems.length - TODO_PREVIEW_LIMIT} expanded={todoExpanded} onClick={() => toggleGroup("todo")} />}
								</div>
							</InspectorSection>

							<InspectorSection
								icon={<Bot size={12} />}
								title={t("sessionOverview.subagents")}
								badge={
									subagents.running > 0 ? (
										<span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-warning/15 px-1.5 py-0.5 text-micro font-medium leading-none text-warning">
											<span className="size-1.5 rounded-full bg-warning animate-pulse" aria-hidden="true" />
											<span>{t("sessionStatus.subagentsRunning", { count: subagents.running })}</span>
										</span>
									) : subagents.total > 0 ? (
										<OverviewCountBadge>{subagents.total}</OverviewCountBadge>
									) : undefined
								}
								emptyText={subagentPreview.length === 0 ? (runtime ? t("sessionSubagents.empty") : t("sessionOverview.subagentsWait")) : undefined}
							>
								<div className="flex min-w-0 flex-col gap-1">
									<ul className="flex min-w-0 flex-col gap-1">
										{subagentPreview.map((entry) => (
											<li key={entry.id} className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 transition-colors hover:bg-surface-ink-subtle">
												<span className={cn("size-1.5 shrink-0", overviewStatusDotClass(entry.status), overviewStatusDotShapeClass(entry.status))} aria-hidden="true" />
												<span className="block min-w-0 flex-1 truncate text-caption text-foreground/90" title={entry.label}>
													{entry.label}
												</span>
												<span className={cn("shrink-0 rounded-md px-1.5 py-0.5 text-micro leading-none", subagentStatusPillClass(entry.status))}>{t(overviewStatusLabelKey(entry.status))}</span>
											</li>
										))}
									</ul>
									{subagentRows.length > SUBAGENT_PREVIEW_LIMIT && <OverviewMoreButton remaining={subagentRows.length - SUBAGENT_PREVIEW_LIMIT} expanded={subagentsExpanded} onClick={() => toggleGroup("subagents")} />}
								</div>
							</InspectorSection>

							<InspectorSection icon={<Radar size={12} />} title={t("sessionOverview.background")} badge={toolActivity.total > 0 ? <OverviewCountBadge>{toolActivity.total}</OverviewCountBadge> : undefined} emptyText={toolActivity.rows.length === 0 ? t("sessionOverview.emptyBackground") : undefined}>
								<div className="flex min-w-0 flex-col gap-1">
									<ul className="flex min-w-0 flex-col gap-1">
										{toolActivity.rows.map((activity) => (
											<li key={`${activity.kind}:${activity.id}`} className="flex min-w-0 items-center gap-2 rounded-lg border border-border-subtle/60 bg-surface-ink-subtle/75 px-2 py-2">
												<span className="shrink-0 text-text-tertiary" aria-hidden="true">
													{activity.kind === "background-command" ? <Terminal size={12} /> : activity.kind === "team-task" ? <Network size={12} /> : overviewToolIcon(activity.toolName)}
												</span>
												<span className={cn("block min-w-0 flex-1 truncate text-micro text-foreground/90", activity.kind === "background-command" && "font-mono")} title={activity.title}>
													{activity.title}
												</span>
											</li>
										))}
									</ul>
									{toolActivity.total > TOOL_ACTIVITY_PREVIEW_LIMIT && <OverviewMoreButton remaining={toolActivity.total - TOOL_ACTIVITY_PREVIEW_LIMIT} expanded={backgroundExpanded} onClick={() => toggleGroup("background")} />}
								</div>
							</InspectorSection>

							<InspectorSection
								icon={<FolderOpen size={12} />}
								title={t("sessionOverview.directory")}
								badge={
									props.activeProject?.name ? (
										<span className="min-w-0 max-w-[60%] truncate text-micro font-medium text-text-secondary" title={props.activeProject.name}>
											{props.activeProject.name}
										</span>
									) : undefined
								}
							>
								<div className="flex min-w-0 flex-col gap-2">
									{props.activeProject?.path && <PathRow label={t("sessionOverview.projectDir")} path={props.activeProject.path} showToast={props.showToast} />}
									{sessionFile ? <PathRow label={t("sessionOverview.sessionDir")} path={sessionFile} openLabel={t("common.open")} showToast={props.showToast} /> : <p className="rounded-lg bg-surface-ink-subtle/50 px-3 py-2 text-micro text-text-tertiary">{t("sessionOverview.sessionDirUnavailable")}</p>}
								</div>
							</InspectorSection>
						</div>
					</div>
				</>
			)}
		</div>
	);
}
