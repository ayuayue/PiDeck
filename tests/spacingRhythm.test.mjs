/**
 * 组内间距必须小于组间，并且落在 4px 网格（--space-*）上。
 * 锁的是层次关系，不是每个控件的图标缝。
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { settingsModalSource } from "./helpers/settingsModalSources.mjs";

function read(path) {
	return readFileSync(path, "utf8");
}

function block(source, selector) {
	const match = source.match(new RegExp(`${selector}\\s*\\{[^}]*\\}`));
	assert.ok(match, `找不到 ${selector}`);
	return match[0];
}

test("settings shell keeps section gap above heading gap above row padding", () => {
	const section = read("src/renderer/src/components/app/settings/SettingsStorageTab.tsx");
	const rows = read("src/renderer/src/components/app/settings/SettingRows.tsx");
	const modal = settingsModalSource;
	const surfaces = read("src/renderer/src/styles/surfaces.css");
	assert.match(section, /divided \? "mt-4 border-t border-border-subtle pt-4"/);
	assert.match(section, /boxed === false \? <div className="pb-1">/);
	assert.doesNotMatch(section.slice(0, section.indexOf("export function StorageTab")), /px-0\.5|py-1\.5/);
	assert.match(rows, /bg-bg-muted\/30 p-1/);
	assert.match(rows, /px-1 py-1 first:border-t-0/);
	assert.doesNotMatch(rows, /py-1\.5/);
	assert.match(block(surfaces, "\\.settings-tabs"), /gap:\s*var\(--space-2\)/);
	assert.match(block(surfaces, "\\.settings-tabs"), /padding:\s*var\(--space-3\)/);
	assert.doesNotMatch(modal, /gap-2\.5|p-2\.5|mt-2\.5|px-2\.5/);
});

test("prompt store list gap is larger than card internal gap", () => {
	const css = read("src/renderer/src/styles/workspace.css");
	assert.match(block(css, "\\.prompt-store-tab"), /gap:\s*var\(--space-4\)/);
	assert.match(block(css, "\\.prompt-store-results"), /gap:\s*var\(--space-3\)/);
	assert.match(block(css, "\\.prompt-store-card"), /gap:\s*var\(--space-2\)/);
	assert.match(block(css, "\\.prompt-store-card"), /padding:\s*var\(--space-3\)/);
	assert.match(block(css, "\\.prompt-store-preview"), /gap:\s*var\(--space-4\)/);
});

test("environment card gap is larger than card internal gap", () => {
	const css = read("src/renderer/src/styles/foundation.css");
	assert.match(block(css, "\\.environment-body"), /gap:\s*var\(--space-4\)/);
	assert.match(block(css, "\\.environment-body"), /min-height:\s*0/);
	assert.match(block(css, "\\.env-card"), /gap:\s*var\(--space-2\)/);
	assert.match(block(css, "\\.env-success-card"), /gap:\s*var\(--space-2\)/);
	assert.match(block(css, "\\.environment-footer"), /padding:\s*var\(--space-6\)/);
});

test("usage, recommended extensions, and widget lines stay on the 4px grid", () => {
	const usage = read("src/renderer/src/styles/usageStats.css");
	const integrations = read("src/renderer/src/styles/integrations.css");
	const timeline = read("src/renderer/src/styles/timeline.css");
	assert.match(block(usage, "\\.usage-stats-cards"), /gap:\s*var\(--space-3\)/);
	assert.match(block(usage, "\\.usage-stats-card"), /padding:\s*var\(--space-3\)/);
	assert.match(block(integrations, "\\.extensions-recommended-row"), /gap:\s*var\(--space-2\)/);
	assert.match(block(integrations, "\\.extensions-recommended-row"), /padding:\s*var\(--space-2\) var\(--space-3\)/);
	assert.match(block(timeline, "\\.extension-widget-card-content"), /gap:\s*0/);
	assert.match(block(timeline, "\\.extension-widget-card-content"), /padding:\s*0 var\(--space-2\) var\(--space-1\)/);
});

test("desktop layout spacing is on the 4px grid outside height-budget exceptions", () => {
	const files = ["foundation.css", "integrations.css", "streamdownChrome.css", "surfaces.css", "timeline.css", "workspace.css"];
	for (const name of files) {
		const source = read(`src/renderer/src/styles/${name}`).replace(/\/\*[\s\S]*?\*\//g, "");
		const rules = source.split("}");
		for (const rule of rules) {
			if (rule.includes("input-chip")) continue;
			const decls = rule.match(/(?:margin|padding|gap|row-gap|column-gap)(?:-[a-z]+)?\s*:[^;]*/g) ?? [];
			for (const decl of decls) {
				assert.doesNotMatch(decl, /(?<!-)\b(?:2|3|5|6|7|9|10|11|13|14|15|17|18|19|21|22|23)px\b/, `${name} still has off-grid spacing: ${decl.trim()}`);
			}
		}
	}
});

