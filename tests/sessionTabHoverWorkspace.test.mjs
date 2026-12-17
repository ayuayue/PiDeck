/** 会话 Tab 右键菜单、读屏命名和面包屑工作区样式回归。 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const tabsBar = readFileSync("src/renderer/src/components/session/SessionTabsBar.tsx", "utf8");
const sessionHeader = readFileSync("src/renderer/src/components/session/SessionHeader.tsx", "utf8");

function extractFunction(source, name, nextName) {
	const start = source.indexOf(`function ${name}(`);
	const end = source.indexOf(`function ${nextName}(`);
	assert.ok(start >= 0, `${name} should exist`);
	assert.ok(end > start, `${nextName} should follow ${name}`);
	return source.slice(start, end);
}

const sessionTabBody = extractFunction(tabsBar, "SessionTab", "NewSessionMenu");

test("Tab 右键菜单携带与 ⋯ 菜单同源的会话操作组", () => {
	// 2026-10-02 需求：右键菜单与右上角 ⋯ 更多菜单结合。装配层用同一工厂
	// （contextSessionActions(sessionId)）喂两处，闸门（草稿/DSH/无文件路径）一致。
	assert.match(tabsBar, /contextSessionActions\?: \(sessionId: string\) => SessionTabActions \| undefined;/);
	// Tab 级菜单渲染工厂结果（后台 Tab 同样可操作；renderTab 在 SessionTabsBar 函数体内）。
	assert.match(tabsBar, /sessionActions=\{props\.contextSessionActions\?\.\(sessionId\)\}/);
	// 右键菜单项与 ⋯ 菜单同源文案：重命名/复制会话/导出 HTML/复制路径/打开文件。
	assert.match(sessionTabBody, /\{t\("common\.rename"\)\}/);
	assert.match(sessionTabBody, /\{t\("menu\.copySession"\)\}/);
	assert.match(sessionTabBody, /\{t\("menu\.exportHtml"\)\}/);
	assert.match(sessionTabBody, /\{t\("menu\.copySessionFilePath"\)\}/);
	assert.match(sessionTabBody, /\{t\("menu\.openSessionFile"\)\}/);
});

test("会话 Tab 的读屏名称保留标题和工作区", () => {
	assert.match(sessionTabBody, /aria-label=\{workspaceName \? `\$\{title\} — \$\{workspaceName\}` : title\}/);
});

test("面包屑工作区段用可见灰底 + 近正文色文字，与标题段拉开对比", () => {
	const breadcrumb = sessionHeader.match(/\{projectName \? \(\s*<span[\s\S]*?\{projectName\}\s*<\/span>\s*\) : null\}/);
	assert.ok(breadcrumb, "project breadcrumb segment should be discoverable");
	// 2026-09 用户反馈「项目不够明显」：bg-muted(#f4f4f4) 在浅色主题的 bg-background(#ffffff)
	// 上几乎不可见，改用 bg-accent(=--color-bg-active) 实底，明暗主题都能看见色块。
	assert.match(breadcrumb[0], /bg-accent/);
	assert.match(breadcrumb[0], /rounded/);
	// 项目段文字比 text-muted-foreground 更接近正文（用户要「明显」），但仍不进到 font-medium。
	assert.match(breadcrumb[0], /text-foreground\/\d+/);
	assert.doesNotMatch(breadcrumb[0], /font-medium/);
	// 标题段保持无底色（对比来自项目段，不整行加胶囊）。
	assert.doesNotMatch(sessionHeader, /session-pane-title[^"]*bg-accent/);
});
