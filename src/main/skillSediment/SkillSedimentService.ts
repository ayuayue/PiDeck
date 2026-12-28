/**
 * 技能沉淀编排服务（无 Electron 依赖，全依赖端口注入）。
 * 涵盖 Phase 1–3：自动/手动复盘、记忆聚类升维、远端 SSH 适配、MCP 提议入口、被动使用计数与仅归档治理。
 */

import { SedimentPersistence } from "./sedimentPersistence";
import { bindUpdatePreview, readUpdateBase } from "./sedimentPreview";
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
import { resolveSkillSedimentAutoEnabled } from "../../shared/types/skillSediment";
import { buildMemoryStage1UserPrompt, collectMemoryClusterDigest, SKILL_SEDIMENT_MEMORY_STAGE1_SYSTEM_PROMPT } from "./memoryCluster";
import type { RemoteExistingSkill } from "./remoteSkillSediment";
import { describeError, isActiveProposal, targetFileForKind } from "./sedimentHelpers";
import { buildMcpSkillProposal, buildPendingBriefProposal, buildReadyProposalFromStages, validateModelProposal } from "./sedimentProposals";
import { buildSedimentDraft, buildStage1UserPrompt, buildStage2UserPrompt, parseStage1Output, parseStage2Output, SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT, SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT, type ExistingSkillSummary } from "./sedimentPrompts";
import { computeProposalFingerprint, evaluateAutoTriggerGate, isFingerprintDismissed, nextCooldownUntil } from "./sedimentRules";
import { SedimentStore, type SedimentStoreLogger } from "./sedimentStore";
import type { SessionTranscriptSnapshot } from "./sessionTranscriptReader";
import { SedimentSources, type AnalysisSource, projectVersion } from "./sedimentSources";
import { managedAt, sameLocation } from "./skillIdentity";
import type { SkillWriterRoots } from "./skillWriter";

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
	readRemoteTranscript?: (record: SessionRecord, project: Project, anchor?: string) => Promise<SessionTranscriptSnapshot | null>;
	readRemoteSkill?: (hostId: string, projectId: string, kind: SkillTargetKind, name: string) => Promise<string | null>;
	listRemoteSkills?: (hostId: string, projectId: string, registry: readonly SkillSedimentManagedEntry[]) => Promise<RemoteExistingSkill[]>;
	writeRemoteSkill?: RemoteSkillWritePort;
	logger?: SedimentStoreLogger & { info: (message: string, meta?: Record<string, unknown>) => void };
	now?: () => number;
};

export class SkillSedimentService {
	private readonly store: SedimentStore;
	private readonly persistence: SedimentPersistence;
	private readonly sources: SedimentSources;
	private readonly now: () => number;
	private runningKind: "auto" | "manual" | null = null;
	private runGeneration = 0;
	/** 当前自动 run 所属项目：项目级开关中途变化时 assertCurrent 必须能按同一口径中止。 */
	private autoProjectId: string | undefined;

	constructor(private readonly deps: SkillSedimentServiceDeps) {
		this.now = deps.now ?? (() => Date.now());
		this.sources = new SedimentSources(deps);
		this.store = new SedimentStore(deps.root, deps.logger, this.now);
		this.persistence = new SedimentPersistence(deps, this.store, this.now);
	}

