import type { WebContents } from "electron";
import type { BrowserCdpSession } from "./cdpSession";
import type { BrowserGuestCandidate } from "./browserTarget";
import { BrowserAgentError, browserAgentErrorCode, errorMessage } from "./browserErrors";
import { BROWSER_ANNOTATION_WORLD_ID, buildAnnotationInspectExpression, buildAnnotationPinsExpression, buildAnnotationScrollExpression } from "./browserAnnotationScripts";
import { buildPageStateExpression } from "./browserPageScripts";
import { captureBrowserAnnotationScreenshot, type AnnotationScreenshotRequest } from "./browserAnnotationScreenshot";
import { isRecord, truncateText } from "./valueRead";
import { computeBrowserAnnotationCaptureClip, normalizeBrowserAnnotationInspection, normalizeBrowserAnnotationViewport } from "../../shared/browserAnnotation";
import {
	BROWSER_ANNOTATION_LIMITS,
	type BrowserAnnotationCaptureInput,
	type BrowserAnnotationCaptureResult,
	type BrowserAnnotationFailure,
	type BrowserAnnotationInspectInput,
	type BrowserAnnotationInspectResult,
	type BrowserAnnotationPageInfo,
	type BrowserAnnotationPin,
	type BrowserAnnotationRect,
	type BrowserAnnotationScrollInput,
	type BrowserAnnotationScrollResult,
	type BrowserAnnotationSetPinsInput,
	type BrowserAnnotationSetPinsResult,
} from "../../shared/types/browserAnnotation";

const CDP_FALLBACK_CODES = new Set(["cdp_busy", "cdp_unavailable"]);

export type BrowserAnnotationServiceDeps = {
	registry: { resolve(): BrowserGuestCandidate<WebContents> | null };
	cdp: BrowserCdpSession;
	/** 测试注入点：默认走 CDP/capturePage 截图模块。 */
	capture?: (guest: WebContents, send: (method: string, params?: Record<string, unknown>) => Promise<unknown>, request: AnnotationScreenshotRequest) => Promise<{ image: { data: string; mimeType: "image/jpeg"; width: number; height: number; cssWidth: number; cssHeight: number }; source: "cdp" | "capturePage" }>;
};

