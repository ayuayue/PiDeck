import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * 极简只读 LevelDB 扫描器（豆包工作 IndexedDB 缓存读取用）。
 *
 * 只实现「顺序扫出全部 KV」：`.ldb` 走 SSTable block 索引 + Snappy 解压，
 * `.log` 走 32KB 块头 + WriteBatch 解析。不处理 bloom/compaction/manifest，
 * 也不做 CRC 校验——目标只是从运行中应用的缓存目录里捞最新的会话→项目映射，
 * 损坏/半写记录一律跳过，绝不因缓存文件不完整拖垮导入列表。
 */

export type LevelDbEntry = {
	/** 内部 key 已剥掉 LevelDB 的 8 字节序列号尾缀；.log 记录本身不带尾缀 */
	key: Buffer;
	value: Buffer;
	/** LevelDB 序列号：越大越新，用于从多份缓存快照里挑最新值 */
	sequence: number;
};

function readVarint(buf: Buffer, start: number): { value: number; pos: number } | null {
	let result = 0;
	let shift = 0;
	let pos = start;
	while (pos < buf.length && shift <= 35) {
		const byte = buf[pos];
		pos += 1;
		result |= (byte & 0x7f) << shift;
		if ((byte & 0x80) === 0) return { value: result, pos };
		shift += 7;
	}
	return null;
}

/** Snappy 块解压（LevelDB block compression type=1）。 */
function snappyDecompress(src: Buffer): Buffer {
	const lengthInfo = readVarint(src, 0);
	if (!lengthInfo) throw new Error("Invalid Snappy length");
	const expected = lengthInfo.value;
	let pos = lengthInfo.pos;
	const out = Buffer.allocUnsafe(expected);
	let outPos = 0;
	while (pos < src.length && outPos < expected) {
		const tag = src[pos];
		pos += 1;
		const type = tag & 0x7;
		if (type === 0) {
			let len = tag >> 2;
			if (len < 60) {
				len += 1;
			} else {
				const extra = len - 59;
				if (pos + extra > src.length) throw new Error("Truncated Snappy literal length");
				len = 0;
				for (let i = 0; i < extra; i += 1) len += src[pos + i] * 2 ** (8 * i);
				len += 1;
				pos += extra;
			}
			if (pos + len > src.length || outPos + len > expected) throw new Error("Truncated Snappy literal");
			src.copy(out, outPos, pos, pos + len);
			pos += len;
			outPos += len;
			continue;
		}
		let len: number;
		let offset: number;
		if (type === 1) {
			len = ((tag >> 2) & 0x7) + 4;
			if (pos >= src.length) throw new Error("Truncated Snappy copy");
			offset = ((tag >> 5) << 8) | src[pos];
			pos += 1;
		} else if (type === 2) {
			len = (tag >> 2) + 1;
			if (pos + 2 > src.length) throw new Error("Truncated Snappy copy");
			offset = src[pos] | (src[pos + 1] << 8);
			pos += 2;
		} else if (type === 3) {
			len = (tag >> 2) + 1;
			if (pos + 4 > src.length) throw new Error("Truncated Snappy copy");
			offset = src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16) | (src[pos + 3] << 24);
			pos += 4;
		} else {
			throw new Error("Invalid Snappy tag");
		}
		if (offset <= 0 || offset > outPos || outPos + len > expected) throw new Error("Invalid Snappy backreference");
		for (let i = 0; i < len; i += 1) out[outPos + i] = out[outPos - offset + i];
		outPos += len;
	}
	if (outPos !== expected) throw new Error("Snappy length mismatch");
	return out;
}

function decompressBlock(raw: Buffer, compressionType: number): Buffer {
	if (compressionType === 0) return raw;
	if (compressionType === 1) return snappyDecompress(raw);
	throw new Error(`Unsupported LevelDB block compression: ${compressionType}`);
}

type BlockHandle = { offset: number; size: number };

function readBlockHandle(buf: Buffer, start: number): { handle: BlockHandle; pos: number } | null {
	const offset = readVarint(buf, start);
	if (!offset) return null;
	const size = readVarint(buf, offset.pos);
	if (!size) return null;
	return { handle: { offset: offset.value, size: size.value }, pos: size.pos };
}

function readDataBlock(file: Buffer, handle: BlockHandle): Buffer {
	const end = handle.offset + handle.size;
	if (handle.offset < 0 || end + 5 > file.length) throw new Error("LevelDB block out of range");
	const raw = file.subarray(handle.offset, end);
	const compressionType = file[end];
	return decompressBlock(raw, compressionType);
}

function parseBlockEntries(block: Buffer): Array<{ key: Buffer; value: Buffer }> {
	if (block.length < 4) return [];
	const restartCount = block.readUInt32LE(block.length - 4);
	const restartOffset = block.length - 4 - restartCount * 4;
	if (restartOffset < 0 || restartOffset > block.length) throw new Error("Invalid LevelDB restart table");
	const entries: Array<{ key: Buffer; value: Buffer }> = [];
	let pos = 0;
	let lastKey: Buffer = Buffer.alloc(0);
	while (pos < restartOffset) {
		const shared = readVarint(block, pos);
		if (!shared) throw new Error("Invalid shared key length");
		const unshared = readVarint(block, shared.pos);
		if (!unshared) throw new Error("Invalid unshared key length");
		const valueLen = readVarint(block, unshared.pos);
		if (!valueLen) throw new Error("Invalid value length");
		pos = valueLen.pos;
		if (shared.value > lastKey.length || pos + unshared.value + valueLen.value > restartOffset) {
			throw new Error("Invalid LevelDB block entry");
		}
		const key = Buffer.concat([lastKey.subarray(0, shared.value), block.subarray(pos, pos + unshared.value)]);
		pos += unshared.value;
		const value = block.subarray(pos, pos + valueLen.value);
		pos += valueLen.value;
		lastKey = key;
		entries.push({ key, value });
	}
	return entries;
}

