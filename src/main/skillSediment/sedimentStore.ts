/**
 * 技能沉淀三份原子持久化存储（<root>/{state,proposals,registry}.json）。
 *
 * 硬约束：
 * - 临时文件 + renameSync 原子写，失败清理临时文件；
 * - 损坏 JSON 改名隔离为 `<file>.corrupt.<ts>` 并回退空初始态（绝不阻塞启动/会话）；
 * - proposals 自动标过期（14 天）并裁剪至 ≤ 100 条（先汰终态再汰最老）；
 * - dismissedFingerprints 自动清理超 30 天记录并裁剪至 ≤ 500 条。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_SEDIMENT_DISMISS_FINGERPRINT_TTL_MS, SKILL_SEDIMENT_MAX_DISMISSED_FINGERPRINTS, SKILL_SEDIMENT_MAX_PROPOSALS, SKILL_SEDIMENT_PROPOSAL_TTL_MS, SKILL_TARGET_KINDS, type SkillSedimentManagedEntry, type SkillSedimentProposal, type SkillTargetKind } from "../../shared/types/skillSediment";
import type { DismissedFingerprintRecord } from "./sedimentRules";

export const SEDIMENT_STATE_FILENAME = "state.json";
export const SEDIMENT_PROPOSALS_FILENAME = "proposals.json";
export const SEDIMENT_REGISTRY_FILENAME = "registry.json";

export type SedimentSessionState = {
	lastAnalyzedToolCalls: number;
	skillSnapshotHash?: string;
	lastCheckedAt: number;
};

export type SedimentStateFile = {
	version: 1;
	sessions: Record<string, SedimentSessionState>;
	mutedSessions: string[];
	consecutiveDismisses: number;
	cooldownUntil: number;
	dismissedFingerprints: DismissedFingerprintRecord[];
	lastRunAt: number | null;
	lastSkipReason: string | null;
};

export type SedimentProposalsFile = {
	version: 1;
	proposals: SkillSedimentProposal[];
};

export type SedimentRegistryFile = {
	version: 1;
	entries: SkillSedimentManagedEntry[];
};

export type SedimentStoreLogger = {
	warn: (message: string, meta?: Record<string, unknown>) => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createEmptyState(): SedimentStateFile {
	return {
		version: 1,
		sessions: {},
		mutedSessions: [],
		consecutiveDismisses: 0,
		cooldownUntil: 0,
		dismissedFingerprints: [],
		lastRunAt: null,
		lastSkipReason: null,
	};
}

function createEmptyProposals(): SedimentProposalsFile {
	return { version: 1, proposals: [] };
}

function createEmptyRegistry(): SedimentRegistryFile {
	return { version: 1, entries: [] };
}

function isTargetKind(value: unknown): value is SkillTargetKind {
	return typeof value === "string" && (SKILL_TARGET_KINDS as readonly string[]).includes(value);
}

function quarantineCorruptFile(filePath: string, now: number, logger?: SedimentStoreLogger): void {
	const backup = `${filePath}.corrupt.${now}`;
	try {
		renameSync(filePath, backup);
		logger?.warn("quarantined corrupt skill-sediment file", { filePath, backup });
	} catch {
		logger?.warn("failed to quarantine corrupt skill-sediment file", { filePath });
	}
}

function readJsonOrRecover(filePath: string, now: number, logger?: SedimentStoreLogger): unknown | null {
	if (!existsSync(filePath)) return null;
	try {
		return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
	} catch {
		quarantineCorruptFile(filePath, now, logger);
		return null;
	}
}

export function writeJsonAtomic(root: string, fileName: string, payload: unknown): void {
	mkdirSync(root, { recursive: true });
	const target = join(root, fileName);
	const tmp = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
	try {
		writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
		renameSync(tmp, target);
	} catch {
		rmSync(tmp, { force: true });
		throw new Error("sediment-store-write-failed");
	}
}

/** 清理超 30 天的拒绝指纹，并按时间保留最新 500 条。 */
export function pruneDismissedFingerprints(records: readonly DismissedFingerprintRecord[], now: number): DismissedFingerprintRecord[] {
	const kept = records.filter((item) => item.fingerprint && Number.isFinite(item.dismissedAt) && now - item.dismissedAt < SKILL_SEDIMENT_DISMISS_FINGERPRINT_TTL_MS);
	kept.sort((a, b) => b.dismissedAt - a.dismissedAt);
	return kept.slice(0, SKILL_SEDIMENT_MAX_DISMISSED_FINGERPRINTS);
}

