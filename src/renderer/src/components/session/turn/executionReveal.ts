/**
 * 外层「执行过程」大折叠展开时的落点策略与首次展开补高度动画。
 *
 * 行为边界（与现有产品契约对齐）：
 * - 读者在跟底（controller 真在跟随）且属于**正在跑的最新轮**：保留跟底，不主动解锁；
 *   高度由 CSS keyframes（首次挂载被 Radix 压制时补 WAAPI）平滑撑开，跟底引擎每帧贴底 ——
 *   展开块底边与最新状态行始终在视口里，后续新步骤继续跟随，不闪回底按钮。
 * - 读者在跟底但展开的是已完成轮：只有「展开块 + 块下方内容」整块能放进视口时才保留跟底；
 *   放不下就按旧的阅读语义：解锁跟底、视口停在原地、只把高度平滑撑开（不把摘要/最终回答滚走）。
 * - 读者不在跟底（回看历史/已上滚）或虚拟区行：沿用旧语义 —— 解锁并停在原地，只平滑撑开高度。
 *   虚拟区行高度仍由 timeline.css 压成瞬时落定，不逐帧改行高扰动虚拟器实测。
 * - reduced-motion（系统偏好或应用内 :root[data-motion="reduced"]）：不播任何高度/滚动动画。
 */

/** 展开块连同块下方内容要整块看清时，给视口底边留的余量（底部居中的回底按钮 32px + 贴底 6px + 呼吸）。 */
export const EXECUTION_REVEAL_FIT_INSET_PX = 48;
/** 首次挂载补高度动画的时长（与 CSS 展开 token 的 360ms 一致）。 */
export const EXECUTION_REVEAL_HEIGHT_MS = 360;
/** 与 CSS 展开缓动一致（tailwind.css 的 --animate-pideck-execution-expand）。 */
export const EXECUTION_REVEAL_EASING = "cubic-bezier(0.3, 0.85, 0.35, 1)";

export type KeepFollowingInput = {
	/** 点开前 controller 是否真的在跟底（引擎 isAtBottom 且 autoScroll 仍为 true）。 */
	following: boolean;
	/** 是否正在运行的最新轮（还没有最终回答）。 */
	liveLatest: boolean;
	/** 虚拟区行：高度/总高由虚拟器异步实测驱动，不在这里做几何预测。 */
	virtualRow: boolean;
	/** 展开后的完整高度（px）。 */
	blockHeightPx: number;
	/** 展开块底边以下的内容高度（px，含时间线底部内边距）。 */
	belowBlockPx: number;
	clientHeightPx: number;
	insetPx?: number;
};

/**
 * 展开时要不要保留跟底。
 * 只有跟底读者才可能保留；live 最新轮无条件保留（最新过程与状态行始终贴底、继续跟随）；
 * 已完成轮仅在展开后整块内容都能放进视口时保留，避免把正在读的最终回答推下屏。
 */
export function shouldKeepFollowingOnExpand(input: KeepFollowingInput): boolean {
	if (!input.following) return false;
	if (input.virtualRow) return false;
	if (input.liveLatest) return true;
	if (!Number.isFinite(input.blockHeightPx) || !Number.isFinite(input.belowBlockPx) || !Number.isFinite(input.clientHeightPx)) return false;
	const inset = input.insetPx ?? EXECUTION_REVEAL_FIT_INSET_PX;
	const available = input.clientHeightPx - inset;
	if (available <= 0) return false;
	return Math.max(0, input.blockHeightPx) + Math.max(0, input.belowBlockPx) <= available;
}

function prefersReducedMotion(): boolean {
	// 应用内「减弱动效」设置（:root[data-motion="reduced"]）与系统 prefers-reduced-motion 都要认：
	// CSS 全局降级会把动画压到 0.001ms，但本模块自己还驱动 WAAPI 高度，漏读它就会照常播。
	if (typeof document !== "undefined" && document.documentElement?.dataset?.motion === "reduced") return true;
	return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 虚拟区的行由 absolute 定位 + 实测高度驱动；它们的展开高度被 CSS 压成瞬时，不做逐帧动画。 */
function isVirtualRow(block: HTMLElement): boolean {
	return typeof block.closest === "function" && block.closest("[data-virtual-run-id]") !== null;
}

/** 块上是否已有跑着的动画（Radix 展开 keyframes 正常播放时就是它）。 */
function hasRunningAnimation(block: HTMLElement): boolean {
	if (typeof block.getAnimations !== "function") return false;
	return block.getAnimations().some((animation) => animation.playState === "running");
}

/**
 * Radix 对「首次挂载即 open」的内容会压制展开 keyframes（isMountAnimationPreventedRef），
 * 首次展开用 Web Animations 补一段同曲线的高度增长；二次展开由 CSS token 接管。
 */
function startHeightFallback(block: HTMLElement, durationMs: number): Animation | null {
	if (typeof block.animate !== "function") return null;
	const full = block.scrollHeight;
	if (!Number.isFinite(full) || full <= 0) return null;
	return block.animate(
		[
			{ height: "0px", opacity: 0, overflow: "hidden" },
			{ height: `${full}px`, opacity: 1, overflow: "hidden" },
		],
		{ duration: durationMs, easing: EXECUTION_REVEAL_EASING },
	);
}

export type ExecutionRevealOptions = {
	block: HTMLElement;
};

/** 启动展开高度动画（若有）；返回取消函数（关闭折叠、自动收起、卸载时调用）。 */
export function animateExecutionReveal(options: ExecutionRevealOptions): () => void {
	const { block } = options;
	// reduced-motion 与虚拟区行：不补任何动画（CSS 已把时长压到瞬时或 animation:none）。
	if (prefersReducedMotion() || isVirtualRow(block)) return () => {};
	// 已有 CSS keyframes 在播（二次展开）：交给样式，不叠加 WAAPI。
	if (hasRunningAnimation(block)) return () => {};
	const heightAnimation = startHeightFallback(block, EXECUTION_REVEAL_HEIGHT_MS);
	if (!heightAnimation) return () => {};
	let cancelled = false;
	return () => {
		if (cancelled) return;
		cancelled = true;
		heightAnimation.cancel();
	};
}
