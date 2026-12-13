/**
 * 流式出字淡入 rehype 插件（仅挂在 MarkdownStream 活跃尾部 tail 上）。
 *
 * 为什么不用 streamdown 内置 createAnimatePlugin：
 * 1. 内置 sep:"word" 按空白切词，中文等 CJK 无空格，整段会被当成 1 个 token，没有逐段淡入感；
 * 2. 内置 sep:"char" 给每个字套一个 <span>，500 字段落每帧都要 diff 500 个 DOM 节点，拖慢帧率；
 * 3. 本项目流式用 mode="static" + IncrementalMarkdownFrontier（prefix 冻结零重解析，只更新最后 1 块 tail），
 *    只需把「新露出的增量片段」按帧/时间桶包成极少量 <span data-sd-animate>，复现 streamdown/styles.css
 *    已加载的 sd-fadeIn 合成器动画（纯 opacity，零 layout/paint，不拖慢 TPS）。
 *
 * 关键不变量：
 * - 冻结 prefix 与 settled 正文完全不走本插件（0 个额外 span）；
 * - pre / code / svg / math / annotation 与纯空白文本节点一律跳过（避免破坏表格/列表结构或闪烁代码）；
 * - 仅当文本节点与仍处于淡入期内的增量重叠时才切分 span，已完全显形的段落/列表项自动退回纯文本节点；
 * - 每个 tracker 实例给插件函数分配唯一 name（rehypeStreamFade$<id>），避免命中 Streamdown
 *   ProcessorCache 按 function.name 建键时的跨实例缓存碰撞（与 streamdown 内置 animate 插件同款）。
 */

export const STREAM_FADE_DURATION_MS = 300;
export const STREAM_FADE_EASING = "ease-out";
/** 合并高频帧的时间桶（ms）：60Hz 下约每 2 帧生成 1 个 span，大幅压低 DOM 节点数且观感仍丝滑。 */
export const STREAM_FADE_BUCKET_MS = 24;
/** 留一点余量再把过期 span 标记为静态/回收，避免在最后几毫秒被提前打断。 */
const STREAM_FADE_SETTLE_MARGIN_MS = 40;
/** 单块无换行超长段落的边界上限：超出时批量折叠已显形前缀，并用负 delay 无缝衔接活跃段。 */
export const STREAM_FADE_MAX_BOUNDARIES = 96;

const SKIP_TAGS = new Set(["code", "pre", "svg", "math", "annotation"]);
const DEFAULT_FADE_STYLE = `--sd-duration:${STREAM_FADE_DURATION_MS}ms;--sd-easing:${STREAM_FADE_EASING}`;

type HastText = { type: "text"; value: string };
type HastElement = {
	type: "element";
	tagName: string;
	properties?: Record<string, unknown>;
	children: HastNode[];
};
type HastRoot = { type: "root"; children: HastNode[] };
type HastNode = HastText | HastElement | HastRoot | { type: string; children?: HastNode[]; value?: string };

type FadeBoundary = {
	start: number;
	end: number;
	/** 首次显形时刻（performance.now()）；-Infinity 表示已落定（无需动画）。 */
	at: number;
	/** 仅在极端长段批量裁剪时设置：负 animation-delay，让剩余活跃 span 从当前进度无缝衔接。 */
	resumeDelayMs?: number;
};

export interface StreamFadeTracker {
	/** 传给 Streamdown rehypePlugins 的稳定插件引用（单实例生命周期内不变，命中 ProcessorCache）。 */
	readonly rehypePlugin: () => (tree: HastRoot) => void;
	/** 稳定单元素插件数组，避免每次 render 重建数组导致 tailPipe 失效。 */
	readonly rehypePlugins: readonly [() => (tree: HastRoot) => void];
	/**
	 * 同步流式激活态与活跃 tail 身份（`${generation}:${prefixEnd}`），激活时返回稳定插件数组。
	 * - 初次激活/从暂停恢复且已有较长文本（seedExisting=true）：避免把已在屏上的旧字整段重淡；
	 * - tailKey 变化（前一块刚冻进 prefix，新块从 0 开始）：清空边界，新块首字正常淡入；
	 * - active=false：释放边界状态并返回 undefined。
	 */
	sync: (active: boolean, tailKey: string, seedExisting: boolean) => readonly [() => (tree: HastRoot) => void] | undefined;
	/** 离开流式态或卸载时释放边界状态。 */
	reset: () => void;
}

