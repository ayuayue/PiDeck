import { atom, type createStore } from "jotai";
import { browserAnnotationPins } from "../../../shared/browserAnnotation";
import type { BrowserAnnotation } from "../../../shared/types/browserAnnotation";
import { assignAnnotationIndices, clearAnnotationTab, getAnnotationTab, saveAnnotationTab } from "../components/app/browserAnnotation/browserAnnotationStorage";

type JotaiStore = ReturnType<typeof createStore>;

export type ActiveBrowserAnnotationsSnapshot = {
	tabId: string | null;
	url: string;
	items: BrowserAnnotation[];
};

export type BrowserAnnotationCommand = {
	seq: number;
	kind: "reveal" | "edit";
	id: string;
} | null;

const EMPTY_SNAPSHOT: ActiveBrowserAnnotationsSnapshot = { tabId: null, url: "", items: [] };

/** 当前激活浏览器标签页的未发送网页批注（浏览器 ↔ 输入框实时联动单一数据源）。 */
export const activeBrowserAnnotationsAtom = atom<ActiveBrowserAnnotationsSnapshot>(EMPTY_SNAPSHOT);

/** 聊天框批注药丸/列表向浏览器面板派发的定位或原地编辑指令。 */
export const browserAnnotationCommandAtom = atom<BrowserAnnotationCommand>(null);

let commandSeq = 1;

export function createBrowserAnnotationCommand(kind: "reveal" | "edit", id: string): NonNullable<BrowserAnnotationCommand> {
	return { seq: commandSeq++, kind, id };
}

/** 仅非 stale 且有评论内容的批注会参与发送与可发送态判断。 */
export function getUsableBrowserAnnotations(items: readonly BrowserAnnotation[]): BrowserAnnotation[] {
	return items.filter((item) => !item.stale && item.comment.trim().length > 0);
}

function pushPinsBestEffort(items: readonly BrowserAnnotation[]): void {
	if (typeof window === "undefined") return;
	try {
		void window.piDesktop?.browser?.annotation?.setPins?.({ pins: browserAnnotationPins(items) })?.catch(() => {});
	} catch {
		// best-effort：页面未就绪或非 Electron 环境忽略覆盖层同步错误。
	}
}

/** 同步当前激活 tab 的批注到内存表与 Jotai atom（不自动刷 pins，由调用方按 tab 竞态控制）。 */
export function setActiveBrowserAnnotationsState(store: JotaiStore, tabId: string | null, url: string, items: readonly BrowserAnnotation[]): void {
	if (!tabId) {
		store.set(activeBrowserAnnotationsAtom, EMPTY_SNAPSHOT);
		return;
	}
	const next = assignAnnotationIndices(items);
	store.set(activeBrowserAnnotationsAtom, { tabId, url, items: next });
}

/** 在指定 tab 保存批注，若该 tab 仍是激活 tab 则同步 atom。 */
export function syncActiveBrowserAnnotations(store: JotaiStore, tabId: string, url: string, rawNext: readonly BrowserAnnotation[]): BrowserAnnotation[] {
	const next = saveAnnotationTab(tabId, url, rawNext);
	const current = store.get(activeBrowserAnnotationsAtom);
	if (!current.tabId || current.tabId === tabId) {
		store.set(activeBrowserAnnotationsAtom, { tabId, url, items: next });
	}
	return next;
}

/** 删除当前激活 tab 中的某条批注并同步页面角标。 */
export function removeBrowserAnnotationFromActiveTab(store: JotaiStore, id: string): void {
	const current = store.get(activeBrowserAnnotationsAtom);
	if (!current.tabId) return;
	const entry = getAnnotationTab(current.tabId);
	const base = entry?.items ?? current.items;
	const url = entry?.url ?? current.url;
	const next = saveAnnotationTab(
		current.tabId,
		url,
		base.filter((item) => item.id !== id),
	);
	store.set(activeBrowserAnnotationsAtom, { tabId: current.tabId, url, items: next });
	pushPinsBestEffort(next);
}

/** 仅移除某条批注附带的局部截图，保留批注本身。 */
export function removeBrowserAnnotationScreenshotFromActiveTab(store: JotaiStore, id: string): void {
	const current = store.get(activeBrowserAnnotationsAtom);
	if (!current.tabId) return;
	const entry = getAnnotationTab(current.tabId);
	const base = entry?.items ?? current.items;
	const url = entry?.url ?? current.url;
	const next = saveAnnotationTab(
		current.tabId,
		url,
		base.map((item) => {
			if (item.id !== id || !item.screenshot) return item;
			const { screenshot: _drop, ...rest } = item;
			return rest;
		}),
	);
	store.set(activeBrowserAnnotationsAtom, { tabId: current.tabId, url, items: next });
}

