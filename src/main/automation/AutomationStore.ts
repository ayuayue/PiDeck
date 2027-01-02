import { dirname } from "node:path";
import { retireAutomationTurn } from "./automationTranscript";
import { randomUUID } from "node:crypto";
import type {
	AutomationBudget,
	AutomationChangedEvent,
	AutomationRun,
	AutomationRunEvent,
	AutomationRunEventType,
	AutomationRunStatus,
	AutomationSettings,
	AutomationSnapshot,
	AutomationTask,
	AutomationTaskMode,
	AutomationTaskSummary,
	CreateAutomationTaskInput,
	NormalizedAutomationBudget,
	UpdateAutomationSettingsInput,
	UpdateAutomationTaskInput,
} from "../../shared/types";
import { isAutomationRunTerminal } from "../../shared/types";
import { appendRunEvent, cloneSerializable, createEmptyState, createRunEvent, DEFAULT_AUTOMATION_BUDGET, DEFAULT_AUTOMATION_SETTINGS, normalizePersistedBudget, normalizePersistedState, normalizeSettings, normalizeTaskInput, statusToEventType, summarizeTask } from "./automationNormalization";
export { DEFAULT_AUTOMATION_BUDGET, DEFAULT_AUTOMATION_SETTINGS };
import { hasActiveAutomationRun, trimAutomationRunHistory } from "./automationPolicy";
import { readAutomationFile } from "./readAutomationFile";
import { persistTask, type TaskEdit, writeAutomationFile, type PersistedAutomationState } from "./writeAutomationFile";

type RunPatch = Partial<Omit<AutomationRun, "id" | "taskId" | "taskName" | "projectId" | "events">>;

/**
 * Owns PiDeck's automation.json. All mutations are serialized so rapid scheduler/runtime
 * events cannot let an older write overwrite a newer in-memory revision.
 */
export class AutomationStore {
	private state: PersistedAutomationState = createEmptyState();
	private loaded = false;
	private saveQueue: Promise<void> = Promise.resolve();
	private readonly listeners = new Set<(event: AutomationChangedEvent) => void>();

	constructor(private readonly filePath: string) {}

	async load(now = Date.now()): Promise<AutomationSnapshot> {
		this.loaded = false;
		const normalized = normalizePersistedState(await readAutomationFile(this.filePath));
		this.state = normalized.state;
		let shouldPersist = normalized.changed;

		// A process restart loses the live runtime binding. Never pretend a persisted
		// queued/running run can resume safely; keep the session for audit and mark it.
		for (const run of this.state.runs) {
			if (isAutomationRunTerminal(run.status)) continue;
			const endedAt = now;
			run.status = "interrupted";
			run.endedAt = endedAt;
			run.durationMs = run.startedAt ? Math.max(0, endedAt - run.startedAt) : undefined;
			run.updatedAt = endedAt;
			run.error = "PiDeck stopped before this automation run completed";
			run.events = appendRunEvent(run.events, "interrupted", endedAt, run.error);
			shouldPersist = true;
		}
		const before = this.state.runs;
		this.state.runs = trimAutomationRunHistory(before, this.state.settings.historyLimit);
		this.noteRemoved(before);
		shouldPersist ||= before.length !== this.state.runs.length || !!this.state.retiredTurns?.length;
		if (shouldPersist) await this.enqueueWrite(() => this.persist());
		this.loaded = true;
		return this.getSnapshot(now);
	}

	/** 启动可以在自动化不可用时继续，但空的内存初值不能作为正式存档读写。 */
	private assertLoaded(): void {
		if (!this.loaded) throw new Error("Automation is unavailable. Check automation.json and restart PiDeck.");
	}

	getSnapshot(now = Date.now()): AutomationSnapshot {
		this.assertLoaded();
		return cloneSerializable({
			revision: this.state.revision,
			settings: this.state.settings,
			tasks: this.state.tasks.map((task) => summarizeTask(task, now)).sort((left, right) => left.name.localeCompare(right.name)),
			runs: [...this.state.runs].sort((left, right) => right.updatedAt - left.updatedAt),
		});
	}

	getTask(taskId: string): AutomationTask | undefined {
		const task = this.state.tasks.find((candidate) => candidate.id === taskId);
		return task ? cloneSerializable(task) : undefined;
	}

	getRun(runId: string): AutomationRun | undefined {
		const run = this.state.runs.find((candidate) => candidate.id === runId);
		return run ? cloneSerializable(run) : undefined;
	}

