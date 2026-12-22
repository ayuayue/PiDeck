import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject, type TransitionEvent } from "react";
import { cn } from "../../lib/utils";

/** 展开过渡时长（ms），与 tailwind.css `.collapse-motion` 同值。 */
export const COLLAPSE_OPEN_MS = 280;
/** 收起过渡时长（ms），与 tailwind.css `.collapse-motion[data-state="closed"]` 同值。 */
export const COLLAPSE_CLOSE_MS = 200;
/** 兜底收尾余量（ms）：隐藏标签页或无真实过渡的测试环境不会发 transitionend，超时后仍可靠卸载。 */
const SETTLE_FALLBACK_PAD_MS = 80;

export interface CollapsePresenceState {
	/** 是否应留在 DOM 树中（展开态或收起过渡中为 true，收起结束后卸载为 false）。 */
	mounted: boolean;
	/** 当前目标开合态（直接映射到 `data-state` 驱动 CSS Grid 0fr ↔ 1fr 过渡）。 */
	state: "open" | "closed";
	/** 仅当从完全卸载态首次挂载打开时为 true，用于启用 `@starting-style`；初始即展开或收起中途折返时不重播从 0 起步。 */
	animateEntry: boolean;
	/** 已完成展开过渡进入稳态（允许把内层 overflow-hidden 切回 overflow-visible，保护子级 sticky / 焦点环 / 外溢指示线）。 */
	settledOpen: boolean;
	/** 挂在 `.collapse-motion` 根节点上的 transitionend 收尾回调。 */
	handleTransitionEnd: (event: TransitionEvent<HTMLDivElement>) => void;
}

/**
 * 折叠展开存在性状态机（CSS Grid 0fr ↔ 1fr 配套）：
 * - 初始关闭不挂 DOM，初始展开跳过多余入场动画；
 * - 收起时保留子节点播放 200ms 收缩过渡，动画结束（或超时兜底）再卸载；
 * - 收起中途再次展开立即取消卸载并从当前中间高度平滑折返；
 * - 兼容 React 19 StrictMode 与单遍测试沙箱宿主。
 */
export function useCollapsePresence(open: boolean, options: { openMs?: number; closeMs?: number; disabled?: boolean } = {}): CollapsePresenceState {
	const openMs = options.openMs ?? COLLAPSE_OPEN_MS;
	const closeMs = options.closeMs ?? COLLAPSE_CLOSE_MS;
	const disabled = Boolean(options.disabled);

	const [prevOpen, setPrevOpen] = useState(open);
	const [closing, setClosing] = useState(false);
	const [entering, setEntering] = useState(false);
	const [animateEntry, setAnimateEntry] = useState(false);

	let nextClosing = closing;
	let nextEntering = entering;
	let nextAnimateEntry = animateEntry;

	if (!disabled && open !== prevOpen) {
		setPrevOpen(open);
		if (open) {
			nextAnimateEntry = !closing;
			nextClosing = false;
			nextEntering = true;
		} else {
			nextAnimateEntry = false;
			nextEntering = false;
			nextClosing = true;
		}
		setAnimateEntry(nextAnimateEntry);
		setClosing(nextClosing);
		setEntering(nextEntering);
	}

	const mounted = open || nextClosing;
	const state: "open" | "closed" = open ? "open" : "closed";
	const settledOpen = open && !nextEntering;

	useEffect(() => {
		if (disabled || !nextEntering) return;
		const timer = setTimeout(() => {
			setEntering(false);
			setAnimateEntry(false);
		}, openMs + SETTLE_FALLBACK_PAD_MS);
		return () => clearTimeout(timer);
	}, [disabled, nextEntering, openMs]);

	useEffect(() => {
		if (disabled || !nextClosing) return;
		const timer = setTimeout(() => {
			setClosing(false);
		}, closeMs + SETTLE_FALLBACK_PAD_MS);
		return () => clearTimeout(timer);
	}, [disabled, nextClosing, closeMs]);

	const handleTransitionEnd = useCallback(
		(event: TransitionEvent<HTMLDivElement>) => {
			if (disabled || event.target !== event.currentTarget || event.propertyName !== "grid-template-rows") return;
			if (open) {
				setEntering(false);
				setAnimateEntry(false);
			} else {
				setClosing(false);
			}
		},
		[disabled, open],
	);

	return {
		mounted,
		state,
		animateEntry: nextAnimateEntry,
		settledOpen,
		handleTransitionEnd,
	};
}

