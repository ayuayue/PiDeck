/**
 * Pure read-model helpers for the Connected Workbench dialog.
 *
 * Every response is narrowed field by field: malformed payloads become "rejected" and
 * transport failures keep their stable code. Callers render those as explicit error
 * states so a failed remote read can never masquerade as an empty list.
 */

export type WorkbenchHost = { id: string; label: string; sshHost: string };

export type WorkbenchProject = {
	id: string;
	name: string;
	hostId: string | null;
	remotePath: string | null;
};

export type WorkbenchSession = {
	id: string;
	projectId: string;
	title: string;
	messageCount: number;
	updatedAt: number;
	hostId: string | null;
};

export type WorkbenchMessage = {
	id: string;
	role: "user" | "assistant" | "tool" | "system" | "error";
	text: string;
	timestamp: number;
	thinking: string | null;
};

export type WorkbenchHostsResult =
	| { kind: "ready"; hosts: WorkbenchHost[] }
	| { kind: "error"; code: string }
	| { kind: "rejected" };

export type WorkbenchReadResult<T> =
	| { kind: "ready"; value: T }
	| { kind: "error"; code: string }
	| { kind: "rejected" };

export type WorkbenchHistoryPage = { messages: WorkbenchMessage[]; nextBefore: number | null };

export type WorkbenchHistoryResult =
	| { kind: "ready"; page: WorkbenchHistoryPage }
	| { kind: "unavailable"; reason: string }
	| { kind: "error"; code: string }
	| { kind: "rejected" };

export type WorkbenchGenerationFence = {
	begin(): number;
	invalidate(): number;
	isCurrent(token: number): boolean;
};

