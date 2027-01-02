import { checkLocalSlider } from "./timeline-inputs";
import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/** 用精确消息身份和视口几何验证跳转，避免仅因行已挂载而假绿。 */
async function geometry(window: Page, turn: number) {
	return window.locator(".message-timeline").evaluate((timeline, index) => {
		const view = timeline.getBoundingClientRect();
		const row = Array.from(timeline.querySelectorAll<HTMLElement>("article.user-turn")).find((node) => node.textContent?.includes("checkpoint-" + index + ":"));
		const rect = row?.getBoundingClientRect();
		const mounted = Array.from(timeline.querySelectorAll<HTMLElement>("[data-flat-timeline-rows] [data-timeline-row-id]"));
		return {
			offset: rect ? rect.top - view.top : null,
			height: rect?.height ?? 0,
			viewport: timeline.clientHeight,
			scrollTop: timeline.scrollTop,
			scrollHeight: timeline.scrollHeight,
			rows: mounted.length,
			coveredPixels: mounted.reduce((sum, node) => {
				const r = node.getBoundingClientRect();
				return sum + Math.max(0, Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top));
			}, 0),
			visible: mounted
				.filter((node) => {
					const r = node.getBoundingClientRect();
					return r.height > 0 && r.bottom > view.top && r.top < view.bottom;
				})
				.map((node) => node.textContent?.slice(0, 90)),
		};
	}, turn);
}

