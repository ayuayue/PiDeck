import { createHash, randomUUID } from "node:crypto";
import type { SessionImportCopy } from "./SessionImportCopy";
import { importedContentHasToolCall, normalizeImportedStopReason, safeIsoTimestamp } from "./importNormalize";
import { normalizeImportedToolArguments } from "./importToolArguments";
import { cleanImportTitle, readRecord, zeroUsage } from "./importShared";
import { DOUBAO_WORK_DISPLAY_NAME, DOUBAO_WORK_IMPORT_MARKER, DOUBAO_WORK_PROVIDER, type DoubaoWorkRecord, type DoubaoWorkRequirement, type ParsedDoubaoWorkSession } from "./doubaoWorkSessionSource";

/**
 * 豆包工作 trajectory.jsonl（OpenAI 风格消息流）→ pi 原生会话 JSONL。
 *
 * 源消息已经是 assistant / tool / user 三种角色，不需要像 WorkBuddy 那样聚合独立顶层记录；
 * 唯一缺口是首个用户 turn 只在 assignment.md 里（trajectory 从第一轮 assistant 开始，
 * 后续用户消息才会作为 role:user 行出现），所以用 assignment 的需求列表补齐首条消息
 * 并给每条用户消息对回真实时间戳。
 */

export type ConvertedDoubaoWorkSession = {
	/** 转换结果元数据；`raw` 仅在内存模式（scan 摘要）下由调用方拼装 */
	raw?: string;
	title: string;
	preview: string;
	messageCount: number;
};

export type ConvertDoubaoWorkInput = {
	projectPath: string;
	session: ParsedDoubaoWorkSession;
	translate: SessionImportCopy;
};

type PiContent = Record<string, unknown>;

function readString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function makeId(sessionId: string, sequence: number): string {
	return createHash("sha1").update(`${sessionId}:${sequence}`).digest("hex").slice(0, 8);
}

/** 消息正文在源里可能是字符串或 text 块数组；统一拼成纯文本。 */
function extractMessageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block) => {
			if (typeof block === "string") return block;
			return readString(readRecord(block).text);
		})
		.filter(Boolean)
		.join("\n");
}

function extractPiText(content: PiContent[]): string {
	return content
		.map((item) => readString(item.text) || readString(item.thinking) || readString(item.name))
		.filter(Boolean)
		.join(" ");
}

function readReasoning(entry: DoubaoWorkRecord): string {
	return readString(entry.reasoning_content) || readString(entry.reasoning) || readString(entry.reasoning_text) || readString(entry.thinking);
}

function extractImageLinks(entry: DoubaoWorkRecord): string {
	const links = Array.isArray(entry.image_link_list) ? entry.image_link_list : [];
	return links
		.map((item) => (typeof item === "string" ? item : readString(readRecord(item).url)))
		.filter(Boolean)
		.join("\n");
}

function looksLikeToolError(text: string): boolean {
	if (/^\s*(?:error|exception)\s*[:：]/i.test(text)) return true;
	return /\bexited with code\s+[1-9]\d*\b/i.test(text);
}

type ToolCallInfo = { id: string; name: string; arguments: Record<string, unknown> };

function extractToolCalls(entry: DoubaoWorkRecord, sessionId: string, sequence: number): ToolCallInfo[] {
	const rawCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
	const result: ToolCallInfo[] = [];
	for (const rawCall of rawCalls) {
		const call = readRecord(rawCall);
		const fn = readRecord(call.function);
		const name = readString(fn.name) || readString(call.name) || "tool";
		const id = readString(call.id) || `doubaowork_tool_${makeId(`${sessionId}:${sequence}:${name}`, result.length)}`;
		const args = fn.arguments !== undefined ? fn.arguments : call.arguments;
		result.push({ id, name, arguments: normalizeImportedToolArguments(args) });
	}
	return result;
}

/** 内存版转换：仅供 scan 摘要使用（entries 为有界头部小数组）。 */
export async function convertDoubaoWorkSession(input: ConvertDoubaoWorkInput): Promise<ConvertedDoubaoWorkSession> {
	const lines: string[] = [];
	const result = await convertDoubaoWorkSessionTo({
		...input,
		entries: input.session.entries,
		sink: (line) => {
			lines.push(line);
		},
	});
	return { ...result, raw: `${lines.join("\n")}\n` };
}

