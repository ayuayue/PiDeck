import type { WebFrame } from "electron";

// Blink 的 size 包含仍在用的 liveSize。只在窗口持续隐藏且有一批冷资源时
// 清内存缓存，不清网络磁盘缓存、存储或登录态；每次隐藏最多成功清一次。
const MIN_COLD_BYTES = 8 * 1024 * 1024;
const CHECK_MS = 2 * 60_000;

export function watchIdleResourceCache(frame: Pick<WebFrame, "getResourceUsage" | "clearCache">, page: Document) {
	let timer: ReturnType<typeof setInterval> | undefined;
	function cancel() {
		if (timer !== undefined) clearInterval(timer);
		timer = undefined;
	}
	function check() {
		if (!page.hidden) return cancel();
		try {
			const usage = frame.getResourceUsage();
			const cold = Object.values(usage).reduce((sum, item) => sum + Math.max(0, item.size - item.liveSize), 0);
			if (cold < MIN_COLD_BYTES) return;
			frame.clearCache();
			cancel();
		} catch (error) {
			cancel();
			console.warn("[PiDeck preload] Idle resource cleanup unavailable", error);
		}
	}
	function update() {
		cancel();
		if (page.hidden) timer = setInterval(check, CHECK_MS);
	}
	page.addEventListener("visibilitychange", update);
	update();
	return () => {
		cancel();
		page.removeEventListener("visibilitychange", update);
	};
}
