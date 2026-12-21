import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const binaryPreview = loadTsCommonJs("src/renderer/src/utils/binaryPreview.ts");
const base64Bytes = loadTsCommonJs("src/renderer/src/utils/base64Bytes.ts");

test("binaryPreview: Office / archive / media classification by extension", () => {
	const { getBinaryPreviewKind } = binaryPreview;
	assert.equal(getBinaryPreviewKind("docs/report.docx"), "docx");
	assert.equal(getBinaryPreviewKind("C:\\\\tmp\\\\Report.DOCM"), "docx");
	assert.equal(getBinaryPreviewKind("legacy.doc"), "doc");
	assert.equal(getBinaryPreviewKind("C:\\\\tmp\\\\LEGACY.DOC"), "doc");
	assert.equal(getBinaryPreviewKind("budget.xlsx"), "spreadsheet");
	assert.equal(getBinaryPreviewKind("legacy.XLS"), "spreadsheet");
	assert.equal(getBinaryPreviewKind("bundle.zip"), "archive");
	assert.equal(getBinaryPreviewKind("voice.mp3"), "audio");
	assert.equal(getBinaryPreviewKind("clip.MP4"), "video");
	// 不支持的格式必须回 null（继续走「二进制不支持编辑」提示），不能误报成可预览
	assert.equal(getBinaryPreviewKind("slides.pptx"), null);
	assert.equal(getBinaryPreviewKind("app.exe"), null);
	assert.equal(getBinaryPreviewKind("README.md"), null);
	assert.equal(getBinaryPreviewKind(".hidden"), null);
	// 旧版 .doc 与 docx 同属 32MiB 预览上限，路由表必须给出独立类型
	assert.equal(binaryPreview.BINARY_PREVIEW_MAX_BYTES.doc, 32 * 1024 * 1024);
});

test("binaryPreview: media MIME is only defined for audio/video extensions", () => {
	const { getMediaMimeForPath } = binaryPreview;
	assert.equal(getMediaMimeForPath("a.mp3"), "audio/mpeg");
	assert.equal(getMediaMimeForPath("a.webm"), "video/webm");
	assert.equal(getMediaMimeForPath("a.docx"), undefined);
	assert.equal(getMediaMimeForPath("a.png"), undefined);
});

test("base64ToBytes: decodes UTF-8 bytes back to the original buffer", () => {
	const source = Buffer.from("PiDeck preview 预览", "utf8");
	const decoded = base64Bytes.base64ToBytes(source.toString("base64"));
	assert.deepEqual(Buffer.from(decoded), source);
	// 返回 ArrayBuffer（不是 SharedArrayBuffer 视图），才能直接交给 Blob/docx-preview
	assert.equal(decoded.buffer.constructor.name, "ArrayBuffer");
});

test("FileDiffViewer: office/archive/media previews are dispatched lazily instead of erroring out", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	// 图片/PDF/音视频统一走 Blob URL；Office/zip 交给自带读盘的 BinaryFilePreview
	assert.match(viewer, /getBinaryPreviewKind\(props\.filePath\)/);
	assert.match(viewer, /getMediaMimeForPath\(props\.filePath\)/);
	assert.match(viewer, /<BinaryFilePreview\s/);
	assert.match(viewer, /<audio\s/);
	// video 标签只在 MediaPreview 内：元素必须收缩到画面尺寸，否则控制条被撑到面板底部、还被 overflow 裁掉
	const media = readFileSync("src/renderer/src/components/app/preview/MediaPreview.tsx", "utf8");
	assert.match(media, /<video\s/);
	assert.match(media, /max-h-full max-w-full/);
	// 预览器必须按类型懒加载，不能把 docx/xlsx/doc 解析库拖进首屏 chunk
	const host = readFileSync("src/renderer/src/components/app/preview/BinaryFilePreview.tsx", "utf8");
	assert.match(host, /lazy\(\(\) => import\("\.\/DocxPreview"\)\)/);
	assert.match(host, /lazy\(\(\) => import\("\.\/DocPreview"\)\)/);
	assert.match(host, /lazy\(\(\) => import\("\.\/SheetPreview"\)\)/);
	assert.match(host, /lazy\(\(\) => import\("\.\/ArchivePreview"\)\)/);
	assert.match(host, /BINARY_PREVIEW_MAX_BYTES\[/);
});

