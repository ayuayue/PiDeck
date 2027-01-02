import { storedEntryId } from "../../../shared/historyIdentity";

// Legacy display IDs are valid fork hints only. Never treat a numeric
// history sequence as a file entry or use it for timeline deduplication.
export function forkAnchor(id: string, metadata: unknown): string | undefined {
	const direct = storedEntryId(metadata);
	if (direct) return direct;
	const dsh = /^dsh:(\d+)$/.exec(id);
	if (dsh) return "seq:" + dsh[1];
	const marker = "-history-";
	const at = id.lastIndexOf(marker);
	if (at < 0) return;
	const key = id.slice(at + marker.length).trim();
	const seq = (metadata as { _piDeckMsgSeq?: unknown } | undefined)?._piDeckMsgSeq;
	if (key && key !== String(seq ?? "") && !/^\d+$/.test(key)) return key;
}
export function latestForkTextMatch(text: string, rows: readonly { entryId: string; text: string }[]) {
	const expected = text.trim();
	if (!expected || !Array.isArray(rows)) return;
	return rows.findLast((row) => row?.entryId && row.text?.trim() === expected)?.entryId;
}