/** 将超 14 天待审提案标记为 expired，并按「活跃优先、时间最新优先」裁剪至 100 条。 */
export function normalizeProposalsList(proposals: readonly SkillSedimentProposal[], now: number): { proposals: SkillSedimentProposal[]; changed: boolean } {
	let changed = false;
	const mapped = proposals.map((item) => {
		const isPending = item.status === "pending-brief" || item.status === "ready";
		const expiresAt = Number.isFinite(item.expiresAt) ? item.expiresAt : item.createdAt + SKILL_SEDIMENT_PROPOSAL_TTL_MS;
		// 旧自动摘要没有来源证明，不能继续把旧理由和引用发给模型，也不应占用待审名额。
		if (isPending && (now >= expiresAt || (item.status === "pending-brief" && !item.discovery))) {
			changed = true;
			return { ...item, status: "expired" as const, updatedAt: now, expiresAt };
		}
		return item.expiresAt === expiresAt ? item : { ...item, expiresAt };
	});
	if (mapped.length <= SKILL_SEDIMENT_MAX_PROPOSALS) {
		return { proposals: mapped, changed };
	}
	const isTerminal = (p: SkillSedimentProposal) => p.status === "approved" || p.status === "dismissed" || p.status === "expired";
	const sorted = [...mapped].sort((a, b) => {
		const ta = isTerminal(a) ? 1 : 0;
		const tb = isTerminal(b) ? 1 : 0;
		if (ta !== tb) return ta - tb;
		return b.updatedAt - a.updatedAt;
	});
	return { proposals: sorted.slice(0, SKILL_SEDIMENT_MAX_PROPOSALS), changed: true };
}

export class SedimentStore {
	constructor(
		private readonly root: string,
		private readonly logger?: SedimentStoreLogger,
		private readonly now: () => number = () => Date.now(),
	) {}

	readState(): SedimentStateFile {
		const ts = this.now();
		const filePath = join(this.root, SEDIMENT_STATE_FILENAME);
		const parsed = readJsonOrRecover(filePath, ts, this.logger);
		if (parsed === null) return createEmptyState();
		if (!isRecord(parsed) || parsed.version !== 1) {
			quarantineCorruptFile(filePath, ts, this.logger);
			return createEmptyState();
		}
		const sessions: SedimentStateFile["sessions"] = {};
		if (isRecord(parsed.sessions)) {
			for (const [id, entry] of Object.entries(parsed.sessions)) {
				if (!id || !isRecord(entry)) continue;
				const lastAnalyzedToolCalls = Number(entry.lastAnalyzedToolCalls);
				const lastCheckedAt = Number(entry.lastCheckedAt);
				if (!Number.isFinite(lastAnalyzedToolCalls) || lastAnalyzedToolCalls < 0) continue;
				sessions[id] = {
					lastAnalyzedToolCalls: Math.floor(lastAnalyzedToolCalls),
					...(typeof entry.skillSnapshotHash === "string" ? { skillSnapshotHash: entry.skillSnapshotHash } : {}),
					lastCheckedAt: Number.isFinite(lastCheckedAt) ? lastCheckedAt : 0,
				};
			}
		}
		const mutedSessions = Array.isArray(parsed.mutedSessions) ? parsed.mutedSessions.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
		const consecutiveDismisses = typeof parsed.consecutiveDismisses === "number" && Number.isFinite(parsed.consecutiveDismisses) && parsed.consecutiveDismisses >= 0 ? Math.floor(parsed.consecutiveDismisses) : 0;
		const cooldownUntil = typeof parsed.cooldownUntil === "number" && Number.isFinite(parsed.cooldownUntil) && parsed.cooldownUntil >= 0 ? parsed.cooldownUntil : 0;
		const rawFingerprints = Array.isArray(parsed.dismissedFingerprints) ? parsed.dismissedFingerprints : [];
		const dismissedFingerprints = pruneDismissedFingerprints(
			rawFingerprints.filter((item): item is DismissedFingerprintRecord => isRecord(item) && typeof item.fingerprint === "string" && typeof item.dismissedAt === "number"),
			ts,
		);
		const lastRunAt = typeof parsed.lastRunAt === "number" && Number.isFinite(parsed.lastRunAt) ? parsed.lastRunAt : null;
		const lastSkipReason = typeof parsed.lastSkipReason === "string" ? parsed.lastSkipReason : null;
		return { version: 1, sessions, mutedSessions: [...new Set(mutedSessions)], consecutiveDismisses, cooldownUntil, dismissedFingerprints, lastRunAt, lastSkipReason };
	}

