/**
 * SkillSedimentService 的提案构造与被动使用计数辅助模块（零 Electron 依赖）。
 */

import { randomUUID } from "node:crypto";
import { isLocalProject } from "../../shared/projectLocation";
import type { Project } from "../../shared/types";
import { SKILL_SEDIMENT_PROPOSAL_TTL_MS, type SkillSedimentManagedEntry, type SkillSedimentProposal, type SkillSedimentProposalAction, type SkillSedimentReferenceFile, type SkillSedimentResult } from "../../shared/types/skillSediment";
import { scanSkillContent } from "./contentScan";
import { defaultTargetKind } from "./sedimentHelpers";
import { buildSedimentDraft, validateReferenceFiles, validateRenderedSkillMarkdown, type ParsedStage1Result, type ParsedStage2Result } from "./sedimentPrompts";
import { computeProposalFingerprint, computeSha256, detectMentionedManagedSkills, isValidSkillSlug, normalizeSkillSlug, type TranscriptMessage } from "./sedimentRules";

/** 写提案前也要检查摘要、证据与会被单独保存的结构化字段，不能只扫最终 Markdown。 */
export function validateModelProposal(proposal: SkillSedimentProposal): void {
	const { draft } = proposal;
	const fields = [proposal.name, proposal.description, proposal.reason, proposal.targetSkill, ...proposal.evidenceQuotes.map((item) => item.quote)];
	if (draft) {
		fields.push(draft.name, draft.description, draft.whenToUse, ...(draft.procedure ?? []), ...(draft.pitfalls ?? []), ...(draft.verification ?? []), draft.markdown, draft.baseContent);
		const refs = validateReferenceFiles(draft.references, Boolean(proposal.remoteHostId));
		if (!refs.ok) throw new Error(refs.code.startsWith("content-") ? refs.code : "reference-invalid");
	}
	for (const field of fields) {
		if (field === undefined) continue;
		const issue = scanSkillContent(field);
		if (issue) throw new Error(issue.code);
	}
}

export function buildMcpSkillProposal(input: {
	name: string;
	description: string;
	whenToUse: string;
	procedure: string[];
	pitfalls?: string[];
	verification?: string[];
	scope?: "project" | "global";
	projectId?: string;
	action?: SkillSedimentProposalAction;
	targetSkill?: string;
	reason?: string;
	references?: SkillSedimentReferenceFile[];
	project?: Project;
	now: number;
}): SkillSedimentResult<SkillSedimentProposal> {
	if (input.scope === "project" || input.projectId !== undefined) {
		if (typeof input.projectId !== "string" || !input.projectId.trim() || input.project?.id !== input.projectId || input.project.missing) return { ok: false, code: "project-missing" };
		if (input.scope === "project" && input.project.kind === "chat") return { ok: false, code: "chat-project-unsupported" };
	}
	// slug 归一和 YAML 转义可能破坏凭据形态，原字段也要先检查。
	const issue = scanSkillContent(input.name) ?? scanSkillContent(input.description) ?? (input.reason?.trim() ? scanSkillContent(input.reason) : null);
	if (issue) return { ok: false, code: issue.code };
	const name = normalizeSkillSlug(input.name);
	if (!isValidSkillSlug(name)) return { ok: false, code: "invalid-skill-name" };
	const remoteHostId = input.project && !isLocalProject(input.project) ? input.project.locator.hostId : undefined;
	const refCheck = validateReferenceFiles(input.references, Boolean(remoteHostId));
	if (!refCheck.ok) return { ok: false, code: refCheck.code };
	const canProject = Boolean(input.project && input.project.kind !== "chat");
	const scope = input.scope ?? "global";
	const draft = buildSedimentDraft({
		name,
		description: input.description.replace(/\s+/g, " ").trim(),
		whenToUse: input.whenToUse.trim(),
		procedure: input.procedure.map((s) => s.trim()).filter(Boolean),
		pitfalls: (input.pitfalls ?? []).map((s) => s.trim()).filter(Boolean),
		verification: (input.verification ?? []).map((s) => s.trim()).filter(Boolean),
		...(refCheck.files.length > 0 ? { references: refCheck.files } : {}),
	});
	const mdCheck = validateRenderedSkillMarkdown(name, draft.markdown);
	if (!mdCheck.ok) return { ok: false, code: mdCheck.code };
	const action: SkillSedimentProposalAction = input.action === "update" ? "update" : "create";
	if (action === "update" && input.targetSkill && normalizeSkillSlug(input.targetSkill) !== name) return { ok: false, code: "frontmatter-name-mismatch" };
	return {
		ok: true,
		value: {
			id: randomUUID(),
			action,
			status: "ready",
			confidence: "medium",
			scope,
			suggestedTargetKind: defaultTargetKind(scope, canProject),
			name,
			description: draft.description,
			reason: input.reason?.trim() || draft.description,
			...(action === "update" ? { targetSkill: name } : {}),
			sessionId: input.projectId ? `mcp:${input.projectId}` : "mcp:global",
			backend: "pi",
			sourceKind: "mcp",
			...(remoteHostId ? { remoteHostId } : {}),
			...(input.projectId ? { projectId: input.projectId } : {}),
			evidenceQuotes: [],
			fingerprint: computeProposalFingerprint(name, draft.description),
			createdAt: input.now,
			updatedAt: input.now,
			expiresAt: input.now + SKILL_SEDIMENT_PROPOSAL_TTL_MS,
			draft,
		},
	};
}