test("settings pages align leftover insets with the row, not a 2px nudge", () => {
	const dir = "src/renderer/src/components/app/settings";
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".tsx")) continue;
		assert.doesNotMatch(read(`${dir}/${name}`), /px-0\.5/, `${name} still has px-0.5`);
	}
	assert.match(read(`${dir}/ExternalEditorsSection.tsx`), /px-1 py-1/);
	assert.match(read(`${dir}/DevTab.tsx`), /id="settings-section-dev-pi-rpc" className="px-1 pb-1 pt-3"/);
});

test("process fold and session groups keep inner gap below the enclosing gap", () => {
	const timeline = read("src/renderer/src/styles/timeline.css");
	const turn = read("src/renderer/src/components/session/turn/TurnRow.tsx");
	const groups = read("src/renderer/src/components/sidebar/SessionGroupsSection.tsx");
	const events = read("src/renderer/src/components/session/TimelineEventCards.tsx");
	const tools = read("src/renderer/src/components/session/ToolCallComponents.tsx");
	const images = read("src/renderer/src/components/session/ToolResultImages.tsx");
	assert.match(block(timeline, "\\.execution-summary-details"), /margin-top:\s*var\(--space-2\)/);
	assert.match(turn, /className="flex min-w-0 flex-col gap-3 pt-3"/);
	assert.match(turn, /turn-row group\/turn mb-6/);
	assert.match(groups, /aria-label=\{t\("sidebar\.sessionGroups"\)\}\s+className="group\/section\s+mb-4"/);
	assert.match(groups, /contentClassName="space-y-1"/);
	assert.match(groups, /contentClassName="ml-3 space-y-0 border-l/);
	assert.doesNotMatch(groups, /ml-3 space-y-1/);
	assert.match(events, /relative ml-5 mt-1 rounded-b-sm/);
	assert.doesNotMatch(events, /ml-5 mt-1 mb-2/);
	assert.match(tools, /relative ml-5 mt-1 rounded-b-sm/);
	assert.doesNotMatch(tools, /ml-5 mt-1 mb-2/);
	assert.match(images, /mt-1 ml-5 flex flex-wrap gap-2/);
	assert.doesNotMatch(images, /mt-1 mb-2 ml-5/);
});

test("web, phone, and slash menu keep inner gap below the enclosing gap", () => {
	const timeline = read("src/renderer/src/web/WebTimeline.tsx");
	const sidebar = read("src/renderer/src/web/WebSidebar.tsx");
	const drawer = read("src/renderer/src/web/WebMobileDrawer.tsx");
	const composer = read("src/renderer/src/web/WebComposer.tsx");
	const foundation = read("src/renderer/src/styles/foundation.css");
	const slash = read("src/renderer/src/components/session/ComposerOverlayComponents.tsx");
	const history = read("src/renderer/src/components/session/SessionHistoryPanel.tsx");
	const userTurn = timeline.slice(timeline.indexOf("function WebUserBubble"), timeline.indexOf("function WebAssistantTurn"));
	const assistantTurn = timeline.slice(timeline.indexOf("function WebAssistantTurn"), timeline.indexOf("function WebAskCard"));
	const thinking = timeline.match(/function WebThinkingBlock[\s\S]*?^\}\);/m)?.[0] ?? "";
	assert.doesNotMatch(userTurn, /user-turn group\/user mb-4/);
	assert.match(timeline, /if \(row\.kind === "entry"\)[\s\S]*?<div [^>]*className=\{cn\("px-3 pb-4 sm:px-6"/);
	assert.match(assistantTurn, /group\/assistant flex w-full min-w-0 flex-col gap-3/);
	assert.doesNotMatch(assistantTurn, /execution-fold-details mt-1/);
	assert.match(sidebar, /ml-2 flex flex-col gap-0 border-l/);
	assert.match(drawer, /className="flex flex-col gap-2"/);
	assert.match(drawer, /className="flex flex-col gap-1"/);
	assert.doesNotMatch(foundation, /message-timeline:has\(\.session-runtime-ui:not\(:empty\)\) \{\s*padding-bottom:\s*20px/);
	assert.match(foundation, /padding-block:\s*var\(--space-4\) var\(--space-6\)/);
	assert.doesNotMatch(slash, /px-\[14px\]|py-\[10px\]/);
	assert.match(slash, /border-b border-border-subtle px-3 py-2/);
	assert.match(slash, /border-t border-border-subtle px-3 py-2/);
	assert.match(thinking, /relative ml-5 mt-1 rounded-b-sm/);
	assert.doesNotMatch(thinking, /ml-5 mt-1 mb-2/);
	// 正文与轮末操作/元信息收成一组（组内 8px），小于轮内块距 12px；元信息换行距落 4px 网格。
	assert.match(assistantTurn, /flex min-w-0 flex-col gap-2/);
	assert.match(assistantTurn, /flex min-h-6 flex-wrap items-center gap-y-1/);
	assert.doesNotMatch(assistantTurn, /gap-y-0\.5/);
	// 工具结果并列块距 8px，块内标签到内容 4px：内紧外松。
	assert.match(timeline, /mx-1 mb-1 space-y-2 rounded-md border border-border-subtle/);
	assert.match(timeline, /mb-1 font-mono text-micro uppercase/);
	assert.doesNotMatch(timeline, /space-y-1 rounded-md border border-border-subtle/);
	// 手机抽屉会话行：行内 gap/内边距回到 4px 网格；子代理钮用 36px 命中区，不再用半步。
	assert.match(drawer, /"flex min-h-11 items-center gap-1 rounded-full pr-1"/);
	assert.match(drawer, /items-center gap-3 py-1 pr-1 pl-2 text-left/);
	assert.match(drawer, /mt-1 block truncate text-caption/);
	assert.match(drawer, /flex h-9 shrink-0 items-center gap-1 rounded-full/);
	assert.doesNotMatch(drawer, /gap-0\.5|py-1\.5|pl-1\.5|mt-0\.5/);
	assert.match(composer, /absolute top-1 right-1 flex size-6/);
	assert.doesNotMatch(composer, /top-0\.5/);
	assert.doesNotMatch(history, /px-\[18px\]|py-\[10px\]/);
	assert.match(history, /px-4 py-2 text-caption text-text-secondary/);
});

test("web and phone shell keep nested gaps on the 4px grid", () => {
	const web = read("src/renderer/src/web/web.css");
	const chat = read("mobile-capacitor/src/chat.css");
	const shell = read("mobile-capacitor/src/shell.css");
	assert.match(block(web, "\\.web-app \\.execution-fold"), /gap:\s*var\(--space-2\)/);
	assert.doesNotMatch(block(web, "\\.web-app \\.execution-fold-details"), /gap\s*:/);
	assert.match(block(web, "\\.web-app \\.message-timeline \\.empty-state"), /gap:\s*var\(--space-3\)/);
	assert.match(block(web, "\\.empty-greeting"), /gap:\s*var\(--space-2\)/);
	assert.match(block(chat, "html\\[data-native-shell\\] \\.web-app \\.empty-state"), /gap:\s*var\(--space-3\)/);
	assert.match(block(chat, "html\\[data-native-shell\\] \\.web-app \\.empty-greeting"), /gap:\s*var\(--space-2\)/);
	assert.match(shell, /pairing-card aside \{ margin-top: var\(--space-3\); padding: var\(--space-2\); /);
	assert.match(chat, /width: 38px/);
	assert.match(chat, /height: 44px/);
	const files = ["src/renderer/src/web/web.css", "mobile-capacitor/src/shell.css", "mobile-capacitor/src/chat.css", "mobile-capacitor/src/updates/updates.css"];
	for (const path of files) {
		const source = read(path).replace(/\/\*[\s\S]*?\*\//g, "");
		for (const rule of source.split("}")) {
			const decls = rule.match(/(?:margin|padding|gap|row-gap|column-gap)(?:-[a-z]+)?\s*:[^;]*/g) ?? [];
			for (const decl of decls) {
				assert.doesNotMatch(decl, /(?<!-)\b(?:2|3|5|6|7|9|10|11|13|14|15|17|18|19|21|22|23|25|26)px\b/, `${path} still has off-grid spacing: ${decl.trim()}`);
			}
		}
	}
});