	listTasks(): AutomationTask[] {
		return cloneSerializable(this.state.tasks);
	}

	// History lookup needs ownership fields, not a deep copy of every event log.
	transcriptRuns(): readonly AutomationRun[] {
		// No ownership proof while loading or after a failed read. An empty
		// allowlist denies all transcripts; undefined would permit a disk scan.
		return this.loaded ? this.state.runs : [];
	}
	listRuns(): AutomationRun[] {
		return cloneSerializable(this.state.runs);
	}

	getSettings(): AutomationSettings {
		this.assertLoaded();
		return cloneSerializable(this.state.settings);
	}

	onChanged(listener: (event: AutomationChangedEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	async createTask(input: CreateAutomationTaskInput, now = Date.now()): Promise<AutomationTask> {
		const normalized = normalizeTaskInput(input, now);
		const task: AutomationTask = {
			id: randomUUID(),
			...normalized,
			createdAt: now,
			updatedAt: now,
			// Starting at creation prevents a newly-created task from backfilling an
			// occurrence that happened earlier in the same minute.
			lastScheduledAt: now,
		};
		await this.commitTask(task.id, () => task);
		return cloneSerializable(task);
	}

	async updateTask(taskId: string, patch: UpdateAutomationTaskInput, now = Date.now(), expectedProjectId?: string): Promise<AutomationTask> {
		const updated = await this.commitTask(taskId, (current) => current && this.mergeTask(current, patch, now), expectedProjectId);
		if (!updated) throw new Error("Automation task not found");
		return updated;
	}

	/** 合并编辑时使用队列中前一次成功提交的任务及调度游标。 */
	private mergeTask(current: AutomationTask, patch: UpdateAutomationTaskInput, now: number): AutomationTask {
		const merged = normalizeTaskInput(
			{
				name: patch.name ?? current.name,
				projectId: patch.projectId ?? current.projectId,
				prompt: patch.prompt ?? current.prompt,
				schedule: patch.schedule ?? current.schedule,
				enabled: patch.enabled ?? current.enabled,
				backend: patch.backend === undefined ? current.backend : patch.backend,
				model: patch.model === undefined ? current.model : patch.model,
				thinkingLevel: patch.thinkingLevel === undefined ? current.thinkingLevel : patch.thinkingLevel,
				mode: patch.mode === undefined ? current.mode : patch.mode,
				agentId: patch.agentId === undefined ? current.agentId : patch.agentId,
				quietWhenClean: patch.quietWhenClean === undefined ? current.quietWhenClean : patch.quietWhenClean,
				permissionPreset: patch.permissionPreset === undefined ? current.permissionPreset : patch.permissionPreset,
				budget: { ...current.budget, ...(patch.budget ?? {}) },
			},
			now,
		);
		const scheduleChanged = JSON.stringify(current.schedule) !== JSON.stringify(merged.schedule);
		const reEnabled = !current.enabled && merged.enabled;
		// 只铺 merged，避免恢复默认模型时保留 current 的 model / thinkingLevel。
		return {
			id: current.id,
			...merged,
			createdAt: current.createdAt,
			updatedAt: now,
			// A schedule edit or resume starts a fresh scheduling window; intentionally
			// do not catch up occurrences from the old expression or paused interval.
			...(scheduleChanged || reEnabled ? { lastScheduledAt: now } : current.lastScheduledAt !== undefined ? { lastScheduledAt: current.lastScheduledAt } : {}),
		};
	}

	async deleteTask(taskId: string, expectedProjectId?: string): Promise<boolean> {
		return Boolean(await this.commitTask(taskId, () => undefined, expectedProjectId));
	}

	async updateSettings(patch: UpdateAutomationSettingsInput): Promise<AutomationSettings> {
		let committed: AutomationSettings = cloneSerializable(this.state.settings);
		await this.mutate((state) => {
			const settings = normalizeSettings({ ...state.settings, ...patch });
			state.settings = settings;
			state.runs = trimAutomationRunHistory(state.runs, settings.historyLimit);
			committed = cloneSerializable(settings);
		});
		return committed;
	}

	async acknowledgeSchedule(taskId: string, scheduledAt: number): Promise<void> {
		await this.commitTask(taskId, (task) => task && { ...task, lastScheduledAt: Math.max(task.lastScheduledAt ?? 0, scheduledAt), updatedAt: Math.max(task.updatedAt, scheduledAt) });
	}

	async createRun(
		input: {
			task: AutomationTask;
			trigger: AutomationRun["trigger"];
			scheduledFor?: number;
			exclusiveTask?: boolean;
			status?: AutomationRunStatus;
			error?: string;
			skippedReason?: AutomationRun["skippedReason"];
		},
		now = Date.now(),
	): Promise<AutomationRun> {
		const status = input.status ?? "queued";
		const run: AutomationRun = {
			id: randomUUID(),
			taskId: input.task.id,
			taskName: input.task.name,
			projectId: input.task.projectId,
			trigger: input.trigger,
			status,
			...(input.scheduledFor === undefined ? {} : { scheduledFor: input.scheduledFor }),
			queuedAt: now,
			...(isAutomationRunTerminal(status) ? { endedAt: now, durationMs: 0 } : {}),
			updatedAt: now,
			inputTokens: 0,
			outputTokens: 0,
			costUsd: 0,
			stepCount: 0,
			...(input.error ? { error: input.error } : {}),
			...(input.skippedReason ? { skippedReason: input.skippedReason } : {}),
			events: [createRunEvent(statusToEventType(status), now, input.error)],
		};
		await this.mutate((state) => {
			// Check and reserve inside the same serialized write. Two callers can
			// both observe an idle task before the first write has completed.
			if (input.exclusiveTask && status === "queued" && hasActiveAutomationRun(state.runs, run.taskId)) {
				const error = "Task already has an active run";
				Object.assign(run, { status: "skipped", skippedReason: "task-already-running", error, endedAt: now, durationMs: 0, events: [createRunEvent(statusToEventType("skipped"), now, error)] });
			}
			state.runs.unshift(cloneSerializable(run));
			state.runs = trimAutomationRunHistory(state.runs, state.settings.historyLimit);
		});
		return cloneSerializable(run);
	}

	/**
	 * 删除已结束的运行历史。进行中的 queued/starting/running 一律跳过，
	 * 避免把还在跑的任务从看板抹掉后无法中止。
	 */
	async deleteRuns(runIds: string[]): Promise<number> {
		const idSet = new Set(runIds.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim()));
		if (idSet.size === 0) return 0;
		let deleted = 0;
		await this.mutate((state) => {
			deleted = 0;
			const next = state.runs.filter((run) => {
				if (!idSet.has(run.id) || !isAutomationRunTerminal(run.status)) return true;
				deleted += 1;
				return false;
			});
			state.runs = next;
			return deleted > 0;
		});
		return deleted;
	}

	/** 清空全部已结束记录，保留正在跑的任务。 */
	async clearTerminalRuns(): Promise<number> {
		let deleted = 0;
		await this.mutate((state) => {
			const next = state.runs.filter((run) => !isAutomationRunTerminal(run.status));
			deleted = state.runs.length - next.length;
			state.runs = next;
			return deleted > 0;
		});
		return deleted;
	}

	/** 标记收件箱已结束运行记录为已读或未读（运行中记录永不提前标已读，避免吞掉后续告警）。 */
	async markRunsRead(runIds: string[] | "all", read: boolean, projectId?: string, now = Date.now()): Promise<number> {
		const idSet = runIds === "all" ? null : new Set(runIds.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim()));
		if (idSet && idSet.size === 0) return 0;
		this.assertLoaded();
		let updated = 0;
		// Read markers are user edits, not runtime observations. Publish only after
		// the entire batch is durable, including when another write is already queued.
		await this.enqueueWrite(async () => {
			const runs = this.state.runs.map((run) => {
				if (!isAutomationRunTerminal(run.status) || (projectId && run.projectId !== projectId) || (idSet && !idSet.has(run.id)) || read === (run.readAt !== undefined)) return run;
				const next = { ...run };
				if (read) next.readAt = now;
				else delete next.readAt;
				updated++;
				return next;
			});
			if (!updated) return;
			const next = { ...this.state, runs, revision: this.state.revision + 1 };
			await writeAutomationFile(this.filePath, next);
			this.state = next;
			this.emitChanged();
		});
		return updated;
	}

