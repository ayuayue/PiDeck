import { bindingKey, RunObservation } from "./runObservation";
import type { AutomationRun, AutomationRunStatus, AutomationTask, SessionRuntimeEvent, SessionRuntimeTarget } from "../../shared/types";
import { isAutomationRunTerminal } from "../../shared/types";
import { isLocalProject } from "../../shared/projectLocation";
import { mainProcessT, type MainProcessLocale } from "../../shared/i18n/mainProcessCopy";
import type { GitService } from "../git/GitService";
import type { AppLogger } from "../logging/AppLogger";
import type { ProjectStore } from "../projects/ProjectStore";
import type { SessionCatalog } from "../sessions/SessionCatalog";
import type { SessionRuntimeCoordinator } from "../sessions/SessionRuntimeCoordinator";
import { compareQueuedAutomationRuns, hasActiveAutomationRun } from "./automationPolicy";
import { buildAutomationAgentMessage, buildAutomationDshMessage } from "./automationPromptPayload";
import type { AutomationStore } from "./AutomationStore";

const RUNTIME_METRIC_THROTTLE_MS = 1_000;

type ActiveRunTracker = {
	quietWhenClean?: boolean;
	runId: string;
	taskId: string;
	projectId: string;
	// 缺省（用户留空）表示不限，coordinator 据此不挂超时 watch，运行可无限挂起。
	timeoutMs?: number;
	maxTokens?: number;
	maxCostUsd?: number;
	sessionId?: string;
	target?: SessionRuntimeTarget;
	timeoutHandle?: NodeJS.Timeout;
	observation: RunObservation;
	pending?: Map<string, RunObservation>;
	/** 上次落库的步数，用于避免节流周期内重复写入相同值制造无效 revision */
	persistedStepCount: number;

	lastMetricUpdate: number;
	completed: boolean;
	/** 已有终态接管收尾，等待指标或中止运行时期间不再接受其他终态。 */
	settling?: boolean;
};

type RunnableTaskCheck =
	| { ok: true; task: AutomationTask }
	| {
			ok: false;
			status: "failed" | "skipped";
			error: string;
			skippedReason?: "task-disabled";
	  };

export type AutomationRunCoordinatorDeps = {
	store: AutomationStore;
	catalog: SessionCatalog;
	sessionRuntimeCoordinator: SessionRuntimeCoordinator;
	projectStore: ProjectStore;
	getLocale?: () => MainProcessLocale;
	gitService?: GitService;
	logger?: AppLogger;
	/** 可选：根据任务绑定的 agentId 解析智能体角色设定（systemPrompt）。 */
	resolveAgentPrompt?: (agentId: string) => string | undefined;
	/** 可选：在停止 runtime 之前读取最终助手回复并抽取摘要与 clean/finding 判定。 */
	readRunOutcome?: (target: SessionRuntimeTarget) => Promise<{ summary?: string; outcome?: "finding" | "clean" }> | { summary?: string; outcome?: "finding" | "clean" };
	notifyRunFinished?: (run: AutomationRun) => void;
	/** catalog 变更后向渲染层广播（sessionsCatalogRefreshed），让侧栏静默重拉新会话。 */
	notifySessionCatalogChanged?: (projectId: string) => void;
};

/**
 * Manages automation queue execution, creates fresh draft sessions in SessionCatalog,
 * dispatches prompts through SessionRuntimeCoordinator, enforces budgets, and audits runs.
 */
export class AutomationRunCoordinator {
	private readonly store: AutomationStore;
	private readonly catalog: SessionCatalog;
	private readonly sessionRuntimeCoordinator: SessionRuntimeCoordinator;
	private readonly projectStore: ProjectStore;
	private readonly getLocale?: () => MainProcessLocale;
	private readonly gitService?: GitService;
	private readonly logger?: AppLogger;
	private readonly resolveAgentPrompt?: (agentId: string) => string | undefined;
	private readonly readRunOutcome?: (target: SessionRuntimeTarget) => Promise<{ summary?: string; outcome?: "finding" | "clean" }> | { summary?: string; outcome?: "finding" | "clean" };
	private readonly notifyRunFinished?: (run: AutomationRun) => void;
	private readonly notifySessionCatalogChanged?: (projectId: string) => void;

