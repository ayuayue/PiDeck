import { test, expect } from "./fixtures";
import type { ElectronApplication, Page } from "@playwright/test";
import type { ProviderUsageResult, UsageProbeProviderConfig, UsageProbeProviderState, UsageProbeSaveInput } from "../src/shared/types/providerUsage";
import { openSettings } from "./open-session";

/**
 * 供应商用量链路 E2E（统一显示）：
 * - 设置模型卡头直接展示余额或全部用量窗口
 * - 探针配置弹窗闭环：开关 + 模板 → 测试写缓存 → 保存重查 → 回显
 * - 失败态：卡头显示失败原因、刷新入口，仍可打开配置
 * - （认证页/auth tab）认证行 inline 用量
 *
 * 主进程 IPC 经 app.evaluate 重注册为确定性 stub——e2e 不访问真实网络、
 * 不读写真实 ~/.pi/agent（模型/探针数据全部内联种子）。
 */

type UsageStubSeed = {
	modelsResult: typeof seedModels;
	authResult?: unknown;
	configs: Record<string, UsageProbeProviderConfig>;
	usageByProvider: Record<string, ProviderUsageResult>;
	/** provider → 内置模板识别结果（弹窗「已内置」pill 数据源）。 */
	recognizedByProvider: Record<string, { templateId: string; category: string }>;
	testResult: ProviderUsageResult;
};

/** 启用状态和弹窗共用同一份配置，保存后重读状态时也能反映开关变化。 */
async function stubUsageIpc(app: ElectronApplication, seed: UsageStubSeed): Promise<void> {
	await app.evaluate((electron, { modelsResult, authResult, configs, usageByProvider, recognizedByProvider, testResult }) => {
		// app.evaluate 只序列化函数体，主进程不能引用闭包里的通道常量。
		const { ipcMain } = electron;
		ipcMain.removeHandler("config:get-models");
		ipcMain.handle("config:get-models", () => modelsResult);
		ipcMain.removeHandler("config:get-auth");
		ipcMain.handle("config:get-auth", () => authResult ?? { parsed: {}, raw: "{}", diagnostic: null });
		ipcMain.removeHandler("config:fetch-usage");
		ipcMain.handle("config:fetch-usage", (_event, payload: { provider?: string }) => {
			const hit = payload?.provider ? usageByProvider[payload.provider] : undefined;
			return hit ?? { success: false, error: "unsupported provider (e2e stub)" };
		});
		ipcMain.removeHandler("config:list-usage-probe-states");
		ipcMain.handle("config:list-usage-probe-states", (_event, { backend }) => {
			const providers: Record<string, UsageProbeProviderState> = {};
			if (backend === "dsh") return { providers, errors: [] };
			for (const name of Object.keys(modelsResult.parsed.providers)) {
				const config = configs[name];
				const recognized = recognizedByProvider[name];
				providers[name] = {
					enabled: config?.enabled ?? false,
					configured: config != null,
					recognized: recognized != null,
					template: config?.template ?? recognized?.templateId,
					intervalMinutes: config?.intervalMinutes ?? 5,
				};
			}
			return { providers, errors: [] };
		});
		ipcMain.removeHandler("config:get-usage-probes");
		ipcMain.handle("config:get-usage-probes", (_event, payload: { provider?: string }) => ({
			config: payload?.provider ? configs[payload.provider] : undefined,
			recognized: payload?.provider ? (recognizedByProvider[payload.provider] ?? null) : null,
			templates: [],
			errors: [],
		}));
		ipcMain.removeHandler("config:save-usage-probes");
		ipcMain.handle("config:save-usage-probes", (_event, payload: UsageProbeSaveInput) => {
			configs[payload.provider] = payload.config;
			return { ok: true };
		});
		ipcMain.removeHandler("config:test-usage-probe");
		ipcMain.handle("config:test-usage-probe", () => testResult);
	}, seed);
}

/** 启动预热会缓存首批状态，安装 IPC stub 后重载，让预热和卡片共用种子数据。 */
async function openConfigTab(window: Page, tab: "模型" | "认证") {
	await window.reload();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await openSettings(window);
	await window.getByRole("tab", { name: "配置管理" }).click();
	const modal = window.locator(".config-layout");
	await expect(modal).toBeVisible({ timeout: 10_000 });
	await modal.getByRole("tab", { name: tab, exact: true }).click();
	await expect(modal.locator("[data-provider-head]").getByText("ds", { exact: true })).toBeVisible({ timeout: 10_000 });
}

