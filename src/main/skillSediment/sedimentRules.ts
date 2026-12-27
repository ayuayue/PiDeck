/**
 * 技能沉淀纯规则模块（零 Electron 依赖）：
 * slug 规范化、哈希/指纹、技能根快照、冷却退避、5 道自动触发闸门与转录拼接。
 */

import { createHash } from "node:crypto";
import { SKILL_SEDIMENT_COOLDOWN_DAYS, SKILL_SEDIMENT_DISMISS_FINGERPRINT_TTL_MS, SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN, type SkillSedimentManagedEntry, type SkillSedimentReferenceFile } from "../../shared/types/skillSediment";

export const SKILL_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKILL_SLUG_MAX_CHARS = 64;
export const SKILL_REFERENCE_FILENAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}\.(md|txt|json|yaml|yml|sh|ps1)$/;

export const TRANSCRIPT_RECENT_COUNT = 8;
export const TRANSCRIPT_RECENT_ITEM_CHARS = 3000;
export const TRANSCRIPT_EARLY_ITEM_CHARS = 300;
export const TRANSCRIPT_MAX_TOTAL_CHARS = 14_000;

export type TranscriptMessage = {
	messageId?: string;
	role: "user" | "assistant";
	content: string;
	toolCalls?: readonly string[];
};

export type DismissedFingerprintRecord = {
	fingerprint: string;
	dismissedAt: number;
};

export type SkillSnapshotEntry = {
	path: string;
	mtimeMs: number;
	size: number;
};

export type AutoTriggerGateInput = {
	autoProposeEnabled: boolean;
	liteMode: boolean;
	runtimeStopReason?: string;
	lastRole?: "user" | "assistant";
	totalToolCalls: number;
	/** 当前分支含已压缩历史的调用数，仅用于增量水位。 */
	cumulativeToolCalls?: number;
	distinctToolNames: number;
	minToolCalls: number;
	lastAnalyzedToolCalls: number;
	prevSnapshotHash?: string;
	currentSnapshotHash: string;
	hasPendingForSession: boolean;
	isSessionMuted: boolean;
	cooldownUntil: number;
	now: number;
};

export type AutoTriggerGateResult =
	| { allow: true }
	| {
			allow: false;
			reason: "disabled" | "lite-mode" | "not-stopped" | "not-assistant-end" | "below-tool-threshold" | "below-tool-diversity" | "below-watermark" | "skills-modified" | "session-has-pending" | "session-muted" | "cooldown-active";
			advanceWatermark?: boolean;
	  };

/** 规范化换行后计算 sha256，保证 Windows/POSIX 哈希一致。 */
export function computeSha256(text: string): string {
	return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

/** 校验 references/ 下的文件名（禁路径分隔符与 ..）。 */
export function isValidReferenceFilename(filename: string): boolean {
	if (typeof filename !== "string") return false;
	if (filename.includes("..") || filename.includes("/") || filename.includes("\\")) return false;
	return SKILL_REFERENCE_FILENAME_RE.test(filename);
}

/**
 * 计算审批绑定哈希：无 references 时退化为 computeSha256(markdown)，完全兼容 Phase 1。
 * 有 references 时按 filename 升序拼接，保证任何附件增删改都会触发哈希失配。
 */
export function computeApprovalHash(markdown: string, references?: readonly SkillSedimentReferenceFile[]): string {
	if (!references || references.length === 0) return computeSha256(markdown);
	const normalizedMd = markdown.replace(/\r\n/g, "\n");
	const sorted = [...references].sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
	const parts = [normalizedMd, ...sorted.map((ref) => `\0REF:${ref.filename}\0${ref.content.replace(/\r\n/g, "\n")}`)];
	return computeSha256(parts.join("\n"));
}

export function isValidSkillSlug(slug: string): boolean {
	return slug.length > 0 && slug.length <= SKILL_SLUG_MAX_CHARS && SKILL_SLUG_RE.test(slug);
}

/** 将任意标题转为合法的 kebab-case slug（不可转换时返回空串）。 */
export function normalizeSkillSlug(raw: string): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
	return cleaned.slice(0, SKILL_SLUG_MAX_CHARS).replace(/-$/g, "");
}

/** 拒绝/查重指纹：基于规范化 name + description。 */
export function computeProposalFingerprint(name: string, description: string): string {
	const normalizedName = name.trim().toLowerCase();
	const normalizedDesc = description.replace(/\s+/g, " ").trim().toLowerCase();
	return computeSha256(`${normalizedName}|${normalizedDesc}`);
}

/** 计算技能根文件快照哈希：用于判断本轮用户/主 agent 是否修改过技能目录。 */
export function computeSkillRootsSnapshotHash(entries: readonly SkillSnapshotEntry[]): string {
	const lines = entries.map((entry) => `${entry.path.replace(/\\/g, "/")}|${Math.round(entry.mtimeMs)}|${entry.size}`).sort();
	return computeSha256(lines.join("\n"));
}

/** 全局连续忽略退避阶梯：[1, 3, 7, 14, 30] 天。 */
export function nextCooldownUntil(consecutiveDismisses: number, now: number): number {
	const count = Math.floor(consecutiveDismisses);
	if (count <= 0) return 0;
	const idx = Math.min(count - 1, SKILL_SEDIMENT_COOLDOWN_DAYS.length - 1);
	return now + SKILL_SEDIMENT_COOLDOWN_DAYS[idx] * 24 * 60 * 60_000;
}

/** 30 天内命中拒绝指纹返回 true。 */
export function isFingerprintDismissed(records: readonly DismissedFingerprintRecord[], fingerprint: string, now: number): boolean {
	if (!fingerprint) return false;
	for (const record of records) {
		if (record.fingerprint !== fingerprint) continue;
		if (now - record.dismissedAt < SKILL_SEDIMENT_DISMISS_FINGERPRINT_TTL_MS) return true;
	}
	return false;
}

