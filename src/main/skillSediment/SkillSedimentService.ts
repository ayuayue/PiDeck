/**
 * 技能沉淀编排服务（无 Electron 依赖，全依赖端口注入）。
 *
 * 职责：
 * - 回合结算自动触发（仅 Stage 1，省 token；受 5 道本地闸门 + 退避冷却控制）；
 * - 手动触发（可抢占在途自动任务，Stage 1 → Stage 2 直出完整预览）；
 * - 按需物化（materialize：待审 brief → Stage 2 草稿）；
 * - 确定性批准落盘（approve：调用 writeSedimentSkill、更新 registry、清零冷却）；
 * - 忽略（dismiss：幂等写入指纹墓碑、会话禁提、推进全局退避阶梯）。
 */

import { randomUUID } from "node:crypto";
import { isLocalProject } from "../../shared/projectLocation";
import {
	SKILL_SEDIMENT_PROPOSAL_TTL_MS,
	type SkillSedimentApproveInput,
	type SkillSedimentApproveOutcome,
	type SkillSedimentChangedEvent,
	type SkillSedimentListFilter,
	type SkillSedimentManagedEntry,
	type SkillSedimentProposal,
	type SkillSedimentResult,
	type SkillSedimentStatus,
} from "../../shared/types/skillSediment";
import type { AgentBackend, AppSettings, Project, SessionRecord } from "../../shared/types";
import { defaultTargetKind, describeError, isActiveProposal, normalizePathKey, readExistingSkillBase, targetFileForKind } from "./sedimentHelpers";
import { buildSedimentDraft, buildStage1UserPrompt, buildStage2UserPrompt, parseStage1Output, parseStage2Output, SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT, SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT, type ExistingSkillSummary } from "./sedimentPrompts";
import { buildSedimentTranscript, computeProposalFingerprint, evaluateAutoTriggerGate, isFingerprintDismissed, nextCooldownUntil } from "./sedimentRules";
import { SedimentStore, type SedimentStoreLogger } from "./sedimentStore";
import { readSessionTranscript, type SessionTranscriptSnapshot } from "./sessionTranscriptReader";
import { writeSedimentSkill, type SkillWriterRoots } from "./skillWriter";

export { targetFileForKind };

export type SkillSedimentServiceDeps = {
	root: string;
	getSettings: () => AppSettings;
	getSessionRecord: (sessionId: string) => SessionRecord | undefined;
	getProject: (projectId: string) => Project | undefined;
	resolveSessionFile: (record: SessionRecord, project: Project | undefined) => { backend: "pi" | "acp" | "dsh"; filePath: string } | null;
	resolveTargetRoots: (project: Project | undefined) => SkillWriterRoots;
	isProjectTrusted: (project: Project) => Promise<boolean>;
	listExistingSkills: (projectId: string | undefined, registry: readonly SkillSedimentManagedEntry[]) => Promise<Array<ExistingSkillSummary & { path: string }>>;
	snapshotSkillRoots: (projectId: string | undefined) => Promise<string>;
	complete: (sessionId: string, input: { systemPrompt: string; text: string }) => Promise<string>;
	cancelCompletion: () => void;
	invalidateSkillCache: () => void;
	canReloadPiSession: (sessionId: string) => boolean;
	emitChanged: (event: SkillSedimentChangedEvent) => void;
	logger?: SedimentStoreLogger & { info: (message: string, meta?: Record<string, unknown>) => void };
	now?: () => number;
};

export class SkillSedimentService {
	private readonly store: SedimentStore;
	private readonly now: () => number;
	private runningKind: "auto" | "manual" | null = null;
	private runGeneration = 0;

	constructor(private readonly deps: SkillSedimentServiceDeps) {
		this.now = deps.now ?? (() => Date.now());
		this.store = new SedimentStore(deps.root, deps.logger, this.now);
	}

