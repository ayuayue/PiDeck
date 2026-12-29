import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeSeedProject, openConfigPane, openFirstSession } from "./open-session";

test.use({ seedProjects: [makeSeedProject("VisualTour")] });

/**
 * 视觉巡检（#115 U5 收口后）：对启动页与各主要页面截图，
 * 供人工审查视觉回退。截图输出到 test-results/visual/。
 *
 * 覆盖：工作台、项目/会话右键菜单、设置各 tab、ConfigModal（pi管理/
 * 模型/认证/技能）、文件抽屉，明暗两套主题。
 */

const OUT_DIR = join(__dirname, "..", "test-results", "visual");
mkdirSync(OUT_DIR, { recursive: true });

async function shot(window: Page, name: string) {
	await expect(window.locator("html")).toHaveAttribute("data-theme", name.endsWith("-dark") ? "dark" : "light");
	await window.screenshot({ path: join(OUT_DIR, `${name}.png`), animations: "disabled" });
}

async function assertNoHorizontalOverflow(window: Page, label: string) {
	const result = await window.evaluate(() => {
		const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
		const docInfo = { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth };
		const panels: Array<{ selector: string; scrollWidth: number; clientWidth: number }> = [];
		for (const selector of [".settings-modal", '.detail-drawer[data-open="true"]']) {
			const el = document.querySelector(selector) as HTMLElement | null;
			if (!el) continue;
			const rect = el.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) continue;
			if (el.scrollWidth > el.clientWidth + 1) {
				panels.push({ selector, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
			}
		}
		return { docOverflow, docInfo, panels };
	});
	expect(result.docOverflow, `${label}: document horizontal overflow (${result.docInfo.scrollWidth} > ${result.docInfo.innerWidth})`).toBe(false);
	expect(result.panels, `${label}: panel horizontal overflow`).toEqual([]);
}

/** 关闭可能残留的 Radix 浮层 */
async function dismissOverlays(window: Page) {
	for (let i = 0; i < 3; i++) {
		await window.keyboard.press("Escape");
		await window.waitForTimeout(150);
	}
}

async function openContextMenu(window: Page, selector: string, name: string) {
	await dismissOverlays(window);
	const target = window.locator(selector).first();
	await target.click({ button: "right" });
	const menu = window.locator("[data-slot='dropdown-menu-content']").first();
	await expect(menu).toBeVisible({ timeout: 3000 });
	// hover 第一项展示 hover 态
	const item = menu.locator("[data-slot='dropdown-menu-item']").first();
	await item.hover();
	await window.waitForTimeout(250);
	await shot(window, name);
	await window.keyboard.press("Escape");
	await window.waitForTimeout(200);
}

async function openSettings(window: Page) {
	await dismissOverlays(window);
	await window.getByRole("button", { name: /^设置/ }).click();
	const modal = window.locator(".settings-modal");
	await expect(modal).toBeVisible({ timeout: 5000 });
	await window.waitForTimeout(300);
	return modal;
}

async function closeSettings(window: Page) {
	const modal = window.locator(".settings-modal");
	if (await modal.count()) {
		await modal.getByRole("button", { name: "关闭" }).first().click();
		await expect(modal)
			.toHaveCount(0, { timeout: 3000 })
			.catch(() => {});
	}
}

test.describe("light", () => {
	test.use({ seedSettings: { theme: "light" } });
	test("visual tour: light", async ({ window }) => {
		test.setTimeout(180_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await window.waitForTimeout(1000);

		// ── 亮色 ──
		await shot(window, "01-workbench-light");
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await openContextMenu(window, ".project-group > .conversation", "02-menu-project-light");
		// 会话右键（真实会话列表来自 ~/.pi，可能没有；有则截）
		const sessionRow = window.locator(".session-card, .session-row, [class*='session-item']").first();
		if (await sessionRow.count()) {
			await openContextMenu(window, ".session-card, .session-row, [class*='session-item']", "03-menu-session-light");
		}

		// 设置：常用
		const modal = await openSettings(window);
		await shot(window, "04-settings-common-light");
		// 开发设置（Switch）
		await modal.getByText("开发设置").click();
		await window.waitForTimeout(300);
		await shot(window, "05-settings-dev-light");
		// 缓存与日志（按钮）
		await modal.getByText("缓存与日志").click();
		await window.waitForTimeout(300);
		await shot(window, "06-settings-storage-light");
		// Select 展开
		const trigger = modal.locator("[data-slot='select-trigger']:visible").first();
		if (await trigger.count()) {
			await trigger.click();
			await window.waitForTimeout(400);
			await shot(window, "07-settings-select-open-light");
			await window.keyboard.press("Escape");
		}
		await closeSettings(window);

		// ConfigModal：模型 / 认证
		await dismissOverlays(window);
		const config = await openConfigPane(window);
		await expect(config).toBeVisible({ timeout: 5000 });
		await window.waitForTimeout(500);
		await shot(window, "08-config-models-light");
		// 侧栏 nav：认证 / 技能
		const navAuth = config.getByText(/^认证$|^Auth$/).first();
		if (await navAuth.count()) {
			await navAuth.click();
			await window.waitForTimeout(400);
			await shot(window, "09-config-auth-light");
		}
		const navSkills = config.getByText(/^技能$|^Skills$/).first();
		if (await navSkills.count()) {
			await navSkills.click();
			await window.waitForTimeout(400);
			await shot(window, "10-config-skills-light");
		}
		await window.keyboard.press("Escape");
		await window.waitForTimeout(300);

		// 文件抽屉 + tab 条（横排 rail 回归验证）
		const rail = window.locator(".drawer-activity-rail");
		if (await rail.count()) {
			await window
				.locator(".detail-drawer")
				.first()
				.screenshot({ path: join(OUT_DIR, "11-drawer-files-light.png") });
		}
	});
});

test.describe("dark", () => {
	test.use({ seedSettings: { theme: "dark" } });
	test("visual tour: dark", async ({ window }) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await shot(window, "20-workbench-dark");
		await openContextMenu(window, ".project-group > .conversation", "21-menu-project-dark");
		await openSettings(window);
		await shot(window, "22-settings-common-dark");
		await closeSettings(window);
	});
});

test.describe("terminal + tui dark", () => {
	test.use({ seedSettings: { theme: "dark", themeStyle: "terminal", themePalette: "tui", reduceMotion: true } });
	test("visual tour: terminal + tui dark", async ({ window }) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await expect(window.locator("html")).toHaveAttribute("data-appearance", "terminal");
		await expect(window.locator("html")).toHaveAttribute("data-palette", "tui");
		await window.waitForTimeout(400);
		await assertNoHorizontalOverflow(window, "workbench-terminal-dark");
		await shot(window, "workbench-terminal-dark");

		await openSettings(window);
		await assertNoHorizontalOverflow(window, "settings-terminal-dark");
		await shot(window, "settings-terminal-dark");
		await closeSettings(window);
	});
});

