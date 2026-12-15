/**
 * agentCodeTokenCache —— shiki 代码高亮结果的进程内缓存（独立模块便于单测）。
 *
 * 为什么有上限：一条高亮结果可达数十 KB，长会话中代码块不断累积，
 * 无限 Map 会让渲染进程 JS 堆只涨不缩。高亮是廉价可重算的，
 * 清缓存只损失一次重算，不损失正确性（内存换时间的天平在这里应偏向内存）。
 *
 * 策略：条目数 + 估算字节双预算，超出时按 LRU 淘汰；TTL 过期在 get/put 时惰性判断，
 * 另提供 sweepExpired 供既有空闲回收节拍主动清账（长期无人访问的条目否则会一直留引用）。
 * 模块不创建定时器，也不触碰磁盘缓存或调用方的草稿状态。
 */

export interface AgentCodeToken {
	content: string;
	offset: number;
	light?: string;
	dark?: string;
}

export type AgentCodeTokenLines = AgentCodeToken[][];

/** 单 token / 单行的固定开销估算（对象头、offset、颜色引用等）。 */
const TOKEN_OVERHEAD_BYTES = 40;
const LINE_OVERHEAD_BYTES = 16;

/**
 * 估算一组高亮 token 占用的字节数。
 * content 按 UTF-16 每字符 2 字节保守计算；light/dark 是主题里共享的字符串，不重复计。
 * 这是预算用的估算值，不是对 V8 实际堆占用的测量。
 */
export function estimateTokenLinesBytes(lines: AgentCodeTokenLines): number {
	let bytes = 0;
	for (const line of lines) {
		bytes += LINE_OVERHEAD_BYTES;
		for (const token of line) {
			bytes += TOKEN_OVERHEAD_BYTES + token.content.length * 2;
		}
	}
	return bytes;
}

/** 缓存条目上限。 */
export const MAX_TOKEN_CACHE_ENTRIES = 200;
/** 缓存估算字节预算（8 MiB）。 */
export const MAX_TOKEN_CACHE_BYTES = 8 * 1024 * 1024;
/** 条目存活时间，从写入时算；不因读取而续期。 */
export const TOKEN_CACHE_TTL_MS = 15 * 60 * 1000;

export interface AgentCodeTokenCacheOptions {
	maxEntries: number;
	maxBytes: number;
	/** <= 0 表示不按时间过期。 */
	ttlMs: number;
	/** 可注入时钟，便于测试；默认 Date.now。 */
	now?: () => number;
}

export interface AgentCodeTokenCache {
	get(key: string): AgentCodeTokenLines | undefined;
	put(key: string, lines: AgentCodeTokenLines): void;
	size(): number;
	bytes(): number;
	/** 删除已过期条目并返回删除数量；不续期、不动未过期条目。 */
	sweepExpired(at?: number): number;
	clear(): void;
}

interface CacheEntry {
	lines: AgentCodeTokenLines;
	bytes: number;
	storedAt: number;
}

/** 创建独立的缓存实例；策略是纯内存 + 注入时钟，不注册定时器。 */
export function createTokenCache(options: AgentCodeTokenCacheOptions): AgentCodeTokenCache {
	const { maxEntries, maxBytes, ttlMs, now = Date.now } = options;
	const entries = new Map<string, CacheEntry>();
	let totalBytes = 0;

	function remove(key: string): void {
		const entry = entries.get(key);
		if (!entry) return;
		entries.delete(key);
		totalBytes -= entry.bytes;
	}

	function isExpired(entry: CacheEntry, at: number): boolean {
		return ttlMs > 0 && at - entry.storedAt >= ttlMs;
	}

	function trim(): void {
		while (entries.size > maxEntries || totalBytes > maxBytes) {
			const oldestKey = entries.keys().next().value;
			if (oldestKey === undefined) return;
			remove(oldestKey);
		}
	}

	return {
		get(key) {
			const entry = entries.get(key);
			if (!entry) return undefined;
			if (isExpired(entry, now())) {
				remove(key);
				return undefined;
			}
			// LRU：命中后移到 Map 尾部（最近使用）。
			entries.delete(key);
			entries.set(key, entry);
			return entry.lines;
		},
		put(key, lines) {
			remove(key);
			const at = now();
			for (const [existingKey, entry] of entries) {
				if (isExpired(entry, at)) remove(existingKey);
			}
			if (maxEntries <= 0 || maxBytes <= 0) return;
			const bytes = estimateTokenLinesBytes(lines);
			// 单条超过总预算：不缓存，避免为一个巨型代码块清空整个缓存。
			if (bytes > maxBytes) return;
			entries.set(key, { lines, bytes, storedAt: at });
			totalBytes += bytes;
			trim();
		},
		size: () => entries.size,
		bytes: () => totalBytes,
		sweepExpired(at = now()) {
			let removed = 0;
			for (const [key, entry] of entries) {
				if (!isExpired(entry, at)) continue;
				remove(key);
				removed += 1;
			}
			return removed;
		},
		clear() {
			entries.clear();
			totalBytes = 0;
		},
	};
}

const tokenCache = createTokenCache({
	maxEntries: MAX_TOKEN_CACHE_ENTRIES,
	maxBytes: MAX_TOKEN_CACHE_BYTES,
	ttlMs: TOKEN_CACHE_TTL_MS,
});

/** 写入缓存；超出条目数/字节预算时按 LRU 淘汰，绝不整体清空。 */
export function cacheTokens(key: string, lines: AgentCodeTokenLines): void {
	tokenCache.put(key, lines);
}

/** 读取缓存；未命中或已过期返回 undefined（调用方走完整高亮流程）。 */
export function getCachedTokens(key: string): AgentCodeTokenLines | undefined {
	return tokenCache.get(key);
}

/** 当前缓存条目数（诊断用，不参与业务判断）。 */
export function tokenCacheSize(): number {
	return tokenCache.size();
}

/** 当前缓存估算字节数（诊断用，不是实际堆占用）。 */
export function tokenCacheBytes(): number {
	return tokenCache.bytes();
}

/**
 * 主动清掉已过期条目；由既有空闲回收节拍调用，不注册额外定时器。
 * 返回释放的条目数（诊断用）。
 */
export function sweepExpiredTokenCache(at?: number): number {
	return tokenCache.sweepExpired(at);
}

/** 清空进程内高亮缓存；下次使用会重新高亮。不涉及磁盘缓存或草稿。 */
export function clearTokenCache(): void {
	tokenCache.clear();
}
