import { buildSessionIdAliasMap } from "../../shared/sessionIdAliases";
import { collectSessionSubtreeIds, isSessionDescendantOf } from "../../shared/sessionIdentity";
import { normalizeSessionAutoArchiveDays } from "../../shared/types/sessionAutoArchive";
import type { SessionCatalogEntry } from "./SessionCatalog";
import type { SessionRuntimeLogger } from "./SessionRuntimeCoordinator";

/**
 * 闲置会话自动归档器（Issue #655）。
 *
 * 首版只处理本机 native `pi` 已落盘会话（远端 SSH 不在后台主动建连；DSH 子代理目录
 * 独立于 catalog，且现有 DSH 归档只搬单个目录；ACP/媒体后端无文件归档链路）。
 *
 * 一致性规则：
 * - 以 projectId 内的完整会话子树（`isSessionDescendantOf` / `collectSessionSubtreeIds`）
 *   为原子归档单元，只从根节点发起，绝不拆开父子会话树；
 * - 子树内任意成员未超时、置顶、有活/激活中运行时、正聚焦或可见，整棵树跳过；
 * - 归档直接复用既有 `archive(sessionId)` 通道（不强停进程、不删除记录、不新增存储）。
 *
 * 注意：本文件会被 node --test 直接 import，仅使用可擦除语法（无 constructor 参数属性）。
 */

/** 启动后延迟检查时间（ms）：避开冷启动渲染与预热扫描。 */
export const SESSION_AUTO_ARCHIVE_STARTUP_DELAY_MS = 30_000;
/** 周期检查间隔（ms）：低频每日检查。 */
export const SESSION_AUTO_ARCHIVE_SWEEP_INTERVAL_MS = 24 * 60 * 60_000;
const DAY_MS = 86_400_000;

export interface SessionAutoArchivePlanOptions {
	enabled: boolean;
	olderThanDays: number;
	excludePinned: boolean;
	pinnedSessionIds?: readonly string[];
	focusedSessionId?: string;
	hasLiveRuntime: (sessionId: string) => boolean;
	isActivating: (sessionId: string) => boolean;
	isSessionVisible?: (sessionId: string) => boolean;
	hasPendingUiRequest?: (sessionId: string) => boolean;
	getLocalFilePath?: (sessionId: string) => string | undefined;
}

export interface SessionAutoArchiveCandidate {
	rootId: string;
	projectId: string;
	memberIds: string[];
}

export interface SessionAutoArchiveSettingsView {
	sessionAutoArchiveEnabled: boolean;
	sessionAutoArchiveOlderThanDays: number;
	sessionAutoArchiveExcludePinned: boolean;
	pinnedSessionIds?: readonly string[];
}

export interface SessionAutoArchiveCatalogGateway {
	listEntries(): SessionCatalogEntry[];
	getLocalFilePath(id: string): string | undefined;
}

export interface SessionAutoArchiveRuntimeGateway {
	getFocusedSession(): string | undefined;
	hasLiveRuntime(sessionId: string): boolean;
	isActivating(sessionId: string): boolean;
}

export type SessionAutoArchiveAction = (sessionId: string) => Promise<false | { leftoverCount: number } | unknown>;

export interface SessionAutoArchiverOptions {
	catalog: SessionAutoArchiveCatalogGateway;
	runtime: SessionAutoArchiveRuntimeGateway;
	getSettings: () => SessionAutoArchiveSettingsView;
	archiveSession: SessionAutoArchiveAction;
	onArchived?: (projectIds: string[]) => void;
	isSessionVisible?: (sessionId: string) => boolean;
	hasPendingUiRequest?: (sessionId: string) => boolean;
	logger?: SessionRuntimeLogger;
	startupDelayMs?: number;
	sweepIntervalMs?: number;
	now?: () => number;
}

function safeLocalFilePath(entry: SessionCatalogEntry, getLocalFilePath?: (sessionId: string) => string | undefined): string | undefined {
	if (!getLocalFilePath) return entry.filePath;
	try {
		return getLocalFilePath(entry.id);
	} catch {
		// ssh locator 在 getLocalFilePath 上抛稳定码，此处视为无本机路径直接跳过。
		return undefined;
	}
}

function isAutoArchivableEntry(entry: SessionCatalogEntry, getLocalFilePath?: (sessionId: string) => string | undefined): boolean {
	if (entry.status !== "active" || entry.noSession) return false;
	if (entry.supersededBy) return false;
	if ((entry.backend ?? "pi") !== "pi") return false;
	if (entry.environment !== "native") return false;
	if (entry.locator?.kind === "ssh") return false;
	return Boolean(safeLocalFilePath(entry, getLocalFilePath));
}

