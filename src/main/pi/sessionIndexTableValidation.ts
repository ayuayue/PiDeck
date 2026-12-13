import { open } from "node:fs/promises";
import type { SessionDisplayEntry } from "./SessionHistoryReader";
import { isRecord } from "./sessionReader/sessionEntryParsing";

type ParsedIndexTable = { entries: SessionDisplayEntry[]; lastEntryId?: string; endsWithNewline: boolean };
type FileVersion = { size: number; mtimeMs: number };

type VersionMismatch = (actual: { size?: unknown; mtimeMs?: unknown }) => void;

export async function validateCompleteIndexTable(value: unknown, hostPath: string, version: FileVersion, maxLineBytes: number, parse: (value: unknown, hostPath: string) => ParsedIndexTable | null, onVersionMismatch?: VersionMismatch): Promise<ParsedIndexTable | null> {
	if (!isRecord(value) || value.endsWithNewline === false) return null;
	if (value.size !== version.size || typeof value.mtimeMs !== "number" || Math.abs(value.mtimeMs - version.mtimeMs) >= 1) {
		onVersionMismatch?.({ size: value.size, mtimeMs: value.mtimeMs });
		return null;
	}
	const parsed = parse(value, hostPath);
	if (!parsed) return null;
	let end = -1;
	for (const entry of parsed.entries) {
		if (!Number.isSafeInteger(entry.offset) || !Number.isSafeInteger(entry.byteLength) || entry.offset < 0 || entry.offset <= end || entry.byteLength <= 0) return null;
		end = entry.offset + entry.byteLength;
	}
	const last = parsed.entries.at(-1);
	if (!last || last.id !== parsed.lastEntryId || end !== version.size - 1) return null;
	if (last.byteLength <= maxLineBytes) {
		const handle = await open(hostPath, "r");
		try {
			const bytes = Buffer.allocUnsafe(last.byteLength + 1);
			const { bytesRead } = await handle.read(bytes, 0, bytes.length, last.offset);
			if (bytesRead !== bytes.length || bytes.at(-1) !== 10) return null;
			const row: unknown = JSON.parse(bytes.toString("utf8"));
			if (!isRecord(row) || row.id !== last.id || (row.parentId ?? null) !== last.parentId) return null;
		} finally {
			await handle.close();
		}
	}
	return parsed;
}