	status(): SkillSedimentStatus {
		const settings = this.deps.getSettings().skillSediment;
		const state = this.store.readState();
		const proposals = this.store.readProposals();
		return {
			running: this.runningKind !== null,
			runningKind: this.runningKind,
			autoProposeEnabled: settings?.autoProposeEnabled === true,
			minToolCalls: settings?.minToolCalls ?? 8,
			pendingCount: proposals.filter(isActiveProposal).length,
			consecutiveDismisses: state.consecutiveDismisses,
			cooldownUntil: state.cooldownUntil,
			mutedSessionCount: state.mutedSessions.length,
			lastRunAt: state.lastRunAt,
			lastSkipReason: state.lastSkipReason,
		};
	}

	list(filter?: SkillSedimentListFilter): SkillSedimentProposal[] {
		let proposals = this.store.readProposals();
		if (filter?.sessionId) proposals = proposals.filter((item) => item.sessionId === filter.sessionId);
		const status = filter?.status ?? "all";
		if (status === "active") proposals = proposals.filter(isActiveProposal);
		else if (status !== "all") proposals = proposals.filter((item) => item.status === status);
		return [...proposals].sort((a, b) => b.updatedAt - a.updatedAt);
	}

	listManaged(): SkillSedimentManagedEntry[] {
		return this.store.readRegistry().sort((a, b) => b.updatedAt - a.updatedAt);
	}

	cancel(): void {
		if (this.runningKind === null) return;
		this.runGeneration += 1;
		this.runningKind = null;
		this.deps.cancelCompletion();
		this.deps.emitChanged({ reason: "status-changed" });
	}

	resetCooldown(sessionId?: string): SkillSedimentStatus {
		const state = this.store.readState();
		state.consecutiveDismisses = 0;
		state.cooldownUntil = 0;
		if (sessionId) state.mutedSessions = state.mutedSessions.filter((id) => id !== sessionId);
		this.store.writeState(state);
		this.deps.emitChanged({ reason: "cooldown-reset", ...(sessionId ? { sessionId } : {}) });
		return this.status();
	}

