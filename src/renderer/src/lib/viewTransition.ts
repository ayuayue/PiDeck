import { flushSync } from "react-dom";

export type ViewTransitionMode = "global" | "local";

/** 同一时刻只允许最后一次局部过渡持有根过渡标记，避免并发切换互相摘掉标记。 */
let activeTransitionToken = 0;

/**
 * 用原生 View Transitions 包住一次 React 状态更新。
 *
 * - `global`：整窗快照淡变（主题 / 配色切换由 appearanceTransition 负责，这里供其它整页级切换使用）。
 * - `local`：只过渡带 `view-transition-name` 的局部元素；根快照即时交换，避免整窗闪一下。
 *
 * 不满足条件（减弱动效、窗口不可见、浏览器不支持、同步抛错）时同步执行 update，
 * 调用方无需分支。`ready` / `finished` 的拒绝一律吞掉：Chromium 抢占过渡时会拒绝 ready，
 * 这只是动画降级，不能冒泡成全局未处理异常。
 */
export function runViewTransition(update: () => void, mode: ViewTransitionMode = "global"): void {
	const root = typeof document !== "undefined" ? document.documentElement : null;
	const reduced = typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true || root?.dataset.motion === "reduced");
	if (!root || reduced || document.visibilityState !== "visible" || typeof document.startViewTransition !== "function") {
		update();
		return;
	}

	const token = ++activeTransitionToken;
	if (mode === "local") root.dataset.vtLocal = "1";
	const cleanup = () => {
		if (token !== activeTransitionToken) return;
		delete root.dataset.vtLocal;
	};
	try {
		const transition = document.startViewTransition(() => {
			flushSync(update);
		});
		void transition.ready.catch(() => undefined);
		void transition.finished.then(cleanup, cleanup);
	} catch {
		cleanup();
		update();
	}
}
