import { randomUUID } from "node:crypto";
import type { AcpImportSessionInput, AcpImportSessionsResult } from "../../../shared/types/acp";
import type { CreateAgentInput } from "../../../shared/types/agent";
import type { DiscoveredAcpSession } from "../../acp/AcpSessionDiscovery";
import type { SessionCatalogEntry } from "../SessionCatalog";
import { acpDismissalKey } from "./catalogFileStore";
import { catalogDisplayTitle, isPlaceholderCatalogTitle, resolveTitleOrigin } from "./catalogTitleOwnership";

export function acpAgentCreateFields(entry: SessionCatalogEntry, isolated = false): Partial<CreateAgentInput> {
	if (entry.backend !== "acp") return {};
	return {
		// noSession alone does not prevent ACP from loading a previous conversation.
		acpSessionId: isolated ? undefined : entry.acpSessionId,
		acpResumeRequired: !isolated && entry.acpOrigin !== undefined,
		acpResumeCwd: isolated ? undefined : entry.acpOrigin?.cwd,
		agentPreset: entry.acpToolId ?? entry.agentPreset,
		additionalDirectories: entry.additionalDirectories,
		acpMode: entry.acpMode,
	};
}

export function acpSessionIdentityKey(namespace: string, sessionId: string): string {
	return acpDismissalKey(namespace, sessionId);
}

/** Native identity is independent of the imported Pi file identity and its originKey. */
function preferredEntry(current: SessionCatalogEntry, candidate: SessionCatalogEntry, isLive: (id: string) => boolean): SessionCatalogEntry {
	const live = isLive(current.id);
	if (live !== isLive(candidate.id)) return live ? current : candidate;
	const priority = (entry: SessionCatalogEntry) => {
		const origin = resolveTitleOrigin(entry);
		return origin === "manual" ? 3 : origin === "auto" ? 2 : !entry.acpOrigin ? 1 : 0;
	};
	const difference = priority(candidate) - priority(current);
	if (difference) return difference > 0 ? candidate : current;
	if (current.updatedAt !== candidate.updatedAt) return candidate.updatedAt > current.updatedAt ? candidate : current;
	return candidate.id < current.id ? candidate : current;
}

function indexNativeSessions(entries: SessionCatalogEntry[], namespaces: ReadonlyMap<string, string>, isLive: (id: string) => boolean) {
	const known = new Map<string, SessionCatalogEntry>();
	const duplicates = new Set<SessionCatalogEntry>();
	for (const entry of entries) {
		if (entry.backend !== "acp" || entry.environment !== "native" || entry.locator?.kind === "ssh" || !entry.acpSessionId) continue;
		const namespace = entry.acpOrigin?.namespace ?? namespaces.get(entry.acpToolId ?? entry.agentPreset ?? "");
		if (!namespace) continue;
		const key = acpSessionIdentityKey(namespace, entry.acpSessionId);
		const current = known.get(key);
		if (!current) {
			known.set(key, entry);
		} else if (current.projectId === entry.projectId && current.status === "active" && entry.status === "active") {
			const preferred = preferredEntry(current, entry, isLive);
			known.set(key, preferred);
			duplicates.add(preferred === current ? entry : current);
		}
	}
	return { known, duplicates };
}

export function distinctAcpSessions(entries: SessionCatalogEntry[], namespaces: ReadonlyMap<string, string>, isLive: (id: string) => boolean): SessionCatalogEntry[] {
	const { duplicates } = indexNativeSessions(entries, namespaces, isLive);
	return duplicates.size ? entries.filter((entry) => !duplicates.has(entry)) : entries;
}

