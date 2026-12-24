/** 内置浏览器「元素批注并提问」的共享契约：主进程采集、渲染层展示与消息草稿共用。 */

export type BrowserAnnotationDevice = "pc" | "mobile" | "tablet";

export type BrowserAnnotationRect = { x: number; y: number; width: number; height: number };

export type BrowserAnnotationViewport = { width: number; height: number };

export type BrowserAnnotationPoint = { x: number; y: number };

export type BrowserAnnotationPageInfo = {
	url: string;
	title: string;
	viewport: BrowserAnnotationViewport;
	scroll: BrowserAnnotationPoint;
	devicePixelRatio: number;
};

export type BrowserAnnotationPage = BrowserAnnotationPageInfo & { device: BrowserAnnotationDevice };

export type BrowserAnnotationElementTarget = {
	kind: "element";
	selector: string;
	elementPath: string;
	tag: string;
	role?: string;
	name?: string;
	text?: string;
	outerHTML?: string;
	cssClasses?: string;
	computedStyles?: Record<string, string>;
	/** 选择时的视口 CSS px 坐标。 */
	rect: BrowserAnnotationRect;
	/** 选择时的文档 CSS px 坐标（视口坐标 + 滚动偏移）。 */
	documentRect: BrowserAnnotationRect;
	/** fixed 元素的标记锚定视口而不是文档。 */
	fixed?: boolean;
};

export type BrowserAnnotationRegionTarget = {
	kind: "region";
	rect: BrowserAnnotationRect;
	documentRect: BrowserAnnotationRect;
};

export type BrowserAnnotationTarget = BrowserAnnotationElementTarget | BrowserAnnotationRegionTarget;

export type BrowserAnnotationScreenshot = {
	data: string;
	mimeType: "image/jpeg";
	width: number;
	height: number;
	cssWidth: number;
	cssHeight: number;
};

export type BrowserAnnotation = {
	id: string;
	/** 展示编号（1-based，随增删重排）。 */
	index: number;
	comment: string;
	target: BrowserAnnotationTarget;
	page: BrowserAnnotationPage;
	screenshot?: BrowserAnnotationScreenshot;
	/** 页面刷新/布局变化后按选择器无法再可靠定位。 */
	stale?: boolean;
};

export type BrowserAnnotationPin = {
	index: number;
	rect: BrowserAnnotationRect;
	fixed?: boolean;
	summary?: string;
};

export type BrowserAnnotationInspectInput = { kind: "point" /** 视口归一化坐标 0..1 */; x: number; y: number; compact?: boolean } | { kind: "selector"; selector: string; direction: "self" | "parent" | "child"; scrollIntoView?: boolean };

export type BrowserAnnotationErrorCode = "browser_not_open" | "browser_guest_gone" | "invalid_input" | "page_script_error" | "screenshot_failed" | "cdp_busy" | "cdp_unavailable" | "forbidden" | "internal_error";

export type BrowserAnnotationFailure = { ok: false; code: BrowserAnnotationErrorCode; message: string };

export type BrowserAnnotationInspectResult = { ok: true; page: BrowserAnnotationPageInfo; target: BrowserAnnotationTarget | null } | BrowserAnnotationFailure;

export type BrowserAnnotationSetPinsInput = { pins: BrowserAnnotationPin[] };
export type BrowserAnnotationSetPinsResult = { ok: true } | BrowserAnnotationFailure;

export type BrowserAnnotationScrollInput = { xFrac: number; yFrac: number; deltaX: number; deltaY: number };
export type BrowserAnnotationScrollResult = { ok: true } | BrowserAnnotationFailure;

export type BrowserAnnotationCaptureInput = {
	rect: BrowserAnnotationRect;
	targetKind: "element" | "region";
	maxLongEdge?: number;
	quality?: number;
};
export type BrowserAnnotationCaptureResult = { ok: true; image: BrowserAnnotationScreenshot; source: "cdp" | "capturePage" } | BrowserAnnotationFailure;

export const BROWSER_ANNOTATION_LIMITS = {
	maxAnnotations: 100,
	maxCommentChars: 4000,
	maxNameChars: 120,
	maxTextChars: 200,
	maxSelectorChars: 400,
	maxPathChars: 300,
	maxHtmlChars: 3000,
	maxUrlChars: 500,
	maxTitleChars: 160,
} as const;
