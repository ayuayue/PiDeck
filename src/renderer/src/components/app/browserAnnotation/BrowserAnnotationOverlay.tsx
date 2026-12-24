import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { describeBrowserAnnotationTarget } from "../../../../../shared/browserAnnotation";
import { BROWSER_ANNOTATION_LIMITS, type BrowserAnnotationRect } from "../../../../../shared/types/browserAnnotation";
import type { UseBrowserAnnotationsReturn } from "./useBrowserAnnotations";

type OverlayBox = { left: number; top: number; width: number; height: number };

/** 判定当前按键是否应被批注选取态接管：绝不劫持聊天输入框、地址栏、托盘编辑或菜单/弹窗焦点。 */
export function shouldHandleAnnotationPickKey(target: EventTarget | null, overlayEl: HTMLElement | null): boolean {
	if (!target || typeof (target as Node).nodeType !== "number") return false;
	const el = (target as Node).nodeType === 1 ? (target as Element) : (target as Node).parentElement;
	if (!el) return false;
	if (typeof el.closest === "function") {
		if (el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
		if (el.closest("[data-browser-annotation-tray]")) return false;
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
	const { phase, hover, draft, pageInfo, scrollBy, moveHover, beginCommentAt, beginRegionDraft, beginCommentFromHover, hoverAt, clearHover, cancelDraft } = annotation;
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
		if (phase === "picking") overlayRef.current?.focus({ preventScroll: true });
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
			wheelPendingRef.current = {
				x: point.x,
				y: point.y,
				deltaX: (prev?.deltaX ?? 0) + event.deltaX * factor,
				deltaY: (prev?.deltaY ?? 0) + event.deltaY * factor,
			};
			if (wheelFrameRef.current === null) {
				wheelFrameRef.current = requestAnimationFrame(flushWheel);
			}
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
		if (phase !== "picking") return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (!shouldHandleAnnotationPickKey(event.target, overlayRef.current)) return;
			if (event.key === "ArrowUp") {
				event.preventDefault();
				void moveHover("parent");
			} else if (event.key === "ArrowDown") {
				event.preventDefault();
				void moveHover("child");
			} else if (event.key === "Enter") {
				event.preventDefault();
				void beginCommentFromHover();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [phase, moveHover, beginCommentFromHover]);

	const viewportWidth = pageInfo?.viewport.width ?? box.width;
	const viewportHeight = pageInfo?.viewport.height ?? box.height;
	const scaleX = viewportWidth > 0 ? box.width / viewportWidth : 1;
	const scaleY = viewportHeight > 0 ? box.height / viewportHeight : 1;
	const hoverRect = hover
		? {
				left: Math.max(0, hover.rect.x * scaleX),
				top: Math.max(0, hover.rect.y * scaleY),
				width: Math.max(0, Math.min(box.width, (hover.rect.x + hover.rect.width) * scaleX) - Math.max(0, hover.rect.x * scaleX)),
				height: Math.max(0, Math.min(box.height, (hover.rect.y + hover.rect.height) * scaleY) - Math.max(0, hover.rect.y * scaleY)),
			}
		: null;
	const hoverLabel = hover ? `${hover.tag}${hover.name ? ` · ${truncateLabel(hover.name)}` : ""}` : "";

	const popoverStyle = (() => {
		if (!draft) return null;
		const width = Math.min(320, Math.max(180, box.width - 16));
		const targetLeft = draft.target.rect.x * scaleX;
		const targetBottom = (draft.target.rect.y + draft.target.rect.height) * scaleY;
		const estimatedHeight = draft.includeScreenshot ? 210 : 180;
		const left = Math.min(Math.max(8, targetLeft), Math.max(8, box.width - width - 8));
		const top = Math.min(Math.max(8, targetBottom + 8), Math.max(8, box.height - estimatedHeight - 8));
		return { left, top, width };
	})();

	const active = phase !== "idle";

	return (
		<div className={`pointer-events-none absolute inset-0 ${phase === "commenting" ? "z-40" : "z-20"}`} data-browser-annotation-surface="">
			<div
				ref={overlayRef}
				tabIndex={active ? 0 : -1}
				aria-label={t("browser.annotation.overlayLabel")}
				data-browser-annotation-overlay=""
				data-phase={phase}
				className={`absolute ${phase === "commenting" ? "z-40" : "z-20"} rounded-sm outline-none ${active ? "pointer-events-auto" : "pointer-events-none"}`}
				style={{
					left: box.left,
					top: box.top,
					width: box.width,
					height: box.height,
					cursor: phase === "picking" ? "crosshair" : "default",
				}}
				onPointerDown={(event) => {
					if (event.button !== 0) return;
					event.preventDefault();
					if (phase === "commenting") {
						cancelDraft();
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
							const next: BrowserAnnotationRect = {
								x: Math.min(drag.startX, point.x),
								y: Math.min(drag.startY, point.y),
								width: Math.abs(point.x - drag.startX),
								height: Math.abs(point.y - drag.startY),
							};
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
						const rect: BrowserAnnotationRect = {
							x: Math.min(drag.startX, point.x),
							y: Math.min(drag.startY, point.y),
							width: Math.abs(point.x - drag.startX),
							height: Math.abs(point.y - drag.startY),
						};
						const pixelWidth = rect.width * box.width;
						const pixelHeight = rect.height * box.height;
						if (pixelWidth >= 5 && pixelHeight >= 5) void beginRegionDraft(rect);
						else void beginCommentAt(point.x, point.y);
						return;
					}
					if (point) void beginCommentAt(point.x, point.y);
				}}
				onPointerCancel={() => {
					dragRef.current = null;
					setDragRect(null);
				}}
				onPointerLeave={() => {
					if (!dragRef.current && phase === "picking") clearHover();
				}}
			>
				{phase === "picking" && hoverRect && hoverRect.width > 0 && hoverRect.height > 0 ? (
					<>
						<div className="pointer-events-none absolute rounded-sm border-2 border-[var(--color-accent)] bg-[var(--color-accent)]/10" style={{ left: hoverRect.left, top: hoverRect.top, width: hoverRect.width, height: hoverRect.height }} />
						<div
							className="pointer-events-none absolute max-w-[240px] truncate rounded bg-[var(--color-accent)] px-1.5 py-0.5 text-[11px] leading-4 font-medium text-white shadow-sm"
							style={{
								left: Math.min(hoverRect.left, Math.max(0, box.width - 180)),
								top: hoverRect.top >= 24 ? hoverRect.top - 22 : Math.min(box.height - 20, hoverRect.top + 2),
							}}
						>
							{hoverLabel}
						</div>
					</>
				) : null}
				{dragRect ? (
					<div
						className="pointer-events-none absolute rounded-sm border-2 border-dashed border-[var(--color-accent)] bg-[var(--color-accent)]/15"
						style={{
							left: dragRect.x * box.width,
							top: dragRect.y * box.height,
							width: dragRect.width * box.width,
							height: dragRect.height * box.height,
						}}
					/>
				) : null}
				{phase === "commenting" && draft && popoverStyle ? (
					<div
						className="pointer-events-auto absolute z-40 rounded-xl border border-border-subtle bg-bg-panel p-3 text-text-primary shadow-[var(--shadow-popover)]"
						data-browser-annotation-popover=""
						style={{ left: popoverStyle.left, top: popoverStyle.top, width: popoverStyle.width }}
						onPointerDown={(event) => event.stopPropagation()}
						onClick={(event) => event.stopPropagation()}
					>
						<div className="flex items-center justify-between gap-2 text-xs font-medium">
							<span className="shrink-0">{draft.target.kind === "element" ? t("browser.annotation.commentTitleElement") : t("browser.annotation.commentTitleRegion")}</span>
							<span className="min-w-0 truncate text-text-tertiary" title={describeBrowserAnnotationTarget(draft.target)}>
								{describeBrowserAnnotationTarget(draft.target)}
							</span>
						</div>
						<textarea
							autoFocus
							rows={3}
							maxLength={BROWSER_ANNOTATION_LIMITS.maxCommentChars}
							value={draft.comment}
							disabled={draft.saving}
							placeholder={t("browser.annotation.commentPlaceholder")}
							data-browser-annotation-comment=""
							className="mt-2 w-full resize-y rounded-md border border-border-subtle bg-bg-input px-2 py-1.5 text-sm text-text-primary outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
							onChange={(event) => annotation.updateDraftComment(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Escape") {
									event.preventDefault();
									event.stopPropagation();
									annotation.cancelDraft();
								} else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
									event.preventDefault();
									void annotation.saveDraft();
								}
							}}
						/>
						<label className="mt-2 flex cursor-pointer items-start gap-1.5 text-xs text-text-secondary">
							<input type="checkbox" checked={draft.includeScreenshot} disabled={draft.saving} onChange={(event) => annotation.setDraftIncludeScreenshot(event.target.checked)} className="mt-0.5 accent-[var(--color-accent)]" />
							<span className="min-w-0">
								<span className="block text-text-primary">{t("browser.annotation.attachScreenshot")}</span>
								<span className="mt-0.5 block text-[11px] text-text-tertiary">{t("browser.annotation.attachScreenshotHint")}</span>
							</span>
						</label>
						{draft.error ? <div className="mt-1 text-xs text-red-500">{draft.error}</div> : null}
						<div className="mt-2 flex items-center justify-end gap-1.5">
							<Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={draft.saving} onClick={annotation.cancelDraft}>
								{t("browser.annotation.cancel")}
							</Button>
							<Button type="button" size="sm" className="h-7 gap-1 px-2 text-xs" data-browser-annotation-save="" disabled={draft.saving || !draft.comment.trim()} onClick={() => void annotation.saveDraft()}>
								{draft.saving ? <LoaderCircle className="animate-pideck-spin" size={12} aria-hidden="true" /> : null}
								{draft.saving ? t("browser.annotation.saving") : t("browser.annotation.save")}
							</Button>
						</div>
					</div>
				) : null}
			</div>
		</div>
	);
}
