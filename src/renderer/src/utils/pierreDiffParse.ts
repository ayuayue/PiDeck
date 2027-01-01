/**
 * diff 解析公共入口（主线程小文件同步路径与解析 worker 共用）。
 * 两侧内容带稳定 cacheKey（含文件名，避免不同语言/文件同内容误共享高亮缓存），
 * 并显式走 WASM 版 `@pierre/patches`（库默认是 jsdiff，大改文件慢一两个数量级）。
 */
import { parseDiffFromFile, type FileDiffMetadata, type ParseDiffOptions } from "@pierre/diffs";

/** 轻量内容指纹（双 32 位 FNV 混合）：只用于缓存键，不承担安全或去重判定。 */
export function contentFingerprint(text: string): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b9;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
		h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
	}
	return `${text.length.toString(36)}.${h1.toString(36)}.${h2.toString(36)}`;
}

export function parseDiffWithCacheKeys(fileName: string, oldContent: string, newContent: string, parseOptions: ParseDiffOptions): FileDiffMetadata {
	return parseDiffFromFile({ name: fileName, contents: oldContent, cacheKey: `old:${fileName}:${contentFingerprint(oldContent)}` }, { name: fileName, contents: newContent, cacheKey: `new:${fileName}:${contentFingerprint(newContent)}` }, parseOptions);
}
