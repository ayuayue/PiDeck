import { randomUUID } from "node:crypto";
import type { AutomationRun, AutomationRunEvent, AutomationRunEventType, AutomationRunStatus, AutomationSettings, AutomationTask, AutomationTaskMode, AutomationTaskSummary, CreateAutomationTaskInput, NormalizedAutomationBudget } from "../../shared/types";
import { nextAutomationCronOccurrence, parseAutomationCron } from "./automationCron";
import type { PersistedAutomationState } from "./writeAutomationFile";

export const SCHEMA_VERSION = 1;
export const MAX_RUN_EVENTS = 200;

export const DEFAULT_AUTOMATION_BUDGET: NormalizedAutomationBudget = {
	timeoutMs: 30 * 60_000,
	maxTokens: 200_000,
	maxCostUsd: 2,
	maxSteps: 200,
};

export const DEFAULT_AUTOMATION_SETTINGS: AutomationSettings = {
	maxConcurrentRuns: 1,
	historyLimit: 200,
	quietWhenClean: true,
};

export function createEmptyState(): PersistedAutomationState {
	return {
		version: SCHEMA_VERSION,
		revision: 0,
		settings: { ...DEFAULT_AUTOMATION_SETTINGS },
		tasks: [],
		runs: [],
	};
}

export function normalizePersistedState(value: unknown): { state: PersistedAutomationState; changed: boolean } {
	if (!isRecord(value)) return { state: createEmptyState(), changed: true };
	const tasks = Array.isArray(value.tasks) ? value.tasks.map(normalizePersistedTask).filter((task): task is AutomationTask => task !== undefined) : [];
	const runs = Array.isArray(value.runs) ? value.runs.map(normalizePersistedRun).filter((run): run is AutomationRun => run !== undefined) : [];
	const state: PersistedAutomationState = {
		schedulerCheckedThrough: finiteOptional(value.schedulerCheckedThrough),
		version: SCHEMA_VERSION,
		revision: finiteInteger(value.revision, 0, 0),
		settings: normalizeSettings(value.settings),
		tasks,
		runs,
	};
	const changed = value.version !== SCHEMA_VERSION || tasks.length !== (Array.isArray(value.tasks) ? value.tasks.length : 0) || runs.length !== (Array.isArray(value.runs) ? value.runs.length : 0);
	return { state, changed };
}

function normalizePersistedTask(value: unknown): AutomationTask | undefined {
	if (!isRecord(value) || typeof value.id !== "string") return undefined;
	try {
		const createdAt = finiteNumber(value.createdAt, Date.now(), 0);
		const normalized = normalizeTaskInput(
			{
				name: value.name,
				projectId: value.projectId,
				prompt: value.prompt,
				schedule: value.schedule,
				enabled: value.enabled,
				backend: value.backend,
				model: value.model,
				thinkingLevel: value.thinkingLevel,
				mode: value.mode,
				agentId: value.agentId,
				quietWhenClean: value.quietWhenClean,
				permissionPreset: value.permissionPreset,
				budget: value.budget,
			},
			createdAt,
		);
		return {
			id: value.id,
			...normalized,
			// 预算必须走持久化层语义：读盘时缺失/null 键 = 不限（用户保存的「留空不限」），
			// 不能用输入层的 DEFAULT 兜底把「不限」伪造回默认值。
			budget: normalizePersistedBudget(value.budget),
			createdAt,
			updatedAt: finiteNumber(value.updatedAt, createdAt, 0),
			...(typeof value.lastScheduledAt === "number" && Number.isFinite(value.lastScheduledAt) ? { lastScheduledAt: value.lastScheduledAt } : {}),
		};
	} catch {
		return undefined;
	}
}

