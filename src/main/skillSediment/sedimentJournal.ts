/** 审批操作在发布文件前写入凭据，恢复只补齐宿主登记，不重放外部写入。 */
import { resolveSafeDirectory, resolveTargetBase, replaceChecked } from "./skillWriter";
import { isLocalProject } from "../../shared/projectLocation";
import { existsSync, lstatSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { SKILL_TARGET_KINDS, type SkillSedimentApproveOutcome, type SkillSedimentManagedEntry, type SkillSedimentProposal } from "../../shared/types/skillSediment";
import type { SkillSedimentServiceDeps } from "./SkillSedimentService";
import { computeSha256, isValidReferenceFilename, isValidSkillSlug } from "./sedimentRules";
import { normalizePathKey, targetFileForKind } from "./sedimentHelpers";
import { projectVersion } from "./sedimentSources";
import { matchesSkillFile, sameLocation } from "./skillIdentity";
import { remoteSkillCanonicalPath } from "./remoteSkillSediment";
import { buildManagedEntryRecord } from "./sedimentProposals";
import { writeJsonAtomic, type SedimentStore } from "./sedimentStore";

export type Receipt = Pick<SkillSedimentApproveOutcome, "proposal" | "managed"> & { phase: "local" | "sending" | "confirmed"; previousRefs?: Record<string, string | null> };
const MOVE = "archive-move.json";
const LOCAL = "local-registration.json";
const REMOTE = "remote-registration.json";

function valid(value: unknown): value is Receipt {
	if (!value || typeof value !== "object" || !("proposal" in value) || !("managed" in value) || !("phase" in value)) return false;
	const p = value.proposal,
		m = value.managed;
	if (!p || typeof p !== "object" || !("id" in p) || typeof p.id !== "string" || !m || typeof m !== "object") return false;
	return (
		"id" in m &&
		typeof m.id === "string" &&
		"path" in m &&
		typeof m.path === "string" &&
		"name" in m &&
		typeof m.name === "string" &&
		isValidSkillSlug(m.name) &&
		"targetKind" in m &&
		SKILL_TARGET_KINDS.some((k) => k === m.targetKind) &&
		"contentHash" in m &&
		typeof m.contentHash === "string" &&
		/^[a-f0-9]{64}$/.test(m.contentHash) &&
		["local", "sending", "confirmed"].includes(String(value.phase))
	);
}

/** 一条登记只替换同一位置的活动版本，已归档版本始终保留。 */
export function mergeRegistration(registry: SkillSedimentManagedEntry[], managed: SkillSedimentManagedEntry) {
	const target = { name: managed.name, path: managed.path, kind: managed.targetKind, hostId: managed.hostId, projectId: managed.projectId };
	return [managed, ...registry.filter((item) => item.id !== managed.id && !sameLocation(item, target))];
}

export class SedimentJournal {
	private records = new Map<string, Receipt>();
	private invalid = new Set<string>();
	private readonly deferredCleanup = new Set<string>();
	constructor(
		private readonly deps: SkillSedimentServiceDeps,
		private readonly store: SedimentStore,
	) {
		for (const file of [LOCAL, REMOTE]) {
			const path = join(deps.root, file);
			if (!existsSync(path)) continue;
			try {
				const payload = JSON.parse(readFileSync(path, "utf8"));
				const records: unknown[] = Array.isArray(payload?.records) ? payload.records : [this.legacy(payload)];
				for (const item of records) {
					if (!valid(item) || (file === LOCAL) !== (item.phase === "local")) throw new Error("invalid-receipt");
					this.records.set(item.proposal.id, item);
				}
			} catch {
				this.invalid.add(file);
				deps.logger?.warn("skill-sediment invalid registration journal");
			}
		}
		this.recover();
		this.recoverMove();
	}
	/** 记录原子移动意图。重启时仅在来源已消失且唯一目标完全匹配时补登记，不再移动目录。 */
	prepareMove(entry: SkillSedimentManagedEntry, restore: boolean, now: number) {
		if (existsSync(join(this.deps.root, MOVE)) && !this.recoverMove()) throw new Error("write-recovery-required");
		writeJsonAtomic(this.deps.root, MOVE, { id: entry.id, contentHash: entry.contentHash, restore, now });
	}
	finishMove() {
		try {
			rmSync(join(this.deps.root, MOVE), { force: true });
		} catch {
			this.deps.logger?.warn("skill-sediment move receipt cleanup deferred");
		}
	}
	private recoverMove() {
		const file = join(this.deps.root, MOVE);
		if (!existsSync(file)) return true;
		try {
			const pending = JSON.parse(readFileSync(file, "utf8"));
			const registry = this.store.readRegistry();
			const entry = registry.find((item) => item.id === pending.id);
			if (!entry || entry.hostId || entry.contentHash !== pending.contentHash || !isValidSkillSlug(entry.name) || !/^[a-z0-9_-]+$/i.test(entry.id) || typeof pending.restore !== "boolean" || !Number.isFinite(pending.now)) return false;
			if (!!entry.archivedAt !== pending.restore) {
				this.finishMove();
				return true;
			}
			const project = entry.projectId ? this.deps.getProject(entry.projectId) : undefined;
			if (entry.projectId && (!project || !isLocalProject(project) || project.missing)) return false;
			const active = targetFileForKind(this.deps.resolveTargetRoots(project), entry.targetKind, entry.name);
			if (!active || normalizePathKey(active) !== normalizePathKey(entry.path)) return false;
			const archiveRoot = join(this.deps.root, "archive");
			const archived = join(existsSync(archiveRoot) ? realpathSync.native(archiveRoot) : archiveRoot, entry.id, entry.name, "SKILL.md");
			const [from, to] = pending.restore ? [archived, active] : [active, archived];
			if (!existsSync(from) && matchesSkillFile(entry, to)) {
				const updated = { ...entry, updatedAt: pending.now, archivedAt: pending.restore ? undefined : pending.now, archivePath: pending.restore ? undefined : dirname(archived) };
				this.store.writeRegistry(registry.map((item) => (item.id === entry.id ? updated : item)));
			} else if (!matchesSkillFile(entry, from) || existsSync(to)) return false;
			this.finishMove();
			return true;
		} catch {
			this.deps.logger?.warn("skill-sediment move recovery deferred");
			return false;
		}
	}
	/** 兼容旧版单条、已经由远端确认的补登记文件。 */
	private legacy(raw: Record<string, unknown>): Receipt | undefined {
		const p = this.store.readProposals().find((item) => item.id === raw.proposalId);
		const kind = SKILL_TARGET_KINDS.find((k) => k === raw.targetKind);
		if (!p?.remoteHostId || !p.projectId || !kind || typeof raw.name !== "string" || typeof raw.contentHash !== "string") return;
		const path = remoteSkillCanonicalPath(p.remoteHostId, kind, raw.name);
		const existingEntry = this.store.readRegistry().find((entry) => sameLocation(entry, { name: String(raw.name), kind, hostId: p.remoteHostId, projectId: p.projectId, path }));
		const managed = buildManagedEntryRecord({ existingEntry, name: raw.name, path, scope: kind.startsWith("project-") ? "project" : "global", targetKind: kind, projectId: p.projectId, remoteHostId: p.remoteHostId, sourceSessionId: p.sessionId, contentHash: raw.contentHash, now: p.updatedAt });
		return { phase: "confirmed", managed, proposal: { ...p, name: raw.name, status: "approved", savedPath: path, savedTargetKind: kind } };
	}
	private flush(file: string) {
		if (this.invalid.has(file)) throw new Error("write-recovery-required");
		const records = [...this.records.values()].filter((item) => (file === LOCAL) === (item.phase === "local"));
		if (records.length) writeJsonAtomic(this.deps.root, file, { version: 2, records });
		else rmSync(join(this.deps.root, file), { force: true });
		this.deferredCleanup.delete(file);
	}
	prepare(item: Receipt) {
		const id = item.proposal.id;
		if (this.records.has(id)) throw new Error("write-recovery-required");
		this.records.set(id, item);
		try {
			this.flush(item.phase === "local" ? LOCAL : REMOTE);
		} catch (e) {
			this.records.delete(id);
			throw e;
		}
	}
	confirm(item: Receipt) {
		item.phase = "confirmed";
		this.flush(REMOTE);
	}
	/** 退役后旧主机 ID 不再复用，保留回执会在下次恢复时重新登记。 */
	forgetHost(hostId: string) {
		const removed = [...this.records].filter(([, item]) => item.phase !== "local" && item.managed.hostId === hostId);
		if (!removed.length) return;
		for (const [id] of removed) this.records.delete(id);
		try {
			this.flush(REMOTE);
		} catch (error) {
			for (const [id, item] of removed) this.records.set(id, item);
			throw error;
		}
	}
	finish(id: string) {
		const item = this.records.get(id);
		if (!item) return;
		this.records.delete(id);
		try {
			this.flush(item.phase === "local" ? LOCAL : REMOTE);
		} catch {
			this.deferredCleanup.add(item.phase === "local" ? LOCAL : REMOTE);
			this.deps.logger?.warn("skill-sediment receipt cleanup deferred");
		}
	}
	/** 未清理的磁盘回执可能在下次启动时重新插入已删除的审批记录。 */
	canForget(id: string) {
		if (this.records.has(id) || this.invalid.size) return false;
		for (const file of this.deferredCleanup) this.flush(file);
		return true;
	}
	/** 只在用户重试同一操作时查询确切远端文件。响应不明不能当成文件缺失。 */
	async reconcileRemote(id: string) {
		const item = this.records.get(id);
		if (item?.phase !== "sending" || !this.deps.readRemoteSkill) return;
		const { managed, proposal } = item;
		if (!managed.hostId || !proposal.projectId) return;
		const project = this.deps.getProject(proposal.projectId);
		if (!project || project.missing || !("locator" in project) || project.locator.hostId !== managed.hostId || projectVersion(project) !== proposal.projectVersion) return;
		try {
			const current = await this.deps.readRemoteSkill(managed.hostId, proposal.projectId, managed.targetKind, managed.name);
			if (projectVersion(this.deps.getProject(proposal.projectId)) !== proposal.projectVersion) return;
			if (current !== null && computeSha256(current) === managed.contentHash) {
				this.confirm(item);
				this.recover();
				return;
			}
			// 只有已核实未生效才释放重试；不同版本交回冲突检查，绝不直接改写。
			this.finish(id);
			if (proposal.action === "create" && current !== null) return "skill-already-exists";
			if (proposal.action === "update" && (current === null || computeSha256(current) !== proposal.draft?.baseHash)) return "base-content-changed";
		} catch {
			this.deps.logger?.warn("skill-sediment remote result still unknown");
		}
	}
	pending(id: string) {
		return this.records.get(id);
	}
	/** 启动时不连接远端。已确认的结果独立于提案 TTL 和收件箱裁剪。 */
	recover() {
		for (const [id, item] of this.records) {
			if (item.phase === "sending") continue;
			try {
				const { proposal, managed } = item;
				const registry = this.store.readRegistry();
				const registered = registry.find((entry) => entry.id === managed.id || sameLocation(entry, { name: managed.name, path: managed.path, kind: managed.targetKind, hostId: managed.hostId, projectId: managed.projectId }));
				const superseded = registered && registered.contentHash !== managed.contentHash && registered.contentHash !== proposal.draft?.baseHash && registered.updatedAt > managed.updatedAt;
				if (registered && (registered.archivedAt || superseded || (registered.contentHash === managed.contentHash && this.store.readProposals().some((p) => p.id === id && p.status === "approved")))) {
					this.finish(id);
					continue;
				}
				if (item.phase === "local") {
					const project = managed.projectId ? this.deps.getProject(managed.projectId) : undefined;
					if (managed.projectId && (!project || project.missing || (proposal.projectVersion && projectVersion(project) !== proposal.projectVersion))) continue;
					const expected = targetFileForKind(this.deps.resolveTargetRoots(project), managed.targetKind, managed.name);
					if (!expected || normalizePathKey(expected) !== normalizePathKey(managed.path)) continue;
					// 启动对账只读取既定文件，不用日志中的任意路径写盘。外部变化需要重新审核。
					if (!matchesSkillFile(managed, expected) || !this.matchesAttachments(proposal, dirname(expected))) {
						if (proposal.action === "create" && !existsSync(expected)) this.finish(id);
						continue;
					}
				} else if (!managed.hostId || managed.path !== remoteSkillCanonicalPath(managed.hostId, managed.targetKind, managed.name)) continue;
				const active = this.store.readProposals().find((it) => it.id === id);
				if (active?.status === "dismissed") this.store.writeRegistry(mergeRegistration(registry, managed));
				else this.store.commitApproval(proposal, mergeRegistration(registry, managed), true);
				this.finish(id);
			} catch {
				this.deps.logger?.warn("skill-sediment registration still pending");
			}
		}
	}
	/** 主文件最后发布。它仍为原版本时，仅撤销能证明是本次操作写入的附件。
	 * 目录与信任均重新求值，凭据不提供待写绝对路径。重试遇到外部内容时原样保留。
	 */
	async undoInterruptedUpdates() {
		for (const [id, item] of this.records) {
			if (item.phase !== "local" || item.proposal.action !== "update" || !item.previousRefs) continue;
			const { managed, proposal, previousRefs } = item;
			const draft = proposal.draft;
			if (!draft?.baseHash) continue;
			try {
				const project = managed.projectId ? this.deps.getProject(managed.projectId) : undefined;
				if (managed.scope === "project" && (!project || !isLocalProject(project) || project.missing || !(await this.deps.isProjectTrusted(project)))) continue;
				if (project && proposal.projectVersion && projectVersion(project) !== proposal.projectVersion) continue;
				const roots = this.deps.resolveTargetRoots(project);
				const root = resolveTargetBase(managed.targetKind, roots);
				const expected = targetFileForKind(roots, managed.targetKind, managed.name);
				if (!root || !expected || normalizePathKey(expected) !== normalizePathKey(managed.path)) continue;
				const dir = await resolveSafeDirectory(root.boundaryRoot, dirname(expected));
				if (!dir || !matchesSkillFile({ ...managed, contentHash: draft.baseHash }, join(dir, "SKILL.md"))) continue;
				const refsDir = join(dir, "references");
				if ((await resolveSafeDirectory(dir, refsDir)) !== refsDir) continue;
				for (const ref of draft.references ?? []) {
					if (!isValidReferenceFilename(ref.filename)) throw new Error("invalid-reference-name");
					const previous = previousRefs[ref.filename];
					if ((previous !== null && typeof previous !== "string") || (previous === null ? null : computeSha256(previous)) !== draft.baseReferenceHashes?.[ref.filename]) throw new Error("invalid-registration");
					const file = join(refsDir, ref.filename);
					if (!existsSync(file) && previous === null) continue;
					const stat = lstatSync(file);
					if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("reference-invalid");
					const current = readFileSync(file, "utf8");
					if (current === previous) continue;
					await replaceChecked(file, ref.content, previous);
				}
				this.finish(id);
			} catch {
				this.deps.logger?.warn("skill-sediment reference recovery requires review");
			}
		}
	}
	private matchesAttachments(proposal: SkillSedimentProposal, dir: string) {
		for (const ref of proposal.draft?.references ?? []) {
			if (!isValidReferenceFilename(ref.filename)) return false;
			const parent = join(dir, "references"),
				file = join(parent, ref.filename);
			if (!lstatSync(parent).isDirectory()) return false;
			const st = lstatSync(file);
			if (!st.isFile() || st.size > 65536 || computeSha256(readFileSync(file, "utf8")) !== computeSha256(ref.content)) return false;
		}
		return true;
	}
}
