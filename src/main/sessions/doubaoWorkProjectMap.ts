import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { deserialize } from "node:v8";
import { readLevelDbDirectory, type LevelDbEntry } from "./doubaoWorkLevelDb";

/**
 * 从豆包工作的 Chromium IndexedDB 缓存里读出「会话 → 所属项目工作目录」映射。
 *
 * 本地 `.sessions/<id>/` 不记录会话属于哪个项目；项目归属只在渲染层缓存
 * `chrome_doubaowork-chat_0.indexeddb.leveldb` 的 `conversation-list-data-project-v4`
 * 快照里（项目对象带 conversations；conversation.extra 里的 agent_task_param JSON
 * 带 workspace 路径）。这里只读这一个缓存库，命中不到就返回空表（fail-open）。
 */

const PROJECT_V4_SCHEMA = "conversation-list-data-project-v4";
const PROJECT_V4_MARKER = Buffer.from(PROJECT_V4_SCHEMA, "utf8");
const CHAT_DB_DIR_PATTERN = /doubaowork-chat.*\.leveldb$/i;

type ConversationLike = {
	conversation_id?: unknown;
	thread_id?: unknown;
	extra?: unknown;
};

type ProjectLike = {
	projectId?: unknown;
	name?: unknown;
	workspace?: unknown;
	conversations?: unknown;
};

type ProjectSnapshot = {
	schema?: unknown;
	data?: { projects?: unknown };
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 去掉 IndexedDB 值的 17 字节包装头，找到 V8 ValueSerializer 的 0xFF+version 起点再交给 node:v8 解码。 */
function decodeV8Payload(value: Buffer): unknown {
	const limit = Math.min(value.length - 2, 160);
	for (let offset = 0; offset <= limit; offset += 1) {
		if (value[offset] !== 0xff) continue;
		const version = value[offset + 1];
		if (version === 0 || version > 0x20) continue;
		try {
			const parsed: unknown = deserialize(value.subarray(offset));
			if (isRecord(parsed)) return parsed;
		} catch {
			// 不是合法 V8 序列化头：继续向后找
		}
	}
	return null;
}

function parseAgentWorkspace(extra: unknown): string {
	let parsedExtra: unknown = extra;
	if (typeof extra === "string") {
		try {
			parsedExtra = JSON.parse(extra);
		} catch {
			return "";
		}
	}
	if (!isRecord(parsedExtra)) return "";
	const rawParam = parsedExtra.agent_task_param;
	let param: unknown = rawParam;
	if (typeof rawParam === "string") {
		try {
			param = JSON.parse(rawParam);
		} catch {
			return "";
		}
	}
	if (!isRecord(param)) return "";
	return typeof param.workspace === "string" ? param.workspace : "";
}

function isDefaultChatWorkspace(workspace: string): boolean {
	const normalized = workspace.replace(/\\/g, "/").toLowerCase();
	return /(^|\/)doubaowork\/chats(\/|$)/.test(normalized);
}

/** 同一豆包工作项目里各会话的 workspace 可能残留旧默认聊天目录；优先用项目真实工程目录统一归属。 */
function pickProjectWorkspace(conversations: ConversationLike[], project: ProjectLike): string {
	if (typeof project.workspace === "string" && project.workspace.trim()) return project.workspace;
	const candidates: string[] = [];
	for (const conversation of conversations) {
		const workspace = parseAgentWorkspace(conversation.extra);
		if (workspace) candidates.push(workspace);
	}
	return candidates.find((workspace) => !isDefaultChatWorkspace(workspace)) ?? candidates[0] ?? "";
}

function addSnapshotConversations(target: Map<string, string>, snapshot: ProjectSnapshot): void {
	const projects = snapshot.data?.projects;
	if (!Array.isArray(projects)) return;
	for (const rawProject of projects) {
		if (!isRecord(rawProject)) continue;
		const project = rawProject as ProjectLike;
		const rawConversations = Array.isArray(project.conversations) ? project.conversations : [];
		const conversations = rawConversations.filter(isRecord) as ConversationLike[];
		const projectWorkspace = pickProjectWorkspace(conversations, project);
		for (const conversation of conversations) {
			const ownWorkspace = parseAgentWorkspace(conversation.extra);
			// 会话自己的 workspace 若是真实工程目录，优先保留；默认聊天目录（旧任务残留）回退到项目工作目录。
			const workspace = ownWorkspace && !isDefaultChatWorkspace(ownWorkspace) ? ownWorkspace : projectWorkspace || ownWorkspace;
			if (!workspace) continue;
			const conversationId = typeof conversation.conversation_id === "string" ? conversation.conversation_id : typeof conversation.thread_id === "string" ? conversation.thread_id : "";
			const threadId = typeof conversation.thread_id === "string" ? conversation.thread_id : "";
			if (conversationId) target.set(conversationId, workspace);
			if (threadId) target.set(threadId, workspace);
		}
	}
}

async function findChatDbDirs(indexedDbDir: string): Promise<string[]> {
	let names: string[];
	try {
		names = await readdir(indexedDbDir);
	} catch {
		return [];
	}
	const matched = names.filter((name) => CHAT_DB_DIR_PATTERN.test(name)).sort();
	return matched.map((name) => join(indexedDbDir, name));
}

/**
 * 读取会话 ID → 项目 workspace 路径的映射。
 * 多份 project-v4 快照按 LevelDB 序列号升序应用，后写覆盖先写；旧快照里的会话仍保留映射。
 */
export async function readDoubaoWorkProjectMap(indexedDbDir: string): Promise<Map<string, string>> {
	const dirs = await findChatDbDirs(indexedDbDir);
	const snapshots: Array<{ sequence: number; snapshot: ProjectSnapshot }> = [];
	for (const dir of dirs) {
		const entries: LevelDbEntry[] = await readLevelDbDirectory(dir);
		for (const entry of entries) {
			if (!entry.value.includes(PROJECT_V4_MARKER)) continue;
			const decoded = decodeV8Payload(entry.value);
			if (!isRecord(decoded) || decoded.schema !== PROJECT_V4_SCHEMA) continue;
			snapshots.push({ sequence: entry.sequence, snapshot: decoded as ProjectSnapshot });
		}
	}
	snapshots.sort((a, b) => a.sequence - b.sequence);
	const workspaceBySession = new Map<string, string>();
	for (const { snapshot } of snapshots) addSnapshotConversations(workspaceBySession, snapshot);
	return workspaceBySession;
}
