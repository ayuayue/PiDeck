import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { showNotice } from "../../../utils/notice";
import { sanitizeBrowserAnnotationUrl } from "../../../../../shared/browserAnnotation";
import type { BrowserAnnotation, BrowserAnnotationPageInfo } from "../../../../../shared/types/browserAnnotation";
import { getAnnotationTab, visibleComposerSessionId, type BrowserAnnotationEditing, type BrowserAnnotationPhase } from "./browserAnnotationStorage";

/** 判定批注选取态的 Escape 是否应接管：不抢占浏览器面板外的输入框/菜单/弹窗。 */
export function shouldHandleAnnotationEscape(target: EventTarget | null): boolean {
	if (!target || typeof (target as Node).nodeType !== "number") return true;
	const el = (target as Node).nodeType === 1 ? (target as Element) : (target as Node).parentElement;
	if (!el || typeof el.closest !== "function") return true;
	if (el.closest(".browser-panel")) return true;
	if (el.closest('.composer, [role="dialog"], [role="menu"], [role="listbox"]')) return false;
	return true;
}

/**
 * 响应式解析当前可见会话 id：
 * - 优先使用 Jotai `currentSessionIdAtom`；
 * - 为空（引导页/未晋升的虚拟草稿）时挂一个轻量的 MutationObserver，待虚拟 composer 出现或消失时更新。
 */
export function useVisibleComposerSessionId(atomSessionId: string | null | undefined): string | undefined {
	const [virtualSessionId, setVirtualSessionId] = useState<string | undefined>(() => (atomSessionId ? undefined : visibleComposerSessionId()));

	useEffect(() => {
		if (atomSessionId) {
			setVirtualSessionId(undefined);
			return;
		}
		if (typeof document === "undefined" || !document.body) return;
		const sync = () => {
			const next = visibleComposerSessionId();
			setVirtualSessionId((prev) => (prev === next ? prev : next));
		};
		sync();
		if (typeof MutationObserver === "undefined") return;
		let frame: number | null = null;
		const observer = new MutationObserver(() => {
			if (frame !== null) return;
			frame = requestAnimationFrame(() => {
				frame = null;
				sync();
			});
		});
		observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-session-id"] });
		return () => {
			if (frame !== null) cancelAnimationFrame(frame);
			observer.disconnect();
		};
	}, [atomSessionId]);

	return atomSessionId ?? virtualSessionId;
}

export type BrowserAnnotationLifecycleParams = {
	webviewRef: MutableRefObject<WebviewElement | null>;
	tabId: string | null;
	fullscreen: boolean;
	disabled: boolean;
	phaseRef: MutableRefObject<BrowserAnnotationPhase>;
	draftSavingRef: MutableRefObject<boolean>;
	tabRef: MutableRefObject<string | null>;
	loadedTabRef: MutableRefObject<{ tabId: string; url: string } | null>;
	hoverTimerRef: MutableRefObject<number | null>;
	revalidateTimerRef: MutableRefObject<number | null>;
	draftEpochRef: MutableRefObject<number>;
	pageRef: MutableRefObject<BrowserAnnotationPageInfo | null>;
	itemsRef: MutableRefObject<BrowserAnnotation[]>;
	setItems: (next: BrowserAnnotation[]) => void;
	setPageInfo: (next: BrowserAnnotationPageInfo | null) => void;
	setPhase: (next: BrowserAnnotationPhase) => void;
	setEditing: (next: BrowserAnnotationEditing) => void;
	updateDraft: (next: null) => void;
	clearHover: () => void;
	applyItems: (forTabId: string, entryUrl: string, rawNext: readonly BrowserAnnotation[]) => BrowserAnnotation[];
	syncPins: (forTabId: string, next: readonly BrowserAnnotation[]) => Promise<void>;
	revalidateTab: (forTabId: string) => Promise<void>;
};

