import type { AgentBackend, ComposerAgentMode } from "./agent";

/**
 * 定时任务可配置的工作模式。
 *
 * 只开放 composer 三态里的普通/计划/目标：imagegen 是独立后端（无 LLM 回合概念，
 * 且 AutomationTask.backend 已排除 imagegen），计划/目标靠 PiDeck 内置扩展在 pi 的
 * input 事件里识别隐藏标记，因此这两个模式要求 pi 后端 + 对应扩展已启用。
 */
export type AutomationTaskMode = Extract<ComposerAgentMode, "normal" | "plan" | "goal">;

/** P0 scheduler supports local-time five-field cron plus explicitly manual tasks. */
export type AutomationSchedule = { type: "cron"; expression: string } | { type: "manual" };

export type AutomationRunTrigger = "manual" | "schedule" | "catch-up";

export type AutomationRunStatus = "queued" | "starting" | "running" | "succeeded" | "failed" | "aborted" | "timed-out" | "budget-exhausted" | "skipped" | "interrupted";

export type AutomationBudget = {
	/**
	 * 单回合硬墙钟上限（ms）。null / 缺省 = 不限（编辑器留空就是不限）；
	 * 外部调用方不给 budget 时由主进程输入层兜底 DEFAULT_AUTOMATION_BUDGET（保守默认）。
	 */
	timeoutMs?: number | null;
	/** 累计输入 + 输出 token 上限（runtime 实报）；null / 缺省 = 不限。 */
	maxTokens?: number | null;
	/** 累计供应商花费上限（runtime 实报）；null / 缺省 = 不限。 */
	maxCostUsd?: number | null;
	/** 单次运行允许的工具执行起始边数；null / 缺省 = 不限。 */
	maxSteps?: number | null;
};

/**
 * 归一化后的预算（null 已被剔除，键缺省即不限）：
 * 任务持久化、运行态、IPC 返回给 UI 的都是此形态（AutomationTask.budget）。
 * 可空输入形态见 AutomationBudget（编辑器/外部入参）。
 */
export type NormalizedAutomationBudget = {
	timeoutMs?: number;
	maxTokens?: number;
	maxCostUsd?: number;
	maxSteps?: number;
};

export type AutomationTask = {
	id: string;
	name: string;
	projectId: string;
	prompt: string;
	schedule: AutomationSchedule;
	enabled: boolean;
	/** Scheduled runs currently support native pi and DSH runtimes. */
	backend?: "pi" | "dsh";
	model?: { provider: string; modelId: string };
	thinkingLevel?: string;
	/**
	 * 工作模式。缺省/未设置等价 "normal"（与旧数据兼容）。
	 * plan 先只读分析出计划；goal 围绕提示词自动连续推进到完成/阻塞。
	 */
	mode?: AutomationTaskMode;
	/** 可选绑定智能体市场里的智能体 id；首次触发时由主进程按 AgentProfileStore 解析角色设定注入会话。 */
	agentId?: string;
	/** 无异常时自动静默：开启后若运行结论为「无发现」，自动标为已读且不弹桌面通知。 */
	quietWhenClean?: boolean;
	/** DSH-only permission preset; pi ignores this field through the existing session contract. */
	permissionPreset?: string;
	/** 归一化后预算：null 已被剔除，键缺省即不限（运行态/持久化统一形态）。 */
	budget: NormalizedAutomationBudget;
	createdAt: number;
	updatedAt: number;
	/** Last cron occurrence acknowledged by the scheduler, including skipped overlaps. */
	lastScheduledAt?: number;
};

/** Renderer-facing task with a local-time next occurrence computed at read time. */
export type AutomationTaskSummary = AutomationTask & {
	nextRunAt?: number;
};

export type AutomationRunEventType = "queued" | "starting" | "session-created" | "prompt-accepted" | "metrics" | "completed" | "failed" | "aborted" | "skipped" | "interrupted" | "budget-exhausted" | "timed-out";

export type AutomationRunEvent = {
	id: string;
	type: AutomationRunEventType;
	at: number;
	message?: string;
};

