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

test("supports Route A quote and inline dot annotations synced directly with the composer, with no bottom tray", async ({ window, app }) => {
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
		await window.getByTestId("drawer-launcher-browser").click();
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
		const actions = panel.locator("[data-browser-annotation-actions]");
		const popover = panel.locator("[data-browser-annotation-popover]");
		const countBadge = panel.locator("[data-browser-annotation-count]");
		const composerPill = window.locator("[data-composer-browser-annotations]");

		await expect(toggle).toBeEnabled();
		// 全屏态下仍能准确命中元素并进入 Route A 双键胶囊。
		const drawerBox = await overlay.boundingBox();
		if (!drawerBox) throw new Error("missing drawer overlay box");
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

		// 批注模式下点击左侧聊天输入框，方向键与 Enter 不应被劫持。
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		await composer.click();
		await composer.press("ArrowUp");
		await composer.press("ArrowDown");
		await expect(actions).toHaveCount(0);
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		await toggle.focus();
		await window.keyboard.press("Escape");
		await expect(overlay).toHaveAttribute("data-phase", "idle");

		// 路线 A「引用」流：选中元素 → 双键胶囊 → 引用 → 直接插进左侧输入框 chip（0 误触、无弹窗）。
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		let box = await overlay.boundingBox();
		if (!box) throw new Error("missing overlay box");
		await window.mouse.move(box.x + 120, box.y + 62, { steps: 5 });
		await expect(panel.getByText("button · Start trial")).toBeVisible({ timeout: 8_000 });
		await window.keyboard.press("ArrowUp");
		await expect(panel.getByText("div · Start trial")).toBeVisible({ timeout: 5_000 });
		await window.keyboard.press("ArrowDown");
		await expect(panel.getByText("button · Start trial")).toBeVisible({ timeout: 5_000 });
		await window.mouse.click(box.x + 120, box.y + 62);
		await expect(actions).toBeVisible();
		await expect(overlay).toHaveAttribute("data-phase", "selected");
		await actions.locator("[data-browser-annotation-action-quote]").click();
		await expect(overlay).toHaveAttribute("data-phase", "idle");
		await expect(composer.locator(".input-chip")).toHaveCount(1);
		await expect(composer.locator(".input-chip").first()).toContainText("Start trial");
		await expect.poll(() => runInPage("window.__clicks || 0")).toBe(0);

		// 路线 A「批注」流：选中元素 → 双键胶囊 → 批注 → 相机按钮切截图 → 保存 → 实时联动到左侧附件条（无底部托盘）。
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		await window.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
		box = await overlay.boundingBox();
		if (!box) throw new Error("missing overlay box before comment");
		await window.mouse.move(box.x + 120, box.y + 62, { steps: 5 });
		await expect(panel.getByText("button · Start trial")).toBeVisible({ timeout: 8_000 });
		await window.mouse.click(box.x + 120, box.y + 62);
		await expect(actions).toBeVisible();
		await actions.locator("[data-browser-annotation-action-comment]").click();
		await expect(popover).toBeVisible();
		await expect(panel.locator("[data-browser-annotation-tray]")).toHaveCount(0);
		await popover.locator("textarea").fill("按钮在移动端被截断，请保持单行并增大点击区域");
		const shotButton = popover.locator("[data-browser-annotation-screenshot]");
		await expect(shotButton).toHaveAttribute("aria-pressed", "false");
		await shotButton.click();
		await expect(shotButton).toHaveAttribute("aria-pressed", "true");
		await popover.locator("[data-browser-annotation-save]").click();
		await expect(popover).toHaveCount(0, { timeout: 15_000 });

		// 实时同步：无底部托盘，浏览器工具栏显示角标 1，左侧输入框附件条出现「1 条网页批注」+ 蓝色按钮缩略图。
		await expect(panel.locator("[data-browser-annotation-tray]")).toHaveCount(0);
		await expect(countBadge).toContainText("1");
		await countBadge.click();
		const item = window.locator("[data-browser-annotation-item]").first();
		await expect(item).toBeVisible();
		await item.screenshot({ path: test.info().outputPath("annotation-row.png"), animations: "disabled" });
		await window.keyboard.press("Escape");
		await expect(composerPill).toBeVisible();
		await expect(composerPill).toContainText("1 条网页批注");
		const trayImage = window.locator('.composer .image-preview-item img[alt="批注目标局部截图"]');
		await expect(trayImage).toBeVisible();
		await expect.poll(async () => trayImage.evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0)).toBe(true);
		const previewSrc = await trayImage.getAttribute("src");
		expect(previewSrc?.startsWith("data:image/jpeg;base64,")).toBe(true);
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
		expect(pixels.blueRatio).toBeGreaterThan(0.25);
		expect(pixels.whiteRatio).toBeGreaterThan(0.2);
		await expect.poll(() => runInPage("Boolean(document.getElementById('__pideck_annotation_overlay'))")).toBe(true);

		// 点击元素右上角 18px 小点可原地编辑该条批注。
		const pinDot = overlay.locator("[data-browser-annotation-pin]").first();
		await expect(pinDot).toBeVisible();
		await pinDot.click();
		await expect(popover).toBeVisible();
		await expect(popover.locator("textarea")).toHaveValue("按钮在移动端被截断，请保持单行并增大点击区域");
		await popover.locator("textarea").fill("按钮在移动端被截断，请保持单行并加宽");
		await popover.locator("[data-browser-annotation-save]").click();
		await expect(popover).toHaveCount(0, { timeout: 15_000 });

		// 同 URL 刷新：批注保留、小点重贴。
		await panel.getByRole("button", { name: "刷新", exact: true }).click();
		await expect.poll(() => runInPage("document.body?.dataset.loads || ''"), { timeout: 15_000 }).toBe("2");
		await expect(composerPill).toContainText("1 条网页批注");
		await expect.poll(() => runInPage("Boolean(document.getElementById('__pideck_annotation_overlay'))"), { timeout: 8_000 }).toBe(true);
		await expect(overlay).toHaveAttribute("data-phase", "idle");
		await toggle.click();
		await expect(overlay).toHaveAttribute("data-phase", "picking");

		// 拖拽框选区域 → 双键胶囊 → 批注 → 保存 → 左侧实时更新为「2 条网页批注」。
		box = await overlay.boundingBox();
		if (!box) throw new Error("missing overlay box after reload");
		await window.mouse.move(box.x + 60, box.y + 160);
		await window.mouse.down();
		await window.mouse.move(box.x + 280, box.y + 240, { steps: 4 });
		await window.mouse.up();
		await expect(actions).toBeVisible();
		await actions.locator("[data-browser-annotation-action-comment]").click();
		await expect(popover).toBeVisible();
		await expect(popover).toContainText("区域");
		await popover.locator("textarea").fill("图表右侧被裁切，请让图表自适应容器宽度");
		await popover.locator("[data-browser-annotation-save]").click();
		await expect(popover).toHaveCount(0, { timeout: 15_000 });
		await expect(composerPill).toContainText("2 条网页批注");
		await expect(countBadge).toContainText("2");
		await expect.poll(() => runInPage("window.__clicks || 0")).toBe(0);

		// 直接点发送（无需手动「加入对话」）：自动打包引用 + 2 条批注 + 截图，并自动清空角标与药丸。
		await window.getByRole("button", { name: "发送", exact: true }).click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("按钮在移动端被截断，请保持单行并加宽", { timeout: 20_000 });
		await expect(timeline).toContainText("Mock 回复", { timeout: 20_000 });
		const userTurn = timeline.locator(".user-turn").first();
		await expect(userTurn).toContainText("已有草稿：请处理下面的页面批注");
		await expect(userTurn).toContainText("图表右侧被裁切");
		await expect(userTurn.locator(".input-chip")).toHaveCount(3);
		await expect(composerPill).toHaveCount(0);
		await expect(countBadge).toHaveCount(0);

		// 切 tab 隔离 + 关闭标签页清理（发送后浏览器仍保持 picking，可直接继续标下一个元素）。
		await expect(overlay).toHaveAttribute("data-phase", "picking");
		await window.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
		box = await overlay.boundingBox();
		if (!box) throw new Error("missing overlay box before close-tab check");
		await window.mouse.move(box.x + 120, box.y + 62, { steps: 3 });
		await expect(panel.getByText("button · Start trial")).toBeVisible({ timeout: 8_000 });
		await window.mouse.click(box.x + 120, box.y + 62);
		await expect(actions).toBeVisible();
		await actions.locator("[data-browser-annotation-action-comment]").click();
		await expect(popover).toBeVisible();
		await popover.locator("textarea").fill("关闭 tab 后应被清理");
		await popover.locator("[data-browser-annotation-save]").click();
		await expect(composerPill).toContainText("1 条网页批注");
		await panel.getByRole("button", { name: "新建标签页" }).click();
		await expect(composerPill).toHaveCount(0);
		await panel.getByRole("tab", { name: /Annotation Demo/ }).click();
		await expect(composerPill).toContainText("1 条网页批注");
		await panel
			.getByRole("tab", { name: /Annotation Demo/ })
			.locator(".browser-tab-close")
			.click();
		await expect(composerPill).toHaveCount(0);
	} finally {
		await new Promise<void>((resolve) => httpServer.close(() => resolve()));
	}
});
