import { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { CheckCheck, ExternalLink, FileCode, Inbox, Play, StopCircle, Trash2 } from "lucide-react";
import { automationRunsAtom, automationTasksAtom } from "../../atoms/automation-atoms";
import { projectInventoryAtom } from "../../atoms/project-atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { showNotice } from "../../utils/notice";
import { formatFullDateTime } from "../../utils/relativeTime";
import { AsyncEmptyBlock } from "../common/AsyncState";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Checkbox } from "../ui-shadcn/checkbox";
import { ConfirmDialog } from "../ui-shadcn/ConfirmDialog";
import { isAutomationRunTerminal, type AutomationDraftProposal, type AutomationRun } from "../../../../shared/types";
import { formatRunDuration, formatRunTrigger, formatShortRunTime, runBadgeMeta } from "./automationPresentation";
import { AutomationTemplateGallery } from "./AutomationTemplateGallery";

type InboxFilter = "all" | "unread" | "finding" | "failed";

interface AutomationHistoryListProps {
	/** Omit for the global run inbox; a project task page only exposes its own runs. */
	projectId?: string;
	selectedRunId?: string | null;
	onSelectRun?: (runId: string | null) => void;
	onSelectTemplateDraft?: (draft: AutomationDraftProposal) => void;
	/** 点击查看执行会话时的回调 */
	onViewSession?: (projectId: string, sessionId: string) => void;
}

function isRunUnread(run: AutomationRun): boolean {
	return isAutomationRunTerminal(run.status) && run.readAt === undefined && run.status !== "skipped";
}

function isRunFailed(run: AutomationRun): boolean {
	return run.status === "failed" || run.status === "timed-out" || run.status === "budget-exhausted" || run.status === "interrupted";
}

/**
 * 收件箱（Triage）与运行审阅看板：
 * 左侧按「全部 / 待审阅 / 有发现 / 失败」筛选，右侧展示 AI 结论摘要、指标与快捷动作（继续追问 / 再跑一次 / 中止）。
 * 删除/清空只作用于已结束记录：queued/starting/running 必须留在看板上，否则无法中止。
 */
