import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";
import { makeSeedProject, seedProjectsOption } from "./open-session";
import { settleStartupOverlays } from "./startupOverlays";

const project = makeSeedProject("Start surface visual");
execFileSync("git", ["init", "--initial-branch=main", project.path]);
test.use({ seedProjects: seedProjectsOption([project]), e2eWindowMode: "quiet", seedSettings: { theme: "light" } });
test.afterAll(async () => {
	const { rm } = await import("node:fs/promises");
	await rm(project.path, { recursive: true, force: true });
});

async function measureLayout(surface: Locator) {
	const geometry = await surface.evaluate((element) => {
		const rect = (node: Element | null) => {
			if (!node) throw new Error("Start surface geometry is unavailable");
			const { x, y, width, height } = node.getBoundingClientRect();
			return { x, y, width, height };
		};
		const timeline = element.closest(".message-timeline");
		return {
			viewport: { width: window.innerWidth, height: window.innerHeight },
			surfaceBox: rect(element),
			logoBox: rect(element.querySelector("header .logo-mark")),
			headingBox: rect(element.querySelector("h1")),
			cardBox: rect(element.querySelector(".composer-box")),
			rowBox: rect(element.querySelector('[data-testid="composer-footer-row"]')),
			overflow: element.scrollHeight - element.clientHeight,
			timelineOverflow: timeline ? timeline.scrollHeight - timeline.clientHeight : 0,
		};
	});
	const { surfaceBox, logoBox, headingBox, cardBox, rowBox, viewport } = geometry;
	expect(surfaceBox.y).toBeGreaterThanOrEqual(0);
	expect(Math.abs(surfaceBox.y + surfaceBox.height - viewport.height)).toBeLessThanOrEqual(32);
	expect(geometry.overflow).toBe(0);
	expect(geometry.timelineOverflow).toBe(0);
	for (const box of [logoBox, headingBox, rowBox]) expect(Math.abs(box.x + box.width / 2 - (cardBox.x + cardBox.width / 2))).toBeLessThanOrEqual(2);
	expect(logoBox.y).toBeGreaterThanOrEqual(surfaceBox.y);
	expect(headingBox.y).toBeGreaterThan(logoBox.y + logoBox.height);
	expect(headingBox.y - logoBox.y - logoBox.height).toBeLessThanOrEqual(20);
	const gap = cardBox.y - headingBox.y - headingBox.height;
	expect(gap).toBeGreaterThanOrEqual(20);
	expect(gap).toBeLessThanOrEqual(cardBox.height + 1);
	expect(rowBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height - 0.1);
	expect(rowBox.y + rowBox.height).toBeLessThan(surfaceBox.y + surfaceBox.height);
	const ratios = {
		headingCenter: (headingBox.y + headingBox.height / 2 - surfaceBox.y) / surfaceBox.height,
		composerCenter: (cardBox.y + cardBox.height / 2 - surfaceBox.y) / surfaceBox.height,
		footerBreathingRoom: (surfaceBox.y + surfaceBox.height - rowBox.y - rowBox.height) / surfaceBox.height,
	};
	return { ...geometry, gap, ratios };
}