	/** 供启动后首个需要一致状态的读者等待本地补偿完成。 */
	whenRecovered() {
		return this.persistence.whenRecovered();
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

	forgetHost(hostId: string) {
		return this.persistence.forgetHost(hostId);
	}

	listManaged(): SkillSedimentManagedEntry[] {
		return this.store
			.readRegistry()
			.map(({ usageMessageKeys: _keys, ...entry }) => entry)
			.sort((a, b) => b.updatedAt - a.updatedAt);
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
		let requestedPolicy: ReturnType<SkillSedimentService["autoPolicy"]>;
		try {
			const requestedProject = input.projectId ? this.deps.getProject(input.projectId) : undefined;
			requestedPolicy = this.autoPolicy(requestedProject, settings);
		} catch (error) {
			return { ran: false, reason: describeError(error) };
		}
		if (!requestedPolicy.enabled) return { ran: false, reason: requestedPolicy.reason };

		const gen = this.beginRun("auto");
		this.autoProjectId = input.projectId;
		try {
			const source = await this.sources.session(input.sessionId);
			const { project, backend, remoteHostId, snapshot } = source;
			const projectId = project?.id;
			if (input.projectId && input.projectId !== projectId) return { ran: false, reason: "source-changed" };
			this.autoProjectId = projectId;
			const policy = this.autoPolicy(project, settings);
			if (!policy.enabled) return { ran: false, reason: policy.reason };
			const cumulativeToolCalls = snapshot.cumulativeToolCalls ?? snapshot.totalToolCalls;
			if (gen !== this.runGeneration) return { ran: false, reason: "preempted" };
			await this.persistence.recordUsage(input.sessionId, projectId, remoteHostId, snapshot.messages);

			const ts = this.now();

			const currentSnapshotHash = remoteHostId ? "remote" : await this.deps.snapshotSkillRoots(projectId);
			if (gen !== this.runGeneration) return { ran: false, reason: "preempted" };
			const state = this.store.readState(),
				proposals = this.store.readProposals();
			const prevSession = state.sessions[input.sessionId];
			const gate = evaluateAutoTriggerGate({
				autoProposeEnabled: policy.enabled,
				liteMode: settings.liteMode,
				runtimeStopReason: input.stopReason ?? snapshot.lastAssistantStopReason,
				lastRole: snapshot.lastRole,
				totalToolCalls: snapshot.totalToolCalls,
				cumulativeToolCalls,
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
					state.sessions[input.sessionId] = { lastAnalyzedToolCalls: cumulativeToolCalls, skillSnapshotHash: currentSnapshotHash, lastCheckedAt: ts };
					state.lastSkipReason = gate.reason;
					this.store.writeState(state);
				}
				return { ran: false, reason: gate.reason };
			}

			const existingSkills = await this.listSkillsForContext(projectId, remoteHostId);
			if (gen !== this.runGeneration) return { ran: false, reason: "preempted" };
			const raw = await this.analyze(gen, source, {
				systemPrompt: SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT,
				text: buildStage1UserPrompt({ transcript: source.transcript, existingSkills, projectName: project?.name }),
			});
			if (gen !== this.runGeneration) return { ran: false, reason: "preempted" };

			const parsed = parseStage1Output(raw);
			await this.sources.recheck(source);
			this.assertCurrent(gen);
			const nextState = this.store.readState();
			nextState.lastRunAt = this.now();
			if (!parsed) {
				nextState.lastSkipReason = "invalid-model-output";
				this.store.writeState(nextState);
				this.deps.logger?.warn("skill-sediment stage1 returned invalid JSON", { sessionId: input.sessionId });
				return { ran: true, reason: "invalid-model-output" };
			}
			nextState.sessions[input.sessionId] = { lastAnalyzedToolCalls: cumulativeToolCalls, skillSnapshotHash: currentSnapshotHash, lastCheckedAt: nextState.lastRunAt };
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
			const discovery: NonNullable<SkillSedimentProposal["discovery"]> = { version: source.version, messageCount: source.messageCount, lastMessageId: source.lastMessageId };
			let boundKind: SkillTargetKind | undefined;
			if (parsed.decision === "update") {
				const target = existingSkills.slice(0, 80).find((item) => item.name.toLowerCase() === (parsed.targetSkill ?? "").toLowerCase());
				const entry = target?.managed ? this.store.readRegistry().find((item) => sameLocation(item, { name: target.name, path: target.path, kind: item.targetKind, hostId: remoteHostId, projectId }) && item.scope === parsed.scope) : undefined;
				if (!entry) {
					nextState.lastSkipReason = "unmanaged-target";
					this.store.writeState(nextState);
					return { ran: true, reason: "unmanaged-target" };
				}
				discovery.managedId = entry.id;
				discovery.contentHash = entry.contentHash;
				boundKind = entry.targetKind;
			}

			const canProject = Boolean(project && project.kind !== "chat");
			const proposal = buildPendingBriefProposal({ stage1: parsed, sessionId: input.sessionId, backend, projectId: projectId, sessionTitle: source.title, remoteHostId, canProject, fingerprint, now: nextState.lastRunAt });
			proposal.discovery = discovery;
			proposal.projectVersion = projectVersion(project);
			if (boundKind) proposal.suggestedTargetKind = boundKind;
			validateModelProposal(proposal);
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

	/** 所有分析请求在真正发出之前重新检查来源和运行代次。 */
	private assertCurrent(gen: number) {
		if (gen !== this.runGeneration) throw new Error("aborted");
		if (this.runningKind === "auto") {
			const settings = this.deps.getSettings();
			const project = this.autoProjectId ? this.deps.getProject(this.autoProjectId) : undefined;
			const policy = this.autoPolicy(project, settings);
			if (!policy.enabled) throw new Error(policy.reason ?? "disabled");
		}
	}
	private async analyze(gen: number, source: AnalysisSource, input: { systemPrompt: string; text: string }, briefId?: string) {
		this.assertCurrent(gen);
		await this.sources.recheck(source);
		this.assertCurrent(gen);
		if (briefId && !this.store.readProposals().some((p) => p.id === briefId && p.status === "pending-brief")) throw new Error("proposal-not-active");
		return this.deps.complete(source.backend === "memory" ? "memory" : source.sessionId, input);
	}

	triggerManual(sessionId: string) {
		return this.trigger(() => this.sources.session(sessionId));
	}
	proposeFromMemory(input?: SkillSedimentProposeFromMemoryInput) {
		return this.trigger(() => this.sources.memory(input?.projectId));
	}

	/** 会话与记忆共用同一套取消、来源检查、草稿生成和落盘逻辑。 */
	private async trigger(load: () => AnalysisSource | Promise<AnalysisSource>): Promise<SkillSedimentResult<SkillSedimentProposal>> {
		if (this.runningKind === "manual") return { ok: false, code: "busy" };
		this.preemptAuto();
		const gen = this.beginRun("manual");
		try {
			const source = await load();
			this.assertCurrent(gen);
			const { project, sessionId, backend, remoteHostId, snapshot, transcript } = source;
			const projectId = project?.id;
			if (snapshot) await this.persistence.recordUsage(sessionId, projectId, remoteHostId, snapshot.messages);
			const existingSkills = (await this.listSkillsForContext(projectId, remoteHostId)).slice(0, 80);
			const context = { existingSkills, projectName: project?.name };
			const input = backend === "memory" ? { systemPrompt: SKILL_SEDIMENT_MEMORY_STAGE1_SYSTEM_PROMPT, text: buildMemoryStage1UserPrompt({ ...context, digest: transcript }) } : { systemPrompt: SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT, text: buildStage1UserPrompt({ ...context, transcript }) };
			const stage1 = parseStage1Output(await this.analyze(gen, source, input));
			this.assertCurrent(gen);
			if (!stage1) return { ok: false, code: "invalid-model-output" };
			if (stage1.decision === "skip") return { ok: false, code: "not-worthy", detail: stage1.reason };
			const baseInfo = stage1.decision === "update" ? await readUpdateBase(this.deps.resolveTargetRoots(project), existingSkills, stage1.targetSkill, remoteHostId, undefined, stage1.scope) : undefined;
			const raw = await this.analyze(gen, source, { systemPrompt: SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT, text: buildStage2UserPrompt({ transcript, proposal: { ...stage1, action: stage1.decision }, existingContent: baseInfo?.content }) });
			this.assertCurrent(gen);
			const stage2 = parseStage2Output(raw, Boolean(remoteHostId));
			if (!stage2) return { ok: false, code: "invalid-model-output" };
			const now = this.now();
			const proposal = await bindUpdatePreview(buildReadyProposalFromStages({ stage1, stage2, baseInfo, sessionId, backend, sourceKind: backend === "memory" ? "memory" : "session", projectId, sessionTitle: source.title, remoteHostId, canProject: Boolean(project && project.kind !== "chat"), now }), baseInfo);
			proposal.manual = true;
			proposal.projectVersion = projectVersion(project);
			await this.sources.recheck(source);
			this.assertCurrent(gen);
			validateModelProposal(proposal);
			this.store.writeProposals([proposal, ...this.store.readProposals()]);
			this.store.writeState({ ...this.store.readState(), lastRunAt: now, lastSkipReason: null });
			this.deps.emitChanged({ reason: "proposal-created", proposalId: proposal.id, sessionId });
			return { ok: true, value: proposal };
		} catch (error) {
			return { ok: false, code: gen !== this.runGeneration ? "aborted" : describeError(error) };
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
		built.value.projectVersion = projectVersion(input.projectId ? this.deps.getProject(input.projectId) : undefined);
		this.store.writeProposals([built.value, ...this.store.readProposals()]);
		this.deps.emitChanged({ reason: "proposal-created", proposalId: built.value.id, sessionId: built.value.sessionId });
		return built;
	}

	/** 按需将 pending-brief / ready 提案物化为带完整草稿与 approvalHash 的 ready 提案。 */
	async materialize(proposalId: string): Promise<SkillSedimentResult<SkillSedimentProposal>> {
		if (this.runningKind === "manual") return { ok: false, code: "busy" };
		if (this.persistence.isSaving(proposalId)) await this.persistence.reconcilePreview(proposalId);
		const target = this.store.readProposals().find((item) => item.id === proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (target.status !== "pending-brief" && target.status !== "ready") return { ok: false, code: "proposal-not-active" };
		if (this.persistence.isSaving(proposalId)) return { ok: false, code: "busy" };
		if (target.draft && target.action === "create") return { ok: true, value: target };
		this.preemptAuto();
		const gen = this.beginRun("manual");
		try {
			const project = this.sources.project(target.projectId);
			if (target.projectVersion && target.projectVersion !== projectVersion(project)) throw new Error("source-changed");
			if ((project && !isLocalProject(project) ? project.locator.hostId : undefined) !== target.remoteHostId) return { ok: false, code: "remote-unavailable" };
			const source = !target.draft ? await this.sources.fromBrief(target) : undefined;
			const existing = target.action === "update" ? await this.listSkillsForContext(target.projectId, target.remoteHostId) : [];
			this.assertCurrent(gen);
			const pinned = target.draft?.previewId || target.discovery?.managedId;
			const base = target.action === "update" ? await readUpdateBase(this.deps.resolveTargetRoots(project), existing, target.targetSkill ?? target.name, target.remoteHostId, pinned ? target.suggestedTargetKind : undefined, target.scope, !!target.draft) : undefined;
			let draft = target.draft;
			if (!draft && source) {
				if (base) {
					const owner = managedAt(this.store.readRegistry(), { path: base.path, kind: base.kind, hostId: target.remoteHostId, projectId: target.projectId, name: target.targetSkill ?? target.name }, base.hash);
					if (!owner || owner.id !== target.discovery?.managedId || base.hash !== target.discovery?.contentHash) throw new Error("managed-skill-changed");
				}
				const raw = await this.analyze(gen, source, { systemPrompt: SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT, text: buildStage2UserPrompt({ transcript: source.transcript, proposal: target, existingContent: base?.content }) }, target.id);
				this.assertCurrent(gen);
				const stage2 = parseStage2Output(raw, Boolean(target.remoteHostId));
				if (!stage2) return { ok: false, code: "invalid-model-output" };
				draft = buildSedimentDraft(stage2, base);
				await this.sources.recheck(source);
			}
			if (!draft) throw new Error("source-changed");
			const updated = await bindUpdatePreview({ ...target, status: "ready", name: draft.name, description: draft.description, targetSkill: target.targetSkill ?? (base ? target.name : undefined), draft, updatedAt: this.now() }, base);
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const proposals = this.store.readProposals();
			const current = proposals.find((item) => item.id === target.id);
			if (!current || current.status !== target.status || current.updatedAt !== target.updatedAt || current.draft?.previewId !== target.draft?.previewId || this.persistence.isSaving(proposalId)) return { ok: false, code: "proposal-not-active" };
			validateModelProposal(updated);
			this.store.writeProposals(proposals.map((item) => (item.id === updated.id ? updated : item)));
			this.deps.emitChanged({ reason: "proposal-updated", proposalId: updated.id, sessionId: updated.sessionId });
			return { ok: true, value: updated };
		} catch (error) {
			if (gen !== this.runGeneration) return { ok: false, code: "aborted" };
			const code = describeError(error);
			if (!target.draft && ["source-changed", "managed-skill-changed", "target-skill-not-found", "session-not-found"].includes(code)) {
				// 失效只释放待审名额，不能写入用户拒绝或冷却记录。
				this.store.writeProposals(this.store.readProposals().map((item) => (item.id === proposalId && item.status === "pending-brief" ? { ...item, status: "expired", updatedAt: this.now(), evidenceQuotes: [], reason: "" } : item)));
				this.deps.emitChanged({ reason: "proposal-updated", proposalId });
			}
			return { ok: false, code };
		} finally {
			this.endRun(gen);
		}
	}

	approve(input: SkillSedimentApproveInput): Promise<SkillSedimentResult<SkillSedimentApproveOutcome>> {
		return this.persistence.approve(input);
	}
	archiveManaged(id: string): Promise<SkillSedimentResult<SkillSedimentManagedEntry>> {
		return this.persistence.move(id, false);
	}
	restoreManaged(id: string): Promise<SkillSedimentResult<SkillSedimentManagedEntry>> {
		return this.persistence.move(id, true);
	}

	/** 忽略提案（幂等）：仅活跃提案首次 dismiss 时写墓碑、静音会话并推进冷却。 */
	dismiss(proposalId: string): SkillSedimentResult<SkillSedimentProposal> {
		const proposals = this.store.readProposals();
		const target = proposals.find((item) => item.id === proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (this.persistence.isSaving(proposalId)) return { ok: false, code: "busy" };
		if (!isActiveProposal(target)) return { ok: true, value: target };
		const now = this.now();
		const updated: SkillSedimentProposal = { ...target, status: "dismissed", updatedAt: now };
		this.store.writeProposals(proposals.map((item) => (item.id === updated.id ? updated : item)));
		const state = this.store.readState();
		if (!state.mutedSessions.includes(target.sessionId)) state.mutedSessions.push(target.sessionId);
		if (target.discovery || (!target.manual && target.sourceKind !== "mcp" && target.sourceKind !== "memory")) {
			state.dismissedFingerprints.push({ fingerprint: target.fingerprint, dismissedAt: now });
			state.consecutiveDismisses += 1;
			state.cooldownUntil = nextCooldownUntil(state.consecutiveDismisses, now);
		}
		this.store.writeState(state);
		this.deps.emitChanged({ reason: "proposal-dismissed", proposalId: updated.id, sessionId: updated.sessionId });
		return { ok: true, value: updated };
	}

	/** 自动提案的生效策略：全局默认 + 项目（含 worktree 父项目）覆盖，liteMode 优先关闭。 */
	private autoPolicy(project: Project | undefined, settings: AppSettings): { enabled: boolean; reason?: "disabled" | "lite-mode" | "project-disabled" } {
		if (settings.liteMode) return { enabled: false, reason: "lite-mode" };
		const parent = project && isLocalProject(project) && project.worktreeParentId ? this.deps.getProject(project.worktreeParentId) : undefined;
		const projectOverride = project?.skillSedimentAuto;
		const parentOverride = parent?.skillSedimentAuto;
		const enabled = resolveSkillSedimentAutoEnabled({ globalDefault: settings.skillSediment?.autoProposeEnabled === true, projectOverride, parentOverride });
		if (enabled) return { enabled: true };
		const explicitOff = projectOverride === false || (projectOverride === undefined && parentOverride === false);
		return { enabled: false, reason: explicitOff ? "project-disabled" : "disabled" };
	}

	private async listSkillsForContext(projectId: string | undefined, remoteHostId: string | undefined): Promise<Array<ExistingSkillSummary & { path: string; content?: string; version?: string }>> {
		const registry = this.store.readRegistry();
		if (remoteHostId) {
			if (!projectId || !this.deps.listRemoteSkills) throw new Error("remote-unavailable");
			return this.deps.listRemoteSkills(remoteHostId, projectId, registry);
		}
		return this.deps.listExistingSkills(projectId, registry);
	}

	private preemptAuto(): void {
		if (this.runningKind !== "auto") return;
		this.cancel();
	}

	private beginRun(kind: "auto" | "manual"): number {
		this.runGeneration += 1;
		this.runningKind = kind;
		if (kind === "manual") this.autoProjectId = undefined;
		this.deps.emitChanged({ reason: "status-changed" });
		return this.runGeneration;
	}

	private endRun(gen: number): void {
		if (gen === this.runGeneration && this.runningKind !== null) {
			this.runningKind = null;
			this.autoProjectId = undefined;
			this.deps.emitChanged({ reason: "status-changed" });
		}
	}
}
