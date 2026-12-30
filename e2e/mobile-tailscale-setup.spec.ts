import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type ElectronApplication, type Page } from "@playwright/test";
import { test } from "./fixtures";

/**
 * 连接手机走 Tailscale 私有网络时，tailnet 未启用 Serve / HTTPS 证书的错误引导。
 * 通过 IPC 桩隔离本机 Tailscale 状态：即使开发者本机已开启 Serve，本用例结果与截图也保持确定性。
 */
const OUT_DIR = join(__dirname, "..", "test-results", "visual");
mkdirSync(OUT_DIR, { recursive: true });

const SETUP_URL = "https://login.tailscale.com/f/serve?node=nRvaqssUch11CNTRL";

async function installStubs(app: ElectronApplication) {
	await app.evaluate(({ ipcMain }, setupUrl) => {
		const state = globalThis as { __serveSetupOpened?: Array<{ url: string; forceSystem?: boolean }> };
		state.__serveSetupOpened = [];
		ipcMain.removeHandler("web:mobile-pairing");
		ipcMain.handle("web:mobile-pairing", (_event, input: { action: string; channel?: string }) => {
			if (input.action === "enable") {
				return { state: "unavailable", channel: input.channel ?? "tailscale", issue: "serveDisabled", serveSetupUrl: setupUrl, devices: [] };
			}
			return { state: "disabled", channel: input.channel ?? "tailscale", devices: [] };
		});
		ipcMain.removeHandler("app:open-external");
		ipcMain.handle("app:open-external", (_event, url: string, forceSystem?: boolean) => {
			state.__serveSetupOpened?.push({ url, forceSystem });
		});
	}, SETUP_URL);
}

async function readOpenedLinks(app: ElectronApplication) {
	return app.evaluate(() => {
		const state = globalThis as { __serveSetupOpened?: Array<{ url: string; forceSystem?: boolean }> };
		return state.__serveSetupOpened ?? [];
	});
}

async function setWindowSize(app: ElectronApplication, window: Page, width: number, height: number) {
	await app.evaluate(
		({ BrowserWindow }, size) => {
			const win = BrowserWindow.getAllWindows().find((w) => w.getURL().includes("index.html"));
			if (!win) throw new Error("main window not found");
			win.setMinimumSize(480, 480);
			win.setSize(size.width, size.height);
		},
		{ width, height },
	);
	await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThan(width + 16);
	await window.waitForTimeout(250);
}

async function assertNoHorizontalOverflow(window: Page) {
	const result = await window.evaluate(() => {
		const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
		const panels: string[] = [];
		for (const selector of [".settings-modal", '[role="alert"]']) {
			for (const el of document.querySelectorAll(selector)) {
				const rect = el.getBoundingClientRect();
				if (rect.width > 0 && el.scrollWidth > el.clientWidth + 1) panels.push(`${selector} (${el.scrollWidth} > ${el.clientWidth})`);
			}
		}
		return { docOverflow, panels };
	});
	expect(result.docOverflow, "document horizontal overflow").toBe(false);
	expect(result.panels, "panel horizontal overflow").toEqual([]);
}

type Labels = {
	settingsButton: RegExp;
	connection: string;
	phoneTab: string;
	fieldLabel: string;
	channelOption: string;
	switchName: string;
	expectedCopy: RegExp;
	buttonName: string;
};

const ZH: Labels = {
	settingsButton: /^设置/,
	connection: "连接",
	phoneTab: "手机",
	fieldLabel: "连接方式",
	channelOption: "改用 Tailscale 私有网络",
	switchName: "连接手机",
	expectedCopy: /尚未启用 Serve \/ HTTPS 证书/,
	buttonName: "打开 Tailscale 开启页面",
};

const EN: Labels = {
	settingsButton: /^Settings/,
	connection: "Connections",
	phoneTab: "Phone",
	fieldLabel: "Connection method",
	channelOption: "Use a private Tailscale network instead",
	switchName: "Connect a phone",
	expectedCopy: /Serve \/ HTTPS certificates are not enabled/,
	buttonName: "Open Tailscale setup page",
};

