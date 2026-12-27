/**
 * SkillSedimentService 的提案构造与被动使用计数辅助模块（零 Electron 依赖）。
 */

import { randomUUID } from "node:crypto";
import { isLocalProject } from "../../shared/projectLocation";
import type { Project } from "../../shared/types";
import { SKILL_SEDIMENT_PROPOSAL_TTL_MS, type SkillSedimentManagedEntry, type SkillSedimentProposal, type SkillSedimentProposalAction, type SkillSedimentReferenceFile, type SkillSedimentResult } from "../../shared/types/skillSediment";
import { defaultTargetKind } from "./sedimentHelpers";
import { buildSedimentDraft, validateReferenceFiles, validateRenderedSkillMarkdown, type ParsedStage1Result, type ParsedStage2Result } from "./sedimentPrompts";
import { computeProposalFingerprint, detectMentionedManagedSkills, isValidSkillSlug, normalizeSkillSlug, type TranscriptMessage } from "./sedimentRules";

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
	const name = normalizeSkillSlug(input.name);
	if (!isValidSkillSlug(name)) return { ok: false, code: "invalid-skill-name" };
	const refCheck = validateReferenceFiles(input.references);
	if (!refCheck.ok) return { ok: false, code: refCheck.code, ...(refCheck.detail ? { detail: refCheck.detail } : {}) };
	const canProject = Boolean(input.project && input.project.kind !== "chat");
	const scope = canProject && input.scope === "project" ? "project" : "global";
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
	if (!mdCheck.ok) return { ok: false, code: mdCheck.code, ...(mdCheck.detail ? { detail: mdCheck.detail } : {}) };
	const action: SkillSedimentProposalAction = input.action === "update" ? "update" : "create";
	const remoteHostId = input.project && !isLocalProject(input.project) ? input.project.locator.hostId : undefined;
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
			...(action === "update" && input.targetSkill ? { targetSkill: normalizeSkillSlug(input.targetSkill) } : {}),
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
			draft: remoteHostId ? { ...draft, references: undefined } : draft,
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
	const stage2 = input.remoteHostId ? { ...input.stage2, references: undefined } : input.stage2;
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

export function incrementMentionedUsage(registry: readonly SkillSedimentManagedEntry[], messages: readonly TranscriptMessage[], now: number): SkillSedimentManagedEntry[] | null {
	const hitIds = new Set(detectMentionedManagedSkills(messages, registry));
	if (hitIds.size === 0) return null;
	return registry.map((entry) => (hitIds.has(entry.id) ? { ...entry, useCount: (entry.useCount ?? 0) + 1, lastUsedAt: now } : entry));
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
		...(input.existingEntry?.lastUsedAt !== undefined ? { lastUsedAt: input.existingEntry.lastUsedAt } : {}),
		createdAt: input.existingEntry?.createdAt ?? input.now,
		updatedAt: input.now,
	};
}
