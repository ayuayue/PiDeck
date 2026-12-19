/**
 * 打字机内容变更分类（从 useSmoothStream 抽出，pi / DSH 同一套）。
 *
 * 主进程偶发把 partial 全文发成比本地累积更短的快照。若一律整段替换，
 * 已打出的字会瞬间缩回去。规则：
 * - 追加：正常入队
 * - 回退到 displayed 的前缀：钳到更短权威文本（真回退）
 * - 更短快照是 displayed 的后缀：忽略（partial 只带了最后一块）
 * - 完全无关：才整段替换
 */
export type SmoothStreamChange = { kind: "none" } | { kind: "append"; delta: string } | { kind: "rewind"; text: string } | { kind: "ignore" } | { kind: "replace"; text: string };

export function classifySmoothStreamChange(prevContent: string, displayed: string, nextContent: string): SmoothStreamChange {
	if (nextContent === prevContent) return { kind: "none" };
	if (nextContent.startsWith(prevContent)) {
		const delta = nextContent.slice(prevContent.length);
		return delta ? { kind: "append", delta } : { kind: "none" };
	}
	if (displayed.startsWith(nextContent)) {
		return { kind: "rewind", text: nextContent };
	}
	if (nextContent.length > 0 && nextContent.length < displayed.length && displayed.endsWith(nextContent)) {
		return { kind: "ignore" };
	}
	return { kind: "replace", text: nextContent };
}

/**
 * 把 grapheme 数组逐个推入队列。
 *
 * 为什么不用 `queue.push(...chars)`：spread 会把整个数组变成一次函数调用的实参，
 * 实参个数有引擎上限（V8 约十万个）。打字机的 delta 不受单条消息长度约束——
 * 「展开全文」把预览一次性换成 205KB 全文时，delta 能切出十几万 grapheme，
 * spread 直接 RangeError: Maximum call stack size exceeded（2026-10-27 事故）。
 */
export function pushGraphemes(queue: string[], chars: readonly string[]): void {
	for (let index = 0; index < chars.length; index += 1) queue.push(chars[index]);
}

/** 队列开始渐进加速的距离阈值（grapheme 数）：小块文本柔和吐字以展现淡入，长块积压时提速追赶。 */
export const SMOOTH_STREAM_CATCHUP_SOFT = 120;
/** 远距离强力追赶阈值（grapheme 数）：防止总结式思维链或高 TPS 爆发块长时间滞后。 */
export const SMOOTH_STREAM_CATCHUP_HARD = 400;

/**
 * 计算单帧应排空的字符步进量（纯函数，可单测）：
 * - 队列短（≤120 字）：按 `floor(queueLength / divisor)` 并受 `maxStep` 约束，保证淡入波浪柔和细腻；
 * - 队列中度积压（>120 字）：放宽上限至 `ceil(queueLength / 10)`，约 0.25~0.4s 平滑追近；
 * - 队列远距积压（>400 字）：进一步加速至 `ceil(queueLength / 6)`，迅速追平且仍保留多帧淡入过渡。
 */
export function computeSmoothStreamStep(queueLength: number, divisor: number, maxStep: number): number {
	if (queueLength <= 0) return 0;
	const safeDivisor = Math.max(1, divisor);
	let effectiveCap = Math.max(1, maxStep);
	if (queueLength > SMOOTH_STREAM_CATCHUP_HARD) {
		effectiveCap = Math.max(effectiveCap, Math.ceil(queueLength / 6));
	} else if (queueLength > SMOOTH_STREAM_CATCHUP_SOFT) {
		effectiveCap = Math.max(effectiveCap, Math.ceil(queueLength / 10));
	}
	return Math.min(queueLength, Math.min(Math.max(1, Math.floor(queueLength / safeDivisor)), effectiveCap));
}