	private activeTrackers = new Map<string, ActiveRunTracker>();
	/**
	 * 正在执行 finalizeRun 的 runId 集合：finalizeRun 内部有 await（git 统计/停 runtime/落库），
	 * 并发入口（completeRun vs abortRun/timeout）可能同时进入，用互斥集防止双重终态 + 双重通知。
	 */
	private readonly finalizing = new Set<string>();
	// A failed capture remains inspectable until this same task runs again.
	// Ownership is pinned to the exact runtime generation, never just a session.
	private readonly retained = new Map<string, { runId: string; projectId: string; ownerId: string; target: SessionRuntimeTarget; saved: boolean; captured: boolean }>();
	private draining = false;
	/**
	 * 已 dispose（应用退出路径）。置位后不再启动新 run、不再建会话、不再派发提示词、不再落库：
	 * 退出时 store / catalog / 临时目录可能已被拆除，继续写会抛 ENOENT 之类的错误，
	 * 并以 unhandledRejection 的形式冒出来（主进程日志里的「异步活动泄漏」，
	 * 测试里的文件级偶发失败）。
	 *
	 * 停在 starting/running 的 run 不需要在此收尾：AutomationStore.load() 在下次启动时
	 * 会把所有非终态 run 统一改判为 interrupted。
	 */
	private disposed = false;

	constructor(deps: AutomationRunCoordinatorDeps) {
		this.store = deps.store;
		this.catalog = deps.catalog;
		this.sessionRuntimeCoordinator = deps.sessionRuntimeCoordinator;
		this.projectStore = deps.projectStore;
		this.getLocale = deps.getLocale;
		this.gitService = deps.gitService;
		this.logger = deps.logger;
		this.resolveAgentPrompt = deps.resolveAgentPrompt;
		this.readRunOutcome = deps.readRunOutcome;
		this.notifyRunFinished = deps.notifyRunFinished;
		this.notifySessionCatalogChanged = deps.notifySessionCatalogChanged;
	}

	async enqueueRun(task: AutomationTask, scheduledFor?: number, trigger: AutomationRun["trigger"] = "schedule", now = Date.now()): Promise<AutomationRun> {
		const runs = this.store.listRuns();
		if (hasActiveAutomationRun(runs, task.id)) {
			return this.store.createRun(
				{
					task,
					trigger,
					scheduledFor,
					status: "skipped",
					skippedReason: "task-already-running",
					error: "Task already has an active run",
				},
				now,
			);
		}

		const run = await this.store.createRun(
			{
				task,
				trigger,
				scheduledFor,
				status: "queued",
				exclusiveTask: true,
			},
			now,
		);

		this.detach("drainQueue", this.drainQueue());
		return run;
	}

	async runNow(taskId: string, now = Date.now(), expectedProjectId?: string): Promise<AutomationRun> {
		const task = this.store.getTask(taskId);
		if (!task) throw new Error("Automation task not found");
		// A stale inbox or task card must not dispatch against a newly assigned project.
		if (expectedProjectId !== undefined && task.projectId !== expectedProjectId) throw new Error(mainProcessT(this.getLocale?.() ?? "en-US", "automation.queuedProjectChanged"));
		return this.enqueueRun(task, undefined, "manual", now);
	}

	async abortRun(runId: string, reason = "Manual abort"): Promise<boolean> {
		const run = this.store.getRun(runId);
		if (!run || isAutomationRunTerminal(run.status)) return false;
		return this.interruptRun(runId, "aborted", reason);
	}

	private async interruptRun(runId: string, status: "aborted" | "timed-out" | "budget-exhausted", message: string, budgetReason?: AutomationRun["budgetReason"]): Promise<boolean> {
		const tracker = this.activeTrackers.get(runId);
		if (this.disposed || this.finalizing.has(runId) || tracker?.completed || tracker?.settling) return false;
		// Acceptance fixes ownership before its write finishes. Preserve a decisive event
		// already observed for this binding, including a budget edge awaiting settlement.
		if (tracker?.target && tracker.pending?.get(bindingKey(tracker.target))?.decision) return false;
		// 排队中的运行尚无 tracker，仍允许手动取消。
		if (!tracker && status !== "aborted") return false;
		if (tracker) {
			// DSH 在 abortRuntime 返回前就会发出 idle；先接管收尾，避免它被当作正常完成。
			tracker.settling = true;
			if (tracker.timeoutHandle) clearTimeout(tracker.timeoutHandle);
			if (tracker.target) await this.abortRunTarget(runId, tracker.target);
		}
		await this.finalizeRun(runId, status, message, { budgetReason });
		return true;
	}