function clampMinToolCalls(value: number): number {
	if (!Number.isFinite(value)) return 8;
	return Math.min(SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, Math.max(SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN, Math.round(value)));
}

/**
 * 评估自动提案的 5 道零成本本地闸门。
 * 注意：skills-modified 会标记 advanceWatermark=true，避免下一轮继续为同一轮手动改动反复检查。
 */
export function evaluateAutoTriggerGate(input: AutoTriggerGateInput): AutoTriggerGateResult {
	if (!input.autoProposeEnabled) return { allow: false, reason: "disabled" };
	if (input.liteMode) return { allow: false, reason: "lite-mode" };
	if (input.runtimeStopReason !== undefined && input.runtimeStopReason !== "stop") {
		return { allow: false, reason: "not-stopped" };
	}
	if (input.lastRole !== "assistant") return { allow: false, reason: "not-assistant-end" };

	const minTools = clampMinToolCalls(input.minToolCalls);
	if (input.totalToolCalls < minTools) return { allow: false, reason: "below-tool-threshold" };
	if (input.distinctToolNames < 2) return { allow: false, reason: "below-tool-diversity" };

	const last = Math.max(0, Math.floor(input.lastAnalyzedToolCalls));
	const cumulative = input.cumulativeToolCalls ?? input.totalToolCalls;
	if (last > 0 && cumulative - last < Math.max(minTools, last)) {
		return { allow: false, reason: "below-watermark" };
	}

	if (input.prevSnapshotHash && input.currentSnapshotHash !== input.prevSnapshotHash) {
		return { allow: false, reason: "skills-modified", advanceWatermark: true };
	}

	if (input.hasPendingForSession) return { allow: false, reason: "session-has-pending" };
	if (input.isSessionMuted) return { allow: false, reason: "session-muted" };
	if (input.cooldownUntil > 0 && input.now < input.cooldownUntil) return { allow: false, reason: "cooldown-active" };

	return { allow: true };
}

function clipText(text: string, limit: number): string {
	const trimmed = text.trim();
	if (trimmed.length <= limit) return trimmed;
	return `${trimmed.slice(0, limit)}…`;
}

function formatTranscriptLine(message: TranscriptMessage, textLimit: number): string {
	const label = message.role === "user" ? "用户" : "助手";
	const body = clipText(message.content, textLimit);
	const tools = message.toolCalls?.length ? ` [tools] ${message.toolCalls.join(" ")}` : "";
	if (!body && !tools) return "";
	return `${label}：${body}${tools}`;
}

/**
 * 拼接喂给复盘模型的会话转录：
 * - 最近 8 条保留全文（单条截 3000 字符）；
 * - 更早消息保留 300 字符摘要 + 完整 [tools] 工具名；
 * - 总长上限 14,000 字符，超限优先从早期段头部裁剪。
 */
export function buildSedimentTranscript(messages: readonly TranscriptMessage[], options?: { recentCount?: number; recentChars?: number; earlyChars?: number; maxTotalChars?: number }): string {
	const recentCount = options?.recentCount ?? TRANSCRIPT_RECENT_COUNT;
	const recentChars = options?.recentChars ?? TRANSCRIPT_RECENT_ITEM_CHARS;
	const earlyChars = options?.earlyChars ?? TRANSCRIPT_EARLY_ITEM_CHARS;
	const maxTotalChars = options?.maxTotalChars ?? TRANSCRIPT_MAX_TOTAL_CHARS;

	if (!messages.length) return "";
	const splitAt = Math.max(0, messages.length - recentCount);
	const earlyLines: string[] = [];
	const recentLines: string[] = [];
	for (let i = 0; i < messages.length; i += 1) {
		const isRecent = i >= splitAt;
		const line = formatTranscriptLine(messages[i], isRecent ? recentChars : earlyChars);
		if (!line) continue;
		if (isRecent) recentLines.push(line);
		else earlyLines.push(line);
	}
	const recentText = recentLines.join("\n\n");
	if (recentText.length >= maxTotalChars) {
		return `…（前文省略）\n${recentText.slice(recentText.length - maxTotalChars)}`;
	}
	if (!earlyLines.length) return recentText;
	const joinedEarly = earlyLines.join("\n\n");
	const full = `${joinedEarly}\n\n${recentText}`;
	if (full.length <= maxTotalChars) return full;

	const prefix = "…（前文省略）\n";
	const earlyBudget = maxTotalChars - recentText.length - prefix.length - 2;
	if (earlyBudget <= 0) return `${prefix}${recentText}`;
	return `${prefix}${joinedEarly.slice(joinedEarly.length - earlyBudget)}\n\n${recentText}`;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 识别会话文本中被引用到的活跃受管技能（用于被动使用计数，绝不触发写盘）。 */
export function detectMentionedManagedSkills(messages: readonly TranscriptMessage[], entries: readonly SkillSedimentManagedEntry[]): string[] {
	const active = entries.filter((entry) => !entry.archivedAt && entry.name.trim().length > 0);
	if (active.length === 0 || messages.length === 0) return [];
	const haystack = messages
		.map((msg) => msg.content)
		.join("\n")
		.toLowerCase();
	if (!haystack) return [];
	const matched: string[] = [];
	for (const entry of active) {
		const slug = escapeRegExp(entry.name.trim().toLowerCase());
		const re = new RegExp(`(?:/skill:${slug}(?![a-z0-9-])|(?:\\.agents|\\.pi)?/skills/${slug}(?:/skill\\.md|(?![a-z0-9-])))`, "i");
		if (re.test(haystack)) matched.push(entry.id);
	}
	return matched;
}