	async updateRun(runId: string, patch: RunPatch, event?: { type: AutomationRunEventType; message?: string; at?: number }): Promise<AutomationRun | undefined> {
		let updated: AutomationRun | undefined;
		await this.mutate((state) => {
			updated = undefined;
			const run = state.runs.find((candidate) => candidate.id === runId);
			if (!run) return false;
			Object.assign(run, patch);
			if (event) {
				run.events = appendRunEvent(run.events, event.type, event.at ?? Date.now(), event.message);
			}
			run.updatedAt = patch.updatedAt ?? event?.at ?? Date.now();
			updated = cloneSerializable(run);
			return true;
		});
		return updated;
	}

	get schedulerCheckedThrough(): number | undefined {
		return this.state.schedulerCheckedThrough;
	}

	saveSchedulerCheckpoint(checkedThrough: number): Promise<void> {
		this.assertLoaded();
		return this.enqueueWrite(() => this.persistCheckpoint(checkedThrough));
	}

	private async persistCheckpoint(checkedThrough: number) {
		const old = this.state.schedulerCheckedThrough;
		this.state.schedulerCheckedThrough = checkedThrough;
		try {
			await this.persist();
		} catch (error) {
			this.state.schedulerCheckedThrough = old;
			throw error;
		}
	}
	async flush(): Promise<void> {
		await this.saveQueue;
	}

