import { useEffect, useRef, useState } from "react";
import { t } from "../../../i18n";
import type { BrowserAnnotationRect } from "../../../../../shared/types/browserAnnotation";
import { BrowserAnnotationActionPill, BrowserAnnotationCommentBubble } from "./BrowserAnnotationBubbles";
import type { UseBrowserAnnotationsReturn } from "./useBrowserAnnotations";

type OverlayBox = { left: number; top: number; width: number; height: number };

/** 判定当前按键是否应被批注选取态接管：绝不劫持聊天输入框、地址栏或弹出菜单焦点。 */
export function shouldHandleAnnotationPickKey(target: EventTarget | null, overlayEl: HTMLElement | null): boolean {
	if (!target || typeof (target as Node).nodeType !== "number") return false;
	const el = (target as Node).nodeType === 1 ? (target as Element) : (target as Node).parentElement;
	if (!el) return false;
	if (typeof el.closest === "function") {
		if (el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
		if (el.closest("[data-browser-annotation-popover]")) return false;
	}
	if (overlayEl && (target === overlayEl || overlayEl.contains(target as Node))) return true;
	const tag = el.tagName?.toLowerCase();
	return tag === "body" || tag === "html";
}

function clamp01(value: number): number {
	return Math.min(1, Math.max(0, value));
}

function truncateLabel(value: string, max = 28): string {
	const clean = value.replace(/\s+/g, " ").trim();
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** 宿主透明选择层：覆盖在 webview 上方接收鼠标，网页本身收不到批注模式下的点击。 */
export function BrowserAnnotationOverlay(props: { annotation: UseBrowserAnnotationsReturn; box: OverlayBox }) {
	const { annotation, box } = props;
	const { phase, hover, selection, draft, items, pageInfo, scrollBy, moveHover, selectTargetAt, selectTargetFromHover, selectRegion, openCommentFromSelection, quoteSelection, cancelSelection, openEditInPlace, hoverAt, clearHover, cancelDraft } = annotation;
	const overlayRef = useRef<HTMLDivElement | null>(null);
	const dragRef = useRef<{ pointerId: number; startX: number; startY: number; clientX: number; clientY: number; dragging: boolean; lastRect: BrowserAnnotationRect | null } | null>(null);
	const wheelPendingRef = useRef<{ x: number; y: number; deltaX: number; deltaY: number } | null>(null);
	const wheelFrameRef = useRef<number | null>(null);
	const [dragRect, setDragRect] = useState<BrowserAnnotationRect | null>(null);

	const pointFromEvent = (clientX: number, clientY: number): { x: number; y: number } | null => {
		const rect = overlayRef.current?.getBoundingClientRect();
		if (!rect || rect.width <= 0 || rect.height <= 0) return null;
		return { x: clamp01((clientX - rect.left) / rect.width), y: clamp01((clientY - rect.top) / rect.height) };
	};

	useEffect(() => {
		if (phase === "picking" || phase === "selected") overlayRef.current?.focus({ preventScroll: true });
		if (phase === "idle") {
			dragRef.current = null;
			setDragRect(null);
		}
	}, [phase]);

	useEffect(() => {
		if (phase === "idle") return;
		const element = overlayRef.current;
		if (!element) return;
		const flushWheel = () => {
			wheelFrameRef.current = null;
			const pending = wheelPendingRef.current;
			wheelPendingRef.current = null;
			if (!pending || phase !== "picking") return;
			void scrollBy(pending.x, pending.y, pending.deltaX, pending.deltaY);
		};
		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			if (phase !== "picking") return;
			const point = pointFromEvent(event.clientX, event.clientY);
			if (!point) return;
			const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.height : 1;
			const prev = wheelPendingRef.current;
			wheelPendingRef.current = { x: point.x, y: point.y, deltaX: (prev?.deltaX ?? 0) + event.deltaX * factor, deltaY: (prev?.deltaY ?? 0) + event.deltaY * factor };
			if (wheelFrameRef.current === null) wheelFrameRef.current = requestAnimationFrame(flushWheel);
		};
		element.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			element.removeEventListener("wheel", onWheel);
			if (wheelFrameRef.current !== null) {
				cancelAnimationFrame(wheelFrameRef.current);
				wheelFrameRef.current = null;
			}
			wheelPendingRef.current = null;
		};
	}, [phase, box.height, scrollBy]);

	useEffect(() => {
		if (phase !== "picking" && phase !== "selected") return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (!shouldHandleAnnotationPickKey(event.target, overlayRef.current)) return;
			if (phase === "picking") {
				if (event.key === "ArrowUp") {
					event.preventDefault();
					void moveHover("parent");
				} else if (event.key === "ArrowDown") {
					event.preventDefault();
					void moveHover("child");
				} else if (event.key === "Enter") {
					event.preventDefault();
					void selectTargetFromHover();
				}
			} else if (phase === "selected") {
				if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
					event.preventDefault();
					quoteSelection();
				} else if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key.toLowerCase() === "c" || event.key === "Enter")) {
					event.preventDefault();
					openCommentFromSelection();
				}
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [phase, moveHover, selectTargetFromHover, openCommentFromSelection, quoteSelection]);

	const viewportWidth = pageInfo?.viewport.width ?? box.width;
	const viewportHeight = pageInfo?.viewport.height ?? box.height;
	const scaleX = viewportWidth > 0 ? box.width / viewportWidth : 1;
	const scaleY = viewportHeight > 0 ? box.height / viewportHeight : 1;
	const toScreenRect = (rect: BrowserAnnotationRect) => {
		const left = Math.max(0, rect.x * scaleX);
		const top = Math.max(0, rect.y * scaleY);
		return { left, top, width: Math.max(0, Math.min(box.width, (rect.x + rect.width) * scaleX) - left), height: Math.max(0, Math.min(box.height, (rect.y + rect.height) * scaleY) - top) };
	};
	const hoverRect = hover ? toScreenRect(hover.rect) : null;
	const selectedRect = selection ? toScreenRect(selection.target.rect) : null;
	const hoverLabel = hover ? `${hover.tag}${hover.name ? ` · ${truncateLabel(hover.name)}` : ""}` : "";
	const active = phase !== "idle";
	const elevated = phase === "selected" || phase === "commenting";

	return (
		<div className={`pointer-events-none absolute inset-0 ${elevated ? "z-40" : "z-20"}`} data-browser-annotation-surface="">
			<div
				ref={overlayRef}
				tabIndex={active ? 0 : -1}
				aria-label={t("browser.annotation.overlayLabel")}
				data-browser-annotation-overlay=""
				data-phase={phase}
				className={`absolute ${elevated ? "z-40" : "z-20"} rounded-sm outline-none ${active ? "pointer-events-auto" : "pointer-events-none"}`}
				style={{ left: box.left, top: box.top, width: box.width, height: box.height, cursor: phase === "picking" ? "crosshair" : "default" }}
				onPointerDown={(event) => {
					if (event.button !== 0) return;
					event.preventDefault();
					if (phase === "commenting") {
						cancelDraft();
						return;
					}
					if (phase === "selected") {
						cancelSelection();
						return;
					}
					if (phase !== "picking") return;
					const point = pointFromEvent(event.clientX, event.clientY);
					if (!point) return;
					event.currentTarget.setPointerCapture?.(event.pointerId);
					dragRef.current = { pointerId: event.pointerId, startX: point.x, startY: point.y, clientX: event.clientX, clientY: event.clientY, dragging: false, lastRect: null };
					setDragRect(null);
					clearHover();
				}}
				onPointerMove={(event) => {
					if (phase !== "picking") return;
					const drag = dragRef.current;
					if (drag && drag.pointerId === event.pointerId) {
						const distance = Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY);
						if (!drag.dragging && distance >= 6) drag.dragging = true;
						if (drag.dragging) {
							const point = pointFromEvent(event.clientX, event.clientY);
							if (!point) return;
							const next: BrowserAnnotationRect = { x: Math.min(drag.startX, point.x), y: Math.min(drag.startY, point.y), width: Math.abs(point.x - drag.startX), height: Math.abs(point.y - drag.startY) };
							drag.lastRect = next;
							setDragRect(next);
						}
						return;
					}
					const point = pointFromEvent(event.clientX, event.clientY);
					if (point) hoverAt(point.x, point.y);
				}}
				onPointerUp={(event) => {
					const drag = dragRef.current;
					if (!drag || drag.pointerId !== event.pointerId) return;
					dragRef.current = null;
					setDragRect(null);
					event.currentTarget.releasePointerCapture?.(event.pointerId);
					if (phase !== "picking") return;
					const point = pointFromEvent(event.clientX, event.clientY);
					if (drag.dragging) {
						if (!point) return;
						const rect: BrowserAnnotationRect = { x: Math.min(drag.startX, point.x), y: Math.min(drag.startY, point.y), width: Math.abs(point.x - drag.startX), height: Math.abs(point.y - drag.startY) };
						if (rect.width * box.width >= 5 && rect.height * box.height >= 5) void selectRegion(rect);
						else void selectTargetAt(point.x, point.y);
						return;
					}
					if (point) void selectTargetAt(point.x, point.y);
				}}
				onPointerCancel={() => {
					dragRef.current = null;
					setDragRect(null);
				}}
				onPointerLeave={() => {
					if (!dragRef.current && phase === "picking") clearHover();
				}}
			>
				{phase === "picking"
					? items
							.filter((item) => !item.stale && item.index > 0)
							.map((item) => {
								const left = Math.max(2, (item.target.rect.x + item.target.rect.width - 9) * scaleX);
								const top = Math.max(2, (item.target.rect.y - 9) * scaleY);
								return (
									<button
										key={item.id}
										type="button"
										data-browser-annotation-pin={item.id}
										title={item.comment}
										className="group pointer-events-auto absolute z-30 flex h-[18px] min-w-[18px] cursor-pointer items-center justify-center rounded-full border-[1.5px] border-[var(--color-text-inverse)] bg-primary px-1 text-micro font-semibold leading-none text-primary-foreground shadow-sm transition-transform hover:scale-110"
										style={{ left, top }}
										onPointerDown={(event) => event.stopPropagation()}
										onPointerUp={(event) => event.stopPropagation()}
										onClick={(event) => {
											event.stopPropagation();
											void openEditInPlace(item.id);
										}}
									>
										<span>{item.index}</span>
										<span className="pointer-events-none absolute top-1/2 left-[22px] max-w-[200px] -translate-y-1/2 truncate rounded-md bg-primary/92 px-1.5 py-0.5 text-micro font-medium text-primary-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100">{item.comment}</span>
									</button>
								);
							})
					: null}
				{phase === "picking" && hoverRect && hoverRect.width > 0 && hoverRect.height > 0 ? (
					<>
						<div className="pointer-events-none absolute rounded-sm border-2 border-[var(--color-accent)] bg-[var(--color-accent)]/10" style={{ left: hoverRect.left, top: hoverRect.top, width: hoverRect.width, height: hoverRect.height }} />
						<div
							className="pointer-events-none absolute max-w-[240px] truncate rounded bg-[var(--color-accent)] px-1.5 py-0.5 text-micro leading-4 font-medium text-white shadow-sm"
							style={{ left: Math.min(hoverRect.left, Math.max(0, box.width - 180)), top: hoverRect.top >= 24 ? hoverRect.top - 22 : Math.min(box.height - 20, hoverRect.top + 2) }}
						>
							{hoverLabel}
						</div>
					</>
				) : null}
				{dragRect ? <div className="pointer-events-none absolute rounded-sm border-2 border-dashed border-[var(--color-accent)] bg-[var(--color-accent)]/15" style={{ left: dragRect.x * box.width, top: dragRect.y * box.height, width: dragRect.width * box.width, height: dragRect.height * box.height }} /> : null}
				{phase === "selected" && selection && selectedRect ? (
					<>
						<div className="pointer-events-none absolute rounded-sm border-2 border-[var(--color-accent)] bg-[var(--color-accent)]/10" style={{ left: selectedRect.left, top: selectedRect.top, width: selectedRect.width, height: selectedRect.height }} />
						<BrowserAnnotationActionPill rect={selection.target.rect} scaleX={scaleX} scaleY={scaleY} box={box} onComment={openCommentFromSelection} onQuote={quoteSelection} />
					</>
				) : null}
				{phase === "commenting" && draft ? (
					<BrowserAnnotationCommentBubble
						draft={draft}
						scaleX={scaleX}
						scaleY={scaleY}
						box={box}
						onCommentChange={annotation.updateDraftComment}
						onToggleScreenshot={() => annotation.setDraftIncludeScreenshot(!draft.includeScreenshot)}
						onCancel={annotation.cancelDraft}
						onSave={() => void annotation.saveDraft()}
						onDelete={draft.editingId ? () => annotation.removeAnnotation(draft.editingId!) : undefined}
					/>
				) : null}
			</div>
		</div>
	);
}
