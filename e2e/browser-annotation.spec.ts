import { createServer, type Server } from "node:http";
import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject, openFirstSession } from "./open-session";

const seedProject = makeSeedProject("BrowserAnnotationE2E");
test.use({ seedProjects: [seedProject] });

const pageHtml = (loadCount: number) => `<!doctype html><html><head><meta charset="utf-8"><title>Annotation Demo</title>
<style>
  html,body{margin:0;padding:0;font:16px sans-serif;background:#fff;color:#111}
  #toolbar{position:absolute;left:40px;top:40px;margin:0;padding:0}
  #cta{display:block;width:160px;height:44px;border:0;border-radius:8px;background:#2563eb;color:#fff;font-size:14px}
  #chart{position:absolute;left:40px;top:140px;width:300px;height:120px;border-radius:8px;background:#dbeafe}
</style></head>
<body data-loads="${loadCount}">
  <div id="toolbar"><button id="cta">Start trial</button></div>
  <div id="chart" role="img" aria-label="Sales chart"></div>
  <script>
    window.__clicks = 0;
    document.getElementById("cta").addEventListener("click", function () {
      window.__clicks += 1;
      this.textContent = "clicked";
    });
  </script>
</body></html>`;

test("annotates page elements and regions without triggering page actions, then adds them to the chat draft", async ({ window, app }) => {
	test.setTimeout(180_000);
	let documentLoads = 0;
	const httpServer: Server = createServer((_req, res) => {
		documentLoads += 1;
		res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
		res.end(pageHtml(documentLoads));
	});
	await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
	const address = httpServer.address();
	if (typeof address !== "object" || address === null) throw new Error("missing test server address");
	const pageUrl = `http://127.0.0.1:${address.port}/`;

	try {
		const composer = await openFirstSession(window);
		await composer.fill("已有草稿：请处理下面的页面批注");
		await window.locator(".header-drawer-toggle").first().click();
		await expect(window.locator(".detail-drawer")).toHaveAttribute("data-open", "true");
		await window.getByRole("button", { name: "添加常驻面板" }).click();
		await window.getByRole("menuitemcheckbox", { name: "内置浏览器" }).click();
		await window.keyboard.press("Escape");
		const browserRail = window.getByTestId("drawer-rail-browser");
		await expect(browserRail).toBeVisible();
		await browserRail.click();
		await expect(browserRail).toHaveAttribute("aria-selected", "true");

		const panel = window.locator(".browser-panel");
		const urlInput = panel.locator("input[type=text]");
		await urlInput.click();
		await urlInput.fill(pageUrl);
		await urlInput.press("Enter");
		const webview = panel.locator("webview.browser-webview");
		const runInPage = (code: string) => webview.evaluate((node, script) => (node as unknown as { executeJavaScript: (s: string) => Promise<unknown> }).executeJavaScript(script), code);
		await expect.poll(() => runInPage("document.getElementById('cta')?.textContent || ''"), { timeout: 20_000 }).toBe("Start trial");

		const toggle = panel.getByTestId("browser-annotation-toggle");
		const overlay = panel.locator("[data-browser-annotation-overlay]");
		await expect(toggle).toBeEnabled();
		const drawerBox = await overlay.boundingBox();
		if (!drawerBox) throw new Error("missing drawer overlay box");

		// 全屏态下批注层仍在同一 stage：盒子随 webview 放大后仍能准确命中元素。
		await panel.locator("svg.lucide-maximize-2").click();
		await expect(window.locator('[data-browser-surface="fullscreen"]')).toBeVisible();
		await expect.poll(async () => (await overlay.boundingBox())?.width ?? 0).toBeGreaterThan(drawerBox.width + 50);
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		const fullBox = await overlay.boundingBox();
		if (!fullBox) throw new Error("missing fullscreen overlay box");
		await window.mouse.move(fullBox.x + 120, fullBox.y + 62, { steps: 5 });
		await expect(panel.getByText("button · Start trial")).toBeVisible({ timeout: 8_000 });
		await window.keyboard.press("Escape");
		await expect(overlay).toHaveAttribute("data-phase", "idle");
		await panel.locator("svg.lucide-minus").click();
		await expect(window.locator('[data-browser-surface="drawer"]')).toBeVisible();
		await expect.poll(async () => (await overlay.boundingBox())?.width ?? 0).toBeLessThan(fullBox.width - 50);

		await expect(toggle).toBeEnabled();
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		// 批注模式下点击左侧聊天输入框，方向键与 Enter 不应被全局劫持。
		await composer.click();
		await composer.press("ArrowUp");
		await composer.press("ArrowDown");
		await expect(panel.locator("[data-browser-annotation-popover]")).toHaveCount(0);
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		// Esc 退出（焦点切回浏览器面板后）、再次进入，验证键盘退出路径。
		await toggle.focus();
		await window.keyboard.press("Escape");
		await expect(overlay).toHaveAttribute("data-phase", "idle");
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");

		let box = await overlay.boundingBox();
		if (!box) throw new Error("missing overlay box");
		// 悬停 → 点击元素（按钮在页面内位于 40,40,160x44）
		await window.mouse.move(box.x + 120, box.y + 62, { steps: 5 });
		await expect(panel.getByText("button · Start trial")).toBeVisible({ timeout: 8_000 });
		await window.keyboard.press("ArrowUp");
		await expect(panel.getByText("div · Start trial")).toBeVisible({ timeout: 5_000 });
		await window.keyboard.press("ArrowDown");
		await expect(panel.getByText("button · Start trial")).toBeVisible({ timeout: 5_000 });
		await window.mouse.click(box.x + 120, box.y + 62);
		const popover = panel.locator("[data-browser-annotation-popover]");
		await expect(popover).toBeVisible();
		await expect.poll(() => runInPage("window.__clicks || 0")).toBe(0);
		await expect.poll(() => runInPage("document.getElementById('cta').textContent")).toBe("Start trial");

		await popover.locator("textarea").fill("按钮在移动端被截断，请保持单行并增大点击区域");
		const screenshotCheckbox = popover.locator('input[type="checkbox"]');
		await expect(screenshotCheckbox).not.toBeChecked();
		await screenshotCheckbox.check();
		await popover.locator("[data-browser-annotation-save]").click();
		await expect(popover).toHaveCount(0, { timeout: 15_000 });

		let tray = panel.locator("[data-browser-annotation-tray]");
		await expect(tray).toBeVisible();
		await expect(tray.locator("[data-browser-annotation-item]")).toHaveCount(1);
		const trayImage = tray.locator('img[alt="批注目标局部截图"]');
		await expect(trayImage).toBeVisible();
		await expect.poll(async () => trayImage.evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0)).toBe(true);
		const previewSrc = await trayImage.getAttribute("src");
		expect(previewSrc?.startsWith("data:image/jpeg;base64,")).toBe(true);
		const previewDims = await trayImage.evaluate((img) => ({ width: (img as HTMLImageElement).naturalWidth, height: (img as HTMLImageElement).naturalHeight }));
		expect(previewDims.width).toBeGreaterThan(previewDims.height);
		// 局部截图必须真的截中蓝色按钮（而不是整页或错位区域）：取按钮内未被文字覆盖的像素验证。
		const pixels = await app.evaluate(({ nativeImage }, dataUrl) => {
			const image = nativeImage.createFromDataURL(dataUrl);
			const size = image.getSize();
			const bitmap = image.toBitmap();
			let blue = 0;
			let white = 0;
			const total = size.width * size.height;
			for (let i = 0; i + 3 < bitmap.length; i += 4) {
				const b = bitmap[i];
				const g = bitmap[i + 1];
				const r = bitmap[i + 2];
				if (b > 180 && g > 55 && g < 150 && r < 100) blue += 1;
				if (r > 235 && g > 235 && b > 235) white += 1;
			}
			return { width: size.width, height: size.height, blueRatio: blue / total, whiteRatio: white / total };
		}, previewSrc);
		expect(pixels.width).toBeGreaterThan(150);
		expect(pixels.width).toBeGreaterThan(pixels.height);
		// 局部截图必须真的截中蓝色按钮（而不是整页或错位区域）：按钮占裁剪区约四成，周围是白色留边。
		expect(pixels.blueRatio).toBeGreaterThan(0.25);
		expect(pixels.whiteRatio).toBeGreaterThan(0.2);
		await expect.poll(() => runInPage("Boolean(document.getElementById('__pideck_annotation_overlay'))")).toBe(true);

		// 同 URL 刷新：批注保留、编号层重贴，页面脚本重新加载后仍不会误触点击。
		await panel.getByRole("button", { name: "刷新", exact: true }).click();
		await expect.poll(() => runInPage("document.body?.dataset.loads || ''"), { timeout: 15_000 }).toBe("2");
		await expect(tray.locator("[data-browser-annotation-item]")).toHaveCount(1);
		await expect.poll(() => runInPage("Boolean(document.getElementById('__pideck_annotation_overlay'))"), { timeout: 8_000 }).toBe(true);
		// 加载态会让批注选择自动退出（避免向正在替换的页面发送点击/批注），重新进入后继续。
		await expect(overlay).toHaveAttribute("data-phase", "idle");
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");

		// 拖拽框选区域（图表在页面内位于 40,140,300x120）
		box = await overlay.boundingBox();
		if (!box) throw new Error("missing overlay box after reload");
		await window.mouse.move(box.x + 60, box.y + 160);
		await window.mouse.down();
		await window.mouse.move(box.x + 280, box.y + 240, { steps: 4 });
		await window.mouse.up();
		await expect(popover).toBeVisible();
		await expect(popover).toContainText("批注区域");
		await popover.locator("textarea").fill("图表右侧被裁切，请让图表自适应容器宽度");
		await expect(popover.locator('input[type="checkbox"]')).not.toBeChecked();
		await popover.locator("[data-browser-annotation-save]").click();
		await expect(popover).toHaveCount(0, { timeout: 15_000 });
		await expect(tray.locator("[data-browser-annotation-item]")).toHaveCount(2);
		await expect.poll(() => runInPage("window.__clicks || 0")).toBe(0);

		// 加入当前会话草稿：保留原有草稿，批注是正文，网页上下文是引用 chip，勾选的截图进入附件栏
		const addButton = tray.locator("[data-browser-annotation-add]");
		await expect(addButton).toBeEnabled();
		await addButton.click();
		await expect(tray).toHaveCount(0);
		await expect(overlay).toHaveAttribute("data-phase", "idle");
		await expect(composer).toContainText("已有草稿：请处理下面的页面批注");
		await expect(composer).toContainText("按钮在移动端被截断");
		await expect(composer).toContainText("图表右侧被裁切");
		await expect(composer.locator(".input-chip")).toHaveCount(2);
		await expect(composer.locator(".input-chip").first()).toContainText("网页批注");
		await expect(window.locator(".composer .image-preview-item")).toHaveCount(1);

		// 发送确认之后才进入会话：用户气泡显示正文 + 网页批注 chip，mock pi 收到并回复
		await window.getByRole("button", { name: "发送", exact: true }).click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("按钮在移动端被截断", { timeout: 20_000 });
		await expect(timeline).toContainText("Mock 回复", { timeout: 20_000 });
		const userTurn = timeline.locator(".user-turn").first();
		await expect(userTurn).toContainText("已有草稿：请处理下面的页面批注");
		await expect(userTurn).toContainText("图表右侧被裁切");
		await expect(userTurn.locator(".input-chip")).toHaveCount(2);
		await expect(userTurn.locator(".input-chip").first()).toContainText("网页批注");

		// 切 tab 隔离 + 关闭标签页清理：在当前 tab 新建批注，新建第 2 个 tab 验证清空，切回仍保留，关闭第 1 个 tab 后重开浏览器无残留。
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		// 等待浏览器合成器提交覆盖层的 HitTestData（OOPIF webview 切 pointer-events 后立即 mouse.move 可能仍派发进 guest）。
		await window.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
		box = await overlay.boundingBox();
		if (!box) throw new Error("missing overlay box before close-tab check");
		await window.mouse.move(box.x + 120, box.y + 62, { steps: 3 });
		await expect(panel.getByText("button · Start trial")).toBeVisible({ timeout: 8_000 });
		await window.mouse.click(box.x + 120, box.y + 62);
		await expect(popover).toBeVisible();
		await popover.locator("textarea").fill("关闭 tab 后应被清理");
		await popover.locator("[data-browser-annotation-save]").click();
		await expect(tray.locator("[data-browser-annotation-item]")).toHaveCount(1);
		await panel.getByRole("button", { name: "新建标签页" }).click();
		await expect(tray).toHaveCount(0);
		await panel.getByRole("tab", { name: /Annotation Demo/ }).click();
		await expect(tray.locator("[data-browser-annotation-item]")).toHaveCount(1);
		await panel
			.getByRole("tab", { name: /Annotation Demo/ })
			.locator(".browser-tab-close")
			.click();
		await expect(tray).toHaveCount(0);
	} finally {
		await new Promise<void>((resolve) => httpServer.close(() => resolve()));
	}
});
