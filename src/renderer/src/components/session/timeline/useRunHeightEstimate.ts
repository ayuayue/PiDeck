import { useCallback, useRef } from "react";
import { VIRTUAL_ESTIMATED_RUN_HEIGHT } from "./virtualTimelinePolicy";

/**
 * 未测量行的高度估值：取「已测高度的中位数」，按测量集大小缓存。
 *
 * 原来固定用 VIRTUAL_ESTIMATED_RUN_HEIGHT（900px）：真实轮次常在 1000px 以上，
 * 窗口里「已测 + 未测」混排时总高度先大后小，浏览器会把 scrollTop clamp 下来，
 * 用户看到的就是「往上一滑，滚动条位置被拽一下」。
 * e2e 实测（timeline-scroll-sweep，400 轮种子，120px 小步上滚）：
 * 总高 5000 → 4290，视口被拽 710px；换成中位数估值后降到 80px。
 *
 * 缓存键是「测量集大小」：只有新增测量时才重算一次中位数，滚动路径不付排序成本。
 */
export function useRunHeightEstimate(measured: ReadonlyMap<string, number> | { current: ReadonlyMap<string, number> }) {
	const resolveCache = () => ("current" in measured ? measured.current : measured);
	const estimateMedianRef = useRef(VIRTUAL_ESTIMATED_RUN_HEIGHT);
	const measuredSizeRef = useRef(-1);
	return useCallback(() => {
		const cache = resolveCache();
		if (cache.size === measuredSizeRef.current) return estimateMedianRef.current;
		measuredSizeRef.current = cache.size;
		if (cache.size === 0) {
			estimateMedianRef.current = VIRTUAL_ESTIMATED_RUN_HEIGHT;
			return estimateMedianRef.current;
		}
		const heights = Array.from(cache.values()).sort((left, right) => left - right);
		estimateMedianRef.current = heights[Math.floor(heights.length / 2)] ?? VIRTUAL_ESTIMATED_RUN_HEIGHT;
		return estimateMedianRef.current;
	}, []);
}
