import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("real-session-rank");
const sourceFile = process.env.PIDECK_REAL_SESSION_FILE;
const fixture = path.join(__dirname, "fixtures", "real-session.jsonl");
const entries: unknown[] = sourceFile
	? []
	: [
			{ type: "session", version: 3, id: "header", parentId: null, name: "real session rank", cwd: project.path, timestamp: "2026-11-27T02:00:00.000Z" },
			...fs
				.readFileSync(fixture, "utf8")
				.split(/\r?\n/)
				.filter(Boolean)
				.map((line) => JSON.parse(line) as unknown),
		];

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries, sourceFile }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("真实会话目录：首尾及每十轮精确跳转", async ({ window, app }) => {
	test.setTimeout(480_000);
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.hide()));
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 120_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 30_000 });
	const sessionButton = sourceFile
		? window
				.getByRole("button")
				.filter({ has: window.locator("strong"), hasNotText: project.name })
				.last()
		: window.getByRole("button", { name: /^real session/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.evaluate((el: HTMLElement) => el.click());
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 120_000 });
	await expect(timeline.locator("article.user-turn").last()).toBeAttached({ timeout: 60000 });
	const last = Number(await timeline.locator("article.user-turn").last().getAttribute("data-turn-index"));
	expect(last).toBeGreaterThanOrEqual(90);
	const ranks = new Set([90, 1, last, ...Array.from({ length: Math.floor(last / 10) }, (_, i) => (i + 1) * 10)]);
	for (const rank of ranks) {
		const opener = window.locator(".outline-hover [data-slot='preview-rail-item'][aria-label*='打开目录查看']").first();
		await opener.evaluate((el: HTMLElement) => el.click(), undefined, { timeout: 10000 });
		const input = window.locator(".session-outline-panel input").first();
		await expect(input).toBeVisible();
		await input.fill(String(rank));
		await input.press("Enter");
		const target = timeline.locator('article.user-turn[data-turn-index="' + rank + '"]').first();
		await expect(target, "rank " + rank).toBeInViewport({ timeout: 10000 });
		await window.waitForTimeout(400);
		await expect(target, "settled rank " + rank).toBeInViewport({ timeout: 2000 });
		console.log("[real-rank] target=" + rank + " last=" + last);
	}
});