for (const turns of [150, 700])
	test.describe(turns + " turns", () => {
		const project = makeSeedProject("long-jump-" + turns);
		const title = "Long jump " + turns;
		const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
		for (let i = 1; i <= turns; i++)
			entries.push(
				{
					type: "message",
					id: "user-" + i,
					parentId: i === 1 ? "header" : "answer-" + (i - 1),
					timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(),
					message: { role: "user", content: [{ type: "text", text: "checkpoint-" + i + ": unique question" + (i === 20 ? "\n" + "context ".repeat(50) + "late-only 912771" : "") }] },
				},
				{
					type: "message",
					id: "answer-" + i,
					parentId: "user-" + i,
					timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(),
					message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + (i === 20 ? "\n| Column name | Value |\n| --- | --- |\n" + "| record | value |\n".repeat(40) + "\n" : "") + "persisted variable height context\n".repeat(3 + (i % 7) * 8) }], stopReason: "stop" },
				},
			);
		test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true, standbyRuntimeEnabled: false } });
		test("outline 100 -> 20 -> tail -> 100 stays on the requested user row", async ({ app, window }) => {
			test.setTimeout(120_000);
			await app.evaluate(({ BrowserWindow }) => {
				const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("selection-tool"));
				if (win?.isMaximized()) win.unmaximize();
				win?.setBounds({ width: 1440, height: 900 });
			});
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window
				.getByRole("button", { name: new RegExp(title) })
				.first()
				.click();
			await expect(window.locator(".message-timeline")).toContainText("answer-" + turns, { timeout: 20_000 });
			// 等完整目录接管刻度，首屏只含最近几轮，首个刻度尚未变成展开入口。
			await expect(window.locator(".turn-scrollbar")).toHaveAttribute("data-count", String(turns));
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const search = window.locator(".session-outline-panel");
			await search.locator("input").fill("912771");
			const result = search.getByRole("button", { name: /late-only 912771/ });
			await expect(result).toHaveCount(1);
			await result.click();
			// CSS 像素是小数，滚动位置按设备像素取整。125% 缩放下半个物理像素是 0.4 CSS px。
			const rounding = await window.evaluate(() => 0.5 / devicePixelRatio + 1 / 64);
			await expect.poll(async () => Math.abs((await geometry(window, 20)).offset ?? Infinity)).toBeLessThanOrEqual(rounding);
			// The jump must acknowledge its target in the shared viewport, not in a second list.
			await expect(window.locator(".message-timeline .message-jump-highlight")).toHaveCount(1);
			const head = window.locator(".message-timeline thead").filter({ hasText: "Column name" });
			await expect(head).toBeVisible();
			// 使用真实滚轮解除跳转锚定，直接写 scrollTop 可能被仍在补页的控制器补偿。
			const viewport = window.locator(".message-timeline");
			const box = (await viewport.boundingBox())!;
			await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
			// 解除定位时实体区切回虚拟区，旧 thead 可能已脱树；同一次浏览器任务里取当前表头和视口。
			const headOffset = (edge: "top" | "bottom" = "bottom") =>
				viewport.evaluate((timeline, side) => {
					const current = Array.from(timeline.querySelectorAll("thead")).find((el) => el.textContent?.includes("Column name"));
					return current ? current.getBoundingClientRect()[side] - timeline.getBoundingClientRect().top : Number.NaN;
				}, edge);
			await expect.poll(() => headOffset()).toBeGreaterThan(50);
			const distance = Math.ceil(await headOffset()) + 120;
			await window.mouse.wheel(0, distance);
			await expect.poll(() => headOffset()).toBeLessThan(0);
			await expect(head.locator("th").first()).not.toBeInViewport();
			await window.mouse.wheel(0, -distance);
			await expect.poll(() => headOffset()).toBeGreaterThan(50);
			await expect.poll(() => headOffset("top")).toBeGreaterThan(50);
			for (const turn of [100, 20, turns, 100]) {
				// 点击首个刻度打开完整大纲，数字查询定位精确序号。
				await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
				const panel = window.locator(".session-outline-panel");
				await expect(panel).toBeVisible();
				const input = panel.locator("input");
				await input.fill(String(turn));
				await input.press("Enter");
				await expect(panel).toHaveCount(0);
				await window.waitForTimeout(1500);
				const stats = await geometry(window, turn);
				console.log("jump geometry", turns, turn, stats);
				expect(stats.offset, JSON.stringify(stats)).not.toBeNull();
				// 末尾回答较短时，若不添加空白，其用户行无法顶到 y=0。
				const clampedAtEnd = turn === turns && stats.scrollHeight - stats.scrollTop - stats.viewport <= 2;
				expect(stats.offset ?? -Infinity, JSON.stringify(stats)).toBeGreaterThanOrEqual(-1);
				expect(stats.offset ?? Infinity, JSON.stringify(stats)).toBeLessThanOrEqual(clampedAtEnd ? stats.viewport - stats.height : 28);
				expect(stats.visible.length, JSON.stringify(stats)).toBeGreaterThan(0);
				await window.waitForTimeout(800);
				const settled = await geometry(window, turn);
				expect(Math.abs((settled.offset ?? Infinity) - (stats.offset ?? 0)), JSON.stringify(settled)).toBeLessThanOrEqual(2);
			}
			// 离开再返回后，保存的锚点仍须指向请求的目标身份。
			const beforeSwitch = await geometry(window, 100);
			await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
			await window.locator('.session-tab[aria-selected="false"]').first().click();
			await expect.poll(async () => Math.abs((await geometry(window, 100)).offset ?? Infinity), { timeout: 15_000 }).toBeLessThanOrEqual(28);
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const activePanel = window.locator(".session-outline-panel");
			await expect(activePanel.locator("button.bg-accent-soft").filter({ hasText: "checkpoint-100:" })).toHaveCount(1);
			await activePanel.press("Escape");
			await expect(activePanel).toBeHidden();
			const afterSwitch = await geometry(window, 100);
			expect(Math.abs((afterSwitch.offset ?? Infinity) - (beforeSwitch.offset ?? 0))).toBeLessThanOrEqual(28);
			const bar = window.locator(".turn-scrollbar"),
				timeline = window.locator(".message-timeline");
			await checkLocalSlider(window);
			await expect(bar).toHaveAttribute("data-count", String(turns));
		});
	});
