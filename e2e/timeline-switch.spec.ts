import { checkLocalSlider } from "./timeline-inputs";
import { readFileSync } from "node:fs";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openSettings } from "./open-session";
const file = process.env.PIDECK_DRAG_FILE;
if (file) {
	const project = makeSeedProject("drag-real");
	const entries = readFileSync(file, "utf8")
		.trim()
		.split(/\r?\n/)
		.map((line) => JSON.parse(line));
	const title = entries
		.slice()
		.reverse()
		.find((e) => e.type === "session_info").name;
	const ids: string[] = entries.filter((e) => e.message?.role === "user").map((e) => e.id);
	entries[0].name = title;
	entries[0].cwd = project.path;
	const otherTitle = "Other long session";
	const other = [
		{ type: "session", id: "second", version: 3, name: otherTitle, cwd: project.path, timestamp: new Date().toISOString() },
		...Array.from({ length: 120 }, (_, i) => ({ type: "message", id: "m" + i, parentId: i ? "m" + (i - 1) : "second", timestamp: new Date().toISOString(), message: { role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: "second session " + i + "\n" + "content\n".repeat(9) }] } })),
	];
	test.use({
		seedProjects: [project],
		seedSessionFiles: async ({}, use) =>
			use([
				{ projectPath: project.path, entries },
				{ projectPath: project.path, fileName: "second.jsonl", entries: other },
			]),
		seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false },
	});
	test("scrollbar stays connected after changing pages", async ({ app, window }, info) => {
		test.setTimeout(240000);
		const errors: string[] = [];
		window.on("pageerror", (e) => errors.push(e.message));
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await app.evaluate(({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("selection-tool"));
			if (win?.isMaximized()) win.unmaximize();
			win?.setBounds({ width: 1440, height: 900 });
		});
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window
			.getByRole("button", { name: new RegExp(project.name) })
			.first()
			.press("Enter");
		await window
			.getByRole("button", { name: new RegExp("^" + title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })
			.first()
			.click();
		const bar = window.locator(".turn-scrollbar");
		await expect(bar).toBeVisible({ timeout: 30000 });
		const timeline = window.locator(".message-timeline");
		await expect(bar).toHaveAttribute("data-count", String(ids.length));
		await expect.poll(() => timeline.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3);
		const original = window.locator(".session-tab").filter({ hasText: title }).first();
		const bottom = () => timeline.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
		if (ids.length <= 3) await expect(timeline.locator("article.user-turn")).toHaveCount(ids.length);
		await checkLocalSlider(window);
		for (const page of ["other", "settings", "session", "other", "settings"]) {
			if (page === "settings") await openSettings(window);
			else if (page === "other") {
				await window
					.getByRole("button", { name: new RegExp(otherTitle) })
					.first()
					.click();
				await expect(bar).toHaveAttribute("data-count", "60");
				await expect(timeline).toContainText("second session");
			} else await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
			await expect(original).toHaveAttribute("aria-selected", "false");
			await original.click({ position: { x: 10, y: 12 } });
			await expect(bar).toBeVisible();
			await expect(bar).toHaveAttribute("data-count", String(ids.length));
			await expect(timeline).toBeVisible();
			console.log("return", page, await bar.inputValue(), await bottom());
			await checkLocalSlider(window);
			await window.mouse.move((await bar.boundingBox())!.x - 80, 400);
			await window.mouse.wheel(0, -450);
			await expect.poll(bottom).toBeGreaterThan(160);
			await window.getByRole("button", { name: "移动到最新", exact: true }).click();
			await expect.poll(bottom).toBeLessThan(3);
		}
		expect(errors).toEqual([]);
	});
}