function normalizePersistedRun(value: unknown): AutomationRun | undefined {
	if (!isRecord(value)) return undefined;
	if (typeof value.id !== "string" || typeof value.taskId !== "string" || typeof value.taskName !== "string" || typeof value.projectId !== "string") return undefined;
	if (!isRunStatus(value.status) || !isRunTrigger(value.trigger)) return undefined;
	const queuedAt = finiteNumber(value.queuedAt, Date.now(), 0);
	const updatedAt = finiteNumber(value.updatedAt, queuedAt, 0);
	return {
		id: value.id,
		taskId: value.taskId,
		taskName: value.taskName,
		projectId: value.projectId,
		trigger: value.trigger,
		status: value.status,
		...(finiteOptional(value.scheduledFor) === undefined ? {} : { scheduledFor: finiteOptional(value.scheduledFor) }),
		...(typeof value.sessionId === "string" ? { sessionId: value.sessionId } : {}),
		...(typeof value.agentId === "string" ? { agentId: value.agentId } : {}),
		...(finiteOptional(value.runtimeGeneration) === undefined ? {} : { runtimeGeneration: finiteOptional(value.runtimeGeneration) }),
		queuedAt,
		...(finiteOptional(value.startedAt) === undefined ? {} : { startedAt: finiteOptional(value.startedAt) }),
		...(finiteOptional(value.endedAt) === undefined ? {} : { endedAt: finiteOptional(value.endedAt) }),
		...(finiteOptional(value.durationMs) === undefined ? {} : { durationMs: finiteOptional(value.durationMs) }),
		updatedAt,
		inputTokens: finiteInteger(value.inputTokens, 0, 0),
		outputTokens: finiteInteger(value.outputTokens, 0, 0),
		costUsd: finiteNumber(value.costUsd, 0, 0),
		stepCount: finiteInteger(value.stepCount, 0, 0),
		...(finiteOptional(value.changedFiles) === undefined ? {} : { changedFiles: finiteInteger(value.changedFiles, 0, 0) }),
		...(typeof value.summary === "string" && value.summary.trim() ? { summary: value.summary.slice(0, 1000) } : {}),
		...(value.outcome === "finding" || value.outcome === "clean" ? { outcome: value.outcome } : {}),
		...(finiteOptional(value.readAt) === undefined ? {} : { readAt: finiteOptional(value.readAt) }),
		...(typeof value.error === "string" ? { error: value.error } : {}),
		...(value.skippedReason === "task-already-running" || value.skippedReason === "task-disabled" ? { skippedReason: value.skippedReason } : {}),
		...(value.budgetReason === "tokens" || value.budgetReason === "cost" || value.budgetReason === "steps" ? { budgetReason: value.budgetReason } : {}),
		events: Array.isArray(value.events)
			? value.events
					.map(normalizeRunEvent)
					.filter((event): event is AutomationRunEvent => event !== undefined)
					.slice(-MAX_RUN_EVENTS)
			: [],
	};
}

function normalizeRunEvent(value: unknown): AutomationRunEvent | undefined {
	if (!isRecord(value) || typeof value.id !== "string" || !isEventType(value.type)) return undefined;
	return {
		id: value.id,
		type: value.type,
		at: finiteNumber(value.at, Date.now(), 0),
		...(typeof value.message === "string" ? { message: value.message } : {}),
	};
}

export function normalizeTaskInput(input: CreateAutomationTaskInput | Record<string, unknown>, now: number) {
	const name = requireTrimmedString(input.name, "Task name", 120);
	const projectId = requireTrimmedString(input.projectId, "Project", 200);
	const prompt = requireTrimmedString(input.prompt, "Prompt", 100_000);
	const schedule = normalizeSchedule(input.schedule);
	const backend = input.backend === "dsh" ? ("dsh" as const) : input.backend === "pi" ? ("pi" as const) : undefined;
	const model = normalizeModel(input.model);
	const thinkingLevel = optionalTrimmedString(input.thinkingLevel, 100);
	const permissionPreset = optionalTrimmedString(input.permissionPreset, 100);
	const agentId = optionalTrimmedString(input.agentId, 200);
	const quietWhenClean = typeof input.quietWhenClean === "boolean" ? input.quietWhenClean : undefined;
	const mode = normalizeTaskMode(input.mode);
	return {
		name,
		projectId,
		prompt,
		schedule,
		enabled: input.enabled !== false,
		...(backend ? { backend } : {}),
		...(model ? { model } : {}),
		...(thinkingLevel ? { thinkingLevel } : {}),
		...(mode && mode !== "normal" ? { mode } : {}),
		...(agentId ? { agentId } : {}),
		...(quietWhenClean !== undefined ? { quietWhenClean } : {}),
		...(permissionPreset ? { permissionPreset } : {}),
		budget: normalizeBudget(input.budget, now),
	};
}

/**
 * 归一化定时任务工作模式。
 * 只接受正常/计划/目标：imagegen 不适用（backend 已排除生图），非法值一律降级为
 * 「未设置」（调用方按普通模式解释），避免手工编辑 automation.json 注入未知模式后
 * 在 dispatch 时产出无法识别的隐藏标记。
 */
function normalizeTaskMode(value: unknown): AutomationTaskMode | undefined {
	if (value === "plan" || value === "goal" || value === "normal") return value;
	return undefined;
}

function normalizeSchedule(value: unknown): AutomationTask["schedule"] {
	if (!isRecord(value) || (value.type !== "cron" && value.type !== "manual")) {
		throw new Error("Automation schedule is invalid");
	}
	if (value.type === "manual") return { type: "manual" };
	const expression = requireTrimmedString(value.expression, "Cron expression", 200);
	parseAutomationCron(expression);
	return { type: "cron", expression };
}

/**
 * 预算归一化的两种语义（同一份钳制规则，区别在「键缺失」时的处理）：
 * - 输入层（createTask/updateTask）：null=不限；数字→钳制；键缺失/非法→DEFAULT 兜底，
 *   外部调用方不传 budget 时仍有一组保守默认保护，避免任务无限挂起。
 * - 持久化层（读盘）：null/键缺失=不限，只钳制数字——绝不能给「不限」任务伪造默认值，
 *   否则用户保存的「留空不限」重启一次就变回默认值。
 */