function toFailure(error: unknown): BrowserAnnotationFailure {
	const code = browserAgentErrorCode(error);
	if (code === "browser_not_open" || code === "browser_guest_gone" || code === "invalid_input" || code === "page_script_error" || code === "screenshot_failed" || code === "cdp_busy" || code === "cdp_unavailable") {
		return { ok: false, code, message: truncateText(errorMessage(error), 240) };
	}
	return { ok: false, code: "internal_error", message: "内置浏览器批注操作失败" };
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/** 页面批注的只读采集/滚动/截图编排（不与 browserAgentEnabled 绑定，无 MCP 工具面）。 */
export class BrowserAnnotationService {
	private readonly capture: NonNullable<BrowserAnnotationServiceDeps["capture"]>;

	constructor(private readonly deps: BrowserAnnotationServiceDeps) {
		this.capture = deps.capture ?? captureBrowserAnnotationScreenshot;
	}

	async inspect(input: BrowserAnnotationInspectInput): Promise<BrowserAnnotationInspectResult> {
		try {
			const safe = this.validateInspectInput(input);
			const target = this.requireTarget();
			const expression = buildAnnotationInspectExpression(safe);
			const raw = await this.evaluate(target.guest, expression);
			const result = normalizeBrowserAnnotationInspection(raw, { url: target.url, title: target.title });
			return { ok: true, ...result };
		} catch (error) {
			return toFailure(error);
		}
	}

	async setPins(input: BrowserAnnotationSetPinsInput): Promise<BrowserAnnotationSetPinsResult> {
		try {
			const target = this.requireTarget();
			const pins = this.normalizePins(input?.pins);
			await this.evaluate(target.guest, buildAnnotationPinsExpression(pins));
			return { ok: true };
		} catch (error) {
			return toFailure(error);
		}
	}

	async scrollAt(input: BrowserAnnotationScrollInput): Promise<BrowserAnnotationScrollResult> {
		try {
			const safe = this.validateScrollInput(input);
			if (safe.deltaX === 0 && safe.deltaY === 0) return { ok: true };
			const target = this.requireTarget();
			const page = await this.readPage(target.guest, target.url, target.title);
			const x = Math.round(clamp(safe.xFrac, 0, 1) * page.viewport.width);
			const y = Math.round(clamp(safe.yFrac, 0, 1) * page.viewport.height);
			try {
				await this.deps.cdp.withGuest(target.guest, async (send) => {
					await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: safe.deltaX, deltaY: safe.deltaY, modifiers: 0 });
				});
				return { ok: true };
			} catch (error) {
				const code = browserAgentErrorCode(error);
				if (!code || !CDP_FALLBACK_CODES.has(code)) throw error;
				await this.evaluate(target.guest, buildAnnotationScrollExpression(safe));
				return { ok: true };
			}
		} catch (error) {
			return toFailure(error);
		}
	}

	async captureRegion(input: BrowserAnnotationCaptureInput): Promise<BrowserAnnotationCaptureResult> {
		try {
			const rect = this.validateCaptureRect(input?.rect);
			const targetKind = input?.targetKind === "region" ? "region" : input?.targetKind === "element" ? "element" : null;
			if (!targetKind) throw new BrowserAgentError("invalid_input", "批注目标类型非法");
			const maxLongEdge = typeof input?.maxLongEdge === "number" && Number.isFinite(input.maxLongEdge) ? clamp(Math.round(input.maxLongEdge), 64, 4096) : 1280;
			const quality = typeof input.quality === "number" && Number.isFinite(input.quality) ? clamp(Math.round(input.quality), 1, 100) : 80;
			const target = this.requireTarget();
			const page = await this.readPage(target.guest, target.url, target.title);
			const clip = computeBrowserAnnotationCaptureClip(rect, page.viewport, targetKind);
			if (!clip) throw new BrowserAgentError("invalid_input", "批注目标不在当前视口内");
			const request: AnnotationScreenshotRequest = { clip, viewport: page.viewport, quality, maxLongEdge };
			let captured: Awaited<ReturnType<NonNullable<BrowserAnnotationServiceDeps["capture"]>>>;
			try {
				captured = await this.deps.cdp.withGuest(target.guest, (send) => this.capture(target.guest, send, request));
			} catch (error) {
				const code = browserAgentErrorCode(error);
				if (!code || !CDP_FALLBACK_CODES.has(code)) throw error;
				captured = await this.capture(
					target.guest,
					async () => {
						throw error;
					},
					request,
				);
			}
			return { ok: true, image: captured.image, source: captured.source };
		} catch (error) {
			return toFailure(error);
		}
	}

	private requireTarget(): BrowserGuestCandidate<WebContents> {
		const target = this.deps.registry.resolve();
		if (!target) throw new BrowserAgentError("browser_not_open", "内置浏览器没有打开的页面");
		return target;
	}

	private async evaluate(guest: WebContents, expression: string): Promise<unknown> {
		if (guest.isDestroyed()) throw new BrowserAgentError("browser_guest_gone", "浏览器页面已关闭");
		const executeMain = async (): Promise<unknown> => {
			try {
				return await guest.executeJavaScript(expression, true);
			} catch (error) {
				if (guest.isDestroyed()) throw new BrowserAgentError("browser_guest_gone", "浏览器页面已关闭");
				throw new BrowserAgentError("page_script_error", "页面读取失败，请等待页面加载完成后重试");
			}
		};
		try {
			// isolated world 防止页面扩展/劫持全局对象影响采集；某些 Electron guest 不暴露该方法时退回主世界。
			if (typeof guest.executeJavaScriptInIsolatedWorld === "function") {
				return await guest.executeJavaScriptInIsolatedWorld(BROWSER_ANNOTATION_WORLD_ID, [{ code: expression }], true);
			}
		} catch {
			if (guest.isDestroyed()) throw new BrowserAgentError("browser_guest_gone", "浏览器页面已关闭");
		}
		return executeMain();
	}

	private async readPage(guest: WebContents, fallbackUrl: string, fallbackTitle: string): Promise<BrowserAnnotationPageInfo> {
		const raw = await this.evaluate(guest, buildPageStateExpression());
		const record = isRecord(raw) ? raw : {};
		const { page } = normalizeBrowserAnnotationInspection({ ...record, target: null }, { url: fallbackUrl, title: fallbackTitle });
		return { ...page, viewport: normalizeBrowserAnnotationViewport(page.viewport) };
	}

	private validateInspectInput(input: BrowserAnnotationInspectInput): BrowserAnnotationInspectInput {
		if (!isRecord(input)) throw new BrowserAgentError("invalid_input", "批注检查参数非法");
		if (input.kind === "point") {
			if (!isFiniteNumber(input.x) || !isFiniteNumber(input.y)) throw new BrowserAgentError("invalid_input", "批注坐标非法");
			return { kind: "point", x: clamp(input.x, 0, 1), y: clamp(input.y, 0, 1), compact: input.compact === true };
		}
		if (input.kind === "selector") {
			if (typeof input.selector !== "string" || input.selector.length === 0 || input.selector.length > BROWSER_ANNOTATION_LIMITS.maxSelectorChars) throw new BrowserAgentError("invalid_input", "批注选择器非法");
			if (input.direction !== "self" && input.direction !== "parent" && input.direction !== "child") throw new BrowserAgentError("invalid_input", "批注方向非法");
			return { kind: "selector", selector: input.selector, direction: input.direction, ...(input.scrollIntoView === true ? { scrollIntoView: true } : {}) };
		}
		throw new BrowserAgentError("invalid_input", "批注检查类型非法");
	}

	private normalizePins(rawPins: unknown): BrowserAnnotationPin[] {
		if (!Array.isArray(rawPins)) throw new BrowserAgentError("invalid_input", "批注标记列表非法");
		const pins: BrowserAnnotationPin[] = [];
		for (const raw of rawPins.slice(0, 200)) {
			if (!isRecord(raw)) continue;
			const index = Number(raw.index);
			if (!Number.isFinite(index) || index <= 0 || index > 999) continue;
			const rect = this.validateRect(raw.rect, true);
			if (!rect) continue;
			const summary = typeof raw.summary === "string" ? truncateText(raw.summary, 80) : "";
			pins.push({ index: Math.round(index), rect, ...(raw.fixed === true ? { fixed: true } : {}), ...(summary ? { summary } : {}) });
		}
		return pins;
	}

	private validateRect(raw: unknown, allowZeroSize: boolean): BrowserAnnotationRect | null {
		if (!isRecord(raw)) return null;
		const x = raw.x;
		const y = raw.y;
		const width = raw.width;
		const height = raw.height;
		if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height)) return null;
		if (width < 0 || height < 0 || (!allowZeroSize && (width <= 0 || height <= 0))) return null;
		return {
			x: clamp(x, -1_000_000, 1_000_000),
			y: clamp(y, -1_000_000, 1_000_000),
			width: clamp(width, 0, 1_000_000),
			height: clamp(height, 0, 1_000_000),
		};
	}

	private validateScrollInput(input: BrowserAnnotationScrollInput): BrowserAnnotationScrollInput {
		if (!isRecord(input) || !isFiniteNumber(input.xFrac) || !isFiniteNumber(input.yFrac) || !isFiniteNumber(input.deltaX) || !isFiniteNumber(input.deltaY)) {
			throw new BrowserAgentError("invalid_input", "滚动参数非法");
		}
		return {
			xFrac: clamp(input.xFrac, 0, 1),
			yFrac: clamp(input.yFrac, 0, 1),
			deltaX: clamp(input.deltaX, -1200, 1200),
			deltaY: clamp(input.deltaY, -1200, 1200),
		};
	}

	private validateCaptureRect(raw: unknown): BrowserAnnotationRect {
		const rect = this.validateRect(raw, false);
		if (!rect) throw new BrowserAgentError("invalid_input", "批注截图区域非法");
		return rect;
	}
}
