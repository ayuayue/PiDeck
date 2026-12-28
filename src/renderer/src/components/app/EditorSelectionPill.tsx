import { useCallback, useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlus, MessageSquareText, Quote } from "lucide-react";
import { formatLineRangeBadge } from "../../utils/pierreDiffsSetup";
import { computeToolbarPosition } from "../session/timeline/selectionToolbarPolicy";
import { t } from "../../i18n";

export type SelectionPillState = {
	top: number;
	left: number;
	startLine: number;
	endLine: number;
	side?: "additions" | "deletions";
};

export type ShadowSelectionRange = {
	startLine: number;
	endLine: number;
	side?: "additions" | "deletions";
	rect: { left: number; top: number; width: number; height: number };
};

const PILL_WIDTH = 220;
const PILL_WIDTH_WITH_ANNOTATE = 280;
const PILL_HEIGHT = 32;

type SelectionWithComposed = Selection & {
	getComposedRanges?: (optionsOrRoot: { shadowRoots: ShadowRoot[] } | ShadowRoot) => Array<{
		collapsed: boolean;
		startContainer: Node;
		endContainer: Node;
	}>;
};

type ShadowRootWithSelection = ShadowRoot & {
	getSelection?: () => Selection | null;
};

function findDataLineElement(node: Node | null): Element | null {
	let current: Node | null = node;
	while (current) {
		if (current.nodeType === 1) {
			const el = current as Element;
			if (typeof el.closest === "function") return el.closest("[data-line]");
			return el.hasAttribute?.("data-line") ? el : null;
		}
		current = current.parentNode;
	}
	return null;
}

function findDataLineNumber(node: Node | null): number | null {
	const lineEl = findDataLineElement(node);
	if (!lineEl) return null;
	const parsed = Number(lineEl.getAttribute("data-line"));
	return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function getActiveShadowRange(shadowRoot: ShadowRoot): { collapsed: boolean; startContainer: Node; endContainer: Node } | null {
	const selection = (typeof document !== "undefined" ? document.getSelection() : null) as SelectionWithComposed | null;
	if (selection && typeof selection.getComposedRanges === "function") {
		try {
			const ranges = selection.getComposedRanges({ shadowRoots: [shadowRoot] });
			if (ranges?.[0]) return ranges[0];
		} catch {
			try {
				const legacyRanges = selection.getComposedRanges(shadowRoot);
				if (legacyRanges?.[0]) return legacyRanges[0];
			} catch {
				// 回退至 shadowRoot.getSelection / selection.getRangeAt
			}
		}
	}
	const shadowSel = (shadowRoot as ShadowRootWithSelection).getSelection?.();
	if (shadowSel && shadowSel.rangeCount > 0) {
		const range = shadowSel.getRangeAt(0);
		return { collapsed: range.collapsed, startContainer: range.startContainer, endContainer: range.endContainer };
	}
	if (selection && selection.rangeCount > 0) {
		const range = selection.getRangeAt(0);
		return { collapsed: range.collapsed, startContainer: range.startContainer, endContainer: range.endContainer };
	}
	return null;
}

/** 从 @pierre/diffs 的 Shadow DOM 读取正文划选对应的 1 起行号范围及锚点矩形。 */
export function extractShadowSelectionLineRange(host: HTMLElement): ShadowSelectionRange | null {
	const shadowRoot = host.querySelector("diffs-container")?.shadowRoot;
	if (!shadowRoot) return null;
	const range = getActiveShadowRange(shadowRoot);
	if (!range || range.collapsed) return null;
	const rawStart = findDataLineNumber(range.startContainer);
	const rawEnd = findDataLineNumber(range.endContainer);
	if (rawStart === null || rawEnd === null) return null;
	const startLine = Math.min(rawStart, rawEnd);
	const endLine = Math.max(rawStart, rawEnd);
	// 优先取实际选区端点所在列的 [data-line]，避免分栏 Diff 右侧划选时误锚定到左侧列。
	const anchorContainer = rawEnd >= rawStart ? range.endContainer : range.startContainer;
	const anchorEl = findDataLineElement(anchorContainer);
	const side: "additions" | "deletions" | undefined = anchorEl?.getAttribute?.("data-line-type") === "change-deletion" || Boolean(anchorEl?.closest?.("[data-deletions]")) ? "deletions" : undefined;
	const rect = (anchorEl && typeof anchorEl.getBoundingClientRect === "function" ? anchorEl.getBoundingClientRect() : null) ?? shadowRoot.querySelector<HTMLElement>(`[data-line="${endLine}"]`)?.getBoundingClientRect() ?? host.getBoundingClientRect();
	return { startLine, endLine, side, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } };
}

