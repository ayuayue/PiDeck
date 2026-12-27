import { useEffect } from "react";
import type { createStore } from "jotai";
import { reclaimIdleSessionStateAtom, SESSION_IDLE_RECLAIM_INTERVAL_MS } from "../atoms";
import { sweepExpiredTokenCache } from "../components/agents/agentCodeTokenCache";
import { sweepExpiredStreamdownCodeCache } from "../components/session/markdown/streamdownCodeCacheSweep";
import { sweepExpiredProcessFactsCache } from "./session/sessionProcessFactsCache";
import { getVisibleSessionIds } from "../utils/sessionVisibility";

/**
 * 定时空闲回收：每 5 分钟把 30 分钟没有新写入、且没有活跃信号的会话消息缓存按
 * 已关闭条目回收（判据与保护集见 `atoms/session-idle-reclaim.ts`）。
 * 同一节拍顺带 sweep 三个惰性 TTL 缓存（agent 高亮 token / Streamdown 代码高亮 / 轨迹事实），
 * 避免长期无人 get/put 时把过期条目一直留在堆上；只删过期项，不整体清空、不新增 timer。
 *
 * 只在渲染进程存活期间跑，切到后台被节流也只是延后扫描；不依赖窗口可见性——
 * 隐藏时回收反而不会造成任何可见闪动。卸载即清定时器（HMR / 退出）。
 */
export function useIdleSessionReclaim(store: ReturnType<typeof createStore>) {
	useEffect(() => {
		if (!store) return;
		const reclaim = () => {
			store.set(reclaimIdleSessionStateAtom, { visibleSessionIds: getVisibleSessionIds() });
			sweepExpiredTokenCache();
			sweepExpiredStreamdownCodeCache();
			sweepExpiredProcessFactsCache();
		};
		reclaim();
		const timer = window.setInterval(reclaim, SESSION_IDLE_RECLAIM_INTERVAL_MS);
		return () => window.clearInterval(timer);
	}, [store]);
}