export async function convertDoubaoWorkSessionTo(input: { projectPath: string; session: ParsedDoubaoWorkSession; translate: SessionImportCopy; entries: Iterable<DoubaoWorkRecord> | AsyncIterable<DoubaoWorkRecord>; sink: (line: string) => Promise<void> | void }): Promise<ConvertedDoubaoWorkSession> {
	const { projectPath, session, translate, entries, sink } = input;
	const sessionId = session.sessionId;
	const requirements: DoubaoWorkRequirement[] = session.requirements ?? [];
	const timestamp = safeIsoTimestamp(session.firstTimestamp);
	const titleState = { title: "", preview: "" };
	let parentId: string | null = null;
	let sequence = 0;
	let messageCount = 0;
	let currentTimestamp = session.firstTimestamp;
	let requirementIndex = 0;
	const toolNames = new Map<string, string>();

	const pushEntry = async (entry: Record<string, unknown>) => {
		await sink(JSON.stringify(entry));
	};

	const pushMessage = async (role: "user" | "assistant" | "toolResult", content: PiContent[], extra: Record<string, unknown> = {}, timestampValue?: number) => {
		if (content.length === 0) return;
		const id = makeId(sessionId, sequence++);
		const ts = safeIsoTimestamp(timestampValue && timestampValue > 0 ? timestampValue : session.firstTimestamp);
		await pushEntry({
			type: "message",
			id,
			parentId,
			timestamp: ts,
			message: {
				role,
				content,
				timestamp: new Date(ts).getTime(),
				...(role === "assistant" ? { usage: zeroUsage(), ...extra } : extra),
			},
		});
		parentId = id;
		messageCount += 1;

		const text = extractPiText(content).trim();
		if (text && !titleState.preview) titleState.preview = text.slice(0, 160);
		if (role === "user" && text && !titleState.title) titleState.title = cleanImportTitle(text);
	};

	/** 给 trajectory 里的 user 行对回 assignment.md 的原始时间戳（跳过已用作首条的需求）。 */
	const consumeRequirementTimestamp = (text: string, fallback: number): number => {
		const normalized = text.trim();
		const scanLimit = Math.min(requirements.length, requirementIndex + 5);
		for (let index = requirementIndex; index < scanLimit; index += 1) {
			if (requirements[index].text.trim() === normalized) {
				requirementIndex = index + 1;
				return requirements[index].timestamp || fallback;
			}
		}
		if (requirementIndex < requirements.length) {
			const requirement = requirements[requirementIndex];
			requirementIndex += 1;
			return requirement.timestamp || fallback;
		}
		return fallback;
	};

	await pushEntry({ type: "session", version: 3, id: sessionId, timestamp, cwd: projectPath });
	await pushEntry({
		type: DOUBAO_WORK_IMPORT_MARKER,
		version: 1,
		doubaoworkSessionId: sessionId,
		sourceSessionId: sessionId,
		sourcePath: session.sourcePath,
		sourceMtime: session.sourceMtime,
		sourceSize: session.sourceSize,
		importedAt: new Date().toISOString(),
	});

	const modelChangeId = makeId(sessionId, sequence++);
	await pushEntry({
		type: "model_change",
		id: modelChangeId,
		parentId,
		timestamp,
		provider: DOUBAO_WORK_PROVIDER,
		modelId: "unknown",
	});
	parentId = modelChangeId;

	// 首轮用户需求只在 assignment.md（trajectory 从第一轮 assistant 开始）；若未来源把首条
	// 用户消息也写进 trajectory，则不再重复补一条。
	const firstRequirement = requirements[0];
	if (firstRequirement?.text) {
		const duplicateFirstUser = session.entries.some((entry) => readString(entry.role) === "user" && extractMessageText(entry.content).trim() === firstRequirement.text.trim());
		if (!duplicateFirstUser) {
			await pushMessage("user", [{ type: "text", text: firstRequirement.text }], {}, firstRequirement.timestamp || session.firstTimestamp);
			requirementIndex = 1;
		}
	}

	for await (const entry of entries) {
		const role = readString(entry.role);
		if (role === "user") {
			const text = extractMessageText(entry.content);
			if (!text.trim()) continue;
			const at = consumeRequirementTimestamp(text, currentTimestamp);
			if (at > 0) currentTimestamp = at;
			await pushMessage("user", [{ type: "text", text }], {}, at);
			continue;
		}

		if (role === "assistant") {
			const content: PiContent[] = [];
			const reasoning = readReasoning(entry);
			if (reasoning.trim()) {
				content.push({
					type: "thinking",
					thinking: reasoning,
					thinkingSignature: `${DOUBAO_WORK_PROVIDER}_thinking`,
				});
			}
			const text = extractMessageText(entry.content);
			if (text.trim()) content.push({ type: "text", text });
			const toolCalls = extractToolCalls(entry, sessionId, sequence);
			for (const call of toolCalls) {
				toolNames.set(call.id, call.name);
				content.push({
					type: "toolCall",
					id: call.id,
					name: call.name,
					arguments: call.arguments,
				});
			}
			if (content.length === 0) continue;
			await pushMessage(
				"assistant",
				content,
				{
					api: `${DOUBAO_WORK_PROVIDER}-import`,
					provider: DOUBAO_WORK_PROVIDER,
					model: "unknown",
					stopReason: normalizeImportedStopReason({ hasToolCall: importedContentHasToolCall(content) }),
				},
				currentTimestamp,
			);
			continue;
		}

		if (role === "tool") {
			let text = extractMessageText(entry.content);
			if (!text.trim()) {
				const images = extractImageLinks(entry);
				if (images) text = images;
			}
			const toolCallId = readString(entry.tool_call_id) || readString(entry.toolCallId);
			await pushMessage(
				"toolResult",
				[{ type: "text", text }],
				{
					toolCallId,
					toolName: toolNames.get(toolCallId) || readString(entry.name) || "tool",
					isError: looksLikeToolError(text),
				},
				currentTimestamp,
			);
		}
	}

	const title = cleanImportTitle(titleState.title) || translate("session.importedTitle", { source: DOUBAO_WORK_DISPLAY_NAME });
	await pushEntry({
		type: "session_info",
		id: randomUUID().slice(0, 8),
		parentId,
		timestamp: new Date().toISOString(),
		name: title,
		cwd: projectPath,
	});

	return {
		title,
		preview: titleState.preview || translate("session.importedPreview", { source: DOUBAO_WORK_DISPLAY_NAME }),
		messageCount,
	};
}
