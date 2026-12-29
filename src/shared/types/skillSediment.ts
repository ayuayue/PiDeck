/**
 * 技能沉淀（Skill Sedimentation）共享契约与设置子契约。
 *
 * 设计真源：docs/skill-sedimentation-plan.md。
 * 纯契约层：不反向 import 任何运行时层。
 */

export const SKILL_SEDIMENT_MIN_TOOL_CALLS_DEFAULT = 8;
export const SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN = 3;
export const SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX = 50;
export const SKILL_SEDIMENT_MAX_BODY_BYTES = 8 * 1024;
export const SKILL_SEDIMENT_MAX_BODY_LINES = 200;
export const SKILL_SEDIMENT_MAX_REFERENCES = 4;
export const SKILL_SEDIMENT_MAX_REFERENCE_BYTES = 16 * 1024;
export const SKILL_SEDIMENT_MAX_REFERENCE_LINES = 400;
export const SKILL_SEDIMENT_PROPOSAL_TTL_MS = 14 * 24 * 60 * 60_000;
export const SKILL_SEDIMENT_DISMISS_FINGERPRINT_TTL_MS = 30 * 24 * 60 * 60_000;
export const SKILL_SEDIMENT_MAX_PROPOSALS = 100;
export const SKILL_SEDIMENT_MAX_DISMISSED_FINGERPRINTS = 500;
export const SKILL_SEDIMENT_COOLDOWN_DAYS = [1, 3, 7, 14, 30] as const;

/** 允许写入的技能目录白名单；永不包含随包只读的 pideck-global。 */
export const SKILL_TARGET_KINDS = ["project-agents", "project-pi", "global-agents", "global-pi"] as const;
export type SkillTargetKind = (typeof SKILL_TARGET_KINDS)[number];

export type SkillSedimentModelRef = {
	provider: string;
	modelId: string;
};

export type SkillSedimentSettings = {
	autoProposeEnabled: boolean;
	minToolCalls: number;
	model: SkillSedimentModelRef | null;
};

/**
 * 解析项目是否开启「自动发现」：
 * 项目显式覆盖 > 父项目（worktree）显式覆盖 > 全局默认。
 * 只决定自动提案；手动沉淀始终可用，liteMode/后端能力等闸门由调用方另行判断。
 */
export function resolveSkillSedimentAutoEnabled(input: { globalDefault: boolean; projectOverride?: boolean | null; parentOverride?: boolean | null }): boolean {
	if (typeof input.projectOverride === "boolean") return input.projectOverride;
	if (typeof input.parentOverride === "boolean") return input.parentOverride;
	return input.globalDefault === true;
}

export function createDefaultSkillSedimentSettings(): SkillSedimentSettings {
	return {
		autoProposeEnabled: false,
		minToolCalls: SKILL_SEDIMENT_MIN_TOOL_CALLS_DEFAULT,
		model: null,
	};
}

export type SkillSedimentProposalAction = "create" | "update";
export type SkillSedimentProposalStatus = "pending-brief" | "materializing" | "ready" | "approved" | "dismissed" | "expired";
export type SkillSedimentHistoryStatus = Extract<SkillSedimentProposalStatus, "dismissed" | "expired" | "approved">;
export function isSkillSedimentHistory(status: unknown): status is SkillSedimentHistoryStatus {
	return status === "dismissed" || status === "expired" || status === "approved";
}
export function isActiveProposal(p: SkillSedimentProposal): boolean {
	return p.status === "pending-brief" || p.status === "materializing" || p.status === "ready";
}
export type SkillSedimentConfidence = "high" | "medium" | "low";

export type SkillSedimentEvidenceQuote = {
	quote: string;
	turnRange?: [number, number];
};

export type SkillSedimentReferenceFile = {
	filename: string;
	content: string;
};

export type SkillSedimentDraft = {
	name: string;
	description: string;
	whenToUse: string;
	procedure: string[];
	pitfalls: string[];
	verification: string[];
	markdown: string;
	approvalHash: string;
	baseHash?: string;
	baseContent?: string;
	/** 主进程签发的本次更新预览，旧草稿打开时补齐。null 表示附件原先不存在。 */
	previewId?: string;
	basePath?: string;
	baseReferenceHashes?: Record<string, string | null>;
	references?: SkillSedimentReferenceFile[];
};

export type SkillSedimentProposal = {
	id: string;
	action: SkillSedimentProposalAction;
	status: SkillSedimentProposalStatus;
	confidence: SkillSedimentConfidence;
	scope: "project" | "global";
	suggestedTargetKind: SkillTargetKind;
	name: string;
	description: string;
	reason: string;
	targetSkill?: string;
	sessionId: string;
	backend: "pi" | "dsh" | "acp" | "memory";
	sourceKind?: "session" | "memory" | "mcp";
	/** 旧提案无此字段。自动摘要再次请求模型时必须能核对生成它的有效上下文。 */
	discovery?: { version: string; messageCount: number; lastMessageId?: string; managedId?: string; contentHash?: string };
	/** 仅保存位置标识的摘要，项目重定位后拒绝沿用旧批准。 */
	projectVersion?: string;
	manual?: boolean;
	remoteHostId?: string;
	projectId?: string;
	sessionTitle?: string;
	evidenceQuotes: SkillSedimentEvidenceQuote[];
	fingerprint: string;
	createdAt: number;
	updatedAt: number;
	expiresAt: number;
	draft?: SkillSedimentDraft;
	savedPath?: string;
	savedTargetKind?: SkillTargetKind;
};

export type SkillSedimentManagedEntry = {
	id: string;
	name: string;
	path: string;
	scope: "project" | "global";
	targetKind: SkillTargetKind;
	projectId?: string;
	sourceSessionId?: string;
	contentHash: string;
	references?: string[];
	useCount?: number;
	/** 最近已计数的会话/消息摘要，不保存原文。 */
	usageMessageKeys?: string[];
	lastUsedAt?: number;
	archivedAt?: number;
	archivePath?: string;
	hostId?: string;
	createdAt: number;
	updatedAt: number;
};

export type SkillSedimentStatus = {
	running: boolean;
	runningKind: "auto" | "manual" | null;
	autoProposeEnabled: boolean;
	minToolCalls: number;
	pendingCount: number;
	consecutiveDismisses: number;
	cooldownUntil: number;
	mutedSessionCount: number;
	lastRunAt: number | null;
	lastSkipReason: string | null;
};

export type SkillSedimentListFilter = {
	status?: SkillSedimentProposalStatus | "active" | "all";
	sessionId?: string;
};

export type SkillSedimentApproveInput = {
	proposalId: string;
	targetKind: SkillTargetKind;
	name: string;
	markdown: string;
	approvalHash: string;
	expectedBaseHash?: string;
	previewId?: string;
	confirmUnmanagedOverwrite?: boolean;
	references?: SkillSedimentReferenceFile[];
};

export type SkillSedimentApproveOutcome = {
	proposal: SkillSedimentProposal;
	managed: SkillSedimentManagedEntry;
	path: string;
	canReloadPi: boolean;
};

export type SkillSedimentProposeFromMemoryInput = {
	projectId?: string;
};

export type SkillSedimentChangedEvent = {
	reason: "proposal-created" | "proposal-updated" | "proposal-approved" | "proposal-dismissed" | "proposal-deleted" | "sessions-unmuted" | "managed-archived" | "managed-restored" | "status-changed" | "cooldown-reset";
	proposalId?: string;
	sessionId?: string;
};

export type SkillSedimentResult<T> = { ok: true; value: T } | { ok: false; code: string; detail?: string };