async function assertStartSurface(surface: Locator) {
	const card = surface.locator(".composer-box");
	await expect(surface.getByRole("heading", { level: 1 })).toHaveText("There are many agent harnessesbut this one is yours");
	await expect(surface.locator(".rich-input")).toBeVisible();
	await expect(surface.getByTestId("composer-start-prompts")).toHaveCount(0);
	await expect(surface.locator(":scope > div > button")).toHaveCount(0);
	await expect(card.locator(".model-thinking")).toBeVisible();
	await expect(card.getByTestId("composer-footer-row")).toHaveCount(0);
	await expect(surface.getByTestId("composer-footer-row")).toContainText("main");
	const layout = await measureLayout(surface);
	const { ratios } = layout;
	expect(Math.abs(ratios.headingCenter - 0.39), JSON.stringify(layout)).toBeLessThan(0.02);
	expect(Math.abs(ratios.composerCenter - 0.62), JSON.stringify(layout)).toBeLessThan(0.03);
	expect(ratios.footerBreathingRoom).toBeGreaterThanOrEqual(0.15);
	const typography = await surface.evaluate((element) => {
		const fontSize = (selector: string) => {
			const node = element.querySelector(selector);
			if (!node) throw new Error(`Missing ${selector}`);
			return Number.parseFloat(getComputedStyle(node).fontSize);
		};
		const heading = element.querySelector("h1");
		const yours = heading?.querySelector("span span");
		const backend = element.querySelector(".backend svg, .backend img");
		const primaryIcon = element.querySelector('[data-testid="composer-add-menu"] svg');
		if (!heading || !yours || !backend || !primaryIcon) throw new Error("Missing brand or composer control");
		const style = getComputedStyle(heading);
		return {
			main: fontSize(".model-thinking button"),
			branch: fontSize(".branch span"),
			stats: fontSize('[data-testid="composer-stats-line"]'),
			backend: backend.getBoundingClientRect().height,
			primaryIcon: primaryIcon.getBoundingClientRect().height,
			heading: Number.parseFloat(style.fontSize),
			font: style.fontFamily,
			weight: Number.parseInt(style.fontWeight, 10),
			tracking: Number.parseFloat(style.letterSpacing) / Number.parseFloat(style.fontSize),
			italic: style.fontStyle,
			yours: getComputedStyle(yours).color,
			foreground: style.color,
			lines: Array.from(heading.children, (line) => line.getBoundingClientRect().height),
		};
	});
	expect(typography.branch).toBeLessThan(typography.main);
	expect(typography.stats).toBeLessThan(typography.main);
	expect(typography.backend).toBeLessThan(typography.primaryIcon);
	expect(typography.italic).toBe("italic");
	expect(typography.weight).toBe(400);
	expect(typography.tracking).toBeGreaterThan(-0.02);
	expect(typography.font).toContain("Georgia");
	expect(typography.yours).not.toBe(typography.foreground);
	expect(typography.heading).toBeGreaterThanOrEqual(24);
	expect(typography.heading).toBeLessThanOrEqual(34);
	expect(typography.lines).toHaveLength(2);
	for (const height of typography.lines) {
		expect(height).toBeGreaterThan(typography.heading * 1.12);
		expect(height).toBeLessThan(typography.heading * 1.5);
	}
	return { ...layout, typography };
}

