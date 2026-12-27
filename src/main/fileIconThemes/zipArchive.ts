/**
 * 极简、安全的 ZIP 内存读取器（仅供图标主题 .vsix / .zip 导入使用）。
 *
 * - 只用 Node 内置 node:zlib，不引入第三方依赖；
 * - 完全在内存中返回条目数组，绝不按归档内文件名直接落盘（杜绝 Zip Slip）；
 * - 双层防 zip bomb：先按中央目录声明大小做预算检查，解压时再带 maxOutputLength 硬顶；
 * - 路径清洗：反斜杠归一为正斜杠，拒绝盘符/绝对路径/`..`/空段/NUL，跳过目录、`__MACOSX`、`node_modules`，
 *   只保留 `.json` / `.svg` / `.png` 三类白名单文件。
 */
import { inflateRawSync } from "node:zlib";

export const ZIP_IMPORT_LIMITS = {
	maxArchiveBytes: 32 * 1024 * 1024,
	/** 中央目录原始条目上限（多风味包常含数千图标 + 目录项）；真正解压收集的文件另有更严上限。 */
	maxEntries: 20000,
	/** 实际收集的 .json/.svg/.png 文件数上限。 */
	maxCollectedFiles: 8000,
	maxFileBytes: 4 * 1024 * 1024,
	maxTotalBytes: 32 * 1024 * 1024,
} as const;

export interface ZipEntryData {
	/** 已清洗的正斜杠相对路径（保证不以 / 开头、不含 .. 段）。 */
	path: string;
	data: Buffer;
}

export type ZipReadResult = { ok: true; entries: ZipEntryData[] } | { ok: false; errorCode: "invalid-zip" | "archive-too-large" | "package-too-large" };

const EOCD_SIG = 0x06054b50;
const CDFH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

/** 清洗归档内路径；返回 null 表示该条目应跳过（目录/元数据/危险路径/非图标资源）。 */
export function sanitizeArchiveEntryPath(rawName: string, extraExts: readonly string[] = []): string | null {
	if (!rawName || rawName.includes("\0")) return null;
	const unix = rawName.replace(/\\/g, "/");
	if (unix.startsWith("/") || /^[a-zA-Z]:/.test(unix)) return null;
	if (unix.startsWith("__MACOSX/")) return null;
	const parts = unix.split("/");
	const clean: string[] = [];
	for (const part of parts) {
		if (part === "" || part === ".") continue;
		if (part === "..") return null; // 含上跳段的条目直接丢弃，不做拼接抵消
		clean.push(part);
	}
	if (clean.length === 0) return null;
	const normalized = clean.join("/");
	const lower = normalized.toLowerCase();
	if (lower.startsWith("__macosx/") || lower.includes("/node_modules/") || lower.startsWith("node_modules/")) return null;
	const last = clean[clean.length - 1];
	// 目录条目（以 / 结尾或最后一段不含点扩展名且由外部属性标记目录）之外按扩展名白名单过滤
	if (unix.endsWith("/")) return null;
	const dot = last.lastIndexOf(".");
	if (dot < 0) return null;
	const ext = last.slice(dot).toLowerCase();
	if (ext !== ".json" && ext !== ".svg" && ext !== ".png" && !extraExts.includes(ext)) return null;
	return normalized;
}