	/** 回合结算自动入口（只做 Stage 1，失败不推进水位，绝不抛错）。 */
	async handleAgentSettled(input: { sessionId: string; backend: AgentBackend; projectId?: string; stopReason?: string }): Promise<{ ran: boolean; reason?: string; proposalId?: string }> {
		if (this.runningKind !== null) return { ran: false, reason: "busy" };
		const settings = this.deps.getSettings();
		if (!settings.skillSediment?.autoProposeEnabled || settings.liteMode) return { ran: false, reason: settings.liteMode ? "lite-mode" : "disabled" };

		const loaded = this.loadReadableSession(input.sessionId);
		if (!loaded.ok) return { ran: false, reason: loaded.code };
		const { record, project, resolved, snapshot } = loaded;

		const ts = this.now();
		const state = this.store.readState();
		const proposals = this.store.readProposals();
		const prevSession = state.sessions[input.sessionId];
		const currentSnapshotHash = await this.deps.snapshotSkillRoots(record.projectId);
		const gate = evaluateAutoTriggerGate({
			autoProposeEnabled: settings.skillSediment.autoProposeEnabled,
			liteMode: settings.liteMode,
			runtimeStopReason: input.stopReason ?? snapshot.lastAssistantStopReason,
			lastRole: snapshot.lastRole,
			totalToolCalls: snapshot.totalToolCalls,
			distinctToolNames: snapshot.distinctToolNames,
			minToolCalls: settings.skillSediment.minToolCalls,
			lastAnalyzedToolCalls: prevSession?.lastAnalyzedToolCalls ?? 0,
			prevSnapshotHash: prevSession?.skillSnapshotHash,
			currentSnapshotHash,
			hasPendingForSession: proposals.some((item) => item.sessionId === input.sessionId && isActiveProposal(item)),
			isSessionMuted: state.mutedSessions.includes(input.sessionId),
			cooldownUntil: state.cooldownUntil,
			now: ts,
		});
		if (!gate.allow) {
			if (gate.advanceWatermark) {
				state.sessions[input.sessionId] = { lastAnalyzedToolCalls: snapshot.totalToolCalls, skillSnapshotHash: currentSnapshotHash, lastCheckedAt: ts };
				state.lastSkipReason = gate.reason;
				this.store.writeState(state);
			}
			return { ran: false, reason: gate.reason };
		}

		const gen = this.beginRun("auto");
		try {
			const existingSkills = await this.deps.listExistingSkills(record.projectId, this.store.readRegistry());
			const raw = await this.deps.complete(input.sessionId, {
				systemPrompt: SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT,
				text: buildStage1UserPrompt({ transcript: buildSedimentTranscript(snapshot.messages), existingSkills, projectName: project?.name }),
			});
			if (gen !== this.runGeneration) return { ran: false, reason: "preempted" };

			const parsed = parseStage1Output(raw);
			const nextState = this.store.readState();
			nextState.lastRunAt = this.now();
			if (!parsed) {
				nextState.lastSkipReason = "invalid-model-output";
				this.store.writeState(nextState);
				this.deps.logger?.warn("skill-sediment stage1 returned invalid JSON", { sessionId: input.sessionId });
				return { ran: true, reason: "invalid-model-output" };
			}
			nextState.sessions[input.sessionId] = { lastAnalyzedToolCalls: snapshot.totalToolCalls, skillSnapshotHash: currentSnapshotHash, lastCheckedAt: nextState.lastRunAt };
			if (parsed.decision === "skip") {
				nextState.lastSkipReason = parsed.reason;
				this.store.writeState(nextState);
				return { ran: true, reason: "skip" };
			}
			const fingerprint = computeProposalFingerprint(parsed.name, parsed.description);
			if (isFingerprintDismissed(nextState.dismissedFingerprints, fingerprint, nextState.lastRunAt)) {
				nextState.lastSkipReason = "dismissed-fingerprint";
				this.store.writeState(nextState);
				return { ran: true, reason: "dismissed-fingerprint" };
			}
			if (parsed.decision === "update") {
				const target = existingSkills.find((item) => item.name.toLowerCase() === (parsed.targetSkill ?? "").toLowerCase());
				if (!target?.managed) {
					nextState.lastSkipReason = "unmanaged-target";
					this.store.writeState(nextState);
					return { ran: true, reason: "unmanaged-target" };
				}
			}

			const hasLocalProject = Boolean(project && isLocalProject(project) && project.kind !== "chat");
			const proposal: SkillSedimentProposal = {
				id: randomUUID(),
				action: parsed.decision,
				status: "pending-brief",
				confidence: parsed.confidence,
				scope: hasLocalProject ? parsed.scope : "global",
				suggestedTargetKind: defaultTargetKind(parsed.scope, hasLocalProject),
				name: parsed.name,
				description: parsed.description,
				reason: parsed.reason,
				...(parsed.targetSkill ? { targetSkill: parsed.targetSkill } : {}),
				sessionId: input.sessionId,
				backend: resolved.backend,
				...(record.projectId ? { projectId: record.projectId } : {}),
				...(record.title ? { sessionTitle: record.title } : {}),
				evidenceQuotes: parsed.evidenceQuotes,
				fingerprint,
				createdAt: nextState.lastRunAt,
				updatedAt: nextState.lastRunAt,
				expiresAt: nextState.lastRunAt + SKILL_SEDIMENT_PROPOSAL_TTL_MS,
			};
			this.store.writeProposals([proposal, ...this.store.readProposals()]);
			nextState.lastSkipReason = null;
			this.store.writeState(nextState);
			this.deps.emitChanged({ reason: "proposal-created", proposalId: proposal.id, sessionId: input.sessionId });
			this.deps.logger?.info("skill-sediment proposal created", { proposalId: proposal.id, name: proposal.name, action: proposal.action });
			return { ran: true, proposalId: proposal.id };
		} catch (error) {
			if (gen !== this.runGeneration) return { ran: false, reason: "preempted" };
			const code = describeError(error);
			const nextState = this.store.readState();
			nextState.lastSkipReason = code;
			this.store.writeState(nextState);
			this.deps.logger?.warn("skill-sediment auto pass failed", { sessionId: input.sessionId, error: code });
			return { ran: false, reason: code };
		} finally {
			this.endRun(gen);
		}
	}

