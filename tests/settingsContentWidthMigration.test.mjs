import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

// 内容宽度百分比重构契约：contentMaxWidth(px) → chatContentWidthPct(%)
const settingsType = readFileSync("src/shared/types/settings.ts", "utf8");
const store = readFileSync("src/main/settings/SettingsStore.ts", "utf8");
const appShell = readFileSync("src/renderer/src/components/app/AppShell.tsx", "utf8");
const splitStage = readFileSync("src/renderer/src/components/session/SessionSplitStage.tsx", "utf8");
const modal = readFileSync("src/renderer/src/components/app/SettingsModal.tsx", "utf8");
const appearanceTab = readFileSync("src/renderer/src/components/app/settings/AppearanceTab.tsx", "utf8");
const chatLayoutSettings = readFileSync("src/renderer/src/components/app/settings/ChatLayoutSettings.tsx", "utf8");
const tailwind = readFileSync("src/renderer/src/styles/tailwind.css", "utf8");
const foundation = readFileSync("src/renderer/src/styles/foundation.css", "utf8");
const timeline = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");
const messageMenu = readFileSync("src/renderer/src/components/session/timeline/MessageContextMenu.tsx", "utf8");
const composerArea = readFileSync("src/renderer/src/components/session/ComposerArea.tsx", "utf8");
const composerPanels = readFileSync("src/renderer/src/components/session/ComposerPanels.tsx", "utf8");
const runtimeOverlay = readFileSync("src/renderer/src/components/overlays/SessionRuntimeUiOverlay.tsx", "utf8");
const chatContentWidth = readFileSync("src/renderer/src/components/session/chatContentWidth.ts", "utf8");
const timelineCss = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");

test("settings type keeps legacy contentMaxWidth for read compat and adds chatContentWidthPct", () => {
	assert.match(settingsType, /contentMaxWidth: number/);
	assert.match(settingsType, /chatContentWidthPct: number/);
	// 旧字段必须保留（旧 settings.json 读取兼容），不能删成可选（否则全链路 undefined 传播）
	assert.match(settingsType, /@deprecated 由 chatContentWidthPct 取代/);
});

test("SettingsStore default is 80% (readable width, not full width)", () => {
	assert.match(store, /chatContentWidthPct: 80/);
});

test("SettingsStore migrates legacy px via linear mapping on load", () => {
	// 迁移必须在 load() 的兼容迁移区调用（commit-mono 迁移之后、catch 之前）
	assert.match(store, /this\.migrateContentWidth\(\)/);
	// 线性映射公式：px∈[800,1800) → pct∈[60,100)；其余（≤0 或 ≥1800=不限）→ 100
	assert.match(store, /\(\(legacyPx - 800\) \/ 1000\) \* 40 \+ 60/);
	assert.match(store, /legacyPx > 0 && legacyPx < 1800/);
	// 已存在新值（已迁移/用户已设置）时不得覆盖
	assert.match(store, /if \(typeof pct === "number" && Number\.isFinite\(pct\)\) return/);
	// 迁移后写回持久化
	assert.match(store, /this\.save\(\)\.catch/);
});