async function triggerTailscaleFailure(window: Page, labels: Labels) {
	let settings = window.locator(".settings-modal");
	if (!(await settings.isVisible())) {
		await window.getByRole("button", { name: labels.settingsButton }).first().click();
		settings = window.locator(".settings-modal");
		await expect(settings).toBeVisible({ timeout: 15_000 });
	}
	await settings.getByRole("tab", { name: labels.connection, exact: true }).click();
	const phoneTab = settings.getByRole("tab", { name: labels.phoneTab, exact: true });
	if ((await phoneTab.getAttribute("aria-selected")) !== "true") await phoneTab.click();

	await settings.locator("label", { hasText: labels.fieldLabel }).getByRole("combobox").click();
	await window.getByRole("option", { name: labels.channelOption, exact: true }).click();
	const toggle = settings.getByRole("switch", { name: labels.switchName, exact: true });
	await toggle.click();

	const alert = settings.getByRole("alert");
	await expect(alert).toContainText(labels.expectedCopy);
	await expect(alert).not.toContainText(/请确认所在网络允许|allows Tailscale Serve and HTTPS/);
	const button = settings.getByRole("button", { name: labels.buttonName, exact: true });
	await expect(button).toBeVisible();
	await expect(toggle).not.toBeChecked();
	await button.scrollIntoViewIfNeeded();
	await expect(button).toBeInViewport();
	await assertNoHorizontalOverflow(window);
	return { settings, alert, button };
}

test("shows tailnet Serve setup guidance and opens the official URL in the system browser", async ({ app, window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await installStubs(app);
	const { button } = await triggerTailscaleFailure(window, ZH);
	await button.click();
	expect(await readOpenedLinks(app)).toEqual([{ url: SETUP_URL, forceSystem: true }]);
});

test("visual matrix: wide light", async ({ app, window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await setWindowSize(app, window, 1280, 900);
	await installStubs(app);
	await triggerTailscaleFailure(window, ZH);
	await window.screenshot({ path: join(OUT_DIR, "mobile-serve-disabled-light-wide.png"), animations: "disabled" });
});

test.describe("visual matrix: wide dark", () => {
	test.use({ seedSettings: { theme: "dark" } });
	test("dark", async ({ app, window }) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await setWindowSize(app, window, 1280, 900);
		await installStubs(app);
		await triggerTailscaleFailure(window, ZH);
		await window.screenshot({ path: join(OUT_DIR, "mobile-serve-disabled-dark-wide.png"), animations: "disabled" });
	});
});

test.describe("visual matrix: terminal + tui", () => {
	test.use({ seedSettings: { theme: "dark", themeStyle: "terminal", themePalette: "tui", reduceMotion: true } });
	test("terminal tui", async ({ app, window }) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await setWindowSize(app, window, 1280, 900);
		await installStubs(app);
		await triggerTailscaleFailure(window, ZH);
		await window.screenshot({ path: join(OUT_DIR, "mobile-serve-disabled-terminal-tui-dark.png"), animations: "disabled" });
	});
});

test.describe("visual matrix: color accent", () => {
	test.use({ seedSettings: { theme: "light", themePalette: "parchment", reduceMotion: true } });
	test("parchment accent", async ({ app, window }) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await expect(window.locator("html")).toHaveAttribute("data-palette", "parchment");
		await setWindowSize(app, window, 1280, 900);
		await installStubs(app);
		await triggerTailscaleFailure(window, ZH);
		await window.screenshot({ path: join(OUT_DIR, "mobile-serve-disabled-parchment-accent-light.png"), animations: "disabled" });
	});
});

test("visual matrix: narrow 600px window", async ({ app, window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await setWindowSize(app, window, 600, 820);
	await installStubs(app);
	await triggerTailscaleFailure(window, ZH);
	await window.screenshot({ path: join(OUT_DIR, "mobile-serve-disabled-narrow-light.png"), animations: "disabled" });
});

test.describe("visual matrix: english long copy", () => {
	test.use({ seedSettings: { language: "en-US", theme: "light", reduceMotion: true } });

	test("wide 1100px", async ({ app, window }) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await setWindowSize(app, window, 1100, 900);
		await installStubs(app);
		await triggerTailscaleFailure(window, EN);
		await window.screenshot({ path: join(OUT_DIR, "mobile-serve-disabled-en-wide.png"), animations: "disabled" });
	});

	test("narrow 600px", async ({ app, window }) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await setWindowSize(app, window, 600, 860);
		await installStubs(app);
		await triggerTailscaleFailure(window, EN);
		await window.screenshot({ path: join(OUT_DIR, "mobile-serve-disabled-en-narrow.png"), animations: "disabled" });
	});
});
