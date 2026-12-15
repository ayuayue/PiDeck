/**
 * 空闲会话的渲染端回收（2026-12 长跑内存轮）。
 *
 * 已有机制各管一段：写入路径按 LRU 8 条 + 已关闭条目 64MB 字节预算淘汰；
 * `useStoppedSessionCacheTrim` 在 detach / 切走 / 关 Tab 时立刻裁剪。缺口是**时间**：
 * 一个运行中被关掉 Tab 的会话（agent 没停）永远不在 stopped 集里，8 条缓存名额
 * 只要不被新写入挤出就永久驻留——长跑几天后仍是满额消息。
 *
 * 本模块补「久未写入」这一维：每 5 分钟扫一次，30 分钟没有新写入、且没有活跃信号的
 * 会话按已关闭条目回收。活跃信号 = 当前聚焦、打开中的 Tab、仍有 agent 绑定
 * （后台在跑/等待的会话）——这些一律不动。
 *
 * 可恢复性：消息以磁盘/远端会话文件为权威，切回走与 LRU 淘汰完全相同的尾部窗口
 * 重读路径；草稿在 composer 域独立存放，不随缓存回收。DSH 已作答回显只在
 * detach 前有效（注入判据要求 runtime 代与 agentId 匹配），会话空闲到可回收时
 * 已不可能再渲染，顺手清掉整段回答文本。
 */
import { atom } from "jotai";
import { clearAskEchoForSessionAtom } from "./ask-echo-atoms";
import { releaseSessionOutlineProjection } from "./outlineProjectionCache";
import { sessionRuntimeByIdAtom } from "./session-atoms";
import { SESSION_IDLE_EVICTION_MS, selectIdleCacheEntryIds } from "./session-cache-policy";
import { currentSessionIdAtom, sessionMessageLruAtom, sessionMessagesCacheAtom, sessionTabIdsAtom } from "./session-state-atoms";
import { isLiveRuntimeStatus } from "../utils/sessionCommands";

/**
 * 回收一轮空闲会话，返回实际淘汰的缓存条目数（0 = 没有变化，调用方据此跳过日志/断言）。
 * `now` 可注入，便于测试固定时钟；生产由 hook 传 Date.now()。
 */
export const reclaimIdleSessionStateAtom = atom(null, (get, set, options?: { now?: number; idleMs?: number }) => {
	const cache = get(sessionMessagesCacheAtom);
	const entries = Object.entries(cache).map(([id, entry]) => ({ id, updatedAt: entry.updatedAt }));
	if (entries.length === 0) return 0;

	const protectedIds = new Set<string>();
	const focusedSessionId = get(currentSessionIdAtom);
	if (focusedSessionId) protectedIds.add(focusedSessionId);
	for (const sessionId of get(sessionTabIdsAtom)) protectedIds.add(sessionId);
	// agentId 存在 = 运行时仍绑定；starting / idle / running 即使暂时没有 agentId
	// 也算活跃（后台在跑或即将接活），清掉缓存只会让后台写入与回收互相拉扯。
	for (const [sessionId, runtime] of Object.entries(get(sessionRuntimeByIdAtom))) {
		if (runtime.agentId || isLiveRuntimeStatus(runtime.status)) protectedIds.add(sessionId);
	}

	const evicted = selectIdleCacheEntryIds({
		entries,
		protectedIds,
		idleMs: options?.idleMs ?? SESSION_IDLE_EVICTION_MS,
		now: options?.now ?? Date.now(),
	});
	if (evicted.length === 0) return 0;

	const evictedSet = new Set(evicted);
	const nextCache = { ...cache };
	for (const sessionId of evicted) {
		delete nextCache[sessionId];
		releaseSessionOutlineProjection(sessionId);
		set(clearAskEchoForSessionAtom, sessionId);
	}
	set(sessionMessagesCacheAtom, nextCache);
	set(
		sessionMessageLruAtom,
		get(sessionMessageLruAtom).filter((id) => !evictedSet.has(id)),
	);
	return evicted.length;
});
