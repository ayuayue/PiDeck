/**
 * 本机 pi 会话内原地树回退（host-boundaries 例外十的主进程命令层）。
 *
 * 与 `/reload`（AgentManager.reloadResources）同一安全模式：
 * - 发裸 RPC `prompt` 执行内部扩展命令（绝不走 sendPrompt，避免写入乐观用户消息）；
 * - 按 `get_commands` 的 `sourceInfo.path` basename 核对命令来自 `pi-deck-tree-rewind.ts`，
 *   防止扩展未加载时把 `/命令` 当普通问题发给模型，也防用户同名命令冒充；
 * - 结果判据不依赖 `get_entries` 全量 RPC（与 runtimeHistoryLoader 同纪律：整棵 entry 树单行 JSON 会卡主进程），
 *   而是用本地文件索引查目标条目 + 有界读取会话 JSONL 末尾 64KB，按 pi `_buildIndex` 同口径核对：
 *   「文件最后一个非 session 条目」就是本次追加的 `pi-deck-tree-rewind` 标记，且其 `parentId === 目标 user 的 parentId`。
 *   这既证明内存执行了回退，也证明重启后按文件末尾取 leaf 不会回弹；
 * - 核验后用 `get_state` 确认 `sessionId`/`sessionFile` 未变（没新建或切换会话文件），再调 `loadMessages` 刷新缓存并下发。
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { SessionHistoryReader } from "./SessionHistoryReader";

type RpcResponseLike = { success: boolean; data?: unknown; error?: string };
type RpcCommandLike = { type: string } & Record<string, unknown>;

export interface PersistedTailEntry {
	type: string;
	customType?: string;
	parentId: string | null;
	targetUserId?: string;
}

export interface TreeRewindHost {
	isLive: () => boolean;
	getTabStatus: () => string | undefined;
	hasPendingUI: () => boolean;
	request: (command: RpcCommandLike, timeoutMs?: number) => Promise<RpcResponseLike>;
	lookupTarget: (entryId: string) => Promise<{ isUserOnActiveBranch: boolean; parentId: string | null } | undefined>;
	readLastPersistedEntry: () => Promise<PersistedTailEntry | undefined>;
	reloadMessages: () => Promise<unknown>;
	/** stopIfRunning 中止完成后调用（主进程借此清 UI 挂起请求门）。 */
	onAborted?: () => void;
}

export type TreeRewindResult = { cancelled?: boolean; leafId?: string | null };

export const TREE_REWIND_MARKER_TYPE = "pi-deck-tree-rewind";

/** 解析末尾窗口字节为最后一条非 session 记录（丢弃首行可能的半行截断，严格有界 ≤64KB）。 */
export function parseLastNonSessionEntry(tailText: string): PersistedTailEntry | undefined {
	const lines = tailText.split("\n");
	// 第一段可能是从某行中间截断的残片，直接丢掉首段再解析。
	const completeLines = lines.length > 1 ? lines.slice(1) : lines;
	let last: PersistedTailEntry | undefined;
	for (const line of completeLines) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			const raw: unknown = JSON.parse(trimmed);
			if (typeof raw !== "object" || raw === null || !("type" in raw) || typeof raw.type !== "string") continue;
			if (raw.type === "session") continue;
			let parentId: string | null = null;
			if ("parentId" in raw && typeof raw.parentId === "string") parentId = raw.parentId;
			let customType: string | undefined;
			if ("customType" in raw && typeof raw.customType === "string") customType = raw.customType;
			let targetUserId: string | undefined;
			if ("data" in raw && typeof raw.data === "object" && raw.data !== null && "targetUserId" in raw.data && typeof raw.data.targetUserId === "string") {
				targetUserId = raw.data.targetUserId;
			}
			last = { type: raw.type, parentId, ...(customType !== undefined ? { customType } : {}), ...(targetUserId !== undefined ? { targetUserId } : {}) };
		} catch {
			// 忽略无法解析的残行
		}
	}
	return last;
}

const TAIL_READ_MAX_BYTES = 64 * 1024;

/** 生产用文件侧校验依赖：本地索引查目标 + 文件末尾 64KB 有界读最后一条非 session 记录（全程零 RPC 大 JSON）。 */
export function createTreeRewindFileDeps(reader: SessionHistoryReader, hostSessionPath: string): Pick<TreeRewindHost, "lookupTarget" | "readLastPersistedEntry"> {
	return {
		lookupTarget: async (entryId) => {
			if (!hostSessionPath) return undefined;
			const index = await reader.getSessionDisplayIndex(hostSessionPath);
			const entry = index.entries.get(entryId);
			if (!entry) return undefined;
			const isUserOnActiveBranch = entry.role === "user" && index.activeBranch.some((item) => item.id === entryId);
			return { isUserOnActiveBranch, parentId: entry.parentId ?? null };
		},
		readLastPersistedEntry: async () => {
			if (!hostSessionPath) return undefined;
			const size = statSync(hostSessionPath).size;
			if (size <= 0) return undefined;
			const readLength = Math.min(size, TAIL_READ_MAX_BYTES);
			const start = size - readLength;
			const fd = openSync(hostSessionPath, "r");
			try {
				const buf = Buffer.alloc(readLength);
				const bytesRead = readSync(fd, buf, 0, readLength, start);
				return parseLastNonSessionEntry(buf.toString("utf8", 0, bytesRead));
			} finally {
				closeSync(fd);
			}
		},
	};
}

function readDisposition(data: unknown): string | undefined {
	if (typeof data === "object" && data !== null && "disposition" in data && typeof data.disposition === "string") return data.disposition;
	return undefined;
}