test.describe("wallpaper light", () => {
	test.use({ seedSettings: { theme: "light", reduceMotion: true } });
	test("visual tour: wallpaper light", async ({ app, window }) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
		mkdirSync(join(userData, "backgrounds"), { recursive: true });
		writeFileSync(join(userData, "backgrounds", "bg-tour.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
		await window.evaluate(async () => {
			const current = await window.piDesktop.settings.get();
			await window.piDesktop.settings.update({ ...current, backgroundImage: "bg-tour.png", backgroundImageOpacity: 0.8 });
		});
		await expect(window.locator("html")).toHaveAttribute("data-bg-image", "on");
		await window.waitForTimeout(400);
		await assertNoHorizontalOverflow(window, "workbench-wallpaper-light");
		await shot(window, "workbench-wallpaper-light");

		await openSettings(window);
		await assertNoHorizontalOverflow(window, "settings-wallpaper-light");
		await shot(window, "settings-wallpaper-light");
		await closeSettings(window);
	});
});

test.describe("narrow viewports", () => {
	test.use({ seedSettings: { theme: "light", reduceMotion: true } });
	test("visual tour: narrow settings and drawer", async ({ window }) => {
		test.setTimeout(120_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });

		// 780x800: settings tabs horizontal row + config management
		await window.setViewportSize({ width: 780, height: 800 });
		const settings780 = await openSettings(window);
		await window.waitForTimeout(300);
		const flexDirection = await window
			.locator(".settings-tabs")
			.first()
			.evaluate((el) => getComputedStyle(el).flexDirection);
		expect(flexDirection).toBe("row");
		await assertNoHorizontalOverflow(window, "settings-780");
		await window.screenshot({ path: join(OUT_DIR, "settings-780.png"), animations: "disabled" });

		await settings780.getByRole("tab", { name: /配置管理/ }).click();
		await expect(window.locator(".config-pane, .config-modal").first()).toBeVisible({ timeout: 15_000 });
		await window.waitForTimeout(300);
		await assertNoHorizontalOverflow(window, "config-780");
		await window.screenshot({ path: join(OUT_DIR, "config-780.png"), animations: "disabled" });
		await closeSettings(window);

		// 520x800: settings narrow
		await window.setViewportSize({ width: 520, height: 800 });
		await openSettings(window);
		await window.waitForTimeout(300);
		await assertNoHorizontalOverflow(window, "settings-520");
		await window.screenshot({ path: join(OUT_DIR, "settings-520.png"), animations: "disabled" });
		await closeSettings(window);

		// 1280x800: drawer resized to 240px
		await window.setViewportSize({ width: 1280, height: 800 });
		await openFirstSession(window);
		await window.locator(".header-drawer-toggle").first().click();
		const drawer = window.locator(".detail-drawer").first();
		await expect(drawer).toHaveAttribute("data-open", "true", { timeout: 5000 });
		await window.waitForTimeout(300);
		const splitter = window.locator(".splitter-right").first();
		const splitterBox = await splitter.boundingBox();
		const drawerBox = await drawer.boundingBox();
		if (splitterBox && drawerBox && drawerBox.width > 245) {
			const delta = drawerBox.width - 240;
			const startX = splitterBox.x + splitterBox.width / 2;
			const startY = splitterBox.y + splitterBox.height / 2;
			await window.mouse.move(startX, startY);
			await window.mouse.down();
			await window.mouse.move(startX + delta, startY, { steps: 10 });
			await window.mouse.up();
			await window.waitForTimeout(300);
		}
		await assertNoHorizontalOverflow(window, "drawer-narrow-240");
		await window.screenshot({ path: join(OUT_DIR, "drawer-narrow-240.png"), animations: "disabled" });
	});
});

test.describe("ui gallery", () => {
	test.use({ seedSettings: { theme: "light", reduceMotion: true } });
	test("visual tour: ?ui-gallery=1 smoke", async ({ window }) => {
		const baseUrl = window.url().split("?")[0];
		await window.goto(`${baseUrl}?ui-gallery=1`);
		await expect(window.locator('[data-testid="ui-gallery"]')).toBeVisible({ timeout: 20_000 });
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 10_000 });
		await window.waitForTimeout(300);
		await assertNoHorizontalOverflow(window, "ui-gallery-light");
		await shot(window, "ui-gallery-light");

		await window.getByTestId("gallery-theme-toggle").click();
		await expect(window.locator("html")).toHaveAttribute("data-theme", "dark");
		await window.waitForTimeout(300);
		await assertNoHorizontalOverflow(window, "ui-gallery-dark");
		await shot(window, "ui-gallery-dark");
	});
});
