import type { FileHandle } from "node:fs/promises";

type IndexedLine = { offset: number; byteLength: number; oversized?: boolean };

/** Coalesce only neighboring spans under the established byte/entry budgets. */
export async function readIndexedLineBatch(input: { handle: FileHandle; entries: IndexedLine[]; maxLineBytes: number; maxBatchBytes: number; fallback: () => Promise<string[]> }): Promise<string[]> {
	const { handle, entries, maxLineBytes, maxBatchBytes, fallback } = input;
	const first = entries[0];
	const last = entries.at(-1);
	if (!last || entries.length < 2 || entries.some((entry) => entry.oversized || entry.byteLength > maxLineBytes)) return fallback();
	const span = last.offset + last.byteLength - first.offset;
	const packedBytes = entries.reduce((total, entry) => total + entry.byteLength, 0);
	const ordered = entries.every((entry, index) => index === 0 || entry.offset >= entries[index - 1].offset + entries[index - 1].byteLength);
	if (!ordered || span > maxBatchBytes || span - packedBytes > 4096) return fallback();
	const buffer = Buffer.allocUnsafe(span);
	const { bytesRead } = await handle.read(buffer, 0, span, first.offset);
	if (bytesRead !== span) return fallback();
	return entries.map((entry) => buffer.toString("utf8", entry.offset - first.offset, entry.offset - first.offset + entry.byteLength).replace(/\r$/, ""));
}
