import type { ChatMessage, SessionMessagePage } from "../../shared/types/session";
import { SessionHistoryReader } from "../pi/SessionHistoryReader";
import { findTurnPageEnd, findTurnPageStart } from "../pi/sessionReader/sessionTurnWindow";

type MessagePageTarget = { beforeEntryId?: string; includeBeforeEntry?: boolean; afterEntryId?: string };

function positionOf(messages: readonly ChatMessage[], key: string): number | undefined {
	let position: number | undefined;
	for (const [i, message] of messages.entries()) {
		if (message.id !== key && message.meta?.entryId !== key) continue;
		if (position !== undefined) throw new Error("TIMELINE_AMBIGUOUS_MESSAGE_ID");
		position = i;
	}
	return position;
}

/** ACP and generated media already expose ordered message snapshots. Page
 * their materialized slices without assigning session-file positions to them. */
export function acpMessagePage(messages: readonly ChatMessage[], before?: number, turnCount?: number, target?: MessagePageTarget): SessionMessagePage {
	const turns = typeof turnCount === "number" && Number.isFinite(turnCount) ? Math.min(SessionHistoryReader.maxTurnPageSize(), Math.max(1, Math.floor(turnCount))) : SessionHistoryReader.DEFAULT_TURN_PAGE_SIZE;
	const total = messages.length;
	const empty = () => ({ messages: [], total, nextBefore: null });
	const cursor = target?.afterEntryId ?? target?.beforeEntryId;
	const position = cursor ? positionOf(messages, cursor) : undefined;
	const around = target?.includeBeforeEntry && !target.afterEntryId;
	if (cursor && position === undefined) return empty();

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
		messages: messages.slice(start, end),
		total,
		nextBefore: start > 0 ? start : null,
		...(start > 0 ? { nextBeforeEntryId: messages[start].id } : {}),
		...(end > start && end < total ? { nextAfterEntryId: messages[end - 1].id } : {}),
	};
}