function readTableEntries(file: Buffer): LevelDbEntry[] {
	if (file.length < 48) return [];
	const footer = file.subarray(file.length - 48);
	const meta = readBlockHandle(footer, 0);
	if (!meta) return [];
	const indexHandle = readBlockHandle(footer, meta.pos);
	if (!indexHandle) return [];
	const indexBlock = readDataBlock(file, indexHandle.handle);
	const result: LevelDbEntry[] = [];
	for (const indexEntry of parseBlockEntries(indexBlock)) {
		const dataHandle = readBlockHandle(indexEntry.value, 0);
		if (!dataHandle) continue;
		let entries: Array<{ key: Buffer; value: Buffer }>;
		try {
			entries = parseBlockEntries(readDataBlock(file, dataHandle.handle));
		} catch {
			continue;
		}
		for (const entry of entries) {
			// SSTable 的 key 尾部 8 字节是 (sequence << 8 | type) 小端。
			if (entry.key.length < 8) continue;
			const tag = entry.key.readBigUInt64LE(entry.key.length - 8);
			const type = Number(tag & 0xffn);
			if (type !== 1) continue; // 1 = value，0 = tombstone
			result.push({
				key: entry.key.subarray(0, entry.key.length - 8),
				value: entry.value,
				sequence: Number(tag >> 8n),
			});
		}
	}
	return result;
}

function readWriteBatchEntries(batch: Buffer): LevelDbEntry[] {
	if (batch.length < 12) return [];
	const baseSeq = batch.readBigUInt64LE(0);
	const count = batch.readUInt32LE(8);
	let pos = 12;
	const entries: LevelDbEntry[] = [];
	for (let index = 0; index < count && pos < batch.length; index += 1) {
		const tag = batch[pos];
		pos += 1;
		const keyLen = readVarint(batch, pos);
		if (!keyLen || keyLen.pos + keyLen.value > batch.length) break;
		pos = keyLen.pos;
		const key = batch.subarray(pos, pos + keyLen.value);
		pos += keyLen.value;
		if (tag === 1) {
			const valueLen = readVarint(batch, pos);
			if (!valueLen || valueLen.pos + valueLen.value > batch.length) break;
			pos = valueLen.pos;
			const value = batch.subarray(pos, pos + valueLen.value);
			pos += valueLen.value;
			entries.push({ key, value, sequence: Number(baseSeq) + index });
		} else if (tag === 0) {
			// 删除记录：不参与快照合并
		} else {
			break;
		}
	}
	return entries;
}

/** 解析 LevelDB `.log`（预写日志）：按 32KB 块拼装 FULL/FIRST/MIDDLE/LAST 记录。 */
function readLogEntries(file: Buffer): LevelDbEntry[] {
	const BLOCK_SIZE = 32 * 1024;
	const HEADER_SIZE = 7;
	const entries: LevelDbEntry[] = [];
	let fragments: Buffer[] = [];
	let pos = 0;
	const flush = () => {
		if (fragments.length === 0) return;
		const joined = Buffer.concat(fragments);
		fragments = [];
		try {
			entries.push(...readWriteBatchEntries(joined));
		} catch {
			// 半写/损坏的 WriteBatch：忽略
		}
	};
	while (pos + HEADER_SIZE <= file.length) {
		const blockOffset = pos % BLOCK_SIZE;
		if (blockOffset + HEADER_SIZE > BLOCK_SIZE) {
			pos += BLOCK_SIZE - blockOffset;
			continue;
		}
		const length = file.readUInt16LE(pos + 4);
		const recordType = file[pos + 6];
		if (blockOffset + HEADER_SIZE + length > BLOCK_SIZE) {
			pos += BLOCK_SIZE - blockOffset;
			fragments = [];
			continue;
		}
		const dataStart = pos + HEADER_SIZE;
		const dataEnd = dataStart + length;
		if (dataEnd > file.length) break;
		const data = file.subarray(dataStart, dataEnd);
		pos = dataEnd;
		if (recordType === 1) {
			flush();
			fragments = [data];
			flush();
		} else if (recordType === 2) {
			flush();
			fragments = [data];
		} else if (recordType === 3) {
			fragments.push(data);
		} else if (recordType === 4) {
			fragments.push(data);
			flush();
		} else if (recordType === 0) {
			flush();
		}
	}
	return entries;
}

/** 扫目录下全部 LevelDB 的 `.ldb` / `.sst` / `.log`，单文件坏掉不影响其余文件。 */
export async function readLevelDbDirectory(dirPath: string): Promise<LevelDbEntry[]> {
	let names: string[];
	try {
		names = await readdir(dirPath);
	} catch {
		return [];
	}
	names.sort();
	const entries: LevelDbEntry[] = [];
	for (const name of names) {
		const lower = name.toLowerCase();
		if (!lower.endsWith(".ldb") && !lower.endsWith(".sst") && !lower.endsWith(".log")) continue;
		let file: Buffer;
		try {
			file = await readFile(join(dirPath, name));
		} catch {
			continue;
		}
		try {
			if (lower.endsWith(".log")) entries.push(...readLogEntries(file));
			else entries.push(...readTableEntries(file));
		} catch {
			// 单文件损坏跳过
		}
	}
	return entries;
}