test("docx/doc/zip previews never navigate to document-supplied targets", () => {
	// 运行时验证统一净化：外链剥掉可导航属性、图片只留 data:/blob: 并加懒加载/无来源头。
	const { sanitizeRenderedOfficeHtml } = loadTsCommonJs("src/renderer/src/components/app/preview/sanitizeOfficePreview.ts");
	const fakeElement = (attrs) => {
		const map = new Map(Object.entries(attrs));
		return {
			attrs: map,
			getAttribute: (key) => map.get(key) ?? null,
			setAttribute: (key, value) => map.set(key, String(value)),
			removeAttribute: (key) => map.delete(key),
		};
	};
	const anchor = fakeElement({ href: "https://evil.example/a", target: "_blank", rel: "noopener" });
	const externalImg = fakeElement({ src: "https://evil.example/a.png" });
	const dataImg = fakeElement({ src: "data:image/png;base64,AAAA" });
	const blobImg = fakeElement({ src: "blob:https://app.example/1" });
	sanitizeRenderedOfficeHtml({
		querySelectorAll: (selector) => (selector === "a[href]" ? [anchor] : [externalImg, dataImg, blobImg]),
	});
	assert.equal(anchor.attrs.has("href"), false);
	assert.equal(anchor.attrs.has("target"), false);
	assert.equal(anchor.attrs.has("rel"), false);
	assert.equal(anchor.attrs.get("title"), "https://evil.example/a");
	assert.equal(externalImg.attrs.has("src"), false);
	assert.equal(dataImg.attrs.get("src"), "data:image/png;base64,AAAA");
	assert.equal(blobImg.attrs.get("src"), "blob:https://app.example/1");
	assert.equal(dataImg.attrs.get("loading"), "lazy");
	assert.equal(dataImg.attrs.get("referrerpolicy"), "no-referrer");
	const docx = readFileSync("src/renderer/src/components/app/preview/DocxPreview.tsx", "utf8");
	assert.match(docx, /sanitizeRenderedOfficeHtml\(body\)/);
	assert.match(docx, /closest\("a"\)/);
	const doc = readFileSync("src/renderer/src/components/app/preview/DocPreview.tsx", "utf8");
	// 旧版 .doc 走 @file-viewer/doc：默认拦截外链/外链图片，挂载后再统一净化并拦截点击
	assert.match(doc, /externalLinkPolicy: "block"/);
	assert.match(doc, /externalResourcePolicy: "block"/);
	assert.match(doc, /sanitizeRenderedOfficeHtml\(body\)/);
	assert.match(doc, /closest\("a"\)/);
	const archive = readFileSync("src/renderer/src/components/app/preview/ArchivePreview.tsx", "utf8");
	// filter 返回 false：只读中央目录列条目，不把内容解压进内存
	assert.match(archive, /filter: \(file\) => \{/);
	assert.match(archive, /return false;/);
});

test("legacy .doc preview parses a real OLE Word file into HTML", async () => {
	const { parseMsDoc, renderMsDoc } = await import("@file-viewer/doc");
	const buffer = readFileSync("tests/fixtures/legacyWordSample.doc");
	const parsed = parseMsDoc(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
	assert.equal(parsed.kind, "msdoc");
	const text = parsed.blocks
		.filter((block) => block.type === "paragraph")
		.map((block) => block.text)
		.join("\n");
	assert.match(text, /A second test of reviewing/);
	assert.match(text, /Unicode characters/);
	const rendered = renderMsDoc(parsed, { externalLinkPolicy: "block", externalResourcePolicy: "block" });
	assert.match(rendered.html, /msdoc-paragraph/);
	assert.ok(rendered.css.length > 0);
});

test("media playback CSP allows blob: sources", () => {
	const html = readFileSync("src/renderer/index.html", "utf8");
	assert.match(html, /media-src 'self' blob: pideck-sound: pideck-video: pideck-we:/);
});

test("ToolCard: exposes open-file entry points and an output context menu", () => {
	const tools = readFileSync("src/renderer/src/components/session/ToolCallComponents.tsx", "utf8");
	assert.match(tools, /const openableFilePath =\s*diffTarget\?\.path \?\?\s*getToolFilePath\(/);
	assert.match(tools, /ContextMenuTrigger asChild/);
	assert.match(tools, /tool\.copyOutput/);
	// pi 截断提示行同时提供「复制路径」与「打开文件」
	assert.match(tools, /void copyTextWithCopiedNotice\(\s*piTruncation\.fullOutputPath \?\? "",?\s*\)/);
	assert.match(tools, /props\.onOpenFile\?\.\(piTruncation\.fullOutputPath \?\? ""\)/);
	// pi 1.6.1：完整输出没能落盘时改为展示原因（没有路径可点、也没有复制/打开按钮）
	assert.match(tools, /piTruncation\.fullOutputError/);
	assert.match(tools, /t\("tool\.piOutputNotSaved", \{ reason: piTruncation\.fullOutputError \}\)/);
});

test("preview i18n keys exist in zh-CN / en-US and survive into generated zh-TW", () => {
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	const tw = readFileSync("src/renderer/src/i18n/rendererCopy.zh-TW.ts", "utf8");
	for (const key of ["editor.previewFailed", "editor.previewUnavailable", "editor.mediaUnsupported", "editor.archiveEmpty", "editor.archiveSummary", "editor.sheetTruncated", "editor.sheetEmpty", "tool.copyOutput", "tool.piOutputNotSaved"]) {
		assert.match(zh, new RegExp(`"${key.replace(/\./g, "\\.")}":`), `${key} missing in zh-CN`);
		assert.match(en, new RegExp(`"${key.replace(/\./g, "\\.")}":`), `${key} missing in en-US`);
		assert.match(tw, new RegExp(`"${key.replace(/\./g, "\\.")}":`), `${key} missing in generated zh-TW`);
	}
});
