import type { SessionDisplayEntry } from "../SessionHistoryReader";
import { isRecord, readString } from "./sessionEntryParsing";
import { assistantTopologyKey, indexAssistantTopology, type AssistantTopology } from "./sessionAssistantTopology";

export interface IndexedToolFields {
	/** Existing summary used to identify file-related tool results. */
	toolName?: string;
	/** A successful text-only result can be represented by index metadata. */
	plainToolCallId?: string;
}

export function indexToolFieldsOf(message: Record<string, unknown> | undefined): IndexedToolFields {
	const toolName = readString(message, "toolName");
	// Legacy records may use non-boolean error flags; only canonical success can bypass the body.
	if (message?.role !== "toolResult" || (message.isError != null && message.isError !== false) || message.images != null) return { toolName };
	const details = message.details;
	const indexedCallData = toolName === "codemode" && isRecord(details) && Object.keys(details).length === 1 && Array.isArray(details.calls);
	if (details != null && !indexedCallData) return { toolName };
	const plainToolCallId = readString(message, "toolCallId");
	const content = message.content;
	if (!plainToolCallId || !toolName) return { toolName };
	const plainText = typeof content === "string" || (Array.isArray(content) && content.every((block) => isRecord(block) && block.type === "text" && typeof block.text === "string"));
	return plainText ? { toolName, plainToolCallId } : { toolName };
}

export interface IndexedTimelineBodyFields extends IndexedToolFields {
	assistantTopology?: AssistantTopology;
}

export function indexTimelineBodyFieldsOf(message: Record<string, unknown> | undefined): IndexedTimelineBodyFields {
	return message?.role === "assistant" ? { assistantTopology: indexAssistantTopology(message) } : indexToolFieldsOf(message);
}
export interface TimelinePageMessageSource {
	readonly messages: unknown[];
	readonly deferredEntryIds: ReadonlySet<string>;
}

type ReadRanges = (entries: SessionDisplayEntry[]) => Promise<unknown[]>;

export function summarizeIndexedTool(entry: SessionDisplayEntry) {
	if (entry.role !== "toolResult" || !entry.plainToolCallId || !entry.toolName || entry.oversized) return undefined;
	return {
		role: "toolResult",
		id: entry.messageId,
		timestamp: entry.messageTimestamp,
		toolCallId: entry.plainToolCallId,
		toolName: entry.toolName,
		isError: false,
		content: [],
	};
}

/** Optional disk-page source for an indexed viewport. The caller must select the
 * group/entries that its renderer can handle without a preloaded tool result.
 * Never infer eligibility from a neighboring line or an old incomplete index. */
function summarizeIndexedAssistant(entry: SessionDisplayEntry) {
	const topology = entry.assistantTopology;
	if (entry.role !== "assistant" || !topology || entry.oversized) return undefined;
	return {
		role: "assistant",
		id: entry.messageId,
		timestamp: entry.messageTimestamp,
		stopReason: topology.stopReason,
		api: entry.processBoundary === "stop" && topology.stopReason === "toolUse" ? "kimi-import" : undefined,
		provider: entry.assistantModel?.provider,
		model: entry.assistantModel?.modelId,
		content: topology.calls.map(({ id, name }) => ({ type: "toolCall", id, name, arguments: {} })),
		[assistantTopologyKey]: topology,
	};
}

export async function readTimelinePageMessageSource(entries: SessionDisplayEntry[], readRanges: ReadRanges, canDefer: (entry: SessionDisplayEntry) => boolean, allowAssistantBodies = false): Promise<TimelinePageMessageSource> {
	const summaries = entries.map((entry) => (canDefer(entry) ? ((allowAssistantBodies ? summarizeIndexedAssistant(entry) : undefined) ?? summarizeIndexedTool(entry)) : undefined));
	const material = entries.filter((_, index) => summaries[index] === undefined);
	const deferredEntryIds = new Set<string>();
	if (material.length === entries.length) return { messages: await readRanges(entries), deferredEntryIds };
	const full = material.length === 0 ? [] : await readRanges(material);
	// A partial read cannot be aligned safely to the requested ranges. Leave
	// normal history recovery in charge instead of attributing a body to another row.
	if (full.length !== material.length) return { messages: await readRanges(entries), deferredEntryIds };
	let cursor = 0;
	const messages = entries.map((entry, index) => {
		const summary = summaries[index];
		if (summary === undefined) return full[cursor++];
		if (summary.role === "toolResult") deferredEntryIds.add(entry.id);
		return summary;
	});
	return { messages, deferredEntryIds };
}
