import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { ElectronApplication, Locator } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { settleStartupOverlays } from "./startupOverlays";

const projectPath = mkdtempSync(join(tmpdir(), "pideck-status-bar-"));
execFileSync("git", ["init", "--initial-branch=master", projectPath]);
const project = { id: "status-bar-project", name: "Status bar project", path: projectPath };
test.use({ seedProjects: [project] });
test.afterAll(async () => {
	await rm(projectPath, { recursive: true, force: true });
});

/** Exercise the real Composer at controlled widths while keeping the Electron window quiet. */
async function sizeComposer(app: ElectronApplication, composer: Locator, width: number) {
	await app.evaluate(({ BrowserWindow }) => {
		const main = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith("/index.html"));
		main?.setBounds({ width: 2000, height: 1100 });
	});
	await composer.evaluate((element, requestedWidth) => {
		element.style.setProperty("width", `${requestedWidth}px`, "important");
		element.style.setProperty("max-width", "none", "important");
		element.style.setProperty("align-self", "flex-start", "important");
	}, width);
}

/** Inject a normal runtime snapshot into a real, already-running session via the app event channel. */
async function injectMetrics(app: ElectronApplication, sessionId: string, target: { agentId: string; runtimeGeneration: number }) {
	await app.evaluate(
		({ BrowserWindow }, input) => {
			const main = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith("/index.html"));
			if (!main) throw new Error("Main window not found");
			const envelope = {
				kind: "event",
				sessionId: input.sessionId,
				agentId: input.target.agentId,
				runtimeGeneration: input.target.runtimeGeneration,
				sourceChannel: "agents:runtime-state",
				payload: {
					state: {
						provider: "anthropic",
						modelName: "Composer status fixture",
						ttftMs: 180,
						totalMs: 4200,
						tps: 42,
						endToEndTps: 35,
						inputTokens: 1840,
						outputTokens: 420,
						cacheHitPercent: 88,
						cacheRead: 640,
						cacheWrite: 120,
						cost: 0.0123,
						modelCalls: [{ provider: "anthropic", model: "fixture", inputTokens: 1840, outputTokens: 420 }],
					},
				},
			};
			main.webContents.send("sessions:runtime-event", envelope);
		},
		{ sessionId, target },
	);
}

/** Assert the visible summary fits whole metrics without overlapping either footer group. */
async function assertFooterGeometry(row: Locator, width: number) {
	const geometry = await row.evaluate((element) => {
		const composer = element.closest(".composer");
		const left = element.querySelector('[data-testid="composer-footer-context"]');
		const right = element.querySelector(":scope > div:nth-child(2)");
		const summary = element.querySelector('[data-testid="composer-stats-summary"]');
		if (!composer || !left || !right || !summary) return null;
		const rect = (node: Element) => {
			const { left, right, width, top, bottom } = node.getBoundingClientRect();
			return { left, right, width, top, bottom };
		};
		const metrics = Array.from(summary.querySelectorAll("[data-metric]"), (node) => rect(node));
		return {
			composer: rect(composer),
			row: rect(element),
			left: rect(left),
			right: rect(right),
			summary: rect(summary),
			metrics,
			rowOverflow: element.scrollWidth - element.clientWidth,
			rightOverflow: right.scrollWidth - right.clientWidth,
		};
	});
	expect(geometry, `footer geometry at ${width}px`).not.toBeNull();
	if (!geometry) return;
	expect(Math.round(geometry.row.width)).toBe(width);
	expect(geometry.right.left - geometry.left.right, `middle whitespace at ${width}px`).toBeGreaterThanOrEqual(48);
	expect(geometry.rowOverflow, `footer row must not clip at ${width}px`).toBeLessThanOrEqual(1);
	expect(geometry.rightOverflow, `right group must not clip at ${width}px`).toBeLessThanOrEqual(1);
	expect(geometry.metrics.length, `summary count at ${width}px`).toBeGreaterThanOrEqual(1);
	expect(geometry.metrics.length, `summary count at ${width}px`).toBeLessThanOrEqual(9);
	expect(geometry.metrics.filter((metric) => metric.right > geometry.summary.right + 1 || metric.left < geometry.summary.left - 1).length, `summary labels stay inside their slot at ${width}px`).toBe(0);
	expect(geometry.metrics.filter((metric) => metric.width <= 0).length, `summary labels are not collapsed at ${width}px`).toBe(0);
}

