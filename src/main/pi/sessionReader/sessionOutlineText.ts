import type { SessionOutlineEntry } from "../../../shared/types/outline";
import { extractResendContent } from "./sessionMessageProjection";

/** 非搜索目录的默认条数。IPC 未传 limit 时用它，避免一次下发无限检查点。 */
export const OUTLINE_DIRECTORY_LIMIT = 10_000;
/**
 * 搜索单行上限。超过的用户行不读正文（预览仍在），避免把接近 64MiB 的行搬进主进程。
 * 图片等内联载荷对全文检索没有用，也不该为它们分配 Buffer。
 */
export const OUTLINE_SEARCH_MAX_LINE_BYTES = 1024 * 1024;
/** 一次搜索从磁盘读取的用户行总上限。后面的检查点只保留预览，不再附带 searchText。 */
export const OUTLINE_SEARCH_MAX_TEXT_BYTES = 4 * 1024 * 1024;

type SearchableEntry = { byteLength: number; oversized?: boolean };

/** 按需读取用户行。不回传原始 JSON 或图片载荷，超限行与超预算行直接跳过。 */
export async function hydrateOutlineText<Entry extends SearchableEntry>(all: SessionOutlineEntry[], activeEntries: readonly Entry[], replacementText: ReadonlyMap<string, string>, readLines: (entries: Entry[]) => Promise<string[]>): Promise<void> {
	const pending: { item: SessionOutlineEntry; entry: Entry }[] = [];
	let reserved = 0;
	for (const item of all) {
		if (reserved >= OUTLINE_SEARCH_MAX_TEXT_BYTES) break;
		const entry = activeEntries[item.messageIndex];
		if (!entry || entry.oversized || entry.byteLength <= 0 || entry.byteLength > OUTLINE_SEARCH_MAX_LINE_BYTES) continue;
		if (reserved > 0 && reserved + entry.byteLength > OUTLINE_SEARCH_MAX_TEXT_BYTES) break;
		pending.push({ item, entry });
		reserved += entry.byteLength;
	}
	for (let start = 0; start < pending.length; ) {
		const batch: { item: SessionOutlineEntry; entry: Entry }[] = [];
		let bytes = 0;
		while (start < pending.length && batch.length < 128 && bytes < 1024 * 1024) {
			const next = pending[start];
			if (batch.length > 0 && bytes + next.entry.byteLength > 1024 * 1024) break;
			batch.push(next);
			bytes += next.entry.byteLength;
			start += 1;
		}
		if (batch.length === 0) break;
		const lines = await readLines(batch.map((item) => item.entry));
		for (let index = 0; index < batch.length; index += 1) {
			const line = lines[index];
			if (!line) continue;
			let record: { id?: unknown; message?: { role?: unknown; content?: unknown; timestamp?: unknown } };
			try {
				record = JSON.parse(line) as typeof record;
			} catch {
				continue;
			}
			const item = batch[index].item;
			if (record.id !== item.entryId || record.message?.role !== "user") continue;
			item.searchText = replacementText.get(item.entryId) ?? extractResendContent(record.message?.content).text;
			if (typeof record.message.timestamp === "number") item.persistedTimestamp = record.message.timestamp;
		}
	}
}