	writeState(state: SedimentStateFile): void {
		const normalized: SedimentStateFile = {
			...state,
			version: 1,
			mutedSessions: [...new Set(state.mutedSessions)],
			dismissedFingerprints: pruneDismissedFingerprints(state.dismissedFingerprints, this.now()),
		};
		writeJsonAtomic(this.root, SEDIMENT_STATE_FILENAME, normalized);
	}

	readProposals(): SkillSedimentProposal[] {
		const ts = this.now();
		const filePath = join(this.root, SEDIMENT_PROPOSALS_FILENAME);
		const parsed = readJsonOrRecover(filePath, ts, this.logger);
		if (parsed === null) return [];
		if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.proposals)) {
			quarantineCorruptFile(filePath, ts, this.logger);
			return [];
		}
		const valid = parsed.proposals.filter((item): item is SkillSedimentProposal => isRecord(item) && typeof item.id === "string" && typeof item.name === "string" && typeof item.sessionId === "string" && isTargetKind(item.suggestedTargetKind));
		const normalized = normalizeProposalsList(valid, ts);
		return normalized.proposals;
	}

	writeProposals(proposals: readonly SkillSedimentProposal[]): SkillSedimentProposal[] {
		const normalized = normalizeProposalsList(proposals, this.now()).proposals;
		const payload: SedimentProposalsFile = { version: 1, proposals: normalized };
		writeJsonAtomic(this.root, SEDIMENT_PROPOSALS_FILENAME, payload);
		return normalized;
	}

	readRegistry(): SkillSedimentManagedEntry[] {
		const ts = this.now();
		const filePath = join(this.root, SEDIMENT_REGISTRY_FILENAME);
		const parsed = readJsonOrRecover(filePath, ts, this.logger);
		if (parsed === null) return [];
		if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
			quarantineCorruptFile(filePath, ts, this.logger);
			return [];
		}
		return parsed.entries.filter((item): item is SkillSedimentManagedEntry => isRecord(item) && typeof item.id === "string" && typeof item.name === "string" && typeof item.path === "string" && isTargetKind(item.targetKind) && typeof item.contentHash === "string");
	}

	/** 三份快照在同一同步临界区替换。失败时撤回前两份，交由本地写入器撤回文件。 */
	commitApproval(saved: SkillSedimentProposal, registry: readonly SkillSedimentManagedEntry[], recovery = false): void {
		const proposals = this.readProposals();
		const current = proposals.find((item) => item.id === saved.id);
		if (!recovery && (!current || current.status !== "ready" || current.draft?.previewId !== saved.draft?.previewId)) throw new Error("sediment-store-write-failed");
		const state = this.readState();
		let stateWritten = false,
			proposalsWritten = false;
		try {
			if (!recovery || !state.dismissedFingerprints.some((item) => item.dismissedAt > saved.updatedAt)) {
				this.writeState({ ...state, consecutiveDismisses: 0, cooldownUntil: 0 });
				stateWritten = true;
			}
			this.writeProposals(current ? proposals.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...proposals]);
			proposalsWritten = true;
			this.writeRegistry(registry);
		} catch {
			try {
				if (proposalsWritten) this.writeProposals(proposals);
			} finally {
				if (stateWritten) this.writeState(state);
			}
			throw new Error("sediment-store-write-failed");
		}
	}

	writeRegistry(entries: readonly SkillSedimentManagedEntry[]): void {
		const payload: SedimentRegistryFile = { version: 1, entries: [...entries] };
		writeJsonAtomic(this.root, SEDIMENT_REGISTRY_FILENAME, payload);
	}
}