export interface CollapseMotionProps {
	open: boolean;
	children: ReactNode;
	/** 已有外部 presence 状态机时直接复用（如 ProcessGroupStep 需在收起动画期间保留虚拟行数据）。 */
	presence?: CollapsePresenceState;
	/** 外层 grid 包装类名（默认包含 min-w-0 shrink-0）。 */
	className?: string;
	/** 内层 flow-root 包装类名（承载原内容容器的间距/边框类，随 0fr ↔ 1fr 一同伸缩）。 */
	contentClassName?: string;
	/** 展开稳态是否释放 overflow-hidden 为 overflow-visible（用于含 sticky 吸顶、负偏移线或外溢光带的子树）。 */
	overflowVisibleWhenOpen?: boolean;
	id?: string;
	"data-testid"?: string;
}

/**
 * 共享平滑折叠展开容器：CSS Grid 0fr ↔ 1fr 真高度过渡 + 透明度 + 轻位移，
 * 未打开零挂载、收起播完再卸载、流式增高免 ResizeObserver 抖动。
 */
export function CollapseMotion(props: CollapseMotionProps) {
	const internalPresence = useCollapsePresence(props.open, { disabled: Boolean(props.presence) });
	const presence = props.presence ?? internalPresence;
	if (!presence.mounted) return null;

	const isClosed = presence.state === "closed";
	const innerOverflow = props.overflowVisibleWhenOpen && presence.settledOpen ? "overflow-visible" : "overflow-hidden";

	return (
		<div
			id={props.id}
			data-testid={props["data-testid"]}
			data-collapse-motion=""
			data-state={presence.state}
			data-animate={presence.animateEntry ? "true" : "false"}
			aria-hidden={isClosed || undefined}
			inert={isClosed || undefined}
			onTransitionEnd={presence.handleTransitionEnd}
			className={cn("collapse-motion min-w-0 shrink-0", isClosed && "pointer-events-none", props.className)}
		>
			{/* .collapse-motion-inner 是 grid item，必须保持零 margin/padding/border 才能随 0fr 严格缩到 0px；
			    调用方传入的 contentClassName（常带外边距/内边距/边框）包在内部 flow-root 内容盒里，彻底消除卸载末帧跳动。 */}
			<div data-state={presence.state} data-animate={presence.animateEntry ? "true" : "false"} className={cn("collapse-motion-inner", innerOverflow)}>
				{props.contentClassName ? <div className={props.contentClassName}>{props.children}</div> : props.children}
			</div>
		</div>
	);
}

/** 按当前实际行高估算固定行数（如 line-clamp-8）的像素高度；读不到有效值时回退缓存值。 */
function estimateClampedPx(el: HTMLElement, lines: number, fallback: number | null): number | null {
	if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
		const computed = window.getComputedStyle(el);
		const padTop = Number.parseFloat(computed.paddingTop) || 0;
		const padBottom = Number.parseFloat(computed.paddingBottom) || 0;
		const lineHeight = Number.parseFloat(computed.lineHeight);
		if (Number.isFinite(lineHeight) && lineHeight > 0) {
			return Math.round(lineHeight * lines + padTop + padBottom);
		}
		const fontSize = Number.parseFloat(computed.fontSize);
		if (Number.isFinite(fontSize) && fontSize > 0) {
			return Math.round(fontSize * 1.5 * lines + padTop + padBottom);
		}
	}
	return fallback;
}

type ClampAnimState = {
	phase: "idle" | "expanding" | "collapsing";
	maxHeight: number | undefined;
	targetHeight: number | undefined;
	active: boolean;
};

const CLAMP_IDLE: ClampAnimState = { phase: "idle", maxHeight: undefined, targetHeight: undefined, active: false };

/**
 * 固定行数折叠（line-clamp-N）↔ 完整展开的平滑 max-height 过渡：
 * - 稳态折叠保持原生 line-clamp 省略号与 ResizeObserver 溢出检测；
 * - 展开/收起过渡期间暂卸 line-clamp，用精确像素 max-height 驱动 280ms / 240ms 平滑伸缩，
 *   结束即清除 inline max-height（收起后无缝恢复 line-clamp，0 像素跳变）。
 */
