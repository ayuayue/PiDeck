import { useAtomValue, useStore } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { activeBrowserAnnotationsAtom, browserAnnotationCommandAtom, clearTabBrowserAnnotations, currentSessionIdAtom, sessionDraftByIdAtom, sessionQuotesByIdAtom, setActiveBrowserAnnotationsState, setSessionDraftAtom, setSessionQuotesAtom, syncActiveBrowserAnnotations } from "../../../atoms";
import { showNotice } from "../../../utils/notice";
import { planBrowserQuoteInsertion } from "../../../utils/browserAnnotationDraft";
import { assignAnnotationIndices, createAnnotationId, getAnnotationTab, normalizeAnnotationComment } from "./browserAnnotationStorage";
import type { BrowserAnnotationDraft, BrowserAnnotationPhase, BrowserAnnotationSelection, UseBrowserAnnotationsOptions } from "./browserAnnotationStorage";
import { revalidateBrowserAnnotationItems } from "./browserAnnotationSync";
import { useBrowserAnnotationLifecycle, useVisibleComposerSessionId } from "./useBrowserAnnotationLifecycle";
import { truncateQuoteLabel } from "../../session/composer/quoteChip";
import { browserAnnotationPins, createBrowserAnnotationRegionTarget, describeBrowserAnnotationTarget, formatBrowserAnnotationHost, sanitizeBrowserAnnotationUrl } from "../../../../../shared/browserAnnotation";
import { BROWSER_ANNOTATION_LIMITS, type BrowserAnnotation, type BrowserAnnotationElementTarget, type BrowserAnnotationPageInfo, type BrowserAnnotationRect, type BrowserAnnotationScreenshot, type BrowserAnnotationTarget } from "../../../../../shared/types/browserAnnotation";

