import type { ChatMessage, SessionMessagePage } from "../../../shared/types";
import type { SessionMessageCacheEntry } from "./session-atoms-types";

export function messageEntryKey(message: ChatMessage): string {
	const entryId = message.meta?.entryId;
	return typeof entryId === "string" && entryId ? `e:${entryId}` : `m:${message.id}`;
}
// A disk page can extend beyond the last live row. Keep both sides of
// the overlap in one bounded array; never advance host offsets speculatively.
export function splitLiveOverlap(rows: ChatMessage[], live: ChatMessage[]) {
	const keys = new Set(live.map(messageEntryKey));
	const messages: ChatMessage[] = [];
	let seam = -1;
	for (const row of rows) {
		if (keys.has(messageEntryKey(row))) seam = messages.length;
		else messages.push(row);
	}
	return { messages, joined: seam >= 0, trailingCount: seam < 0 ? 0 : messages.length - seam };
}
export function visibleHistory(history: SessionMessageCacheEntry["history"], live: ChatMessage[]) {
	if (!history) return live;
	if (history.isolated || history.nextAfterEntryId) return history.messages;
	const n = history.trailingCount;
	if (!n) return [...history.messages, ...live];
	return [...history.messages.slice(0, -n), ...live, ...history.messages.slice(-n)];
}
export function needsDiskWindow(entry: SessionMessageCacheEntry | undefined, page: SessionMessagePage) {
	if (page.anchorLost) return entry?.source === "disk" || entry?.source === "runtime";
	if (entry?.source !== "disk") return false;
	const prior = entry.rejectedPageVersion;
	if (!prior || page.indexVersion === entry.page?.indexVersion) return false;
	// A repeated incompatible observation or renewed growth warrants an
	// independent bounded read, not a splice against the old generation.
	return prior === page.indexVersion || Number(page.indexVersion?.split(":").at(-1)) > Number(prior.split(":").at(-1));
}

// Only an exact contiguous suffix can attest to the retained plain rows.
export function confirmsPrefix(history: SessionMessageCacheEntry["history"], proof: unknown) {
	if (!history || history.nextAfterEntryId || history.trailingCount || history.isolated || !Array.isArray(proof) || history.messages.length > proof.length) return false;
	const start = proof.length - history.messages.length;
	return history.messages.every((row, i) => {
		const other = proof[start + i];
		return !!row.meta?.entryId && other?.entryId === row.meta.entryId && other.role === row.role && other.text === row.text && !row.images?.length;
	});
}

// A superseded frame may corroborate disk text, never replace a newer
// live suffix. Match every persisted slot and retain the current metadata.
export function diskCorrection(current: SessionMessageCacheEntry, incoming: ChatMessage[], version?: string) {
	const history = current.history;
	if (!history?.isolated || !matchesRecoveredTail(history, incoming, version)) return;
	const end = incoming.findIndex((m) => m.meta?.entryId === history.messages.at(-1)?.meta?.entryId);
	if (end >= history.messages.length || end >= current.messages.length) return;
	const repaired = current.messages.slice();
	for (let i = 0; i <= end; i++) {
		const live = repaired[i],
			row = incoming[i];
		if (row.meta?.entryId !== live.meta?.entryId || row.role !== live.role) return;
		repaired[i] = { ...live, text: row.text };
	}
	if (repaired.slice(end + 1).some((m) => m.meta?.entryId)) return;
	return repaired;
}

// Only a complete runtime snapshot can establish a seam with a recovered
// disk tail. The same ID can survive an edit, so compare the overlapping
// suffix in order. Live rows after that seam need not be persisted yet.
export function matchesRecoveredTail(history: NonNullable<SessionMessageCacheEntry["history"]>, segment: ChatMessage[], version?: string) {
	if (!version || version !== history.version || history.nextAfterEntryId) return false;
	const rows = history.messages,
		tail = rows.at(-1)?.meta?.entryId;
	if (!tail) return false;
	const end = segment.findIndex((m) => m.meta?.entryId === tail);
	if (end < 0) return false;
	for (let i = 0; i <= end && i < rows.length; i++) {
		const a = rows[rows.length - 1 - i],
			b = segment[end - i];
		if (!a.meta?.entryId || a.meta.entryId !== b.meta?.entryId || a.role !== b.role || a.text !== b.text) return false;
	}
	return true;
}