test("welcome and real empty sessions keep quiet typography and usable controls at compact sizes", async ({ app, window }, testInfo) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await settleStartupOverlays(window);
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window.getByText(project.name, { exact: true }).first().click();
	const surface = window.locator(".session-start-surface:visible");
	const welcomeGeometry = await assertStartSurface(surface);
	await testInfo.attach("welcome-layout-measurements", { body: JSON.stringify(welcomeGeometry), contentType: "application/json" });
	await writeFile(testInfo.outputPath("welcome-layout-measurements.json"), JSON.stringify(welcomeGeometry, null, 2));
	await window.screenshot({ path: testInfo.outputPath("project-welcome.png"), animations: "disabled" });
	await surface.getByTestId("composer-add-menu").click();
	const projectPicker = window.getByRole("combobox", { name: "选择要创建会话的项目" });
	await expect(projectPicker).toContainText(project.name);
	await projectPicker.click();
	await window.getByRole("option", { name: "聊天", exact: true }).click();
	await expect(projectPicker).toContainText("聊天");
	await expect(window.getByRole("listbox")).toHaveCount(0);
	await projectPicker.click();
	await window.getByRole("option", { name: project.name, exact: true }).click();
	await expect(window.getByRole("listbox")).toHaveCount(0);
	await projectPicker.press("Escape");
	await expect(projectPicker).toHaveCount(0);
	await expect(surface.getByTestId("composer-footer-row")).toContainText("main");
	await surface.getByTestId("composer-footer-row").locator(".backend").click();
	await expect(window.getByRole("option", { name: "Pi", exact: true })).toBeVisible();
	await window.keyboard.press("Escape");
	await surface.getByRole("button", { name: "统计详情", exact: true }).click();
	await expect(window.getByTestId("composer-stats-details")).toBeVisible();
	await window.keyboard.press("Escape");
	await surface.getByRole("button", { name: "配置统计指标", exact: true }).click();
	const metric = window.getByRole("menuitemcheckbox").first();
	const previous = await metric.getAttribute("aria-checked");
	await metric.click();
	await expect(metric).toHaveAttribute("aria-checked", previous === "true" ? "false" : "true");
	await window.keyboard.press("Escape");

	// Tab 栏新建的是实际草稿会话，不是侧栏的 renderer-only 引导入口。
	await window.locator(".session-tabs-new").click();
	await window
		.getByRole("menuitem", { name: new RegExp(project.name) })
		.first()
		.click();
	await expect(window.locator('.session-tabs-bar [role="tab"]')).toHaveCount(1);
	const newSessionGeometry = await assertStartSurface(surface);
	const viewport = window.locator("[data-session-timeline] [data-flat-timeline-viewport]:visible");
	await expect(viewport).toHaveCount(1);
	await expect(viewport.locator(':scope > [role="log"] .session-start-surface')).toBeVisible();
	await expect.poll(() => viewport.locator(':scope > [role="log"]').evaluate((column) => Math.abs(column.getBoundingClientRect().width - (column.parentElement?.clientWidth ?? 0)))).toBeLessThan(1);
	await testInfo.attach("new-session-layout-measurements", { body: JSON.stringify(newSessionGeometry), contentType: "application/json" });
	await writeFile(testInfo.outputPath("new-session-layout-measurements.json"), JSON.stringify(newSessionGeometry, null, 2));
	await surface.getByTestId("composer-add-menu").click();
	await expect(window.getByTestId("start-project-context")).toContainText(project.name);
	await expect(projectPicker).toHaveCount(0);
	await window.keyboard.press("Escape");
	await window.screenshot({ path: testInfo.outputPath("new-session.png"), animations: "disabled" });

	// 只调整大小，沿用屏幕外 quiet 窗口，不 show/focus/maximize。
	const nativeWindow = await app.browserWindow(window);
	const referenceWidth = await nativeWindow.evaluate((main) => {
		main.setContentSize(1640, 950);
		return main.getContentBounds().width;
	});
	await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBe(referenceWidth);
	await surface.screenshot({ path: testInfo.outputPath("reference-surface.png"), animations: "disabled" });
	const reference = await assertStartSurface(surface);
	expect(reference.gap).toBeGreaterThan(reference.cardBox.height * 0.75);
	await writeFile(testInfo.outputPath("reference-layout-measurements.json"), JSON.stringify(reference, null, 2));
	await window.screenshot({ path: testInfo.outputPath("reference-window.png"), animations: "disabled" });
	const collapse = window.getByTestId("list").getByRole("button", { name: "折叠列表" });
	await collapse.click();
	const expand = window.locator(".shell-panel-chat").getByRole("button", { name: "展开列表" });
	await expect(expand).toBeVisible();
	await expect.poll(() => surface.evaluate((element) => element.clientWidth)).toBeGreaterThan(reference.surfaceBox.width + 100);
	await window.screenshot({ path: testInfo.outputPath("reference-collapsed.png"), animations: "disabled" });
	const collapsed = await assertStartSurface(surface);
	await writeFile(testInfo.outputPath("collapsed-layout-measurements.json"), JSON.stringify(collapsed, null, 2));
	await expand.click();
	await expect(collapse).toBeVisible();
	const compactBounds = await nativeWindow.evaluate((main) => {
		main.setMinimumSize(800, 600);
		main.setContentSize(800, 600);
		return { bounds: main.getBounds(), content: main.getContentBounds(), minimum: main.getMinimumSize(), maximized: main.isMaximized(), zoom: main.webContents.getZoomFactor() };
	});
	await testInfo.attach("compact-window-geometry", { body: JSON.stringify(compactBounds), contentType: "application/json" });
	expect(compactBounds.content.width).toBeGreaterThanOrEqual(780);
	expect(compactBounds.content.width).toBeLessThanOrEqual(840);
	await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBe(compactBounds.content.width);
	const compactGeometry = await assertStartSurface(surface);
	await testInfo.attach("compact-layout-measurements", { body: JSON.stringify({ compactBounds, ...compactGeometry }), contentType: "application/json" });
	await writeFile(testInfo.outputPath("compact-layout-measurements.json"), JSON.stringify({ compactBounds, ...compactGeometry }, null, 2));
	await window.screenshot({ path: testInfo.outputPath("new-session-compact.png"), animations: "disabled" });
	await surface.locator(".rich-input").fill("line one\nline two\nline three\nline four\nline five\nline six");
	await expect.poll(() => surface.locator(".composer-box").evaluate((card) => card.clientHeight)).toBeGreaterThan(compactGeometry.cardBox.height);
	const multilineMeasurements = await measureLayout(surface);
	expect(multilineMeasurements.cardBox.height).toBeGreaterThan(compactGeometry.cardBox.height);
	await window.screenshot({ path: testInfo.outputPath("new-session-multiline.png"), animations: "disabled" });
	await writeFile(testInfo.outputPath("compact-multiline-measurements.json"), JSON.stringify(multilineMeasurements, null, 2));
});

