/**
 * usage.jsonl 游标增量读取器。
 *
 * 文件版本与消费位置分开记录，以 append-only 为前提：
 *  - 版本相同且已消费到末尾 → 空增量
 *  - 文件增长或上次触及预算 → 从 consumedOffset 继续
 *  - size 变小 / ino 变化 / 无游标 → 全量重扫（截断/重写安全）
 *
 * 行切分严格按 LF（U+2028/U+2029 在 JSON 字符串内合法，不得拆行），
 * 行尾 \r 剥离（兼容 CRLF）。坏行跳过并计数，不中断。
 */

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { UsageRecord } from "../../shared/types/usageStats";
import { parseUsageLogLine } from "./usageLogParser.ts";

/** 单行解析器：坏行返回 null，由读取层计数跳过。 */
export type UsageLineParser = (line: string) => UsageRecord | null;

/** 游标：上次读取结束时的文件状态。 */
export type LogFileState = {
	size: number;
	/** 上次完整消费的字节数，截读时可能小于 stat.size。 */
	consumedOffset: number;
	/** 单行超过整次读取预算时，后续分段丢弃到下一个 LF。 */
	skippingLongLine?: boolean;
	mtimeMs: number;
	/** 跨平台 inode（Windows 亦可用），检测同名文件被替换 */
	ino?: number;
	/** 已累计解析的唯一记录数 */
	count: number;
};

export type IncrementalReadResult = {
	/** 本次新解析出的记录（本次读取范围内已去重） */
	newRecords: UsageRecord[];
	/** 本次是否全量重扫 */
	fullRescan: boolean;
	/** 读取后的游标；文件不存在为 null */
	fileState: LogFileState | null;
	/** 坏行数（JSON/结构非法） */
	skippedLines: number;
	/** 文件超过读取上限被截断（数据不完整，调用方应告警） */
	truncated: boolean;
};

export type UsageLogReaderOptions = {
	/** 读流块大小（测试用小值强制跨块行） */
	highWaterMark?: number;
	/** 单次读取字节上限：防御日志失控导致的全量读 OOM（超限截读并标记 truncated） */
	maxBytes?: number;
	/** 行解析器（默认 pi-tracker 数组行；dsh-bill 传入对象行解析） */
	parseLine?: UsageLineParser;
};

/** 日志失控防御上限：单次读取超过即截断（设计文档 §7 性能预算）。 */
export const DEFAULT_MAX_LOG_BYTES = 256 * 1024 * 1024;

function isMissingFileError(error: unknown): boolean {
	return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === "ENOENT");
}

/** 解码一行：剥离行尾 \r（CRLF 兼容），按 utf8 还原。 */
function decodeLine(buffer: Buffer): string {
	const content = buffer.length > 0 && buffer[buffer.length - 1] === 0x0d ? buffer.subarray(0, buffer.length - 1) : buffer;
	return content.toString("utf8");
}

/** 严格 LF 行切分：跨 chunk 片段缓冲，U+2028/2029 不拆行。 */
async function* physicalLines(stream: NodeJS.ReadableStream, truncated: boolean): AsyncGenerator<{ line: string; bytes: number }> {
	let fragments: Buffer[] = [];
	let fragmentsBytes = 0;
	for await (const chunk of stream) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		let start = 0;
		let newline = buffer.indexOf(0x0a);
		while (newline !== -1) {
			const fragment = buffer.subarray(start, newline);
			const lineBuffer = fragments.length === 0 ? fragment : Buffer.concat([...fragments, fragment], fragmentsBytes + fragment.length);
			fragments = [];
			fragmentsBytes = 0;
			yield { line: decodeLine(lineBuffer), bytes: lineBuffer.length + 1 };
			start = newline + 1;
			newline = buffer.indexOf(0x0a, start);
		}
		if (start < buffer.length) {
			fragments.push(Buffer.from(buffer.subarray(start)));
			fragmentsBytes += buffer.length - start;
		}
	}
	// 仅真实 EOF 允许无换行的尾行。预算截断的片段由下一次从行首重读。
	if (!truncated && fragmentsBytes > 0) {
		yield { line: decodeLine(Buffer.concat(fragments, fragmentsBytes)), bytes: fragmentsBytes };
	}
}