/** Assert actual DOM containment and geometry, not just the appearance of a second row. */
test("external footer omits directory context and keeps a compact, configurable metrics summary", async ({ app, window }, testInfo) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await settleStartupOverlays(window);
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window.getByText(project.name, { exact: true }).first().click();

	const composer = window.locator(".composer");
	const card = composer.locator(".composer-box");
	const input = card.locator(".rich-input");
	const row = composer.getByTestId("composer-footer-row");
	await expect(input).toBeVisible();
	await expect(row).toBeVisible();
	await expect(card.getByTestId("composer-footer-row")).toHaveCount(0);
	await expect(card.locator(".backend, .branch")).toHaveCount(0);
	await expect(card.getByRole("combobox", { name: "选择要创建会话的项目" })).toHaveCount(0);
	await expect(row.getByRole("combobox", { name: "选择要创建会话的项目" })).toHaveCount(0);
	await expect(row).not.toContainText(project.name);
	await expect(row).not.toContainText(projectPath);
	await expect(card.locator(".model-thinking")).toBeVisible();

	// Start a genuine mock-backed session so the test uses its current runtime identity and event path.
	const prompt = "composer-status-bar-runtime-fixture";
	await input.fill(prompt);
	await window.waitForTimeout(250);
	const trust = window.getByRole("button", { name: "本次信任", exact: true });
	if (await trust.isVisible().catch(() => false)) await trust.click();
	await window.getByRole("button", { name: "发送", exact: true }).click();
	// Wait for the mock's final state so it cannot overwrite the fixture metrics.
	await expect(window.locator(".message-timeline")).toContainText(`Mock 回复：「${prompt}」流式渲染验证完成`, { timeout: 20_000 });
	await expect(composer.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送");
	const sessionId = await composer.getAttribute("data-session-id");
	if (!sessionId) throw new Error("The created session has no id");
	const runtime = await window.evaluate(async (id) => (await window.piDesktop.sessions.listRuntimes()).find((item) => item.sessionId === id) ?? null, sessionId);
	expect(runtime).not.toBeNull();
	if (!runtime) throw new Error("The created session has no runtime identity");
	await injectMetrics(app, sessionId, runtime);

	const stats = row.getByTestId("composer-stats-line");
	await expect(stats.getByTestId("session-context-meter")).toBeVisible();
	const summary = stats.getByTestId("composer-stats-summary");
	await expect.poll(async () => summary.locator("[data-metric]").count()).toBeGreaterThan(0);
	const summaryMetrics = await summary.locator("[data-metric]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-metric")));
	expect(summaryMetrics.length).toBeLessThanOrEqual(9);

	for (const width of [1024, 760, 560]) {
		await sizeComposer(app, composer, width);
		await expect.poll(() => row.evaluate((element) => Math.round(element.getBoundingClientRect().width))).toBe(width);
		await expect.poll(async () => summary.locator("[data-metric]").count()).toBeGreaterThan(0);
		await assertFooterGeometry(row, width);
		await window.screenshot({ path: testInfo.outputPath(`status-bar-${width}.png`) });
	}

	// Details expose the full metric set; settings remain reachable from that panel.
	await summary.locator("button").click();
	const details = window.getByTestId("composer-stats-details");
	await expect(details).toBeVisible();
	for (const metric of ["turns", "ttft", "replyDuration", "tps", "tokens", "cacheHit", "cacheTokens", "cost", "modelCalls"]) {
		await expect(details.locator(`[data-metric="${metric}"]`)).toBeVisible();
	}
	await details.getByRole("button", { name: "配置统计指标", exact: true }).click();
	const costMetric = window.getByRole("menuitemcheckbox", { name: "费用", exact: true });
	await expect(costMetric).toHaveAttribute("aria-checked", "true");
	await costMetric.click();
	await expect(costMetric).toHaveAttribute("aria-checked", "false");
	await window.keyboard.press("Escape");

	// Verify the setting survives a renderer reload, then check the stored user preference via preload.
	await window.reload();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await settleStartupOverlays(window);
	const saved = await window.evaluate(() => window.piDesktop.settings.get());
	expect(saved.hiddenComposerMetrics).toContain("cost");
});
