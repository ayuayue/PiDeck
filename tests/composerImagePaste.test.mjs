import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sessionComposerControllerSource } from "./helpers/sessionComposerControllerSources.mjs";
import { COMPOSER_ATTACHMENT_BUDGET_BYTES, ComposerImageError, attachmentBytes, base64DataBytes, dataUrlToFile, getClipboardImageFiles, imageMimeTypeFromPath, isImageFilePath, processComposerImageFile } from "../src/renderer/src/utils/composerImages.ts";
import { preloadSource } from "./helpers/preloadSources.mjs";

/**
 * 会话附件两条修复的回归测试：
 * 1) 附件选择器默认只选文件（Windows 上 openFile+openDirectory 并存会退化「只选文件夹」）；
 * 2) 复制图片文件粘贴 → 附加图片预览，失败回退 @path 引用。
 */

// ── 纯函数：图片路径判定 / MIME 推导 / dataURL→File ──

test("isImageFilePath 识别受支持图片扩展名（大小写/空格/多段扩展名）", () => {
	assert.equal(isImageFilePath("C:\\Users\\me\\Pictures\\shot.PNG"), true);
	assert.equal(isImageFilePath("/home/me/photo.jpeg"), true);
	assert.equal(isImageFilePath("/home/me/a b.webp"), true);
	assert.equal(isImageFilePath("C:\\Users\\me\\archive.tar.png"), true);
	assert.equal(isImageFilePath("/home/me/doc.txt"), false);
	assert.equal(isImageFilePath("/home/me/photo.bmp"), false);
	assert.equal(isImageFilePath("/home/me/noext"), false);
	assert.equal(isImageFilePath("C:\\Users\\me\\folder"), false);
});

test("imageMimeTypeFromPath 按扩展名推导 MIME", () => {
	assert.equal(imageMimeTypeFromPath("a.png"), "image/png");
	assert.equal(imageMimeTypeFromPath("a.jpg"), "image/jpeg");
	assert.equal(imageMimeTypeFromPath("a.JPEG"), "image/jpeg");
	assert.equal(imageMimeTypeFromPath("a.gif"), "image/gif");
	assert.equal(imageMimeTypeFromPath("a.webp"), "image/webp");
	assert.equal(imageMimeTypeFromPath("a.svg"), "image/svg+xml");
	assert.equal(imageMimeTypeFromPath("a.avif"), "image/avif");
	assert.equal(imageMimeTypeFromPath("a.bmp"), "image/bmp");
	assert.equal(imageMimeTypeFromPath("a.ico"), "image/x-icon");
	assert.equal(imageMimeTypeFromPath("a.unknown"), "image/png");
});

test("dataUrlToFile 解码 base64 字节、MIME 与文件名正确", async () => {
	// base64("ABC") = QUJD
	const file = dataUrlToFile("data:image/png;base64,QUJD", "image/png", "shot.png");
	assert.equal(file.name, "shot.png");
	assert.equal(file.type, "image/png");
	assert.equal(file.size, 3);
	assert.deepEqual(Array.from(new Uint8Array(await file.arrayBuffer())), [65, 66, 67]);
});

// ── 源码级接线断言：对话框 properties 与粘贴分支 ──

const filesSystemIpc = readFileSync("src/main/ipc/filesSystemIpc.ts", "utf8");
const filesIpc = readFileSync("src/main/ipc/filesIpc.ts", "utf8");
const preload = preloadSource;
const controller = sessionComposerControllerSource;

test("附件选择器默认仅选文件，includeDirectories 才同时选目录", () => {
	// 默认 properties 不含 openDirectory（Windows 上并存会退化为「只选文件夹」）
	assert.match(filesSystemIpc, /properties: options\?\.includeDirectories\s*\?\s*\["openFile", "openDirectory", "multiSelections"\]\s*:\s*\["openFile", "multiSelections"\]/);
	assert.match(preload, /pickFiles: \(options\?:\s*\{ title\?: string; includeDirectories\?: boolean \}\)/);
});

test("readBase64 支持 maxBytes 预检，粘贴图片超大时主进程拦截", () => {
	assert.match(filesIpc, /filesReadBase64,\s*async \(event, path: unknown, maxBytes\?: unknown, scope\?: unknown\)/);
	assert.match(filesIpc, /FILE_TOO_LARGE/);
	assert.match(preload, /readBase64: \(path: string \| ProjectFileTarget, maxBytes\?: number, scope\?: ProjectFileAccessScope\)/);
});

test("onPaste 图片文件走预览分支，失败回退 @path 引用", () => {
	assert.match(controller, /clipboardPaths\.every\(isImageFilePath\)/);
	assert.match(controller, /pasteClipboardImages\(clipboardPaths, event\.clipboardData\)/);
	assert.match(controller, /readBase64\(path, COMPOSER_IMAGE_MAX_BYTES\)/);
	assert.match(controller, /insertFilePathRefs\(paths\)/);
});

