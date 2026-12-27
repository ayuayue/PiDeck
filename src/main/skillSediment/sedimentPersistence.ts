/** 受管技能的所有登记变更共用一个顺序队列，避免异步保存、归档和计数互相覆盖。 */
import { join } from "node:path";
import { existsSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { SKILL_TARGET_KINDS } from "../../shared/types/skillSediment";
import { isLocalProject } from "../../shared/projectLocation";
import type { SkillSedimentApproveInput, SkillSedimentApproveOutcome, SkillSedimentManagedEntry, SkillSedimentProposal, SkillSedimentResult } from "../../shared/types/skillSediment";
import type { SkillSedimentServiceDeps } from "./SkillSedimentService";
import { matchesRemoteSkill, remoteSkillCanonicalPath } from "./remoteSkillSediment";
import { normalizePathKey } from "./sedimentHelpers";
import { buildManagedEntryRecord, incrementMentionedUsage } from "./sedimentProposals";
import { isValidSkillSlug, type TranscriptMessage } from "./sedimentRules";
import type { SedimentStore } from "./sedimentStore";
import { archiveManagedSkill, restoreManagedSkill } from "./skillArchive";
import { writeSedimentSkill, type SkillWriteResult } from "./skillWriter";

type SavedSkill = Extract<SkillWriteResult, { ok: true }>;

export class SedimentPersistence {
	private queue: Promise<void> = Promise.resolve();
	private readonly saving = new Set<string>();
	private readonly pendingFile: string;
	constructor(
		private readonly deps: SkillSedimentServiceDeps,
		private readonly store: SedimentStore,
		private readonly now: () => number,
	) {
		this.pendingFile = join(deps.root, "remote-registration.json");
		this.recoverRemote();
	}

	/** 仅重放已确认的远端写入的本地登记，绝不重发 SSH 请求。 */
	private recoverRemote(): boolean {
		if (!existsSync(this.pendingFile)) return true;
		try {
			const pending = JSON.parse(readFileSync(this.pendingFile, "utf8"));
			const target = this.store.readProposals().find((p) => p.id === pending.proposalId);
			if (!target?.remoteHostId || !target.projectId || !SKILL_TARGET_KINDS.includes(pending.targetKind) || typeof pending.name !== "string" || !isValidSkillSlug(pending.name) || typeof pending.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(pending.contentHash)) return false;
			if (target.status !== "approved") {
				const path = remoteSkillCanonicalPath(target.remoteHostId, pending.targetKind, pending.name);
				this.register(target, pending, { ok: true, contentHash: pending.contentHash, scope: pending.targetKind.startsWith("project-") ? "project" : "global", path }, this.store.readRegistry());
			}
			rmSync(this.pendingFile, { force: true });
			return true;
		} catch {
			this.deps.logger?.warn("skill-sediment remote registration pending");
			return false;
		}
	}
	private enqueue<T>(run: () => Promise<T>): Promise<T> {
		const next = this.queue.then(run);
		this.queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}
	isSaving(id: string) {
		return this.saving.has(id);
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
		if (!this.recoverRemote() && this.store.readProposals().some((p) => p.id === input.proposalId && p.remoteHostId)) return { ok: false, code: "remote-registration-pending" };
		const target = this.store.readProposals().find((item) => item.id === input.proposalId);
		if (!target) return { ok: false, code: "proposal-not-found" };
		if (target.status === "approved") return { ok: false, code: "already-approved" };
		if (target.status !== "ready" || !target.draft) return { ok: false, code: "proposal-not-active" };
		const draft = target.draft;
		const project = target.projectId ? this.deps.getProject(target.projectId) : undefined;
		const hostId = project && !isLocalProject(project) ? project.locator.hostId : undefined;
		if (target.remoteHostId !== hostId) return { ok: false, code: "remote-unavailable" };
		if (input.targetKind.startsWith("project-") && !project) return { ok: false, code: "project-missing" };
		if (target.action === "update") {
			if (!draft.previewId || input.previewId !== draft.previewId || !draft.baseHash || input.expectedBaseHash !== draft.baseHash || !draft.basePath || input.name !== target.targetSkill || input.targetKind !== target.suggestedTargetKind) return { ok: false, code: "base-content-changed" };
			if (hostId && draft.basePath !== remoteSkillCanonicalPath(hostId, input.targetKind, input.name)) return { ok: false, code: "base-content-changed" };
		}
		const registry = this.store.readRegistry();
		if (target.action === "create") {
			const skills = hostId && target.projectId ? await this.deps.listRemoteSkills?.(hostId, target.projectId, registry) : await this.deps.listExistingSkills(target.projectId, registry);
			if (skills?.some((item) => item.name.toLowerCase() === input.name)) return { ok: false, code: "skill-already-exists" };
		}
		const request = { ...input, action: target.action, expectedBaseHash: draft.baseHash, registry };
		let outcome: SkillSedimentApproveOutcome | undefined;
		const register = (result: SavedSkill) => {
			outcome = this.register(target, input, result, registry);
		};
		if (hostId) {
			if (!this.deps.writeRemoteSkill || !target.projectId) return { ok: false, code: "remote-unavailable" };
			const result = await this.deps.writeRemoteSkill({ ...request, hostId, projectId: target.projectId });
			if (!result.ok) return result;
			try {
				register(result);
			} catch {
				// 远端已确认写入，禁止用户重试时再次写入。保留结果用于恢复登记。
				const tmp = this.pendingFile + ".tmp";
				writeFileSync(tmp, JSON.stringify({ proposalId: target.id, targetKind: input.targetKind, name: input.name, contentHash: result.contentHash }));
				renameSync(tmp, this.pendingFile);
				return { ok: false, code: "remote-registration-pending" };
			}
		} else {
			const result = await writeSedimentSkill({
				...request,
				expectedPath: draft.basePath,
				baseReferenceHashes: draft.baseReferenceHashes,
				isProjectTrusted: async () => (project && isLocalProject(project) ? this.deps.isProjectTrusted(project) : false),
				isChatProject: project?.kind === "chat",
				roots: this.deps.resolveTargetRoots(project),
				onAfterWrite: this.deps.invalidateSkillCache,
				onVerified: register,
			});
			if (!result.ok) return result;
		}
		if (!outcome) throw new Error("sediment-store-write-failed");
		this.deps.emitChanged({ reason: "proposal-approved", proposalId: target.id, sessionId: target.sessionId });
		return { ok: true, value: outcome };
	}

	private register(target: SkillSedimentProposal, input: Pick<SkillSedimentApproveInput, "name" | "targetKind">, result: SavedSkill, registry: SkillSedimentManagedEntry[]): SkillSedimentApproveOutcome {
		const now = this.now(),
			host = target.remoteHostId;
		const key = host ? result.path : normalizePathKey(result.path);
		const previous = registry.find((entry) => (host ? matchesRemoteSkill(entry, host, target.projectId ?? "", result.scope, key) : !entry.hostId && !entry.archivedAt && normalizePathKey(entry.path) === key));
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
		const proposal: SkillSedimentProposal = { ...target, status: "approved", name: input.name, savedPath: result.path, savedTargetKind: input.targetKind, updatedAt: now };
		const canReloadPi = !host && this.deps.canReloadPiSession(target.sessionId);
		this.store.commitApproval(proposal, previous ? registry.map((item) => (item.id === managed.id ? managed : item)) : [managed, ...registry]);
		return { proposal, managed, path: result.path, canReloadPi };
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
			const request = { entry, roots: this.deps.resolveTargetRoots(project), archiveRoot: join(this.deps.root, "archive") };
			const result = restore ? await restoreManagedSkill(request) : await archiveManagedSkill(request);
			if (!result.ok) return result;
			const now = this.now();
			const updated: SkillSedimentManagedEntry = "archivePath" in result ? { ...entry, archivedAt: now, archivePath: result.archivePath, updatedAt: now } : { ...entry, path: result.path, archivedAt: undefined, archivePath: undefined, updatedAt: now };
			try {
				this.deps.invalidateSkillCache();
				this.store.writeRegistry(registry.map((item) => (item.id === id ? updated : item)));
			} catch {
				const rollback = restore ? await archiveManagedSkill({ ...request, entry: updated }) : await restoreManagedSkill({ ...request, entry: updated });
				return { ok: false, code: rollback.ok ? "sediment-store-write-failed" : "write-failed" };
			}
			this.deps.emitChanged({ reason: restore ? "managed-restored" : "managed-archived" });
			return { ok: true, value: updated };
		});
	}
}
