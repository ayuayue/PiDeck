import { test, expect } from "./fixtures";
import { openFirstSession, makeSeedProject } from "./open-session";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const seedProject = makeSeedProject("DrawerE2E");
test.use({ seedProjects: [seedProject] });

// 回归测试专用：文件树超高（必然跨过滚动条阈值），验证切 tab 内容宽度不跳变
const MANY_FILES = 300;
for (let i = 0; i < MANY_FILES; i++) {
	writeFileSync(join(seedProject.path, `seed-${String(i).padStart(3, "0")}.ts`), `export const n${i} = ${i};\n`);
}

/**
 * Unified multi-tab right sidebar + modular launcher regression test:
 * Opening with no open tabs shows the launcher; selecting files/browser opens
 * document-style tabs in the tab bar that can be switched cleanly.
 */
test("right drawer opens on launcher and opens switchable tabs", async ({ window }) => {
	await openFirstSession(window);
	const toggle = window.locator(".header-drawer-toggle").first();
	await expect(toggle).toBeVisible();
	await toggle.click();

	const drawer = window.locator(".detail-drawer");
	await expect(drawer).toHaveAttribute("data-open", "true");
	await expect(window.getByTestId("right-sidebar-launcher")).toBeVisible();

	// Open files tab from launcher
	await window.getByTestId("drawer-launcher-files").click();
	const filesTab = window.getByTestId("drawer-rail-files");
	await expect(filesTab).toBeVisible();
	await filesTab.click();
	await expect(filesTab).toHaveAttribute("aria-selected", "true");

	// Open launcher via + button and add browser tab
	await window.getByTestId("drawer-rail-add").click();
	await expect(window.getByTestId("right-sidebar-launcher")).toBeVisible();
	await window.getByTestId("drawer-launcher-browser").click();
	const browserTab = window.getByTestId("drawer-rail-browser");
	await expect(browserTab).toBeVisible();
	await expect(browserTab).toHaveAttribute("aria-selected", "true");

	// Switch back to files tab
	await filesTab.click();
	await expect(filesTab).toHaveAttribute("aria-selected", "true");
});

/**
 * 抽屉内容宽度稳定性回归（切 tab「呼吸式」宽度摆动）：
 * 根因：files/sessions 面板自身 overflow-y-auto，滚动条出现时内容区收窄 ~10px；
 * 切 tab 重挂时占位（无滚动条 320）→ 内容（有滚动条 310）瞬间跳变，树高度跨阈值时
 * 滚动条反复出现/消失形成宽度摆动。修复：滚动层上移 LazyWrapper + scrollbar-gutter: stable，
 * 内容宽度全程恒定。此处断言切回 files 后内容宽度只出现一个稳定值（无两段式跳变）。
 */
test("drawer content width stays constant across tab switches (no scrollbar jitter)", async ({ window }) => {
	// 进入预置项目（有 300 个文件的超高文件树），打开抽屉并从启动台进入文件面板
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目" }).click();
	const projectItem = window.locator(".conversation", { hasText: "DrawerE2E" }).first();
	await expect(projectItem).toBeVisible({ timeout: 20_000 });
	await projectItem.click();
	await window.locator(".header-drawer-toggle").first().click();
	const drawer = window.locator(".detail-drawer");
	await expect(drawer).toHaveAttribute("data-open", "true", { timeout: 5000 });
	await window.getByTestId("drawer-launcher-files").click();
	await expect(window.getByTestId("drawer-rail-files")).toHaveAttribute("aria-selected", "true", { timeout: 3000 });
	await expect(drawer.locator(".file-node-row").first()).toBeVisible();
	await expect.poll(() => drawer.locator(".files-panel").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

	// 稳定态：文件树滚动条已出现，内容宽度收敛为单一值
	const steady = await window.evaluate(() => {
		const aside = document.querySelector(".detail-drawer") as HTMLElement | null;
		const panel = aside?.querySelector(".files-panel") as HTMLElement | null;
		return panel ? { cw: panel.clientWidth, hasVScroll: panel.scrollHeight > panel.clientHeight } : null;
	});
	expect(steady).not.toBeNull();
	expect(steady!.hasVScroll).toBe(true);

	// 切到 browser 再切回 files，从点击前开始逐帧采样内容宽度
	await window.getByTestId("drawer-rail-add").click();
	await window.getByTestId("drawer-launcher-browser").click();
	const browserTab = window.getByTestId("drawer-rail-browser");
	await expect(browserTab).toHaveAttribute("aria-selected", "true", { timeout: 3000 });
	await window.waitForTimeout(400);

	const sampling = window.evaluate(async () => {
		const aside = document.querySelector(".detail-drawer") as HTMLElement | null;
		const widths: number[] = [];
		await new Promise<void>((resolve) => {
			const start = performance.now();
			const tick = () => {
				const panel = aside?.querySelector(".files-panel") as HTMLElement | null;
				if (panel) widths.push(panel.clientWidth);
				if (performance.now() - start < 1200) requestAnimationFrame(tick);
				else resolve();
			};
			requestAnimationFrame(tick);
		});
		return widths;
	});
	await window.getByTestId("drawer-rail-files").click();
	await expect(window.getByTestId("drawer-rail-files")).toHaveAttribute("aria-selected", "true", { timeout: 3000 });
	const widths = await sampling;

	// 内容挂载后宽度必须是单一稳定值：任何两段式（占位宽 → 滚动条宽）都视为回归
	expect(widths.length).toBeGreaterThan(5);
	const distinct = [...new Set(widths)];
	expect(distinct, `content width jumped between ${JSON.stringify(distinct)}`).toHaveLength(1);
});
