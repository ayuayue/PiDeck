import type { VisibleTimelineRow } from "./useVisibleTimelineRows";

/**
 * 浏览历史时的视口钉行（纯函数，无 React/DOM）。
 *
 * 扩窗/翻页/Markdown 后排版会在上方长高。用「正在看的那一轮相对视口顶」
 * 的漂移补 scrollTop，而不是整页 scrollHeight 差——后者会把下方回复变高、
 * 组件后排版都算进「上方历史」，补多或补少都会跳。
 *
 * 人还在滚时不要调用补偿：只更新 expectedViewportTop（见 followBrowsePinAfterUserScroll），
 * 否则会把视口焊回扩窗前那一条，上滑失去跟手惯性。
 */

export const BROWSE_PIN_DRIFT_EPSILON_PX = 0.5;

export type BrowsePin = {
	messageId: string;
	/** 钉住的行顶边相对视口顶的偏移（可负：行顶在视口上方）。 */
	expectedViewportTop: number;
};

/**
 * 可见行里第一条「底部仍压着视口顶边」的轮根（bottom >= 1 才没被视口顶切掉）。
 *
 * computeCurrentAnchor 与 findBrowsePin 的快路径共用这一份判据：各抄一份时，
 * 「>= 1」或轮根条件一旦漂移，锚点与浏览钉会选中不同的行。
 */
export function pickVisibleRootRow(rows: readonly VisibleTimelineRow[]): VisibleTimelineRow | null {
	return rows.find((row) => row.bottom >= 1 && row.isRootRow) ?? null;
}

/** 行相对视口多走了多少：正值 = 行在屏幕上被推下去（上方长高）。 */
export function browsePinDrift(currentViewportTop: number, expectedViewportTop: number): number {
	return currentViewportTop - expectedViewportTop;
}

/** 把漂移加回 scrollTop，让钉住的行回到 expectedViewportTop。 */
export function browsePinScrollTop(scrollTop: number, currentViewportTop: number, expectedViewportTop: number): number {
	return scrollTop + browsePinDrift(currentViewportTop, expectedViewportTop);
}

/**
 * 大漂移是否该判为「过期钉」（用户已经自己滚过，那条旧偏移不再代表他在读哪一行）。
 *
 * 这道闸防的是：补页期间用户自己滚了一次，漂移被累计成两千多像素，下一次布局变化
 * 把它一次性一次性补回来 —— 实测 cur=186 时把 scrollTop 推到 2486（历史只插了 1648）。
 *
 * 但它必须能分清两种大漂移：
 * - 用户自己滚了 → 放弃旧偏移；
 * - 上方插入了内容（补页、扩窗、长 Markdown 换实测高度）→ 行是被动被推走的，必须补。
 *
 * 判据不能用容器高度：估值换实测、虚拟器回收都会让总高先增后减，而行的漂移是累积的。
 * 实测失败帧的基准高度 20251 比当前 20213 还大 38px，按「长高了吗」判就漏掉了 4302px
 * 的被动位移，把期望偏移改写成 -4302（跳转后被推走 44 轮）。
 *
 * 用「行在文档里的坐标」：docTop = 行相对视口顶 + scrollTop。
 * - 用户滚动只改 scrollTop，行的文档坐标不变；
 * - 上方插入新内容会把行的文档坐标整体推走，scrollTop 不变。
 * 所以文档坐标变了就是被动位移，必须补；没变而漂移很大才是用户自己滚过。
 */
export const BROWSE_PIN_DOC_SHIFT_EPSILON_PX = 8;

export function isStaleBrowsePin(input: {
	driftPx: number;
	/** 行在文档里的坐标这一帧移动了多少（null = 没有上一帧可比）。 */
	rowDocShiftPx: number | null;
	viewportHeight: number;
}): boolean {
	// 首帧没有上一帧可比（null）：钉刚建立，不存在「用户已经滚过」的历史，一律按被动位移补。
	// 这里若退回「只看漂移量」，一次大的被动位移就会在首帧把期望偏移改错，之后再也修不回来
	// —— 实测跳转落位后第一次补偿即被改写为 -4302，视口停在 44 轮之后。
	if (input.rowDocShiftPx === null) return false;
	if (Math.abs(input.rowDocShiftPx) > BROWSE_PIN_DOC_SHIFT_EPSILON_PX) return false;
	return Math.abs(input.driftPx) > 1.5 * input.viewportHeight;
}

export function shouldCompensateBrowsePin(input: { following: boolean; currentViewportTop: number | null; expectedViewportTop: number; epsilon?: number }): boolean {
	if (input.following) return false;
	if (input.currentViewportTop === null) return false;
	const epsilon = input.epsilon ?? BROWSE_PIN_DRIFT_EPSILON_PX;
	return Math.abs(input.currentViewportTop - input.expectedViewportTop) > epsilon;
}

/** 用户自己滚了：接受新的视口位置，不要把人焊回旧偏移。 */
export function followBrowsePinAfterUserScroll(pin: BrowsePin, currentViewportTop: number | null): BrowsePin {
	if (currentViewportTop === null) return pin;
	return { messageId: pin.messageId, expectedViewportTop: currentViewportTop };
}

/**
 * 钉行不在 DOM（虚拟区外的行不会被渲染）时的兜底补偿量。
 *
 * 原实现在这种情况下直接 return —— 该补的一次都不补，视口往下掉。但「查不到行」
 * 不能一概按高度差补：
 * - 只有扩窗在途才关心（其它原因导致的 null 是切会话/恢复中/行被折叠，不该碰 scrollTop）；
 * - delta 为正才补（负值是内容缩短，补了反而跳）；
 * - delta 超过半屏多半不是顶部插入，而是内容自身长高（Markdown 异步排版、图片解码、
 *   估算高度换成实测）—— 那些行在钉行的**下方**，补 scrollTop 会把视口推走。
 *   按行对齐天然没有这个问题，因为它对齐的是钉行自身的位置，不看总高。
 */
export function resolvePinnedRowFallback(input: {
	expanding: boolean;
	previousHeight: number;
	nextHeight: number;
	viewportHeight: number;
	/**
	 * 这一行曾经被测到过（挂载过、量过它的位置），只是这一刻被虚拟器回收出 DOM。
	 *
	 * 与「从来没量到过」要分开：后者可能是 context_edit 把它移出展示、永远挂不出来，
	 * 钉着它只会让视口跟着高度差乱挪。前者一定挂得回来，此刻缺的正是补偿。
	 *
	 * 跳转落位后的场景属于前者：落位那一刻行在视口顶（offset 0），随后流式与补页在
	 * 上方插入，虚拟器只挂视口上下各一行，把目标行回收掉 —— 实测 4302px 的位移，
	 * 因为「非扩窗」与「超过半屏」两条闸门都没人补，视口停在 44 轮之后。
	 */
	rowSeenBefore: boolean;
}): number | null {
	// 见过的行：不论是扩窗插入还是跳转后被上方插入推走，都要补，且不设半屏上限
	// （跳转落位后上方可能一次插入几十轮）。用户自己滚走的情况由调用方的
	// isStaleBrowsePin 按文档坐标挡住，不会走到这里被误补。
	const pinnedSeen = input.rowSeenBefore;
	if (!input.expanding && !pinnedSeen) return null;
	if (input.previousHeight <= 0) return null;
	const delta = input.nextHeight - input.previousHeight;
	if (delta <= 0) return null;
	if (!pinnedSeen && input.viewportHeight > 0 && delta > input.viewportHeight / 2) return null;
	return delta;
}
