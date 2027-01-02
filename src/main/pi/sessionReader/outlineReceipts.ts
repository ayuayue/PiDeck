import type { ChatMessage } from "../../../shared/types";
import type { SessionOutlineEntry } from "../../../shared/types/outline";
import type { SessionDisplayIndex, SessionDisplayEntry } from "../SessionHistoryReader";
import { outlineReceipt } from "../historyMessages";
import { stoppedMessageFingerprint } from "../stoppedMessageIdentity";

// A receipt alone is not an entry ID. For a local send without a user
// event, inspect only the bounded set written during the request. A queued
// message may reach disk much later: use message time, never envelope time.
export async function bindOutlineReceipts(rows: SessionOutlineEntry[], index: SessionDisplayIndex, live: readonly ChatMessage[], read: (entries: SessionDisplayEntry[]) => Promise<unknown[]>, project: import("./sessionDisplayPaging").SessionDisplayPagingHost["convertMessages"]) {
	const unbound = live.filter((m) => m.role === "user" && !m.meta?.entryId && m.meta?.persistedTimestamp === undefined);
	const pending = unbound.filter((m) => m.id === m.meta?.requestId && outlineReceipt(m) !== undefined);
	if (!pending.length || pending.length > 32) return;
	const claimed = new Set(live.map((m) => m.meta?.entryId));
	const times = new Set(live.filter((m) => m.role === "user").map((m) => m.meta?.persistedTimestamp));
	const within = (m: ChatMessage, t: number) => m.timestamp <= t && t <= (outlineReceipt(m) ?? -1);
	const possible = rows.filter(({ entryId, persistedTimestamp: t }) => t !== undefined && !claimed.has(entryId) && !times.has(t) && pending.some((m) => within(m, t)));
	if (!possible.length || possible.length > 32) return;
	const entries = possible.map((row) => index.activeMessageEntries[row.messageIndex]);
	if (entries.some((e) => e.oversized) || entries.reduce((sum, e) => sum + e.byteLength, 0) > 2 * 1024 * 1024) return;
	let source: ChatMessage[];
	try {
		source = project(
			"_viewer",
			await read(entries),
			entries.map((entry) => entry.id),
		);
	} catch {
		return;
	}
	const byId = new Map(source.map((m) => [m.meta?.entryId, m]));
	// A competing request may not have received its RPC disposition yet.
	// It can veto a match, but cannot acquire one until acknowledged.
	const competitors = unbound.filter((m) => !pending.includes(m));
	const fingerprints = pending.map(stoppedMessageFingerprint);
	const pairs = new Map<ChatMessage, SessionOutlineEntry | null>();
	for (const row of possible) {
		const raw = byId.get(row.entryId);
		if (!raw || raw.role !== "user" || raw.timestamp !== row.persistedTimestamp) continue;
		const key = stoppedMessageFingerprint(raw);
		if (competitors.some((m) => m.timestamp <= raw.timestamp && stoppedMessageFingerprint(m) === key)) continue;
		const matches = pending.filter((m, i) => within(m, raw.timestamp) && fingerprints[i] === key);
		for (const match of matches) pairs.set(match, matches.length === 1 && !pairs.has(match) ? row : null);
	}
	for (const [m, row] of pairs) if (row) row.liveMessageId = m.id;
}
