/**
 * sessionProcessFactsCache —— 轨迹抽屉的「事实预热」进程内缓存（独立模块便于单测）。
 *
 * 为什么有预算：预热缓存的作用只是让抽屉第一帧就带过程轨，但一条事实集里既有
 * 240 条事件的 detail（单条上限 12KB），也有系统提示词快照全文（装载链上的多份）。
 * 只按「8 个会话」限量时，最坏可常驻数十 MiB；事实随时可从会话文件重读，
 * 清掉只损失一次 IPC 往返，不损失正确性——天平应偏向内存。
 *
 * 策略：条目数 + 估算字节双预算，超出时按 LRU 淘汰；TTL 过期在 get/put 时惰性判断，
 * 另提供 sweepExpired 供既有空闲回收节拍主动清账（长期无人访问的条目否则会一直留引用）。
 * 不注册定时器；不触碰会话权威数据、调用方 state 或草稿。
 */
import type { SessionFactsCoverage, SessionProcessEvent } from "../../../../shared/types/trajectory";

export interface SessionProcessFactsCacheEntry {
	events: SessionProcessEvent[];
	coverage: SessionFactsCoverage;
}

/** 单个事件对象的固定开销估算（对象头、数字字段、数组槽位等）。 */
const EVENT_OVERHEAD_BYTES = 128;
/** 单份提示词快照的固定开销估算（kind/布尔标记/数组头等）。 */
const PROMPT_OVERHEAD_BYTES = 192;
/** 字符串数组每个元素的引用与头部开销估算。 */
const ARRAY_ITEM_OVERHEAD_BYTES = 8;
/** 单条缓存记录（Map 键、entry 对象、事件数组头）的固定开销估算。 */
const ENTRY_OVERHEAD_BYTES = 96;
/** 覆盖范围对象的固定开销估算。 */
const COVERAGE_OVERHEAD_BYTES = 48;

function textBytes(value: string | undefined): number {
	// UTF-16：每个字符按 2 字节保守计。
	return value ? value.length * 2 : 0;
}

function stringListBytes(values: string[] | undefined): number {
	if (!values) return 0;
	let bytes = 0;
	for (const value of values) bytes += ARRAY_ITEM_OVERHEAD_BYTES + textBytes(value);
	return bytes;
}

/**
 * 估算单条过程事件占用的字节数。
 * 这是预算用的估算值，不是对 V8 实际堆占用的测量（V8 保留空间/指针压缩不计）。
 */
export function estimateProcessEventBytes(event: SessionProcessEvent): number {
	let bytes = EVENT_OVERHEAD_BYTES;
	bytes += textBytes(event.id);
	bytes += textBytes(event.summary);
	bytes += textBytes(event.detail);
	bytes += textBytes(event.cwd);
	bytes += textBytes(event.parentSession);
	bytes += textBytes(event.provider);
	bytes += textBytes(event.modelId);
	bytes += textBytes(event.thinkingLevel);
	bytes += textBytes(event.customType);
	bytes += textBytes(event.usageKind);
	const prompt = event.prompt;
	if (prompt) {
		bytes += PROMPT_OVERHEAD_BYTES + textBytes(prompt.text);
		bytes += stringListBytes(prompt.tools);
		bytes += stringListBytes(prompt.toolsAdded);
		bytes += stringListBytes(prompt.toolsRemoved);
		bytes += stringListBytes(prompt.sectionsAdded);
		bytes += stringListBytes(prompt.sectionsUpdated);
		bytes += stringListBytes(prompt.sectionsRemoved);
	}
	return bytes;
}

/** 估算一份事实集（事件 + 覆盖范围）占用的字节数；只读，不修改入参。 */
export function estimateProcessFactsBytes(events: readonly SessionProcessEvent[], coverage: SessionFactsCoverage): number {
	let bytes = ENTRY_OVERHEAD_BYTES + COVERAGE_OVERHEAD_BYTES + textBytes(coverage.reason);
	for (const event of events) bytes += estimateProcessEventBytes(event);
	return bytes;
}

/** 缓存条目上限：与改造前的「最多 8 个会话」一致。 */
export const MAX_SESSION_FACTS_CACHE_ENTRIES = 8;
/**
 * 缓存估算字节预算（4 MiB）。主进程单次事实回传上限 2 MiB，即最多驻留约两份重型事实，
 * 轻量会话可留十几份——既不空转预热，也不让 8 份最坏事实长期占住渲染进程堆。
 */
export const MAX_SESSION_FACTS_CACHE_BYTES = 4 * 1024 * 1024;
/** 条目存活时间，从写入时算；不因读取而续期（读只更新 LRU 位置）。 */
export const SESSION_FACTS_CACHE_TTL_MS = 10 * 60 * 1000;