/** 统一托管只读文件与 Git Diff 的正文自由划选 / 行号选区浮条定位与收起生命周期。 */
export function useShadowTextSelectionPill(opts: { hostRef: RefObject<HTMLDivElement | null>; enabled: boolean; hasAnnotate?: boolean; onSelectRange?: (range: { startLine: number; endLine: number } | null) => void }) {
	const { hostRef, enabled, hasAnnotate = false, onSelectRange } = opts;
	const [pill, setPill] = useState<SelectionPillState | null>(null);

	const showPillForRange = useCallback(
		(startLine: number, endLine: number, anchorRect?: { left: number; top: number; width: number; height: number }, side?: "deletions" | "additions") => {
			const host = hostRef.current;
			const normalizedStart = Math.min(startLine, endLine);
			const normalizedEnd = Math.max(startLine, endLine);
			const shadowRoot = host?.querySelector("diffs-container")?.shadowRoot;
			const sideLineRect = side ? shadowRoot?.querySelector<HTMLElement>(`[data-${side}] [data-line="${normalizedEnd}"]`)?.getBoundingClientRect() : undefined;
			const fallbackRect = sideLineRect ?? shadowRoot?.querySelector<HTMLElement>(`[data-line="${normalizedEnd}"]`)?.getBoundingClientRect() ?? host?.getBoundingClientRect();
			const rect = anchorRect ?? fallbackRect;
			if (!rect) return;
			const pos = computeToolbarPosition({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, { width: window.innerWidth, height: window.innerHeight }, { width: hasAnnotate ? PILL_WIDTH_WITH_ANNOTATE : PILL_WIDTH, height: PILL_HEIGHT });
			setPill({ ...pos, startLine: normalizedStart, endLine: normalizedEnd, side });
		},
		[hasAnnotate, hostRef],
	);

	useEffect(() => {
		if (!enabled) {
			setPill(null);
			return;
		}
		let rafId = 0;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target instanceof Element ? event.target : null;
			if (target?.closest('[data-editor-selection-toolbar="true"]')) return;
			const composed = typeof event.composedPath === "function" ? event.composedPath() : [];
			if (composed.some((node) => node instanceof Element && node.matches('[data-editor-selection-toolbar="true"]'))) return;
			setPill(null);
		};
		const onPointerUp = (event: PointerEvent) => {
			const host = hostRef.current;
			if (!host) return;
			const composed = typeof event.composedPath === "function" ? event.composedPath() : [];
			if (composed.some((node) => node instanceof Element && node.matches('[data-editor-selection-toolbar="true"]'))) return;
			const insideHost = host.contains(event.target instanceof Node ? event.target : null) || composed.includes(host);
			if (!insideHost) return;
			cancelAnimationFrame(rafId);
			rafId = requestAnimationFrame(() => {
				const currentHost = hostRef.current;
				if (!currentHost) return;
				const extracted = extractShadowSelectionLineRange(currentHost);
				if (extracted) {
					onSelectRange?.({ startLine: extracted.startLine, endLine: extracted.endLine });
					showPillForRange(extracted.startLine, extracted.endLine, extracted.rect, extracted.side);
				}
			});
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setPill(null);
		};
		const onScroll = () => setPill(null);
		document.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("pointerup", onPointerUp, true);
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("scroll", onScroll, true);
		return () => {
			cancelAnimationFrame(rafId);
			document.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("pointerup", onPointerUp, true);
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("scroll", onScroll, true);
		};
	}, [enabled, hostRef, onSelectRange, showPillForRange]);

	return { pill, setPill, showPillForRange };
}

/** 共享划选引用浮条（供只读文件查看器与 Git Diff 共用）。 */
export function EditorSelectionPill(props: { pill: SelectionPillState | null; onAttach?: (startLine: number, endLine: number) => void; onAnnotate?: (startLine: number, endLine: number, side?: "additions" | "deletions") => void; onSideChat?: (startLine: number, endLine: number) => void; onDismiss: () => void }) {
	const { pill, onAttach, onAnnotate, onSideChat, onDismiss } = props;
	if (!pill || (!onAttach && !onAnnotate && !onSideChat)) return null;
	return createPortal(
		<div data-editor-selection-toolbar="true" className="no-drag fixed z-[80] inline-flex h-8 items-center gap-0.5 rounded-md border border-border-strong bg-bg-popover p-1 text-caption font-medium text-text-primary shadow-[var(--shadow-popover)] animate-pideck-pop-in" style={{ top: pill.top, left: pill.left }}>
			<span className="mr-0.5 inline-flex h-5 items-center rounded-xs bg-bg-muted px-1.5 font-mono text-micro text-text-tertiary tabular-nums">{formatLineRangeBadge(pill.startLine, pill.endLine)}</span>
			{onAttach ? (
				<button
					type="button"
					data-editor-action="attach"
					onClick={() => {
						onDismiss();
						onAttach(pill.startLine, pill.endLine);
					}}
					className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-sm px-2 text-primary transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95"
				>
					<Quote size={12} aria-hidden="true" />
					<span className="whitespace-nowrap">{t("browser.annotation.actionQuote")}</span>
				</button>
			) : null}
			{onAttach && onAnnotate ? <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden="true" /> : null}
			{onAnnotate ? (
				<button
					type="button"
					data-editor-action="annotate"
					onClick={() => {
						onDismiss();
						onAnnotate(pill.startLine, pill.endLine, pill.side);
					}}
					className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-sm px-2 text-text-primary transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95"
				>
					<MessageSquareText size={12} className="text-text-secondary" aria-hidden="true" />
					<span className="whitespace-nowrap">{t("editor.review.annotate")}</span>
				</button>
			) : null}
			{(onAttach || onAnnotate) && onSideChat ? <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden="true" /> : null}
			{onSideChat ? (
				<button
					type="button"
					data-editor-action="side-chat"
					onClick={() => {
						onDismiss();
						onSideChat(pill.startLine, pill.endLine);
					}}
					className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-sm px-2 text-text-primary transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95"
				>
					<MessageSquarePlus size={12} className="text-text-secondary" aria-hidden="true" />
					<span className="whitespace-nowrap">{t("sideChat.askSelection")}</span>
				</button>
			) : null}
		</div>,
		document.body,
	);
}
