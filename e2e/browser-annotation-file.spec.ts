import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject, openFirstSession } from "./open-session";

const project = makeSeedProject("BrowserAnnotationFileE2E");
test.use({ seedProjects: [project] });

test("opens a local .html file via file:// and annotates it without triggering page actions", async ({ window }) => {
	test.setTimeout(120_000);
	const htmlPath = join(project.path, "local-page.html");
	const cssPath = join(project.path, "local-page.css");
	const jsPath = join(project.path, "local-page.js");
	const txtPath = join(project.path, "secret.txt");
	writeFileSync(txtPath, "not an html page");
	writeFileSync(cssPath, `html,body{margin:0;height:100%;background:#fff;color:#111;font:16px sans-serif}#cta{position:absolute;left:40px;top:40px;width:180px;height:46px;border:0;border-radius:8px;background:#0f766e;color:#fff;font-size:14px}`);
	writeFileSync(jsPath, `window.__clicks=0;document.getElementById("cta").addEventListener("click",function(){window.__clicks+=1;this.textContent="已提交";});document.body.dataset.ready="1";`);
	writeFileSync(htmlPath, `<!doctype html><html><head><meta charset="utf-8"><title>本地页面批注</title><link rel="stylesheet" href="./local-page.css"></head><body><button id="cta">提交本地表单</button><script src="./local-page.js"></script></body></html>`);
	const fileUrl = pathToFileURL(htmlPath).href;

	const composer = await openFirstSession(window);
	await window.locator(".header-drawer-toggle").first().click();
	await expect(window.locator(".detail-drawer")).toHaveAttribute("data-open", "true");
	await window.getByRole("button", { name: "添加常驻面板" }).click();
	await window.getByRole("menuitemcheckbox", { name: "内置浏览器" }).click();
	await window.keyboard.press("Escape");
	const browserRail = window.getByTestId("drawer-rail-browser");
	await browserRail.click();
	await expect(browserRail).toHaveAttribute("aria-selected", "true");

	const panel = window.locator(".browser-panel");
	const urlInput = panel.locator("input[type=text]");
	// 非 HTML 的 file 地址被白名单拒绝，并给出可见提示。
	await urlInput.click();
	await urlInput.fill(pathToFileURL(txtPath).href);
	await urlInput.press("Enter");
	await expect(window.getByText("只支持通过 file:// 打开本地 .html / .htm / .xhtml 文件")).toBeVisible({ timeout: 5_000 });

	await urlInput.fill(fileUrl);
	await urlInput.press("Enter");
	const webview = panel.locator("webview.browser-webview");
	const runInPage = (code: string) => webview.evaluate((node, script) => (node as unknown as { executeJavaScript: (s: string) => Promise<unknown> }).executeJavaScript(script), code);
	await expect.poll(() => runInPage("document.body?.dataset.ready || ''"), { timeout: 20_000 }).toBe("1");
	await expect.poll(() => runInPage("document.getElementById('cta')?.textContent || ''")).toBe("提交本地表单");
	await expect.poll(() => runInPage("getComputedStyle(document.getElementById('cta')).backgroundColor")).toBe("rgb(15, 118, 110)");

	await expect(panel.getByTestId("browser-annotation-toggle")).toBeEnabled();
	await panel.getByTestId("browser-annotation-toggle").click();
	const overlay = panel.locator("[data-browser-annotation-overlay]");
	await expect(overlay).toHaveAttribute("data-phase", "picking");
	const box = await overlay.boundingBox();
	if (!box) throw new Error("missing file page overlay box");
	await window.mouse.move(box.x + 130, box.y + 63, { steps: 5 });
	await expect(panel.getByText("button · 提交本地表单")).toBeVisible({ timeout: 8_000 });
	await window.mouse.click(box.x + 130, box.y + 63);
	const actions = panel.locator("[data-browser-annotation-actions]");
	await expect(actions).toBeVisible();
	await actions.locator("[data-browser-annotation-action-comment]").click();
	const popover = panel.locator("[data-browser-annotation-popover]");
	await expect(popover).toBeVisible();
	await expect.poll(() => runInPage("window.__clicks || 0")).toBe(0);
	await popover.locator("textarea").fill("本地 HTML 的提交按钮文案太挤，请调整间距");
	await popover.locator("[data-browser-annotation-save]").click();
	await expect(popover).toHaveCount(0, { timeout: 15_000 });
	await expect(panel.locator("[data-browser-annotation-tray]")).toHaveCount(0);
	const composerPill = window.locator("[data-composer-browser-annotations]");
	await expect(composerPill).toContainText("1 条网页批注");
	await expect(composer).toBeVisible();

	await window.getByRole("button", { name: "发送", exact: true }).click();
	const timeline = window.locator(".message-timeline");
	await expect(timeline).toContainText("本地 HTML 的提交按钮文案太挤", { timeout: 20_000 });
	await expect(timeline).toContainText("Mock 回复", { timeout: 20_000 });
	await expect(composerPill).toHaveCount(0);
	const sentChip = timeline.locator(".user-turn .input-chip").first();
	await expect(sentChip).toBeVisible();
	const sentTitle = await sentChip.getAttribute("title");
	expect(sentTitle).toContain(fileUrl);
	expect(sentTitle).toContain("本地页面批注");
});
