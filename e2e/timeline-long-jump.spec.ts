import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/** 用精确消息身份和视口几何验证跳转，避免仅因行已挂载而假绿。 */
async function geometry(window: Page, turn: number) {
	return window.locator(".message-timeline").evaluate((timeline, index) => {
		const view = timeline.getBoundingClientRect();
		const row = Array.from(timeline.querySelectorAll<HTMLElement>("article.user-turn")).find((node) => node.textContent?.includes("checkpoint-" + index + ":"));
		const rect = row?.getBoundingClientRect();
		const mounted = Array.from(timeline.querySelectorAll<HTMLElement>("[data-virtual-run-id], [data-solid-run-id]"));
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
				{ type: "message", id: "user-" + i, parentId: i === 1 ? "header" : "answer-" + (i - 1), timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(), message: { role: "user", content: [{ type: "text", text: "checkpoint-" + i + ": unique question" }] } },
				{ type: "message", id: "answer-" + i, parentId: "user-" + i, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "persisted variable height context\n".repeat(3 + (i % 7) * 8) }], stopReason: "stop" } },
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
			const afterSwitch = await geometry(window, 100);
			expect(Math.abs((afterSwitch.offset ?? Infinity) - (beforeSwitch.offset ?? 0))).toBeLessThanOrEqual(28);

			// 滑块按完整目录取值。窗口裁剪会改变 scrollTop，验收以屏幕上的目标消息为准。
			const bar = window.locator(".turn-scrollbar");
			await expect(bar).toHaveAttribute("max", String(turns));
			for (const ratio of [0.5, 0, 1]) {
				const track = await bar.boundingBox();
				if (!track) throw new Error("Missing turn scrollbar");
				const x = track.x + track.width / 2;
				await window.mouse.move(x, track.y + track.height * 0.3);
				await window.mouse.down();
				await window.mouse.move(x, track.y + track.height * ratio, { steps: 6 });
				const target = Number(await bar.inputValue());
				await window.mouse.up();
				if (ratio === 0) expect(target).toBe(1);
				else if (ratio === 1) expect(target).toBe(turns);
				else expect(Math.abs(target / turns - ratio)).toBeLessThan(0.02);
				await expect
					.poll(async () => {
						const moved = await geometry(window, target);
						return moved.offset !== null && moved.offset < moved.viewport && moved.offset + moved.height > 0;
					})
					.toBe(true);
			}
		});
	});
