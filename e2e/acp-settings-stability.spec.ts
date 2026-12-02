import { test, expect } from "./fixtures";
import { openSettings } from "./open-session";
import type { Locator } from "@playwright/test";

/** 观察面板本身的入场动画，避免 DOM 保留但整页仍淡入闪烁的假绿。 */
async function trackEntryAnimations(panel: Locator) {
	await panel.evaluate((element) => {
		element.setAttribute("data-entry-animations", "0");
		element.addEventListener("animationstart", (event) => {
			if (event.target === element) element.setAttribute("data-entry-animations", String(Number(element.getAttribute("data-entry-animations")) + 1));
		});
	});
}

async function expectNoEntryAnimations(panel: Locator) {
	await panel.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	await expect(panel).toHaveAttribute("data-entry-animations", "0");
}

const tools = Array.from({ length: 12 }, (_, index) => ({ id: `acp-${index}`, name: `Test CLI ${index}`, command: `test-cli-${index}`, args: ["--acp"], enabled: true }));

test.use({ seedSettings: { acpEnabled: true, acpTools: tools } });

// 检测用确定性桩，避免测试依赖本机 CLI；工具保存仍走真实 IPC 与隔离的 settings.json。
test.beforeEach(async ({ app, window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await app.evaluate(({ ipcMain }) => {
		ipcMain.removeHandler("acp:tool-detect");
		ipcMain.handle("acp:tool-detect", (_event, presetId) => ({ presetId, state: "missing" }));
	});
});

test("ACP 切换左侧标签保留草稿、展开状态与 DOM", async ({ window }) => {
	const settings = await openSettings(window);
	await settings.getByRole("tab", { name: "ACP 工具", exact: true }).click();
	const panel = settings.getByRole("tabpanel", { name: "ACP 工具", exact: true });
	await panel.getByRole("button", { name: /^Test CLI 0 / }).click();
	const name = panel.getByRole("textbox", { name: "名称", exact: true });
	await name.fill("Draft CLI");
	const original = await name.elementHandle();
	await trackEntryAnimations(panel);
	await settings.getByRole("tab", { name: "常用设置", exact: true }).click();
	await settings.getByRole("tab", { name: "ACP 工具", exact: true }).click();
	await expect(name).toBeVisible();
	await expect(name).toHaveValue("Draft CLI");
	expect(await name.evaluate((element, previous) => element === previous, original)).toBe(true);
	await expectNoEntryAnimations(panel);
});

test("ACP 保存保留展开行、输入节点和滚动位置", async ({ window }) => {
	const settings = await openSettings(window);
	await settings.getByRole("tab", { name: "ACP 工具", exact: true }).click();
	const panel = settings.getByRole("tabpanel", { name: "ACP 工具", exact: true });
	await panel.getByRole("button", { name: /^Test CLI 11 / }).click();
	const name = panel.getByRole("textbox", { name: "名称", exact: true });
	await name.fill("Saved CLI");
	const original = await name.elementHandle();
	const scrollTop = await panel.evaluate((element) => element.scrollTop);
	expect(scrollTop).toBeGreaterThan(0);
	await trackEntryAnimations(panel);
	await settings.getByRole("button", { name: "保存", exact: true }).click();
	await expect(settings.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
	await expect(name).toBeVisible();
	await expect(name).toHaveValue("Saved CLI");
	expect(await name.evaluate((element, previous) => element === previous, original)).toBe(true);
	expect(await panel.evaluate((element) => element.scrollTop)).toBe(scrollTop);
	await expectNoEntryAnimations(panel);
	await expect.poll(() => window.evaluate(() => window.piDesktop!.acp.listTools())).toEqual(tools.map((tool, index) => (index === 11 ? { ...tool, name: "Saved CLI" } : tool)));
});

test("离开 ACP 标签后保存仍提交 ACP 草稿", async ({ window }) => {
	const settings = await openSettings(window);
	await settings.getByRole("tab", { name: "ACP 工具", exact: true }).click();
	const panel = settings.getByRole("tabpanel", { name: "ACP 工具", exact: true });
	await panel.getByRole("button", { name: /^Test CLI 0 / }).click();
	await panel.getByRole("textbox", { name: "名称", exact: true }).fill("Background CLI");
	await settings.getByRole("tab", { name: "常用设置", exact: true }).click();
	await settings.getByRole("button", { name: "保存", exact: true }).click();
	await expect(settings.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
	await expect.poll(() => window.evaluate(async () => (await window.piDesktop!.acp.listTools())[0]?.name)).toBe("Background CLI");
	await settings.getByRole("tab", { name: "ACP 工具", exact: true }).click();
	await expect(panel.getByRole("textbox", { name: "名称", exact: true })).toHaveValue("Background CLI");
});
