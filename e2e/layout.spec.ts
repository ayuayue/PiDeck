import { test, expect } from "./fixtures";
import { openFirstSession, makeSeedProject } from "./open-session";

const seedProject = makeSeedProject("LayoutE2E");
test.use({ seedProjects: [seedProject] });

/**
 * 布局手动项自动化（#113 3.3-11）：
 * 左侧栏折叠/展开；右侧抽屉开关、切换 files/git/browser。
 * （3.3-12 终端 Dock 见 layout-terminal.spec.ts，需要 mock pi agent。）
 */

test("layout: sidebar collapse/expand", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const sidebar = window.locator(".shell-panel-list");
	await expect(sidebar).toBeVisible();
	const widthBefore = (await sidebar.boundingBox())!.width;

	// 折叠按钮在 list 面板工具栏（AppSidebar）；展开按钮有两处：AppSidebar（收起后
	// 在极小 panel 内不可见）+ SessionTabsBar 常驻（同一 toggleListCollapsed），
	// 折叠后点 SessionTabsBar 那个（chat 面板内，始终可见）。
	const listPanel = window.getByTestId("list");
	await listPanel.getByRole("button", { name: "折叠列表" }).click();
	const expandButton = window.locator(".shell-panel-chat").getByRole("button", { name: "展开列表" });
	await expect(expandButton).toBeVisible({ timeout: 3000 });
	const widthCollapsed = (await sidebar.boundingBox())!.width;
	expect(widthCollapsed).toBeLessThan(widthBefore);

	// 展开还原
	await expandButton.click();
	await expect(listPanel.getByRole("button", { name: "折叠列表" })).toBeVisible({ timeout: 3000 });
	const widthRestored = (await sidebar.boundingBox())!.width;
	expect(widthRestored).toBeGreaterThan(widthCollapsed);
});

for (const useNativeTitleBar of [true, false]) {
	test.describe(useNativeTitleBar ? "native title bar" : "custom title bar", () => {
		test.use({ seedSettings: { useNativeTitleBar, navigationMode: "tabs" } });

		test("layout: drawer tabs stay reachable when the rail narrows and expands", async ({ window }) => {
			await openFirstSession(window);
			await window.locator(".header-drawer-toggle").first().click();
			const drawer = window.locator(".detail-drawer");
			const resize = async (width: number) => {
				await drawer.evaluate((element, px) => (element.style.width = px + "px"), width);
				await expect(drawer).toHaveCSS("width", width + "px");
			};
			const add = window.getByTestId("drawer-rail-add");
			const menu = window.getByTestId("drawer-rail-overflow");
			const files = window.getByTestId("drawer-rail-files");
			const overview = window.getByTestId("drawer-rail-overview");
			await resize(320);
			await window.getByTestId("drawer-launcher-files").click();
			await add.click();
			await window.getByTestId("drawer-launcher-overview").click();
			await files.click();
			await expect(files).toHaveAttribute("aria-selected", "true");
			await expect(files.locator(".truncate")).toBeInViewport({ ratio: 1 });
			await expect(window.getByTestId("drawer-rail-close-files")).toBeInViewport({ ratio: 1 });
			await expect(overview).toBeInViewport({ ratio: 1 });
			await expect(menu).toHaveCount(0);

			await resize(240);
			await expect(add).toBeInViewport({ ratio: 1 });
			// 窄栏的标签行会移到系统控件下方，不再靠操作系统推断可用宽度。
			await expect(overview).toBeInViewport({ ratio: 1 });
			await expect(menu).toHaveCount(0);
			await overview.click();
			await expect(overview).toHaveAttribute("aria-selected", "true");
			await resize(108);
			await expect(drawer.locator(".drawer-activity-rail")).toHaveCSS("width", "108px");
			await expect(drawer.locator(".drawer-rail-close")).toBeInViewport({ ratio: 1 });
			await expect(menu).toBeInViewport({ ratio: 1 });
			await menu.click();
			await window.getByRole("menuitem", { name: /文件/ }).click();
			await menu.click();
			await window.getByRole("menuitem", { name: /概要/ }).click();
			await resize(320);
			await expect(overview).toHaveAttribute("aria-selected", "true");
			await expect(menu).toHaveCount(0);
			await window.getByTestId("drawer-rail-close-overview").click();
			await expect(overview).toHaveCount(0);
			await expect(files).toBeInViewport({ ratio: 1 });
		});

		test("layout: toolbar rows stay full height regardless of the drag region", async ({ window }) => {
			await openFirstSession(window);
			await window.locator(".header-drawer-toggle").first().click();
			await expect(window.locator(".session-tabs-bar")).toHaveCSS("height", "40px");
			await expect(window.locator(".list-toolbar")).toHaveCSS("height", "40px");
			await expect(window.locator('.detail-drawer[data-open="true"] div:has(> .drawer-activity-rail)')).toHaveCSS("height", "40px");
			await expect(window.locator(useNativeTitleBar ? ".drawer-rail-close" : ".drawer-titlebar-close")).toBeVisible();
			await window.getByTestId("drawer-launcher-scratchPad").click();
			await expect(window.getByTestId("scratch-pad-panel").locator(":scope > header")).toHaveCSS("height", "40px");
		});
	});
}

test("layout: drawer open/switch", async ({ window }) => {
	// 新建会话打开工作台后，头部抽屉开关才出现
	await openFirstSession(window);
	await window.locator(".header-drawer-toggle").first().click();

	const drawer = window.locator(".detail-drawer");
	await expect(drawer).toHaveAttribute("data-open", "true", { timeout: 5000 });

	// 启动台初始没有标签；先按用户路径打开两个面板，再检查切换。
	await window.getByTestId("drawer-launcher-files").click();
	await expect(window.getByTestId("drawer-rail-files")).toHaveAttribute("aria-selected", "true");
	await window.getByTestId("drawer-rail-add").click();
	await window.getByTestId("drawer-launcher-browser").click();
	await expect(window.getByTestId("drawer-rail-browser")).toHaveAttribute("aria-selected", "true");
	const rail = window.locator(".drawer-activity-rail");
	const tabs = rail.locator("[role='tab']");
	const count = await tabs.count();
	expect(count).toBeGreaterThanOrEqual(2);
	const activeIndex = await tabs.evaluateAll((list) => list.findIndex((el) => el.getAttribute("aria-selected") === "true"));
	const nextIndex = activeIndex === 0 ? 1 : 0;
	await tabs.nth(nextIndex).click();
	await expect(tabs.nth(nextIndex)).toHaveAttribute("aria-selected", "true", { timeout: 3000 });
});

test("layout: project present in sidebar hides the add-directory guide", async ({ window }) => {
	// 有真实项目（本文件 seed）时，侧边栏「项目」分组显示项目行，不再渲染空态引导
	// （空态引导只出现在仅内置 Chat 的新用户场景，见 sidebar-empty-state.spec.ts）
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await expect(window.getByText("添加你的项目目录")).toHaveCount(0, { timeout: 10_000 });
	// 项目行在侧栏「项目」分段；默认分段是聊天（activeProjectId 未定），先切过去。
	await window.getByRole("tab", { name: "项目" }).click();
	await expect(window.locator(".conversation", { hasText: seedProject.name }).first()).toBeVisible({ timeout: 20_000 });
});