export interface SessionProcessFactsCacheOptions {
	maxEntries: number;
	maxBytes: number;
	/** <= 0 表示不按时间过期。 */
	ttlMs: number;
	/** 可注入时钟，便于测试；默认 Date.now。 */
	now?: () => number;
}

export interface SessionProcessFactsCache {
	/** 命中即按 LRU 提位；过期条目惰性删除并返回 undefined。 */
	get(sessionId: string): SessionProcessFactsCacheEntry | undefined;
	/** 写入并覆盖同 key；返回是否真的入缓存（单条超预算时不入）。 */
	put(sessionId: string, events: SessionProcessEvent[], coverage: SessionFactsCoverage): boolean;
	size(): number;
	bytes(): number;
	/** 删除已过期条目并返回删除数量；不续期、不动未过期条目。 */
	sweepExpired(at?: number): number;
	clear(): void;
}

interface StoredEntry {
	entry: SessionProcessFactsCacheEntry;
	bytes: number;
	storedAt: number;
}

/** 创建独立的缓存实例；策略是纯内存 + 注入时钟，不注册定时器。 */
export function createSessionProcessFactsCache(options: SessionProcessFactsCacheOptions): SessionProcessFactsCache {
	const { maxEntries, maxBytes, ttlMs, now = Date.now } = options;
	const entries = new Map<string, StoredEntry>();
	let totalBytes = 0;

	function remove(sessionId: string): void {
		const stored = entries.get(sessionId);
		if (!stored) return;
		entries.delete(sessionId);
		totalBytes -= stored.bytes;
	}

	function isExpired(stored: StoredEntry, at: number): boolean {
		return ttlMs > 0 && at - stored.storedAt >= ttlMs;
	}

	function trim(): void {
		while (entries.size > maxEntries || totalBytes > maxBytes) {
			const oldestKey = entries.keys().next().value;
			if (oldestKey === undefined) return;
			remove(oldestKey);
		}
	}

	return {
		get(sessionId) {
			const stored = entries.get(sessionId);
			if (!stored) return undefined;
			if (isExpired(stored, now())) {
				remove(sessionId);
				return undefined;
			}
			// LRU：命中后移到 Map 尾部（最近使用）。
			entries.delete(sessionId);
			entries.set(sessionId, stored);
			return stored.entry;
		},
		put(sessionId, events, coverage) {
			// 同 key 先撤旧账：新事实可能比旧的大也可能小，不能两份叠加。
			remove(sessionId);
			const at = now();
			for (const [existingKey, stored] of entries) {
				if (isExpired(stored, at)) remove(existingKey);
			}
			if (maxEntries <= 0 || maxBytes <= 0) return false;
			const bytes = estimateProcessFactsBytes(events, coverage);
			// 单份超过总预算：不入缓存，避免为一份巨型事实清空整个预热缓存。
			if (bytes > maxBytes) return false;
			entries.set(sessionId, { entry: { events, coverage }, bytes, storedAt: at });
			totalBytes += bytes;
			trim();
			return entries.has(sessionId);
		},
		size: () => entries.size,
		bytes: () => totalBytes,
		sweepExpired(at = now()) {
			let removed = 0;
			for (const [sessionId, stored] of entries) {
				if (!isExpired(stored, at)) continue;
				remove(sessionId);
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

const sessionProcessFactsCache = createSessionProcessFactsCache({
	maxEntries: MAX_SESSION_FACTS_CACHE_ENTRIES,
	maxBytes: MAX_SESSION_FACTS_CACHE_BYTES,
	ttlMs: SESSION_FACTS_CACHE_TTL_MS,
});

/** 读取预热事实：未命中/已过期返回 undefined（调用方照常发 IPC 刷新）。 */
export function getCachedProcessFacts(sessionId: string): SessionProcessFactsCacheEntry | undefined {
	return sessionProcessFactsCache.get(sessionId);
}

/** 写入预热事实（成功结果才写）：超出预算时按 LRU 淘汰，不整体清空。 */
export function rememberProcessFacts(sessionId: string, events: SessionProcessEvent[], coverage: SessionFactsCoverage): void {
	sessionProcessFactsCache.put(sessionId, events, coverage);
}

/** 当前缓存条目数（诊断用，不参与业务判断）。 */
export function processFactsCacheSize(): number {
	return sessionProcessFactsCache.size();
}

/** 当前缓存估算字节数（诊断用，不是实际 PSS/堆占用）。 */
export function processFactsCacheBytes(): number {
	return sessionProcessFactsCache.bytes();
}

/**
 * 主动清掉已过期条目；由既有空闲回收节拍调用，不注册额外定时器。
 * 返回释放的条目数（诊断用）。
 */
export function sweepExpiredProcessFactsCache(at?: number): number {
	return sessionProcessFactsCache.sweepExpired(at);
}

/** 清空预热缓存；抽屉下次打开会重新读一次。不涉及会话数据与草稿。 */
export function clearProcessFactsCache(): void {
	sessionProcessFactsCache.clear();
}
