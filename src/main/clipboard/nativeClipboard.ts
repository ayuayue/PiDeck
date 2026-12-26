import { clipboard, ClipboardItem, nativeImage } from "electron";
import { parseClipboardImageDataUrl } from "../../shared/clipboardImage";
import { fileUrlToPath, parseCfHdrop } from "./clipboardFilePaths";

/** 单张剪贴板图片 data URL 上限，避免异常大图撑爆同步/异步 IPC。 */
export const CLIPBOARD_IMAGE_MAX_CHARS = 25 * 1024 * 1024;

export type ClipboardImageWriteResult = {
	ok: boolean;
	reason?: string;
};

export async function readClipboardText(): Promise<string> {
	try {
		return await clipboard.readText();
	} catch {
		return "";
	}
}

export async function readClipboardHtml(): Promise<string> {
	try {
		const html = await readFormat(await clipboard.read(), "text/html");
		return html ? await html.text() : "";
	} catch {
		return "";
	}
}

/** 读位图槽；无图返回空串。 */
export async function readClipboardImageDataUrl(): Promise<string> {
	try {
		const png = await readFormat(await clipboard.read(), "image/png");
		if (!png?.size) return "";
		const image = nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer()));
		return image.isEmpty() ? "" : image.toDataURL();
	} catch {
		return "";
	}
}

/**
 * 把 data URL 写入系统剪贴板位图槽。
 * 必须在主进程执行：Electron 38 起渲染进程/preload 访问 clipboard 已废弃，
 * Windows 上 writeImage 可能静默失败，因此写完再回读确认。
 */
export async function writeClipboardImageDataUrl(dataUrl: unknown): Promise<ClipboardImageWriteResult> {
	if (typeof dataUrl !== "string" || !dataUrl) {
		return { ok: false, reason: "empty-payload" };
	}
	if (dataUrl.length > CLIPBOARD_IMAGE_MAX_CHARS) {
		return { ok: false, reason: "payload-too-large" };
	}
	const parsed = parseClipboardImageDataUrl(dataUrl);
	if (!parsed) return { ok: false, reason: "invalid-data-url" };
	try {
		const image = nativeImage.createFromBuffer(Buffer.from(parsed.base64, "base64"));
		if (image.isEmpty()) return { ok: false, reason: "empty-native-image" };
		const png = new Blob([new Uint8Array(image.toPNG())], { type: "image/png" });
		await clipboard.write([new ClipboardItem({ "image/png": png })]);
		if (!(await readFormat(await clipboard.read(), "image/png"))?.size) return { ok: false, reason: "write-not-readable" };
		return { ok: true };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, reason: `native-exception:${message}` };
	}
}

/** 写纯文本到系统剪贴板。大文本（诊断报告/AI 提示词）必须走主进程，渲染进程直连已在 Electron 38 废弃。 */
export async function writeClipboardText(value: unknown): Promise<ClipboardImageWriteResult> {
	if (typeof value !== "string" || !value) {
		return { ok: false, reason: "empty-payload" };
	}
	try {
		await clipboard.writeText(value);
		// 写完回读确认：Windows 上剪贴板会被第三方工具抢占，静默失败时用户拿到的是旧内容。
		return (await clipboard.readText()) === value ? { ok: true } : { ok: false, reason: "verify-mismatch" };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, reason: `native-exception:${message}` };
	}
}

// Electron 45 maps native file lists to text/uri-list. Keep platform fallbacks
// for clipboard producers exposing only their native format, on the same read.
async function readFormat(items: readonly ClipboardItem[], format: string): Promise<Blob | undefined> {
	const item = items.find((candidate) => candidate.types.includes(format));
	const value = await item?.getType(format);
	return value instanceof Blob ? value : undefined;
}

export async function readClipboardFilePaths(): Promise<string[]> {
	try {
		const items = await clipboard.read();
		const uris = await readFormat(items, "text/uri-list");
		if (uris) {
			const paths = parseUris(await uris.text());
			if (paths.length) return paths;
		}
		const native = (name: string) => readFormat(items, `electron application/osclipboard;format="${name}"`);
		if (process.platform === "win32") {
			try {
				const drop = await native("CF_HDROP");
				if (drop) {
					const paths = parseCfHdrop(Buffer.from(await drop.arrayBuffer()));
					if (paths.length) return paths;
				}
			} catch {
				// Some applications only provide FileNameW.
			}
			const file = await native("FileNameW");
			const path =
				file &&
				Buffer.from(await file.arrayBuffer())
					.toString("ucs2")
					.replace(/\0/g, "")
					.trim();
			return path ? [path] : [];
		}
		const files = await native(process.platform === "darwin" ? "public.file-url" : "x-special/gnome-copied-files");
		return files ? parseUris(await files.text()) : [];
	} catch {
		return [];
	}
}

function parseUris(text: string): string[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.startsWith("file://"))
		.map(fileUrlToPath)
		.filter(Boolean);
}
