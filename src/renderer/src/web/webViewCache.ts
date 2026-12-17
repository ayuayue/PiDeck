import type { UIMessage } from "ai";
import type { WebProject, WebRuntime, WebSession, WebState } from "./webTypes";

const STORAGE_KEY = "pideck.web-view-cache";
const VERSION = 1;
const MAX_BYTES = 1_200_000;
const MAX_SESSIONS = 6;
const MAX_MESSAGES = 30;
const MAX_STRING = 8_000;

export type WebViewSnapshot = {
	version: 1;
	activeSessionId: string;
	state: WebState;
	messages: Record<string, UIMessage[]>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, key: string): string {
	if (!isRecord(value)) return "";
	const field = value[key];
	return typeof field === "string" ? field : "";
}

function trimMessage(message: UIMessage): UIMessage {
	return {
		...message,
		parts: message.parts?.map((part) => {
			if (!isRecord(part)) return part;
			const next: Record<string, unknown> = { ...part };
			for (const [key, value] of Object.entries(next)) {
				if (typeof value !== "string" || value.length <= MAX_STRING) continue;
				next[key] = value.startsWith("data:") ? "" : value.slice(0, MAX_STRING);
			}
			return next as UIMessage["parts"][number];
		}),
	};
}

/** 只留能立刻画出来的项目、会话和最近消息。空快照返回 null，避免盖掉连接页。 */
export function snapshotWebView(input: { state: WebState; activeSessionId: string; messages: Record<string, UIMessage[]> }): WebViewSnapshot | null {
	const projects = input.state.projects.filter((item) => item.id && item.name && item.path);
	const sessions = input.state.sessions.filter((item) => item.id && item.projectId && item.title);
	if (projects.length === 0 && sessions.length === 0) return null;
	const sessionIds = new Set(sessions.map((item) => item.id));
	const preferred = [input.activeSessionId, ...sessions.map((item) => item.id)].filter((id, index, all) => sessionIds.has(id) && all.indexOf(id) === index).slice(0, MAX_SESSIONS);
	const messages: Record<string, UIMessage[]> = {};
	for (const id of preferred) {
		const list = input.messages[id];
		if (!list?.length) continue;
		messages[id] = list.slice(-MAX_MESSAGES).map(trimMessage);
	}
	let snapshot: WebViewSnapshot = {
		version: VERSION,
		activeSessionId: sessionIds.has(input.activeSessionId) ? input.activeSessionId : "",
		state: {
			projects,
			sessions,
			runtimes: input.state.runtimes.filter((item) => sessionIds.has(item.sessionId)),
			version: input.state.version,
			acpTools: input.state.acpTools?.filter((item) => item.id && item.name),
			sessionAgentBindings: input.state.sessionAgentBindings,
		},
		messages,
	};
	while (JSON.stringify(snapshot).length > MAX_BYTES && Object.keys(snapshot.messages).length > 0) {
		const ids = Object.keys(snapshot.messages);
		const drop = ids.find((id) => id !== snapshot.activeSessionId) ?? ids[0];
		if (!drop) break;
		const next = { ...snapshot.messages };
		delete next[drop];
		snapshot = { ...snapshot, messages: next };
	}
	return JSON.stringify(snapshot).length > MAX_BYTES ? { ...snapshot, messages: {} } : snapshot;
}

function readProjects(value: unknown): WebProject[] | null {
	if (!Array.isArray(value)) return null;
	const projects: WebProject[] = [];
	for (const item of value) {
		const id = text(item, "id");
		const name = text(item, "name");
		const path = text(item, "path");
		if (!id || !name || !path) return null;
		projects.push({
			id,
			name,
			path,
			kind: isRecord(item) && item.kind === "chat" ? "chat" : undefined,
			pinned: isRecord(item) && item.pinned === true ? true : undefined,
			lastOpenedAt: isRecord(item) && typeof item.lastOpenedAt === "number" ? item.lastOpenedAt : undefined,
		});
	}
	return projects;
}

