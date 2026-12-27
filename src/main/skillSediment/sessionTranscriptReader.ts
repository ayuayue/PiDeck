/**
 * 单会话只读转录解析器（零 SQLite / 零 Electron 依赖）。
 *
 * 与 agent-memory 解耦：按目标单会话文件直接读取并解析，
 * 解析口径与 resources/agent-memory/sessions.mjs 对齐：
 * - 单文件硬上限 64 MiB，拒绝符号链接（lstat），保留最近 2000 条消息；
 * - 跳过 system 消息与工具结果正文，保留 user/assistant 文本与工具调用名；
 * - 额外统计 totalToolCalls / distinctToolNames / lastAssistantStopReason 供触发闸门使用。
 */

import { lstatSync, readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { Assembler } from "stream-json/core/assembler.js";
import { jsonParser, type Token } from "stream-json/core/parser.js";
import { isLocalProject } from "../../shared/projectLocation";
import type { Project, SessionRecord } from "../../shared/types";
import { acpSessionArchiveFilePath } from "../acp/AcpSessionArchive";
import { findDshSessionDir, findDshSessionLogFile } from "../dsh/dshSessionPath";
import { buildSessionProjection, buildTimelineProjection, parseSessionEntries, type SessionEntryLike } from "../pi/sessionContextProjection";
import type { TranscriptMessage } from "./sedimentRules";

export const SEDIMENT_MAX_SESSION_FILE_BYTES = 64 * 1024 * 1024;
export const SEDIMENT_MAX_MESSAGES = 2000;
const DSH_MAX_LINE_CHARS = 512 * 1024;
const PI_CHUNK_BYTES = 32 * 1024;
const PI_PROJECTION_FIELDS = new Set(["type", "id", "parentId", "targetId", "firstKeptEntryId", "message", "replacement", "role", "stopReason", "content", "text", "name"]);
const MAX_MESSAGE_CHARS = 8000;
const ZSTD_MAGIC = 0xfd2fb528;
const MAX_FRAME_OUTPUT_BYTES = 8 * 1024 * 1024;

export type SessionTranscriptSnapshot = {
	messages: TranscriptMessage[];
	totalToolCalls: number;
	/** pi 当前活动分支应用编辑后的累计值，包含已被压缩的调用。 */
	cumulativeToolCalls?: number;
	distinctToolNames: number;
	lastRole?: "user" | "assistant";
	lastAssistantStopReason?: string;
};

function clipMessage(text: string): string {
	return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
}

function readRegularFileBounded(filePath: string): Buffer | null {
	let stats;
	try {
		stats = lstatSync(filePath);
	} catch {
		return null;
	}
	if (!stats.isFile() || stats.isSymbolicLink() || stats.size === 0 || stats.size > SEDIMENT_MAX_SESSION_FILE_BYTES) {
		return null;
	}
	try {
		return readFileSync(filePath);
	} catch {
		return null;
	}
}

function extractBlocks(content: unknown): { text: string; tools: string[] } {
	if (typeof content === "string") return { text: content.trim(), tools: [] };
	if (!Array.isArray(content)) return { text: "", tools: [] };
	const parts: string[] = [];
	const tools: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const rec = block as Record<string, unknown>;
		if (rec.type === "text" && typeof rec.text === "string") parts.push(rec.text);
		else if ((rec.type === "tool_use" || rec.type === "toolCall" || rec.type === "tool-call") && typeof rec.name === "string" && rec.name) tools.push(rec.name);
	}
	return { text: parts.join("\n").trim(), tools };
}

function zstdFrameEnd(buffer: Buffer, offset = 0): number | undefined {
	if (buffer.length - offset < 5 || buffer.readUInt32LE(offset) !== ZSTD_MAGIC) return undefined;
	let cursor = offset + 4;
	const descriptor = buffer.readUInt8(cursor);
	cursor += 1;
	if ((descriptor & 24) !== 0) return undefined;
	const contentSizeFlag = descriptor >>> 6;
	const singleSegment = (descriptor & 32) !== 0;
	const checksum = (descriptor & 4) !== 0;
	const dictionaryBytes = descriptor & 3;
	const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
	const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
	if (buffer.length - cursor < remainingHeaderBytes) return undefined;
	cursor += remainingHeaderBytes;
	for (;;) {
		if (buffer.length - cursor < 3) return undefined;
		const blockHeader = buffer.readUIntLE(cursor, 3);
		cursor += 3;
		const lastBlock = (blockHeader & 1) !== 0;
		const blockType = (blockHeader >>> 1) & 3;
		const blockSize = blockHeader >>> 3;
		if (blockType === 3) return undefined;
		const payloadBytes = blockType === 1 ? 1 : blockSize;
		if (buffer.length - cursor < payloadBytes) return undefined;
		cursor += payloadBytes;
		if (lastBlock) break;
	}
	if (checksum) {
		if (buffer.length - cursor < 4) return undefined;
		cursor += 4;
	}
	return cursor - offset;
}

