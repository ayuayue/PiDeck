import { defaultRangeExtractor, elementScroll, measureElement, observeElementOffset, observeElementRect, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { Component, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { assertRangeIndexes, mergePinnedRange, resolveRunHeight, splitVirtualRunsByTail, VIRTUAL_ESTIMATED_RUN_HEIGHT } from "./virtualTimelinePolicy";
import type { VirtualRunListProps } from "./virtualRunListProps";

export type { VirtualRunListProps } from "./virtualRunListProps";

/**
 * 开发期自证开关。
 *
 * 不用「开发期环境常量」那种写法：它在 vm 测试沙箱里是语法错误，整个文件加载失败
 * （三条既有测试因此长期变红）。`typeof process` 保护让「没有 process 的环境」
 * （测试沙箱、某些受限渲染上下文）也不崩。
 *
 * 判据取「明确是 development 才自证」，不是「不是 production 就自证」：环境判断失败时
 * 落在**不自证**一侧。生产环境里自证抛错会被根级 AppErrorBoundary 兜住，整个应用降级
 * 成错误页 —— 那不是这个断言该有的爆炸半径。
 */
const IS_DEV_BUILD = typeof process !== "undefined" && process.env?.NODE_ENV === "development";

/**
 * 包装行的统一测量基准：flow-root 让子元素的下边距计入行高（solid 行与虚拟行同一高度基准），
 * marginTop 清零接管 .message-list > * + * 的行距 —— 行距只由内容自身的下边距提供。
 * solid 分支与虚拟分支必须共用这一份样式：两边口径不同时（例如一边含下边距、一边不含），
 * 切换后 estimateSize 命中的缓存值与真实高度差一个下边距，行会整体漂移（#401 评审）。
 */
const RUN_WRAP_STYLE = { display: "flow-root", marginTop: 0 } as const;
/**
 * 虚拟区容器：absolute + translateY 的行不撑开父容器，实测高度大于估值的那一帧会溢出到底部
 * 真实区上（压住 solid 首行）。overflow: clip 只裁掉那一帧的溢出部分（裁掉的不是任何一行：
 * 行的盒高由 translateY + height 决定，估值一旦被实测替换，行就落回容器内），也不影响
 * overscan 行 —— 它们在视口外，本来就不可见。
 */
const VIRTUAL_LIST_STYLE = { position: "relative", width: "100%", overflow: "clip" } as const;

/** 视口顶部那一行：id + 相对滚动容器顶的偏移。solid/虚拟切换与宽度重排都用它换算 scrollTop。 */
interface ViewportAnchor {
	id: string;
	offset: number;
}

function rowIdOf(element: HTMLElement): string {
	return element.dataset.virtualRunId ?? element.dataset.solidRunId ?? "";
}

function queryRunRow(scroller: HTMLElement, id: string): HTMLElement | null {
	const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(id) : id;
	return scroller.querySelector<HTMLElement>(['[data-virtual-run-id="', escaped, '"], [data-solid-run-id="', escaped, '"]'].join(""));
}

/**
 * 读「视口顶部正在看的那一行」。跨视口顶边的行优先（用户视线落点），否则取最靠上的一条。
 * 只遍历已挂载行（虚拟区之外的轮本就不在 DOM 里，也没有几何可读）。
 *
 * 只在提交快照 / ResizeObserver / rAF 中调用，绝不在 render 体里跑：
 * 它做一次全量 getBoundingClientRect，放 render 里会变成 render 期的强制布局，且 StrictMode
 * 双渲染会读两遍。
 */
function readViewportAnchor(scroller: HTMLElement): ViewportAnchor | null {
	const viewportTop = scroller.getBoundingClientRect().top;
	let fallback: ViewportAnchor | null = null;
	let fallbackOffset = Number.POSITIVE_INFINITY;
	for (const row of Array.from(scroller.querySelectorAll<HTMLElement>("[data-virtual-run-id], [data-solid-run-id]"))) {
		const id = rowIdOf(row);
		if (!id) continue;
		const rect = row.getBoundingClientRect();
		if (rect.bottom <= viewportTop + 1) continue;
		const offset = rect.top - viewportTop;
		if (rect.top <= viewportTop + 1) return { id, offset };
		if (offset < fallbackOffset) {
			fallbackOffset = offset;
			fallback = { id, offset };
		}
	}
	return fallback;
}

/** 滚动容器的 scrollTop 上限（负值截成 0）。 */
function maxScrollTop(scroller: HTMLElement): number {
	return Math.max(0, scroller.scrollHeight - scroller.clientHeight);
}

/**
 * 按锚点补齐 scrollTop：让 anchor.id 那一行回到切换前的视口偏移。
 * 直接写 scrollTop（不用 smooth）：补偿必须发生在同一帧的绘制之前，带过渡反而会看到位移过程。
 *
 * 三种结局都算「本轮结束」：
 * - 对齐（残差 <= 0.5px）；
 * - 目标行已被虚拟器回收（没有几何可测，保留锚点会反复重试）；
 * - scrollTop 被文档边界 clamp（贴顶 / 贴底）：此时残差不可能消掉，视口已经停在用户能到达的
 *   最近位置，视为已对齐并留一条 debug 日志 —— 早先的实现在这里静默返回 false，两次尝试后
 *   丢掉锚点，表现为切换后位置轻微错位且无任何痕迹。
 */
function settleScrollAnchor(scroller: HTMLElement, anchor: ViewportAnchor): boolean {
	const row = queryRunRow(scroller, anchor.id);
	if (!row) return false;
	const viewportTop = scroller.getBoundingClientRect().top;
	const delta = row.getBoundingClientRect().top - viewportTop - anchor.offset;
	if (Math.abs(delta) <= 0.5) return true;
	const before = scroller.scrollTop;
	const desired = before + delta;
	const limit = maxScrollTop(scroller);
	scroller.scrollTop = desired;
	const applied = scroller.scrollTop;
	const clamped = Math.abs(applied - desired) > 0.5;
	const after = queryRunRow(scroller, anchor.id);
	// 行已被回收（视口外）：没有几何可测，按本轮处理结束，避免保留锚点反复重试。
	if (!after) return true;
	const residual = after.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
	if (Math.abs(residual) <= 0.5) return true;
	if (clamped || applied <= 0.5 || applied >= limit - 0.5) {
		console.debug("[VirtualRunList] scroll anchor clamped at document edge", {
			id: anchor.id,
			desired,
			applied,
			limit,
			residual,
		});
		return true;
	}
	return false;
}

type LayoutSnapshotProps = {
	layoutKey: string;
	scrollRef: RefObject<HTMLElement | null>;
	onBeforeScrollCorrection?: () => void;
	children: ReactNode;
};

/** insertion/layout effect 都可能晚于子树 mutation；只有提交快照能读到切换前的几何。 */
class RunListLayoutSnapshot extends Component<LayoutSnapshotProps, Record<string, never>, ViewportAnchor | null> {
	private frame: number | undefined;

	override getSnapshotBeforeUpdate(previous: Readonly<LayoutSnapshotProps>): ViewportAnchor | null {
		const scroller = this.props.scrollRef.current;
		return previous.layoutKey !== this.props.layoutKey && scroller ? readViewportAnchor(scroller) : null;
	}

	override componentDidUpdate(_previous: Readonly<LayoutSnapshotProps>, _state: Readonly<Record<string, never>>, anchor: ViewportAnchor | null): void {
		if (!anchor) return;
		if (this.frame !== undefined) cancelAnimationFrame(this.frame);
		const correct = () => {
			const scroller = this.props.scrollRef.current;
			if (!scroller) return;
			this.props.onBeforeScrollCorrection?.();
			settleScrollAnchor(scroller, anchor);
		};
		correct();
		// 子虚拟器的 layout 测量可能再提交一次；仅补一帧，不保留会拽回读者的陈旧锚点。
		this.frame = requestAnimationFrame(() => {
			this.frame = undefined;
			correct();
		});
	}

	override componentWillUnmount(): void {
		if (this.frame !== undefined) cancelAnimationFrame(this.frame);
	}

	override render(): ReactNode {
		return this.props.children;
	}
}

/**
 * 宽度分桶的高度缓存：id -> (宽度 -> 实测高度)。
 *
 * 为什么按宽度分桶：行高是宽度的函数（Markdown 换行），宽度变了以后，未挂载行没有任何机会
 * 重新测量。只留「最后一次实测」会让窄→宽的总高偏大、宽→窄偏小（后者会让虚拟区矮于内容）。
 * 分桶后按当前宽度取精确值，取不到就用最近宽度的实测值按宽度比例外推（夹在 0.5x–2x），
 * 挂载后立即被实测覆盖 —— 这是估值，不是承诺。
 */
type HeightBuckets = Map<string, Map<number, number>>;

/** 当前宽度下该 id 的最佳高度估计：精确桶 -> 最近邻按宽度比例缩放。 */
function pickHeightForWidth(buckets: ReadonlyMap<number, number>, width: number): number | undefined {
	if (buckets.size === 0) return undefined;
	const exact = buckets.get(width);
	if (exact !== undefined) return exact;
	let nearestWidth = -1;
	let nearestHeight = 0;
	for (const [bucketWidth, height] of buckets) {
		if (nearestWidth < 0 || Math.abs(bucketWidth - width) < Math.abs(nearestWidth - width)) {
			nearestWidth = bucketWidth;
			nearestHeight = height;
		}
	}
	if (nearestWidth <= 0) return nearestHeight > 0 ? nearestHeight : undefined;
	if (width <= 0) return nearestHeight > 0 ? nearestHeight : undefined;
	const ratio = Math.min(2, Math.max(0.5, nearestWidth / width));
	const scaled = nearestHeight * ratio;
	return Number.isFinite(scaled) && scaled > 0 ? scaled : undefined;
}

/**
 * 历史轮虚拟化（复用 @tanstack/react-virtual）。
 *
 * 结构：虚拟区（绝对定位 + translateY，只有视口附近的行在 DOM 里）+ 尾部真实渲染区。
 * 尾部不进虚拟区是为了让跟底引擎、流式增量、自动展开的组都还能依赖真实几何。
 *
 * 三处容易漏的细节：
 * - 动态高度：虚拟行挂 data-index 并把节点交给 virtualizer.measureElement（库对该节点挂
 *   ResizeObserver，内容后增高会自动重测）。库测到的尺寸经 onChange 回写进宽度分桶缓存，
 *   estimateSize 只读这份缓存 —— 挂载那一刻的初测高度不会被永久钉死。
 * - 间距：行距统一由内容自身的下边距提供（user 气泡 mb-4 / 轮次行 mb-6 / 卡片各自补 mb-4）。
 *   包装 div 用 display:flow-root 把子元素 margin 收进高度，solid 与虚拟行同一高度口径。
 * - 偏移：虚拟区之前可能还有「显示更早」栏、分页失败行等兄弟节点，scrollMargin 用实测的
 *   容器偏移，否则可视窗口判定整体错位一个头部高度。
 *
 * 补偿职责：本组件只负责「自身布局档位切换（solid <-> 虚拟）与宽度重排」造成的高度基准变化，
 * 在切换的同一帧按「视口顶部那一行」补齐 scrollTop。扩窗/翻页的顶部插入不在这里补 ——
 * 那条路径的唯一真值是 controller.pinBrowseRow（按钉住的行相对视口的漂移补）。
 * 为什么不在 controller 层做这件事：solid 是渲染层的局部状态（多选打开、恢复/跳转在途），
 * controller 看不到切换时刻，也没有对应的记账位；在这里补，位置信息与 DOM 都在手边。
 * 两处补偿不会叠加：都按「行相对视口」对齐，先补的一方把 delta 吃掉后另一方读到 0。
 *
 * known limitations（不在本次改动里重构，登记在此）：
 * 1) solid 期整表真实挂载，turn 窗口轮数没有上限（controller 的 scrolledWindowTurns 只增）。
 *    用户在很长的历史上打开多选时，可能一次挂出全部已加载轮，回到 #213 治理前的全量挂载形态。
 *    要收敛需要「solid 也只渲染选中行附近的窗口」，属于独立改动。
 * 2) solid 与虚拟分支的 DOM 层级不同（虚拟行多包一层 absolute 容器），虚拟区里的行在切换时
 *    会被卸载重建，行内局部展开态（过程组的批次计数、组内滚动位置）随之重置；尾部 solid 行
 *    在两种分支同在 .message-list 顶层、同 type 同 key，React 会复用。
 */
export function VirtualRunList<T>(props: VirtualRunListProps<T>) {
	const { runs, scrollRef, renderRun, getRunId, isAgentRun, isRenderable, solidTailCount, solid = false, onBeforeScrollCorrection, pinnedRunKeys, cacheKey } = props;
	/** 按宽度分桶的实测高度（唯一真值，来自 ref 初测 + 库的后续重测）。 */
	const heightBucketsRef = useRef<HeightBuckets>(new Map());
	/** 当前宽度下解算好的高度，供 estimateSize 直接查（避免每帧遍历分桶）。 */
	const resolvedHeightsRef = useRef<Map<string, number>>(new Map());
	/** 当前滚动容器宽度（取整），写入新实测值时用它作桶键。 */
	const widthRef = useRef(0);
	const listRef = useRef<HTMLDivElement | null>(null);
	const [scrollMargin, setScrollMargin] = useState(0);

	// 只做「是否产出 DOM」的判定，不调用 renderRun：虚拟化省的是渲染，元素构造要等到真正挂载
	// 这一行时才发生。反过来，若在这里先渲染再过滤，虚拟区外的轮每帧都会被构造一次元素，
	// 虚拟化就只省了 DOM、省不掉 React 元素这一笔（#401 评审）。
	const entries = useMemo(() => {
		const rows: Array<{ run: T; index: number }> = [];
		runs.forEach((run, index) => {
			if (isRenderable(run)) rows.push({ run, index });
		});
		return rows;
	}, [runs, isRenderable]);

	// 阈值与「整轮切分」合并成一次判定：splitVirtualRunsByTail 内部已按总轮数阈值判过一次，
	// 再单独调 shouldVirtualizeTurnList 会出现「判虚拟化但切不出虚拟区」（solidTailCount >= 轮数）
	// 的状态 —— 那时 layoutKey 会写成 "virtual"，实际却渲染全部 solid 行，切换补偿前提失效。
	// 现在只认 split 的结果：切不出虚拟区就等于不虚拟化。
	const split = useMemo(() => splitVirtualRunsByTail(entries, (entry) => isAgentRun(entry.run), solidTailCount), [entries, isAgentRun, solidTailCount]);
	const virtualize = split.virtualCount > 0;
	const virtualEntries = useMemo(() => (split.virtualCount > 0 ? entries.slice(0, split.virtualCount) : []), [entries, split.virtualCount]);
	const solidEntries = useMemo(() => entries.slice(split.solidStart), [entries, split.solidStart]);

	// 结构键：流式 token 每帧重建 reconciledRuns → runs 每帧换引用。布局 effect 若依赖 runs 引用，
	// 就会每帧读 scrollHeight / getBoundingClientRect 而触发强制布局。这里只认标量。
	const firstRunId = entries.length > 0 ? getRunId(entries[0].run) : "";
	const runsLength = entries.length;
	// solid 与「不虚拟化」渲染同一套真实行，切换补偿只在两种 DOM 结构之间需要。
	const layoutKey = solid || !virtualize ? "solid" : "virtual";

	// virtualizer 的 estimateSize / getItemKey 必须是稳定引用：它们的引用参与 virtual-core 的
	// measurements memo（getMeasurementOptions 的 deps 含 getItemKey），内联箭头会让每个渲染
	// 都 O(N) 重算全部行起点。索引到条目的映射放在 ref 里由 render 同期更新 —— 虚拟器在
	// commit 阶段读它，放 layout effect 会晚一帧。
	const entriesRef = useRef<readonly { run: T; index: number }[]>([]);
	entriesRef.current = virtualEntries;
	// 钉住的行所在 run 的下标：rangeExtractor 用它强制挂载（见 pinnedRunKeys 注释）。
	// 必须与 entriesRef 同口径（virtualEntries），否则下标会指到真实区去。
	const pinnedIndexesRef = useRef<readonly number[]>([]);
	pinnedIndexesRef.current = useMemo(() => {
		if (!pinnedRunKeys || pinnedRunKeys.length === 0) return [];
		const wanted = new Set(pinnedRunKeys);
		const found: number[] = [];
		virtualEntries.forEach((entry, index) => {
			if (wanted.has(getRunId(entry.run))) found.push(index);
		});
		return found;
	}, [pinnedRunKeys, virtualEntries, getRunId]);
	const getRunIdRef = useRef(getRunId);
	getRunIdRef.current = getRunId;

	/** 写一条实测高度（按宽度分桶），并同步当前宽度下的解算值。 */
	const recordHeight = useCallback((id: string, width: number, height: number) => {
		if (!id || !Number.isFinite(height) || height <= 0) return;
		const bucketWidth = Math.round(width);
		if (bucketWidth <= 0) return;
		let buckets = heightBucketsRef.current.get(id);
		if (!buckets) {
			buckets = new Map();
			heightBucketsRef.current.set(id, buckets);
		}
		const previous = buckets.get(bucketWidth);
		if (previous === undefined || Math.abs(previous - height) > 1) buckets.set(bucketWidth, height);
		if (bucketWidth === widthRef.current) resolvedHeightsRef.current.set(id, height);
	}, []);

	/** 按当前宽度重建「id -> 高度」快照，未挂载行也跟着换到新宽度的估值。 */
	const rebuildResolvedHeights = useCallback((width: number) => {
		const resolved = new Map<string, number>();
		for (const [id, buckets] of heightBucketsRef.current) {
			const height = pickHeightForWidth(buckets, width);
			if (height !== undefined) resolved.set(id, height);
		}
		resolvedHeightsRef.current = resolved;
	}, []);

	// 行 id 可能在不同会话中重复；旧测量会污染新会话的总高度和滚动条。
	useLayoutEffect(() => {
		heightBucketsRef.current.clear();
		resolvedHeightsRef.current.clear();
	}, [cacheKey]);

	const estimateSize = useCallback((index: number) => {
		const entry = entriesRef.current[index];
		return resolveRunHeight(resolvedHeightsRef.current, entry ? getRunIdRef.current(entry.run) : "", VIRTUAL_ESTIMATED_RUN_HEIGHT);
	}, []);
	// TanStack 按回调身份缓存测量结果，不读取可变 ref 内容。
	// 键顺序变化时才更新回调，包含条数相同的换页。
	const itemOrderKey = JSON.stringify(virtualEntries.map((entry) => getRunId(entry.run)));
	const getItemKey = useCallback(
		(index: number) => {
			const entry = entriesRef.current[index];
			return entry ? `${cacheKey ?? ""}:${getRunIdRef.current(entry.run) || index}` : index;
		},
		[cacheKey, itemOrderKey],
	);

	// 滚动中 TanStack 会把新行的首次测量推迟到 ResizeObserver。短页前插时，
	// 若首行被估值挤出窗口，锚点会先按整页估高跳一次，再按逐帧实测反复回跳。
	const previousHead = useRef<{ key: typeof cacheKey; id: string } | null>(null);
	const last = previousHead.current;
	const headIndex = !solid && !props.following && pinnedIndexesRef.current.length && last && last.key === cacheKey && last.id !== firstRunId ? virtualEntries.slice(1, 9).findIndex((entry) => getRunId(entry.run) === last.id) + 1 : 0;
	useLayoutEffect(() => {
		previousHead.current = virtualize && !solid && firstRunId ? { key: cacheKey, id: firstRunId } : null;
	});
	const pinnedRangeKey = pinnedIndexesRef.current.join(",");
	const rangeExtractor = useMemo(
		() => (range: Range) => {
			const count = entriesRef.current.length;
			const pinned = mergePinnedRange(defaultRangeExtractor(range), pinnedIndexesRef.current, count);
			const merged = (
				headIndex > 0 && range.startIndex <= headIndex
					? mergePinnedRange(
							pinned,
							Array.from({ length: headIndex }, (_, i) => i),
							count,
						)
					: pinned
			) as number[];
			if (IS_DEV_BUILD) assertRangeIndexes(merged, count);
			return merged;
		},
		[pinnedRangeKey, headIndex],
	);

	const virtualizer = useVirtualizer({
		directDomUpdates: true,
		// 小页前插由控制器按旧锚点和剩余滚动量一次定位，不让虚拟器先按估高滚动。
		anchorTo: headIndex ? "start" : "end",
		followOnAppend: false,
		// solid 期虚拟器不应工作：否则它按 scrollTop 变化 flushSync 重渲染整表（#401 终审 P2）。
		count: solid || !virtualize ? 0 : virtualEntries.length,
		getScrollElement: () => scrollRef.current,
		// 保留标签隐藏时没有布局盒。不要把这次通知当成真实的零高视口或零高行。
		observeElementRect: (instance, report) =>
			observeElementRect(instance, (rect) => {
				if (rect.height || instance.scrollElement?.getClientRects().length) report(rect);
			}),
		// 滚动结束可能发生在切走之后。保留原偏移，但结束滚动态。
		observeElementOffset: (instance, report) =>
			observeElementOffset(instance, (offset, scrolling) => {
				if (offset || instance.scrollElement?.getClientRects().length) report(offset, scrolling);
				else report(instance.scrollOffset ?? 0, false);
			}),
		measureElement: (node, entry, instance) => {
			const height = measureElement(node, entry, instance);
			if (height || node.getClientRects().length) return height;
			const index = instance.indexFromElement(node);
			return instance.itemSizeCache.get(instance.options.getItemKey(index)) ?? instance.options.estimateSize(index);
		},
		scrollToFn: (offset, options, instance) => {
			if (!props.following && (!pinnedIndexesRef.current.length || options.adjustments !== undefined)) elementScroll(offset, options, instance);
		},
		estimateSize,
		getItemKey,
		rangeExtractor,
		// 这里按行预留一项，避免额外挂载多轮完整子树；长回答内部另按像素回收。
		overscan: 1,
		scrollMargin,
		// ResizeObserver 重测不会再触发 ref；这里只回写当前窗口的新尺寸。
		onChange: (instance) => {
			const width = widthRef.current;
			if (width <= 0) return;
			// 只回写库**真正测过**的行：itemSizeCache 没有该 key 时 item.size 是 estimateSize 的
			// 结果，把它当“实测”写进分桶会把估值固化成「该宽度的精确实测」，之后宽度来回切
			// 时这份桶值会压过最近邻外推，直到该行再次挂载才被真实测量覆盖。
			for (const item of instance.getVirtualItems()) {
				if (!instance.itemSizeCache.has(item.key)) continue;
				const entry = entriesRef.current[item.index];
				if (entry && getItemKey(item.index) === item.key) recordHeight(getRunIdRef.current(entry.run), width, item.size);
			}
		},
	});
	const attachList = useCallback(
		(node: HTMLDivElement | null) => {
			listRef.current = node;
			virtualizer.containerRef(node);
		},
		[virtualizer],
	);
	// ref 挂载和子组件写 DOM 交错，逐行读高度会让 Chromium 重复排版。
	// 同一提交内先收集实体行，在父级布局阶段一起读完，再校正锚点。
	const pendingRows = useMemo(() => new Map<string, HTMLDivElement>(), [virtualizer]);
	useLayoutEffect(() => {
		for (const [id, node] of pendingRows) recordHeight(id, widthRef.current || node.clientWidth, node.getBoundingClientRect().height);
		pendingRows.clear();
		if (!headIndex || !virtualizer.isScrolling) return;
		// 先一次读完，再更新缓存，避免按行交替触发布局和位置写入。
		const sizes: [number, number][] = [];
		for (let i = 0; i < headIndex; i++) {
			const node = virtualizer.elementsCache.get(getItemKey(i));
			if (node?.isConnected && node.getAttribute("data-index") === String(i)) sizes.push([i, Math.round(node.getBoundingClientRect().height)]);
		}
		for (const [index, height] of sizes) if (height > 0) virtualizer.resizeItem(index, height);
	});
	// 虚拟器会独立提交新的行高与位移。浏览时在绘制前对齐，不能等下一次容器缩放。
	useLayoutEffect(() => {
		if (!props.following && pinnedRunKeys?.length) props.onLayout?.();
	});
	// 每 id 一个稳定 ref 回调：内联箭头每帧换引用 → React 对每行 detach/attach → 逐帧强制布局。
	const measureRefs = useMemo(() => new Map<string, (node: HTMLDivElement | null) => void>(), [virtualizer]);
	const measure = useCallback(
		(id: string) => {
			const cached = measureRefs.get(id);
			if (cached) return cached;
			const callback = (node: HTMLDivElement | null) => {
				if (!node) {
					// 与 VirtualStack 同口径：null 是 virtual-core 里 elementsCache / ResizeObserver 的
					// 唯一清理入口；只 return 会让已卸载的行留在缓存里。同时淘汰闭包缓存，
					// 否则键数随「曾经挂载过的轮数」增长（长会话可达数千轮）。
					pendingRows.delete(id);
					virtualizer.measureElement(null);
					measureRefs.delete(id);
					return;
				}
				// 只有虚拟行带 data-index：solid 行没有，交给库的 indexFromElement 会拿到 -1 并警告。
				// 虚拟行由库测量，onChange 回写实测值。不要在滚动中绕过库的异步测量。
				if (node.hasAttribute("data-index")) virtualizer.measureElement(node);
				else if (id) pendingRows.set(id, node);
			};
			measureRefs.set(id, callback);
			return callback;
		},
		[measureRefs, virtualizer, pendingRows],
	);

	// 虚拟区相对滚动容器的偏移：前面可能有「显示更早」栏、错误态块等兄弟节点。
	// 依赖 solid 而不是执行时机：solid 期 listRef 为 null，切回虚拟区时列表节点是新挂的，
	// 不重测就会拿 0 当偏移。上方兄弟的高度变化（分页失败行插入、按钮换行）不改变
	// firstRunId/runsLength，所以额外观测紧邻的前一个兄弟（#401 评审）。
	useLayoutEffect(() => {
		const list = listRef.current;
		const scroller = scrollRef.current;
		if (!list || !scroller) return;
		const measureMargin = () => {
			if (!scroller.getClientRects().length) return;
			const next = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
			setScrollMargin((prev) => (Math.abs(prev - next) > 0.5 ? next : prev));
		};
		measureMargin();
		if (typeof ResizeObserver === "undefined") return;
		const previous = list.previousElementSibling;
		if (!previous) return;
		const observer = new ResizeObserver(() => measureMargin());
		observer.observe(previous);
		return () => observer.disconnect();
	}, [firstRunId, runsLength, solid, scrollRef]);

	// 宽度变化：行高按宽度重排，未挂载行没有几何可测，只能靠分桶 + 比例外推。
	// 顺序固定为「测挂载行 → 重建快照 → 丢弃库内旧宽度缓存 → 重新测挂载行 → 按锚点补 scrollTop」：
	// - 先测挂载行：拿到新宽度下的真实值，写进对应宽度的桶；
	// - rebuild：未挂载行从「旧宽度实测」换成「新宽度估值（或最近邻比例）」；
	// - virtualizer.measure()：清掉库按旧宽度缓存的所有尺寸，否则未挂载行继续用旧值
	//   （库内 itemSizeCache 优先于 estimateSize，不清就等于这次重建没发生）；
	// - 再测一次挂载行：measure() 清空后重新填充新宽度实测；
	// - rAF 里按「目视顶部那行」补 scrollTop：estimate 变会改总高，不补就会看到内容位移。
	useLayoutEffect(() => {
		const scroller = scrollRef.current;
		if (!scroller) return;
		widthRef.current = Math.round(scroller.clientWidth);
		rebuildResolvedHeights(widthRef.current);
		if (typeof ResizeObserver === "undefined") return;
		let lastWidth = widthRef.current;
		// 拖动时只更新宽度；结束后才清缓存和重测。后台无布局盒，不参与宽度分桶。
		let settleTimer: ReturnType<typeof setTimeout> | undefined;
		let settleFrame: number | undefined;
		const observer = new ResizeObserver(() => {
			const nextWidth = Math.round(scroller.clientWidth);
			if (!nextWidth && !scroller.getClientRects().length) return;
			if (Math.abs(nextWidth - lastWidth) < 1) return;
			lastWidth = nextWidth;
			widthRef.current = nextWidth;
			if (settleTimer !== undefined) clearTimeout(settleTimer);
			settleTimer = setTimeout(() => {
				settleTimer = undefined;
				runWidthSettle(nextWidth);
			}, 140);
		});
		const runWidthSettle = (nextWidth: number) => {
			if (!scroller.getClientRects().length) {
				lastWidth = 0;
				return;
			}
			const anchor = readViewportAnchor(scroller);
			const remeasure = () => {
				for (const node of Array.from(scroller.querySelectorAll<HTMLElement>("[data-virtual-run-id][data-index]"))) {
					virtualizer.measureElement(node);
					const id = node.dataset.virtualRunId ?? "";
					recordHeight(id, nextWidth, node.getBoundingClientRect().height);
				}
				for (const node of Array.from(scroller.querySelectorAll<HTMLElement>("[data-solid-run-id]"))) {
					recordHeight(node.dataset.solidRunId ?? "", nextWidth, node.getBoundingClientRect().height);
				}
			};
			remeasure();
			rebuildResolvedHeights(nextWidth);
			virtualizer.measure();
			remeasure();
			const list = listRef.current;
			if (list) {
				const next = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
				setScrollMargin((prev) => (Math.abs(prev - next) > 0.5 ? next : prev));
			}
			if (!anchor) return;
			if (settleFrame !== undefined) cancelAnimationFrame(settleFrame);
			settleFrame = requestAnimationFrame(() => {
				settleFrame = undefined;
				if (!scroller.getClientRects().length) return;
				onBeforeScrollCorrection?.();
				settleScrollAnchor(scroller, anchor);
			});
		};
		observer.observe(scroller);
		return () => {
			observer.disconnect();
			if (settleTimer !== undefined) clearTimeout(settleTimer);
			if (settleFrame !== undefined) cancelAnimationFrame(settleFrame);
		};
	}, [scrollRef, virtualizer, rebuildResolvedHeights, recordHeight, onBeforeScrollCorrection]);

	if (solid || !virtualize) {
		// 与真实区同构：每轮一个 div（统一测量基准见 RUN_WRAP_STYLE）
		return (
			<RunListLayoutSnapshot layoutKey={layoutKey} scrollRef={scrollRef} onBeforeScrollCorrection={onBeforeScrollCorrection}>
				{entries.map((entry) => (
					<div key={getRunId(entry.run) || entry.index} className="min-w-0" data-solid-run-id={getRunId(entry.run)} ref={measure(getRunId(entry.run))} style={RUN_WRAP_STYLE}>
						{renderRun(entry.run, entry.index)}
					</div>
				))}
			</RunListLayoutSnapshot>
		);
	}

	return (
		<RunListLayoutSnapshot layoutKey={layoutKey} scrollRef={scrollRef} onBeforeScrollCorrection={onBeforeScrollCorrection}>
			{virtualEntries.length > 0 && (
				// 高度与行位移交给同一虚拟器，避免纯尺寸更新再经 React 重绘整表。
				<div ref={attachList} style={VIRTUAL_LIST_STYLE}>
					{virtualizer.getVirtualItems().map((virtualItem) => {
						const entry = virtualEntries[virtualItem.index];
						if (!entry) return null;
						const id = getRunId(entry.run);
						return (
							<div key={virtualItem.key} data-index={virtualItem.index} data-virtual-run-id={id} ref={measure(id)} style={{ ...RUN_WRAP_STYLE, position: "absolute", top: 0, left: 0, width: "100%" }}>
								{renderRun(entry.run, entry.index)}
							</div>
						);
					})}
				</div>
			)}
			{solidEntries.map((entry) => (
				<div key={getRunId(entry.run) || entry.index} className="min-w-0" data-solid-run-id={getRunId(entry.run)} ref={measure(getRunId(entry.run))} style={RUN_WRAP_STYLE}>
					{renderRun(entry.run, entry.index)}
				</div>
			))}
		</RunListLayoutSnapshot>
	);
}
