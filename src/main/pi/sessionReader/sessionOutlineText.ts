import type { SessionOutlineEntry } from "../../../shared/types/outline";
import { extractResendContent } from "./sessionMessageProjection";

/** Read user rows on demand in bounded batches, without returning raw JSON or image payloads. */
export async function hydrateOutlineText<Entry extends { byteLength: number }>(all: SessionOutlineEntry[], activeEntries: readonly Entry[], replacementText: ReadonlyMap<string, string>, readLines: (entries: Entry[]) => Promise<string[]>): Promise<void> {
	// Only fetch user rows on demand. Keep JSON/image payloads out of IPC and bound each read.
	for (let start = 0; start < all.length; ) {
		const targets: Entry[] = [];
		let bytes = 0;
		while (start + targets.length < all.length && targets.length < 128 && bytes < 4 * 1024 * 1024) {
			const entry = activeEntries[all[start + targets.length].messageIndex];
			targets.push(entry);
			bytes += entry.byteLength;
		}
		const lines = await readLines(targets);
		for (const line of lines) {
			const item = all[start++];
			const record = JSON.parse(line);
			if (record.id !== item.entryId || record.message?.role !== "user") throw new Error("Outline changed during search");
			item.searchText = replacementText.get(item.entryId) ?? extractResendContent(record.message.content).text;
			if (typeof record.message.timestamp === "number") item.persistedTimestamp = record.message.timestamp;
		}
	}
}