function zstdLogToText(buffer: Buffer): string {
	const parts: string[] = [];
	let offset = 0;
	while (offset < buffer.length) {
		const end = zstdFrameEnd(buffer, offset);
		if (end === undefined) break;
		try {
			parts.push(zstdDecompressSync(buffer.subarray(offset, offset + end), { maxOutputLength: MAX_FRAME_OUTPUT_BYTES }).toString("utf8"));
		} catch {
			break;
		}
		offset += end;
	}
	return parts.join("\n");
}

function finalizeSnapshot(messages: TranscriptMessage[], totalToolCalls: number, distinctTools: Set<string>, lastRole: SessionTranscriptSnapshot["lastRole"], lastAssistantStopReason?: string, anchor?: string): SessionTranscriptSnapshot {
	// 编辑仍由最新活动分支决定，只把截取窗口的末端固定到原来的最后一条消息。
	const end = anchor ? messages.findIndex((m) => m.messageId === anchor) + 1 : messages.length;
	const bounded = messages.slice(Math.max(0, end - SEDIMENT_MAX_MESSAGES), end);
	return {
		messages: bounded,
		totalToolCalls,
		distinctToolNames: distinctTools.size,
		lastRole,
		...(lastAssistantStopReason ? { lastAssistantStopReason } : {}),
	};
}

/** 分块解码时保留跨块的多字节字符，交给同一个 JSON 解析器校验。 */
function* piLineTokens(line: Buffer): Generator<Token> {
	const parse = jsonParser({ streamKeys: false, packStrings: false, packNumbers: false });
	const decoder = new TextDecoder();
	for (let start = 0; start < line.length; start += PI_CHUNK_BYTES) {
		const end = start + PI_CHUNK_BYTES;
		const tokens = parse(decoder.decode(line.subarray(start, end), { stream: end < line.length }));
		if (typeof tokens !== "symbol") yield* tokens.values;
	}
}

/** 大行逐块校验完整 JSON，只组装投影字段；图片、工具参数、摘要不随父链常驻。 */
function parseLargePiEntry(line: Buffer): SessionEntryLike | undefined | null {
	const entry = new Assembler();
	let skippedDepth = 0;
	let skipValue = false;
	let value = "";
	try {
		for (const token of piLineTokens(line)) {
			const open = token.name === "startObject" || token.name === "startArray";
			const close = token.name === "endObject" || token.name === "endArray";
			if (skippedDepth > 0) {
				if (open) skippedDepth++;
				if (close) skippedDepth--;
				continue;
			}
			if (token.name === "keyValue") skipValue = !PI_PROJECTION_FIELDS.has(token.value);
			if (close) skipValue = false;
			if (skipValue) {
				if (open) skippedDepth = 1;
				continue;
			}
			if (token.name === "stringChunk") {
				if (entry.key === "content" || entry.key === "text") {
					// 普通块保留原有缩进；超出窗口时先移除开头空白，以免有效正文被裁掉。
					const joined = value + token.value;
					value = joined.length > MAX_MESSAGE_CHARS ? joined.trimStart().slice(0, MAX_MESSAGE_CHARS + 1) : joined;
				} else if (entry.key) value += token.value;
			} else if (token.name === "endString") {
				entry.consume({ name: "stringValue", value });
				value = "";
			} else entry.consume(token);
		}
	} catch (error) {
		// 坏行可跳过。解析器资源限制可能截断合法编辑，此时整次读取失败，避免回退到旧内容。
		return error instanceof RangeError ? null : undefined;
	}
	return entry.done && entry.current && typeof entry.current === "object" && !Array.isArray(entry.current) ? entry.current : undefined;
}

/** 按字节切行，避免同时保留整份 UTF-8、解码字符串及所有原始大对象。 */
function readPiEntries(buffer: Buffer): SessionEntryLike[] | null {
	const entries: SessionEntryLike[] = [];
	for (let start = 0; start < buffer.length; ) {
		const newline = buffer.indexOf(10, start);
		const end = newline < 0 ? buffer.length : newline;
		const entry = end - start > PI_CHUNK_BYTES ? parseLargePiEntry(buffer.subarray(start, end)) : parseSessionEntries([buffer.toString("utf8", start, end)])[0];
		start = end + 1;
		if (entry === null) return null;
		if (!entry || entry.type === "session") continue;
		if (entry.type === "message" && entry.message && typeof entry.message === "object" && "role" in entry.message) {
			const { role } = entry.message;
			if (role !== "user" && role !== "assistant") entry.message = { role };
		}
		entries.push(entry);
	}
	// 旧版无父链的顺序日志先补齐链路，避免回退到扫描原文。
	if (!entries.some((entry) => "parentId" in entry)) {
		let parentId: string | null = null;
		for (const [index, entry] of entries.entries()) {
			const id = typeof entry.id === "string" && entry.id ? entry.id : "linear-" + index;
			entry.id = id;
			entry.parentId = parentId;
			parentId = id;
		}
	}
	return entries;
}