let nextTrackerId = 0;

function isParentNode(node: HastNode): node is HastElement | HastRoot {
	return Array.isArray((node as { children?: unknown }).children);
}

function isSkippedElement(node: HastNode): boolean {
	return node.type === "element" && SKIP_TAGS.has((node as HastElement).tagName);
}

function isSignificantText(node: HastNode): node is HastText {
	return node.type === "text" && typeof (node as HastText).value === "string" && (node as HastText).value.trim().length > 0;
}

function countTreeTextChars(node: HastNode): number {
	if (isSignificantText(node)) return node.value.length;
	if (isSkippedElement(node) || !isParentNode(node)) return 0;
	let total = 0;
	for (const child of node.children) total += countTreeTextChars(child);
	return total;
}

function isBoundaryActive(boundary: FadeBoundary, now: number): boolean {
	return boundary.at > Number.NEGATIVE_INFINITY && now - boundary.at < STREAM_FADE_DURATION_MS + STREAM_FADE_SETTLE_MARGIN_MS;
}

function fadeStyleFor(boundary: FadeBoundary): string {
	if (boundary.resumeDelayMs === undefined) return DEFAULT_FADE_STYLE;
	return `${DEFAULT_FADE_STYLE};--sd-delay:${boundary.resumeDelayMs}ms`;
}

function splitTextNodeByBoundaries(value: string, nodeStart: number, boundaries: readonly FadeBoundary[], now: number): HastNode[] | null {
	const nodeEnd = nodeStart + value.length;
	let hasActiveOverlap = false;
	for (const boundary of boundaries) {
		if (boundary.end <= nodeStart) continue;
		if (boundary.start >= nodeEnd) break;
		if (isBoundaryActive(boundary, now)) {
			hasActiveOverlap = true;
			break;
		}
	}
	// 该文本节点内所有字符均已完全显形：保留原始纯文本节点，0 个额外 span。
	if (!hasActiveOverlap) return null;

	const replacement: HastNode[] = [];
	let cursor = nodeStart;
	for (const boundary of boundaries) {
		if (boundary.end <= cursor) continue;
		if (boundary.start >= nodeEnd) break;
		if (boundary.start > cursor) {
			const gapEnd = Math.min(boundary.start, nodeEnd);
			replacement.push({ type: "text", value: value.slice(cursor - nodeStart, gapEnd - nodeStart) });
			cursor = gapEnd;
		}
		const segStart = Math.max(cursor, boundary.start);
		const segEnd = Math.min(nodeEnd, boundary.end);
		if (segEnd <= segStart) continue;
		const segment = value.slice(segStart - nodeStart, segEnd - nodeStart);
		if (boundary.at === Number.NEGATIVE_INFINITY) {
			// 已落定前缀：纯文本节点，不包 span。
			replacement.push({ type: "text", value: segment });
		} else if (isBoundaryActive(boundary, now)) {
			replacement.push({
				type: "element",
				tagName: "span",
				properties: {
					"data-sd-animate": true,
					style: fadeStyleFor(boundary),
				},
				children: [{ type: "text", value: segment }],
			});
		} else {
			// 同一文本节点内前面已显形但后面仍在淡入：保留无动画 span 占位，
			// 防止 hast-util-to-jsx-runtime 的 span-0/span-1 序号前移导致正在淡入的 span 错位。
			replacement.push({
				type: "element",
				tagName: "span",
				properties: {},
				children: [{ type: "text", value: segment }],
			});
		}
		cursor = segEnd;
	}
	if (cursor < nodeEnd) {
		replacement.push({ type: "text", value: value.slice(cursor - nodeStart) });
	}
	return replacement;
}

function applyBoundariesToTree(node: HastNode, state: { cursor: number }, boundaries: readonly FadeBoundary[], now: number): void {
	if (isSkippedElement(node) || !isParentNode(node)) return;
	for (let i = 0; i < node.children.length; i += 1) {
		const child = node.children[i];
		if (isSignificantText(child)) {
			const nodeStart = state.cursor;
			state.cursor += child.value.length;
			const replacement = splitTextNodeByBoundaries(child.value, nodeStart, boundaries, now);
			if (replacement) {
				node.children.splice(i, 1, ...replacement);
				i += replacement.length - 1;
			}
			continue;
		}
		applyBoundariesToTree(child, state, boundaries, now);
	}
}