export class UsageLogReader {
	private readonly highWaterMark: number;
	private readonly maxBytes: number;
	private readonly parseLine: UsageLineParser;

	constructor(options: UsageLogReaderOptions = {}) {
		this.highWaterMark = options.highWaterMark ?? 64 * 1024;
		this.maxBytes = options.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
		this.parseLine = options.parseLine ?? parseUsageLogLine;
	}

	/**
	 * 增量读取：返回本次新增记录与更新后的游标。
	 * 文件不存在返回 fileState=null（调用方视为「未安装」）。
	 */
	async readIncremental(logPath: string, prev: LogFileState | null): Promise<IncrementalReadResult> {
		let fileStat;
		try {
			fileStat = await stat(logPath);
		} catch (error) {
			if (isMissingFileError(error)) {
				return { newRecords: [], fullRescan: false, fileState: null, skippedLines: 0, truncated: false };
			}
			throw error;
		}

		const inodeChanged = prev !== null && prev.ino !== undefined && prev.ino !== fileStat.ino;
		const fullRescan =
			!prev ||
			fileStat.size < prev.size ||
			inodeChanged ||
			// 同尺寸原地重写（mtime 变化）也重扫：append-only 假设之外的防御
			(fileStat.size === prev.size && fileStat.mtimeMs !== prev.mtimeMs);
		const startOffset = fullRescan || !prev ? 0 : prev.consumedOffset;
		if (prev && !fullRescan && startOffset === fileStat.size) {
			return { newRecords: [], fullRescan: false, fileState: prev, skippedLines: 0, truncated: false };
		}

		// 固定本次 stat 的上界，读取中新增的字节留给下一轮，避免重复计数。
		const endExclusive = Math.min(fileStat.size, startOffset + this.maxBytes);
		const truncated = endExclusive < fileStat.size;
		const stream = endExclusive > startOffset ? createReadStream(logPath, { start: startOffset, end: endExclusive - 1, highWaterMark: this.highWaterMark }) : null;
		let consumedOffset = startOffset;
		let skippingLongLine = !fullRescan && prev?.skippingLongLine === true;
		const newRecords: UsageRecord[] = [];
		const seenKeys = new Set<string>();
		let skippedLines = 0;

		for await (const { line, bytes } of stream ? physicalLines(stream, truncated) : []) {
			consumedOffset += bytes;
			if (skippingLongLine) {
				skippingLongLine = false;
				continue;
			}
			if (!line.trim()) continue;
			const record = this.parseLine(line);
			if (!record) {
				skippedLines++;
				continue;
			}
			// 本次读取范围内去重（防御：文件被非 append 方式改写造成段内重复）
			const key = `${record.ts}|${record.sid}|${record.model}`;
			if (seenKeys.has(key)) continue;
			seenKeys.add(key);
			newRecords.push(record);
		}

		// 从行首读满预算仍没有 LF。只计一次坏行，避免下一轮在同一位置空转。
		if (truncated && consumedOffset === startOffset && stream?.bytesRead === this.maxBytes) {
			if (!skippingLongLine) skippedLines++;
			skippingLongLine = true;
			consumedOffset = endExclusive;
		}

		return {
			newRecords,
			fullRescan,
			truncated,
			fileState: {
				size: fileStat.size,
				consumedOffset,
				...(skippingLongLine ? { skippingLongLine } : {}),
				mtimeMs: fileStat.mtimeMs,
				ino: fileStat.ino,
				count: fullRescan ? newRecords.length : (prev ? prev.count : 0) + newRecords.length,
			},
			skippedLines,
		};
	}
}