export function mergeAcpSessions(entries: SessionCatalogEntry[], projectId: string, sessions: readonly DiscoveredAcpSession[], namespaces: ReadonlyMap<string, string>, isLive: (id: string) => boolean, dismissed?: ReadonlySet<string>): boolean {
	const { known } = indexNativeSessions(entries, namespaces, isLive);
	let changed = false;
	const seen = new Set<string>();
	for (const session of sessions) {
		const key = acpSessionIdentityKey(session.namespace, session.sessionId);
		if (seen.has(key)) continue;
		seen.add(key);
		const entry = known.get(key);
		const origin = { namespace: session.namespace, cwd: session.cwd };
		const title = catalogDisplayTitle(session.title);
		if (!entry) {
			if (dismissed?.has(key)) continue;
			entries.push({
				id: randomUUID(),
				projectId,
				source: "pi",
				environment: "native",
				backend: "acp",
				status: "active",
				title: title || "Untitled",
				titleLocked: true,
				titleOrigin: "fallback",
				acpSessionId: session.sessionId,
				acpProvenance: "discovered",
				acpToolId: session.toolId,
				agentPreset: session.toolId,
				acpOrigin: origin,
				createdAt: session.createdAt ?? session.updatedAt ?? 0,
				updatedAt: session.updatedAt ?? session.createdAt ?? 0,
			});
			changed = true;
			continue;
		}
		// Keep the existing project and preset, even if another tool can list the same history.
		// session/new 的空 runtime 也可能被 CLI 列出来；已知草稿不能因此
		// 获得原生历史的不可迁移身份（acpOrigin），首发接受后才按历史同步。
		if (entry.projectId !== projectId || entry.status === "draft" || isLive(entry.id)) continue;
		if (entry.acpProvenance === undefined) entry.acpProvenance = "pideck";
		if (!entry.acpOrigin || ((entry.acpToolId ?? entry.agentPreset) === session.toolId && entry.acpOrigin.cwd !== session.cwd)) {
			entry.acpOrigin = origin;
			entry.acpToolId ??= entry.agentPreset;
			changed = true;
		}
		if (title && !isPlaceholderCatalogTitle(title) && title !== entry.title && resolveTitleOrigin(entry) === "fallback") {
			entry.title = title;
			changed = true;
		}
		if (session.updatedAt !== undefined && session.updatedAt > entry.updatedAt) {
			entry.updatedAt = session.updatedAt;
			changed = true;
		}
	}
	return changed;
}

/** 显式接入外部 CLI 原生会话：清墓碑、幂等去重、把未认领 discovered 晋升为 imported，否则新建 imported 记录。 */
export function importAcpSessionsIntoCatalog(entries: SessionCatalogEntry[], projectId: string, sessions: readonly AcpImportSessionInput[], namespaces: ReadonlyMap<string, string>, isLive: (id: string) => boolean, dismissed: Set<string>): AcpImportSessionsResult & { changed: boolean } {
	const { known } = indexNativeSessions(entries, namespaces, isLive);
	let imported = 0;
	let skipped = 0;
	let changed = false;
	const sessionIds: string[] = [];
	const seen = new Set<string>();
	for (const session of sessions) {
		const key = acpSessionIdentityKey(session.namespace, session.sessionId);
		if (seen.has(key)) continue;
		seen.add(key);
		if (dismissed.delete(key)) changed = true;
		const existing = known.get(key);
		const origin = { namespace: session.namespace, cwd: session.cwd };
		const title = catalogDisplayTitle(session.title);
		if (existing) {
			if (existing.acpProvenance === "discovered") {
				existing.acpProvenance = "imported";
				existing.acpOrigin ??= origin;
				existing.acpToolId ??= session.toolId;
				if (title && !isPlaceholderCatalogTitle(title) && resolveTitleOrigin(existing) === "fallback") existing.title = title;
				if (session.updatedAt !== undefined && session.updatedAt > existing.updatedAt) existing.updatedAt = session.updatedAt;
				imported += 1;
				changed = true;
			} else {
				skipped += 1;
			}
			sessionIds.push(existing.id);
			continue;
		}
		const now = Date.now();
		const created: SessionCatalogEntry = {
			id: randomUUID(),
			projectId,
			source: "pi",
			environment: "native",
			backend: "acp",
			status: "active",
			title: title || "Untitled",
			titleLocked: true,
			titleOrigin: "fallback",
			acpSessionId: session.sessionId,
			acpProvenance: "imported",
			acpToolId: session.toolId,
			agentPreset: session.toolId,
			acpOrigin: origin,
			createdAt: session.createdAt ?? session.updatedAt ?? now,
			updatedAt: session.updatedAt ?? session.createdAt ?? now,
		};
		entries.push(created);
		known.set(key, created);
		sessionIds.push(created.id);
		imported += 1;
		changed = true;
	}
	return { imported, skipped, sessionIds, changed };
}
