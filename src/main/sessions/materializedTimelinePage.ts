import type { ChatMessage, SessionMessagePage } from "../../shared/types/session";
import { SessionHistoryReader } from "../pi/SessionHistoryReader";
import { findTurnPageEnd, findTurnPageStart } from "../pi/sessionReader/sessionTurnWindow";

export type MaterializedTimelinePageTarget = { beforeEntryId?: string; includeBeforeEntry?: boolean; afterEntryId?: string; entryOnly?: boolean };

/** Materialized backends without file entry IDs use their stable message IDs. */
export function timelineEntryId(message: ChatMessage): string {
	const id = message.meta?.entryId;
	return typeof id === "string" && id.length > 0 ? id : message.id;
}

export function withTimelineEntryId(message: ChatMessage): ChatMessage {
	const entryId = timelineEntryId(message);
	return message.meta?.entryId === entryId ? message : { ...message, meta: { ...message.meta, entryId } };
}
function positionOf(messages: readonly ChatMessage[], key: string): number | undefined {
	let entry: number | undefined;
	let alias: number | undefined;
	let ambiguousAlias = false;
	for (const [i, message] of messages.entries()) {
		if (timelineEntryId(message) === key) {
			if (entry !== undefined) throw new Error("TIMELINE_AMBIGUOUS_MESSAGE_ID");
			entry = i;
		} else if (message.id === key) {
			ambiguousAlias ||= alias !== undefined;
			alias = i;
		}
	}
	if (entry !== undefined) return entry;
	if (ambiguousAlias) throw new Error("TIMELINE_AMBIGUOUS_MESSAGE_ID");
	return alias;
}

/** Project ordered message facts from ACP, DSH and generated media. Page
 * their materialized slices without assigning session-file positions to them. */
export function materializedTimelinePage(messages: readonly ChatMessage[], before?: number, turnCount?: number, target?: MaterializedTimelinePageTarget): SessionMessagePage {
	const turns = typeof turnCount === "number" && Number.isFinite(turnCount) ? Math.min(SessionHistoryReader.maxTurnPageSize(), Math.max(1, Math.floor(turnCount))) : SessionHistoryReader.DEFAULT_TURN_PAGE_SIZE;
	const total = messages.length;
	const empty = () => ({ messages: [], total, nextBefore: null });
	const cursor = target?.afterEntryId ?? target?.beforeEntryId;
	const position = cursor ? positionOf(messages, cursor) : undefined;
	const around = target?.includeBeforeEntry && !target.afterEntryId;
	if (cursor && position === undefined) return empty();
	if (target?.entryOnly) {
		const message = position !== undefined ? messages[position] : undefined;
		return message?.role === "tool" ? { ...empty(), messages: [withTimelineEntryId(message)] } : empty();
	}

	let start: number;
	let end: number;
	if (target?.afterEntryId && position !== undefined) {
		start = position + 1;
		if (start >= total) return empty();
		end = findTurnPageEnd(messages, start, turns);
	} else if (around && position !== undefined) {
		end = findTurnPageEnd(messages, position, Math.min(2, turns));
		start = Math.min(position, findTurnPageStart(messages, end, turns));
	} else {
		end = position ?? (typeof before === "number" && Number.isFinite(before) ? Math.min(total, Math.max(0, Math.floor(before))) : total);
		start = findTurnPageStart(messages, end, turns);
	}
	return {
		messages: messages.slice(start, end).map(withTimelineEntryId),
		total,
		nextBefore: start > 0 ? start : null,
		...(start > 0 ? { nextBeforeEntryId: timelineEntryId(messages[start]) } : {}),
		...(end > start && end < total ? { nextAfterEntryId: timelineEntryId(messages[end - 1]) } : {}),
	};
}
