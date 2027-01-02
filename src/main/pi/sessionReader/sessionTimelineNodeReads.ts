import { createTimelineProcessIndex, type TimelineProcessIndex } from "../../sessions/timelineProcessIndex";
import type { TimelineAssistantPart, TimelineNodeRead, TimelineProcessChildPage, TimelineProcessGroupHead, TimelineProcessGroupRef, TimelineToolHead, TimelineToolReadRef } from "../../../shared/timelineNodeReads";
import type { SessionDisplayIndex, SessionHistoryReader } from "../SessionHistoryReader";
import { stripAnsiCsi } from "../../../shared/ansiText";
import { reasoningText } from "../../../shared/reasoningText";
import { extractMessageText, extractThinkingRaw } from "../messageContent";
import { isRecord } from "./sessionEntryParsing";
import { extractEntryResultText } from "./sessionToolText";
import { indexHistoryProcessNodeHeaders, type HistoryProcessNodeHeader } from "./sessionDisplayPaging";
import { summarizeIndexedTool } from "./sessionTimelinePageProjection";

let nextRevision = 0;
const snapshots = new WeakMap<SessionDisplayIndex, TimelineProcessIndex>();

// An appended tail is not a new revision of every settled group. Only reuse
// a generation for the exact same immutable entries in the same branch order.
const settled = new WeakMap<object, { group: HistoryProcessNodeHeader; context: SessionDisplayIndex["contextEdits"]; revision: string; members: readonly object[] }>();
function groupRevision(index: SessionDisplayIndex, group: HistoryProcessNodeHeader) {
	const root = index.activeMessageEntries[group.order];
	if (!root || !group.finished) return String(++nextRevision);
	const old = settled.get(root);
	if (old && old.context === index.contextEdits && old.group.replyId === group.replyId && old.group.order === group.order && old.members.length === group.tools.length && group.tools.every((tool, i) => old.group.tools[i].order === tool.order && old.members[i] === index.activeMessageEntries[tool.order]))
		return old.revision;
	const revision = String(++nextRevision);
	settled.set(root, { group, context: index.contextEdits, revision, members: group.tools.map((tool) => index.activeMessageEntries[tool.order]) });
	return revision;
}

function snapshot(index: SessionDisplayIndex): TimelineProcessIndex {
	const previous = snapshots.get(index);
	if (previous) return previous;
	const excluded = new Set(index.contextEdits.excludedEntryIds);
	const groups = indexHistoryProcessNodeHeaders(index).map((group) => (excluded.size ? { ...group, tools: group.tools.filter((tool) => !excluded.has(tool.entryId)) } : group));
	const created = createTimelineProcessIndex(groups.filter((group) => group.tools.length).map((group) => ({ ...group, revision: groupRevision(index, group) })));
	snapshots.set(index, created);
	return created;
}

export function readTimelineProcessGroupHeads(index: SessionDisplayIndex, replyId: string): readonly TimelineProcessGroupHead[] {
	return snapshot(index).groupsForReply(replyId);
}

export function readTimelineProcessChildPage(index: SessionDisplayIndex, ref: TimelineProcessGroupRef, start: number, count: number): TimelineNodeRead<TimelineProcessChildPage> {
	return snapshot(index).children(ref, start, count);
}

export function readTimelineToolHead(index: SessionDisplayIndex, ref: TimelineToolReadRef): TimelineNodeRead<TimelineToolHead> {
	return snapshot(index).toolHead(ref);
}

type TimelineNodeHistory = Pick<SessionHistoryReader, "readSessionFactLines"> & {
	convertMessages: import("./sessionDisplayPaging").SessionDisplayPagingHost["convertMessages"];
	getSessionDisplayIndex: (sessionPath: string) => Promise<SessionDisplayIndex>;
};

/** Exact local-disk read adapter. The request is bound to its group and
 * projection generation before any body I/O. */
export class SessionTimelineNodeReader {
	constructor(private readonly history: TimelineNodeHistory) {}

	async readTimelineProcessGroups(sessionPath: string, replyId: string) {
		return readTimelineProcessGroupHeads(await this.history.getSessionDisplayIndex(sessionPath), replyId);
	}

	async readTimelineProcessChildren(sessionPath: string, ref: TimelineProcessGroupRef, start: number, count: number) {
		return readTimelineProcessChildPage(await this.history.getSessionDisplayIndex(sessionPath), ref, start, count);
	}

