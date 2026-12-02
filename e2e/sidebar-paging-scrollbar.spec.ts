import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { openSettings } from "./open-session";

/**
 * 侧栏分页步长 + 滚动条设置回归。
 *
 * 背景：会话列表「查看更多」曾固定每次 +5，且展开状态不落盘；侧栏滚动条被 CSS
 * 常驻隐藏（`scrollbar-width: none`），会话一多只能一格一格滚轮。现在两者都进设置：
 * - 展开步长 0 = 一次展开全部；
 * - 滚动条默认显示，可在设置里关掉回到旧观感。
 */
const projectDir = mkdtempSync(join(tmpdir(), "pideck-sidebar-paging-"));
const SESSION_COUNT = 12;

test.use({
	seedSettings: { sidebarNavTab: "projects" },
	seedProjects: [{ id: "p-paging", name: "pagingproj", path: projectDir }],
	seedSessionFiles: async ({}, use) => {
		await use(
			Array.from({ length: SESSION_COUNT }, (_, i) => ({
				projectPath: projectDir,
				fileName: `seed-${i}.jsonl`,
				entries: [
					{
						type: "session",
						version: 3,
						id: `p${i}`,
						parentId: null,
						name: `分页验证会话 ${i + 1}`,
						cwd: projectDir,
						timestamp: new Date(Date.now() - (SESSION_COUNT - i) * 60_000).toISOString(),
					},
					{
						type: "message",
						id: `pm${i}`,
						parentId: `p${i}`,
						timestamp: new Date(Date.now() - (SESSION_COUNT - i) * 59_000).toISOString(),
						message: { role: "user", content: [{ type: "text", text: `填充 ${i}` }] },
					},
				],
			})),
		);
	},
});

async function expandProject(window: Page) {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await window.getByRole("tab", { name: "项目" }).click();
	await window.getByRole("button", { name: "pagingproj" }).first().waitFor({ timeout: 20_000 });
	await window.getByRole("button", { name: "展开", exact: true }).first().click();
	await window.waitForTimeout(600);
}

/** 在外观设置里改某个字段并保存（保存后 App 立即应用，不需要重启）。 */
async function saveAppearance(window: Page, mutate: (settings: Locator) => Promise<void>) {
	const settings = await openSettings(window);
	await settings.getByRole("tab", { name: "外观设置", exact: true }).click();
	await mutate(settings);
	await settings.getByRole("button", { name: "保存", exact: true }).click();
	await expect(settings.getByRole("button", { name: "关闭", exact: true })).toBeEnabled({ timeout: 15_000 });
	await settings.getByRole("button", { name: "关闭", exact: true }).click();
	await expect(settings).toBeHidden({ timeout: 15_000 });
}

test("「查看更多」按设置的步长展开，步长 0 时一次显示全部", async ({ window }) => {
	await expandProject(window);
	const rows = window.locator(".history-session-row");
	// 默认步长 5：首屏 5 条 + 「查看更多 (7)」
	await expect(rows).toHaveCount(5, { timeout: 15_000 });
	const more = window.getByRole("button", { name: /查看更多/ }).first();
	await expect(more).toBeVisible();
	await more.click();
	await expect(rows).toHaveCount(10);

	// 把步长改成 0（= 一次展开全部）并保存
	await saveAppearance(window, async (settings) => {
		const input = settings.locator("#settings-section-appearance-sidebar-session-page-size input[type=number]");
		await expect(input).toBeVisible({ timeout: 15_000 });
		await input.fill("0");
		await input.blur();
	});
	await expect(rows).toHaveCount(SESSION_COUNT, { timeout: 15_000 });
	await expect(window.getByRole("button", { name: /查看更多/ })).toHaveCount(0);
});

test("侧栏滚动条默认显示，设置关闭后才隐藏", async ({ window }) => {
	await expandProject(window);
	const list = window.locator(".conversation-list").first();
	const scrollbarWidth = () => list.evaluate((element) => getComputedStyle(element).scrollbarWidth);
	const rootAttr = () => window.evaluate(() => document.documentElement.dataset.sidebarScrollbar);
	// 默认：跟随全局 thin 滚动条（可拖动），html 上的开关是 on
	expect(await rootAttr()).toBe("on");
	expect(await scrollbarWidth()).toBe("thin");

	await saveAppearance(window, async (settings) => {
		const row = settings.locator("#settings-section-appearance-sidebar-scrollbar");
		await expect(row).toBeVisible({ timeout: 15_000 });
		await row.getByRole("switch").click();
	});
	await expect.poll(rootAttr, { timeout: 15_000 }).toBe("off");
	expect(await scrollbarWidth()).toBe("none");
});

test("设置「新建项目位置：顶部」后，新添加的项目排在列表最前", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await window.getByRole("tab", { name: "项目" }).click();
	await window.getByRole("button", { name: "pagingproj" }).first().waitFor({ timeout: 20_000 });

	await saveAppearance(window, async (settings) => {
		const row = settings.locator("#settings-section-appearance-new-project-position");
		await expect(row).toBeVisible({ timeout: 15_000 });
		await row.getByRole("combobox").click();
		await window.getByRole("option", { name: "顶部", exact: true }).click();
	});

	const addedDir = mkdtempSync(join(tmpdir(), "pideck-new-project-top-"));
	const added = await window.evaluate((path) => (window as unknown as { piDesktop: { projects: { addByPath: (path: string) => Promise<{ id: string }> } } }).piDesktop.projects.addByPath(path), addedDir);
	const orderOf = () => window.evaluate(() => Array.from(document.querySelectorAll("[data-project-row-id]")).map((element) => element.getAttribute("data-project-row-id")));
	// 列表由 projectsChanged 广播刷新，轮询到新项目出现再判断位置
	await expect.poll(async () => (await orderOf())[0], { timeout: 15_000 }).toBe(added.id);
	expect(await orderOf()).toContain("p-paging");
});
