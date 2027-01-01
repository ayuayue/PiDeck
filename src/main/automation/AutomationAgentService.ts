import type { AutomationBudget, AutomationRun, AutomationSchedule, AutomationTask, UpdateAutomationTaskInput } from "../../shared/types";
import type { AutomationAgentRequest, AutomationAgentResponse } from "./AutomationAgentServer";
import { nextAutomationCronOccurrence, parseAutomationCron } from "./automationCron";
import type { AutomationStore } from "./AutomationStore";

/**
 * 宿主侧自动任务工具编排（docs/host-boundaries.md 例外十一）。
 *
 * 所有操作都先按 agentId 反查调用方当前会话所属 projectId：
 * - 后台自动任务会话禁止反过来增删改/试跑自动任务（防提示词注入持久化/自增殖）；
 * - 找不到绑定项目 → 拒绝（fail-closed）；
 * - create 强制落到当前项目；
 * - list 只返回当前项目任务；
 * - manage 必须命中当前项目已有任务，跨项目一律报 automation-task-not-found。
 */

const MAX_NAME_LEN = 120;
const MAX_PROMPT_LEN = 100_000;
const MAX_CRON_LEN = 200;

export type AutomationAgentServiceDeps = {
	store: AutomationStore;
	scheduler: { tick: () => Promise<void> };
	coordinator: { enqueueRun: (task: AutomationTask, scheduledFor?: number, trigger?: AutomationRun["trigger"]) => Promise<AutomationRun> };
	resolveCallerProjectId: (agentId: string) => string | undefined;
	/** 可选：判断调用方是否本身处于后台自动任务会话；命中即拒绝（防自增殖）。 */
	isCallerAutomationSession?: (agentId: string) => boolean;
	hasAgentProfile?: (agentId: string) => boolean;
	log?: (level: "info" | "warn", message: string, detail?: Record<string, unknown>) => void;
};

function formatNextRunIso(task: AutomationTask, now = Date.now()): string | null {
	if (!task.enabled || task.schedule.type !== "cron") return null;
	try {
		const next = nextAutomationCronOccurrence(task.schedule.expression, new Date(now));
		return next ? next.toISOString() : null;
	} catch {
		return null;
	}
}

/** 工具可选预算字段 → 任务预算（不传/0/null 均不限制；只把显式正数写进预算）。 */
function buildAgentBudget(request: AutomationAgentRequest): Partial<AutomationBudget> | undefined {
	if (!("timeout_minutes" in request) && !("max_tokens" in request) && !("max_cost_usd" in request)) return undefined;
	const budget: Partial<AutomationBudget> = {};
	if (request.timeout_minutes !== undefined) budget.timeoutMs = request.timeout_minutes === null || request.timeout_minutes <= 0 ? null : Math.round(request.timeout_minutes * 60_000);
	if (request.max_tokens !== undefined) budget.maxTokens = request.max_tokens === null || request.max_tokens <= 0 ? null : request.max_tokens;
	if (request.max_cost_usd !== undefined) budget.maxCostUsd = request.max_cost_usd === null || request.max_cost_usd <= 0 ? null : request.max_cost_usd;
	return budget;
}

export class AutomationAgentService {
	constructor(private readonly deps: AutomationAgentServiceDeps) {}