export function useBrowserAnnotations(options: UseBrowserAnnotationsOptions) {
	const { webviewRef, tabId, url, device, fullscreen, disabled = false } = options;
	const store = useStore();
	const atomSessionId = useAtomValue(currentSessionIdAtom);
	const currentSessionId = useVisibleComposerSessionId(atomSessionId);
	const activeSnapshot = useAtomValue(activeBrowserAnnotationsAtom);
	const pendingCommand = useAtomValue(browserAnnotationCommandAtom);
	const items = useMemo(() => (tabId && activeSnapshot.tabId === tabId ? activeSnapshot.items : []), [activeSnapshot.items, activeSnapshot.tabId, tabId]);

	const [phase, setPhaseState] = useState<BrowserAnnotationPhase>("idle");
	const [hover, setHover] = useState<BrowserAnnotationElementTarget | null>(null);
	const [selection, setSelectionState] = useState<BrowserAnnotationSelection | null>(null);
	const [draft, setDraftState] = useState<BrowserAnnotationDraft | null>(null);
	const [pageInfo, setPageInfo] = useState<BrowserAnnotationPageInfo | null>(null);

	const phaseRef = useRef(phase);
	phaseRef.current = phase;
	const itemsRef = useRef(items);
	itemsRef.current = items;
	const selectionRef = useRef(selection);
	selectionRef.current = selection;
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
	const handledCommandSeqRef = useRef(0);

	const setPhase = useCallback((next: BrowserAnnotationPhase) => {
		phaseRef.current = next;
		setPhaseState(next);
	}, []);
	const updateSelection = useCallback((next: BrowserAnnotationSelection | null) => {
		selectionRef.current = next;
		setSelectionState(next);
	}, []);
	const updateDraft = useCallback((next: BrowserAnnotationDraft | null) => {
		draftRef.current = next;
		draftSavingRef.current = Boolean(next?.saving);
		setDraftState(next);
	}, []);

	const syncActiveTabSnapshot = useCallback(
		(forTabId: string | null, entryUrl: string, next: readonly BrowserAnnotation[]) => {
			setActiveBrowserAnnotationsState(store, forTabId, entryUrl, next);
			if (forTabId && entryUrl && tabRef.current === forTabId) loadedTabRef.current = { tabId: forTabId, url: entryUrl };
		},
		[store],
	);

	const applyItems = useCallback(
		(forTabId: string, entryUrl: string, rawNext: readonly BrowserAnnotation[]) => {
			const next = syncActiveBrowserAnnotations(store, forTabId, entryUrl, rawNext);
			if (tabRef.current === forTabId && entryUrl) loadedTabRef.current = { tabId: forTabId, url: entryUrl };
			return next;
		},
		[store],
	);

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

	const openSelection = useCallback(
		(target: BrowserAnnotationTarget, page: BrowserAnnotationPageInfo) => {
			pageRef.current = page;
			setPageInfo(page);
			setHover(null);
			updateDraft(null);
			updateSelection({ target, page });
			setPhase("selected");
		},
		[setPhase, updateDraft, updateSelection],
	);

	const selectTargetAt = useCallback(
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
			openSelection(result.target, result.page);
		},
		[clearHover, openSelection, tabId],
	);

	const selectTargetFromHover = useCallback(async () => {
		const current = hover;
		if (!current || phaseRef.current !== "picking") return;
		clearHover();
		const result = await desktopApi.browser.annotation.inspect({ kind: "selector", selector: current.selector, direction: "self" });
		if (phaseRef.current !== "picking") return;
		if (!result.ok || !result.target) {
			showNotice(t("browser.annotation.inspectFailed"), 3500, "warning");
			return;
		}
		openSelection(result.target, result.page);
	}, [clearHover, hover, openSelection]);

	const selectRegion = useCallback(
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
			openSelection(target, page);
		},
		[clearHover, openSelection, tabId],
	);

	const openCommentFromSelection = useCallback(() => {
		const current = selectionRef.current;
		if (!current) return;
		if (itemsRef.current.length >= BROWSER_ANNOTATION_LIMITS.maxAnnotations) {
			showNotice(t("browser.annotation.limitReached", { max: BROWSER_ANNOTATION_LIMITS.maxAnnotations }), 4500, "warning");
			return;
		}
		draftEpochRef.current += 1;
		updateSelection(null);
		updateDraft({ target: current.target, page: current.page, comment: "", includeScreenshot: false, saving: false });
		setPhase("commenting");
	}, [setPhase, updateDraft, updateSelection]);

	const quoteSelection = useCallback(() => {
		const current = selectionRef.current;
		if (!current) return;
		const sessionId = store.get(currentSessionIdAtom) ?? currentSessionId;
		if (!sessionId) {
			showNotice(t("browser.annotation.noSession"), 4500, "warning");
			return;
		}
		const targetDesc = describeBrowserAnnotationTarget(current.target);
		const host = formatBrowserAnnotationHost(current.page.url);
		const label = truncateQuoteLabel(host ? `${targetDesc} · ${host}` : targetDesc, 36);
		const existingDraft = store.get(sessionDraftByIdAtom)[sessionId] ?? "";
		const existingQuotes = store.get(sessionQuotesByIdAtom)[sessionId] ?? {};
		const plan = planBrowserQuoteInsertion({
			target: current.target,
			page: { ...current.page, device: deviceRef.current },
			existingDraft,
			existingQuotes,
			label,
		});
		store.set(setSessionQuotesAtom, { sessionId, value: plan.quotes });
		store.set(setSessionDraftAtom, { sessionId, value: plan.draft });
		clearHover();
		updateSelection(null);
		updateDraft(null);
		setPhase("idle");
		showNotice(t("browser.annotation.quoted"), 2500, "info");
		requestAnimationFrame(() => {
			document.querySelector<HTMLElement>(".composer-box:not([inert] *) .tiptap-composer-host [contenteditable], .composer-box:not([inert] *) textarea")?.focus();
		});
	}, [clearHover, currentSessionId, setPhase, store, updateDraft, updateSelection]);

	const cancelSelection = useCallback(() => {
		updateSelection(null);
		setPhase("picking");
	}, [setPhase, updateSelection]);

	const moveHover = useCallback(
		async (direction: "parent" | "child") => {
			const current = hover;
			if (!current || phaseRef.current !== "picking") return;
			const result = await desktopApi.browser.annotation.inspect({ kind: "selector", selector: current.selector, direction });
			if (phaseRef.current !== "picking" || !result.ok) return;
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
					updateSelection(null);
					updateDraft(null);
					void syncPins(forTabId, []);
				}
				return;
			}
			const next = await revalidateBrowserAnnotationItems((input) => desktopApi.browser.annotation.inspect(input), entry.items, deviceRef.current);
			if (getAnnotationTab(forTabId) !== entry) return;
			const saved = applyItems(forTabId, entry.url, next);
			void syncPins(forTabId, saved);
		},
		[applyItems, setPhase, syncPins, updateDraft, updateSelection],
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
		setPageInfo,
		setPhase,
		updateSelection,
		updateDraft,
		clearHover,
		applyItems,
		syncActiveTabSnapshot,
		syncPins,
		revalidateTab,
	});

	const enterPicking = useCallback(() => {
		if (disabledRef.current) return;
		updateSelection(null);
		updateDraft(null);
		setPhase("picking");
		clearHover();
		if (tabId) void revalidateTab(tabId);
	}, [clearHover, revalidateTab, setPhase, tabId, updateDraft, updateSelection]);

	const exitPicking = useCallback(() => {
		draftEpochRef.current += 1;
		clearHover();
		updateSelection(null);
		updateDraft(null);
		setPhase("idle");
	}, [clearHover, setPhase, updateDraft, updateSelection]);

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
		const isEdit = Boolean(current.editingId);
		if (!isEdit && itemsRef.current.length >= BROWSER_ANNOTATION_LIMITS.maxAnnotations) {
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
		const targetBase: BrowserAnnotation = isEdit
			? { ...(itemsRef.current.find((item) => item.id === current.editingId) ?? { id: current.editingId!, index: 1, comment, target: current.target, page: { ...current.page, device: deviceRef.current } }), comment, target: current.target, page: { ...current.page, device: deviceRef.current } }
			: { id: createAnnotationId(), index: itemsRef.current.filter((item) => !item.stale).length + 1, comment, target: current.target, page: { ...current.page, device: deviceRef.current } };
		let screenshot: BrowserAnnotationScreenshot | undefined = current.includeScreenshot ? current.existingScreenshot : undefined;
		let screenshotFailed = false;
		if (current.includeScreenshot && !screenshot) {
			const previewList = isEdit ? itemsRef.current.map((item) => (item.id === targetBase.id ? targetBase : item)) : [...itemsRef.current, targetBase];
			await syncPins(forTabId, assignAnnotationIndices(previewList));
			const captured = await desktopApi.browser.annotation.capture({ rect: targetBase.target.rect, targetKind: targetBase.target.kind, maxLongEdge: 1280, quality: 80 });
			if (epoch !== draftEpochRef.current || tabRef.current !== forTabId) {
				if (tabRef.current === forTabId) void syncPins(forTabId, itemsRef.current);
				return;
			}
			if (captured.ok) screenshot = captured.image;
			else screenshotFailed = true;
		}
		if (epoch !== draftEpochRef.current || tabRef.current !== forTabId) return;
		const { screenshot: _dropOld, ...restBase } = targetBase;
		const saved: BrowserAnnotation = { ...restBase, ...(screenshot ? { screenshot } : {}) };
		const rawNext = isEdit ? itemsRef.current.map((item) => (item.id === saved.id ? saved : item)) : [...itemsRef.current, saved];
		const next = applyItems(forTabId, sanitizeBrowserAnnotationUrl(urlRef.current), rawNext);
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
		updateSelection(null);
		updateDraft(null);
		setPhase("idle");
		applyItems(forTabId, sanitizeBrowserAnnotationUrl(urlRef.current), []);
		void syncPins(forTabId, []);
	}, [applyItems, clearHover, setPhase, syncPins, updateDraft, updateSelection]);

	const removeAnnotation = useCallback(
		(id: string) => {
			const forTabId = tabRef.current;
			if (!forTabId) return;
			const next = applyItems(
				forTabId,
				sanitizeBrowserAnnotationUrl(urlRef.current),
				itemsRef.current.filter((item) => item.id !== id),
			);
			if (draftRef.current?.editingId === id) {
				draftEpochRef.current += 1;
				updateDraft(null);
				setPhase("picking");
			}
			void syncPins(forTabId, next);
		},
		[applyItems, setPhase, syncPins, updateDraft],
	);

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

	const openEditInPlace = useCallback(
		async (id: string) => {
			const forTabId = tabRef.current;
			if (!forTabId) return;
			let targetItem = itemsRef.current.find((item) => item.id === id);
			if (!targetItem) return;
			if (targetItem.target.kind === "element" && !targetItem.stale) {
				const res = await desktopApi.browser.annotation.inspect({ kind: "selector", selector: targetItem.target.selector, direction: "self", scrollIntoView: true });
				if (res.ok && res.target?.kind === "element" && tabRef.current === forTabId) {
					targetItem = { ...targetItem, target: res.target, page: { ...targetItem.page, ...res.page, device: deviceRef.current } };
					applyItems(
						forTabId,
						sanitizeBrowserAnnotationUrl(urlRef.current),
						itemsRef.current.map((item) => (item.id === id ? targetItem! : item)),
					);
				}
			}
			pageRef.current = targetItem.page;
			setPageInfo(targetItem.page);
			clearHover();
			updateSelection(null);
			draftEpochRef.current += 1;
			updateDraft({
				editingId: targetItem.id,
				target: targetItem.target,
				page: targetItem.page,
				comment: targetItem.comment,
				includeScreenshot: Boolean(targetItem.screenshot),
				existingScreenshot: targetItem.screenshot,
				saving: false,
			});
			setPhase("commenting");
		},
		[applyItems, clearHover, setPhase, updateDraft, updateSelection],
	);

	useEffect(() => {
		if (!pendingCommand || pendingCommand.seq === handledCommandSeqRef.current) return;
		handledCommandSeqRef.current = pendingCommand.seq;
		if (pendingCommand.kind === "reveal") void revealAnnotation(pendingCommand.id);
		else if (pendingCommand.kind === "edit") void openEditInPlace(pendingCommand.id);
	}, [openEditInPlace, pendingCommand, revealAnnotation]);

	const handleTabClosed = useCallback(
		(closedTabId: string) => {
			clearTabBrowserAnnotations(store, closedTabId);
		},
		[store],
	);

	return {
		phase,
		isPicking: phase === "picking",
		pageInfo,
		items,
		hover,
		selection,
		draft,
		currentSessionId,
		hoverAt,
		clearHover,
		selectTargetAt,
		selectTargetFromHover,
		selectRegion,
		openCommentFromSelection,
		quoteSelection,
		cancelSelection,
		openEditInPlace,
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
		revealAnnotation,
		handleTabClosed,
	};
}

export type UseBrowserAnnotationsReturn = ReturnType<typeof useBrowserAnnotations>;
