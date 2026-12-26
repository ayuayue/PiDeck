/**
 * 启动期 Go sidecar 预热的延迟调度（纯逻辑，可被 node --test 直接加载）。
 *
 * 为什么延后：session-store 与 session-index 都是常驻 Go 进程，原先在 whenReady
 * 建立窗口之前就立即/5s 预热，和首屏加载抢 CPU，并且即使整轮不用搜索也常驻。
 * 延迟到窗口可用后的空窗再拉起，首次搜索仍由调用方按需 warmup 兜底；这里只
 * 负责「定时触发 + 失败收口」，不持有服务生命周期。
 */
import { setTimeout } from "node:timers";

/** whenReady 装配后延迟这么久再拉 session-store（避开启动 I/O 峰值）。 */
export const SESSION_STORE_WARMUP_DELAY_MS = 10_000;
/** session-index 首建可能要数秒，放到更靠后的空窗，避免与模型目录/扩展预热叠加。 */
export const SESSION_INDEX_WARMUP_DELAY_MS = 15_000;

export type SidecarWarmupScheduler = (run: () => void, delayMs: number) => unknown;

export type SidecarWarmupSource = "session-store" | "session-index";

export type DeferredSidecarWarmupOptions = {
	/** sessionStoreEnabled 每次触发时现读设置，兼容启动后改设置。 */
	sessionStoreEnabled: () => boolean;
	warmSessionStore: () => void;
	/** 到点时再解析 roots：项目表可能还在异步加载，不能启动时固化空表。 */
	loadIndexRoots: () => Promise<string[]>;
	warmSessionIndex: (roots: string[]) => void | Promise<void>;
	/** 测试注入；默认 unref 定时器，不拖长进程退出。 */
	schedule?: SidecarWarmupScheduler;
	storeDelayMs?: number;
	indexDelayMs?: number;
	onError?: (error: unknown, source: SidecarWarmupSource) => void;
};

const defaultSchedule: SidecarWarmupScheduler = (run, delayMs) => {
	const timer = setTimeout(run, delayMs);
	timer.unref?.();
	return timer;
};

/** 按错峰延迟触发两个 Go sidecar 预热；返回空操作，退出由各 service.dispose 负责。 */
export function scheduleDeferredSidecarWarmup(options: DeferredSidecarWarmupOptions): void {
	const schedule = options.schedule ?? defaultSchedule;
	const report = (error: unknown, source: SidecarWarmupSource) => {
		try {
			options.onError?.(error, source);
		} catch {}
	};
	schedule(() => {
		try {
			if (options.sessionStoreEnabled()) options.warmSessionStore();
		} catch (error) {
			report(error, "session-store");
		}
	}, options.storeDelayMs ?? SESSION_STORE_WARMUP_DELAY_MS);
	schedule(() => {
		void options
			.loadIndexRoots()
			.then((roots) => (roots.length > 0 ? options.warmSessionIndex(roots) : undefined))
			.catch((error) => report(error, "session-index"));
	}, options.indexDelayMs ?? SESSION_INDEX_WARMUP_DELAY_MS);
}
