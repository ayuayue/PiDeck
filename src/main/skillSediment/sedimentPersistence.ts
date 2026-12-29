/** 受管技能的所有登记变更共用一个顺序队列，避免异步保存、归档和计数互相覆盖。 */
import { join } from "node:path";
import { SedimentJournal, mergeRegistration, type Receipt } from "./sedimentJournal";
import { validateRenderedSkillMarkdown, parseSimpleFrontmatter } from "./sedimentPrompts";
import { isLocalProject } from "../../shared/projectLocation";
import { isActiveProposal, isSkillSedimentHistory, type SkillSedimentHistoryStatus } from "../../shared/types/skillSediment";
import type { SkillSedimentApproveInput, SkillSedimentApproveOutcome, SkillSedimentManagedEntry, SkillSedimentProposal, SkillSedimentResult } from "../../shared/types/skillSediment";
import type { SkillSedimentServiceDeps } from "./SkillSedimentService";
import { remoteSkillCanonicalPath } from "./remoteSkillSediment";
import { sameLocation } from "./skillIdentity";
import { projectVersion } from "./sedimentSources";
import { buildManagedEntryRecord, incrementMentionedUsage } from "./sedimentProposals";
import { computeApprovalHash, computeSha256, nextCooldownUntil, type TranscriptMessage } from "./sedimentRules";
import type { SedimentStore } from "./sedimentStore";
import { archiveManagedSkill, restoreManagedSkill } from "./skillArchive";
import { writeSedimentSkill, type SkillWriteResult } from "./skillWriter";

type SavedSkill = Extract<SkillWriteResult, { ok: true }>;

export class SedimentPersistence {
	private queue: Promise<void> = Promise.resolve();
	private readonly saving = new Set<string>();
	private readonly journal: SedimentJournal;
	constructor(
		private readonly deps: SkillSedimentServiceDeps,
		private readonly store: SedimentStore,
		private readonly now: () => number,
	) {
		this.journal = new SedimentJournal(deps, store);
		this.queue = this.journal.undoInterruptedUpdates();
	}
	private enqueue<T>(run: () => Promise<T>): Promise<T> {
		const next = this.queue.then(run);
		this.queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}
	whenRecovered() {
		return this.queue;
	}
	forgetHost(hostId: string) {
		return this.enqueue(async () => {
			if (!hostId) throw new Error("remote-unavailable");
			this.journal.forgetHost(hostId);
			const registry = this.store.readRegistry();
			const kept = registry.filter((entry) => entry.hostId !== hostId);
			if (kept.length === registry.length) return;
			this.store.writeRegistry(kept);
			this.deps.emitChanged({ reason: "status-changed" });
		});
	}
	isSaving(id: string) {
		return this.saving.has(id) || !!this.journal.pending(id);
	}

