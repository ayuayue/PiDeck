import type { MutableRefObject } from "react";
import { BROWSER_ANNOTATION_LIMITS, type BrowserAnnotation, type BrowserAnnotationDevice, type BrowserAnnotationElementTarget, type BrowserAnnotationPageInfo, type BrowserAnnotationRegionTarget, type BrowserAnnotationScreenshot } from "../../../../../shared/types/browserAnnotation";

export type AnnotationTabEntry = { url: string; items: BrowserAnnotation[] };

/** 当前浏览器标签的批注只存渲染层（按 tabId 隔离）；guest 只持有可重建的编号覆盖层。 */
const annotationTabs = new Map<string, AnnotationTabEntry>();

export function getAnnotationTab(tabId: string | null | undefined): AnnotationTabEntry | undefined {
	return tabId ? annotationTabs.get(tabId) : undefined;
}

export function clearAnnotationTab(tabId: string): void {
	annotationTabs.delete(tabId);
}

/** 非 stale 批注连续编号（1..N），stale 的编号为 0（不进入编号覆盖层与对话上下文）。 */
export function assignAnnotationIndices(items: readonly BrowserAnnotation[]): BrowserAnnotation[] {
	let nextIndex = 0;
	return items.map((item) => ({ ...item, index: item.stale ? 0 : ++nextIndex }));
}

export function saveAnnotationTab(tabId: string, url: string, rawNext: readonly BrowserAnnotation[]): BrowserAnnotation[] {
	const next = assignAnnotationIndices(rawNext);
	if (next.length > 0) annotationTabs.set(tabId, { url, items: next });
	else annotationTabs.delete(tabId);
	return next;
}

export function normalizeAnnotationComment(value: string): string {
	return value.replace(/\r\n/g, "\n").trim().slice(0, BROWSER_ANNOTATION_LIMITS.maxCommentChars);
}

export function createAnnotationId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `ann-${crypto.randomUUID()}`;
	return `ann-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

export type BrowserAnnotationPhase = "idle" | "picking" | "selected" | "commenting";

export type BrowserAnnotationSelection = {
	target: BrowserAnnotationElementTarget | BrowserAnnotationRegionTarget;
	page: BrowserAnnotationPageInfo;
};

export type BrowserAnnotationDraft = {
	target: BrowserAnnotationElementTarget | BrowserAnnotationRegionTarget;
	page: BrowserAnnotationPageInfo;
	comment: string;
	includeScreenshot: boolean;
	saving: boolean;
	editingId?: string;
	existingScreenshot?: BrowserAnnotationScreenshot;
	error?: string;
};

export type UseBrowserAnnotationsOptions = {
	webviewRef: MutableRefObject<WebviewElement | null>;
	tabId: string | null;
	url: string;
	device: BrowserAnnotationDevice;
	fullscreen: boolean;
	/** 页面未就绪/加载失败/无 tab 时禁止进入批注。 */
	disabled?: boolean;
};

/** 引导页/新会话草稿尚未晋升为 catalog 会话时 currentSessionIdAtom 为空，但输入框已有虚拟会话 id。 */
export function visibleComposerSessionId(): string | undefined {
	if (typeof document === "undefined") return undefined;
	const nodes = Array.from(document.querySelectorAll<HTMLElement>(".composer[data-session-id]"));
	for (const node of nodes) {
		const id = node.getAttribute("data-session-id");
		if (!id) continue;
		const rect = node.getBoundingClientRect();
		if (rect.width > 0 && rect.height > 0) return id;
	}
	return undefined;
}
