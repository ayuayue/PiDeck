import { createHash } from "node:crypto";
import { isArchiveSnapshot } from "./archiveSnapshot";
import type { ChatMessage } from "../../shared/types";
import type { TimelineToolHead } from "../../shared/timelineNodeReads";
import { timelineEntryId, withTimelineEntryId } from "./materializedTimelinePage";
import { createTimelineProcessIndex, type TimelineProcessGroupSource } from "./timelineProcessIndex";

interface MaterializedTimelineProcesses {
	readonly messages: readonly ChatMessage[];
	readonly index: ReturnType<typeof createTimelineProcessIndex>;
}

const snapshots = new WeakMap<readonly ChatMessage[], MaterializedTimelineProcesses>();

function plainTool(message: ChatMessage): boolean {
	return message.role === "tool" && !message.images?.length && !message.meta?.ptcNested && !message.meta?.imageGen && !message.meta?.videoGen;
}

function processStep(message: ChatMessage): boolean {
	if (message.role === "tool") return plainTool(message);
	return message.role === "assistant" && message.stopReason === "toolUse" && !message.images?.length && !message.meta?.imageGen && !message.meta?.videoGen;
}
function plainFinal(message: ChatMessage | undefined): boolean {
	return message?.role === "assistant" && message.stopReason === "stop" && Boolean(message.text.trim()) && !message.thinking && !message.images?.length && !message.meta?.imageGen && !message.meta?.videoGen;
}

/** Materialized adapters supply the same group addresses to history pages and
 * node reads. Only index turns whose complete process can be established from
 * the snapshot. Other rows still use the shared tree's message fact projection. */
export function indexMaterializedTimelineProcesses(snapshot: readonly ChatMessage[]): MaterializedTimelineProcesses {
	const cached = snapshots.get(snapshot);
	if (cached) return cached;
	// Live projections can change in place. Only a deeply sealed archive can
	// reuse its index by identity; older heads must not see later mutations.
	const immutable = isArchiveSnapshot(snapshot);
	const messages = (immutable ? snapshot : structuredClone(snapshot)).map(withTimelineEntryId);
	const groups: TimelineProcessGroupSource[] = [];
	const seen = new Set<string>();
	const duplicate = new Set<string>();
	for (const message of messages) {
		const id = timelineEntryId(message);
		if (seen.has(id)) duplicate.add(id);
		seen.add(id);
	}
	for (let start = 1; start < messages.length; start++) {
		const root = messages[start];
		if (messages[start - 1].role !== "user" || !processStep(root)) continue;
		let end = start + 1;
		while (end < messages.length && processStep(messages[end])) end++;
		const final = messages[end];
		if (!plainFinal(final)) continue;
		const groupId = timelineEntryId(root);
		const turns = messages.slice(start, end + 1);
		if (turns.some((message) => duplicate.has(timelineEntryId(message)))) continue;
		const toolCount = turns.filter(plainTool).length;
		if (!toolCount) continue;
		const revision = createHash("sha256")
			.update(JSON.stringify([start, turns]))
			.digest("hex");
		const tools: TimelineToolHead[] = [];
		for (let i = start; i <= end; i++) {
			const message = messages[i];
			messages[i] = {
				...message,
				meta: {
					...message.meta,
					historyReplyId: groupId,
					historyReplyFinished: true,
					historyReplyHasTools: true,
					timelineMaterialized: true,
					historyReplyToolCount: toolCount,
					historyGroupId: groupId,
					historyOrder: { source: i, group: start, toolsBefore: tools.length, hasTools: true },
				},
			};
			if (plainTool(message)) {
				const name = message.meta?.toolName;
				tools.push({ entryId: timelineEntryId(message), order: i, toolName: typeof name === "string" ? name : undefined, message: messages[i] });
			}
		}
		groups.push({ groupId, replyId: groupId, order: start, revision, tools });
		start = end;
	}
	const result = { messages, index: createTimelineProcessIndex(groups) };
	if (immutable) snapshots.set(snapshot, result);
	return result;
}
