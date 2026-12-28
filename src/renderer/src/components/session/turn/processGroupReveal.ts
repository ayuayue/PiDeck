/**
 * 过程组展开后把组底露进外层时间线视口（只算浏览历史时的最小滚动量）。
 *
 * 过程组组体是限高窗（`min(640px,60vh)`），点开后长高但不会无限撑开：
 * - 读者原本在跟底：外层 `stick-to-bottom` 引擎继续贴底，不需要这里滚动；
 * - 读者在回看历史（已解锁）：只把组底边滚进视口底边（留出呼吸间距），
 *   不重新锁底，也不改动组头以上的阅读位置。
 *
 * 纯函数便于单测：输入均为视口坐标系像素。
 */

/** 组底与时间线视口底边保留的呼吸间距（落在 4px 网格上）。 */
export const PROCESS_GROUP_REVEAL_INSET_PX = 8;

/** 展开过渡（280ms）结束后等待虚拟器测量 / 布局落定的校正窗口；用户输入会提前取消。 */
export const PROCESS_GROUP_REVEAL_SETTLE_MS = 1000;

export type GroupBottomRevealInput = {
	/** 组根节点底边（视口坐标，来自 getBoundingClientRect().bottom）。 */
	groupBottomPx: number;
	/** 外层滚动视口底边（视口坐标）。 */
	viewportBottomPx: number;
	scrollTop: number;
	maxScrollTop: number;
	insetPx?: number;
};

/**
 * 计算把组底露进视口所需的最小 `scrollTop`；已在视口内或没有向下余量时返回 null。
 * 只向下滚（不改组头以上的位置），且不超过 `maxScrollTop`。
 */
export function revealScrollTopForGroupBottom(input: GroupBottomRevealInput): number | null {
	const { groupBottomPx, viewportBottomPx, scrollTop, maxScrollTop } = input;
	if (![groupBottomPx, viewportBottomPx, scrollTop, maxScrollTop].every(Number.isFinite)) return null;
	const inset = input.insetPx ?? PROCESS_GROUP_REVEAL_INSET_PX;
	const overflow = groupBottomPx - (viewportBottomPx - inset);
	if (overflow <= 0.5) return null;
	const target = Math.min(Math.max(0, maxScrollTop), scrollTop + overflow);
	if (!Number.isFinite(target) || target <= scrollTop + 0.5) return null;
	return target;
}