function normalizeBudget(value: unknown, _now: number): NormalizedAutomationBudget {
	const record = isRecord(value) ? value : {};
	return normalizeBudgetRecord(record, DEFAULT_AUTOMATION_BUDGET);
}

export function normalizePersistedBudget(value: unknown): NormalizedAutomationBudget {
	const record = isRecord(value) ? value : {};
	return normalizeBudgetRecord(record, undefined);
}

function normalizeBudgetRecord(record: Record<string, unknown>, defaults: NormalizedAutomationBudget | undefined): NormalizedAutomationBudget {
	const timeoutMs = optionalBoundedNumber(record.timeoutMs, 10_000, 7 * 24 * 60 * 60_000, defaults?.timeoutMs);
	const maxTokens = optionalBoundedNumber(record.maxTokens, 1, 100_000_000, defaults?.maxTokens);
	const maxCostUsd = optionalBoundedNumber(record.maxCostUsd, 0.000001, 1_000_000, defaults?.maxCostUsd);
	const maxSteps = optionalBoundedNumber(record.maxSteps, 1, 100_000, defaults?.maxSteps);
	return {
		...(timeoutMs === undefined ? {} : { timeoutMs }),
		...(maxTokens === undefined ? {} : { maxTokens: Math.floor(maxTokens) }),
		...(maxCostUsd === undefined ? {} : { maxCostUsd }),
		...(maxSteps === undefined ? {} : { maxSteps: Math.floor(maxSteps) }),
	};
}

export function normalizeSettings(value: unknown): AutomationSettings {
	const record = isRecord(value) ? value : {};
	return {
		maxConcurrentRuns: Math.floor(boundedNumber(record.maxConcurrentRuns, 1, 1, 8)),
		historyLimit: Math.floor(boundedNumber(record.historyLimit, 200, 20, 2_000)),
		quietWhenClean: typeof record.quietWhenClean === "boolean" ? record.quietWhenClean : true,
	};
}

function normalizeModel(value: unknown): AutomationTask["model"] | undefined {
	if (!isRecord(value)) return undefined;
	const provider = optionalTrimmedString(value.provider, 200);
	const modelId = optionalTrimmedString(value.modelId, 300);
	return provider && modelId ? { provider, modelId } : undefined;
}

export function summarizeTask(task: AutomationTask, now: number): AutomationTaskSummary {
	if (!task.enabled || task.schedule.type !== "cron") return cloneSerializable(task);
	try {
		const next = nextAutomationCronOccurrence(task.schedule.expression, new Date(now));
		return { ...cloneSerializable(task), ...(next ? { nextRunAt: next.getTime() } : {}) };
	} catch {
		return cloneSerializable(task);
	}
}

export function appendRunEvent(events: readonly AutomationRunEvent[], type: AutomationRunEventType, at: number, message?: string): AutomationRunEvent[] {
	return [...events, createRunEvent(type, at, message)].slice(-MAX_RUN_EVENTS);
}

export function createRunEvent(type: AutomationRunEventType, at: number, message?: string): AutomationRunEvent {
	return { id: randomUUID(), type, at, ...(message ? { message } : {}) };
}

export function statusToEventType(status: AutomationRunStatus): AutomationRunEventType {
	if (status === "succeeded") return "completed";
	if (status === "running") return "prompt-accepted";
	return status;
}

function isRunStatus(value: unknown): value is AutomationRunStatus {
	return value === "queued" || value === "starting" || value === "running" || value === "succeeded" || value === "failed" || value === "aborted" || value === "timed-out" || value === "budget-exhausted" || value === "skipped" || value === "interrupted";
}

function isRunTrigger(value: unknown): value is AutomationRun["trigger"] {
	return value === "manual" || value === "schedule" || value === "catch-up";
}

function isEventType(value: unknown): value is AutomationRunEventType {
	return value === "queued" || value === "starting" || value === "session-created" || value === "prompt-accepted" || value === "metrics" || value === "completed" || value === "failed" || value === "aborted" || value === "skipped" || value === "interrupted" || value === "budget-exhausted" || value === "timed-out";
}

function requireTrimmedString(value: unknown, label: string, maxLength: number): string {
	if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required`);
	const trimmed = value.trim();
	if (trimmed.length > maxLength) throw new Error(`${label} is too long`);
	return trimmed;
}

function optionalTrimmedString(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function optionalBoundedNumber(value: unknown, min: number, max: number, fallback: number | undefined): number | undefined {
	if (value === null) return undefined;
	if (value === undefined) return fallback;
	return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function finiteNumber(value: unknown, fallback: number, min: number): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.max(min, value) : fallback;
}

function finiteInteger(value: unknown, fallback: number, min: number): number {
	return Math.floor(finiteNumber(value, fallback, min));
}

function finiteOptional(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cloneSerializable<T>(value: T): T {
	return structuredClone(value) as T;
}