test("AppShell always injects --chat-content-pct-set without conditional branch", () => {
	// 始终注入百分比；100% 也由共享的 min() 规则保留安全边距。
	assert.match(appShell, /"--chat-content-pct-set": `\$\{chatContentWidthPct\}%/);
	assert.doesNotMatch(appShell, /--content-max-width/);
	// 容器查询锚点必须下沉到每个会话栏；chat-pane 只负责传递设置变量。
	assert.doesNotMatch(appShell, /chat-pane @container/);
	assert.match(splitStage, /chat-content-width @container/);
});

test("UI 2.0: messages and composer share inline width, not parent padding", () => {
	// 59eb1948 起：min() 把百分比封顶到 calc(100% - 48px)——100% 时两侧各留 24px 空隙，
	// 低于 100% 宽屏不受影响；仍是同一基准的 inline width 契约
	assert.match(chatContentWidth, /width: "min\(var\(--chat-content-pct-set, 80%\), calc\(100% - 48px\)\)"/);
	assert.match(chatContentWidth, /marginInline: "auto"/);
	// 时间线侧：宽度 style 挂在 MessageScroller 的 contentProps（内层 [role=log]）上，
	// 视口铺满面板、滚动条贴面板最右；内容列仍与 composer 同宽居中。
	// 例外：空态（起始页/EmptyState）去掉约束——起始页自带 max-w-[980px]，
	// 保持与引导页一致（见 SessionMessageTimeline.showSurfaceEmptyState）。
	assert.match(timeline, /contentProps=\{showSurfaceEmptyState \? undefined : \{ style: chatContentWidthStyle \}\}/);
	assert.match(composerArea, /\.\.\.chatContentWidthStyle/);
	assert.doesNotMatch(tailwind, /100cqi|--chat-inline-pad|--chat-side-gap|@utility chat-content-width/);
	assert.doesNotMatch(foundation, /--chat-inline-pad|--chat-side-gap|--content-max-width|@container/);
	assert.match(foundation, /\.message-timeline \{[\s\S]*?padding-block: var\(--space-4\) var\(--space-6\);[\s\S]*?padding-inline: 0;/);
	assert.doesNotMatch(timeline, /--chat-inline-pad|@max-\[1100px\]:px-6/);
	assert.doesNotMatch(composerArea, /--chat-inline-pad|@max-\[1100px\]:px-6/);
	assert.match(composerArea, /className="composer[^"]*px-0 pb-2"/);
	assert.match(timelineCss, /\.composer \{[\s\S]*?padding-inline: 0;/);
	// 负向断言必须停在 .composer 规则内：文件后部其它规则仍有同一 padding 缩写，无界 [\s\S]*? 会误伤。
	const composerRule = timelineCss.match(/\.composer \{[^}]*\}/)?.[0] ?? "";
	assert.ok(composerRule, ".composer rule must exist");
	assert.match(composerRule, /padding-inline:\s*0/);
	assert.doesNotMatch(composerRule, /padding:\s*var\(--space-1\)\s*var\(--space-2\)/);
	// 消息列宽度类随右键边界下沉到 MessageMenuBoundary，时间线仍用它包住消息列表。
	assert.match(timeline, /<MessageMenuBoundary[\s\S]*<\/MessageMenuBoundary>/);
	assert.match(messageMenu, /className=\{flat \? "contents" : "message-list min-w-0 w-full mx-auto transition-opacity duration-fast"\}/);
	// 渲染生产视口，确认百分比只作用于内列，未挂载的行也不影响面板宽度。
	const { FlatTimelineViewport } = loadTsCommonJs("src/renderer/src/components/session/timeline/FlatTimelineViewport.tsx", {
		globals: { window: { devicePixelRatio: 1 } },
		stubs: { "../../../i18n": { t: (key) => key } },
	});
	const html = renderToStaticMarkup(createElement(FlatTimelineViewport, { rows: [], renderRow: () => null }));
	const [viewport, column] = html.split(">");
	assert.match(viewport, /data-flat-timeline-viewport/);
	assert.doesNotMatch(viewport, /width:|--chat-content-pct-set/);
	assert.match(column, /role="log"/);
	assert.match(column, /width:min\(var\(--chat-content-pct-set, 80%\), calc\(100% - 48px\)\);max-width:100%;margin-inline:auto/);
	assert.match(composerPanels, /<ComposerWidgetFrame[\s\S]*?className="queued-track"/);
	assert.match(runtimeOverlay, /ask-inline-bar ask-inline-bar--active w-full/);
});

test("Appearance tab slider is 60–100 with always-visible save button", () => {
	// 外观设置的聊天排版已拆到子组件；保留入口接线和原有滑块范围、草稿更新约束。
	assert.match(appearanceTab, /<ChatLayoutSettings\b/);
	assert.match(chatLayoutSettings, /\bmin\s*=\s*"60"/);
	assert.match(chatLayoutSettings, /\bmax\s*=\s*"100"/);
	assert.match(chatLayoutSettings, /\bstep\s*=\s*"1"/);
	assert.match(chatLayoutSettings, /updateDraft\s*\(\s*\{\s*chatContentWidthPct\s*:\s*parseInt\b/);
	// 保存按钮常驻且不因「无修改」禁用（无修改也允许再次保存）；
	// 设置保存中或视觉桥保存中禁用防重复提交；视觉桥开启但未选模型时也禁用（无效配置不允许保存，悬停提示选模型）；
	// 快捷键存在冲突时同样禁用（settingsContentWidthMigration 与快捷键注册表共用保存入口）
	assert.match(modal, /disabled=\{\s*settingsSaving\s*\|\|\s*visionDraft\.saving\s*\|\|\s*\(visionDraft\.dirty && visionDraft\.modelMissing\)\s*\|\|\s*shortcutsInvalid\s*\}/);
	assert.match(modal, /t\("settings\.vision\.modelRequired"\)/);
	// 视觉桥脏标记并入头部保存/取消按钮的判定（hasAnyDirtyChanges = hasDirtyChanges || visionDraft.dirty）
	assert.match(modal, /hasAnyDirtyChanges = hasDirtyChanges \|\| visionDraft\.dirty/);
	// 紧凑单行：不渲染示意图/留白附加行（用户要求去丑）
	assert.doesNotMatch(modal, /sideGapPct/);
	assert.doesNotMatch(modal, /contentWidthGap/);
});

test("i18n has new keys in both locales and legacy width keys are gone", () => {
	for (const locale of [zh, en]) {
		assert.match(locale, /"settings\.contentWidthPct"/);
		assert.match(locale, /"settings\.contentWidthPctDesc"/);
		assert.doesNotMatch(locale, /"settings\.contentMaxWidth"/);
		assert.doesNotMatch(locale, /contentWidthGap/);
	}
});
