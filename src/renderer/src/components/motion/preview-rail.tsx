"use client";
// beui.dev/components/motion/preview-rail
//
// PiDeck 本地扩展（仅 6 条；`npx shadcn add @beui/preview-rail --overwrite` 会整份覆盖，
// 覆盖后照此重施即可，tests/outlineRailContract.test.mjs 会在覆盖后变红报警）：
// 1. `muted`：未加载目标的刻度淡一档（对齐 dsh TurnNavigator 的 markUnloaded）；
// 2. 预览卡只渲染一张、按刻度算 top 绝对定位（官方版为对齐渲染了 N 个占位格子，DOM 减半）；
// 3. 预览卡垂直位置用纯计算 + 钳制（`resolveCardTop`），不量 DOM——本组件在 PiDeck 的
//    挂载点传了 `min-h-0`，导轨高度恰好等于 `条数 × itemSize`，与卡片容器高度一致；
// 4. 预览卡在相邻刻度间移动补 140ms 过渡（官方版瞬移），减少动态偏好下关闭；
// 5. `role` 与标尺形态：贴边右/左对齐（按 previewSide）的圆头细胶囊，静止态仅当前活动项
//    以主题色突出，悬停/聚焦时才产生柔和邻域延展；用户/助手用长度与粗细区分；
// 6. 悬停不给每个刻度跑 JS 动画：刻度是 memo 子组件，宽高/色值走 CSS transition +
//    `[contain:layout_style]`，移入只重渲染指针邻域的几根；预览卡去掉了 layoutId/AnimatePresence
//    （FLIP + 等退出再进入的双重动画，跨刻度悬停会排队）。见 2026-11「移入动画卡顿」。