	private async mutate(mutator: (draft: PersistedAutomationState) => boolean | void): Promise<void> {
		this.assertLoaded();
		// Mutate only at the head of the queue. No earlier checkpoint can commit a later removal.
		await this.enqueueWrite(async () => {
			const settings = this.state.settings;
			const previous = this.state.runs.slice();
			const changed = mutator(this.state);
			if (changed === false) return;
			this.state.runs = trimAutomationRunHistory(this.state.runs, this.state.settings.historyLimit);
			const currentRows = new Set(this.state.runs);
			const removed = previous.filter((row) => !currentRows.has(row));
			this.noteRemoved(removed);
			this.state.revision += 1;
			try {
				await this.persist();
			} catch (error) {
				this.state.settings = settings;
				// Roll back membership, retaining in-place runtime state needed for recovery.
				this.state.runs = previous;
				if (removed.length) {
					const ids = new Set(removed.map((row) => row.id));
					this.state.retiredTurns = this.state.retiredTurns?.filter((row) => !ids.has(row.id));
				}
				throw error;
			}
			this.emitChanged();
		});
	}

	/** 在写队列头读取最新任务，落盘前不向调度器公开候选定义。 */
	private async commitTask(taskId: string, edit: TaskEdit, expectedProjectId?: string): Promise<AutomationTask | undefined> {
		this.assertLoaded();
		let committed: AutomationTask | undefined;
		await this.enqueueWrite(async () => {
			committed = await persistTask(this.filePath, this.state, taskId, (current) => {
				// A move queued ahead of this edit may still be invisible at request time.
				if (expectedProjectId !== undefined && current && current.projectId !== expectedProjectId) throw new Error("Automation task changed projects. Reopen the task and try again.");
				return edit(current);
			});
			if (committed) this.emitChanged();
		});
		return committed && cloneSerializable(committed);
	}

	// Keep a restartable list of exact terminal transcripts, never a directory sweep.
	private noteRemoved(previous: AutomationRun[]) {
		if (previous.length === 0) return;
		const kept = new Set(this.state.runs.map((run) => run.id));
		for (const run of previous) {
			if (!run.sessionId || kept.has(run.id) || !isAutomationRunTerminal(run.status)) continue;
			const { id, projectId, taskId, queuedAt, sessionId } = run;
			(this.state.retiredTurns ??= []).push({ id, projectId, taskId, queuedAt, sessionId });
		}
	}

	private async persist(): Promise<void> {
		const retired = this.state.retiredTurns?.slice() ?? [];
		await writeAutomationFile(this.filePath, this.state);
		for (const row of retired) {
			if (this.state.runs.some((run) => run.id === row.id)) continue;
			try {
				await retireAutomationTurn(dirname(this.filePath), row);
				// Missing files are harmless on restart. The next normal write drops completed work.
				this.state.retiredTurns = this.state.retiredTurns?.filter((other) => other !== row);
			} catch {
				// Keep the durable intent on an IO error or ownership mismatch.
			}
		}
	}

	private enqueueWrite(write: () => Promise<void>): Promise<void> {
		this.saveQueue = this.saveQueue.catch(() => undefined).then(write);
		return this.saveQueue;
	}

	private emitChanged(): void {
		const event = { revision: this.state.revision };
		for (const listener of this.listeners) listener(event);
	}
}
