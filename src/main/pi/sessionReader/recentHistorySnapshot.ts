import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import type { RpcResponse } from "../PiRpcClient";
import type { SessionArchiveData, SessionDisplayIndex } from "../SessionHistoryReader";
import { isRoleMessageRole } from "../sessionEntryIds";

// File identity stays in the main process; expose only a generation token.
export function fileGeneration(st: Stats) {
	return [st.dev, st.ino, st.ctimeMs, st.mtimeMs, st.size].join(":");
}
/** A larger replacement file is not an append to this index. */
export function canExtendHistory(index: Pick<SessionDisplayIndex, "generation" | "endsWithNewline" | "size">, current: Stats) {
	return index.endsWithNewline && current.size > index.size && !!index.generation?.startsWith(`${current.dev}:${current.ino}:`);
}

/** Retry only a rejected display snapshot. Permission and parse errors must surface. */
export async function retryHistoryRead<T>(read: () => Promise<T>): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await read();
		} catch (error) {
			if (attempt >= 3 || !(error instanceof Error) || error.message !== "history-changed") throw error;
		}
	}
}

export function historyVersion(index: Pick<SessionDisplayIndex, "mtimeMs" | "size" | "generation" | "chainSources">) {
	if (!index.generation) return `${index.mtimeMs}:${index.size}`;
	const token = createHash("sha256")
		.update(JSON.stringify([index.generation, ...(index.chainSources ?? []).map((source) => source.generation)]))
		.digest("hex");
	return `${index.mtimeMs}:g${token}:${index.size}`;
}
// Recheck only the indexed window. Frame each decoded line separately so
// changing batch boundaries never changes which rows are authenticated.
export function historyWindowHash() {
	const hash = createHash("sha256");
	return {
		add(line: string) {
			hash.update(String(line.length)).update(":").update(line);
		},
		finish: () => hash.digest("hex"),
	};
}

/** 随同一次文件尾读取传递；不把索引、路径或编辑表暴露到 RPC / IPC。 */
type HistorySnapshot = {
	sessionPath: string;
	entryIds: string[];
	entryCount: number;
	fileVersion?: string;
	generation?: string;
	verifyWindow?: () => Promise<boolean>;
	contextEdits?: SessionDisplayIndex["contextEdits"];
	archives: SessionArchiveData;
};

const snapshots = new WeakMap<RpcResponse, HistorySnapshot>();

export function indexedArchives(index: SessionDisplayIndex): SessionArchiveData {
	if (!index.hasCompaction) return { compactions: [] };
	return {
		compactions: index.activeBranch
			.filter((entry) => entry.type === "compaction")
			.map((entry) => ({
				id: entry.id,
				summary: entry.summary ?? "",
				timestamp: entry.timestamp ?? "",
				firstKeptEntryId: entry.firstKeptEntryId,
				tokensBefore: entry.tokensBefore,
			})),
	};
}

/** trimMessages 保留连续后缀。先按所有消息定位，再筛选消费身份槽位的角色。 */
export function recentHistoryResponse(sessionPath: string, messages: unknown[], index?: SessionDisplayIndex, verifyWindow?: () => Promise<boolean>): RpcResponse {
	const response: RpcResponse = { type: "response", command: "get_messages", success: true, data: { messages } };
	const entries = index?.activeMessageEntries ?? [];
	const start = Math.max(0, entries.length - messages.length);
	snapshots.set(response, {
		sessionPath,
		entryIds: entries
			.slice(start)
			.filter((entry) => isRoleMessageRole(entry.role))
			.map((entry) => entry.id),
		entryCount: entries.length,
		generation: index?.generation,
		verifyWindow,
		fileVersion: index ? historyVersion(index) : undefined,
		contextEdits: index?.contextEdits,
		archives: index ? indexedArchives(index) : { compactions: [] },
	});
	return response;
}

export class HistoryLoadCancelled extends Error {
	constructor(reason: string) {
		super(`History load cancelled: ${reason}`);
	}
}

export function recentHistorySnapshot(response: RpcResponse, sessionPath: string | undefined): HistorySnapshot | undefined {
	const snapshot = snapshots.get(response);
	if (snapshot && snapshot.sessionPath !== sessionPath) throw new HistoryLoadCancelled("session path changed");
	return snapshot;
}