	/** 忽略提案（幂等）：只静音实际会话；只有自动提案推进冷却。 */
	dismiss(proposalId: string): SkillSedimentResult<SkillSedimentProposal> {
		const proposals = this.store.readProposals();
		const target = proposals.find((item) => item.id === proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (this.isSaving(proposalId)) return { ok: false, code: "busy" };
		if (!isActiveProposal(target)) return { ok: true, value: target };
		const now = this.now();
		const updated: SkillSedimentProposal = { ...target, status: "dismissed", updatedAt: now };
		this.store.writeProposals(proposals.map((item) => (item.id === updated.id ? updated : item)));
		const state = this.store.readState();
		const session = target.sourceKind !== "mcp" && target.sourceKind !== "memory";
		if (session && !state.mutedSessions.includes(target.sessionId)) state.mutedSessions.push(target.sessionId);
		if (target.discovery || (!target.manual && session)) {
			state.dismissedFingerprints.push({ fingerprint: target.fingerprint, dismissedAt: now });
			state.consecutiveDismisses += 1;
			state.cooldownUntil = nextCooldownUntil(state.consecutiveDismisses, now);
		}
		this.store.writeState(state);
		this.deps.emitChanged({ reason: "proposal-dismissed", proposalId: updated.id, sessionId: updated.sessionId });
		return { ok: true, value: updated };
	}

	/** ID 与用户确认时的终态必须同时匹配。同步读改写，不能跨 await 复用快照。 */
	deleteProposal(proposalId: string, expectedStatus: SkillSedimentHistoryStatus): SkillSedimentResult<null> {
		if (this.saving.has(proposalId)) return { ok: false, code: "busy" };
		const proposals = this.store.readProposals();
		const target = proposals.find((p) => p.id === proposalId);
		if (!target) return { ok: true, value: null };
		if (!isSkillSedimentHistory(target.status) || target.status !== expectedStatus) return { ok: false, code: "proposal-not-active" };
		if (!this.journal.canForget(proposalId)) return { ok: false, code: "write-recovery-required" };
		this.store.writeProposals(proposals.filter((p) => p.id !== proposalId));
		this.deps.emitChanged({ reason: "proposal-deleted", proposalId, sessionId: target.sessionId });
		return { ok: true, value: null };
	}

	/** 从收件箱主动重开未确认的远端更新时，与批准操作共用同一顺序队列。 */
	async reconcilePreview(id: string) {
		if (this.saving.has(id) || !this.journal.pending(id)) return;
		return this.enqueue(async () => {
			this.journal.recover();
			await this.journal.reconcileRemote(id);
			if (!this.journal.pending(id)) this.deps.emitChanged({ reason: "proposal-updated", proposalId: id });
		});
	}
	approve(input: SkillSedimentApproveInput): Promise<SkillSedimentResult<SkillSedimentApproveOutcome>> {
		return this.enqueue(async () => {
			this.saving.add(input.proposalId);
			try {
				return await this.save(input);
			} finally {
				this.saving.delete(input.proposalId);
			}
		});
	}
	private async save(input: SkillSedimentApproveInput): Promise<SkillSedimentResult<SkillSedimentApproveOutcome>> {
		this.journal.recover();
		const conflict = await this.journal.reconcileRemote(input.proposalId);
		if (conflict) return { ok: false, code: conflict };
		const pending = this.journal.pending(input.proposalId);
		if (pending) return { ok: false, code: pending.phase === "confirmed" ? "remote-registration-pending" : "write-recovery-required" };
		const target = this.store.readProposals().find((item) => item.id === input.proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (target.status === "approved") return { ok: false, code: "already-approved" };
		if (target.status !== "ready" || !target.draft) return { ok: false, code: "proposal-not-active" };
		const draft = target.draft;
		const project = target.projectId ? this.deps.getProject(target.projectId) : undefined;
		const hostId = project && !isLocalProject(project) ? project.locator.hostId : undefined;
		if (target.remoteHostId !== hostId) return { ok: false, code: "remote-unavailable" };
		if ((target.scope === "project" || input.targetKind.startsWith("project-")) && (!project || project.missing || project.kind === "chat")) return { ok: false, code: "project-missing" };
		if (target.projectVersion && projectVersion(project) !== target.projectVersion) return { ok: false, code: "source-changed" };
		if (target.action === "update") {
			if (!draft.previewId || input.previewId !== draft.previewId || !draft.baseHash || input.expectedBaseHash !== draft.baseHash || !draft.basePath || input.name !== target.targetSkill || input.targetKind !== target.suggestedTargetKind) return { ok: false, code: "base-content-changed" };
			if (hostId && draft.basePath !== remoteSkillCanonicalPath(hostId, input.targetKind, input.name)) return { ok: false, code: "base-content-changed" };
		}
		const version = projectVersion(project);
		const checkProject = () => {
			const latest = target.projectId ? this.deps.getProject(target.projectId) : undefined;
			if (target.projectId && (!latest || latest.missing)) return "project-missing";
			if (projectVersion(latest) !== version) return "source-changed";
			return undefined;
		};
		const registry = this.store.readRegistry();
		if (target.action === "create") {
			const skills = hostId && target.projectId ? await this.deps.listRemoteSkills?.(hostId, target.projectId, registry) : await this.deps.listExistingSkills(target.projectId, registry);
			if (skills?.some((item) => item.name.toLowerCase() === input.name)) return { ok: false, code: "skill-already-exists" };
		}
		const changed = checkProject();
		if (changed) return { ok: false, code: changed };
		const request = { ...input, action: target.action, expectedBaseHash: draft.baseHash, registry };
		const approvedDraft = { ...draft, name: input.name, markdown: input.markdown.replace(/\r\n/g, "\n"), approvalHash: input.approvalHash, references: (input.references ?? []).map((ref) => ({ ...ref, content: ref.content.replace(/\r\n/g, "\n") })) };
		const proposal = { ...target, draft: approvedDraft };
		const prepare = (result: SavedSkill, previousRefs?: Record<string, string | null>): Receipt => {
			const changed = checkProject();
			if (changed) throw new Error(changed);
			const receipt = this.receipt(proposal, input, result, registry);
			receipt.previousRefs = previousRefs;
			this.journal.prepare(receipt);
			return receipt;
		};
		let saved: Receipt | undefined;
		if (hostId) {
			if (!this.deps.writeRemoteSkill || !target.projectId) return { ok: false, code: "remote-unavailable" };
			if (input.references?.length) return { ok: false, code: "remote-references-unsupported" };
			const checked = validateRenderedSkillMarkdown(input.name, input.markdown);
			if (!checked.ok) return checked;
			if (computeApprovalHash(input.markdown) !== input.approvalHash) return { ok: false, code: "approval-hash-mismatch" };
			const path = remoteSkillCanonicalPath(hostId, input.targetKind, input.name);
			const resultShape: SavedSkill = { ok: true, scope: input.targetKind.startsWith("project-") ? "project" : "global", path, contentHash: computeSha256(input.markdown) };
			const receipt = prepare(resultShape);
			const result = await this.deps.writeRemoteSkill({ ...request, hostId, projectId: target.projectId }).catch(() => ({ ok: false as const, code: "post-write-verify-failed" }));
			if (!result.ok) {
				if (result.code === "post-write-verify-failed") return { ok: false, code: "write-recovery-required" };
				this.journal.finish(target.id);
				return result;
			}
			if (result.path !== path || result.scope !== resultShape.scope || result.contentHash !== resultShape.contentHash) return { ok: false, code: "write-recovery-required" };
			// 在外部确认后先保存独立凭据，补登记即使跨过原提案有效期也能收敛。
			let durable = true;
			try {
				this.journal.confirm(receipt);
			} catch {
				durable = false;
				this.deps.logger?.warn("skill-sediment remote confirmation journal unavailable");
			}
			try {
				this.store.commitApproval(receipt.proposal, mergeRegistration(registry, receipt.managed), true);
			} catch {
				return { ok: false, code: durable ? "remote-registration-pending" : "remote-registration-failed" };
			}
			saved = receipt;
		} else {
			let retain = false;
			try {
				const result = await writeSedimentSkill({
					...request,
					projectId: target.projectId,
					expectedPath: draft.basePath,
					baseReferenceHashes: draft.baseReferenceHashes,
					isProjectTrusted: async () => (project && isLocalProject(project) ? this.deps.isProjectTrusted(project) : false),
					isChatProject: project?.kind === "chat",
					roots: this.deps.resolveTargetRoots(project),
					onAfterWrite: this.deps.invalidateSkillCache,
					onPrepared: (result, previousRefs) => {
						saved = prepare(result, previousRefs);
					},
					onVerified: () => {
						if (!saved) throw new Error("sediment-store-write-failed");
						this.store.commitApproval(saved.proposal, mergeRegistration(registry, saved.managed));
					},
				});
				if (!result.ok) {
					retain = result.code === "write-recovery-required";
					return result;
				}
			} finally {
				if (!retain) this.journal.finish(target.id);
			}
		}
		if (!saved) throw new Error("sediment-store-write-failed");
		this.journal.finish(target.id);
		this.deps.emitChanged({ reason: "proposal-approved", proposalId: target.id, sessionId: target.sessionId });
		return { ok: true, value: { proposal: saved.proposal, managed: saved.managed, path: saved.managed.path, canReloadPi: !hostId && this.deps.canReloadPiSession(target.sessionId) } };
	}

	private receipt(target: SkillSedimentProposal, input: Pick<SkillSedimentApproveInput, "name" | "targetKind">, result: SavedSkill, registry: SkillSedimentManagedEntry[]): Receipt {
		const now = this.now(),
			host = target.remoteHostId;
		const previous = registry.find((entry) => sameLocation(entry, { name: input.name, kind: input.targetKind, hostId: host, projectId: target.projectId, path: result.path }));
		const managed = buildManagedEntryRecord({
			existingEntry: previous,
			name: input.name,
			path: result.path,
			scope: result.scope,
			targetKind: input.targetKind,
			projectId: target.projectId,
			remoteHostId: host,
			sourceSessionId: target.sessionId,
			contentHash: result.contentHash,
			writtenRefs: [...new Set([...(previous?.references ?? []), ...(result.references ?? [])])],
			now,
		});
		const description = parseSimpleFrontmatter(target.draft?.markdown ?? "")?.fields.description ?? target.description;
		const proposal: SkillSedimentProposal = { ...target, status: "approved", name: input.name, description, scope: result.scope, savedPath: result.path, savedTargetKind: input.targetKind, updatedAt: now, draft: target.draft ? { ...target.draft, description } : undefined };
		return { proposal, managed, phase: host ? "sending" : "local" };
	}

	recordUsage(sessionId: string, projectId: string | undefined, hostId: string | undefined, messages: readonly TranscriptMessage[]) {
		return this.enqueue(async () => {
			const updated = incrementMentionedUsage(this.store.readRegistry(), messages, this.now(), sessionId, projectId, hostId);
			if (updated) this.store.writeRegistry(updated);
		});
	}

	move(id: string, restore: boolean): Promise<SkillSedimentResult<SkillSedimentManagedEntry>> {
		return this.enqueue(async () => {
			const registry = this.store.readRegistry();
			const entry = registry.find((item) => item.id === id);
			if (!entry) return { ok: false, code: "target-skill-not-found" };
			const project = entry.projectId ? this.deps.getProject(entry.projectId) : undefined;
			if (entry.hostId) return { ok: false, code: "remote-archive-unsupported" };
			if (entry.targetKind.startsWith("project-")) {
				if (!project || project.missing || !isLocalProject(project) || project.kind === "chat") return { ok: false, code: "project-missing" };
				if (!(await this.deps.isProjectTrusted(project))) return { ok: false, code: "project-untrusted" };
			}
			if (restore && (await this.deps.listExistingSkills(entry.projectId, registry)).some((item) => item.name.toLowerCase() === entry.name)) return { ok: false, code: "skill-already-exists" };
			const request = { entry, roots: this.deps.resolveTargetRoots(project), archiveRoot: join(this.deps.root, "archive") };
			const now = this.now();
			this.journal.prepareMove(entry, restore, now);
			const result = restore ? await restoreManagedSkill(request) : await archiveManagedSkill(request);
			if (!result.ok) {
				if (result.code !== "write-recovery-required") this.journal.finishMove();
				return result;
			}
			const updated: SkillSedimentManagedEntry = "archivePath" in result ? { ...entry, archivedAt: now, archivePath: result.archivePath, updatedAt: now } : { ...entry, path: result.path, archivedAt: undefined, archivePath: undefined, updatedAt: now };
			try {
				this.deps.invalidateSkillCache();
				this.store.writeRegistry(registry.map((item) => (item.id === id ? updated : item)));
			} catch {
				const rollback = restore ? await archiveManagedSkill({ ...request, entry: updated }) : await restoreManagedSkill({ ...request, entry: updated, undoArchive: true });
				if (rollback.ok) this.journal.finishMove();
				return { ok: false, code: rollback.ok ? "sediment-store-write-failed" : "write-recovery-required" };
			}
			this.journal.finishMove();
			this.deps.emitChanged({ reason: restore ? "managed-restored" : "managed-archived" });
			return { ok: true, value: updated };
		});
	}
}