export function createStreamFadeTracker(options?: { now?: () => number }): StreamFadeTracker {
	const getNow = options?.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
	const id = nextTrackerId++;
	let wasActive = false;
	let currentTailKey: string | undefined;
	let needsSeed = false;
	let lastTotal = 0;
	let boundaries: FadeBoundary[] = [];

	const resetState = (seed: boolean) => {
		needsSeed = seed;
		lastTotal = 0;
		boundaries = [];
	};

	const pruneIfOversized = (now: number) => {
		if (boundaries.length <= STREAM_FADE_MAX_BOUNDARIES) return;
		let firstActive = boundaries.findIndex((boundary) => isBoundaryActive(boundary, now));
		if (firstActive === -1) {
			boundaries = lastTotal > 0 ? [{ start: 0, end: lastTotal, at: Number.NEGATIVE_INFINITY }] : [];
			return;
		}
		if (firstActive <= 1) return;
		const settledEnd = boundaries[firstActive - 1].end;
		const active = boundaries.slice(firstActive).map((boundary) => ({
			...boundary,
			resumeDelayMs: boundary.resumeDelayMs ?? -Math.min(STREAM_FADE_DURATION_MS, Math.max(0, Math.round(now - boundary.at))),
		}));
		boundaries = [{ start: 0, end: settledEnd, at: Number.NEGATIVE_INFINITY }, ...active];
	};

	const transform = (tree: HastRoot): void => {
		const totalChars = countTreeTextChars(tree);
		if (totalChars === 0) {
			needsSeed = false;
			lastTotal = 0;
			boundaries = [];
			return;
		}
		if (needsSeed) {
			needsSeed = false;
			lastTotal = totalChars;
			boundaries = [{ start: 0, end: totalChars, at: Number.NEGATIVE_INFINITY }];
			return;
		}

		const now = getNow();
		if (totalChars < lastTotal) {
			// 回退或 Markdown 语法收敛使可见文本变短：裁剪超出末尾的边界。
			const trimmed: FadeBoundary[] = [];
			for (const boundary of boundaries) {
				if (boundary.start >= totalChars) break;
				trimmed.push(boundary.end > totalChars ? { ...boundary, end: totalChars } : boundary);
			}
			boundaries = trimmed;
			lastTotal = totalChars;
		} else if (totalChars > lastTotal) {
			const tail = boundaries[boundaries.length - 1];
			if (tail && tail.at > Number.NEGATIVE_INFINITY && now - tail.at < STREAM_FADE_BUCKET_MS) {
				tail.end = totalChars;
			} else {
				boundaries.push({ start: lastTotal, end: totalChars, at: now });
			}
			lastTotal = totalChars;
		}

		// 所有增量均已过淡入期：整体折成已落定前缀，零 span 零开销。
		const hasAnyActive = boundaries.some((boundary) => isBoundaryActive(boundary, now));
		if (!hasAnyActive) {
			boundaries = [{ start: 0, end: totalChars, at: Number.NEGATIVE_INFINITY }];
			return;
		}

		pruneIfOversized(now);
		applyBoundariesToTree(tree, { cursor: 0 }, boundaries, now);
	};

	const rehypePlugin = () => transform;
	// Streamdown ProcessorCache 按 function.name 缓存 unified 实例，必须保证跨实例唯一。
	Object.defineProperty(rehypePlugin, "name", { value: `rehypeStreamFade$${id}` });
	const rehypePlugins = [rehypePlugin] as const;

	return {
		rehypePlugin,
		rehypePlugins,
		sync(active: boolean, tailKey: string, seedExisting: boolean) {
			if (!active) {
				if (wasActive) {
					wasActive = false;
					currentTailKey = undefined;
					resetState(false);
				}
				return undefined;
			}
			const resuming = !wasActive;
			wasActive = true;
			if (currentTailKey !== tailKey) {
				currentTailKey = tailKey;
				resetState(resuming && seedExisting);
			}
			return rehypePlugins;
		},
		reset() {
			wasActive = false;
			currentTailKey = undefined;
			resetState(false);
		},
	};
}