	private async abortRunTarget(runId: string, target: SessionRuntimeTarget): Promise<void> {
		try {
			const result = await this.sessionRuntimeCoordinator.abortRuntime(target);
			if (!result.ok) void this.logger?.warn("automation", "Failed to abort runtime target", { runId, target, error: result.error });
		} catch (err) {
			void this.logger?.warn("automation", "Failed to abort runtime target", { runId, target, error: String(err) });
		}
	}

	/** 判断给定 sessionId 是否当前正在作为后台自动任务运行（供例外十一端点防自增殖）。 */
	isAutomationSession(sessionId: string): boolean {
		if (this.catalog.automationParent?.(sessionId)) return true;
		for (const tracker of this.activeTrackers.values()) {
			// Only a verified, separate manual binding retains manual caller rights.
			if (tracker.sessionId && this.catalog.automationParent?.(tracker.sessionId) === sessionId && this.sessionRuntimeCoordinator.hasManualBinding?.(sessionId)) return false;
			if (tracker.sessionId === sessionId || tracker.target?.sessionId === sessionId) return true;
		}
		return this.store.listRuns().some((run) => run.sessionId === sessionId && !isAutomationRunTerminal(run.status));
	}

	observeRuntimeEvent(event: SessionRuntimeEvent): void {
		if (this.activeTrackers.size === 0) return;

		for (const [runId, tracker] of this.activeTrackers.entries()) {
			if (tracker.sessionId !== event.sessionId || tracker.completed || tracker.settling) continue;
			if (tracker.pending) {
				if (typeof event.sourceChannel !== "string" || !event.sourceChannel.includes("state")) continue;
				const key = bindingKey(event);
				let observation = tracker.pending.get(key);
				if (!observation) {
					observation = new RunObservation();
					tracker.pending.set(key, observation);
				}
				observation.observe(event, tracker);
			} else if (tracker.target && event.agentId === tracker.target.agentId && event.runtimeGeneration === tracker.target.runtimeGeneration) {
				tracker.observation.observe(event, tracker);
				this.applyObservation(runId, tracker);
			}
		}
	}

	async drainQueue(): Promise<void> {
		if (this.draining || this.disposed) return;
		this.draining = true;
		try {
			const settings = this.store.getSettings();
			const runs = this.store.listRuns();
			if (this.activeTrackers.size >= settings.maxConcurrentRuns) return;
			const queuedRuns = runs.filter((r) => r.status === "queued").sort(compareQueuedAutomationRuns);

			for (const run of queuedRuns) {
				if (this.disposed || this.activeTrackers.size >= settings.maxConcurrentRuns) break;
				// Single-flight check: ensure no other run for this task is running
				if (Array.from(this.activeTrackers.values()).some((t) => t.taskId === run.taskId)) continue;

				const check = this.checkRunnableTask(run);
				if (!check.ok) {
					await this.finalizeRun(run.id, check.status, check.error, {
						at: Date.now(),
						...(check.skippedReason ? { skippedReason: check.skippedReason } : {}),
					});
					continue;
				}

				this.detach("executeRun", this.executeRun(run, check.task));
			}
		} finally {
			this.draining = false;
		}
	}

	/**
	 * 同步核对最新任务定义是否仍与入队记录一致；不在判定与创建草稿间留出 await 窗口。
	 */
	private checkRunnableTask(run: AutomationRun): RunnableTaskCheck {
		const task = this.store.getTask(run.taskId);
		if (!task) {
			return { ok: false, status: "failed", error: "Task definition was deleted" };
		}
		if (!task.enabled && run.trigger !== "manual") {
			return { ok: false, status: "skipped", error: "Task is disabled", skippedReason: "task-disabled" };
		}
		if (task.projectId !== run.projectId) {
			return { ok: false, status: "failed", error: mainProcessT(this.getLocale?.() ?? "en-US", "automation.queuedProjectChanged") };
		}
		return { ok: true, task };
	}

	dispose(): void {
		this.disposed = true;
		for (const tracker of this.activeTrackers.values()) {
			if (tracker.timeoutHandle) clearTimeout(tracker.timeoutHandle);
		}
		this.activeTrackers.clear();
		this.retained.clear();
	}