	async handle(agentId: string, request: AutomationAgentRequest): Promise<AutomationAgentResponse> {
		if (this.deps.isCallerAutomationSession?.(agentId)) {
			this.deps.log?.("warn", "Blocked automation tool call from background automation session", { agentId, op: request.op });
			return { ok: false, error: "automation-session-forbidden" };
		}
		const projectId = this.deps.resolveCallerProjectId(agentId);
		if (!projectId) {
			return { ok: false, error: "caller-project-unavailable" };
		}

		if (request.op === "list") {
			const tasks = this.deps.store.listTasks().filter((task) => task.projectId === projectId);
			const runs = this.deps.store.listRuns().filter((run) => run.projectId === projectId);
			const latestRunByTask = new Map<string, AutomationRun>();
			for (const run of runs) {
				const prev = latestRunByTask.get(run.taskId);
				if (!prev || run.queuedAt > prev.queuedAt) latestRunByTask.set(run.taskId, run);
			}
			return {
				ok: true,
				data: {
					projectId,
					tasks: tasks.map((task) => {
						const latest = latestRunByTask.get(task.id);
						return {
							id: task.id,
							name: task.name,
							enabled: task.enabled,
							schedule: task.schedule,
							mode: task.mode ?? "normal",
							...(task.agentId ? { agentId: task.agentId } : {}),
							...(task.quietWhenClean !== undefined ? { quietWhenClean: task.quietWhenClean } : {}),
							nextRunAt: formatNextRunIso(task),
							latestRun: latest
								? {
										id: latest.id,
										status: latest.status,
										outcome: latest.outcome ?? null,
										summary: latest.summary?.slice(0, 200) ?? null,
										queuedAt: new Date(latest.queuedAt).toISOString(),
									}
								: null,
						};
					}),
				},
			};
		}

		if (request.op === "create") {
			const name = request.name.trim();
			if (!name || name.length > MAX_NAME_LEN) return { ok: false, error: "automation-invalid-name" };
			const prompt = request.prompt.trim();
			if (!prompt || prompt.length > MAX_PROMPT_LEN) return { ok: false, error: "automation-invalid-prompt" };
			const schedule = buildSchedule(request.schedule_type, request.cron);
			if (!schedule.ok) return { ok: false, error: schedule.error };

			const requestedAgentId = request.agent_id?.trim() || undefined;
			if (requestedAgentId && this.deps.hasAgentProfile && !this.deps.hasAgentProfile(requestedAgentId)) {
				return { ok: false, error: "agent-profile-not-found" };
			}
			const agentIdToBind = requestedAgentId;
			const budget = buildAgentBudget(request);
			const task = await this.deps.store.createTask({
				name,
				projectId,
				prompt,
				schedule: schedule.value,
				enabled: request.enabled !== false,
				...(request.mode && request.mode !== "normal" ? { mode: request.mode } : {}),
				...(agentIdToBind ? { agentId: agentIdToBind } : {}),
				...(request.quiet_when_clean !== undefined ? { quietWhenClean: request.quiet_when_clean } : {}),
				...(budget ? { budget } : {}),
			});
			this.deps.log?.("info", "Agent created automation task", { agentId, projectId, taskId: task.id, name: task.name });
			void this.deps.scheduler.tick().catch((err) => {
				this.deps.log?.("warn", "Scheduler tick after agent create failed", { error: err instanceof Error ? err.message : String(err) });
			});

			let triggeredRunId: string | undefined;
			let runNowError: string | undefined;
			if (request.run_now) {
				try {
					const run = await this.deps.coordinator.enqueueRun(task, undefined, "manual");
					triggeredRunId = run.id;
				} catch (err) {
					runNowError = err instanceof Error ? err.message : String(err);
					this.deps.log?.("warn", "Agent create succeeded but run_now failed", { taskId: task.id, error: runNowError });
				}
			}
			return {
				ok: true,
				data: {
					created: true,
					task: {
						id: task.id,
						name: task.name,
						projectId: task.projectId,
						schedule: task.schedule,
						enabled: task.enabled,
						mode: task.mode ?? "normal",
						...(task.agentId ? { agentId: task.agentId } : {}),
						...(task.quietWhenClean !== undefined ? { quietWhenClean: task.quietWhenClean } : {}),
						nextRunAt: formatNextRunIso(task),
					},
					...(triggeredRunId ? { triggeredRunId } : {}),
					...(runNowError ? { runNowError } : {}),
				},
			};
		}

		// manage
		const existing = this.deps.store.getTask(request.task_id);
		if (!existing || existing.projectId !== projectId) {
			return { ok: false, error: "automation-task-not-found" };
		}

		if (request.action === "delete") {
			const deleted = await this.deps.store.deleteTask(existing.id, projectId);
			this.deps.log?.("info", "Agent deleted automation task", { agentId, projectId, taskId: existing.id, deleted });
			return { ok: true, data: { taskId: existing.id, deleted } };
		}

		if (request.action === "run_now") {
			const run = await this.deps.coordinator.enqueueRun(existing, undefined, "manual");
			this.deps.log?.("info", "Agent triggered automation task run_now", { agentId, projectId, taskId: existing.id, runId: run.id });
			return {
				ok: true,
				data: {
					taskId: existing.id,
					runId: run.id,
					status: run.status,
				},
			};
		}

		// update
		const patch: UpdateAutomationTaskInput = {};
		if (request.name !== undefined) {
			const name = request.name.trim();
			if (!name || name.length > MAX_NAME_LEN) return { ok: false, error: "automation-invalid-name" };
			patch.name = name;
		}
		if (request.prompt !== undefined) {
			const prompt = request.prompt.trim();
			if (!prompt || prompt.length > MAX_PROMPT_LEN) return { ok: false, error: "automation-invalid-prompt" };
			patch.prompt = prompt;
		}
		if (request.enabled !== undefined) patch.enabled = request.enabled;
		if (request.mode !== undefined) patch.mode = request.mode;
		if (request.quiet_when_clean !== undefined) patch.quietWhenClean = request.quiet_when_clean;
		if (request.agent_id !== undefined) {
			const nextAgentId = request.agent_id.trim();
			if (nextAgentId && this.deps.hasAgentProfile && !this.deps.hasAgentProfile(nextAgentId)) {
				return { ok: false, error: "agent-profile-not-found" };
			}
			patch.agentId = nextAgentId || null;
		}
		if (request.schedule_type !== undefined || request.cron !== undefined) {
			const targetType = request.schedule_type ?? (request.cron !== undefined ? "cron" : existing.schedule.type);
			const schedule = buildSchedule(targetType, request.cron ?? (existing.schedule.type === "cron" ? existing.schedule.expression : undefined));
			if (!schedule.ok) return { ok: false, error: schedule.error };
			patch.schedule = schedule.value;
		}
		const budget = buildAgentBudget(request);
		if (budget !== undefined) patch.budget = budget;
		if (Object.keys(patch).length === 0) {
			return { ok: false, error: "automation-patch-empty" };
		}
		const updated = await this.deps.store.updateTask(existing.id, patch, undefined, projectId);
		this.deps.log?.("info", "Agent updated automation task", { agentId, projectId, taskId: updated.id });
		void this.deps.scheduler.tick().catch((err) => {
			this.deps.log?.("warn", "Scheduler tick after agent update failed", { error: err instanceof Error ? err.message : String(err) });
		});
		return {
			ok: true,
			data: {
				updated: true,
				task: {
					id: updated.id,
					name: updated.name,
					schedule: updated.schedule,
					enabled: updated.enabled,
					mode: updated.mode ?? "normal",
					...(updated.agentId ? { agentId: updated.agentId } : {}),
					...(updated.quietWhenClean !== undefined ? { quietWhenClean: updated.quietWhenClean } : {}),
					nextRunAt: formatNextRunIso(updated),
				},
			},
		};
	}
}

function buildSchedule(type: "cron" | "manual", cron?: string): { ok: true; value: AutomationSchedule } | { ok: false; error: string } {
	if (type === "manual") return { ok: true, value: { type: "manual" } };
	const expression = (cron ?? "").trim();
	if (!expression || expression.length > MAX_CRON_LEN) return { ok: false, error: "automation-invalid-schedule" };
	try {
		parseAutomationCron(expression);
		return { ok: true, value: { type: "cron", expression } };
	} catch {
		return { ok: false, error: "automation-invalid-schedule" };
	}
}