/** 清空当前激活 tab 的全部批注并清除页面角标。 */
export function clearActiveBrowserAnnotations(store: JotaiStore): void {
	const current = store.get(activeBrowserAnnotationsAtom);
	if (!current.tabId) return;
	clearAnnotationTab(current.tabId);
	store.set(activeBrowserAnnotationsAtom, { tabId: current.tabId, url: current.url, items: [] });
	pushPinsBestEffort([]);
}

/** 关闭指定 tab 时清理其缓存；若为当前激活 tab 则同步清空 atom。 */
export function clearTabBrowserAnnotations(store: JotaiStore, tabId: string): void {
	clearAnnotationTab(tabId);
	const current = store.get(activeBrowserAnnotationsAtom);
	if (current.tabId === tabId) {
		store.set(activeBrowserAnnotationsAtom, EMPTY_SNAPSHOT);
		pushPinsBestEffort([]);
	}
}

/**
 * 发送前原子消费当前激活 tab 的有效批注：
 * - 返回已消费快照（供投递被拒时回滚）；
 * - 立刻清空对应 tab 的有效批注与页面角标，保留仍处于 stale 的标记。
 */
export function consumeActiveBrowserAnnotations(store: JotaiStore): ActiveBrowserAnnotationsSnapshot | null {
	const current = store.get(activeBrowserAnnotationsAtom);
	if (!current.tabId) return null;
	const entry = getAnnotationTab(current.tabId);
	const base = entry?.items ?? current.items;
	const url = entry?.url ?? current.url;
	const usable = getUsableBrowserAnnotations(base);
	if (usable.length === 0) return null;
	const remaining = base.filter((item) => item.stale || !item.comment.trim());
	const next = saveAnnotationTab(current.tabId, url, remaining);
	store.set(activeBrowserAnnotationsAtom, { tabId: current.tabId, url, items: next });
	pushPinsBestEffort(next);
	return { tabId: current.tabId, url, items: usable };
}

/** 投递被拒/失败时把消费掉的批注合并回原 tab。 */
export function restoreActiveBrowserAnnotations(store: JotaiStore, snapshot: ActiveBrowserAnnotationsSnapshot | null | undefined): void {
	if (!snapshot?.tabId || snapshot.items.length === 0) return;
	const entry = getAnnotationTab(snapshot.tabId);
	const current = store.get(activeBrowserAnnotationsAtom);
	// 页面 URL 已变时不再把旧批注回灌到新页面。
	if (entry && entry.url && snapshot.url && entry.url !== snapshot.url) return;
	const existing = entry?.items ?? (current.tabId === snapshot.tabId ? current.items : []);
	const existingIds = new Set(existing.map((item) => item.id));
	const merged = [...snapshot.items.filter((item) => !existingIds.has(item.id)), ...existing];
	const next = saveAnnotationTab(snapshot.tabId, snapshot.url || entry?.url || "", merged);
	if (current.tabId === snapshot.tabId || !current.tabId) {
		store.set(activeBrowserAnnotationsAtom, { tabId: snapshot.tabId, url: snapshot.url || entry?.url || "", items: next });
		pushPinsBestEffort(next);
	}
}

/** 供只使用 Jotai hooks 的组件（如 ComposerArea）直接调用的写 atom。 */
export const removeBrowserAnnotationAtom = atom(null, (get, set, id: string) => {
	const current = get(activeBrowserAnnotationsAtom);
	if (!current.tabId) return;
	const entry = getAnnotationTab(current.tabId);
	const base = entry?.items ?? current.items;
	const url = entry?.url ?? current.url;
	const next = saveAnnotationTab(
		current.tabId,
		url,
		base.filter((item) => item.id !== id),
	);
	set(activeBrowserAnnotationsAtom, { tabId: current.tabId, url, items: next });
	pushPinsBestEffort(next);
});

export const removeBrowserAnnotationScreenshotAtom = atom(null, (get, set, id: string) => {
	const current = get(activeBrowserAnnotationsAtom);
	if (!current.tabId) return;
	const entry = getAnnotationTab(current.tabId);
	const base = entry?.items ?? current.items;
	const url = entry?.url ?? current.url;
	const next = saveAnnotationTab(
		current.tabId,
		url,
		base.map((item) => {
			if (item.id !== id || !item.screenshot) return item;
			const { screenshot: _drop, ...rest } = item;
			return rest;
		}),
	);
	set(activeBrowserAnnotationsAtom, { tabId: current.tabId, url, items: next });
});

export const clearActiveBrowserAnnotationsAtom = atom(null, (get, set) => {
	const current = get(activeBrowserAnnotationsAtom);
	if (!current.tabId) return;
	clearAnnotationTab(current.tabId);
	set(activeBrowserAnnotationsAtom, { tabId: current.tabId, url: current.url, items: [] });
	pushPinsBestEffort([]);
});
