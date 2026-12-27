/**
 * 技能沉淀编排服务（无 Electron 依赖，全依赖端口注入）。
 * 涵盖 Phase 1–3：自动/手动复盘、记忆聚类升维、远端 SSH 适配、MCP 提议入口、被动使用计数与仅归档治理。
 */

import { join } from "node:path";
import { isLocalProject } from "../../shared/projectLocation";
import type { AgentBackend, AppSettings, Project, SessionRecord } from "../../shared/types";
import type { AgentMemoryEntryList } from "../../shared/types/agentMemory";
import {
	type SkillSedimentApproveInput,
	type SkillSedimentApproveOutcome,
	type SkillSedimentChangedEvent,
	type SkillSedimentListFilter,
	type SkillSedimentManagedEntry,
	type SkillSedimentProposal,
	type SkillSedimentProposalAction,
	type SkillSedimentProposeFromMemoryInput,
	type SkillSedimentReferenceFile,
	type SkillSedimentResult,
	type SkillSedimentStatus,
	type SkillTargetKind,
} from "../../shared/types/skillSediment";
import { buildMemoryStage1UserPrompt, collectMemoryClusterDigest, SKILL_SEDIMENT_MEMORY_STAGE1_SYSTEM_PROMPT } from "./memoryCluster";
import type { RemoteExistingSkill } from "./remoteSkillSediment";
import { describeError, isActiveProposal, normalizePathKey, readExistingSkillBase, targetFileForKind } from "./sedimentHelpers";
import { buildManagedEntryRecord, buildMcpSkillProposal, buildPendingBriefProposal, buildReadyProposalFromStages, incrementMentionedUsage } from "./sedimentProposals";
import { buildSedimentDraft, buildStage1UserPrompt, buildStage2UserPrompt, parseStage1Output, parseStage2Output, SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT, SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT, type ExistingSkillSummary } from "./sedimentPrompts";
import { buildSedimentTranscript, computeProposalFingerprint, evaluateAutoTriggerGate, isFingerprintDismissed, nextCooldownUntil, type TranscriptMessage } from "./sedimentRules";
import { SedimentStore, type SedimentStoreLogger } from "./sedimentStore";
import { readSessionTranscript, type SessionTranscriptSnapshot } from "./sessionTranscriptReader";
import { archiveManagedSkill, restoreManagedSkill } from "./skillArchive";
import { writeSedimentSkill, type SkillWriterRoots } from "./skillWriter";

export { targetFileForKind };

export type RemoteSkillWritePort = (req: {
	hostId: string;
	projectId: string;
	action: SkillSedimentProposalAction;
	targetKind: SkillTargetKind;
	name: string;
	markdown: string;
	approvalHash: string;
	expectedBaseHash?: string;
	confirmUnmanagedOverwrite?: boolean;
	references?: readonly SkillSedimentReferenceFile[];
	registry: readonly SkillSedimentManagedEntry[];
}) => Promise<{ ok: true; path: string; scope: "project" | "global"; contentHash: string } | { ok: false; code: string; detail?: string }>;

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
	readMemoryEntries?: () => AgentMemoryEntryList | null;
	resolveMemoryProjectKey?: (project: Project) => string;
	readRemoteTranscript?: (record: SessionRecord, project: Project) => Promise<SessionTranscriptSnapshot | null>;
	listRemoteSkills?: (hostId: string, projectId: string, registry: readonly SkillSedimentManagedEntry[]) => Promise<RemoteExistingSkill[]>;
	writeRemoteSkill?: RemoteSkillWritePort;
	logger?: SedimentStoreLogger & { info: (message: string, meta?: Record<string, unknown>) => void };
	now?: () => number;
};

