/**
 * 时间线尾部工具：
 * - 给「发送当下的新增消息」计算入场动画的 fresh id 集合；
 * - 通用 scrollTop 缓动（最新轮自动收起后的定位使用，可被用户操作取消）。
 * 发送置顶（pin-to-top）清屏动画曾因与流式跟随冲突、偶发抖动而移除，不在此恢复。
 */

export type PinTurnMessage = {
	id: string;
	role: string;
};

/** 尾部新增消息 id（入场动画用）。历史首帧不闪；只有发送当下才给当前尾一条入场。 */
export function resolveFreshTailIds(messages: readonly PinTurnMessage[], previousTail: string | undefined, nextTail: string, pendingRequestId?: string): string[] {
	if (!previousTail) return pendingRequestId ? [nextTail] : [];
	if (nextTail === previousTail) return [];
	const baselineIndex = messages.findIndex((message) => message.id === previousTail);
	return baselineIndex < 0 ? [nextTail] : messages.slice(baselineIndex + 1).map((message) => message.id);
}

/** 按滚动距离估算时长：短距离干脆，长距离封顶，避免整页滚太久。 */
export function pinScrollDurationMs(distancePx: number): number {
	const distance = Math.abs(distancePx);
	return Math.round(Math.min(720, Math.max(320, 240 + distance * 0.28)));
}

/** ease-in-out cubic：起步与收尾速度连续，长距离不在首帧猛跳。 */
export function pinScrollEase(progress: number): number {
	const t = Math.min(1, Math.max(0, progress));
	return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
}