export function useClampedHeightTransition(options: { expanded: boolean; lines: number; elementRef: RefObject<HTMLElement | null> }) {
	const { expanded, lines, elementRef } = options;
	const [anim, setAnim] = useState<ClampAnimState>(CLAMP_IDLE);
	const collapsedHeightRef = useRef<number | null>(null);
	const rafRef = useRef<number | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearScheduled = useCallback(() => {
		if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
		}
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	useEffect(() => clearScheduled, [clearScheduled]);

	const finish = useCallback(() => {
		clearScheduled();
		setAnim(CLAMP_IDLE);
	}, [clearScheduled]);

	const prepareToggle = useCallback(
		(nextExpanded: boolean) => {
			clearScheduled();
			const el = elementRef.current;
			if (!el) {
				setAnim(CLAMP_IDLE);
				return;
			}
			const currentHeight = Math.round(el.getBoundingClientRect().height);
			// 超过一屏的高度插值会在整个过渡期反复排版，读者也无法追踪屏外终点。
			const viewport = el.ownerDocument?.documentElement.clientHeight;
			if (currentHeight <= 0 || (viewport && el.scrollHeight > viewport)) {
				setAnim(CLAMP_IDLE);
				return;
			}
			if (nextExpanded) {
				if (anim.phase === "idle") collapsedHeightRef.current = currentHeight;
				setAnim({ phase: "expanding", maxHeight: currentHeight, targetHeight: undefined, active: false });
			} else {
				// 优先使用展开前在折叠稳态实测的像素高度，确保 transitionend 恢复 line-clamp 时 0 像素跳变。
				const target = collapsedHeightRef.current ?? estimateClampedPx(el, lines, null);
				if (target === null || currentHeight <= target + 1) {
					setAnim(CLAMP_IDLE);
					return;
				}
				setAnim({ phase: "collapsing", maxHeight: currentHeight, targetHeight: target, active: false });
			}
		},
		[anim.phase, clearScheduled, elementRef, lines],
	);

	useLayoutEffect(() => {
		if (anim.phase === "idle" || anim.active) return;
		const el = elementRef.current;
		if (!el) {
			finish();
			return;
		}
		const target = anim.phase === "expanding" ? Math.round(el.scrollHeight) : anim.targetHeight;
		if (target === undefined || anim.maxHeight === undefined || Math.abs(target - anim.maxHeight) <= 1) {
			finish();
			return;
		}
		const duration = anim.phase === "expanding" ? COLLAPSE_OPEN_MS : COLLAPSE_CLOSE_MS;
		// 强制浏览器提交起始 maxHeight，下一帧切到目标值触发平滑过渡。
		void el.offsetHeight;
		if (typeof requestAnimationFrame === "function") {
			rafRef.current = requestAnimationFrame(() => {
				rafRef.current = null;
				setAnim((prev) => (prev.phase === "idle" ? prev : { ...prev, maxHeight: target, active: true }));
			});
		} else {
			setAnim((prev) => (prev.phase === "idle" ? prev : { ...prev, maxHeight: target, active: true }));
		}
		timerRef.current = setTimeout(finish, duration + SETTLE_FALLBACK_PAD_MS);
	}, [anim.active, anim.maxHeight, anim.phase, anim.targetHeight, elementRef, finish]);

	const onTransitionEnd = useCallback(
		(event: TransitionEvent<HTMLElement>) => {
			if (event.target !== event.currentTarget || event.propertyName !== "max-height") return;
			finish();
		},
		[finish],
	);

	const animating = anim.phase !== "idle";
	const clamped = !expanded && !animating;
	const style: CSSProperties | undefined = animating && anim.maxHeight !== undefined ? { maxHeight: `${anim.maxHeight}px`, overflow: "hidden" } : undefined;
	const className = anim.active ? (anim.phase === "expanding" ? "clamp-height-motion-open" : "clamp-height-motion-close") : "";

	return { clamped, animating, style, className, onTransitionEnd, prepareToggle };
}
