import type { TimelineLayoutRow } from "../components/session/timeline/timelineRowGeometry";
import type { TimelineEntry } from "./webTimelineGrouping";

export type WebTimelineRow = TimelineLayoutRow & ({ kind: "leading" | "empty" | "tail" } | { kind: "entry"; entry: TimelineEntry });

export const WEB_TIMELINE_TAIL_ROW = "web:tail";

/** Web transport already supplies UI messages; only presentation and identity mapping belong here. */
export function projectWebTimelineRows(entries: readonly TimelineEntry[], options: { hasEarlier: boolean; empty: boolean; busyTail: boolean }) {
	const rows: WebTimelineRow[] = [{ id: "web:leading", kind: "leading", estimatedHeight: options.hasEarlier ? 52 : 16 }];
	const rowByMessage = new Map<string, string>();
	if (options.empty) rows.push({ id: "web:empty", kind: "empty", estimatedHeight: 320 });
	for (const entry of entries) {
		const id = `web:entry:${entry.id}`;
		rows.push({ id, kind: "entry", entry, estimatedHeight: entry.kind === "user" ? 92 : 180 });
		rowByMessage.set(entry.id, id);
		if (entry.kind === "turn") {
			for (const message of entry.turn.messageIds) {
				if (!rowByMessage.has(message)) rowByMessage.set(message, id);
			}
		}
	}
	rows.push({ id: WEB_TIMELINE_TAIL_ROW, kind: "tail", estimatedHeight: options.busyTail ? 84 : 20 });
	return { rows, rowByMessage, rowById: new Map(rows.map((row) => [row.id, row])) };
}