	async readTimelineToolHeader(sessionPath: string, ref: TimelineToolReadRef) {
		const index = await this.history.getSessionDisplayIndex(sessionPath);
		const header = readTimelineToolHead(index, ref);
		if (header.status !== "ok") return header;
		const entry = index.activeMessageEntries[header.value.order];
		if (!entry || entry.id !== ref.entryId) return { status: "stale" } as const;
		const summary = summarizeIndexedTool(entry);
		const result = summary ? ({ status: "ok", value: summary } as const) : await this.readActiveBody(sessionPath, ref.entryId, "toolResult", index, ref);
		if (result.status !== "ok") return result;
		const callId = result.value.toolCallId;
		const source = [];
		const ids = [];
		// Pair the result with its nearest preceding indexed call, without loading the full turn.
		for (let i = header.value.order - 1; typeof callId === "string" && i >= 0; i--) {
			const candidate = index.activeMessageEntries[i];
			if (candidate.role === "user") break;
			if (!candidate.assistantTopology?.calls.some((call) => call.id === callId)) continue;
			const assistant = await this.readActiveBody(sessionPath, candidate.id, "assistant", index, ref);
			if (assistant.status === "stale") return assistant;
			if (assistant.status === "ok") {
				source.push(assistant.value);
				ids.push(candidate.id);
			}
			break;
		}
		const latest = await this.history.getSessionDisplayIndex(sessionPath);
		if (latest !== index && readTimelineToolHead(latest, ref).status !== "ok") return { status: "stale" } as const;
		source.push(result.value);
		ids.push(ref.entryId);
		const projected = this.history.convertMessages("_viewer", source, ids).find((message) => message.role === "tool" && message.meta?.entryId === ref.entryId);
		if (!projected) return { status: "not-found" } as const;
		const message = summary ? { ...projected, meta: { ...projected.meta, timelineBodyDeferred: true } } : projected;
		return { status: "ok", value: { ...header.value, message } } as const;
	}

	private async readActiveBody(sessionPath: string, entryId: string, role: "assistant" | "toolResult", index: SessionDisplayIndex, toolRef?: TimelineToolReadRef): Promise<TimelineNodeRead<Record<string, unknown>>> {
		const position = index.activeMessagePositionById.get(entryId);
		const entry = position === undefined ? undefined : index.activeMessageEntries[position];
		if (entry?.role !== role || index.contextEdits.excludedEntryIds.includes(entryId) || entry.oversized) return { status: "not-found" };
		const [line] = await this.history.readSessionFactLines(sessionPath, [entry]);
		const latest = await this.history.getSessionDisplayIndex(sessionPath);
		if (latest !== index && (position === undefined || latest.activeMessageEntries[position] !== entry || latest.contextEdits !== index.contextEdits)) return { status: "stale" };
		// The row can survive an append even though its owning group has changed.
		if (latest !== index && toolRef && readTimelineToolHead(latest, toolRef).status !== "ok") return { status: "stale" };
		if (!line) return { status: "not-found" };
		const row: unknown = JSON.parse(line);
		if (!isRecord(row) || row.id !== entry.id || !isRecord(row.message) || row.message.role !== role) return { status: "stale" };
		// A replacement changes visible text, not the archived fact. Never append
		// the old structured tool details to a replacement body.
		const replacement = index.contextEdits.replacementText.get(entryId);
		if (replacement !== undefined && role === "toolResult") {
			const { toolName, toolCallId, isError } = row.message;
			return { status: "ok", value: { role, toolName, toolCallId, isError, content: replacement } };
		}
		return { status: "ok", value: row.message };
	}

	async readTimelineAssistantBody(sessionPath: string, entryId: string, part: TimelineAssistantPart): Promise<TimelineNodeRead<{ text: string }>> {
		const index = await this.history.getSessionDisplayIndex(sessionPath);
		const row = await this.readActiveBody(sessionPath, entryId, "assistant", index);
		if (row.status !== "ok") return row;
		const { content } = row.value;
		const text = part === "thinking" ? reasoningText(stripAnsiCsi(extractThinkingRaw(content))) : (index.contextEdits.replacementText.get(entryId) ?? extractMessageText(content, { includeThinking: false }));
		return { status: "ok", value: { text } };
	}

	async readTimelineToolResult(sessionPath: string, entryId: string): Promise<TimelineNodeRead<{ text: string }>> {
		return this.readToolResultBody(sessionPath, entryId, await this.history.getSessionDisplayIndex(sessionPath));
	}

	private async readToolResultBody(sessionPath: string, entryId: string, index: SessionDisplayIndex, ref?: TimelineToolReadRef): Promise<TimelineNodeRead<{ text: string }>> {
		const row = await this.readActiveBody(sessionPath, entryId, "toolResult", index, ref);
		if (row.status !== "ok") return row;
		const result = extractEntryResultText(row.value);
		const { details, toolName } = row.value;
		const text = toolName === "codemode" && isRecord(details) && Array.isArray(details.calls) ? [result, JSON.stringify(details, null, 2)].filter(Boolean).join("\n\n") : result;
		return { status: "ok", value: { text } };
	}

	async readTimelineToolBody(sessionPath: string, ref: TimelineToolReadRef): Promise<TimelineNodeRead<{ text: string }>> {
		const index = await this.history.getSessionDisplayIndex(sessionPath);
		const head = readTimelineToolHead(index, ref);
		if (head.status !== "ok") return head;
		return this.readToolResultBody(sessionPath, head.value.entryId, index, ref);
	}
}
