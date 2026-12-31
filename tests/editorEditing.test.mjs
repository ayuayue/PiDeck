import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("FileDiffViewer: view mode is editable, diff mode is read-only render", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	// view 模式：有 saveContent 时可编辑（源码即编辑），无独立编辑按钮；
	// 项目外文件（allowSave=false → saveContent 缺失）必须真的只读，不能“能打字但永不保存”。
	assert.match(viewer, /<PierreCodeEditor/);
	assert.match(viewer, /const readOnlyView = !isDiffMode && !props\.saveContent/);
	assert.match(viewer, /readOnly=\{readOnlyView\}/);
	assert.doesNotMatch(viewer, /readOnly=\{false\}/);
	// 只读要显式可见（头部“只读”徽标 + 说明），Ctrl+S 也要给回话而不是静默无反应
	assert.match(viewer, /editor\.readOnlyBadge/);
	assert.match(viewer, /if \(readOnlyView\) \{\n\s*showNotice\(t\("editor\.readOnlyHint"\)\);/);
	// diff 模式：只读差异对比视图（CodeDiffView），不再有编辑态切换/编辑按钮
	assert.match(viewer, /<CodeDiffView/);
	assert.doesNotMatch(viewer, /Edit3/);
	assert.doesNotMatch(viewer, /PencilOff/);
	assert.doesNotMatch(viewer, /setReadOnly/);
	// markdown/html/svg/csv 打开默认预览模式，点「源码」切换才进入编辑态；tab 切换同样重置为默认预览
	assert.match(viewer, /const defaultPreview = !isDiffMode && \(isMarkdown \|\| isHtml \|\| isSvg \|\| isCsv\)/);
	assert.match(viewer, /useState\(defaultPreview\)/);
	assert.match(viewer, /setPreview\(defaultPreview\)/);
});