export type AutomationRun = {
	id: string;
	taskId: string;
	/** Snapshot fields keep run history meaningful after a task is renamed or deleted. */
	taskName: string;
	projectId: string;
	trigger: AutomationRunTrigger;
	status: AutomationRunStatus;
	scheduledFor?: number;
	sessionId?: string;
	agentId?: string;
	runtimeGeneration?: number;
	queuedAt: number;
	startedAt?: number;
	endedAt?: number;
	durationMs?: number;
	updatedAt: number;
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
	stepCount: number;
	changedFiles?: number;
	/** 运行结束时从会话最终助手回复提炼出的可读摘要（供收件箱展示，不取代完整会话）。 */
	summary?: string;
	/** 结论分档：finding = 有发现/需审阅；clean = 明确无异常（配合静默策略降噪）。 */
	outcome?: "finding" | "clean";
	/** 用户（或静默规则）标记该条收件箱结果为已读的时间戳；未设置表示未读。 */
	readAt?: number;
	error?: string;
	skippedReason?: "task-already-running" | "task-disabled";
	budgetReason?: "tokens" | "cost" | "steps";
	events: AutomationRunEvent[];
};

export type AutomationSettings = {
	/** Global run concurrency; task overlap is independently prevented. */
	maxConcurrentRuns: number;
	/** Persisted history cap. Old terminal runs are trimmed first. */
	historyLimit: number;
	/** 全局默认「无异常时自动静默」开关（默认 true）；单个任务可显式覆盖。 */
	quietWhenClean?: boolean;
};

export type AutomationSnapshot = {
	revision: number;
	settings: AutomationSettings;
	tasks: AutomationTaskSummary[];
	runs: AutomationRun[];
};

export type CreateAutomationTaskInput = {
	name: string;
	projectId: string;
	prompt: string;
	schedule: AutomationSchedule;
	enabled?: boolean;
	backend?: "pi" | "dsh";
	model?: { provider: string; modelId: string };
	thinkingLevel?: string;
	/** 工作模式，缺省普通模式；见 AutomationTaskMode。 */
	mode?: AutomationTaskMode;
	/** 绑定智能体 id；更新时传空串或 null 表示解除绑定。 */
	agentId?: string | null;
	/** 无异常时自动静默；更新时传 null 表示恢复沿用全局设置。 */
	quietWhenClean?: boolean | null;
	permissionPreset?: string;
	budget?: Partial<AutomationBudget>;
};

export type UpdateAutomationTaskInput = Partial<CreateAutomationTaskInput>;
export type UpdateAutomationSettingsInput = Partial<AutomationSettings>;

export type AutomationCronPreview = { valid: true; nextRuns: number[] } | { valid: false; error: string };

export type AutomationChangedEvent = {
	revision: number;
};

export type MarkAutomationRunsReadInput = {
	/** 传 "all" 标记全部已结束记录（可按 projectId 过滤），否则只标记指定 runIds。 */
	runIds: string[] | "all";
	read: boolean;
	projectId?: string;
};

export type AutomationDraftProposal = {
	name: string;
	projectId: string;
	prompt: string;
	schedule: AutomationSchedule;
	mode?: AutomationTaskMode;
	agentId?: string;
	quietWhenClean: boolean;
	nextRuns: number[];
	timezone: string;
	/** 若模型生成的 Cron 表达式非法并已回退为默认计划，返回原始表达式供 UI 提醒用户核对。 */
	cronFallbackWarning?: string;
};

export type GenerateAutomationDraftInput = {
	instruction: string;
	projectId?: string;
	preferredModel?: { provider: string; modelId: string };
};

export type GenerateAutomationDraftResult = { ok: true; draft: AutomationDraftProposal } | { ok: false; message: string };

export type RewriteAutomationPromptInput = {
	prompt: string;
	name?: string;
	preferredModel?: { provider: string; modelId: string };
};

export type RewriteAutomationPromptResult = { ok: true; prompt: string } | { ok: false; message: string };

export function isAutomationRunTerminal(status: AutomationRunStatus): boolean {
	return status !== "queued" && status !== "starting" && status !== "running";
}
