import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { openSettings } from "./open-session";

/**
 * 设置弹窗：能从侧栏打开，且「连接」的浏览器入口渲染局域网 Web 服务配置区。
 * 注：Streamdown 开关与「内置浏览器 WebContentsView 管线（实验）」开关
 * 已随 UI 2.0 设置弹窗重构移除（实验开关无字段/无文案残留）；
 * 「局域网 Web 服务」已从独立的 Web 服务 tab 并入「连接」的手机页。
 */
test("settings modal opens with web service tab", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });

	await openSettings(window);
	const modal = window.locator(".settings-modal");
	await expect(modal).toBeVisible();

	await modal.getByRole("tab", { name: "连接", exact: true }).click();
	await modal.getByRole("tab", { name: "浏览器" }).click();

	// 文案走 i18n，默认 zh-CN
	await expect(modal.locator("#settings-section-web-local-service")).toBeVisible();
	await expect(modal.getByText("局域网 Web 服务")).toBeVisible();
	await expect(modal.getByText("启用 Web 服务")).toBeVisible();

	// 关闭（设置弹窗不响应 ESC，走显式关闭按钮；aria-label 来自 t("common.close")）
	await modal.getByRole("button", { name: "关闭" }).first().click();
	await expect(modal).toHaveCount(0);
});

/**
 * 外观主题切换回归（issue #115 收尾时修复）：设置里改主题色必须立即生效——
 * 曾因 App.tsx applyTheme effect 依赖缺 settings.accent 导致 data-accent 不更新。
 * UI 2.0 重构后外观主题选择器（themeSkin + 自带主色 accent）替代了独立主色下拉：
 * 选择森系绿 → data-palette=fresh-green 且联动 data-accent=green。
 * 出厂默认 classic-green 绑定黑白灰主色，因此初始 data-accent 为 default。
 */
/** 保存成功会弹 toast，容器会盖住弹窗右上角；点关闭前先收掉，避免被拦截。 */
async function dismissToasts(window: Page): Promise<void> {
	const region = window.getByRole("region", { name: /Notifications/ });
	const close = region.getByRole("button", { name: "关闭", exact: true });
	for (let index = 0; index < 8; index += 1) {
		if ((await close.count()) === 0) break;
		await close
			.first()
			.click({ timeout: 2_000 })
			.catch(() => undefined);
		await window.waitForTimeout(30);
	}
}

test("appearance theme switch applies data-appearance and bundled accent", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await expect(window.locator("html")).toHaveAttribute("data-accent", "default");
	// UI 2.0：外观拆成 themeStyle（data-appearance）与 themePalette（data-palette），
	// 出厂默认是 classic 风格 + classic-green 配色；data-accent 由配色联动。
	await expect(window.locator("html")).toHaveAttribute("data-palette", "classic-green");

	await openSettings(window);
	const modal = window.locator(".settings-modal");
	await expect(modal).toBeVisible();

	// 外观设置 tab：主题 Select（系统/浅色/深色）→ 外观主题卡片（每套自带主色）
	await modal.getByText("外观设置").click();
	// 背景图字段渲染（选图/清除按钮存在；弹系统对话框不在 e2e 范围）
	await expect(modal.getByText("背景图片")).toBeVisible();
	await expect(modal.getByRole("button", { name: "选择图片…" })).toBeVisible();
	// 外观主题卡片（radio）：选择森系绿 → 联动主色 green
	await modal.getByRole("radio", { name: "森系绿" }).click();

	// 保存后即时生效：data-palette 与 data-accent 同时更新（data-appearance 是 themeStyle，保持不变）
	await modal.getByRole("button", { name: "保存" }).click();
	await expect(window.locator("html")).toHaveAttribute("data-palette", "fresh-green");
	await expect(window.locator("html")).toHaveAttribute("data-accent", "green");

	// 保存写盘完成后关闭按钮才可用（保存中禁用关闭，防中途丢状态）。
	const closeButton = modal.getByRole("button", { name: "关闭" }).first();
	await expect(closeButton).toBeEnabled({ timeout: 60_000 });
	await dismissToasts(window);
	await closeButton.click();
	await expect(modal).toHaveCount(0);
	await expect(window.locator("html")).toHaveAttribute("data-palette", "fresh-green");
	await expect(window.locator("html")).toHaveAttribute("data-accent", "green");
});

// 保存后同时检查 Electron 的菜单和可见布局，不能只看草稿开关。
test("聊天布局与桌面菜单同次保存后生效，切换极简模式不丢失选择", async ({ window, app }) => {
	test.setTimeout(150_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
	const roles = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((item) => item.role?.toLowerCase()) ?? []);
	expect(await roles()).toEqual([]);
	const modal = window.locator(".settings-modal");
	const toggle = (name: string) => modal.locator("#settings-section-appearance-" + name).getByRole("switch");
	const open = async () => {
		await openSettings(window);
		await modal.getByText("外观设置", { exact: true }).first().click();
	};
	for (const enabled of [true, false]) {
		await open();
		for (const [key, value] of [
			["native-menu", enabled],
			["scroll-on-send", !enabled],
			["session-status-placement", enabled],
			["sidebar-scrollbar", !enabled],
			["lite-mode", enabled],
		] as const) {
			const row = toggle(key);
			await expect(row).toHaveCount(1);
			expect(await row.isChecked(), key).toBe(!value);
			await row.click();
			await expect.poll(() => row.isChecked()).toBe(value);
		}
		await modal.getByRole("button", { name: "保存", exact: true }).click();
		await expect.poll(roles).toEqual(enabled ? expect.arrayContaining(["editmenu"]) : []);
		await expect(window.locator("html")).toHaveAttribute("data-sidebar-scrollbar", enabled ? "off" : "on");
		await modal.getByRole("button", { name: "关闭", exact: true }).first().click();
		await expect(modal).toHaveCount(0);
	}
});