test("FileDiffViewer: read-only tab can only be unlocked through an explicit confirm", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	const hook = readFileSync("src/renderer/src/hooks/useFileEditor.ts", "utf8");
	const workbench = readFileSync("src/renderer/src/components/workspace/WorkbenchContent.tsx", "utf8");
	const app = rendererAppSource;

	// 只读 tab 的解锁入口只在「真的只读且宿主提供了解锁能力」时渲染
	assert.match(viewer, /onRequestEditable\?:\s*\(\)\s*=>\s*void/);
	assert.match(viewer, /readOnlyView && props\.onRequestEditable &&/);
	// 解锁必须先二次确认，且确认文案要写明会直接写入该路径
	assert.match(viewer, /unlockConfirmOpen && props\.onRequestEditable &&/);
	assert.match(viewer, /<ConfirmDialog/);
	assert.match(viewer, /t\("editor\.unlockEditTitle"\)/);
	assert.match(viewer, /t\("editor\.unlockEditBody",\s*\{\s*path: props\.filePath\s*\}\)/);
	assert.match(viewer, /t\("editor\.unlockEditConfirm"\)/);
	// 确认后只调宿主回调，不允许 FileDiffViewer 自己伪造保存能力
	assert.match(viewer, /props\.onRequestEditable\?\.\(\)/);

	// 宿主侧只翻目标 tab 的 allowSave，不偷偷给项目外路径补 scope（否则等于把写权限放宽到任意路径）
	assert.match(hook, /const allowSaveEditorTab = useCallback\(\(tabId: string\) => \{/);
	assert.match(hook, /setEditorTabs\(prev\.map\(\(tab\) => \(tab\.id === tabId \? \{ \.\.\.tab, allowSave: true \} : tab\)\)\)/);
	assert.match(hook, /allowSaveEditorTab,/);
	// 接线：只有 allowSave=false 的 tab 才拿得到解锁回调
	assert.match(workbench, /onRequestEditable=\{tab\.allowSave \|\| !props\.onAllowSaveTab \? undefined :/);
	assert.match(workbench, /props\.onAllowSaveTab\?\.\(tab\.id\)/);
	assert.match(app, /onAllowSaveTab=\{allowSaveEditorTab\}/);
});

test("FileDiffViewer: debounced auto-save with Ctrl+S immediate save", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	// 自动保存：编辑停止 500ms 后落盘（saveContent 存在时）；内容未变跳过
	assert.match(viewer, /scheduleAutoSave/);
	assert.match(viewer, /setTimeout\(\(\) => \{\n\s*saveTimerRef\.current = null;/);
	assert.match(viewer, /500\);/);
	assert.match(viewer, /lastSavedRef\.current/);
	// dirty 收敛到 reportDirty（内部 setDirty(next) + props.onDirtyChange?.(next)）：内容未变时只清错误、不重复上报
	assert.match(viewer, /const reportDirty = [^}]*setDirty\(next\);\s*props\.onDirtyChange\?\.\(next\);/);
	assert.match(viewer, /if \(latest === lastSavedRef\.current\) \{\n\s*reportDirty\(false\);\n\s*setSaveError\(null\);\n\s*return true;/);
	// 加载完成即建立「已落盘」基准，避免打开后无改动就写盘
	assert.match(viewer, /lastSavedRef\.current = result/);
	// Ctrl+S 立即保存（取消挂起 timer），卸载清理 timer（生命周期配对）
	assert.match(viewer, /void saveNow\(\);/);
	assert.match(viewer, /clearTimeout\(saveTimerRef\.current\)/);
});

test("FileDiffViewer: auto-save reads the latest edit and never reapplies a stale snapshot", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	// 编辑器回调与 debounce timer 之间不能捕获旧 render 的 content，否则停顿 500ms
	// 后会把最后一个字符回滚，编辑器随后将光标带回文档开头。
	assert.match(viewer, /const contentRef = useRef\(content\)/);
	assert.match(viewer, /contentRef\.current = result;\n\s*lineSeparatorRef\.current = [^\n]+;\n\s*setContent\(result\)/);
	assert.match(viewer, /const latest = contentRef\.current;/);
	assert.match(viewer, /contentRef\.current = value;\n\s*setContent\(value\)/);
	// 保存完成后若用户已继续输入，不得用保存开始时的快照覆盖当前编辑内容。
	// 远端令牌与本机指纹的推进由 fileEditorSaveSafety 行为测试覆盖，旧保存代不得更新新标签的基准。
	assert.match(viewer, /if\s*\(saveGeneration\s*!==\s*saveGenerationRef\.current\)\s*return false;\s*baselineRevisionRef\.current\s*=\s*revision;\s*lastSavedRef\.current\s*=\s*latest;/);
	assert.doesNotMatch(viewer, /setContent\(latest\)/);
});

test("editors enable native @pierre/diffs editing, line jump, and JSON markers", () => {
	const { computeJsonMarkers, resolvePierreLanguage, isStrictJsonLanguage } = loadTsCommonJs("src/renderer/src/utils/pierreDiffsSetup.ts", {
		stubs: {
			react: { useEffect: () => {}, useState: (init) => [typeof init === "function" ? init() : init, () => {}] },
			"@pierre/diffs/worker/worker.js?worker": function MockWorker() {},
		},
	});
	assert.equal(resolvePierreLanguage("ts").lang, "typescript");
	assert.equal(isStrictJsonLanguage("json"), true);
	assert.equal(computeJsonMarkers('{"ok":true}').length, 0);
	assert.equal(computeJsonMarkers('{"bad": }').length, 1);

	const editor = readFileSync("src/renderer/src/components/app/PierreCodeEditor.tsx", "utf8");
	assert.match(editor, /from "@pierre\/diffs\/edit"/);
	assert.match(editor, /matchBrackets:\s*true/);
	assert.match(editor, /autoSurround:\s*"default"/);
	assert.match(editor, /searchPanel:\s*"editor"/);
	assert.match(editor, /setMarkers\(/);
	assert.match(editor, /initialLine/);
	assert.match(editor, /setSelections\(/);
});

test("FileDiffViewer: markdown preview reuses .markdown-body + markdown-preview-chrome, no parallel legacy classes", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	const surfaces = readFileSync("src/renderer/src/styles/surfaces.css", "utf8");
	const tailwind = readFileSync("src/renderer/src/styles/tailwind.css", "utf8");
	// 预览容器挂 markdown-body（与会话正文同一排版体系）+ markdown-preview-chrome（预览增量）
	assert.match(viewer, /markdown-body markdown-preview-chrome/);
	// 预览专属增量注册在 tailwind.css 的 @utility（新架构），不允许回落到 legacy surfaces.css 手写类
	assert.match(tailwind, /@utility markdown-preview-chrome/);
	// 响应式内容列：窄面板铺满、超宽面板收在 1200px 居中；上限放内容列，外层滚动容器保持全宽
	assert.match(tailwind, /@utility markdown-preview-column\s*\{[\s\S]*?max-width:\s*1200px/);
	assert.doesNotMatch(tailwind, /max-width:\s*880px/);
	assert.match(viewer, /markdown-body markdown-preview-chrome[^"]*"[\s\S]{0,200}?<div className="markdown-preview-column">/);
	assert.doesNotMatch(surfaces, /\.file-diff-preview/);
	// HTML 预览 iframe 改用 Tailwind 类，不再依赖 legacy 类
	assert.doesNotMatch(viewer, /className="file-diff-preview"/);
	// issue #535：相对图片/相对链接以「被预览 md 所在目录」为基准，不再沿用会话 cwd
	assert.match(viewer, /parentDirectoryOf\(props\.filePath\)/);
	assert.match(viewer, /<FileLinkBaseProvider baseDir=\{markdownPreviewBaseDir\}[\s\S]{0,400}?<MarkdownStream/);
});

test("FileDiffViewer: image/PDF get inline preview via base64 Blob URL", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	const textFile = readFileSync("src/renderer/src/utils/isTextFile.ts", "utf8");
	const ipc = readFileSync("src/main/ipc/filesIpc.ts", "utf8");
	// 判定函数：图片/PDF 从二进制集合中单独识别
	assert.match(textFile, /export function isImageFile/);
	assert.match(textFile, /export function isPdfFile/);
	// 图片扩展名集合只有一份，在 imageMime.ts：这里派生，避免「远端能预览、本地打不开」。
	assert.match(textFile, /BINARY_IMAGE_EXTENSIONS/);
	assert.doesNotMatch(textFile, /IMAGE_EXTENSIONS = new Set/);
	// view 模式图片/PDF/音视频走二进制预览分支；diff 模式维持不支持提示
	assert.match(viewer, /!isDiffMode && \(isImageFile\(props\.filePath\) \|\| isPdfFile\(props\.filePath\) \|\| isAudio \|\| isVideo\)/);
	// 不用 file:// 直链：dev 模式 http 页面加载 file:// 子资源会被 Chromium webSecurity 拦截
	// （"Not allowed to load local resource"）；改为主进程读 base64 → Blob URL
	assert.doesNotMatch(viewer, /file:\/\/\//);
	assert.match(viewer, /readBase64/);
	assert.match(viewer, /URL\.createObjectURL/);
	assert.match(viewer, /URL\.revokeObjectURL/);
	assert.match(viewer, /imageMimeOrBinary/);
	assert.match(viewer, /className="file-diff-media-preview"/);
	assert.match(viewer, /className="file-diff-pdf-preview"/);
	assert.match(viewer, /editor\.pdfPreview/);
	// 主进程 handler：读文件转 base64，ENOENT 返回空串（渲染层走「不支持」提示）
	assert.match(ipc, /filesReadBase64/);
	assert.match(ipc, /readFile\(readablePath\)\)\.toString\("base64"\)/);
	assert.match(ipc, /code === "ENOENT"/);
});

test("FileDiffViewer: SVG preview via content data URL, media fills the pane", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	const css = readFileSync("src/renderer/src/styles/surfaces.css", "utf8");
	// SVG 是文本（可编辑），预览按钮与 md/html 同待遇；预览渲染为 data URL 图片
	assert.match(viewer, /const isSvg = ext === "svg"/);
	assert.match(viewer, /\(isMarkdown \|\| isHtml \|\| isSvg \|\| isCsv\) && !isDiffMode/);
	assert.match(viewer, /data:image\/svg\+xml;charset=utf-8/);
	assert.match(viewer, /encodeURIComponent\(content\)/);
	// 图片占满预览区：width/height 100% + contain（小图放大、大图缩小、不变形）
	assert.match(css, /\.file-diff-media-preview img \{\n\s*\/\* 占满预览区/);
	assert.match(css, /width: 100%;\n\s*height: 100%;\n\s*object-fit: contain;/);
});