function isMemberProtected(member: SessionCatalogEntry, now: number, thresholdMs: number, pinnedIds: ReadonlySet<string>, focusedId: string | undefined, options: SessionAutoArchivePlanOptions): boolean {
	if (!isAutoArchivableEntry(member, options.getLocalFilePath)) return true;
	if (!Number.isFinite(member.updatedAt) || member.updatedAt <= 0 || now - member.updatedAt < thresholdMs) return true;
	if (options.excludePinned && pinnedIds.has(member.id)) return true;
	if (focusedId !== undefined && member.id === focusedId) return true;
	if (options.hasLiveRuntime(member.id) || options.isActivating(member.id)) return true;
	if (options.isSessionVisible?.(member.id) || options.hasPendingUiRequest?.(member.id)) return true;
	return false;
}

/**
 * 纯策略：从当前 catalog 快照算出本轮可安全自动归档的会话子树（按最久未活动升序）。
 */
export function planSessionAutoArchive(entries: readonly SessionCatalogEntry[], now: number, options: SessionAutoArchivePlanOptions): SessionAutoArchiveCandidate[] {
	if (!options.enabled) return [];
	const thresholdMs = normalizeSessionAutoArchiveDays(options.olderThanDays) * DAY_MS;
	const aliases = buildSessionIdAliasMap(entries);
	const pinnedIds = new Set<string>();
	if (options.excludePinned) {
		for (const rawId of options.pinnedSessionIds ?? []) {
			pinnedIds.add(aliases.get(rawId) ?? rawId);
		}
	}
	const focusedId = options.focusedSessionId ? (aliases.get(options.focusedSessionId) ?? options.focusedSessionId) : undefined;

	const byProject = new Map<string, SessionCatalogEntry[]>();
	for (const entry of entries) {
		const group = byProject.get(entry.projectId);
		if (group) group.push(entry);
		else byProject.set(entry.projectId, [entry]);
	}

	const planned: Array<SessionAutoArchiveCandidate & { maxUpdatedAt: number }> = [];
	for (const [projectId, projectEntries] of byProject) {
		const hasParent = new Set<string>();
		for (const candidate of projectEntries) {
			if (projectEntries.some((ancestor) => isSessionDescendantOf(candidate, ancestor))) {
				hasParent.add(candidate.id);
			}
		}
		const byId = new Map(projectEntries.map((entry) => [entry.id, entry] as const));
		for (const root of projectEntries) {
			// 非根节点绝不单独归档；父子成环的异常数据也没有根节点，保守跳过。
			if (hasParent.has(root.id)) continue;
			const memberIds = collectSessionSubtreeIds(projectEntries, root);
			const members = memberIds.map((id) => byId.get(id)).filter((entry): entry is SessionCatalogEntry => entry !== undefined);
			if (members.length === 0) continue;
			if (members.some((member) => isMemberProtected(member, now, thresholdMs, pinnedIds, focusedId, options))) continue;
			let maxUpdatedAt = 0;
			for (const member of members) {
				if (member.updatedAt > maxUpdatedAt) maxUpdatedAt = member.updatedAt;
			}
			planned.push({ rootId: root.id, projectId, memberIds, maxUpdatedAt });
		}
	}

	return planned.sort((a, b) => a.maxUpdatedAt - b.maxUpdatedAt || a.rootId.localeCompare(b.rootId)).map(({ rootId, projectId, memberIds }) => ({ rootId, projectId, memberIds }));
}

export class SessionAutoArchiver {
	private readonly catalog: SessionAutoArchiveCatalogGateway;
	private readonly runtime: SessionAutoArchiveRuntimeGateway;
	private readonly getSettings: () => SessionAutoArchiveSettingsView;
	private readonly archiveSession: SessionAutoArchiveAction;
	private readonly onArchived?: (projectIds: string[]) => void;
	private readonly isSessionVisible?: (sessionId: string) => boolean;
	private readonly hasPendingUiRequest?: (sessionId: string) => boolean;
	private readonly logger?: SessionRuntimeLogger;
	private readonly startupDelayMs: number;
	private readonly sweepIntervalMs: number;
	private readonly now: () => number;
	private startupTimer: NodeJS.Timeout | undefined;
	private intervalTimer: NodeJS.Timeout | undefined;
	private inFlight: Promise<string[]> | undefined;
	private stopped = false;