/** 按供应商名精确定位卡头，未开启查询时也能从常驻图标进入。 */
async function openUsageDialog(window: Page, provider: string) {
	const header = window.locator(".config-provider-card [data-provider-head]").filter({ has: window.getByText(provider, { exact: true }) });
	await header.getByTestId("provider-usage-configure-icon").click();
	const dialog = window.getByRole("dialog", { name: `用量查询 · ${provider}`, exact: true });
	await expect(dialog).toBeVisible({ timeout: 10_000 });
	return dialog;
}

/** 模型和认证页共用卡头徽章，禁止误命中卡片外或其他供应商的余额。 */
function usageBadge(window: Page, provider: string) {
	return window.locator(`[data-provider-head] [data-testid="provider-usage-inline"][data-provider="${provider}"]`);
}

const seedModels = {
	parsed: {
		providers: {
			ds: {
				baseUrl: "https://api.deepseek.com",
				api: "openai-completions",
				apiKey: "sk-e2e",
				models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }],
			},
			or: {
				baseUrl: "https://openrouter.ai/api/v1",
				api: "openai-completions",
				apiKey: "sk-e2e-or",
				models: [{ id: "or-model", name: "OR Model" }],
			},
		},
	},
	raw: "{}",
	diagnostic: null,
};

const seedRecognized = {
	ds: { templateId: "deepseek-balance", category: "balance" },
	or: { templateId: "openrouter-credits", category: "balance" },
};

test("usage: provider headers show balance and all usage windows inline", async ({ app, window }) => {
	test.setTimeout(90_000);
	await stubUsageIpc(app, {
		modelsResult: seedModels,
		configs: { ds: { enabled: true }, or: { enabled: true } },
		// ds=余额（绿色）；or=多窗口 credits（5h 窗 92% 红、周窗 10% 绿）
		usageByProvider: {
			ds: { success: true, kind: "balance", balance: { value: 5.34, currency: "CNY" }, at: Date.now() },
			or: {
				success: true,
				kind: "credits",
				credits: {
					windows: [
						{ key: "fiveHour", total: 100, used: 92 },
						{ key: "weekly", total: 100, used: 10 },
					],
				},
				at: Date.now(),
			},
		},
		recognizedByProvider: seedRecognized,
		testResult: { success: false, error: "no test in this case" },
	});

	await openConfigTab(window, "模型");

	const dsInline = usageBadge(window, "ds");
	await expect(dsInline).toBeVisible({ timeout: 10_000 });
	await expect(dsInline).toContainText("余额¥5.34");
	await expect(dsInline.getByTestId("provider-usage-inline-refresh")).toBeVisible();

	// 无需展开卡片；同时校验窗口和各自的百分比，避免只显示最紧张的一段。
	const orInline = usageBadge(window, "or");
	await expect(orInline).toBeVisible();
	await expect(orInline).toHaveText("刚刚5小时92%·周10%");
	await expect(orInline.getByTestId("provider-usage-inline-refresh")).toBeVisible();
});

test("usage: probe dialog closes the loop (New API template -> test writes cache -> save)", async ({ app, window }) => {
	test.setTimeout(90_000);
	await stubUsageIpc(app, {
		modelsResult: seedModels,
		configs: { ds: { enabled: true } },
		usageByProvider: {
			ds: { success: true, kind: "balance", balance: { value: 5.34, currency: "CNY" }, at: Date.now() },
		},
		recognizedByProvider: {},
		// 测试固定返回成功（$42 余额）——验证写缓存后卡头立刻更新
		testResult: { success: true, kind: "balance", balance: { value: 42, currency: "USD" }, at: Date.now() },
	});

	await openConfigTab(window, "模型");
	const inline = usageBadge(window, "ds");
	await expect(inline).toContainText("余额¥5.34", { timeout: 10_000 });
	const dialog = await openUsageDialog(window, "ds");

	// 未指定模板且未识别到内置时默认「无模板」，切到 New API 填写令牌和用户 ID。
	await expect(dialog.getByTestId("usage-probe-enable")).toBeChecked();
	await expect(dialog.getByTestId("usage-probe-none-hint")).toBeVisible();
	await expect(dialog.getByTestId("usage-probe-template-general")).toHaveText("通用模板");
	await dialog.getByTestId("usage-probe-template-newapi").click();
	await dialog.getByPlaceholder("在 New API 网站「个人设置 → 安全」里生成").fill("sk-e2e-newapi-token");
	await dialog.getByPlaceholder("例如 114514").fill("114514");

	// 测试：成功 → 内联摘要 + toast + 写缓存（卡头 inline 立即变成 $42，等价一次本地数据回填）
	await dialog.getByRole("button", { name: "测试", exact: true }).click();
	await expect(dialog).toContainText("$42", { timeout: 10_000 });
	await expect(inline).toContainText("余额$42", { timeout: 10_000 });

	// 保存：成功 → 弹窗关闭（缓存已全量失效，三处会重查）
	await dialog.getByRole("button", { name: "保存", exact: true }).click();
	await expect(dialog).toBeHidden({ timeout: 10_000 });

	await expect(inline).toContainText("余额¥5.34", { timeout: 10_000 });

	// 重新打开：New API 模板与两个已填字段都应回显。
	const reopened = await openUsageDialog(window, "ds");
	await expect(reopened.getByTestId("usage-probe-enable")).toBeChecked();
	await expect(reopened.getByPlaceholder("在 New API 网站「个人设置 → 安全」里生成")).toHaveValue("sk-e2e-newapi-token");
	await expect(reopened.getByPlaceholder("例如 114514")).toHaveValue("114514");
});

