import { useAtomValue, useStore } from "jotai";
import { useCallback, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { currentSessionIdAtom, sessionAttachmentsByIdAtom, sessionDraftByIdAtom, sessionQuotesByIdAtom, setSessionAttachmentsAtom, setSessionDraftAtom, setSessionQuotesAtom } from "../../../atoms";
import { showNotice } from "../../../utils/notice";
import { planBrowserAnnotationConversation } from "../../../utils/browserAnnotationDraft";
import { assignAnnotationIndices, createAnnotationId, getAnnotationTab, normalizeAnnotationComment, saveAnnotationTab } from "./browserAnnotationStorage";
import type { BrowserAnnotationDraft, BrowserAnnotationEditing, BrowserAnnotationPhase, UseBrowserAnnotationsOptions } from "./browserAnnotationStorage";
import { revalidateBrowserAnnotationItems } from "./browserAnnotationSync";
import { useBrowserAnnotationLifecycle, useVisibleComposerSessionId } from "./useBrowserAnnotationLifecycle";
import { truncateQuoteLabel } from "../../session/composer/quoteChip";
import { browserAnnotationPins, createBrowserAnnotationRegionTarget, describeBrowserAnnotationTarget, sanitizeBrowserAnnotationUrl } from "../../../../../shared/browserAnnotation";
import { BROWSER_ANNOTATION_LIMITS, type BrowserAnnotation, type BrowserAnnotationElementTarget, type BrowserAnnotationPageInfo, type BrowserAnnotationRect, type BrowserAnnotationScreenshot, type BrowserAnnotationTarget } from "../../../../../shared/types/browserAnnotation";

export function useBrowserAnnotations(options: UseBrowserAnnotationsOptions) {
	const { webviewRef, tabId, url, device, fullscreen, disabled = false } = options;
	const store = useStore();
	const atomSessionId = useAtomValue(currentSessionIdAtom);
	const currentSessionId = useVisibleComposerSessionId(atomSessionId);
	const [phase, setPhaseState] = useState<BrowserAnnotationPhase>("idle");
	const [items, setItems] = useState<BrowserAnnotation[]>(() => (tabId ? (getAnnotationTab(tabId)?.items ?? []) : []));
	const [hover, setHover] = useState<BrowserAnnotationElementTarget | null>(null);
	const [draft, setDraftState] = useState<BrowserAnnotationDraft | null>(null);
	const [editing, setEditing] = useState<BrowserAnnotationEditing>(null);
	const [adding, setAdding] = useState(false);
	const [pageInfo, setPageInfo] = useState<BrowserAnnotationPageInfo | null>(null);

	const phaseRef = useRef(phase);
	phaseRef.current = phase;
	const itemsRef = useRef(items);
	itemsRef.current = items;
	const draftRef = useRef(draft);
	draftRef.current = draft;
	const draftSavingRef = useRef(false);
	draftSavingRef.current = Boolean(draft?.saving);
	const tabRef = useRef(tabId);
	tabRef.current = tabId;
	const urlRef = useRef(url);
	urlRef.current = url;
	const deviceRef = useRef(device);
	deviceRef.current = device;
	const fullscreenRef = useRef(fullscreen);
	fullscreenRef.current = fullscreen;
	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;
	const pageRef = useRef<BrowserAnnotationPageInfo | null>(null);
	const loadedTabRef = useRef<{ tabId: string; url: string } | null>(null);
	const hoverSeqRef = useRef(0);
	const hoverTimerRef = useRef<number | null>(null);
	const revalidateTimerRef = useRef<number | null>(null);
	const pendingHoverRef = useRef<{ x: number; y: number } | null>(null);
	const lastHoverAtRef = useRef(0);
	const draftEpochRef = useRef(0);

	const setPhase = useCallback((next: BrowserAnnotationPhase) => {
		phaseRef.current = next;
		setPhaseState(next);
	}, []);
	const updateDraft = useCallback((next: BrowserAnnotationDraft | null) => {
		draftRef.current = next;
		draftSavingRef.current = Boolean(next?.saving);
		setDraftState(next);
	}, []);

	const applyItems = useCallback((forTabId: string, entryUrl: string, rawNext: readonly BrowserAnnotation[]) => {
		const next = saveAnnotationTab(forTabId, entryUrl, rawNext);
		if (tabRef.current === forTabId) {
			itemsRef.current = next;
			setItems(next);
			if (entryUrl) loadedTabRef.current = { tabId: forTabId, url: entryUrl };
		}
		return next;
	}, []);

	const syncPins = useCallback(async (forTabId: string, next: readonly BrowserAnnotation[]) => {
		if (tabRef.current !== forTabId) return;
		try {
			await desktopApi.browser.annotation.setPins({ pins: browserAnnotationPins(next) });
		} catch {
			// best-effort：页面正在导航/关闭时覆盖层写入失败不影响批注状态。
		}
	}, []);

	const clearHover = useCallback(() => {
		hoverSeqRef.current += 1;
		pendingHoverRef.current = null;
		if (hoverTimerRef.current !== null) {
			window.clearTimeout(hoverTimerRef.current);
			hoverTimerRef.current = null;
		}
		setHover(null);
	}, []);

	const runHover = useCallback(async (xFrac: number, yFrac: number) => {
		if (phaseRef.current !== "picking") return;
		const seq = ++hoverSeqRef.current;
		const result = await desktopApi.browser.annotation.inspect({ kind: "point", x: xFrac, y: yFrac, compact: true });
		if (seq !== hoverSeqRef.current || phaseRef.current !== "picking") return;
		if (!result.ok) {
			setHover(null);
			return;
		}
		pageRef.current = result.page;
		setPageInfo(result.page);
		setHover(result.target?.kind === "element" ? result.target : null);
	}, []);

	const hoverAt = useCallback(
		(xFrac: number, yFrac: number) => {
			if (phaseRef.current !== "picking") return;
			pendingHoverRef.current = { x: xFrac, y: yFrac };
			if (hoverTimerRef.current !== null) return;
			const delay = Math.max(0, 55 - (performance.now() - lastHoverAtRef.current));
			hoverTimerRef.current = window.setTimeout(() => {
				hoverTimerRef.current = null;
				const pending = pendingHoverRef.current;
				pendingHoverRef.current = null;
				if (!pending) return;
				lastHoverAtRef.current = performance.now();
				void runHover(pending.x, pending.y);
			}, delay);
		},
		[runHover],
	);

	const openDraft = useCallback(
		(target: BrowserAnnotationTarget, page: BrowserAnnotationPageInfo) => {
			if (itemsRef.current.length >= BROWSER_ANNOTATION_LIMITS.maxAnnotations) {
				showNotice(t("browser.annotation.limitReached", { max: BROWSER_ANNOTATION_LIMITS.maxAnnotations }), 4500, "warning");
				return;
			}
			pageRef.current = page;
			setPageInfo(page);
			draftEpochRef.current += 1;
			setHover(null);
			updateDraft({ target, page, comment: "", includeScreenshot: false, saving: false });
			setPhase("commenting");
		},
		[setPhase, updateDraft],
	);

	const beginCommentAt = useCallback(
		async (xFrac: number, yFrac: number) => {
			if (phaseRef.current !== "picking" || !tabId) return;
			clearHover();
			const result = await desktopApi.browser.annotation.inspect({ kind: "point", x: xFrac, y: yFrac, compact: false });
			if (phaseRef.current !== "picking") return;
			if (!result.ok) {
				showNotice(t("browser.annotation.inspectFailed"), 3500, "warning");
				return;
			}
			if (!result.target || result.target.kind !== "element") {
				showNotice(t("browser.annotation.emptySelection"), 3500, "info");
				return;
			}
			openDraft(result.target, result.page);
		},
		[clearHover, openDraft, tabId],
	);

	const beginCommentFromHover = useCallback(async () => {
		const current = hover;
		if (!current || phaseRef.current !== "picking") return;
		clearHover();
		const result = await desktopApi.browser.annotation.inspect({ kind: "selector", selector: current.selector, direction: "self" });
		if (phaseRef.current !== "picking") return;
		if (!result.ok || !result.target) {
			showNotice(t("browser.annotation.inspectFailed"), 3500, "warning");
			return;
		}
		openDraft(result.target, result.page);
	}, [clearHover, hover, openDraft]);

	const beginRegionDraft = useCallback(
		async (rectFrac: BrowserAnnotationRect) => {
			if (phaseRef.current !== "picking" || !tabId) return;
			clearHover();
			const centerX = Math.min(1, Math.max(0, rectFrac.x + rectFrac.width / 2));
			const centerY = Math.min(1, Math.max(0, rectFrac.y + rectFrac.height / 2));
			const probe = await desktopApi.browser.annotation.inspect({ kind: "point", x: centerX, y: centerY, compact: true });
			if (phaseRef.current !== "picking") return;
			const page = probe.ok ? probe.page : pageRef.current;
			if (!page) {
				showNotice(t("browser.annotation.inspectFailed"), 3500, "warning");
				return;
			}
			const target = createBrowserAnnotationRegionTarget(rectFrac, page);
			if (!target) return;
			openDraft(target, page);
		},
		[clearHover, openDraft, tabId],
	);

	const moveHover = useCallback(
		async (direction: "parent" | "child") => {
			const current = hover;
			if (!current || phaseRef.current !== "picking") return;
			const result = await desktopApi.browser.annotation.inspect({ kind: "selector", selector: current.selector, direction });
			if (phaseRef.current !== "picking") return;
			if (!result.ok) return;
			pageRef.current = result.page;
			setPageInfo(result.page);
			if (result.target?.kind === "element") setHover(result.target);
		},
		[hover],
	);

	const scrollBy = useCallback(
		async (xFrac: number, yFrac: number, deltaX: number, deltaY: number) => {
			if (phaseRef.current !== "picking") return;
			await desktopApi.browser.annotation.scrollAt({ xFrac, yFrac, deltaX, deltaY });
			clearHover();
			lastHoverAtRef.current = 0;
			hoverAt(xFrac, yFrac);
		},
		[clearHover, hoverAt],
	);

	const revalidateTab = useCallback(
		async (forTabId: string) => {
			const entry = getAnnotationTab(forTabId);
			if (!entry || entry.items.length === 0) return;
			const currentUrl = sanitizeBrowserAnnotationUrl(urlRef.current);
			if (currentUrl && entry.url !== currentUrl) {
				if (tabRef.current === forTabId) {
					applyItems(forTabId, currentUrl, []);
					setPhase("idle");
					setHover(null);
					setEditing(null);
					void syncPins(forTabId, []);
				}
				return;
			}
			const next = await revalidateBrowserAnnotationItems((input) => desktopApi.browser.annotation.inspect(input), entry.items, deviceRef.current);
			if (getAnnotationTab(forTabId) !== entry) return;
			const saved = applyItems(forTabId, entry.url, next);
			void syncPins(forTabId, saved);
		},
		[applyItems, setPhase, syncPins],
	);

	useBrowserAnnotationLifecycle({
		webviewRef,
		tabId,
		fullscreen,
		disabled,
		phaseRef,
		draftSavingRef,
		tabRef,
		loadedTabRef,
		hoverTimerRef,
		revalidateTimerRef,
		draftEpochRef,
		pageRef,
		itemsRef,
		setItems,
		setPageInfo,
		setPhase,
		setEditing,
		updateDraft,
		clearHover,
		applyItems,
		syncPins,
		revalidateTab,
	});

	const enterPicking = useCallback(() => {
		if (disabledRef.current) return;
		updateDraft(null);
		setEditing(null);
		setPhase("picking");
		clearHover();
		if (tabId) void revalidateTab(tabId);
	}, [clearHover, revalidateTab, setPhase, tabId, updateDraft]);

	const exitPicking = useCallback(() => {
		draftEpochRef.current += 1;
		clearHover();
		updateDraft(null);
		setPhase("idle");
	}, [clearHover, setPhase, updateDraft]);

	const togglePicking = useCallback(() => {
		if (phaseRef.current === "idle") enterPicking();
		else exitPicking();
	}, [enterPicking, exitPicking]);

	const cancelDraft = useCallback(() => {
		if (draftRef.current?.saving) return;
		draftEpochRef.current += 1;
		updateDraft(null);
		setPhase("picking");
	}, [setPhase, updateDraft]);

	const updateDraftComment = useCallback(
		(value: string) => {
			const current = draftRef.current;
			if (!current || current.saving) return;
			updateDraft({ ...current, comment: value.slice(0, BROWSER_ANNOTATION_LIMITS.maxCommentChars), error: undefined });
		},
		[updateDraft],
	);

	const setDraftIncludeScreenshot = useCallback(
		(checked: boolean) => {
			const current = draftRef.current;
			if (!current || current.saving) return;
			updateDraft({ ...current, includeScreenshot: checked });
		},
		[updateDraft],
	);

	const saveDraft = useCallback(async () => {
		const current = draftRef.current;
		const forTabId = tabRef.current;
		if (!current || !forTabId || current.saving) return;
		if (itemsRef.current.length >= BROWSER_ANNOTATION_LIMITS.maxAnnotations) {
			updateDraft({ ...current, error: t("browser.annotation.limitReached", { max: BROWSER_ANNOTATION_LIMITS.maxAnnotations }) });
			return;
		}
		const comment = normalizeAnnotationComment(current.comment);
		if (!comment) {
			updateDraft({ ...current, error: t("browser.annotation.commentRequired") });
			return;
		}
		const epoch = ++draftEpochRef.current;
		updateDraft({ ...current, saving: true, error: undefined });
		const base: BrowserAnnotation = {
			id: createAnnotationId(),
			index: itemsRef.current.filter((item) => !item.stale).length + 1,
			comment,
			target: current.target,
			page: { ...current.page, device: deviceRef.current },
		};
		let screenshot: BrowserAnnotationScreenshot | undefined;
		let screenshotFailed = false;
		const previewNext = assignAnnotationIndices([...itemsRef.current, base]);
		if (current.includeScreenshot) {
			await syncPins(forTabId, previewNext);
			const captured = await desktopApi.browser.annotation.capture({ rect: base.target.rect, targetKind: base.target.kind, maxLongEdge: 1280, quality: 80 });
			if (epoch !== draftEpochRef.current || tabRef.current !== forTabId) {
				// 截图期间被取消或失效时回滚预览编号，避免页面残留幽灵角标。
				if (tabRef.current === forTabId) void syncPins(forTabId, itemsRef.current);
				return;
			}
			if (captured.ok) screenshot = captured.image;
			else screenshotFailed = true;
		}
		if (epoch !== draftEpochRef.current || tabRef.current !== forTabId) return;
		const saved: BrowserAnnotation = { ...base, ...(screenshot ? { screenshot } : {}) };
		const next = applyItems(forTabId, sanitizeBrowserAnnotationUrl(urlRef.current), [...itemsRef.current, saved]);
		await syncPins(forTabId, next);
		if (epoch !== draftEpochRef.current || tabRef.current !== forTabId) return;
		updateDraft(null);
		setPhase("picking");
		if (screenshotFailed) showNotice(t("browser.annotation.screenshotFailed"), 4500, "warning");
	}, [applyItems, setPhase, syncPins, updateDraft]);

	const clearAnnotations = useCallback(() => {
		const forTabId = tabRef.current;
		if (!forTabId) return;
		draftEpochRef.current += 1;
		clearHover();
		updateDraft(null);
		setEditing(null);
		setPhase("idle");
		applyItems(forTabId, sanitizeBrowserAnnotationUrl(urlRef.current), []);
		void syncPins(forTabId, []);
	}, [applyItems, clearHover, setPhase, syncPins, updateDraft]);

	const removeAnnotation = useCallback(
		(id: string) => {
			const forTabId = tabRef.current;
			if (!forTabId) return;
			const next = applyItems(
				forTabId,
				sanitizeBrowserAnnotationUrl(urlRef.current),
				itemsRef.current.filter((item) => item.id !== id),
			);
			if (editing?.id === id) setEditing(null);
			void syncPins(forTabId, next);
		},
		[applyItems, editing, syncPins],
	);

	const startEdit = useCallback((id: string) => {
		const target = itemsRef.current.find((item) => item.id === id);
		if (!target) return;
		setEditing({ id, comment: target.comment });
	}, []);

	const updateEditingComment = useCallback((value: string) => {
		setEditing((current) => (current ? { ...current, comment: value.slice(0, BROWSER_ANNOTATION_LIMITS.maxCommentChars) } : current));
	}, []);

	const saveEdit = useCallback(() => {
		if (!editing) return;
		const comment = normalizeAnnotationComment(editing.comment);
		if (!comment) return;
		const forTabId = tabRef.current;
		if (!forTabId) return;
		const next = applyItems(
			forTabId,
			sanitizeBrowserAnnotationUrl(urlRef.current),
			itemsRef.current.map((item) => (item.id === editing.id ? { ...item, comment } : item)),
		);
		void syncPins(forTabId, next);
		setEditing(null);
	}, [applyItems, editing, syncPins]);

	const revealAnnotation = useCallback(
		async (id: string) => {
			const forTabId = tabRef.current;
			if (!forTabId) return;
			const annotation = itemsRef.current.find((item) => item.id === id);
			if (!annotation || annotation.stale || annotation.target.kind !== "element") return;
			const result = await desktopApi.browser.annotation.inspect({ kind: "selector", selector: annotation.target.selector, direction: "self", scrollIntoView: true });
			if (!result.ok || tabRef.current !== forTabId) return;
			if (!result.target || result.target.kind !== "element") {
				const next = applyItems(
					forTabId,
					sanitizeBrowserAnnotationUrl(urlRef.current),
					itemsRef.current.map((item) => (item.id === id ? { ...item, stale: true } : item)),
				);
				void syncPins(forTabId, next);
				return;
			}
			const next = applyItems(
				forTabId,
				sanitizeBrowserAnnotationUrl(urlRef.current),
				itemsRef.current.map((item) => (item.id === id ? { ...item, stale: false, target: result.target as BrowserAnnotationTarget, page: { ...item.page, ...result.page, device: deviceRef.current } } : item)),
			);
			void syncPins(forTabId, next);
		},
		[applyItems, syncPins],
	);

	const addToConversation = useCallback(async () => {
		if (adding) return;
		const sessionId = store.get(currentSessionIdAtom) ?? currentSessionId;
		if (!sessionId) {
			showNotice(t("browser.annotation.noSession"), 4500, "warning");
			return;
		}
		const usable = assignAnnotationIndices(itemsRef.current).filter((item) => !item.stale && item.comment.trim());
		if (usable.length === 0) return;
		setAdding(true);
		try {
			const existingDraft = store.get(sessionDraftByIdAtom)[sessionId] ?? "";
			const existingQuotes = store.get(sessionQuotesByIdAtom)[sessionId] ?? {};
			const existingImages = store.get(sessionAttachmentsByIdAtom)[sessionId] ?? [];
			const plan = planBrowserAnnotationConversation({
				annotations: usable,
				existingDraft,
				existingQuotes,
				existingImages,
				labelFor: (annotation) => truncateQuoteLabel(t("browser.annotation.chipLabel", { target: describeBrowserAnnotationTarget(annotation.target) }), 30),
			});
			if (!plan) return;
			store.set(setSessionQuotesAtom, { sessionId, value: plan.quotes });
			store.set(setSessionDraftAtom, { sessionId, value: plan.draft });
			if (plan.imagesToAdd.length > 0) store.set(setSessionAttachmentsAtom, { sessionId, value: [...existingImages, ...plan.imagesToAdd] });
			const forTabId = tabRef.current;
			if (forTabId) {
				applyItems(forTabId, sanitizeBrowserAnnotationUrl(urlRef.current), []);
				void syncPins(forTabId, []);
			}
			clearHover();
			updateDraft(null);
			setEditing(null);
			setPhase("idle");
			if (plan.skippedImages > 0) showNotice(t("browser.annotation.addedSkippedImages", { count: plan.skippedImages }), 5000, "warning");
			else showNotice(t("browser.annotation.added", { count: plan.count }), 3500, "info");
			if (!fullscreenRef.current) {
				requestAnimationFrame(() => {
					document.querySelector<HTMLElement>(".composer-box:not([inert] *) .tiptap-composer-host [contenteditable], .composer-box:not([inert] *) textarea")?.focus();
				});
			}
		} finally {
			setAdding(false);
		}
	}, [adding, applyItems, clearHover, currentSessionId, setPhase, store, syncPins, updateDraft]);

	const staleCount = useMemo(() => items.filter((item) => item.stale).length, [items]);
	const canAddToConversation = Boolean(currentSessionId) && items.some((item) => !item.stale && item.comment.trim().length > 0);

	return {
		phase,
		isPicking: phase === "picking",
		pageInfo,
		items,
		staleCount,
		hover,
		draft,
		editing,
		adding,
		currentSessionId,
		canAddToConversation,
		hoverAt,
		clearHover,
		beginCommentAt,
		beginCommentFromHover,
		beginRegionDraft,
		moveHover,
		scrollBy,
		togglePicking,
		exitPicking,
		cancelDraft,
		updateDraftComment,
		setDraftIncludeScreenshot,
		saveDraft,
		clearAnnotations,
		removeAnnotation,
		startEdit,
		updateEditingComment,
		cancelEdit: () => setEditing(null),
		saveEdit,
		revealAnnotation,
		addToConversation,
	};
}

export type UseBrowserAnnotationsReturn = ReturnType<typeof useBrowserAnnotations>;