/** 两个投影共用同一角色和工具识别口径。 */
function piMessage(value: unknown) {
	if (!value || typeof value !== "object" || !("role" in value)) return;
	const role = value.role;
	if (role !== "user" && role !== "assistant") return;
	const stopReason = "stopReason" in value && typeof value.stopReason === "string" ? value.stopReason : undefined;
	return { role, stopReason, ...extractBlocks("content" in value ? value.content : undefined) } as const;
}

/** 读取并解析 pi JSONL 单会话文件。 */
export function readPiSessionTranscript(filePath: string, anchor?: string): SessionTranscriptSnapshot | null {
	const buffer = readRegularFileBounded(filePath);
	if (!buffer) return null;
	const entries = readPiEntries(buffer);
	if (!entries) return null;
	const projection = buildSessionProjection(entries);
	const messages: TranscriptMessage[] = [];
	const distinctTools = new Set<string>();
	let totalToolCalls = 0;
	let lastRole: SessionTranscriptSnapshot["lastRole"];
	let lastAssistantStopReason: string | undefined;
	for (const { messages: projected, entryId } of projection.projectedEntries) {
		const message = piMessage(projected[0]);
		if (!message) continue;
		const { role, stopReason, text, tools } = message;
		totalToolCalls += tools.length;
		for (const tool of tools) distinctTools.add(tool);
		// 空终态不进入转录，也不能借用上一次工具调用的助手身份通过自动闸门。
		lastRole = text ? role : undefined;
		if (role === "assistant") lastAssistantStopReason = stopReason;
		if (!text && tools.length === 0) continue;
		messages.push({ messageId: entryId, role, content: clipMessage(text), ...(tools.length > 0 ? { toolCalls: tools } : {}) });
	}
	const snapshot = finalizeSnapshot(messages, totalToolCalls, distinctTools, lastRole, lastAssistantStopReason, anchor);
	// 未压缩时两个投影完全相同，无须再建一次父链与编辑索引。
	snapshot.cumulativeToolCalls = projection.path.some((entry) => entry.type === "compaction") ? buildTimelineProjection(projection.path).messages.reduce<number>((count, value) => count + (piMessage(value)?.tools.length ?? 0), 0) : totalToolCalls;
	return snapshot;
}

/** 读取并解析 ACP 本地归档 JSON。 */
export function readAcpSessionTranscript(filePath: string, anchor?: string): SessionTranscriptSnapshot | null {
	const buffer = readRegularFileBounded(filePath);
	if (!buffer) return null;
	let payload: unknown;
	try {
		payload = JSON.parse(buffer.toString("utf8"));
	} catch {
		return null;
	}
	if (!payload || typeof payload !== "object" || !Array.isArray((payload as { messages?: unknown }).messages)) return null;
	const rawMessages = (payload as { messages: unknown[] }).messages;
	const messages: TranscriptMessage[] = [];
	const distinctTools = new Set<string>();
	let totalToolCalls = 0;
	let pendingTools: string[] = [];
	let lastRole: SessionTranscriptSnapshot["lastRole"];
	let lastAssistantStopReason: string | undefined;

	for (const item of rawMessages) {
		if (!item || typeof item !== "object") continue;
		const msg = item as Record<string, unknown>;
		const role = msg.role;
		if (role === "tool") {
			const meta = msg.meta && typeof msg.meta === "object" ? (msg.meta as Record<string, unknown>) : null;
			const toolName = typeof meta?.toolName === "string" ? meta.toolName.trim() : typeof meta?.name === "string" ? meta.name.trim() : "";
			if (toolName) {
				totalToolCalls += 1;
				distinctTools.add(toolName);
				pendingTools.push(toolName);
			}
			continue;
		}
		if (role !== "user" && role !== "assistant") continue;
		const content = typeof msg.text === "string" ? msg.text.trim() : "";
		lastRole = content ? role : undefined;
		if (role === "assistant") lastAssistantStopReason = typeof msg.stopReason === "string" ? msg.stopReason : undefined;
		if (!content && pendingTools.length === 0) continue;
		const toolCalls = role === "assistant" && pendingTools.length > 0 ? pendingTools : undefined;
		if (role === "assistant") pendingTools = [];
		messages.push({ ...(typeof msg.id === "string" ? { messageId: msg.id } : {}), role, content: clipMessage(content), ...(toolCalls ? { toolCalls } : {}) });
	}
	return finalizeSnapshot(messages, totalToolCalls, distinctTools, lastRole, lastAssistantStopReason, anchor);
}

