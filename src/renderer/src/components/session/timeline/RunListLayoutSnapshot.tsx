import { Component, type ReactNode, type RefObject } from "react";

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
export function readViewportAnchor(scroller: HTMLElement): ViewportAnchor | null {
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
export function settleScrollAnchor(scroller: HTMLElement, anchor: ViewportAnchor): boolean {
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
	cacheKey?: string;
	scrollRef: RefObject<HTMLElement | null>;
	/** 返回 false 表示这一帧不做布局校正（用户正在向上浏览，内容应从上方进入）。 */
	onBeforeScrollCorrection?: () => boolean | void;
	children: ReactNode;
};

/** insertion/layout effect 都可能晚于子树 mutation；只有提交快照能读到切换前的几何。 */
export class RunListLayoutSnapshot extends Component<LayoutSnapshotProps, Record<string, never>, ViewportAnchor | null> {
	private frame: number | undefined;

	override getSnapshotBeforeUpdate(previous: Readonly<LayoutSnapshotProps>): ViewportAnchor | null {
		const scroller = this.props.scrollRef.current;
		return previous.cacheKey === this.props.cacheKey && previous.layoutKey !== this.props.layoutKey && scroller ? readViewportAnchor(scroller) : null;
	}

	override componentDidUpdate(_previous: Readonly<LayoutSnapshotProps>, _state: Readonly<Record<string, never>>, anchor: ViewportAnchor | null): void {
		if (!anchor) return;
		if (this.frame !== undefined) cancelAnimationFrame(this.frame);
		const correct = () => {
			const scroller = this.props.scrollRef.current;
			if (!scroller) return;
			if (this.props.onBeforeScrollCorrection?.() === false) return;
			settleScrollAnchor(scroller, anchor);
		};
		correct();
		const settledViewport = this.props.scrollRef.current;
		const settledTop = settledViewport?.scrollTop;
		const { cacheKey, layoutKey } = this.props;
		// 只校准仍停在提交位置的视口。滚轮、拖动和显式跳转优先。
		this.frame = requestAnimationFrame(() => {
			this.frame = undefined;
			const current = this.props.scrollRef.current;
			if (!current || current !== settledViewport || current.scrollTop !== settledTop || this.props.cacheKey !== cacheKey || this.props.layoutKey !== layoutKey) return;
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