	constructor(options: SessionAutoArchiverOptions) {
		this.catalog = options.catalog;
		this.runtime = options.runtime;
		this.getSettings = options.getSettings;
		this.archiveSession = options.archiveSession;
		this.onArchived = options.onArchived;
		this.isSessionVisible = options.isSessionVisible;
		this.hasPendingUiRequest = options.hasPendingUiRequest;
		this.logger = options.logger;
		this.startupDelayMs = options.startupDelayMs ?? SESSION_AUTO_ARCHIVE_STARTUP_DELAY_MS;
		this.sweepIntervalMs = options.sweepIntervalMs ?? SESSION_AUTO_ARCHIVE_SWEEP_INTERVAL_MS;
		this.now = options.now ?? Date.now;
	}

	start(): void {
		if (this.startupTimer || this.intervalTimer) return;
		this.stopped = false;
		this.startupTimer = setTimeout(() => {
			this.startupTimer = undefined;
			void this.sweep();
		}, this.startupDelayMs);
		this.startupTimer.unref?.();
		this.intervalTimer = setInterval(() => {
			void this.sweep();
		}, this.sweepIntervalMs);
		this.intervalTimer.unref?.();
	}

	async stop(): Promise<void> {
		this.stopped = true;
		if (this.startupTimer) {
			clearTimeout(this.startupTimer);
			this.startupTimer = undefined;
		}
		if (this.intervalTimer) {
			clearInterval(this.intervalTimer);
			this.intervalTimer = undefined;
		}
		await this.inFlight?.catch(() => undefined);
	}

	sweep(): Promise<string[]> {
		if (this.inFlight) return this.inFlight;
		const run = this.runSweep().finally(() => {
			if (this.inFlight === run) this.inFlight = undefined;
		});
		this.inFlight = run;
		return run;
	}

	private buildPlanOptions(settings: SessionAutoArchiveSettingsView): SessionAutoArchivePlanOptions {
		return {
			enabled: settings.sessionAutoArchiveEnabled === true,
			olderThanDays: settings.sessionAutoArchiveOlderThanDays,
			excludePinned: settings.sessionAutoArchiveExcludePinned !== false,
			pinnedSessionIds: settings.pinnedSessionIds,
			focusedSessionId: this.runtime.getFocusedSession(),
			hasLiveRuntime: (id) => this.runtime.hasLiveRuntime(id),
			isActivating: (id) => this.runtime.isActivating(id),
			isSessionVisible: this.isSessionVisible,
			hasPendingUiRequest: this.hasPendingUiRequest,
			getLocalFilePath: (id) => this.catalog.getLocalFilePath(id),
		};
	}

	private async runSweep(): Promise<string[]> {
		if (this.stopped) return [];
		const initialSettings = this.getSettings();
		if (initialSettings.sessionAutoArchiveEnabled !== true) return [];
		const candidates = planSessionAutoArchive(this.catalog.listEntries(), this.now(), this.buildPlanOptions(initialSettings));
		if (candidates.length === 0) return [];

		const archivedIds: string[] = [];
		const projectIds = new Set<string>();
		for (const candidate of candidates) {
			if (this.stopped) break;
			// 每次异步归档前重验设置与同项目最新子树，防止中途关闭开关、新开子会话或变为置顶/运行中。
			const latestSettings = this.getSettings();
			if (this.stopped || latestSettings.sessionAutoArchiveEnabled !== true) break;
			const projectEntries = this.catalog.listEntries().filter((entry) => entry.projectId === candidate.projectId);
			const stillEligible = planSessionAutoArchive(projectEntries, this.now(), this.buildPlanOptions(latestSettings)).some((item) => item.rootId === candidate.rootId);
			if (!stillEligible) continue;
			try {
				const result = await this.archiveSession(candidate.rootId);
				if (result === false) continue;
				archivedIds.push(candidate.rootId);
				projectIds.add(candidate.projectId);
				const leftoverCount = typeof result === "object" && result !== null && "leftoverCount" in result ? Number((result as { leftoverCount?: unknown }).leftoverCount) : 0;
				if (leftoverCount > 0) {
					void this.logger?.warn("session-auto-archive", "Auto-archived session with leftover flat subagent files", { sessionId: candidate.rootId, projectId: candidate.projectId, leftoverCount });
				} else {
					void this.logger?.info("session-auto-archive", "Auto-archived inactive session subtree", { sessionId: candidate.rootId, projectId: candidate.projectId, memberCount: candidate.memberIds.length });
				}
			} catch (error) {
				// 单棵树失败不阻塞后续候选；保留会话原状等待下轮检查。
				void this.logger?.warn("session-auto-archive", "Failed to auto-archive session", {
					sessionId: candidate.rootId,
					projectId: candidate.projectId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		if (projectIds.size > 0) this.onArchived?.([...projectIds]);
		return archivedIds;
	}
}