export function buildReadyProposalFromStages(input: {
	stage1: Exclude<ParsedStage1Result, { decision: "skip" }>;
	stage2: ParsedStage2Result;
	baseInfo?: { content: string; hash: string };
	sessionId: string;
	backend: "pi" | "dsh" | "acp" | "memory";
	sourceKind: "session" | "memory";
	projectId?: string;
	sessionTitle?: string;
	remoteHostId?: string;
	canProject: boolean;
	now: number;
}): SkillSedimentProposal {
	const { stage2 } = input;
	if (input.remoteHostId && stage2.references?.length) throw new Error("remote-references-unsupported");
	const scope = input.canProject ? input.stage1.scope : "global";
	return {
		id: randomUUID(),
		action: input.stage1.decision,
		status: "ready",
		confidence: input.stage1.confidence,
		scope,
		suggestedTargetKind: defaultTargetKind(scope, input.canProject),
		name: stage2.name,
		description: stage2.description,
		reason: input.stage1.reason,
		...(input.stage1.targetSkill ? { targetSkill: input.stage1.targetSkill } : {}),
		sessionId: input.sessionId,
		backend: input.backend,
		sourceKind: input.sourceKind,
		...(input.remoteHostId ? { remoteHostId: input.remoteHostId } : {}),
		...(input.projectId ? { projectId: input.projectId } : {}),
		...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
		evidenceQuotes: input.stage1.evidenceQuotes,
		fingerprint: computeProposalFingerprint(stage2.name, stage2.description),
		createdAt: input.now,
		updatedAt: input.now,
		expiresAt: input.now + SKILL_SEDIMENT_PROPOSAL_TTL_MS,
		draft: buildSedimentDraft(stage2, input.baseInfo),
	};
}

/** 按位置、技能、会话和消息去重。只保留摘要，最多覆盖最近两个转录窗口。 */
export function incrementMentionedUsage(registry: readonly SkillSedimentManagedEntry[], messages: readonly TranscriptMessage[], now: number, sessionId: string, projectId?: string, hostId?: string): SkillSedimentManagedEntry[] | null {
	const visible = registry.filter((entry) => !entry.archivedAt && entry.hostId === hostId && (entry.scope === "global" || entry.projectId === projectId));
	if (!visible.length) return null;
	const keys = new Map<string, Set<string>>();
	for (const [index, msg] of messages.entries()) {
		if (!/\/(?:skill:|skills\/)/i.test(msg.content)) continue;
		const key = computeSha256(JSON.stringify([sessionId, msg.messageId ?? [index, msg.role, msg.content]]));
		for (const id of detectMentionedManagedSkills([msg], visible)) {
			const set = keys.get(id) ?? new Set<string>();
			set.add(key);
			keys.set(id, set);
		}
	}
	if (!keys.size) return null;
	let changed = false;
	const updated = registry.map((entry) => {
		const hits = keys.get(entry.id);
		if (!hits) return entry;
		const seen = new Set(entry.usageMessageKeys ?? []);
		const added = [...hits].filter((key) => !seen.has(key));
		if (!added.length) return entry;
		changed = true;
		return { ...entry, usageMessageKeys: [...seen, ...added].slice(-4000), useCount: (entry.useCount ?? 0) + added.length, lastUsedAt: now };
	});
	return changed ? updated : null;
}

export function buildPendingBriefProposal(input: { stage1: Exclude<ParsedStage1Result, { decision: "skip" }>; sessionId: string; backend: "pi" | "dsh" | "acp" | "memory"; projectId?: string; sessionTitle?: string; remoteHostId?: string; canProject: boolean; fingerprint: string; now: number }): SkillSedimentProposal {
	const scope = input.canProject ? input.stage1.scope : "global";
	return {
		id: randomUUID(),
		action: input.stage1.decision,
		status: "pending-brief",
		confidence: input.stage1.confidence,
		scope,
		suggestedTargetKind: defaultTargetKind(scope, input.canProject),
		name: input.stage1.name,
		description: input.stage1.description,
		reason: input.stage1.reason,
		...(input.stage1.targetSkill ? { targetSkill: input.stage1.targetSkill } : {}),
		sessionId: input.sessionId,
		backend: input.backend,
		sourceKind: "session",
		...(input.remoteHostId ? { remoteHostId: input.remoteHostId } : {}),
		...(input.projectId ? { projectId: input.projectId } : {}),
		...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
		evidenceQuotes: input.stage1.evidenceQuotes,
		fingerprint: input.fingerprint,
		createdAt: input.now,
		updatedAt: input.now,
		expiresAt: input.now + SKILL_SEDIMENT_PROPOSAL_TTL_MS,
	};
}

export function buildManagedEntryRecord(input: {
	existingEntry?: SkillSedimentManagedEntry;
	name: string;
	path: string;
	scope: "project" | "global";
	targetKind: SkillSedimentManagedEntry["targetKind"];
	projectId?: string;
	remoteHostId?: string;
	sourceSessionId: string;
	contentHash: string;
	writtenRefs?: string[];
	now: number;
}): SkillSedimentManagedEntry {
	return {
		id: input.existingEntry?.id ?? randomUUID(),
		name: input.name,
		path: input.path,
		scope: input.scope,
		targetKind: input.targetKind,
		...(input.scope === "project" && input.projectId ? { projectId: input.projectId } : {}),
		...(input.remoteHostId ? { hostId: input.remoteHostId } : {}),
		sourceSessionId: input.sourceSessionId,
		contentHash: input.contentHash,
		...(input.writtenRefs?.length ? { references: input.writtenRefs } : {}),
		useCount: input.existingEntry?.useCount ?? 0,
		usageMessageKeys: input.existingEntry?.usageMessageKeys,
		...(input.existingEntry?.lastUsedAt !== undefined ? { lastUsedAt: input.existingEntry.lastUsedAt } : {}),
		createdAt: input.existingEntry?.createdAt ?? input.now,
		updatedAt: input.now,
	};
}
