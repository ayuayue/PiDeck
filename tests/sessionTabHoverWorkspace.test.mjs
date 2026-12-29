/** 会话 Tab 右键菜单、读屏命名和面包屑工作区样式回归。 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { sessionTabsBarSource } from "./helpers/sessionTabsBarSources.mjs";

const tabsBar = sessionTabsBarSource;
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
	assert.match(sessionTabBody, /const ariaLabel = `\$\{workspaceName \? `\$\{title\} — \$\{workspaceName\}` : title\}/);
	assert.match(sessionTabBody, /aria-label=\{ariaLabel\}/);
});

test("面包屑用次级项目名和中等字重标题区分层级，不铺底色或阴影", () => {
	const segment = (name) => {
		const match = sessionHeader.match(new RegExp('<span\\s+className="([^"]+)"\\s+title=\\{\\s*' + name + "\\s*\\}"));
		assert.ok(match, name);
		assert.match(match[1], /\btruncate\b/);
		assert.doesNotMatch(match[1], /(?:^|\s)(?:bg-|shadow\b)/);
		return match[1];
	};
	const project = segment("projectName");
	assert.match(project, /\btext-muted-foreground\b/);
	assert.doesNotMatch(project, /\bfont-medium\b/);
	const title = segment("title");
	assert.match(title, /\btext-foreground\b/);
	assert.match(title, /\bfont-medium\b/);
});