export function AutomationHistoryList({ projectId, selectedRunId, onSelectRun, onSelectTemplateDraft, onViewSession }: AutomationHistoryListProps) {
	const allRuns = useAtomValue(automationRunsAtom);
	const allTasks = useAtomValue(automationTasksAtom);
	const projects = useAtomValue(projectInventoryAtom);

	const scopedRuns = useMemo(() => (projectId ? allRuns.filter((run) => run.projectId === projectId) : allRuns), [allRuns, projectId]);
	const [filter, setFilter] = useState<InboxFilter>("all");
	const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);
	/** 在「待审阅」筛选下点开某条未读记录后暂留该条目，避免标已读瞬间跳走打断阅读。 */
	const [pinnedRunId, setPinnedRunId] = useState<string | null>(null);
	const detailPanelRef = useRef<HTMLDivElement | null>(null);
	const [abortingRunIds, setAbortingRunIds] = useState<Set<string>>(new Set());
	const [rerunningTaskId, setRerunningTaskId] = useState<string | null>(null);
	const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
	const [confirm, setConfirm] = useState<"delete" | "clear" | null>(null);
	const [busy, setBusy] = useState(false);

	const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
	const taskMap = useMemo(() => new Map(allTasks.map((task) => [task.id, task])), [allTasks]);

	const unreadCount = useMemo(() => scopedRuns.filter(isRunUnread).length, [scopedRuns]);
	const scopedTerminalCount = useMemo(() => scopedRuns.filter((run) => isAutomationRunTerminal(run.status)).length, [scopedRuns]);
	const runs = useMemo(() => {
		if (filter === "unread") return scopedRuns.filter((r) => isRunUnread(r) || r.id === pinnedRunId);
		if (filter === "finding") return scopedRuns.filter((r) => r.status === "succeeded" && r.outcome !== "clean");
		if (filter === "failed") return scopedRuns.filter(isRunFailed);
		return scopedRuns;
	}, [filter, pinnedRunId, scopedRuns]);

	const activeRunId = selectedRunId ?? internalSelectedId;
	const activeRun = useMemo(() => {
		if (activeRunId) {
			const direct = runs.find((r) => r.id === activeRunId) ?? scopedRuns.find((r) => r.id === activeRunId);
			if (direct) return direct;
		}
		return runs[0] ?? null;
	}, [activeRunId, runs, scopedRuns]);

	const terminalRuns = useMemo(() => runs.filter((run) => isAutomationRunTerminal(run.status)), [runs]);
	const terminalIdSet = useMemo(() => new Set(terminalRuns.map((run) => run.id)), [terminalRuns]);

	useEffect(() => {
		setSelectedIds((prev) => {
			const next = new Set([...prev].filter((id) => terminalIdSet.has(id)));
			return next.size === prev.size ? prev : next;
		});
	}, [terminalIdSet]);

	const allSelected = terminalRuns.length > 0 && selectedIds.size === terminalRuns.length;
	const someSelected = selectedIds.size > 0 && !allSelected;

	const selectRun = (run: AutomationRun) => {
		setInternalSelectedId(run.id);
		if (filter === "unread") setPinnedRunId(run.id);
		onSelectRun?.(run.id);
		if (isRunUnread(run)) {
			void desktopApi.automation.markRunsRead({ runIds: [run.id], read: true }).catch(() => undefined);
		}
		if (typeof window !== "undefined" && window.innerWidth < 1024) {
			detailPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
		}
	};

	const handleToggleRead = async (run: AutomationRun) => {
		try {
			await desktopApi.automation.markRunsRead({ runIds: [run.id], read: isRunUnread(run) });
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3000);
		}
	};

	const handleMarkAllRead = async () => {
		try {
			await desktopApi.automation.markRunsRead({ runIds: "all", read: true, ...(projectId ? { projectId } : {}) });
			showNotice(t("automation.inboxAllReadDone"), 2000);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3000);
		}
	};

	const handleAbort = async (run: AutomationRun) => {
		try {
			setAbortingRunIds((prev) => new Set(prev).add(run.id));
			await desktopApi.automation.abortRun(run.id);
			showNotice(t("automation.runAborted"), 2500);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			setAbortingRunIds((prev) => {
				const next = new Set(prev);
				next.delete(run.id);
				return next;
			});
		}
	};

	const handleRerun = async ({ taskId, projectId: runProjectId }: AutomationRun) => {
		if (rerunningTaskId) return;
		setRerunningTaskId(taskId);
		try {
			const created = await desktopApi.automation.runNow(taskId, runProjectId);
			showNotice(t("automation.runStarted"), 2500);
			if (created?.id) {
				setInternalSelectedId(created.id);
				onSelectRun?.(created.id);
			}
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			setRerunningTaskId(null);
		}
	};

	const handleDeleteSelected = async () => {
		const ids = [...selectedIds];
		setConfirm(null);
		if (ids.length === 0) return;
		setBusy(true);
		try {
			const deleted = await desktopApi.automation.deleteRuns(ids);
			setSelectedIds(new Set());
			showNotice(t("automation.historyDeleted", { count: deleted }), 2000);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			setBusy(false);
		}
	};

	const handleClear = async () => {
		setConfirm(null);
		setBusy(true);
		try {
			const deleted = await desktopApi.automation.clearRuns();
			setSelectedIds(new Set());
			showNotice(t("automation.historyCleared", { count: deleted }), 2000);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			setBusy(false);
		}
	};

	const toggleSelectAll = () => {
		if (allSelected) {
			setSelectedIds(new Set());
			return;
		}
		setSelectedIds(new Set(terminalRuns.map((run) => run.id)));
	};

	const toggleRow = (runId: string, checked: boolean) => {
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (checked) next.add(runId);
			else next.delete(runId);
			return next;
		});
	};

	if (scopedRuns.length === 0) {
		return (
			<div className="flex flex-col gap-4">
				<AsyncEmptyBlock className="min-h-48 gap-3 rounded-lg border border-dashed border-border-default bg-surface-ink-subtle py-8" icon={Inbox} title={t("automation.inboxEmptyTitle")} description={t("automation.inboxEmptyDesc")} />
				<AutomationTemplateGallery projectId={projectId} onSelectDraft={onSelectTemplateDraft} />
			</div>
		);
	}

	const filterButtons: Array<{ id: InboxFilter; label: string }> = [
		{ id: "all", label: `${t("automation.inboxFilterAll")} (${scopedRuns.length})` },
		{ id: "unread", label: `${t("automation.inboxFilterUnread")} (${unreadCount})` },
		{ id: "finding", label: t("automation.inboxFilterFinding") },
		{ id: "failed", label: t("automation.inboxFilterFailed") },
	];

	const activeMeta = activeRun ? runBadgeMeta(activeRun) : null;
	const activeTotalTokens = activeRun ? (activeRun.inputTokens || 0) + (activeRun.outputTokens || 0) : 0;
	const activeCanRerun = activeRun ? taskMap.get(activeRun.taskId)?.projectId === activeRun.projectId : false;

	return (
		<div className="flex min-h-0 flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-1">
					{filterButtons.map((btn) => (
						<button
							key={btn.id}
							type="button"
							onClick={() => {
								setPinnedRunId(null);
								setFilter(btn.id);
							}}
							className={cn(
								"h-8 rounded-md border px-3 text-caption transition-[background-color,color,border-color] duration-fast ease-out-quint",
								filter === btn.id ? "border-primary/35 bg-accent-soft font-medium text-foreground" : "border-border-subtle bg-transparent text-text-secondary hover:bg-bg-hover hover:text-foreground",
							)}
						>
							{btn.label}
						</button>
					))}
				</div>

				<div className="flex flex-wrap items-center gap-2">
					{unreadCount > 0 && (
						<Button type="button" variant="ghost" size="sm" className="gap-1" onClick={() => void handleMarkAllRead()}>
							<CheckCheck className="size-3.5" aria-hidden="true" />
							{t("automation.inboxMarkAllRead")}
						</Button>
					)}
					<div className="flex items-center gap-2 border-l border-border-subtle pl-2">
						<Checkbox checked={allSelected ? true : someSelected ? "indeterminate" : false} disabled={terminalRuns.length === 0 || busy} onCheckedChange={toggleSelectAll} aria-label={t("common.selectAll")} />
						<Button variant="outline" size="xs" disabled={selectedIds.size === 0 || busy} onClick={() => setConfirm("delete")}>
							<Trash2 className="mr-1 size-3" aria-hidden="true" />
							{t("common.deleteSelected")}
							{selectedIds.size > 0 ? ` (${selectedIds.size})` : ""}
						</Button>
						{!projectId && (
							<Button variant="ghost" size="xs" disabled={scopedTerminalCount === 0 || busy} onClick={() => setConfirm("clear")}>
								{t("automation.clearHistory")}
							</Button>
						)}
					</div>
				</div>
			</div>

			<div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(280px,1fr)_minmax(340px,1.15fr)]">
				<div className="flex min-w-0 flex-col gap-2">
					{runs.length === 0 ? (
						<div className="rounded-md border border-border-subtle bg-bg-panel px-4 py-10 text-center text-caption text-text-tertiary">{t("automation.inboxFilterEmpty")}</div>
					) : (
						runs.map((run) => {
							const meta = runBadgeMeta(run);
							const unread = isRunUnread(run);
							const isRunning = !isAutomationRunTerminal(run.status);
							const isSelected = activeRun?.id === run.id;
							const projectName = projectMap.get(run.projectId) ?? run.projectId;
							const preview = run.error || run.summary || t("automation.inboxNoSummary");

							return (
								<div key={run.id} className={cn("flex items-start gap-2 rounded-md border p-3 transition-[border-color,background-color] duration-fast ease-out-quint", isSelected ? "border-primary bg-primary/5" : "border-border-subtle bg-bg-panel hover:border-border-default hover:bg-bg-hover/40")}>
									{!isRunning && (
										<div className="pt-1">
											<Checkbox checked={selectedIds.has(run.id)} disabled={busy} onCheckedChange={(checked) => toggleRow(run.id, checked === true)} aria-label={run.taskName} />
										</div>
									)}
									<button type="button" onClick={() => selectRun(run)} className="flex min-w-0 flex-1 flex-col gap-1 text-left">
										<div className="flex items-center justify-between gap-2">
											<div className="flex min-w-0 items-center gap-2">
												<span className={cn("size-2 shrink-0 rounded-full", unread ? "bg-primary" : "border border-border-strong bg-transparent")} aria-hidden="true" />
												<span className="truncate text-control font-semibold text-foreground">{run.taskName}</span>
											</div>
											<Badge variant={meta.variant} size="sm" className={meta.pulse ? "animate-pulse" : undefined}>
												{meta.label}
											</Badge>
										</div>

										<p className="line-clamp-2 text-caption leading-5 text-text-secondary">{preview}</p>

										<div className="flex flex-wrap items-center gap-2 text-micro text-text-tertiary">
											{!projectId && <span>{projectName}</span>}
											{!projectId && <span>·</span>}
											<span>{formatShortRunTime(run.startedAt ?? run.queuedAt)}</span>
											{run.changedFiles != null && run.changedFiles > 0 && (
												<>
													<span>·</span>
													<span className="inline-flex items-center gap-1 text-success">
														<FileCode className="size-3" aria-hidden="true" />
														{t("automation.changedFiles", { count: String(run.changedFiles) })}
													</span>
												</>
											)}
											<span className="ml-auto font-mono tabular-nums">{formatRunDuration(run.durationMs)}</span>
										</div>
									</button>
								</div>
							);
						})
					)}
				</div>

				<div ref={detailPanelRef} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-default bg-bg-panel p-4 lg:sticky lg:top-0 lg:self-start">
					{activeRun && activeMeta ? (
						<>
							<div className="flex items-start justify-between gap-3 border-b border-border-subtle pb-3">
								<div className="flex min-w-0 flex-col gap-2">
									<h3 className="truncate text-body font-semibold text-foreground">{activeRun.taskName}</h3>
									<div className="flex flex-wrap items-center gap-1">
										<Badge variant={activeMeta.variant} size="sm" className={activeMeta.pulse ? "animate-pulse" : undefined}>
											{activeMeta.label}
										</Badge>
										{!projectId && (
											<Badge variant="neutral" size="sm">
												{projectMap.get(activeRun.projectId) ?? activeRun.projectId}
											</Badge>
										)}
										<Badge variant="neutral" size="sm">
											{formatRunTrigger(activeRun.trigger)} · {formatFullDateTime(activeRun.startedAt ?? activeRun.queuedAt)}
										</Badge>
									</div>
								</div>
								{isAutomationRunTerminal(activeRun.status) && activeRun.status !== "skipped" && (
									<Button type="button" variant="ghost" size="xs" onClick={() => void handleToggleRead(activeRun)}>
										{isRunUnread(activeRun) ? t("automation.inboxMarkRead") : t("automation.inboxMarkUnread")}
									</Button>
								)}
							</div>

							{activeRun.error && <div className="break-words [overflow-wrap:anywhere] rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-caption text-destructive">{activeRun.error}</div>}

							<div className="flex min-w-0 flex-col gap-2">
								<span className="text-micro font-semibold uppercase tracking-wide text-text-tertiary">{t("automation.inboxSummaryHeading")}</span>
								<div className="break-words [overflow-wrap:anywhere] rounded-md border border-border-subtle bg-surface-ink-subtle p-3 text-caption leading-6 whitespace-pre-wrap text-foreground">{activeRun.summary || t("automation.inboxNoSummary")}</div>
								{activeRun.sessionId && <RunMessages key={JSON.stringify([activeRun.sessionId, activeRun.id])} active={!isAutomationRunTerminal(activeRun.status)} runId={activeRun.id} sessionId={activeRun.sessionId} />}
							</div>

							<div className="grid grid-cols-2 gap-2 rounded-md border border-border-subtle bg-surface-ink-subtle p-3 sm:grid-cols-4">
								<div className="flex flex-col gap-1">
									<span className="text-micro text-text-tertiary">{t("automation.metricDuration")}</span>
									<span className="font-mono text-caption font-semibold tabular-nums text-foreground">{formatRunDuration(activeRun.durationMs)}</span>
								</div>
								<div className="flex flex-col gap-1">
									<span className="text-micro text-text-tertiary">{t("automation.metricSteps")}</span>
									<span className="font-mono text-caption font-semibold tabular-nums text-foreground">{activeRun.stepCount}</span>
								</div>
								<div className="flex flex-col gap-1">
									<span className="text-micro text-text-tertiary">{t("automation.metricTokens")}</span>
									<span className="font-mono text-caption font-semibold tabular-nums text-foreground">{activeTotalTokens > 0 ? activeTotalTokens.toLocaleString() : "-"}</span>
								</div>
								<div className="flex flex-col gap-1">
									<span className="text-micro text-text-tertiary">{t("automation.metricCost")}</span>
									<span className="font-mono text-caption font-semibold tabular-nums text-foreground">{activeRun.costUsd > 0 ? `$${activeRun.costUsd.toFixed(4)}` : "-"}</span>
								</div>
							</div>

							<div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
								{activeRun.sessionId && onViewSession && (
									<Button type="button" size="sm" className="gap-1" onClick={() => onViewSession(activeRun.projectId, activeRun.sessionId!)}>
										<ExternalLink className="size-3.5" aria-hidden="true" />
										{t("automation.inboxContinueSession")}
									</Button>
								)}
								{!isAutomationRunTerminal(activeRun.status) && (
									<Button type="button" variant="destructive" size="sm" className="gap-1" disabled={abortingRunIds.has(activeRun.id)} onClick={() => void handleAbort(activeRun)}>
										<StopCircle className="size-3.5" aria-hidden="true" />
										{t("automation.abortRun")}
									</Button>
								)}
								{activeCanRerun && (
									<Button type="button" variant="outline" size="sm" className="gap-1" disabled={rerunningTaskId !== null} loading={rerunningTaskId === activeRun.taskId} onClick={() => void handleRerun(activeRun)}>
										<Play className="size-3.5" aria-hidden="true" />
										{t("automation.inboxRerun")}
									</Button>
								)}
							</div>
						</>
					) : (
						<div className="my-auto py-12 text-center text-caption text-text-tertiary">{t("automation.inboxSelectPrompt")}</div>
					)}
				</div>
			</div>

			{confirm === "delete" && <ConfirmDialog title={t("common.deleteSelected")} message={t("common.deleteBatchConfirm", { count: selectedIds.size })} confirmLabel={t("common.delete")} danger onConfirm={() => void handleDeleteSelected()} onCancel={() => setConfirm(null)} />}
			{confirm === "clear" && <ConfirmDialog title={t("automation.clearHistory")} message={t("automation.clearHistoryConfirm")} confirmLabel={t("common.clear")} danger onConfirm={() => void handleClear()} onCancel={() => setConfirm(null)} />}
		</div>
	);
}