test("粘贴图片读取失败时兜底剪贴板位图，不直接退化成 @path 引用", () => {
	// 路径文件被删/超大时：事件粘贴取 clipboardData 位图，右键粘贴取 Electron 剪贴板位图
	assert.match(controller, /getClipboardImageFiles\(dataTransfer\)/);
	assert.match(controller, /desktopApi\.clipboard\.readImage\(\)/);
	assert.match(controller, /clipboard-image\.png/);
});

test("位图事件项只剩 0 字节占位时回退 Electron 位图槽", () => {
	assert.match(controller, /getClipboardImageFiles\(event\.clipboardData\)/);
	assert.match(controller, /item\.kind === "file" && item\.type\.startsWith\("image\/"\)/);
	assert.match(controller, /addClipboardImageFiles\(\[\]\)/);
	assert.match(controller, /desktopApi\.clipboard\.readImage\(\)/);
	assert.match(controller, /app\.imageReadFailed/);
});

test("位图分支仍优先；纯文本不再自动提取为 @ 路径引用", () => {
	// 微信等复制图片：剪贴板=位图+text 槽缓存路径（无 CF_HDROP）。位图分支存在即可。
	// 用户反馈：粘贴 /foo/bar 等含斜杠文本不应被自动转成引用 chip（无法编辑光标），
	// 故纯文本路径提取分支已移除，普通粘贴一律按纯文本插入。
	const imageBranch = controller.indexOf("getClipboardImageFiles(event.clipboardData)");
	assert.ok(imageBranch >= 0, "位图分支应存在");
	assert.doesNotMatch(controller, /extractPastedPath\(/, "不应再自动提取纯文本路径");
	assert.match(controller, /paths\.every\(isImageFilePath\)/);
	assert.match(controller, /位图才是用户要的内容/);
});

test("右键粘贴：图片/文件路径走 controller，纯文本返回 false 交给编辑器", () => {
	assert.match(controller, /pasteFromClipboard/);
	assert.match(controller, /onPasteClipboard: pasteFromClipboard/);
	assert.match(controller, /Promise<boolean>/);
	const tipTap = readFileSync("src/renderer/src/components/session/composer/TipTapComposer.tsx", "utf8");
	assert.match(tipTap, /const handled = await props\.onPasteClipboard\?\.\(\);/);
	assert.match(tipTap, /if \(!handled\) insertClipboard\(editor\);/);
});

test("preload 暴露剪贴板位图读取（readImage，空图返回空串）", () => {
	// Electron 38：preload 不得直连 clipboard，读取走主进程 sendSync。
	assert.match(preload, /readImage: \(\) => clipboardSync\(ipcChannels\.clipboardReadImage, ""\)/);
	assert.doesNotMatch(preload, /clipboard\.readImage\(\)/);
});

test("base64DataBytes/attachmentBytes：字符长度折算字节与求和（附件预算的判定基础）", () => {
	assert.equal(base64DataBytes(undefined), 0);
	assert.equal(base64DataBytes(""), 0);
	// 4/3 字符 → 3 字节；预算用途允许 padding 误差
	assert.equal(base64DataBytes("QUJD"), 3);
	assert.equal(base64DataBytes("QQ=="), 1);
	// 混合 ref（无 data）与内联形态：只计内联
	assert.equal(attachmentBytes([{ data: "QUJD" }, { data: "QQ==" }]), 4);
	assert.equal(attachmentBytes([{}, { data: "QUJD" }]), 3);
	// 预算量级独立断言：32MiB
	assert.equal(COMPOSER_ATTACHMENT_BUDGET_BYTES, 32 * 1024 * 1024);
});

test("附件预算在 addImageFiles 入口拦截（源码契约：不静默截断，逐张判定）", () => {
	// 空白容忍：格式化改缩进不破坏断言
	assert.match(controller, /COMPOSER_ATTACHMENT_BUDGET_BYTES/);
	assert.match(controller, /attachmentBytes\(\s*store\.get\(sessionAttachmentsBySessionIdAtomFamily\(sessionId\)\)\s*\)/);
	assert.match(controller, /app\.imageBudgetExceeded/);
	// 拒绝后 continue（不中断循环：后续小图仍可补进），不是静默丢整批
	assert.match(controller, /currentBytes \+ base64DataBytes\(image\.data\) > COMPOSER_ATTACHMENT_BUDGET_BYTES\)\s*\{[\s\S]*?continue;/);
});

test("Windows 剪贴板位图的 0 字节占位 File 被过滤、空图片被拒绝", async () => {
	const empty = new File([], "empty.png", { type: "image/png" });
	const real = new File([new Uint8Array([1, 2, 3])], "real.png", { type: "image/png" });
	const dataTransfer = { items: [empty, real].map((file) => ({ kind: "file", type: "image/png", getAsFile: () => file })) };
	assert.deepEqual(getClipboardImageFiles(dataTransfer), [real]);
	await assert.rejects(
		() => processComposerImageFile(empty),
		(error) => error instanceof ComposerImageError && error.code === "read-failed",
	);
});