const STABLE_CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const ROLES = new Set(["user", "assistant", "tool", "system", "error"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function readStableCode(value: unknown): string | null {
	return typeof value === "string" && STABLE_CODE.test(value) ? value : null;
}

/** Host list: `{ok:true, hosts}` or `{ok:false, code}`; only verified, enabled hosts are offered. */
export function readWorkbenchHosts(raw: unknown): WorkbenchHostsResult {
	if (!isRecord(raw)) return { kind: "rejected" };
	if (raw.ok === false) {
		const code = readStableCode(raw.code);
		return code === null ? { kind: "rejected" } : { kind: "error", code };
	}
	if (raw.ok !== true || !Array.isArray(raw.hosts)) return { kind: "rejected" };
	const hosts: WorkbenchHost[] = [];
	const seen = new Set<string>();
	for (const item of raw.hosts) {
		if (!isRecord(item)) return { kind: "rejected" };
		if (!isNonEmptyString(item.id) || typeof item.label !== "string" || typeof item.sshHost !== "string") return { kind: "rejected" };
		if (typeof item.verified !== "boolean" || typeof item.disabled !== "boolean") return { kind: "rejected" };
		if (seen.has(item.id)) return { kind: "rejected" };
		seen.add(item.id);
		if (!item.verified || item.disabled) continue;
		hosts.push({ id: item.id, label: item.label.trim() || item.sshHost.trim() || item.id, sshHost: item.sshHost });
	}
	return { kind: "ready", hosts };
}

/** Project catalog response (`Project[]`): every item must be structurally valid. */
export function readWorkbenchProjects(raw: unknown): WorkbenchReadResult<WorkbenchProject[]> {
	if (!Array.isArray(raw)) return { kind: "rejected" };
	const projects: WorkbenchProject[] = [];
	for (const item of raw) {
		if (!isRecord(item) || !isNonEmptyString(item.id) || typeof item.name !== "string") return { kind: "rejected" };
		const locator = item.locator;
		if (locator === undefined) {
			if (!isNonEmptyString(item.path)) return { kind: "rejected" };
			projects.push({ id: item.id, name: item.name.trim() || item.id, hostId: null, remotePath: null });
			continue;
		}
		if (!isRecord(locator)) return { kind: "rejected" };
		if (locator.kind === "ssh") {
			if (!isNonEmptyString(locator.hostId) || !isNonEmptyString(locator.remotePath)) return { kind: "rejected" };
			projects.push({ id: item.id, name: item.name.trim() || item.id, hostId: locator.hostId, remotePath: locator.remotePath });
			continue;
		}
		if (locator.kind === "local") {
			projects.push({ id: item.id, name: item.name.trim() || item.id, hostId: null, remotePath: null });
			continue;
		}
		return { kind: "rejected" };
	}
	return { kind: "ready", value: projects };
}

/** Remote project selection is scoped to one host and the currently browsed directory subtree. */
export function projectsForRemoteDirectory(projects: readonly WorkbenchProject[], hostId: string, directory: string): WorkbenchProject[] {
	const selected = normalizeWorkbenchDirectory(directory);
	return projects.filter((project) => {
		if (project.hostId !== hostId || project.remotePath === null) return false;
		return selected === "" || isRemotePathWithinDirectory(project.remotePath, selected);
	});
}

export function localWorkbenchProjects(projects: readonly WorkbenchProject[]): WorkbenchProject[] {
	return projects.filter((project) => project.hostId === null);
}

export function normalizeWorkbenchDirectory(directory: string): string {
	const trimmed = directory.trim();
	if (trimmed === "" || trimmed === "/") return trimmed;
	return trimmed.replace(/\/+$/, "");
}

export function isRemotePathWithinDirectory(path: string, directory: string): boolean {
	const dir = normalizeWorkbenchDirectory(directory);
	if (dir === "") return true;
	const target = normalizeWorkbenchDirectory(path);
	if (dir === "/") return target.startsWith("/");
	return target === dir || target.startsWith(dir + "/");
}

/** Session catalog response (`SessionRecord[]`): malformed entries are rejected, never dropped silently. */
export function readWorkbenchSessions(raw: unknown): WorkbenchReadResult<WorkbenchSession[]> {
	if (!Array.isArray(raw)) return { kind: "rejected" };
	const sessions: WorkbenchSession[] = [];
	for (const item of raw) {
		if (!isRecord(item)) return { kind: "rejected" };
		if (!isNonEmptyString(item.id) || !isNonEmptyString(item.projectId) || typeof item.title !== "string") return { kind: "rejected" };
		if (typeof item.messageCount !== "number" || !Number.isFinite(item.messageCount) || item.messageCount < 0) return { kind: "rejected" };
		if (!isFiniteNumber(item.updatedAt) || (item.status !== "draft" && item.status !== "active")) return { kind: "rejected" };
		let hostId: string | null = null;
		if (item.locator !== undefined) {
			if (!isRecord(item.locator)) return { kind: "rejected" };
			if (item.locator.kind === "ssh") {
				if (!isNonEmptyString(item.locator.hostId)) return { kind: "rejected" };
				if (item.locator.remoteSessionId !== undefined && !isNonEmptyString(item.locator.remoteSessionId)) return { kind: "rejected" };
				hostId = item.locator.hostId;
			} else if (item.locator.kind !== "local") {
				return { kind: "rejected" };
			}
		}
		sessions.push({
			id: item.id,
			projectId: item.projectId,
			title: item.title.trim() || item.id,
			messageCount: item.messageCount,
			updatedAt: item.updatedAt,
			hostId,
		});
	}
	return { kind: "ready", value: sessions };
}

export function sessionsForRemoteProject(sessions: readonly WorkbenchSession[], hostId: string, projectId: string): WorkbenchSession[] {
	return sessions.filter((session) => session.projectId === projectId && session.hostId === hostId);
}

export function sessionsForLocalProject(sessions: readonly WorkbenchSession[], projectId: string): WorkbenchSession[] {
	return sessions.filter((session) => session.projectId === projectId && session.hostId === null);
}

/**
 * History page (`SessionMessagePage`). An `unavailable` reason is a distinct state even
 * when the page has zero messages; malformed pages are rejected.
 */
export function readWorkbenchHistory(raw: unknown): WorkbenchHistoryResult {
	if (!isRecord(raw)) return { kind: "rejected" };
	if (raw.unavailable !== undefined && !isNonEmptyString(raw.unavailable)) return { kind: "rejected" };
	if (isNonEmptyString(raw.unavailable)) return { kind: "unavailable", reason: raw.unavailable };
	if (!Array.isArray(raw.messages) || typeof raw.total !== "number" || !Number.isFinite(raw.total) || raw.total < 0) return { kind: "rejected" };
	if (raw.nextBefore !== null && !isFiniteNumber(raw.nextBefore)) return { kind: "rejected" };
	const messages: WorkbenchMessage[] = [];
	for (const item of raw.messages) {
		if (!isRecord(item)) return { kind: "rejected" };
		if (!isNonEmptyString(item.id) || typeof item.role !== "string" || !ROLES.has(item.role)) return { kind: "rejected" };
		if (typeof item.text !== "string" || !isFiniteNumber(item.timestamp)) return { kind: "rejected" };
		if (item.thinking !== undefined && typeof item.thinking !== "string") return { kind: "rejected" };
		messages.push({
			id: item.id,
			role: item.role as WorkbenchMessage["role"],
			text: item.text,
			timestamp: item.timestamp,
			thinking: typeof item.thinking === "string" ? item.thinking : null,
		});
	}
	return { kind: "ready", page: { messages, nextBefore: raw.nextBefore } };
}

/** Read an IPC error from a thrown/rejected call; unknown text is mapped to rejected. */
export function readWorkbenchThrownCode(error: unknown): string | null {
	if (!(error instanceof Error)) return null;
	const match = /^([A-Z][A-Z0-9_]{2,63})$/.exec(error.message.trim());
	return match === null ? null : match[1] ?? null;
}

/** Monotonic token fence: stale async results must be dropped after a scope change. */
export function createWorkbenchGenerationFence(): WorkbenchGenerationFence {
	let generation = 0;
	return {
		begin(): number {
			generation += 1;
			return generation;
		},
		invalidate(): number {
			generation += 1;
			return generation;
		},
		isCurrent(token: number): boolean {
			return token === generation;
		},
	};
}