	/** 手动沉淀：无视阈值/冷却，可抢占后台自动任务，连续跑 Stage 1 → Stage 2。 */
	async triggerManual(sessionId: string): Promise<SkillSedimentResult<SkillSedimentProposal>> {
		if (this.runningKind === "manual") return { ok: false, code: "busy" };
		this.preemptAuto();
		const loaded = this.loadReadableSession(sessionId);
		if (!loaded.ok) return { ok: false, code: loaded.code };
		const { record, project, resolved, snapshot } = loaded;

		const gen = this.beginRun("manual");
		try {
			const existingSkills = await this.deps.listExistingSkills(record.projectId, this.store.readRegistry());
			const transcript = buildSedimentTranscript(snapshot.messages);
			const stage1Raw = await this.deps.complete(sessionId, { systemPrompt: SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT, text: buildStage1UserPrompt({ transcript, existingSkills, projectName: project?.name }) });
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const stage1 = parseStage1Output(stage1Raw);
			if (!stage1) return { ok: false, code: "invalid-model-output" };
			if (stage1.decision === "skip") return { ok: false, code: "not-worthy", detail: stage1.reason };

			const hasLocalProject = Boolean(project && isLocalProject(project) && project.kind !== "chat");
			const scope = hasLocalProject ? stage1.scope : "global";
			const baseInfo = stage1.decision === "update" ? readExistingSkillBase(existingSkills, stage1.targetSkill) : undefined;
			const stage2Raw = await this.deps.complete(sessionId, {
				systemPrompt: SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT,
				text: buildStage2UserPrompt({ transcript, proposal: { action: stage1.decision, name: stage1.name, description: stage1.description, reason: stage1.reason, targetSkill: stage1.targetSkill }, existingContent: baseInfo?.content }),
			});
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const stage2 = parseStage2Output(stage2Raw);
			if (!stage2) return { ok: false, code: "invalid-model-output" };

			const now = this.now();
			const proposal: SkillSedimentProposal = {
				id: randomUUID(),
				action: stage1.decision,
				status: "ready",
				confidence: stage1.confidence,
				scope,
				suggestedTargetKind: defaultTargetKind(scope, hasLocalProject),
				name: stage2.name,
				description: stage2.description,
				reason: stage1.reason,
				...(stage1.targetSkill ? { targetSkill: stage1.targetSkill } : {}),
				sessionId,
				backend: resolved.backend,
				...(record.projectId ? { projectId: record.projectId } : {}),
				...(record.title ? { sessionTitle: record.title } : {}),
				evidenceQuotes: stage1.evidenceQuotes,
				fingerprint: computeProposalFingerprint(stage2.name, stage2.description),
				createdAt: now,
				updatedAt: now,
				expiresAt: now + SKILL_SEDIMENT_PROPOSAL_TTL_MS,
				draft: buildSedimentDraft(stage2, baseInfo),
			};
			this.store.writeProposals([proposal, ...this.store.readProposals()]);
			const state = this.store.readState();
			state.lastRunAt = now;
			state.lastSkipReason = null;
			this.store.writeState(state);
			this.deps.emitChanged({ reason: "proposal-created", proposalId: proposal.id, sessionId });
			return { ok: true, value: proposal };
		} catch (error) {
			return gen !== this.runGeneration ? { ok: false, code: "aborted" } : { ok: false, code: describeError(error) };
		} finally {
			this.endRun(gen);
		}
	}