function readSessions(value: unknown): WebSession[] | null {
	if (!Array.isArray(value)) return null;
	const sessions: WebSession[] = [];
	for (const item of value) {
		const id = text(item, "id");
		const projectId = text(item, "projectId");
		const title = text(item, "title");
		if (!id || !projectId || !title) return null;
		const backend = text(item, "backend");
		sessions.push({
			id,
			projectId,
			title,
			status: text(item, "status"),
			backend: backend === "pi" || backend === "dsh" || backend === "acp" ? backend : undefined,
			updatedAt: isRecord(item) && typeof item.updatedAt === "number" ? item.updatedAt : undefined,
			parentSessionId: text(item, "parentSessionId") || undefined,
		});
	}
	return sessions;
}

function readRuntimes(value: unknown): WebRuntime[] | null {
	if (!Array.isArray(value)) return null;
	const runtimes: WebRuntime[] = [];
	for (const item of value) {
		const sessionId = text(item, "sessionId");
		if (!sessionId) return null;
		runtimes.push({ sessionId, agentId: text(item, "agentId"), status: text(item, "status") });
	}
	return runtimes;
}

export function parseWebViewCache(value: unknown): WebViewSnapshot | null {
	if (!isRecord(value) || value.version !== VERSION || typeof value.activeSessionId !== "string" || !isRecord(value.state) || !isRecord(value.messages)) return null;
	const projects = readProjects(value.state.projects);
	const sessions = readSessions(value.state.sessions);
	const runtimes = readRuntimes(value.state.runtimes);
	if (!projects || !sessions || !runtimes || (projects.length === 0 && sessions.length === 0)) return null;
	const messages: Record<string, UIMessage[]> = {};
	for (const [id, list] of Object.entries(value.messages)) {
		if (!Array.isArray(list)) return null;
		messages[id] = list as UIMessage[];
	}
	return {
		version: VERSION,
		activeSessionId: value.activeSessionId,
		state: { projects, sessions, runtimes },
		messages,
	};
}

function browserStorage(): Storage | undefined {
	try {
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
}

let pendingWrite: { storage: Pick<Storage, "setItem">; body: string } | undefined;
let writeTimer: ReturnType<typeof setTimeout> | undefined;

function flushWebViewCache(): void {
	const pending = pendingWrite;
	pendingWrite = undefined;
	writeTimer = undefined;
	if (!pending) return;
	try {
		pending.storage.setItem(STORAGE_KEY, pending.body);
	} catch {
		// 配额满了就放弃这一次，下一轮状态变化再试。
	}
}

if (typeof window !== "undefined") window.addEventListener("pagehide", flushWebViewCache);

export function readWebViewCache(storage: Pick<Storage, "getItem"> | undefined = browserStorage()): WebViewSnapshot | null {
	if (!storage) return null;
	try {
		const raw = storage.getItem(STORAGE_KEY);
		return raw ? parseWebViewCache(JSON.parse(raw)) : null;
	} catch {
		return null;
	}
}

export function cachedWebState(): WebState {
	return readWebViewCache()?.state ?? { projects: [], sessions: [], runtimes: [] };
}

export function cachedActiveSessionId(): string {
	return readWebViewCache()?.activeSessionId ?? "";
}

export function cachedSessionMessages(): Record<string, UIMessage[]> {
	return readWebViewCache()?.messages ?? {};
}

export function hasWebViewCache(storage?: Pick<Storage, "getItem">): boolean {
	return readWebViewCache(storage) !== null;
}

export function writeWebViewCache(input: { state: WebState; activeSessionId: string; messages: Record<string, UIMessage[]> }, storage: Pick<Storage, "setItem"> | undefined = browserStorage()): void {
	if (!storage) return;
	const snapshot = snapshotWebView(input);
	if (!snapshot) return;
	if (storage !== browserStorage()) {
		storage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
		return;
	}
	pendingWrite = { storage, body: JSON.stringify(snapshot) };
	if (writeTimer) clearTimeout(writeTimer);
	writeTimer = setTimeout(flushWebViewCache, 400);
}

export function clearWebViewCache(storage: Pick<Storage, "removeItem"> | undefined = browserStorage()): void {
	pendingWrite = undefined;
	if (writeTimer) clearTimeout(writeTimer);
	writeTimer = undefined;
	try {
		storage?.removeItem(STORAGE_KEY);
	} catch {
		// 清不掉也不该挡住断开连接。
	}
}