type LoadedSession = {
	record: SessionRecord;
	project: Project | undefined;
	backend: "pi" | "dsh" | "acp";
	remoteHostId?: string;
	snapshot: SessionTranscriptSnapshot;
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

		const loaded = await this.loadReadableSession(input.sessionId);
		if (!loaded.ok) return { ran: false, reason: loaded.code };
		const { record, project, backend, remoteHostId, snapshot } = loaded.value;
		this.recordUsageFromTranscript(snapshot.messages);

		const ts = this.now();
		const state = this.store.readState();
		const proposals = this.store.readProposals();
		const prevSession = state.sessions[input.sessionId];
		const currentSnapshotHash = remoteHostId ? (prevSession?.skillSnapshotHash ?? "remote") : await this.deps.snapshotSkillRoots(record.projectId);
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
			const existingSkills = await this.listSkillsForContext(record.projectId, remoteHostId);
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

			const canProject = Boolean(project && project.kind !== "chat");
			const proposal = buildPendingBriefProposal({ stage1: parsed, sessionId: input.sessionId, backend, projectId: record.projectId, sessionTitle: record.title, remoteHostId, canProject, fingerprint, now: nextState.lastRunAt });
			this.store.writeProposals([proposal, ...this.store.readProposals()]);
			nextState.lastSkipReason = null;
			this.store.writeState(nextState);
			this.deps.emitChanged({ reason: "proposal-created", proposalId: proposal.id, sessionId: input.sessionId });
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
		const loaded = await this.loadReadableSession(sessionId);
		if (!loaded.ok) return { ok: false, code: loaded.code };
		const { record, project, backend, remoteHostId, snapshot } = loaded.value;
		this.recordUsageFromTranscript(snapshot.messages);

		const gen = this.beginRun("manual");
		try {
			const existingSkills = await this.listSkillsForContext(record.projectId, remoteHostId);
			const transcript = buildSedimentTranscript(snapshot.messages);
			const stage1Raw = await this.deps.complete(sessionId, { systemPrompt: SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT, text: buildStage1UserPrompt({ transcript, existingSkills, projectName: project?.name }) });
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const stage1 = parseStage1Output(stage1Raw);
			if (!stage1) return { ok: false, code: "invalid-model-output" };
			if (stage1.decision === "skip") return { ok: false, code: "not-worthy", detail: stage1.reason };

			const canProject = Boolean(project && project.kind !== "chat");
			const baseInfo = stage1.decision === "update" ? this.readBaseInfo(existingSkills, stage1.targetSkill, remoteHostId) : undefined;
			const stage2Raw = await this.deps.complete(sessionId, {
				systemPrompt: SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT,
				text: buildStage2UserPrompt({ transcript, proposal: { action: stage1.decision, name: stage1.name, description: stage1.description, reason: stage1.reason, targetSkill: stage1.targetSkill }, existingContent: baseInfo?.content }),
			});
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const stage2 = parseStage2Output(stage2Raw);
			if (!stage2) return { ok: false, code: "invalid-model-output" };

			const now = this.now();
			const proposal = buildReadyProposalFromStages({ stage1, stage2, baseInfo, sessionId, backend, sourceKind: "session", projectId: record.projectId, sessionTitle: record.title, remoteHostId, canProject, now });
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

	/** 聚类 agent-memory 的 failure/memory 条目生成待审 Skill 提案。 */
	async proposeFromMemory(input?: SkillSedimentProposeFromMemoryInput): Promise<SkillSedimentResult<SkillSedimentProposal>> {
		if (this.runningKind === "manual") return { ok: false, code: "busy" };
		if (!this.deps.readMemoryEntries) return { ok: false, code: "unsupported" };
		const list = this.deps.readMemoryEntries();
		if (!list) return { ok: false, code: "memory-insufficient" };
		const project = input?.projectId ? this.deps.getProject(input.projectId) : undefined;
		const filterKey = project && this.deps.resolveMemoryProjectKey ? this.deps.resolveMemoryProjectKey(project) : undefined;
		const cluster = collectMemoryClusterDigest(list, filterKey);
		if (cluster.entryCount < 2) return { ok: false, code: "memory-insufficient" };

		this.preemptAuto();
		const gen = this.beginRun("manual");
		try {
			const existingSkills = await this.deps.listExistingSkills(input?.projectId, this.store.readRegistry());
			const stage1Raw = await this.deps.complete("memory", {
				systemPrompt: SKILL_SEDIMENT_MEMORY_STAGE1_SYSTEM_PROMPT,
				text: buildMemoryStage1UserPrompt({ digest: cluster.digest, existingSkills, projectName: project?.name }),
			});
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const stage1 = parseStage1Output(stage1Raw);
			if (!stage1) return { ok: false, code: "invalid-model-output" };
			if (stage1.decision === "skip") return { ok: false, code: "not-worthy", detail: stage1.reason };

			const canProject = Boolean(project && isLocalProject(project) && project.kind !== "chat");
			const baseInfo = stage1.decision === "update" ? readExistingSkillBase(existingSkills, stage1.targetSkill) : undefined;
			const stage2Raw = await this.deps.complete("memory", {
				systemPrompt: SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT,
				text: buildStage2UserPrompt({ transcript: cluster.digest, proposal: { action: stage1.decision, name: stage1.name, description: stage1.description, reason: stage1.reason, targetSkill: stage1.targetSkill }, existingContent: baseInfo?.content }),
			});
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const stage2 = parseStage2Output(stage2Raw);
			if (!stage2) return { ok: false, code: "invalid-model-output" };

			const now = this.now();
			const sessionId = input?.projectId ? `memory:${input.projectId}` : "memory:global";
			const proposal = buildReadyProposalFromStages({ stage1, stage2, baseInfo, sessionId, backend: "memory", sourceKind: "memory", projectId: input?.projectId, canProject, now });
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

	/** PiDeck MCP 提议入口：仅校验并写入待审提案，绝不直接写入磁盘技能目录。 */
	proposeFromMcp(input: {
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
	}): SkillSedimentResult<SkillSedimentProposal> {
		const built = buildMcpSkillProposal({ ...input, project: input.projectId ? this.deps.getProject(input.projectId) : undefined, now: this.now() });
		if (!built.ok) return built;
		this.store.writeProposals([built.value, ...this.store.readProposals()]);
		this.deps.emitChanged({ reason: "proposal-created", proposalId: built.value.id, sessionId: built.value.sessionId });
		return built;
	}

	/** 按需将 pending-brief / ready 提案物化为带完整草稿与 approvalHash 的 ready 提案。 */
	async materialize(proposalId: string): Promise<SkillSedimentResult<SkillSedimentProposal>> {
		if (this.runningKind === "manual") return { ok: false, code: "busy" };
		const target = this.store.readProposals().find((item) => item.id === proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (target.status !== "pending-brief" && target.status !== "ready") return { ok: false, code: "proposal-not-active" };
		if (target.sourceKind === "memory" || target.sourceKind === "mcp") return { ok: true, value: target };
		this.preemptAuto();

		const loaded = await this.loadReadableSession(target.sessionId);
		if (!loaded.ok) return { ok: false, code: loaded.code };

		const gen = this.beginRun("manual");
		try {
			const existingSkills = await this.listSkillsForContext(loaded.value.record.projectId, loaded.value.remoteHostId);
			const baseInfo = target.action === "update" ? this.readBaseInfo(existingSkills, target.targetSkill, loaded.value.remoteHostId) : undefined;
			const stage2Raw = await this.deps.complete(target.sessionId, {
				systemPrompt: SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT,
				text: buildStage2UserPrompt({ transcript: buildSedimentTranscript(loaded.value.snapshot.messages), proposal: target, existingContent: baseInfo?.content }),
			});
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const stage2 = parseStage2Output(stage2Raw);
			if (!stage2) return { ok: false, code: "invalid-model-output" };
			const normalizedStage2 = loaded.value.remoteHostId ? { ...stage2, references: undefined } : stage2;

			const updated: SkillSedimentProposal = { ...target, status: "ready", name: normalizedStage2.name, description: normalizedStage2.description, draft: buildSedimentDraft(normalizedStage2, baseInfo), updatedAt: this.now() };
			this.store.writeProposals(this.store.readProposals().map((item) => (item.id === updated.id ? updated : item)));
			this.deps.emitChanged({ reason: "proposal-updated", proposalId: updated.id, sessionId: updated.sessionId });
			return { ok: true, value: updated };
		} catch (error) {
			return gen !== this.runGeneration ? { ok: false, code: "aborted" } : { ok: false, code: describeError(error) };
		} finally {
			this.endRun(gen);
		}
	}

	/** 批准落盘：本机走 writeSedimentSkill，远端 SSH 走 writeRemoteSkill，并清零退避冷却。 */
	async approve(input: SkillSedimentApproveInput): Promise<SkillSedimentResult<SkillSedimentApproveOutcome>> {
		const target = this.store.readProposals().find((item) => item.id === input.proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (target.status === "approved") return { ok: false, code: "already-approved" };
		const project = target.projectId ? this.deps.getProject(target.projectId) : undefined;
		const remoteHostId = target.remoteHostId ?? (project && !isLocalProject(project) ? project.locator.hostId : undefined);
		if ((input.targetKind === "project-agents" || input.targetKind === "project-pi") && !project) {
			return { ok: false, code: "project-missing" };
		}
		const registry = this.store.readRegistry();
		const writeResult = remoteHostId
			? this.deps.writeRemoteSkill && target.projectId
				? await this.deps.writeRemoteSkill({
						hostId: remoteHostId,
						projectId: target.projectId,
						action: target.action,
						targetKind: input.targetKind,
						name: input.name,
						markdown: input.markdown,
						approvalHash: input.approvalHash,
						expectedBaseHash: input.expectedBaseHash ?? target.draft?.baseHash,
						confirmUnmanagedOverwrite: input.confirmUnmanagedOverwrite,
						references: input.references,
						registry,
					})
				: { ok: false as const, code: "remote-unavailable" }
			: await writeSedimentSkill({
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
		const key = remoteHostId ? writeResult.path.toLowerCase() : normalizePathKey(writeResult.path);
		const existingEntry = registry.find((entry) => (remoteHostId ? entry.hostId === remoteHostId && entry.path.toLowerCase() === key : !entry.hostId && normalizePathKey(entry.path) === key));
		const writtenRefs = "references" in writeResult && Array.isArray(writeResult.references) ? writeResult.references : undefined;
		const managed = buildManagedEntryRecord({
			existingEntry,
			name: input.name,
			path: writeResult.path,
			scope: writeResult.scope,
			targetKind: input.targetKind,
			projectId: target.projectId,
			remoteHostId,
			sourceSessionId: target.sessionId,
			contentHash: writeResult.contentHash,
			writtenRefs,
			now,
		});
		this.store.writeRegistry(existingEntry ? registry.map((entry) => (entry.id === existingEntry.id ? managed : entry)) : [managed, ...registry]);
		const savedProposal: SkillSedimentProposal = { ...target, status: "approved", name: input.name, savedPath: writeResult.path, savedTargetKind: input.targetKind, updatedAt: now };
		this.store.writeProposals(this.store.readProposals().map((item) => (item.id === savedProposal.id ? savedProposal : item)));
		const state = this.store.readState();
		state.consecutiveDismisses = 0;
		state.cooldownUntil = 0;
		this.store.writeState(state);
		this.deps.emitChanged({ reason: "proposal-approved", proposalId: savedProposal.id, sessionId: savedProposal.sessionId });
		return { ok: true, value: { proposal: savedProposal, managed, path: writeResult.path, canReloadPi: !remoteHostId && this.deps.canReloadPiSession(savedProposal.sessionId) } };
	}

	/** 归档本机受管技能（只移动不删除）。 */
	async archiveManaged(managedId: string): Promise<SkillSedimentResult<SkillSedimentManagedEntry>> {
		const registry = this.store.readRegistry();
		const entry = registry.find((item) => item.id === managedId);
		if (!entry) return { ok: false, code: "target-skill-not-found" };
		const project = entry.projectId ? this.deps.getProject(entry.projectId) : undefined;
		const res = await archiveManagedSkill({
			entry,
			roots: this.deps.resolveTargetRoots(project),
			archiveRoot: join(this.deps.root, "archive"),
			onAfterWrite: () => this.deps.invalidateSkillCache(),
		});
		if (!res.ok) return res;
		const now = this.now();
		const updated: SkillSedimentManagedEntry = { ...entry, archivedAt: now, archivePath: res.archivePath, updatedAt: now };
		this.store.writeRegistry(registry.map((item) => (item.id === updated.id ? updated : item)));
		this.deps.emitChanged({ reason: "managed-archived" });
		return { ok: true, value: updated };
	}

	/** 恢复已归档的本机受管技能。 */
	async restoreManaged(managedId: string): Promise<SkillSedimentResult<SkillSedimentManagedEntry>> {
		const registry = this.store.readRegistry();
		const entry = registry.find((item) => item.id === managedId);
		if (!entry) return { ok: false, code: "target-skill-not-found" };
		const project = entry.projectId ? this.deps.getProject(entry.projectId) : undefined;
		const res = await restoreManagedSkill({
			entry,
			roots: this.deps.resolveTargetRoots(project),
			archiveRoot: join(this.deps.root, "archive"),
			onAfterWrite: () => this.deps.invalidateSkillCache(),
		});
		if (!res.ok) return res;
		const now = this.now();
		const { archivedAt: _archivedAt, archivePath: _archivePath, ...rest } = entry;
		const updated: SkillSedimentManagedEntry = { ...rest, path: res.path, updatedAt: now };
		this.store.writeRegistry(registry.map((item) => (item.id === updated.id ? updated : item)));
		this.deps.emitChanged({ reason: "managed-restored" });
		return { ok: true, value: updated };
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

	private recordUsageFromTranscript(messages: readonly TranscriptMessage[]): void {
		const updated = incrementMentionedUsage(this.store.readRegistry(), messages, this.now());
		if (updated) this.store.writeRegistry(updated);
	}

	private async listSkillsForContext(projectId: string | undefined, remoteHostId: string | undefined): Promise<Array<ExistingSkillSummary & { path: string; content?: string; version?: string }>> {
		const registry = this.store.readRegistry();
		if (remoteHostId && projectId && this.deps.listRemoteSkills) {
			return this.deps.listRemoteSkills(remoteHostId, projectId, registry);
		}
		return this.deps.listExistingSkills(projectId, registry);
	}

	private readBaseInfo(existingSkills: ReadonlyArray<ExistingSkillSummary & { path: string; content?: string; version?: string }>, targetSkill: string | undefined, remoteHostId: string | undefined): { content: string; hash: string } | undefined {
		if (!targetSkill) return undefined;
		if (remoteHostId) {
			const hit = existingSkills.find((item) => item.name.toLowerCase() === targetSkill.toLowerCase());
			return hit?.content ? { content: hit.content, hash: hit.version ?? "" } : undefined;
		}
		return readExistingSkillBase(existingSkills, targetSkill);
	}

	private async loadReadableSession(sessionId: string): Promise<{ ok: true; value: LoadedSession } | { ok: false; code: string }> {
		const record = this.deps.getSessionRecord(sessionId);
		if (!record) return { ok: false, code: "session-not-found" };
		const project = record.projectId ? this.deps.getProject(record.projectId) : undefined;
		const isRemote = Boolean((project && !isLocalProject(project)) || record.locator?.kind === "ssh");
		if (isRemote) {
			if ((record.backend ?? "pi") !== "pi") return { ok: false, code: "remote-unsupported" };
			if (!project || !this.deps.readRemoteTranscript || isLocalProject(project)) return { ok: false, code: "remote-unavailable" };
			const snapshot = await this.deps.readRemoteTranscript(record, project);
			if (!snapshot?.messages.length) return { ok: false, code: "empty-transcript" };
			return { ok: true, value: { record, project, backend: "pi", remoteHostId: project.locator.hostId, snapshot } };
		}
		const resolved = this.deps.resolveSessionFile(record, project);
		if (!resolved) return { ok: false, code: "session-unreadable" };
		const snapshot = readSessionTranscript(resolved.backend, resolved.filePath);
		if (!snapshot?.messages.length) return { ok: false, code: "empty-transcript" };
		return { ok: true, value: { record, project, backend: resolved.backend, snapshot } };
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