	/** 按需将 pending-brief / ready 提案物化为带完整草稿与 approvalHash 的 ready 提案。 */
	async materialize(proposalId: string): Promise<SkillSedimentResult<SkillSedimentProposal>> {
		if (this.runningKind === "manual") return { ok: false, code: "busy" };
		const target = this.store.readProposals().find((item) => item.id === proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (target.status !== "pending-brief" && target.status !== "ready") return { ok: false, code: "proposal-not-active" };
		this.preemptAuto();

		const loaded = this.loadReadableSession(target.sessionId);
		if (!loaded.ok) return { ok: false, code: loaded.code };

		const gen = this.beginRun("manual");
		try {
			const existingSkills = await this.deps.listExistingSkills(loaded.record.projectId, this.store.readRegistry());
			const baseInfo = target.action === "update" ? readExistingSkillBase(existingSkills, target.targetSkill) : undefined;
			const stage2Raw = await this.deps.complete(target.sessionId, {
				systemPrompt: SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT,
				text: buildStage2UserPrompt({ transcript: buildSedimentTranscript(loaded.snapshot.messages), proposal: target, existingContent: baseInfo?.content }),
			});
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const stage2 = parseStage2Output(stage2Raw);
			if (!stage2) return { ok: false, code: "invalid-model-output" };

			const updated: SkillSedimentProposal = { ...target, status: "ready", name: stage2.name, description: stage2.description, draft: buildSedimentDraft(stage2, baseInfo), updatedAt: this.now() };
			this.store.writeProposals(this.store.readProposals().map((item) => (item.id === updated.id ? updated : item)));
			this.deps.emitChanged({ reason: "proposal-updated", proposalId: updated.id, sessionId: updated.sessionId });
			return { ok: true, value: updated };
		} catch (error) {
			return gen !== this.runGeneration ? { ok: false, code: "aborted" } : { ok: false, code: describeError(error) };
		} finally {
			this.endRun(gen);
		}
	}

	/** 批准落盘：执行 7 步确定性校验/写入/回滚，并清零全局退避冷却。 */
	async approve(input: SkillSedimentApproveInput): Promise<SkillSedimentResult<SkillSedimentApproveOutcome>> {
		const target = this.store.readProposals().find((item) => item.id === input.proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (target.status === "approved") return { ok: false, code: "already-approved" };
		const project = target.projectId ? this.deps.getProject(target.projectId) : undefined;
		if ((input.targetKind === "project-agents" || input.targetKind === "project-pi") && (!project || !isLocalProject(project))) {
			return { ok: false, code: "project-missing" };
		}
		const registry = this.store.readRegistry();
		const writeResult = await writeSedimentSkill({
			action: target.action,
			targetKind: input.targetKind,
			name: input.name,
			markdown: input.markdown,
			approvalHash: input.approvalHash,
			expectedBaseHash: input.expectedBaseHash ?? target.draft?.baseHash,
			confirmUnmanagedOverwrite: input.confirmUnmanagedOverwrite,
			references: input.references,
			isProjectTrusted: async () => (project && isLocalProject(project) ? this.deps.isProjectTrusted(project) : false),
			isChatProject: project?.kind === "chat",
			registry,
			roots: this.deps.resolveTargetRoots(project),
			onAfterWrite: () => this.deps.invalidateSkillCache(),
		});
		if (!writeResult.ok) return writeResult;

		const now = this.now();
		const key = normalizePathKey(writeResult.path);
		const existingEntry = registry.find((entry) => normalizePathKey(entry.path) === key);
		const managed: SkillSedimentManagedEntry = {
			id: existingEntry?.id ?? randomUUID(),
			name: input.name,
			path: writeResult.path,
			scope: writeResult.scope,
			targetKind: input.targetKind,
			...(writeResult.scope === "project" && target.projectId ? { projectId: target.projectId } : {}),
			sourceSessionId: target.sessionId,
			contentHash: writeResult.contentHash,
			...(writeResult.references?.length ? { references: writeResult.references } : {}),
			createdAt: existingEntry?.createdAt ?? now,
			updatedAt: now,
		};
		this.store.writeRegistry(existingEntry ? registry.map((entry) => (entry.id === existingEntry.id ? managed : entry)) : [managed, ...registry]);
		const savedProposal: SkillSedimentProposal = { ...target, status: "approved", name: input.name, savedPath: writeResult.path, savedTargetKind: input.targetKind, updatedAt: now };
		this.store.writeProposals(this.store.readProposals().map((item) => (item.id === savedProposal.id ? savedProposal : item)));
		const state = this.store.readState();
		state.consecutiveDismisses = 0;
		state.cooldownUntil = 0;
		this.store.writeState(state);
		this.deps.emitChanged({ reason: "proposal-approved", proposalId: savedProposal.id, sessionId: savedProposal.sessionId });
		return { ok: true, value: { proposal: savedProposal, managed, path: writeResult.path, canReloadPi: this.deps.canReloadPiSession(savedProposal.sessionId) } };
	}

	/** 忽略提案（幂等）：仅活跃提案首次 dismiss 时写墓碑、静音会话并推进冷却。 */
	dismiss(proposalId: string): SkillSedimentResult<SkillSedimentProposal> {
		const proposals = this.store.readProposals();
		const target = proposals.find((item) => item.id === proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (!isActiveProposal(target)) return { ok: true, value: target };
		const now = this.now();
		const updated: SkillSedimentProposal = { ...target, status: "dismissed", updatedAt: now };
		this.store.writeProposals(proposals.map((item) => (item.id === updated.id ? updated : item)));
		const state = this.store.readState();
		if (!state.mutedSessions.includes(target.sessionId)) state.mutedSessions.push(target.sessionId);
		state.dismissedFingerprints.push({ fingerprint: target.fingerprint, dismissedAt: now });
		state.consecutiveDismisses += 1;
		state.cooldownUntil = nextCooldownUntil(state.consecutiveDismisses, now);
		this.store.writeState(state);
		this.deps.emitChanged({ reason: "proposal-dismissed", proposalId: updated.id, sessionId: updated.sessionId });
		return { ok: true, value: updated };
	}

	private loadReadableSession(sessionId: string): { ok: true; record: SessionRecord; project: Project | undefined; resolved: { backend: "pi" | "acp" | "dsh"; filePath: string }; snapshot: SessionTranscriptSnapshot } | { ok: false; code: string } {
		const record = this.deps.getSessionRecord(sessionId);
		if (!record) return { ok: false, code: "session-not-found" };
		const project = record.projectId ? this.deps.getProject(record.projectId) : undefined;
		if (project && !isLocalProject(project)) return { ok: false, code: "remote-unsupported" };
		const resolved = this.deps.resolveSessionFile(record, project);
		if (!resolved) return { ok: false, code: "session-unreadable" };
		const snapshot = readSessionTranscript(resolved.backend, resolved.filePath);
		if (!snapshot?.messages.length) return { ok: false, code: "empty-transcript" };
		return { ok: true, record, project, resolved, snapshot };
	}

	private preemptAuto(): void {
		if (this.runningKind !== "auto") return;
		this.deps.cancelCompletion();
		this.runGeneration += 1;
	}

	private beginRun(kind: "auto" | "manual"): number {
		this.runGeneration += 1;
		this.runningKind = kind;
		this.deps.emitChanged({ reason: "status-changed" });
		return this.runGeneration;
	}

	private endRun(gen: number): void {
		if (gen === this.runGeneration && this.runningKind !== null) {
			this.runningKind = null;
			this.deps.emitChanged({ reason: "status-changed" });
		}
	}
}