/** 读取并解析 DSH 单会话事件日志（支持明文 .jsonl 与分帧 .jsonl.zstd；跳过派生/subagent 会话）。 */
export function readDshSessionTranscript(filePath: string, anchor?: string): SessionTranscriptSnapshot | null {
	const buffer = readRegularFileBounded(filePath);
	if (!buffer) return null;
	const text = buffer.length >= 4 && buffer.readUInt32LE(0) === ZSTD_MAGIC ? zstdLogToText(buffer) : buffer.toString("utf8");
	const messages: TranscriptMessage[] = [];
	const distinctTools = new Set<string>();
	let totalToolCalls = 0;
	let lastRole: SessionTranscriptSnapshot["lastRole"];
	let lastAssistantStopReason: string | undefined;

	for (const rawLine of text.split("\n")) {
		if (!rawLine || rawLine.length > DSH_MAX_LINE_CHARS) continue;
		let entry: unknown;
		try {
			entry = JSON.parse(rawLine);
		} catch {
			continue;
		}
		if (!entry || typeof entry !== "object") continue;
		const rec = entry as Record<string, unknown>;
		if (rec.type === "session") {
			if (rec.origin === "subagent") return null;
			if (typeof rec.parentSession === "string" && rec.parentSession) return null;
			if (typeof rec.delegationDepth === "number" && rec.delegationDepth > 0) return null;
			continue;
		}
		const isUser = rec.type === "user/message";
		const isAssistant = rec.type === "assistant/message";
		if (!isUser && !isAssistant) continue;
		const data = rec.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : null;
		if (!data) continue;
		if (isUser) {
			const source = data.source && typeof data.source === "object" ? (data.source as Record<string, unknown>) : null;
			if (source && source.kind !== undefined && source.kind !== "user") continue;
		}
		const payload = isUser ? data : data.message && typeof data.message === "object" ? (data.message as Record<string, unknown>) : null;
		if (!payload) continue;
		const { text: contentText, tools } = extractBlocks(payload.content);
		for (const tool of tools) {
			totalToolCalls += 1;
			distinctTools.add(tool);
		}
		const role = isUser ? "user" : "assistant";
		lastRole = contentText || tools.length ? role : undefined;
		lastAssistantStopReason = lastRole === "assistant" ? (tools.length ? "toolUse" : "stop") : undefined;
		if (!lastRole) continue;
		messages.push({ ...(typeof rec.seq === "number" ? { messageId: String(rec.seq) } : {}), role, content: clipMessage(contentText), ...(tools.length > 0 ? { toolCalls: tools } : {}) });
	}
	return finalizeSnapshot(messages, totalToolCalls, distinctTools, lastRole, lastAssistantStopReason, anchor);
}

/** 按会话记录与项目位置定位本地可读会话文件；远端/匿名/生成类会话返回 null。 */
export function resolveLocalSessionTranscriptPath(input: {
	record: SessionRecord;
	project: Project | undefined;
	userDataDir: string;
	dshHomeDir?: string;
	wslResolve?: (filePath: string, record: SessionRecord, project: Project | undefined) => string | undefined;
}): { backend: "pi" | "acp" | "dsh"; filePath: string } | null {
	const { record, project, userDataDir, dshHomeDir, wslResolve } = input;
	if (record.noSession) return null;
	if (project && !isLocalProject(project)) return null;
	if (record.locator?.kind === "ssh") return null;
	const backend = record.backend ?? "pi";
	if (backend !== "pi" && backend !== "acp" && backend !== "dsh") return null;

	if (backend === "pi") {
		const rawPath = record.filePath ?? (record.locator?.kind === "local" ? record.locator.filePath : undefined);
		if (!rawPath) return null;
		const resolved = wslResolve ? wslResolve(rawPath, record, project) : rawPath;
		return resolved ? { backend: "pi", filePath: resolved } : null;
	}

	if (backend === "acp") {
		if (!record.acpSessionId) return null;
		return { backend: "acp", filePath: acpSessionArchiveFilePath(userDataDir, record.acpSessionId) };
	}

	if (!record.dshSessionId || !dshHomeDir) return null;
	const cwd = project && isLocalProject(project) ? project.path : "";
	const dir = findDshSessionDir(dshHomeDir, cwd, record.dshSessionId);
	if (!dir) return null;
	const log = findDshSessionLogFile(dir);
	return log ? { backend: "dsh", filePath: log.path } : null;
}

/** 统一分发读取单会话转录。 */
export function readSessionTranscript(backend: "pi" | "acp" | "dsh", filePath: string, anchor?: string): SessionTranscriptSnapshot | null {
	if (backend === "pi") return readPiSessionTranscript(filePath, anchor);
	if (backend === "acp") return readAcpSessionTranscript(filePath, anchor);
	return readDshSessionTranscript(filePath, anchor);
}