// 从项目读取边界模拟空清单；仅测试隔离进程，不删除或覆盖任何用户项目。
test("no-project guidance uses the same start surface and keeps add-project reachable", async ({ app, window }, testInfo) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await app.evaluate(({ ipcMain }) => {
		ipcMain.removeHandler("projects:list");
		ipcMain.handle("projects:list", () => []);
	});
	await window.reload();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await settleStartupOverlays(window);
	const surface = window.locator(".session-start-surface:visible");
	await expect(surface.locator("#session-start-no-project")).toBeVisible();
	await expect(surface.locator(".composer")).toHaveCount(0);
	await expect(surface.getByRole("button", { name: "添加项目", exact: true })).toBeVisible();
	await window.screenshot({ path: testInfo.outputPath("no-project.png"), animations: "disabled" });
	await app.evaluate(({ dialog }) => {
		dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
	});
	await surface.getByRole("button", { name: "添加项目", exact: true }).click();
	await expect(surface.locator("#session-start-no-project")).toBeVisible();
});

test("remote file browsing stays in the add menu and returns to the same composer", async ({ app, window }, testInfo) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await app.evaluate(({ ipcMain }) => {
		ipcMain.removeHandler("projects:list");
		ipcMain.handle("projects:list", () => [{ id: "start-remote", name: "Remote start fixture", locator: { kind: "ssh", hostId: "start-fixture-host", remotePath: "/workspace" }, lastOpenedAt: Date.now() }]);
		ipcMain.removeHandler("remote:project-list");
		ipcMain.handle("remote:project-list", () => ({ ok: true, entries: [] }));
	});
	await window.reload();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await settleStartupOverlays(window);
	const surface = window.locator(".session-start-surface:visible");
	await expect(surface.locator(".rich-input")).toBeVisible();
	await expect(surface.getByTestId("remote-project-browse-files")).toHaveCount(0);
	await surface.getByTestId("composer-add-menu").click();
	const browse = window.getByRole("menuitem", { name: "浏览远端文件" });
	await expect(browse).toBeVisible();
	await window.screenshot({ path: testInfo.outputPath("remote-add-menu.png"), animations: "disabled" });
	await browse.click();
	await expect(window.getByTestId("remote-project-back")).toBeVisible();
	await window.getByTestId("remote-project-back").click();
	await expect(surface.locator(".rich-input")).toBeVisible();
});