import { type MouseEvent, type PointerEvent, type ReactNode, memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import { useDismiss } from "@/lib/hooks/use-dismiss";
import { useHoverGesture } from "@/lib/hooks/use-hover-gesture";
import { useTapGesture } from "@/lib/hooks/use-tap-gesture";
import { cn } from "@/lib/utils";

export interface PreviewRailItem {
	id: string;
	label: string;
	ariaLabel?: string;
	description?: ReactNode;
	/** [PiDeck local] 目标尚未加载（点击需先补页）：刻度淡一档，避免误当成「点了立刻跳」。 */
	muted?: boolean;
	/** [PiDeck local] 消息角色：用户刻度更宽更深，助手刻度更细更淡。 */
	role?: "user" | "assistant";
	href?: string;
	target?: "_blank" | "_self" | "_parent" | "_top";
	rel?: string;
}

export interface PreviewRailProps {
	items: PreviewRailItem[];
	label?: string;
	orientation?: "vertical" | "horizontal";
	activeId?: string;
	defaultActiveId?: string;
	onActiveChange?: (id: string) => void;
	onItemSelect?: (item: PreviewRailItem) => void;
	renderPreview?: (item: PreviewRailItem) => ReactNode;
	showPreview?: boolean;
	previewSide?: "before" | "after";
	highlightActive?: boolean;
	itemSize?: number;
	children?: ReactNode;
	className?: string;
	railClassName?: string;
	previewContainerClassName?: string;
	previewClassName?: string;
}

/** 预览卡高度（px）：PiDeck 会话定位轴传的卡片类是 `h-20`，两者必须一致（有测试兜底）。 */
const PREVIEW_CARD_HEIGHT_PX = 80;

/**
 * [PiDeck local] 预览卡垂直位置：以所属刻度中心对齐卡片中心，再夹在导轨高度内。
 * 导轨高度 = `count × itemSize`（调用方传 `min-h-0`），所以是纯计算，不需要量 DOM。
 */
function resolveCardTop(index: number, itemSize: number, count: number): number {
	const maxTop = Math.max(0, count * itemSize - PREVIEW_CARD_HEIGHT_PX);
	const centered = index * itemSize + itemSize / 2 - PREVIEW_CARD_HEIGHT_PX / 2;
	return Math.max(0, Math.min(maxTop, centered));
}

function DefaultPreview({ item }: { item: PreviewRailItem }) {
	return (
		<div data-slot="preview-rail-card" className="rounded-xl border border-border/80 bg-bg-popover p-4 shadow-[var(--shadow-popover)]">
			<p data-slot="preview-rail-title" className="font-medium text-popover-foreground">
				{item.label}
			</p>
			{item.description ? (
				<div data-slot="preview-rail-description" className="mt-1 text-sm leading-6 text-muted-foreground">
					{item.description}
				</div>
			) : null}
		</div>
	);
}

type TickProximity = 0 | 1 | 2 | null;

/**
 * [PiDeck local] 按角色、当前激活态与指针邻近度计算整数像素刻度长度。
 * 用整数 px 宽度配合 `rounded-full` 替代 `scaleX`：既避免圆角被压扁成尖角，
 * 也消除亚像素缩放导致的灰糊边缘。
 */
function resolveTickLength(role: PreviewRailItem["role"], active: boolean, proximity: TickProximity): number {
	const [base, near2, near1, activeLen, target] = role === "user" ? [8, 10, 14, 16, 22] : role === "assistant" ? [6, 8, 11, 12, 16] : [6, 9, 12, 14, 18];
	const hoverLen = proximity === 0 ? target : proximity === 1 ? near1 : proximity === 2 ? near2 : base;
	return active ? Math.max(activeLen, hoverLen) : hoverLen;
}

type PreviewRailTickProps = {
	item: PreviewRailItem;
	itemSize: number;
	selected: boolean;
	active: boolean;
	proximity: TickProximity;
	isHorizontal: boolean;
	alignEnd: boolean;
	reduce: boolean;
	onPointerEnter: (item: PreviewRailItem, event: PointerEvent<HTMLElement>) => void;
	onPointerDown: (item: PreviewRailItem, event: PointerEvent<HTMLElement>) => void;
	onPointerCancel: () => void;
	onKeyDown: () => void;
	onFocus: (item: PreviewRailItem, currentTarget: HTMLElement) => void;
	onSelect: (item: PreviewRailItem, event: MouseEvent<HTMLElement>) => void;
};

/**
 * [PiDeck local] 一根刻度。
 *
 * 单独 memo：悬停只改变指针邻域（±2）刻度的 proximity，滚动只改变新旧活动项的 active，
 * 其余刻度的 props 全等。不 memo 时每次 pointerenter 都要重建全部刻度的 React 元素
 * 与样式（30~60 根），快速划过整列时就是用户看到的「移入卡顿」。
 */
const PreviewRailTick = memo(function PreviewRailTick({ item, itemSize, selected, active, proximity, isHorizontal, alignEnd, reduce, onPointerEnter, onPointerDown, onPointerCancel, onKeyDown, onFocus, onSelect }: PreviewRailTickProps) {
	const lengthPx = resolveTickLength(item.role, active, proximity);
	// 用户/助手用粗细与长度区分：用户 2px 胶囊、助手 1.5px 细线；目录占位项无 role 保持 2px 短胶囊。
	const tickThicknessClass = isHorizontal ? (item.role === "assistant" ? "w-[1.5px]" : "w-[2px]") : item.role === "assistant" ? "h-[1.5px]" : "h-[2px]";
	// 色彩阶梯：活动轮始终保持主题主色（不被悬停其他项淹没），指针目标项高对比前景色，
	// 邻域柔顺渐变，静止普通项轻盈克制。
	const tickColorClass = active
		? "bg-primary"
		: proximity === 0
			? "bg-foreground"
			: proximity === 1
				? "bg-foreground/50"
				: proximity === 2
					? "bg-foreground/34"
					: item.role === "user"
						? "bg-foreground/22 group-hover/rail:bg-foreground/32 group-focus-within/rail:bg-foreground/32"
						: item.role === "assistant"
							? "bg-foreground/15 group-hover/rail:bg-foreground/24 group-focus-within/rail:bg-foreground/24"
							: "bg-foreground/18 group-hover/rail:bg-foreground/28 group-focus-within/rail:bg-foreground/28";
	const tick = (
		<span
			data-slot="preview-rail-tick"
			aria-hidden="true"
			// CSS transition 而不是 motion spring；配合父项 contain: layout style，仅影响本根刻度，
			// 不触发时间线重排，同时保持整数像素与真圆角胶囊。
			style={isHorizontal ? { height: `${lengthPx}px` } : { width: `${lengthPx}px` }}
			className={cn("block shrink-0 rounded-full transition-[width,height,background-color,opacity] duration-150 ease-out", reduce && "transition-none", tickThicknessClass, tickColorClass)}
		/>
	);

	const sharedClassName = cn(
		"relative flex cursor-pointer [contain:layout_style] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-[var(--space-1)] focus-visible:ring-offset-background",
		isHorizontal ? "h-12 w-6 items-end justify-center" : cn("h-6 w-12 items-center", alignEnd ? "justify-end" : "justify-start"),
		item.muted && "opacity-60",
	);
	const sharedStyle = isHorizontal ? { width: itemSize } : { height: itemSize };

	if (item.href) {
		return (
			<a
				data-slot="preview-rail-item"
				href={item.href}
				target={item.target}
				rel={item.rel ?? (item.target === "_blank" ? "noreferrer noopener" : undefined)}
				aria-label={item.ariaLabel ?? item.label}
				aria-current={selected ? "page" : undefined}
				onPointerEnter={(event) => onPointerEnter(item, event)}
				onPointerDown={(event) => onPointerDown(item, event)}
				onPointerCancel={onPointerCancel}
				onKeyDown={onKeyDown}
				onFocus={(event) => onFocus(item, event.currentTarget)}
				onClick={(event) => onSelect(item, event)}
				style={sharedStyle}
				className={sharedClassName}
			>
				{tick}
			</a>
		);
	}

	return (
		<button
			data-slot="preview-rail-item"
			type="button"
			aria-label={item.ariaLabel ?? item.label}
			aria-current={selected ? "location" : undefined}
			onPointerEnter={(event) => onPointerEnter(item, event)}
			onPointerDown={(event) => onPointerDown(item, event)}
			onPointerCancel={onPointerCancel}
			onKeyDown={onKeyDown}
			onFocus={(event) => onFocus(item, event.currentTarget)}
			onClick={(event) => onSelect(item, event)}
			style={sharedStyle}
			className={sharedClassName}
		>
			{tick}
		</button>
	);
});

export function PreviewRail({
	items,
	label = "Section navigation",
	orientation = "vertical",
	activeId,
	defaultActiveId,
	onActiveChange,
	onItemSelect,
	renderPreview,
	showPreview = true,
	previewSide = "after",
	highlightActive = false,
	itemSize = 24,
	children,
	className,
	railClassName,
	previewContainerClassName,
	previewClassName,
}: PreviewRailProps) {
	const reduce = useReducedMotion();
	const rootRef = useRef<HTMLDivElement>(null);
	const [internalActiveId, setInternalActiveId] = useState(defaultActiveId ?? items[0]?.id ?? "");
	const [hoveredId, setHoveredId] = useState<string | null>(null);
	// A finger cannot hover, so a tap lights the tick instead. Kept apart from
	// the hovered one: they end in different ways, and a stray mouse move must
	// not clear a tick the keyboard or a tap chose.
	const [pinnedId, setPinnedId] = useState<string | null>(null);
	const [focusedId, setFocusedId] = useState<string | null>(null);
	// A click carries no pointerType, so the pointerdown before it is what says
	// whether the activation was a tap. Keyboard activation has none at all.
	const tap = useTapGesture<boolean>();
	const hover = useHoverGesture();

	const clearPinned = useCallback(() => setPinnedId(null), []);

	// Handlers passed to the memoized ticks must keep the same identity across
	// renders; the values they read move through refs instead. Otherwise every
	// parent render (each scroll-driven activeId change) re-renders all ticks.
	const pinnedIdRef = useRef(pinnedId);
	const selectRef = useRef({ activeId, onActiveChange, onItemSelect });
	useLayoutEffect(() => {
		pinnedIdRef.current = pinnedId;
		selectRef.current = { activeId, onActiveChange, onItemSelect };
	});

	// The next tap outside the rail stands in for the pointer leaving it. The
	// card is a preview, so that tap passes through to whatever it landed on.
	useDismiss(pinnedId !== null, clearPinned, rootRef);

	const requestedActiveId = activeId ?? internalActiveId;
	const selectedId = items.some((item) => item.id === requestedActiveId) ? requestedActiveId : (items[0]?.id ?? "");
	const displayedId = hoveredId ?? pinnedId ?? focusedId ?? "";
	// 指针邻域波纹与预览卡都只跟「真正指向的那一项」（displayedId）：
	// 静止态不给活动刻度周围画梯形裙边，卡片也不在未悬停时常显（2026-10 用户反馈）。
	const previewIndex = displayedId ? items.findIndex((item) => item.id === displayedId) : -1;
	const previewItem = previewIndex >= 0 ? items[previewIndex] : undefined;
	const rowTemplate = items.length ? `repeat(${items.length}, ${itemSize}px)` : undefined;
	const isHorizontal = orientation === "horizontal";
	const alignEnd = previewSide === "before";

	const handlePointerEnter = useCallback(
		(item: PreviewRailItem, event: PointerEvent<HTMLElement>) => {
			if (hover.enter(event)) setHoveredId(item.id);
		},
		[hover],
	);
	const handlePointerDown = useCallback(
		(item: PreviewRailItem, event: PointerEvent<HTMLElement>) => {
			tap.start(event, pinnedIdRef.current === item.id);
			setFocusedId(null);
		},
		[tap],
	);
	// A gesture the platform takes away sends no click, and a key press starts
	// an activation that never had a pointer behind it: either one leaves a
	// record the next click would read as a tap of its own.
	const dropGesture = useCallback(() => tap.drop(), [tap]);
	const handleFocus = useCallback((item: PreviewRailItem, currentTarget: HTMLElement) => {
		if (currentTarget.matches(":focus-visible")) {
			setFocusedId(item.id);
		}
	}, []);
	const handleSelect = useCallback(
		(item: PreviewRailItem, event: MouseEvent<HTMLElement>) => {
			const gesture = tap.take();
			const tapped = gesture !== null && gesture.pointerType !== "mouse";

			if (tapped) {
				// A link would otherwise show its preview and leave the page in the
				// same tap, so the card is never read: the first tap lights the tick,
				// the second follows the link.
				if (item.href && !gesture.state) {
					event.preventDefault();
					setPinnedId(item.id);
					return;
				}
				setPinnedId(item.id);
			}

			const { activeId: currentActiveId, onActiveChange: currentOnActiveChange, onItemSelect: currentOnItemSelect } = selectRef.current;
			if (currentActiveId === undefined) setInternalActiveId(item.id);
			currentOnActiveChange?.(item.id);
			currentOnItemSelect?.(item);
		},
		[tap],
	);

	return (
		<div
			ref={rootRef}
			onBlur={(event) => {
				// Both tick sources leave with the focus: a tap does not always land
				// focus, but when it does, tabbing away must not strand the card.
				if (!event.currentTarget.contains(event.relatedTarget)) {
					setFocusedId(null);
					setPinnedId(null);
				}
			}}
			className={cn("isolate relative flex w-full overflow-visible", isHorizontal ? "min-h-64 flex-col items-center justify-center" : "min-h-80", className)}
		>
			<nav
				aria-label={label}
				onPointerLeave={(event) => {
					// A touch pointer leaves on lift, which would clear the tick the tap
					// just chose — that one is cleared by the outside tap instead.
					if (hover.leave(event)) setHoveredId(null);
				}}
				style={isHorizontal ? { gridTemplateColumns: rowTemplate } : { gridTemplateRows: rowTemplate }}
				className={cn("group/rail relative z-10 grid shrink-0", isHorizontal ? "h-12 w-fit max-w-full self-center justify-center" : "w-12 content-center", railClassName)}
			>
				{items.map((item, index) => {
					const selected = item.id === selectedId;
					const active = highlightActive && selected;
					const distance = previewIndex < 0 ? Number.POSITIVE_INFINITY : Math.abs(index - previewIndex);
					const proximity: TickProximity = distance === 0 ? 0 : distance === 1 ? 1 : distance === 2 ? 2 : null;

					return (
						<PreviewRailTick
							key={item.id}
							item={item}
							itemSize={itemSize}
							selected={selected}
							active={active}
							proximity={proximity}
							isHorizontal={isHorizontal}
							alignEnd={alignEnd}
							reduce={reduce === true}
							onPointerEnter={handlePointerEnter}
							onPointerDown={handlePointerDown}
							onPointerCancel={dropGesture}
							onKeyDown={dropGesture}
							onFocus={handleFocus}
							onSelect={handleSelect}
						/>
					);
				})}
			</nav>

			{showPreview && previewItem ? (
				<div aria-hidden="true" className={cn("pointer-events-none absolute z-50", isHorizontal ? "top-1/2 left-1/2 h-5 max-w-full -translate-x-1/2 -translate-y-1/2" : previewSide === "before" ? "inset-y-0 right-16 left-4" : "inset-y-0 right-4 left-16", previewContainerClassName)}>
					<div
						style={isHorizontal ? { left: previewIndex * itemSize + itemSize / 2 } : { top: `${resolveCardTop(previewIndex, itemSize, items.length)}px` }}
						// 卡片内容不再做进场/退场动画：移动本身已经有 140ms 的 top 过渡，再叠一层
						// FLIP + 「等退出再进入」会让快速划过整列时卡片排队追不上指针。
						className={cn("absolute", !reduce && !isHorizontal && "transition-[top] duration-[140ms] ease-out", isHorizontal ? "bottom-12 w-72 -translate-x-1/2" : cn("w-full max-w-sm", previewSide === "before" ? "right-0" : "left-0"), previewClassName)}
					>
						{renderPreview ? renderPreview(previewItem) : <DefaultPreview item={previewItem} />}
					</div>
				</div>
			) : null}

			{children ? <div className="min-h-0 min-w-0 flex-1">{children}</div> : null}
		</div>
	);
}
