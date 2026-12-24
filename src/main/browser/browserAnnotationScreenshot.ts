import { nativeImage, type NativeImage, type WebContents } from "electron";
import { BrowserAgentError, errorMessage } from "./browserErrors";
import type { CdpSend } from "./cdpSession";
import { isRecord, readString } from "./valueRead";
import type { BrowserAnnotationRect, BrowserAnnotationScreenshot, BrowserAnnotationViewport } from "../../shared/types/browserAnnotation";

export type AnnotationScreenshotRequest = {
	/** 视口 CSS px 的裁剪区（已夹在视口内）。 */
	clip: BrowserAnnotationRect;
	viewport: BrowserAnnotationViewport;
	quality: number;
	maxLongEdge: number;
};

/**
 * 截取批注目标的局部画面（保留页面内的批注编号层）：
 * - 优先 CDP Page.captureScreenshot（当前帧，clip 为视口 CSS px）；
 * - CDP 被占用/失败时退 guest.capturePage()，按物理像素比例裁剪，source 标明兜底。
 */
export async function captureBrowserAnnotationScreenshot(guest: WebContents, send: CdpSend, request: AnnotationScreenshotRequest): Promise<{ image: BrowserAnnotationScreenshot; source: "cdp" | "capturePage" }> {
	const { clip } = request;
	let buffer: Buffer | null = null;
	let source: "cdp" | "capturePage" = "cdp";
	try {
		const result = await send("Page.captureScreenshot", {
			format: "jpeg",
			quality: request.quality,
			clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
			captureBeyondViewport: false,
		});
		const data = isRecord(result) ? readString(result.data) : "";
		if (!data) throw new Error("empty screenshot payload");
		buffer = Buffer.from(data, "base64");
	} catch {
		source = "capturePage";
		try {
			const full = await guest.capturePage();
			const size = full.getSize();
			const scaleX = size.width / Math.max(1, request.viewport.width);
			const scaleY = size.height / Math.max(1, request.viewport.height);
			const crop = {
				x: Math.max(0, Math.floor(clip.x * scaleX)),
				y: Math.max(0, Math.floor(clip.y * scaleY)),
				width: Math.max(1, Math.min(size.width - Math.floor(clip.x * scaleX), Math.round(clip.width * scaleX))),
				height: Math.max(1, Math.min(size.height - Math.floor(clip.y * scaleY), Math.round(clip.height * scaleY))),
			};
			const cropped = typeof full.crop === "function" ? full.crop(crop) : full;
			buffer = cropped.toPNG();
		} catch (fallbackError) {
			throw new BrowserAgentError("screenshot_failed", errorMessage(fallbackError));
		}
	}
	if (!buffer || buffer.length === 0) throw new BrowserAgentError("screenshot_failed", "页面截图为空");
	let image = nativeImage.createFromBuffer(buffer);
	if (image.isEmpty()) throw new BrowserAgentError("screenshot_failed", "页面截图无法解码");
	const size = image.getSize();
	const longestEdge = Math.max(size.width, size.height);
	if (longestEdge > request.maxLongEdge) {
		const ratio = request.maxLongEdge / longestEdge;
		image = image.resize({
			width: Math.max(1, Math.round(size.width * ratio)),
			height: Math.max(1, Math.round(size.height * ratio)),
			quality: "good",
		});
	}
	const resized = image.getSize();
	const jpeg = image.toJPEG(request.quality);
	return {
		source,
		image: {
			data: jpeg.toString("base64"),
			mimeType: "image/jpeg",
			width: resized.width,
			height: resized.height,
			cssWidth: clip.width,
			cssHeight: clip.height,
		},
	};
}

export type { NativeImage };