type RunMessagesProps = { runId: string; sessionId: string; active: boolean };
function RunMessages(props: RunMessagesProps) {
	const [open, setOpen] = useState(false);
	// Keep the disclosure open, but restart paging when live rows become a durable snapshot.
	return (
		<details onToggle={(e) => setOpen(e.currentTarget.open)}>
			<summary className="cursor-pointer text-caption">{t("common.details")}</summary>
			{open && <RunMessagePages key={props.active ? "live" : "saved"} {...props} />}
		</details>
	);
}

function RunMessagePages({ runId, sessionId, active }: RunMessagesProps) {
	const [text, setText] = useState("");
	const [before, setBefore] = useState<number>();
	const [earlier, setEarlier] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const [unavailable, setUnavailable] = useState(false);
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const load = async () => {
			setBusy(true);
			setFailed(false);
			try {
				const page = await desktopApi.sessions.readRecordMessagePage(sessionId, before, 64, { automationRunId: runId });
				if (cancelled) return;
				if (page.unavailable) {
					setText("");
					setEarlier(null);
					setUnavailable(true);
					return;
				}
				setUnavailable(false);
				if (page.messages.some((m) => m.meta?.automationRunId !== runId) || (page.nextBefore !== null && (page.nextBefore < 0 || page.nextBefore >= (before ?? page.total)))) throw new Error("Invalid automation page");
				const body = page.messages
					.filter((m) => m.role === "assistant" || m.role === "user" || m.role === "error")
					.map((m) => m.text)
					.filter(Boolean)
					.join("\n\n");
				setText((old) => (before === undefined ? body : [body, old].filter(Boolean).join("\n\n")));
				setEarlier(page.nextBefore);
				if (active && before === undefined) timer = setTimeout(load, 3000);
			} catch {
				if (!cancelled) setFailed(true);
			} finally {
				if (!cancelled) setBusy(false);
			}
		};
		void load();
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [before, sessionId, runId, attempt, active]);
	return (
		<div className="my-2 text-caption whitespace-pre-wrap [overflow-wrap:anywhere]">
			{failed ? (
				<Button type="button" size="sm" onClick={() => setAttempt((a) => a + 1)}>
					{t("common.retry")}
				</Button>
			) : (
				earlier !== null && (
					<Button type="button" size="sm" disabled={busy} onClick={() => setBefore(earlier)}>
						{t("timeline.loadMoreHistory", { count: earlier })}
					</Button>
				)
			)}
			<div>{unavailable ? t("favorites.sessionMissing") : text || (busy ? t("common.loading") : failed ? t("timeline.loadFailed") : t("automation.historyEmpty"))}</div>
		</div>
	);
}
