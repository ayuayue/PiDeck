import { el, panel } from "./ui.js";

const MAX_FILE = 4 * 1024 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;

// Match the signatures checked by the sender, even when the picker supplies a misleading MIME type.
async function checkFormat(file) {
	let header;
	try {
		header = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
	} catch {
		throw new Error("无法读取图片，请重新选择");
	}
	if (file.type === "image/png" && header.startsWith("\x89PNG\r\n\x1a\n")) return;
	if (file.type === "image/jpeg" && header.startsWith("\xff\xd8\xff")) return;
	if (file.type === "image/webp" && header.startsWith("RIFF") && header.slice(8) === "WEBP") return;
	throw new Error("图片格式无效，仅支持 PNG、JPEG 和 WebP");
}

// Decode one image at a time and cap the canvas size on memory-constrained phones.
async function compress(file, limit) {
	let url, canvas;
	try {
		const image = new Image();
		image.src = url = URL.createObjectURL(file);
		await image.decode();
		const { naturalWidth: width, naturalHeight: height } = image;
		const longest = Math.max(width, height);
		canvas = el("canvas");
		const ctx = canvas.getContext("2d");
		for (let edge = Math.min(longest, 2560); edge > 0; edge = Math.floor(edge * 0.7)) {
			canvas.width = Math.max(1, Math.round(width * edge / longest));
			canvas.height = Math.max(1, Math.round(height * edge / longest));
			// Transparent screenshots need a light backing when flattened to JPEG.
			ctx.fillStyle = "white";
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
			for (const quality of [0.9, 0.72]) {
				const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
				if (!blob?.size || blob.type !== "image/jpeg") throw new Error();
				if (blob.size <= limit) return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: blob.type });
			}
			if (edge <= 320) break;
		}
	} catch {
		throw new Error("无法压缩图片，请检查图片是否损坏或换一张较小的图片");
	} finally {
		if (url) URL.revokeObjectURL(url);
		if (canvas) canvas.width = canvas.height = 0;
	}
	throw new Error("压缩后仍超过合计 8 MiB，请移除部分图片后重试");
}

export async function prepareImages(files, existing) {
	const result = [...existing, ...files];
	if (result.length > 4) throw new Error("最多 4 张图片，请减少选择数量");
	let remaining = MAX_TOTAL - existing.reduce((sum, file) => sum + file.size, 0);
	if (existing.some(file => file.size > MAX_FILE) || remaining < files.length) {
		throw new Error("每张限 4 MiB，合计限 8 MiB，请先移除部分图片");
	}
	for (const file of result) await checkFormat(file);

	// Reserve small originals first, then divide the remaining bytes among larger new images.
	const order = files.map((_, index) => index).sort((a, b) => files[a].size - files[b].size);
	for (const [i, index] of order.entries()) {
		const limit = Math.min(MAX_FILE, Math.floor(remaining / (files.length - i)));
		const file = files[index];
		const prepared = file.size <= limit ? file : await compress(file, limit);
		result[existing.length + index] = prepared;
		remaining -= prepared.size;
	}
	return result;
}

// The thumbnail owns its blob URL and may reuse it after the panel closes.
export function previewImage(src) {
	const image = el("img", "wide");
	image.alt = "附图";
	image.onerror = () => image.replaceWith(el("p", "empty danger", "无法预览图片"));
	image.src = src;
	panel("图片预览", el("div", "scroll stack image-preview", image));
}
