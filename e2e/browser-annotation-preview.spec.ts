import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("BrowserAnnotationPreview");
const fileName = "生成页面.html";
const sessionName = "批注单文件 HTML";
const timestamp = new Date().toISOString();
const sessionFile = {
	projectPath: project.path,
	entries: [
		{ type: "session", version: 3, id: "annotation-preview-session", parentId: null, name: sessionName, cwd: project.path, timestamp },
		{ type: "message", id: "annotation-preview-user", parentId: "annotation-preview-session", timestamp, message: { role: "user", content: [{ type: "text", text: "生成网页" }] } },
		{ type: "message", id: "annotation-preview-assistant", parentId: "annotation-preview-user", timestamp, message: { role: "assistant", content: [{ type: "text", text: `[查看生成网页](./${fileName})` }] } },
	],
};

test.use({
	seedProjects: [project],
	seedSessionFiles: async ({}, use) => use([sessionFile]),
});

test("annotates a generated single-file HTML preview opened in the built-in browser", async ({ window }) => {
	test.setTimeout(120_000);
	writeFileSync(
		join(project.path, fileName),
		`<!doctype html><html><head><meta charset="utf-8"><title>生成网页预览</title><style>html,body{margin:0;height:100%;background:#fff}#cta{position:absolute;left:40px;top:40px;width:160px;height:44px;border:0;border-radius:8px;background:#0f766e;color:#fff;font:14px sans-serif}</style></head>
<body><button id="cta">提交表单</button><script>window.__clicks=0;document.getElementById("cta").addEventListener("click",function(){window.__clicks++;this.textContent="已提交";});</script></body></html>`,
	);

	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目" }).click();
	await window.locator(".conversation", { hasText: project.name }).first().click();
	await window.locator(".conversation", { hasText: sessionName }).first().click();
	const timeline = window.locator(".message-timeline");
	await timeline.getByText("查看生成网页").click();
	const editor = window.locator(".file-diff-header-actions");
	await expect(window.getByTitle("HTML 预览")).toBeVisible();
	await editor.getByRole("button", { name: "在内置浏览器打开" }).click();

	const panel = window.locator(".browser-panel");
	await expect(panel).toBeVisible();
	await expect(panel.locator("input[type=text]")).toHaveAttribute("placeholder", fileName);
	const webview = panel.locator("webview.browser-webview");
	const runInPage = (code: string) => webview.evaluate((node, script) => (node as unknown as { executeJavaScript: (s: string) => Promise<unknown> }).executeJavaScript(script), code);
	await expect.poll(() => runInPage("document.getElementById('cta')?.textContent || ''"), { timeout: 20_000 }).toBe("提交表单");
	await expect(panel.getByTestId("browser-annotation-toggle")).toBeEnabled();
	await panel.getByTestId("browser-annotation-toggle").click();
	const overlay = panel.locator("[data-browser-annotation-overlay]");
	await expect(overlay).toHaveAttribute("data-phase", "picking");
	const box = await overlay.boundingBox();
	if (!box) throw new Error("missing preview overlay box");
	await window.mouse.move(box.x + 120, box.y + 62, { steps: 5 });
	await expect(panel.getByText("button · 提交表单")).toBeVisible({ timeout: 8_000 });
	await window.mouse.click(box.x + 120, box.y + 62);
	const popover = panel.locator("[data-browser-annotation-popover]");
	await expect(popover).toBeVisible();
	await expect.poll(() => runInPage("window.__clicks || 0")).toBe(0);
	await popover.locator("textarea").fill("生成页里的提交按钮太窄，请加宽并保持单行");
	await popover.locator("[data-browser-annotation-save]").click();
	await expect(popover).toHaveCount(0, { timeout: 15_000 });
	const tray = panel.locator("[data-browser-annotation-tray]");
	await expect(tray.locator("[data-browser-annotation-item]")).toHaveCount(1);
	await tray.locator("[data-browser-annotation-add]").click();
	await expect(tray).toHaveCount(0);
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toContainText("生成页里的提交按钮太窄");
	await expect(composer.locator(".input-chip")).toHaveCount(1);
	await expect(composer.locator(".input-chip")).toContainText("网页批注");

	await window.getByRole("button", { name: "发送", exact: true }).click();
	const timelineAfter = window.locator(".message-timeline");
	await expect(timelineAfter).toContainText("生成页里的提交按钮太窄", { timeout: 20_000 });
	await expect(timelineAfter).toContainText("Mock 回复", { timeout: 20_000 });
	const sentChip = timelineAfter.locator(".user-turn .input-chip").first();
	await expect(sentChip).toBeVisible();
	// 生成页是 pideck-html 快照：发给模型的上下文只保留文件名（URL 脱敏、绝不含快照令牌）。
	const sentTitle = await sentChip.getAttribute("title");
	expect(sentTitle).toContain("pideck-html://browser/%E7%94%9F%E6%88%90%E9%A1%B5%E9%9D%A2.html");
	expect(sentTitle).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
});
