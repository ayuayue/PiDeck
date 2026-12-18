/**
 * 折叠态单行流式预览的增量淡入与总结换段追踪器（SingleLinePreview 专用）。
 *
 * 与 MarkdownStream 的 streamFadePlugin 共用同一套视觉参数（300ms ease-out opacity 淡入、
 * 24ms 时间桶合并、超长自动折叠，终态零多余 span），专门补齐总结式思维链在折叠单行下
 * 「短句不溢出无横向滚动」「换段原地硬切」两类视觉断层：
 * - 同一行尾部追加：把新增字符按时间桶包成少量 `animated: true` 片段（按起始偏移钉稳定 key）；
 * - 换到新一行（新文本不以旧文本开头）：自增 `lineKey` 触发整行底部轻滑入淡入，该行首段直接
 *   由整行动画呈现（避免内外双层 opacity 叠加），随后继续追加的新字再走段级淡入；
 * - 结束态（running=false）：立刻清空状态，退回单段静态文本。
 */

export const INLINE_FADE_DURATION_MS = 300;
export const INLINE_FADE_BUCKET_MS = 24;
const INLINE_FADE_SETTLE_MARGIN_MS = 40;
const INLINE_FADE_MAX_BOUNDARIES = 48;

export interface InlineFadeSegment {
	key: string;
	text: string;
	animated: boolean;
}

export interface InlineFadeFrame {
	/** 非空换段计数器（>0 时随换段递增，驱动单行轻滑入过渡；0 表示静态不播换段动画）。 */
	lineKey: number;
	segments: InlineFadeSegment[];
}

type Boundary = {
	start: number;
	end: number;
	/** 首次显形时刻；-Infinity 表示已落定（直接合并入纯文本前缀）。 */
	at: number;
};

export interface InlineFadeTracker {
	update: (text: string, running: boolean) => InlineFadeFrame;
	reset: () => void;
}

function isBoundaryActive(boundary: Boundary, now: number): boolean {
	return boundary.at > Number.NEGATIVE_INFINITY && now - boundary.at < INLINE_FADE_DURATION_MS + INLINE_FADE_SETTLE_MARGIN_MS;
}

export function createInlineFadeTracker(options?: { now?: () => number }): InlineFadeTracker {
	const getNow = options?.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
	let wasRunning = false;
	let lineKey = 0;
	let lastText = "";
	let boundaries: Boundary[] = [];

	const reset = () => {
		wasRunning = false;
		lineKey = 0;
		lastText = "";
		boundaries = [];
	};

	const buildSegments = (text: string, now: number): InlineFadeSegment[] => {
		if (!text) return [];
		let settledEnd = 0;
		let firstActiveIndex = -1;
		for (let i = 0; i < boundaries.length; i += 1) {
			if (isBoundaryActive(boundaries[i], now)) {
				firstActiveIndex = i;
				break;
			}
			settledEnd = boundaries[i].end;
		}
		if (firstActiveIndex === -1) {
			boundaries = [{ start: 0, end: text.length, at: Number.NEGATIVE_INFINITY }];
			return [{ key: "settled", text, animated: false }];
		}

		if (firstActiveIndex > 0) {
			boundaries = [{ start: 0, end: settledEnd, at: Number.NEGATIVE_INFINITY }, ...boundaries.slice(firstActiveIndex)];
		} else if (boundaries.length > INLINE_FADE_MAX_BOUNDARIES) {
			const cut = boundaries.length - Math.floor(INLINE_FADE_MAX_BOUNDARIES / 2);
			const collapsedEnd = boundaries[cut - 1].end;
			boundaries = [{ start: 0, end: collapsedEnd, at: Number.NEGATIVE_INFINITY }, ...boundaries.slice(cut)];
		}

		const segments: InlineFadeSegment[] = [];
		for (const boundary of boundaries) {
			const slice = text.slice(boundary.start, boundary.end);
			if (!slice) continue;
			if (boundary.at === Number.NEGATIVE_INFINITY) {
				segments.push({ key: "settled", text: slice, animated: false });
			} else {
				segments.push({ key: `seg-${boundary.start}`, text: slice, animated: true });
			}
		}
		return segments;
	};

	return {
		update(text: string, running: boolean): InlineFadeFrame {
			if (!running) {
				if (wasRunning) reset();
				return {
					lineKey: 0,
					segments: text ? [{ key: "static", text, animated: false }] : [],
				};
			}

			const now = getNow();
			if (!wasRunning) {
				wasRunning = true;
				lastText = text;
				lineKey = text ? 1 : 0;
				// 首次进入流式：若已有短文本则给整段柔和淡入；随后追加的字符继续按时间桶淡入。
				boundaries = text ? [{ start: 0, end: text.length, at: now }] : [];
				return { lineKey, segments: buildSegments(text, now) };
			}

			if (text === lastText) {
				return { lineKey, segments: buildSegments(text, now) };
			}

			if (!text) {
				lastText = "";
				boundaries = [];
				return { lineKey, segments: [] };
			}

			if (lastText && text.startsWith(lastText)) {
				// 同一行尾部增量追加：按 24ms 时间桶合并相邻帧，避免逐字建 span。
				const tail = boundaries[boundaries.length - 1];
				if (tail && tail.at > Number.NEGATIVE_INFINITY && now - tail.at < INLINE_FADE_BUCKET_MS) {
					tail.end = text.length;
				} else {
					boundaries.push({ start: lastText.length, end: text.length, at: now });
				}
				lastText = text;
				return { lineKey, segments: buildSegments(text, now) };
			}

			if (!lastText) {
				// 空 → 首段文本：由段级淡入呈现。
				lastText = text;
				lineKey = Math.max(1, lineKey);
				boundaries = [{ start: 0, end: text.length, at: now }];
				return { lineKey, segments: buildSegments(text, now) };
			}

			// 换到新的一行（总结式思维链切段落/切标题）：自增 lineKey 播整行轻滑入，
			// 当前行已有文本直接置为已落定（避免内外叠两层 opacity），后续新追加字符再走段级淡入。
			lineKey += 1;
			lastText = text;
			boundaries = [{ start: 0, end: text.length, at: Number.NEGATIVE_INFINITY }];
			return { lineKey, segments: buildSegments(text, now) };
		},
		reset,
	};
}