function readStateFlags(data: unknown): { isStreaming: boolean; isCompacting: boolean; sessionId?: string; sessionFile?: string } {
	if (typeof data !== "object" || data === null) return { isStreaming: true, isCompacting: false };
	return {
		isStreaming: "isStreaming" in data && data.isStreaming === true,
		isCompacting: "isCompacting" in data && data.isCompacting === true,
		...("sessionId" in data && typeof data.sessionId === "string" ? { sessionId: data.sessionId } : {}),
		...("sessionFile" in data && typeof data.sessionFile === "string" ? { sessionFile: data.sessionFile } : {}),
	};
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function executeTreeRewindRpc(targetUserEntryId: string, host: TreeRewindHost, options?: { stopIfRunning?: boolean }): Promise<TreeRewindResult> {
	const entryId = typeof targetUserEntryId === "string" ? targetUserEntryId.trim() : "";
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(entryId)) {
		throw new Error("Invalid entry ID for in-place rewind.");
	}
	if (!host.isLive()) throw new Error("Session runtime is not running");

	let state0 = await host.request({ type: "get_state" }, 10_000);
	if (!state0.success) throw new Error(state0.error || "Unable to verify idle state before undoing");
	const s0 = readStateFlags(state0.data);
	const busy = host.getTabStatus() !== "idle" || s0.isStreaming || s0.isCompacting;
	if (busy) {
		if (!options?.stopIfRunning) throw new Error("Wait for the current response to finish before undoing.");
		// 原生 RPC 先撤队列防续跑，再 abort（pi 官方 abort 响应会等会话 idle 才返回），随后再核验 get_state 确认真空闲。
		await host.request({ type: "clear_queue" }, 5_000).catch(() => undefined);
		const abortRes = await host.request({ type: "abort" }, 30_000);
		if (!abortRes.success) throw new Error(abortRes.error || "Failed to stop current response before undo");
		host.onAborted?.();
		let idleConfirmed = false;
		for (let i = 0; i < 20; i += 1) {
			const st = await host.request({ type: "get_state" }, 5_000);
			const flags = readStateFlags(st.data);
			if (st.success && !flags.isStreaming && !flags.isCompacting) {
				idleConfirmed = true;
				break;
			}
			await sleep(200);
		}
		if (!idleConfirmed) throw new Error("Timed out waiting for response to stop before undo");
		state0 = await host.request({ type: "get_state" }, 10_000);
	}
	if (host.hasPendingUI()) throw new Error("Answer or dismiss the pending question before undoing.");

	// 发送前用本地文件索引核对目标（零 get_entries 大 JSON）。
	const targetMeta = await host.lookupTarget(entryId);
	if (!targetMeta || !targetMeta.isUserOnActiveBranch) {
		throw new Error("Message is not a user message on the active branch for undo");
	}
	const expectedParentId = targetMeta.parentId;

	const commandsRes = await host.request({ type: "get_commands" }, 10_000);
	const commands = typeof commandsRes.data === "object" && commandsRes.data !== null && "commands" in commandsRes.data && Array.isArray(commandsRes.data.commands) ? commandsRes.data.commands : [];
	let commandName: string | undefined;
	for (const raw of commands) {
		if (typeof raw !== "object" || raw === null || !("name" in raw) || typeof raw.name !== "string" || !raw.name) continue;
		if (!("sourceInfo" in raw) || typeof raw.sourceInfo !== "object" || raw.sourceInfo === null || !("path" in raw.sourceInfo) || typeof raw.sourceInfo.path !== "string") continue;
		const normalized = raw.sourceInfo.path.replace(/\\/g, "/");
		if (normalized === TREE_REWIND_MARKER_TYPE + ".ts" || normalized.endsWith(`/${TREE_REWIND_MARKER_TYPE}.ts`)) {
			commandName = raw.name;
			break;
		}
	}
	if (!commandName) throw new Error("In-place rewind extension is not loaded in this session");

	// 裸 RPC prompt：扩展立即执行，不触发 LLM（disposition: handled）。
	const promptRes = await host.request({ type: "prompt", message: `/${commandName} ${entryId}` }, 30_000);
	if (!host.isLive()) throw new Error("Session runtime changed during in-place rewind");
	if (!promptRes.success) throw new Error(promptRes.error || "In-place rewind RPC failed");
	const disposition = readDisposition(promptRes.data);
	if (disposition !== undefined && disposition !== "handled") throw new Error("The in-place rewind command was not handled by pi");

	// 权威结果判据：文件最后一个非 session 条目（= 重启后 _buildIndex 取的 leaf）就是本次标记，且挂在目标父节点下。
	const lastEntry = await host.readLastPersistedEntry();
	if (!lastEntry || lastEntry.type !== "custom" || lastEntry.customType !== TREE_REWIND_MARKER_TYPE || lastEntry.targetUserId !== entryId || lastEntry.parentId !== expectedParentId) {
		return { cancelled: true, leafId: lastEntry?.parentId ?? null };
	}

	// 身份双保险：必须仍是同一个 sessionId / sessionFile（没有走 fork 新文件）。
	const state1 = await host.request({ type: "get_state" }, 10_000);
	const s1 = readStateFlags(state1.data);
	if ((s0.sessionId !== undefined && s1.sessionId !== s0.sessionId) || (s0.sessionFile !== undefined && s1.sessionFile !== s0.sessionFile)) {
		throw new Error("Session identity changed unexpectedly during in-place rewind");
	}

	await host.reloadMessages();
	return { cancelled: false, leafId: lastEntry.parentId };
}
