import { useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { Clock, Edit, Loader2, Play, Plus, Trash2 } from "lucide-react";
import { agentProfilesAtom } from "../../atoms/agent-atoms";
import { automationRunningTaskIdsAtom, automationRunsAtom, automationTasksAtom } from "../../atoms/automation-atoms";
import { projectInventoryAtom } from "../../atoms/project-atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { showNotice } from "../../utils/notice";
import { AsyncEmptyBlock } from "../common/AsyncState";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui-shadcn/alert-dialog";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Switch } from "../ui-shadcn/switch";
import type { AutomationDraftProposal, AutomationRun, AutomationTask, AutomationTaskSummary } from "../../../../shared/types";
import { formatScheduleHuman, formatShortRunTime, runBadgeMeta } from "./automationPresentation";
import { AutomationTemplateGallery } from "./AutomationTemplateGallery";

interface AutomationTaskListProps {
	/** Omit for the cross-project overview; a project page owns one task list. */
	projectId?: string;
	onEditTask: (task: AutomationTask) => void;
	onCreateTask: () => void;
	onSelectTemplateDraft?: (draft: AutomationDraftProposal) => void;
	onInspectRun?: (runId: string) => void;
}

/**
 * 定时任务紧凑卡片列表：人话频率展示、智能体/静默标识、最近一次结论直达收件箱，
 * 行内支持非乐观启停开关、防重立即试跑、编辑与异步删除确认。
 */
export function AutomationTaskList({ projectId, onEditTask, onCreateTask, onSelectTemplateDraft, onInspectRun }: AutomationTaskListProps) {
	const allTasks = useAtomValue(automationTasksAtom);
	const runningTaskIds = useAtomValue(automationRunningTaskIdsAtom);
	const runs = useAtomValue(automationRunsAtom);
	const projects = useAtomValue(projectInventoryAtom);
	const agents = useAtomValue(agentProfilesAtom);
	const tasks = useMemo(() => (projectId ? allTasks.filter((task) => task.projectId === projectId) : allTasks), [allTasks, projectId]);

	const [deletingTask, setDeletingTask] = useState<AutomationTaskSummary | null>(null);
	const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null);
	const [triggeringTaskIds, setTriggeringTaskIds] = useState<Set<string>>(new Set());
	const [updatingTaskIds, setUpdatingTaskIds] = useState<Set<string>>(new Set());
	const [isDeleting, setIsDeleting] = useState(false);
	// Synchronous guards also cover repeated events before React renders disabled controls.
	const pendingDelete = useRef(false);
	const pendingTriggers = useRef(new Set<string>());
	const pendingUpdates = useRef(new Set<string>());

	const projectMap = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
	const agentMap = useMemo(() => new Map((agents ?? []).map((agent) => [agent.id, agent.name])), [agents]);
	const latestRunByTaskId = useMemo(() => {
		const result = new Map<string, AutomationRun>();
		const projectByTask = new Map(tasks.map((task) => [task.id, task.projectId]));
		for (const run of runs) {
			if (projectByTask.get(run.taskId) === run.projectId && !result.has(run.taskId)) result.set(run.taskId, run);
		}
		return result;
	}, [runs, tasks]);

	const handleToggleEnable = async (task: AutomationTaskSummary, enabled: boolean) => {
		if (pendingUpdates.current.has(task.id)) return;
		pendingUpdates.current.add(task.id);
		setUpdatingTaskIds((current) => new Set(current).add(task.id));
		try {
			await desktopApi.automation.updateTask(task.id, { enabled }, task.projectId);
			showNotice(t("automation.taskSaved"), 2000);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3000);
		} finally {
			pendingUpdates.current.delete(task.id);
			setUpdatingTaskIds((current) => {
				const next = new Set(current);
				next.delete(task.id);
				return next;
			});
		}
	};

	const handleRunNow = async (task: AutomationTaskSummary) => {
		if (runningTaskIds.has(task.id) || pendingTriggers.current.has(task.id)) return;
		pendingTriggers.current.add(task.id);
		setTriggeringTaskIds((current) => new Set(current).add(task.id));
		try {
			const run = await desktopApi.automation.runNow(task.id, task.projectId);
			showNotice(run?.status === "skipped" ? t("automation.runSkippedAlreadyRunning") : t("automation.runStarted"), 2500);
			if (run?.id && onInspectRun) onInspectRun(run.id);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			pendingTriggers.current.delete(task.id);
			setTriggeringTaskIds((current) => {
				const next = new Set(current);
				next.delete(task.id);
				return next;
			});
		}
	};

	const handleConfirmDelete = async () => {
		if (!deletingTask || pendingDelete.current) return;
		pendingDelete.current = true;
		setDeletingTaskId(deletingTask.id);
		setIsDeleting(true);
		try {
			await desktopApi.automation.deleteTask(deletingTask.id, deletingTask.projectId);
			showNotice(t("automation.taskDeleted"), 2000);
			setDeletingTask(null);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			pendingDelete.current = false;
			setDeletingTaskId(null);
			setIsDeleting(false);
		}
	};

	if (tasks.length === 0) {
		return (
			<div className="flex flex-col gap-4">
				<AsyncEmptyBlock
					className="min-h-48 gap-3 rounded-lg border border-dashed border-border-default bg-surface-ink-subtle py-8"
					icon={Clock}
					title={projectId ? t("automation.emptyProjectTasks") : t("automation.emptyTasks")}
					description={t("automation.emptyTasksDesc")}
					action={
						<Button size="sm" onClick={onCreateTask} className="gap-1">
							<Plus className="size-3.5" aria-hidden="true" />
							{t("automation.createTask")}
						</Button>
					}
				/>
				<AutomationTemplateGallery projectId={projectId} onSelectDraft={onSelectTemplateDraft} />
			</div>
		);
	}

	return (
		<div className="flex min-w-0 flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-caption text-text-tertiary">
					{t("automation.tasksTab")} ({tasks.length})
				</span>
				<span className="text-micro text-text-tertiary">{t("automation.freshSessionHint")}</span>
			</div>

			<div className="flex flex-col gap-2">
				{tasks.map((task) => {
					const isRunning = runningTaskIds.has(task.id);
					const isTriggering = triggeringTaskIds.has(task.id);
					const isUpdating = updatingTaskIds.has(task.id);
					const isRowDeleting = deletingTaskId === task.id;
					const latestRun = latestRunByTaskId.get(task.id);
					const latestMeta = latestRun ? runBadgeMeta(latestRun) : null;
					const rawSchedule = task.schedule.type === "cron" ? task.schedule.expression : t("automation.manualTrigger");
					const humanSchedule = formatScheduleHuman(task.schedule);
					const agentName = task.agentId ? agentMap.get(task.agentId) : undefined;

					return (
						<div key={task.id} className={cn("flex flex-col justify-between gap-3 rounded-md border border-border-subtle bg-bg-panel p-3 transition-[border-color,opacity] duration-fast ease-out-quint hover:border-border-strong md:flex-row md:items-start", !task.enabled && !isRunning && "opacity-70")}>
							<div className="flex min-w-0 flex-1 items-start gap-3">
								<div className="pt-1">
									<Switch checked={task.enabled} disabled={isUpdating} aria-busy={isUpdating} onCheckedChange={(checked) => handleToggleEnable(task, checked)} aria-label={task.enabled ? t("automation.enabled") : t("automation.disabled")} />
								</div>

								<div className="flex min-w-0 flex-1 flex-col gap-2">
									<div className="flex flex-wrap items-center gap-2">
										<span className="truncate text-body font-semibold text-foreground">{task.name}</span>
										{!projectId && (
											<Badge variant="neutral" size="sm">
												{projectMap.get(task.projectId) ?? task.projectId}
											</Badge>
										)}
										{isRunning && (
											<Badge variant="info" size="sm" className="animate-pulse">
												{t("automation.running")}
											</Badge>
										)}
										{agentName ? (
											<Badge variant="neutral" size="sm">
												{t("automation.agentBadge", { name: agentName })}
											</Badge>
										) : task.agentId ? (
											<Badge variant="warning" size="sm">
												{t("automation.missingAgentOption", { id: task.agentId })}
											</Badge>
										) : null}
										{task.mode === "plan" && (
											<Badge variant="outline" size="sm">
												{t("app.composerModePlan")}
											</Badge>
										)}
										{task.mode === "goal" && (
											<Badge variant="warning" size="sm">
												{t("app.composerModeGoal")}
											</Badge>
										)}
										{task.quietWhenClean && (
											<Badge variant="success" size="sm">
												{t("automation.quietBadge")}
											</Badge>
										)}
									</div>

									<p className="truncate text-caption text-text-secondary" title={task.prompt}>
										{task.prompt}
									</p>

									<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-text-tertiary">
										<span className="inline-flex items-center gap-1 font-medium text-foreground" title={rawSchedule}>
											<Clock className="size-3.5 text-text-tertiary" aria-hidden="true" />
											{humanSchedule}
										</span>
										<span>{!task.enabled ? t("automation.paused") : task.schedule.type === "manual" ? t("automation.manualTrigger") : task.nextRunAt ? t("automation.nextRunPrefix", { time: formatShortRunTime(task.nextRunAt) }) : t("automation.noNextRun")}</span>
										{task.model && (
											<span className="font-mono text-micro">
												{task.model.provider}/{task.model.modelId}
											</span>
										)}
									</div>

									{latestRun && latestMeta && (
										<div>
											<button type="button" onClick={() => onInspectRun?.(latestRun.id)} className="-ml-2 inline-flex max-w-full items-center gap-2 rounded-xs px-2 py-1 text-left text-caption text-text-secondary transition-colors duration-fast hover:bg-bg-hover hover:text-foreground">
												<Badge variant={latestMeta.variant} size="sm" className={latestMeta.pulse ? "animate-pulse" : undefined}>
													{latestMeta.label}
												</Badge>
												<span className="truncate">
													{formatShortRunTime(latestRun.updatedAt)}
													{latestRun.summary ? ` · ${latestRun.summary}` : latestRun.error ? ` · ${latestRun.error}` : ""}
												</span>
											</button>
										</div>
									)}
								</div>
							</div>

							<div className="flex shrink-0 items-center justify-end gap-1 border-t border-border-subtle pt-2 md:border-t-0 md:pt-0">
								<Button type="button" variant="outline" size="sm" className="gap-1" disabled={isRunning || isTriggering} aria-busy={isTriggering} title={t("automation.runNow")} aria-label={t("automation.runNow")} onClick={() => handleRunNow(task)}>
									{isTriggering ? <Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
									{t("automation.runNow")}
								</Button>
								<Button type="button" variant="ghost" size="icon-sm" className="size-8 text-text-secondary hover:bg-bg-hover hover:text-foreground" title={t("automation.editTask")} aria-label={t("automation.editTask")} onClick={() => onEditTask(task)}>
									<Edit className="size-3.5" aria-hidden="true" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									className="size-8 text-text-tertiary hover:bg-destructive/10 hover:text-destructive"
									disabled={deletingTaskId !== null}
									loading={isRowDeleting}
									aria-busy={isRowDeleting}
									title={t("automation.deleteTask")}
									aria-label={t("automation.deleteTask")}
									onClick={() => setDeletingTask(task)}
								>
									<Trash2 className="size-3.5" aria-hidden="true" />
								</Button>
							</div>
						</div>
					);
				})}
			</div>

			{/* ConfirmDialog has no busy API; use the same primitives for async confirmation. */}
			{deletingTask && (
				<AlertDialog
					open
					onOpenChange={(open) => {
						if (!open && !pendingDelete.current) setDeletingTask(null);
					}}
				>
					<AlertDialogContent aria-busy={isDeleting}>
						<AlertDialogHeader>
							<AlertDialogTitle>{t("automation.deleteTask")}</AlertDialogTitle>
							<AlertDialogDescription>{t("automation.deleteConfirm", { name: deletingTask.name })}</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel disabled={isDeleting}>{t("common.cancel")}</AlertDialogCancel>
							<Button type="button" variant="destructive" loading={isDeleting} aria-busy={isDeleting} disabled={isDeleting} onClick={handleConfirmDelete}>
								{t("automation.delete")}
							</Button>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}
		</div>
	);
}
