import { historyKey, storedEntryId } from "../../../shared/historyIdentity";
import type { TimelineLayoutRow } from "../components/session/timeline/timelineRowGeometry";
import type { TimelineNodeLocator } from "../components/session/timeline/timelineTreeNavigation";
import type { TimelineRowSlot, TimelineTreeSlots } from "../components/session/timeline/timelineVisibleRows";
import type { TimelineEntry } from "./webTimelineGrouping";

export type WebTimelineRow = TimelineLayoutRow & ({ kind: "leading" | "empty" | "tail" } | { kind: "entry"; entry: TimelineEntry });

export const WEB_TIMELINE_TAIL_ROW = "web:tail";

/** Web transport already supplies UI messages; only presentation and identity mapping belong here. */
export function projectWebTimelineRows(entries: readonly TimelineEntry[], options: { hasEarlier: boolean; empty: boolean; busyTail: boolean }) {
	const rows: WebTimelineRow[] = [{ id: "web:leading", kind: "leading", estimatedHeight: options.hasEarlier ? 52 : 16 }];
	const rowByMessage = new Map<string, string>();
	// Commands and jumps carry only a display ID. Do not choose a record
	// by projection order if multiple rows claim that ID.
	const ambiguous = new Set<string>();
	const register = (message: string, id: string) => {
		if (ambiguous.has(message)) return;
		if (rowByMessage.has(message)) {
			rowByMessage.delete(message);
			ambiguous.add(message);
		} else rowByMessage.set(message, id);
	};
	const used = new Set<string>();
	if (options.empty) rows.push({ id: "web:empty", kind: "empty", estimatedHeight: 320 });
	for (const entry of entries) {
		if (entry.kind === "turn" && entry.turn.addressOnly) continue;
		const key = entry.kind !== "turn" ? historyKey(entry.id, entry.message?.metadata) : (entry.turn.historyKey ?? historyKey(entry.id, undefined));
		let id = "web:entry:" + key;
		if (used.has(id)) id = "web:duplicate:" + rows.length;
		used.add(id);
		rows.push({ id, kind: "entry", entry, estimatedHeight: entry.kind !== "turn" ? 92 : 180 });
		if (entry.kind !== "turn") {
			register(entry.id, id);
			const stored = storedEntryId(entry.message?.metadata);
			if (stored && stored !== entry.id) register(stored, id);
		} else {
			if (!entry.turn.messageIds.includes(entry.id)) register(entry.id, id);
			for (const message of entry.turn.messageIds) register(message, id);
			for (const alias of entry.turn.entryAliases ?? []) register(alias, id);
		}
	}
	if (rows.length === 1 && !options.hasEarlier && !options.busyTail) rows.push({ id: "web:empty", kind: "empty", estimatedHeight: 320 });
	rows.push({ id: WEB_TIMELINE_TAIL_ROW, kind: "tail", estimatedHeight: options.busyTail ? 84 : 20 });
	const rowById = new Map(rows.map((row) => [row.id, row]));
	const roots = rows.map((row, order): TimelineRowSlot => ({ id: row.id, parentId: null, order, kind: "header" }));
	const tree: TimelineTreeSlots & TimelineNodeLocator = {
		children: (parent) => (parent === null ? roots : []),
		parentOf: (id) => (rowById.has(id) ? null : undefined),
	};
	return { ambiguous, rowByMessage, rowById, tree };
}
