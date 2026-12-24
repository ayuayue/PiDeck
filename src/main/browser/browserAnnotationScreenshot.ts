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
 * - 优先 CDP Page.captureScreenshot 截取整屏 PNG，再在 NativeImage 内按真实物理像素比例裁剪；
 *   不把 `clip` 传给 CDP——Electron 43 `<webview>` 在 150% DPI 下会忽略 `clip.x/y` 抓到左上角并扰动视口。
 * - CDP 被占用/失败时退 guest.capturePage()，共用同一套物理像素裁剪与 JPEG 编码路径。
 */
export async function captureBrowserAnnotationScreenshot(guest: WebContents, send: CdpSend, request: AnnotationScreenshotRequest): Promise<{ image: BrowserAnnotationScreenshot; source: "cdp" | "capturePage" }> {
	const { clip } = request;
	let full: NativeImage | null = null;
	let source: "cdp" | "capturePage" = "cdp";
	try {
		const result = await send("Page.captureScreenshot", { format: "png" });
		const data = isRecord(result) ? readString(result.data) : "";
		if (!data) throw new Error("empty screenshot payload");
		const buffer = Buffer.from(data, "base64");
		if (buffer.length === 0) throw new Error("empty screenshot buffer");
		full = nativeImage.createFromBuffer(buffer);
		if (full.isEmpty()) throw new Error("invalid screenshot image");
	} catch {
		source = "capturePage";
		try {
			full = await guest.capturePage();
		} catch (fallbackError) {
			throw new BrowserAgentError("screenshot_failed", errorMessage(fallbackError));
		}
	}
	if (!full || full.isEmpty()) throw new BrowserAgentError("screenshot_failed", "页面截图为空");
	const size = full.getSize();
	const scaleX = size.width / Math.max(1, request.viewport.width);
	const scaleY = size.height / Math.max(1, request.viewport.height);
	const cropX = Math.max(0, Math.min(Math.max(0, size.width - 1), Math.floor(clip.x * scaleX)));
	const cropY = Math.max(0, Math.min(Math.max(0, size.height - 1), Math.floor(clip.y * scaleY)));
	const crop = {
		x: cropX,
		y: cropY,
		width: Math.max(1, Math.min(size.width - cropX, Math.round(clip.width * scaleX))),
		height: Math.max(1, Math.min(size.height - cropY, Math.round(clip.height * scaleY))),
	};
	let image = typeof full.crop === "function" ? full.crop(crop) : full;
	if (image.isEmpty()) throw new BrowserAgentError("screenshot_failed", "页面截图无法解码");
	const croppedSize = image.getSize();
	const longestEdge = Math.max(croppedSize.width, croppedSize.height);
	if (longestEdge > request.maxLongEdge) {
		const ratio = request.maxLongEdge / longestEdge;
		image = image.resize({
			width: Math.max(1, Math.round(croppedSize.width * ratio)),
			height: Math.max(1, Math.round(croppedSize.height * ratio)),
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
