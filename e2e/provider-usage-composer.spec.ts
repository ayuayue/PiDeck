import { test, expect } from "./mock-pi-fixture";

/**
 * 会话内用量链路 E2E（mock pi，真实 spawn + stdio JSON-RPC）：
 * - 模型选择器分组行尾 inline 用量（单行彩色数值）；
 * - 圆球面板（SessionContextMeter）内 ProviderUsageDetails 余额行。
 *
 * 主进程 stub 启用 mock 供应商的用量查询并返回固定余额，
 * 不访问真实网络；models/catalog 走 mock-pi 的 --list-models（provider=mock）。
 */
test("usage: picker group row and context meter panel show provider usage", async ({ app, window }) => {
	test.setTimeout(150_000);
	await app.evaluate(({ ipcMain }) => {
		ipcMain.removeHandler("config:list-usage-probe-states");
		ipcMain.handle("config:list-usage-probe-states", (_event, { backend }) => ({
			providers: backend === "dsh" ? {} : { mock: { enabled: true, configured: true, recognized: false, intervalMinutes: 5 } },
			errors: [],
		}));
		ipcMain.removeHandler("config:fetch-usage");
		ipcMain.handle("config:fetch-usage", (_event, payload: { provider: string }) => {
			if (payload.provider !== "mock") return { success: false, error: "unsupported provider (e2e stub)" };
			return { success: true, kind: "balance", balance: { value: 88.5, currency: "USD" }, at: Date.now() };
		});
	});

	// 让启动预热从 stub 读取开关，避免复用安装 stub 前缓存的空状态表。
	await window.reload();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });

	// 1) 模型选择器：mock 分组行尾出现 inline 用量（打开 picker 批量触发 TTL 去重查询）
	await window.locator(".model-thinking").getByRole("button", { name: "选择模型", exact: true }).click();
	const picker = window.locator(".model-picker");
	await expect(picker).toBeVisible({ timeout: 10_000 });
	const mockGroup = picker.getByRole("button", { name: /^mock\s/ });
	await expect(mockGroup).toBeVisible({ timeout: 15_000 });
	await expect(mockGroup).toContainText("余额$88.5", { timeout: 15_000 });
	await window.keyboard.press("Escape");
	await expect(picker).toBeHidden({ timeout: 5_000 });

	// 2) 圆球面板：激活 runtime（发一条消息拿 provider=mock 的 live state），打开面板看详情
	await composer.click();
	await window.keyboard.type("你好 mock");
	await window.keyboard.press("Enter");
	const timeline = window.locator(".message-timeline");
	await expect(timeline).toContainText("Mock 回复：「你好 mock」", { timeout: 30_000 });

	await window.locator('[data-testid="session-context-meter"] button').click();
	const usageBlock = window.locator('[data-testid="session-context-usage"]');
	await expect(usageBlock).toBeVisible({ timeout: 10_000 });
	const details = usageBlock.getByTestId("provider-usage-details");
	await expect(details).toBeVisible();
	await expect(details).toHaveAttribute("data-provider", "mock");
	await expect(details).toHaveAttribute("data-enabled", "true");
	await expect(details).toContainText("剩余额度");
	await expect(details).toContainText("$88.5", { timeout: 15_000 });
	// 相对更新时间 + 刷新按钮（详情头部）
	await expect(details).toContainText("刚刚");
	await expect(details.getByTestId("provider-usage-refresh")).toBeVisible();
});