/** 批注生命周期副作用：切 tab 清理与重贴编号、导航清空、disabled 收口与 Escape 退出。 */
export function useBrowserAnnotationLifecycle(params: BrowserAnnotationLifecycleParams): void {
	const { webviewRef, tabId, fullscreen, disabled, phaseRef, draftSavingRef, tabRef, loadedTabRef, hoverTimerRef, revalidateTimerRef, draftEpochRef, pageRef, itemsRef, setItems, setPageInfo, setPhase, setEditing, updateDraft, clearHover, applyItems, syncPins, revalidateTab } = params;

	useEffect(() => {
		// 切 tab：取消当前编辑/选择态，先清掉旧页面 DOM 上的编号覆盖层，再载入目标 tab 的批注。
		draftEpochRef.current += 1;
		clearHover();
		setPhase("idle");
		updateDraft(null);
		setEditing(null);
		pageRef.current = null;
		setPageInfo(null);
		loadedTabRef.current = null;
		if (revalidateTimerRef.current !== null) {
			window.clearTimeout(revalidateTimerRef.current);
			revalidateTimerRef.current = null;
		}
		void desktopApi.browser.annotation.setPins({ pins: [] }).catch(() => {});
		const entry = tabId ? getAnnotationTab(tabId) : undefined;
		const next = entry?.items ?? [];
		itemsRef.current = next;
		setItems(next);
	}, [tabId, clearHover, setPhase, updateDraft, setEditing, setItems, setPageInfo, draftEpochRef, pageRef, itemsRef, loadedTabRef, revalidateTimerRef]);

	useEffect(() => {
		const wv = webviewRef.current;
		if (!wv) return;
		const onDomReady = () => {
			const forTabId = tabRef.current;
			if (!forTabId) return;
			const liveUrl = (() => {
				try {
					return sanitizeBrowserAnnotationUrl(wv.getURL());
				} catch {
					return "";
				}
			})();
			const entry = getAnnotationTab(forTabId);
			if (!entry || entry.items.length === 0) {
				if (liveUrl) loadedTabRef.current = { tabId: forTabId, url: liveUrl };
				return;
			}
			// 切 tab 竞态：旧页面 dom-ready 晚到时，禁止把目标 tab 的编号贴到错误 URL 的页面上。
			if (liveUrl && entry.url && liveUrl !== entry.url) return;
			loadedTabRef.current = { tabId: forTabId, url: liveUrl || entry.url };
			void syncPins(forTabId, entry.items);
			// 等首屏脚本/SPA 水合完成后再重定位，避免把「暂时还没渲染出来」误判成目标失效。
			if (revalidateTimerRef.current !== null) window.clearTimeout(revalidateTimerRef.current);
			revalidateTimerRef.current = window.setTimeout(() => {
				revalidateTimerRef.current = null;
				void revalidateTab(forTabId);
			}, 350);
		};
		const clearOnNavigate = (nextUrl: string) => {
			const forTabId = tabRef.current;
			if (!forTabId) return;
			const entry = getAnnotationTab(forTabId);
			if (!entry || entry.items.length === 0) return;
			const sanitized = sanitizeBrowserAnnotationUrl(nextUrl);
			if (!sanitized) return;
			if (sanitized === entry.url) {
				loadedTabRef.current = { tabId: forTabId, url: sanitized };
				return;
			}
			// 切走瞬间旧 tab 可能迟到派发导航事件，此时尚未为新 tab 确认加载完成，忽略以避免误清目标 tab 批注。
			if (loadedTabRef.current?.tabId !== forTabId) return;
			if (revalidateTimerRef.current !== null) {
				window.clearTimeout(revalidateTimerRef.current);
				revalidateTimerRef.current = null;
			}
			loadedTabRef.current = { tabId: forTabId, url: sanitized };
			applyItems(forTabId, sanitized, []);
			void syncPins(forTabId, []);
			setPhase("idle");
			clearHover();
			updateDraft(null);
			setEditing(null);
			showNotice(t("browser.annotation.pageChanged"), 3500, "info");
		};
		const onNavigate = (event: Event) => {
			const nextUrl = (event as unknown as { url?: string }).url;
			if (typeof nextUrl === "string") clearOnNavigate(nextUrl);
		};
		const onNavigateInPage = (event: Event) => {
			const detail = event as unknown as { url?: string; isMainFrame?: boolean };
			if (detail.isMainFrame === false || typeof detail.url !== "string") return;
			clearOnNavigate(detail.url);
		};
		wv.addEventListener("dom-ready", onDomReady);
		wv.addEventListener("did-navigate", onNavigate);
		wv.addEventListener("did-navigate-in-page", onNavigateInPage);
		return () => {
			wv.removeEventListener("dom-ready", onDomReady);
			wv.removeEventListener("did-navigate", onNavigate);
			wv.removeEventListener("did-navigate-in-page", onNavigateInPage);
			if (revalidateTimerRef.current !== null) {
				window.clearTimeout(revalidateTimerRef.current);
				revalidateTimerRef.current = null;
			}
		};
	}, [webviewRef, tabRef, loadedTabRef, revalidateTimerRef, syncPins, revalidateTab, applyItems, setPhase, updateDraft, setEditing, clearHover]);

	useEffect(() => {
		if (!disabled) return;
		draftEpochRef.current += 1;
		clearHover();
		updateDraft(null);
		setEditing(null);
		setPhase("idle");
	}, [disabled, draftEpochRef, clearHover, setPhase, updateDraft, setEditing]);

	useEffect(() => {
		// Escape：评论框打开时先取消草稿（保存中不打断）；批注选取态只在不抢占外部输入/菜单时退出。
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (phaseRef.current === "commenting") {
				if (draftSavingRef.current) return;
				event.preventDefault();
				event.stopImmediatePropagation();
				draftEpochRef.current += 1;
				updateDraft(null);
				setPhase("picking");
				return;
			}
			if (phaseRef.current === "picking") {
				if (!shouldHandleAnnotationEscape(event.target)) return;
				event.preventDefault();
				// 批注优先消费 Esc：全屏批注时不能再触发 BrowserSurface 的 Esc 关闭弹框。
				event.stopImmediatePropagation();
				clearHover();
				setPhase("idle");
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [phaseRef, draftSavingRef, draftEpochRef, clearHover, setPhase, updateDraft]);

	const prevFullscreenRef = useRef(fullscreen);
	useEffect(() => {
		if (prevFullscreenRef.current === fullscreen) return;
		prevFullscreenRef.current = fullscreen;
		// 抽屉 ↔ 全屏切换后等待过渡布局稳定再重锚定页面内编号覆盖层。
		const forTabId = tabRef.current;
		if (!forTabId) return;
		const entry = getAnnotationTab(forTabId);
		if (!entry || entry.items.length === 0) return;
		if (revalidateTimerRef.current !== null) window.clearTimeout(revalidateTimerRef.current);
		revalidateTimerRef.current = window.setTimeout(() => {
			revalidateTimerRef.current = null;
			void revalidateTab(forTabId);
		}, 260);
	}, [fullscreen, tabRef, revalidateTimerRef, revalidateTab]);

	useEffect(() => {
		const wv = webviewRef.current;
		if (!wv || typeof ResizeObserver === "undefined") return;
		let lastWidth = 0;
		let lastHeight = 0;
		const observer = new ResizeObserver((entries) => {
			const rect = entries[0]?.contentRect;
			if (!rect || rect.width <= 0 || rect.height <= 0) return;
			const changed = lastWidth > 0 && lastHeight > 0 && (Math.abs(rect.width - lastWidth) > 8 || Math.abs(rect.height - lastHeight) > 8);
			lastWidth = rect.width;
			lastHeight = rect.height;
			if (!changed) return;
			const forTabId = tabRef.current;
			if (!forTabId) return;
			const entry = getAnnotationTab(forTabId);
			if (!entry || entry.items.length === 0) return;
			if (revalidateTimerRef.current !== null) window.clearTimeout(revalidateTimerRef.current);
			revalidateTimerRef.current = window.setTimeout(() => {
				revalidateTimerRef.current = null;
				void revalidateTab(forTabId);
			}, 220);
		});
		observer.observe(wv);
		return () => observer.disconnect();
	}, [webviewRef, tabRef, revalidateTimerRef, revalidateTab]);

	useEffect(() => {
		return () => {
			// 卸载（抽屉收起等）只收拾定时器/草稿，批注本身保留在模块表里等 dom-ready 重贴。
			draftEpochRef.current += 1;
			if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
			if (revalidateTimerRef.current !== null) window.clearTimeout(revalidateTimerRef.current);
		};
	}, [draftEpochRef, hoverTimerRef, revalidateTimerRef]);
}