	/**
	 * fire-and-forget 后台链路统一兜底。
	 *
	 * 这些调用刻意不 await（不阻塞调用方），但**必须**挂 catch：存储/运行时在应用退出、
	 * 磁盘异常、工作目录被拆除时都会抛错，裸 `void promise` 会直接变成 unhandledRejection
	 * ——在 Electron 主进程里这是一类很难定位的崩溃级噪音（历史上表现为定时任务
	 * 退出后偶发的 ENOENT）。这里统一收敛成一条 warn，不改变任何正常路径行为。
	 */
	private detach(label: string, work: Promise<unknown>): void {
		void work.catch((error: unknown) => {
			void this.logger?.warn("automation", `Detached task failed: ${label}`, {
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	private async executeRun(run: AutomationRun, initialTask: AutomationTask): Promise<void> {
		const runId = run.id;
		const now = Date.now();
		const tracker: ActiveRunTracker = {
			runId,
			taskId: initialTask.id,
			projectId: run.projectId,
			timeoutMs: initialTask.budget.timeoutMs,
			maxTokens: initialTask.budget.maxTokens,
			maxCostUsd: initialTask.budget.maxCostUsd,
			observation: new RunObservation(),
			persistedStepCount: 0,

			lastMetricUpdate: now,
			completed: false,
		};
		if (this.disposed) return;
		this.activeTrackers.set(runId, tracker);

		try {
			await this.startRun(run, tracker, now);
		} catch (error) {
			// 启动写盘失败时尚无超时保护。取消或收尾已接管的运行不能再次改判。
			if (this.disposed || tracker.completed || tracker.settling) throw error;
			await this.finalizeRun(runId, "failed", error instanceof Error ? error.message : String(error));
		}
	}

	/** Retry the prior capture before createDraft replaces the catalog owner. */
	private async releasePrevious(task: AutomationTask) {
		const prior = this.retained.get(task.id);
		if (!prior) return;
		const { target, runId } = prior;
		const current = this.sessionRuntimeCoordinator.getTarget(target.sessionId);
		if (!current || bindingKey(current) !== bindingKey(target)) {
			this.catalog.closeAutomationExecution?.(target.sessionId);
			this.retained.delete(task.id);
			return;
		}
		const run = this.store.getRun(runId);
		if (run && !isAutomationRunTerminal(run.status)) throw new Error("Automation session is busy");
		const state = await this.sessionRuntimeCoordinator.getRuntimeState(target);
		if (this.disposed) return;
		if (!state.ok || bindingKey(state.value.target) !== bindingKey(target) || state.value.value.isTurnActive || state.value.value.isExecutingTool) throw new Error("Automation session is busy");
		if (!prior.saved) {
			if (!run || run.sessionId !== prior.ownerId || run.projectId !== prior.projectId || run.taskId !== task.id) throw new Error("Automation transcript ownership unavailable");
			// Do not read retained content after its durable owner disappeared or changed.
			const owner = this.catalog.get(prior.ownerId);
			if (!owner || owner.id !== prior.ownerId || owner.projectId !== prior.projectId || owner.automationRun?.id !== runId || owner.automationRun.taskId !== task.id || owner.automationRun.projectId !== prior.projectId || owner.automationRun.queuedAt !== run.queuedAt)
				throw new Error("Automation transcript ownership unavailable");
			const snapshot = this.sessionRuntimeCoordinator.getRuntimeMessages(target.sessionId);
			if (snapshot && bindingKey(snapshot.target) !== bindingKey(target)) throw new Error("Automation runtime changed");
			// A failed write proves there was content. An empty retry cannot certify its recovery.
			if (prior.captured && !snapshot?.value.length) throw new Error("Automation transcript unavailable for retry");
			if (snapshot?.value.length) {
				prior.captured = true;
				await this.catalog.saveAutomationTurn(prior.ownerId, runId, snapshot.value);
				prior.saved = true;
			}
		}
		if (!this.disposed) await this.releaseOwned(task.id, target);
	}
	private async releaseOwned(taskId: string, target: SessionRuntimeTarget) {
		const current = this.sessionRuntimeCoordinator.getTarget(target.sessionId);
		if (current && bindingKey(current) === bindingKey(target)) {
			const result = await this.sessionRuntimeCoordinator.stopRuntime(target);
			if (result && !result.ok) throw new Error("Automation runtime could not be released");
		}
		if (this.retained.get(taskId)?.target === target) {
			this.catalog.closeAutomationExecution?.(target.sessionId);
			this.retained.delete(taskId);
		}
	}
	/** 从登记启动状态到发出提示词，共用同一个跟踪器与异常出口。 */
	private async startRun(run: AutomationRun, tracker: ActiveRunTracker, now: number): Promise<void> {
		const runId = run.id;
		await this.store.updateRun(runId, { status: "starting", startedAt: now, updatedAt: now }, { type: "starting", at: now });
		// 创建草稿和发送都可能跨越一次取消；每个启动阶段在接手下一步前重查同一个 tracker。
		if (this.disposed || tracker.completed || tracker.settling) return;

		// updateRun 落盘期间任务可能改绑项目、被禁用或被删除，创建会话前同步重查一次。
		let check = this.checkRunnableTask(run);
		if (check.ok && this.retained.has(run.taskId)) {
			// A task can move while its last transcript still belongs to the old
			// project. Never expose the old storage error or path in the new one.
			const moved = this.retained.get(run.taskId)?.projectId !== run.projectId;
			try {
				await this.releasePrevious(check.task);
			} catch (error) {
				if (moved) throw new Error("Previous automation session could not be recovered");
				throw error;
			}
			if (this.disposed || tracker.completed || tracker.settling) return;
			check = this.checkRunnableTask(run);
		}

		if (!check.ok) {
			await this.finalizeRun(runId, check.status, check.error, {
				at: Date.now(),
				...(check.skippedReason ? { skippedReason: check.skippedReason } : {}),
			});
			return;
		}
		const task = check.task;
		tracker.timeoutMs = task.budget.timeoutMs;
		tracker.maxTokens = task.budget.maxTokens;
		tracker.maxCostUsd = task.budget.maxCostUsd;

		const project = this.projectStore.get(task.projectId);
		if (!project) {
			await this.finalizeRun(runId, "failed", "Project not found", { at: Date.now() });
			return;
		}

		const locale = this.getLocale?.() ?? "zh-CN";
		const prefix = mainProcessT(locale, "automation.sessionTitlePrefix");
		const title = `${prefix} ${task.name}`;
		const environment = project.environment === "wsl" ? "wsl" : "native";

		let sessionDraft: import("../../shared/types").SessionRecord;
		try {
			sessionDraft = await this.catalog.createDraft({
				projectId: project.id,
				// Persist ownership with the draft, before any catalog refresh or runtime event.
				automationRun: { id: run.id, projectId: project.id, taskId: task.id, queuedAt: run.queuedAt },
				preserveManualPreferences: (id) => this.sessionRuntimeCoordinator.hasManualBinding?.(id) ?? false,
				priorAutomationSessions: this.store
					.listRuns()
					.filter((prior) => prior.projectId === project.id && prior.taskId === task.id && prior.sessionId)
					.sort((a, b) => b.queuedAt - a.queuedAt)
					.map((prior) => prior.sessionId!),
				title,
				environment,
				source: "pi",
				// 自动化任务的标题由用户配置直接给出，是终态名而非占位。
				titleOrigin: "manual",
				backend: task.backend ?? "pi",
				model: task.model,
				thinkingLevel: task.thinkingLevel,
				permissionPreset: task.permissionPreset,
			});
		} catch (err) {
			if (!tracker.completed) await this.finalizeRun(runId, "failed", `Failed to create session: ${err instanceof Error ? err.message : String(err)}`, { at: Date.now() });
			return;
		}

		const ownerId = sessionDraft.id;
		tracker.sessionId = ownerId;
		if (this.disposed || tracker.completed || tracker.settling) return;
		// 本轮持久会话已绑定：广播刷新让侧栏立即出现会话行（catalog 无内部广播机制，
		// 不广播的话渲染层要等下一次交互才会拉到，且期间 DSH agent 行会先落成孤儿条目）。
		this.notifySessionCatalogChanged?.(project.id);
		await this.store.updateRun(runId, { sessionId: ownerId, updatedAt: Date.now() }, { type: "session-created", message: `Run ${runId} bound to session ${ownerId}`, at: Date.now() });
		if (this.disposed || tracker.completed || tracker.settling) return;

		// Setup timeout watch：timeoutMs 缺省（留空不限）时不挂 watch——
		// 若对 undefined 直接 setTimeout，事件循环按 0ms 立即触发，会把运行误杀成 timed-out。
		if (tracker.timeoutMs !== undefined && tracker.timeoutMs > 0) {
			tracker.timeoutHandle = setTimeout(() => {
				this.detach("handleTimeout", this.interruptRun(runId, "timed-out", `Execution timed out after ${tracker.timeoutMs}ms`));
			}, tracker.timeoutMs);
			if (typeof tracker.timeoutHandle.unref === "function") {
				tracker.timeoutHandle.unref();
			}
		}

		const requestId = runId;
		const agentPersona = task.agentId ? this.resolveAgentPrompt?.(task.agentId) : undefined;
		if (task.agentId && !agentPersona?.trim()) {
			void this.logger?.warn("automation", "Bound agent profile not found; running without persona", { runId, taskId: task.id, agentId: task.agentId });
		}
		// A later edit, deletion or move must not change this run's inbox or notification policy.
		tracker.quietWhenClean = task.quietWhenClean ?? this.store.getSettings().quietWhenClean;
		const quietHint = task.quietWhenClean === true;
		const dshMessage = buildAutomationDshMessage(task.prompt, agentPersona, quietHint);
		let sessionId = ownerId;
		const releaseUnused = () => {
			if (sessionId !== ownerId && !tracker.target && !this.sessionRuntimeCoordinator.hasBoundRuntime(sessionId)) this.catalog.closeAutomationExecution(sessionId);
		};
		try {
			// Choose the dispatch address immediately before send. The run and its
			// immutable transcript keep the persistent owner, even during a manual turn.
			if (this.sessionRuntimeCoordinator.hasManualBinding?.(ownerId)) {
				sessionId = this.catalog.openAutomationExecution(ownerId, runId, task);
				tracker.sessionId = sessionId;
			}
			const pending = (tracker.pending = new Map<string, RunObservation>());
			const result = await this.sessionRuntimeCoordinator.send({
				sessionId,
				requestId,
				message: task.backend === "dsh" ? dshMessage : task.prompt,
				description: `Automation: ${task.name}`,
				// DSH 只接受用户原文。
				...(task.backend === "dsh" ? {} : { agentMessage: buildAutomationAgentMessage(task, agentPersona, quietHint) }),
			});

			if (this.disposed) return;
			if (!result.accepted) {
				releaseUnused();
				if (!tracker.completed && !tracker.settling) await this.finalizeRun(runId, "failed", result.error || "Prompt dispatch rejected", { at: Date.now() });
				return;
			}

			const target = result.agentId && result.runtimeGeneration !== undefined ? { sessionId, agentId: result.agentId, runtimeGeneration: result.runtimeGeneration } : this.sessionRuntimeCoordinator.getTarget(sessionId);
			if (!target) {
				if (!tracker.completed && !tracker.settling) await this.finalizeRun(runId, "failed", "Runtime target unavailable", { at: Date.now() });
				return;
			}
			// send 在途时取消/超时还拿不到 target。只中止迟到的这一代运行，不再推进已结束的任务。
			if (tracker.completed || tracker.settling) {
				await this.abortRunTarget(runId, target);
				// Cancellation may have settled before send returned its target. Never
				// use the user-facing remap fallback to stop a replacement generation.
				const current = this.sessionRuntimeCoordinator.getTarget(sessionId);
				if (result.agentId && result.runtimeGeneration !== undefined && current?.agentId === target.agentId && current.runtimeGeneration === target.runtimeGeneration && current.sessionId === sessionId) await this.sessionRuntimeCoordinator.stopRuntime(target);
				return;
			}
			tracker.target = target;
			this.notifySessionCatalogChanged?.(project.id);
			await this.store.updateRun(runId, { status: "running", agentId: target.agentId, runtimeGeneration: target.runtimeGeneration, updatedAt: Date.now() }, { type: "prompt-accepted", at: Date.now() });
			// Include events arriving while prompt acceptance is being persisted.
			tracker.observation = pending.get(bindingKey(target)) ?? new RunObservation();
			tracker.pending = undefined;
			this.applyObservation(runId, tracker);
		} catch (err) {
			if (!tracker.completed && !tracker.settling) await this.finalizeRun(runId, "failed", err instanceof Error ? err.message : String(err), { at: Date.now() });
		} finally {
			releaseUnused();
		}
	}

	private applyObservation(runId: string, tracker: ActiveRunTracker) {
		if (tracker.completed || tracker.settling || this.disposed) return;
		const { decision, stepCount, inputTokens, outputTokens, costUsd } = tracker.observation;
		if (decision) {
			if (decision.kind === "budget") this.detach("handleBudgetExhausted:" + decision.reason, this.interruptRun(runId, "budget-exhausted", decision.error, decision.reason));
			else void this.completeRun(runId, decision.kind, decision.kind === "failed" ? decision.error : undefined);
			return;
		}
		const now = Date.now();
		// 节流落库：只写补丁实际携带的字段 + 步数变化，避免空补丁每秒制造无效 revision 刷屏渲染层。
		const stepChanged = stepCount !== tracker.persistedStepCount;
		const hasMetrics = inputTokens !== undefined || outputTokens !== undefined || costUsd !== undefined;
		if (now - tracker.lastMetricUpdate >= RUNTIME_METRIC_THROTTLE_MS && (hasMetrics || stepChanged)) {
			tracker.lastMetricUpdate = now;
			tracker.persistedStepCount = stepCount;
			tracker.observation.inputTokens = tracker.observation.outputTokens = tracker.observation.costUsd = undefined;
			this.detach(
				"persist-run-metrics",
				this.store.updateRun(runId, {
					...(inputTokens !== undefined ? { inputTokens } : {}),
					...(outputTokens !== undefined ? { outputTokens } : {}),
					...(costUsd !== undefined ? { costUsd } : {}),
					stepCount,
					updatedAt: now,
				}),
			);
		}
	}

	/**
	 * 终态收尾：先置 settling 阻断 timeout/budget/重复事件竞态，再尽力补采最终指标
	 * （终态边沿事件只带 isTurnActive，token/cost 需从完整 runtime state 读取），最后 finalize。
	 */
	private async completeRun(runId: string, status: "succeeded" | "failed", error?: string): Promise<void> {
		const tracker = this.activeTrackers.get(runId);
		if (!tracker || tracker.completed || tracker.settling) return;
		tracker.settling = true;

		try {
			let inputTokens: number | undefined;
			let outputTokens: number | undefined;
			let costUsd: number | undefined;
			if (tracker.target) {
				try {
					const result = await this.sessionRuntimeCoordinator.getRuntimeState(tracker.target);
					if (result.ok) {
						const state = result.value.value;
						inputTokens = state.inputTokens;
						outputTokens = state.outputTokens;
						costUsd = state.cost;
					}
				} catch {
					// 指标采集失败不阻塞收尾，沿用节流期间已落库的值
				}
			}

			await this.finalizeRun(runId, status, error, {
				at: Date.now(),
				inputTokens,
				outputTokens,
				costUsd,
				stepCount: tracker.observation.stepCount,
			});
		} catch {
			// 收尾链路异常不允许抛成 unhandled rejection；
			// 若 finalizeRun 未完成，timeoutHandle 仍在走，超时兜底会接管
		}
	}

	private async finalizeRun(
		runId: string,
		status: AutomationRunStatus,
		error?: string,
		extra?: {
			at?: number;
			budgetReason?: "tokens" | "cost";
			skippedReason?: "task-already-running" | "task-disabled";
			inputTokens?: number;
			outputTokens?: number;
			costUsd?: number;
			stepCount?: number;
		},
	): Promise<void> {
		// dispose 之后不再写终态：退出路径上存储可能已拆，且此后的落库对用户毫无意义
		// （下次启动 AutomationStore.load() 会把非终态 run 改判为 interrupted）。
		if (this.disposed) return;
		// 并发终态互斥：finalizeRun 内部有多个 await，两个入口同时进入会双重落库 + 双重通知
		if (this.finalizing.has(runId)) return;
		this.finalizing.add(runId);
		const tracker = this.activeTrackers.get(runId);
		if (tracker) {
			tracker.completed = true;
			if (tracker.timeoutHandle) clearTimeout(tracker.timeoutHandle);
			this.activeTrackers.delete(runId);
		}

		const run = this.store.getRun(runId);
		const endedAt = extra?.at ?? Date.now();
		const durationMs = run?.startedAt ? Math.max(0, endedAt - run.startedAt) : undefined;

		try {
			let changedFiles: number | undefined;
			if (tracker?.target && this.gitService) {
				const project = this.projectStore.get(tracker.projectId);
				// 自动化 Git 变更统计只针对本机项目；远端项目不在此处扫本地 Git。
				if (project && isLocalProject(project)) {
					try {
						const statusRes = await this.gitService.getStatus(project.path);
						changedFiles = statusRes.workingTree.length + statusRes.untracked.length + statusRes.merge.length + statusRes.index.length;
					} catch {
						// Ignore non-git or inaccessible project directories
					}
				}
			}

			let summary: string | undefined;
			let outcome: "finding" | "clean" | undefined;
			if (tracker?.target && status === "succeeded" && this.readRunOutcome) {
				try {
					const extracted = await this.readRunOutcome(tracker.target);
					summary = extracted.summary;
					outcome = extracted.outcome;
				} catch {
					// 摘要抽取失败不影响收尾
				}
			}

			// Capture only this generation, before releasing the execution context.
			if (tracker?.target) {
				const target = tracker.target;
				const ownerId = run?.sessionId ?? target.sessionId;
				let saved = false;
				let captured = false;
				try {
					const snapshot = this.sessionRuntimeCoordinator.getRuntimeMessages(target.sessionId);
					if (snapshot && snapshot.target.sessionId === target.sessionId && snapshot.target.agentId === target.agentId && snapshot.target.runtimeGeneration === target.runtimeGeneration && snapshot.value.length) {
						captured = true;
						await this.catalog.saveAutomationTurn(ownerId, runId, snapshot.value);
						saved = true;
					} else if (status === "succeeded") {
						status = "failed";
						error = "Automation transcript unavailable for this execution";
					}
				} catch (cause) {
					if (status === "succeeded") status = "failed";
					error = [error, "Automation transcript save failed: " + (cause instanceof Error ? cause.message : String(cause))].filter(Boolean).join("\n");
				}
				if (this.disposed) return;
				this.retained.set(tracker.taskId, { runId, projectId: tracker.projectId, ownerId, target, saved, captured });
				if (saved) {
					try {
						await this.releaseOwned(tracker.taskId, target);
					} catch (cause) {
						void this.logger?.warn("automation", "Failed to release automation runtime", { runId, error: String(cause) });
					}
				}
			}

			// await git/readRunOutcome/stopRuntime 期间若发生应用退出，立即放弃落库与通知
			if (this.disposed) return;

			const shouldSilence = status === "succeeded" && outcome === "clean" && tracker?.quietWhenClean === true;

			// 自动运行的终态必须留痕：无人值守触发的 agent 活动只能靠日志回溯
			void this.logger?.info("automation", "Automation run finished", { runId, taskId: tracker?.taskId ?? run?.taskId, status, durationMs, ...(outcome ? { outcome } : {}), ...(error ? { error } : {}) });

			const updatedRun = await this.store.updateRun(
				runId,
				{
					status,
					endedAt,
					durationMs,
					updatedAt: endedAt,
					...(error ? { error } : {}),
					...(extra?.budgetReason ? { budgetReason: extra.budgetReason } : {}),
					...(extra?.skippedReason ? { skippedReason: extra.skippedReason } : {}),
					...(extra?.inputTokens !== undefined ? { inputTokens: extra.inputTokens } : {}),
					...(extra?.outputTokens !== undefined ? { outputTokens: extra.outputTokens } : {}),
					...(extra?.costUsd !== undefined ? { costUsd: extra.costUsd } : {}),
					...(extra?.stepCount !== undefined ? { stepCount: extra.stepCount } : {}),
					...(changedFiles !== undefined ? { changedFiles } : {}),
					...(summary ? { summary } : {}),
					...(outcome ? { outcome } : {}),
					...(shouldSilence ? { readAt: endedAt } : {}),
				},
				{
					type: statusToEventType(status),
					at: endedAt,
					message: error || (status === "succeeded" ? "Run completed successfully" : undefined),
				},
			);

			// Trigger desktop notification when configured (suppressed when clean + quiet policy)
			if (!this.disposed && this.notifyRunFinished && updatedRun && !shouldSilence) {
				try {
					this.notifyRunFinished(updatedRun);
				} catch {
					// Ignore notification errors
				}
			}
		} finally {
			// 无论成败都要释放互斥锁，否则同一 runId 的后续终态会被永久阻塞
			this.finalizing.delete(runId);
			// 即便终态写盘失败，也要把释放的名额交给后续任务。
			this.detach("drainQueue", this.drainQueue());
		}
	}
}

function statusToEventType(status: AutomationRunStatus): import("../../shared/types").AutomationRunEventType {
	if (status === "budget-exhausted") return "budget-exhausted";
	if (status === "timed-out") return "timed-out";
	if (status === "interrupted") return "interrupted";
	if (status === "skipped") return "skipped";
	if (status === "aborted") return "aborted";
	if (status === "failed") return "failed";
	if (status === "succeeded") return "completed";
	return "completed";
}