test("usage: failed probe shows inline error, refresh and configure entry", async ({ app, window }) => {
	test.setTimeout(90_000);
	await stubUsageIpc(app, {
		modelsResult: seedModels,
		configs: { ds: { enabled: true } },
		usageByProvider: {
			ds: { success: false, error: "boom (e2e)" },
		},
		recognizedByProvider: {},
		testResult: { success: false, error: "boom (e2e)" },
	});

	await openConfigTab(window, "模型");

	const inline = usageBadge(window, "ds");
	const failure = inline.getByText("查询失败", { exact: true });
	await expect(failure).toBeVisible({ timeout: 10_000 });
	await expect(failure).toHaveAttribute("title", "boom (e2e)");
	await expect(inline.getByTestId("provider-usage-inline-refresh")).toBeVisible();
	await expect(usageBadge(window, "or")).toHaveCount(0);
	const dialog = await openUsageDialog(window, "ds");
	await expect(dialog.getByTestId("usage-probe-enable")).toBeChecked();
});

test("usage: builtin template shows as recognized pill with zero fields", async ({ app, window }) => {
	test.setTimeout(90_000);
	await stubUsageIpc(app, {
		modelsResult: seedModels,
		configs: {},
		usageByProvider: {
			ds: { success: true, kind: "balance", balance: { value: 5.34, currency: "CNY" }, at: Date.now() },
		},
		recognizedByProvider: seedRecognized,
		testResult: { success: false, error: "no test in this case" },
	});

	await openConfigTab(window, "模型");
	const dialog = await openUsageDialog(window, "ds");
	await expect(dialog.getByRole("button", { name: "已内置：官方余额", exact: true })).toBeVisible();
	await expect(dialog.getByTestId("usage-probe-recognized-badge")).toHaveText("ds");
	await expect(dialog.getByPlaceholder("留空则使用供应商的 API Key")).toHaveCount(0);
	await expect(dialog.getByPlaceholder("留空则使用供应商的请求地址")).toHaveCount(0);

	// 内置识别不代表自动开启；显式启用保存后才出现余额，另一家仍不显示。
	const enable = dialog.getByTestId("usage-probe-enable");
	await expect(enable).not.toBeChecked();
	await expect(usageBadge(window, "ds")).toHaveCount(0);
	await enable.click();
	await expect(enable).toBeChecked();
	await dialog.getByRole("button", { name: "保存", exact: true }).click();
	await expect(dialog).toBeHidden({ timeout: 10_000 });
	await expect(usageBadge(window, "ds")).toContainText("余额¥5.34", { timeout: 10_000 });
	await expect(usageBadge(window, "or")).toHaveCount(0);
});

test("usage: auth tab shows provider balance inline", async ({ app, window }) => {
	test.setTimeout(90_000);
	await stubUsageIpc(app, {
		modelsResult: seedModels,
		configs: { ds: { enabled: true } },
		// 认证页数据：一条 ds 认证（models.json 里同名供应商有 baseUrl，可查用量）
		authResult: {
			parsed: { ds: { key: "sk-e2e-1234567890abcd", type: "api_key" } },
			raw: "{}",
			diagnostic: null,
		},
		usageByProvider: {
			ds: { success: true, kind: "balance", balance: { value: 5.34, currency: "CNY" }, at: Date.now() },
		},
		recognizedByProvider: seedRecognized,
		testResult: { success: false, error: "no test in this case" },
	});

	await openConfigTab(window, "认证");

	// 认证行右侧出现该供应商的余额（与模型页/圆球同一份数据源）
	const inline = usageBadge(window, "ds");
	await expect(inline).toBeVisible({ timeout: 15_000 });
	await expect(inline).toContainText("余额¥5.34");
	await expect(inline.getByTestId("provider-usage-inline-refresh")).toBeVisible();
});
