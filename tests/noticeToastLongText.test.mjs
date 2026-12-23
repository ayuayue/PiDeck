// toast 长文本「查看详情」契约（长标题/正文截断显示，完整内容进详情弹窗，复制不截断）。
//
// 背景：ask 等场景的 toast 标题可能特别长，卡片被撑得很高、观感差。契约：
//  1. 卡片对标题/正文做 max-height 截断，并用 scrollHeight > clientHeight 检测溢出；
//  2. 截断时提供「查看详情」入口，点击后先 dismiss toast 再打开详情弹窗
//     （toast z-index 远高于 dialog，卡片不关会浮在遮罩上方）；
//  3. 详情弹窗宿主必须挂在 Toaster 常驻层（sonner.tsx），不能挂在卡片内部——
//     点详情会卸载 toast 卡片，弹窗若在其内部会被连带卸载；
//  4. 复制按钮始终复制完整文本（标题 + 换行 + 正文），不受截断影响；
//  5. i18n key 在 zh-CN / en-US 同步存在。

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const card = readFileSync("src/renderer/src/components/ui-shadcn/notice-toast.tsx", "utf8");
// 弹窗本体单独一个文件（notice-toast 若 import MarkdownStream 会经 MarkdownLink → utils/notice 成环，
// 见该文件头注释），因此卡片与弹窗的契约断言分别扫两个文件
const dialog = readFileSync("src/renderer/src/components/ui-shadcn/notice-details-dialog.tsx", "utf8");
const toaster = readFileSync("src/renderer/src/components/ui-shadcn/sonner.tsx", "utf8");
const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
const notice = readFileSync("src/renderer/src/utils/notice.ts", "utf8");
const surfacesCss = readFileSync("src/renderer/src/styles/surfaces.css", "utf8");

test("toast card clamps long title/description and detects overflow", () => {
	// 标题最多 3 行（leading-5 → 60px），正文最多 4 行（leading-4 → 64px）
	assert.match(card, /max-h-\[60px\][^\n]*overflow-hidden/);
	assert.match(card, /max-h-\[64px\][^\n]*overflow-hidden/);
	// 溢出检测：scrollHeight > clientHeight（纯 overflow-hidden 方案，line-clamp 下不可靠）
	assert.match(card, /scrollHeight > el\.clientHeight \+ 1/);
	assert.match(card, /useLayoutEffect/);
});

test("sonner and fallback toasts share a bounded responsive width", () => {
	// Sonner 默认宽度是固定像素值；覆盖 --width 后，超长标题只能在 420px 内换行。
	assert.match(toaster, /style=\{\{ "--width": "min\(420px, calc\(100vw - var\(--space-8\)\)\)" \} as React\.CSSProperties\}/);
	// Toaster 未挂载时的 DOM 兜底也必须跟随同一上限，避免两条渲染路径表现分叉。
	assert.match(notice, /"width:min\(420px, calc\(100vw - var\(--space-8\)\)\)"/);
	assert.match(notice, /"width:100%"/);
	assert.match(card, /min-w-0/);
	assert.match(card, /break-words/);
});

test("custom-card toast keeps a definite width inside the toaster bound", () => {
	// sonner 只给 data-styled=true 的内置 toast 设 width:var(--width)；toast.custom 渲染的
	// li 是 data-styled=false，没有确定宽度时会按 min-content 被超长不可断串（base64/URL）
	// 撑出视口。回归：必须显式给自定义卡片 li 补宽度。
	assert.match(surfacesCss, /\[data-sonner-toaster\] \[data-sonner-toast\]\[data-styled="false"\] \{\s*width: var\(--width\);\s*\}/);
});

test("truncated card offers view-details and dismisses toast before opening the dialog", () => {
	assert.match(card, /t\("notice\.viewDetails"\)/);
	// 点击详情：先 openNoticeDetails 带 kind/完整文本，再 toast.dismiss(toastId)
	assert.match(card, /openNoticeDetails\(\{ title, description, kind \}\)/);
	assert.match(card, /toast\.dismiss\(toastId\)/);
});

test("details dialog host lives in the Toaster layer, not inside the toast card", () => {
	// 弹窗组件导出自 notice-details-dialog，由 sonner.tsx 的 Toaster 常驻挂载并注册 opener
	assert.match(dialog, /export function NoticeDetailsDialog/);
	assert.match(card, /export function setNoticeDetailsOpener/);
	assert.match(card, /export function openNoticeDetails/);
	assert.match(toaster, /setNoticeDetailsOpener\(setDetails\)/);
	assert.match(toaster, /<NoticeDetailsDialog/);
	// Toaster 必须从新文件取弹窗组件（旧路径已随拆分移除）
	assert.match(toaster, /import \{ NoticeDetailsDialog \} from "\.\/notice-details-dialog"/);
	// 卡片内部不得直接渲染弹窗（否则随 toast 卸载被连带关闭）
	assert.doesNotMatch(card, /<NoticeDetailsDialog/);
});

test("copy keeps the full text regardless of truncation", () => {
	// 卡片与弹窗的复制语义一致：有正文时「标题\n正文」，否则仅标题（拼接在截断之后，不受显示截断影响）
	const copySemantic = (source) => source.match(/const copyText = ([^\n]+);/g) ?? [];
	const cardCopies = [...copySemantic(card), ...copySemantic(dialog)].filter((line) => line.includes("description"));
	assert.ok(cardCopies.length >= 2, `card and dialog must each keep full-text copy semantics, got: ${cardCopies.length}`);
	// 复制走完整 copyText，且复制入口不在 truncated 条件内（截断与否都可复制）
	assert.match(card, /writeClipboard\(copyText\)/);
	assert.match(dialog, /writeClipboard\(copyText\)/);
	assert.doesNotMatch(card, /truncated \?[\s\S]{0,200}handleCopy/);
});

test("notice details i18n keys exist in zh-CN and en-US", () => {
	assert.match(zh, /"notice\.viewDetails": "查看详情"/);
	assert.match(zh, /"notice\.detailsTitle": "通知详情"/);
	assert.match(en, /"notice\.viewDetails": "View details"/);
	assert.match(en, /"notice\.detailsTitle": "Notification details"/);
});