export function readZipInMemory(buffer: Buffer, limits = ZIP_IMPORT_LIMITS, extraExts: readonly string[] = []): ZipReadResult {
	if (buffer.length > limits.maxArchiveBytes) return { ok: false, errorCode: "archive-too-large" };
	if (buffer.length < 22) return { ok: false, errorCode: "invalid-zip" };

	const scanFloor = Math.max(0, buffer.length - 22 - 65535);
	let eocd = -1;
	for (let i = buffer.length - 22; i >= scanFloor; i--) {
		if (buffer.readUInt32LE(i) === EOCD_SIG) {
			const commentLen = buffer.readUInt16LE(i + 20);
			if (i + 22 + commentLen === buffer.length) {
				eocd = i;
				break;
			}
		}
	}
	if (eocd < 0) return { ok: false, errorCode: "invalid-zip" };

	const diskNumber = buffer.readUInt16LE(eocd + 4);
	const cdDisk = buffer.readUInt16LE(eocd + 6);
	if (diskNumber !== 0 || cdDisk !== 0) return { ok: false, errorCode: "invalid-zip" };

	const count = buffer.readUInt16LE(eocd + 10);
	const cdSize = buffer.readUInt32LE(eocd + 12);
	const cdOffset = buffer.readUInt32LE(eocd + 16);
	if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return { ok: false, errorCode: "invalid-zip" };
	if (count === 0) return { ok: true, entries: [] };
	if (count > limits.maxEntries) return { ok: false, errorCode: "package-too-large" };
	let collectedCount = 0;
	if (cdOffset + cdSize > buffer.length || cdOffset + cdSize > eocd) return { ok: false, errorCode: "invalid-zip" };

	const out: ZipEntryData[] = [];
	let totalUncompressed = 0;
	let pos = cdOffset;

	for (let n = 0; n < count; n++) {
		if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== CDFH_SIG) return { ok: false, errorCode: "invalid-zip" };
		const flags = buffer.readUInt16LE(pos + 8);
		const method = buffer.readUInt16LE(pos + 10);
		const compressedSize = buffer.readUInt32LE(pos + 20);
		const uncompressedSize = buffer.readUInt32LE(pos + 24);
		const nameLen = buffer.readUInt16LE(pos + 28);
		const extraLen = buffer.readUInt16LE(pos + 30);
		const commentLen = buffer.readUInt16LE(pos + 32);
		const localOffset = buffer.readUInt32LE(pos + 42);
		const nextPos = pos + 46 + nameLen + extraLen + commentLen;
		if (nextPos > buffer.length) return { ok: false, errorCode: "invalid-zip" };

		const rawName = buffer.toString("utf8", pos + 46, pos + 46 + nameLen);
		pos = nextPos;

		// 加密归档或 ZIP64 超大尺寸不支持；直接判非法包而非冒险读取
		if ((flags & 0x1) !== 0 || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
			return { ok: false, errorCode: "invalid-zip" };
		}

		const safePath = sanitizeArchiveEntryPath(rawName, extraExts);
		if (!safePath) continue; // 目录/危险路径/非白名单扩展名一律忽略
		collectedCount++;
		if (collectedCount > limits.maxCollectedFiles) return { ok: false, errorCode: "package-too-large" };

		if (uncompressedSize > limits.maxFileBytes) return { ok: false, errorCode: "package-too-large" };
		totalUncompressed += uncompressedSize;
		if (totalUncompressed > limits.maxTotalBytes) return { ok: false, errorCode: "package-too-large" };

		if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LFH_SIG) return { ok: false, errorCode: "invalid-zip" };
		const localNameLen = buffer.readUInt16LE(localOffset + 26);
		const localExtraLen = buffer.readUInt16LE(localOffset + 28);
		const dataStart = localOffset + 30 + localNameLen + localExtraLen;
		if (dataStart + compressedSize > buffer.length) return { ok: false, errorCode: "invalid-zip" };

		const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
		try {
			if (method === 0) {
				if (compressed.length !== uncompressedSize) return { ok: false, errorCode: "invalid-zip" };
				out.push({ path: safePath, data: Buffer.from(compressed) });
			} else if (method === 8) {
				const data = inflateRawSync(compressed, { maxOutputLength: limits.maxFileBytes });
				if (data.length !== uncompressedSize) return { ok: false, errorCode: "invalid-zip" };
				out.push({ path: safePath, data });
			} else {
				return { ok: false, errorCode: "invalid-zip" };
			}
		} catch {
			// 包含 maxOutputLength 触发的 ERR_BUFFER_TOO_LARGE
			return { ok: false, errorCode: "package-too-large" };
		}
	}

	return { ok: true, entries: out };
}
