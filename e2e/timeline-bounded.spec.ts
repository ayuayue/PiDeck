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

for (const turns of [36])
	test.describe(turns + " turns", () => {
		const project = makeSeedProject("long-jump-" + turns);
		const title = "Long jump " + turns;
		const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
		for (let i = 1; i <= turns; i++)
			entries.push(
				{ type: "message", id: "user-" + i, parentId: i === 1 ? "header" : "answer-" + (i - 1), timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(), message: { role: "user", content: [{ type: "text", text: "checkpoint-" + i + ": unique question" }] } },
				{ type: "message", id: "answer-" + i, parentId: "user-" + i, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "persisted variable height context\n".repeat(1 + (i % 3)) }], stopReason: "stop" } },
			);
		test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true, standbyRuntimeEnabled: false } });
		test("all inputs traverse both boundaries", async ({ app, window }) => {
			test.setTimeout(290_000);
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
			const timeline = window.locator(".message-timeline");
			const bar = window.locator(".turn-scrollbar");
			await expect(bar).toBeVisible();
			const { measure, run } = await checkLocalSlider(window);
			await timeline.evaluate((el, fixtureTurns) => {
				const frames: number[][] = [];
				const virtualFrames: number[] = [];
				Object.assign(window, { motion: frames, virtualFrames });
				function sample() {
					const rect = el.getBoundingClientRect();
					const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]"));
					const ranks = rows
						.filter((row) => {
							const b = row.getBoundingClientRect();
							return b.bottom > rect.top + 1 && b.top < rect.bottom - 1 && b.height > 0;
						})
						.map((row) => Number(row.dataset.messageId?.split("-").at(-1)))
						.filter(Boolean);
					frames.push([rows.length, ...ranks]);
					if (ranks.some((rank) => rank > 9 && rank < 27) && el.querySelector("[data-flat-timeline-rows] [data-timeline-row-id]") && el.querySelectorAll("[data-flat-timeline-rows] [data-timeline-row-id] article.user-turn").length < fixtureTurns) virtualFrames.push(rows.length);

					requestAnimationFrame(sample);
				}
				sample();
			}, turns);
			for (const mode of ["wheel", "middle", "drag"]) {
				await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
				const input = window.locator(".session-outline-panel input");
				await input.fill(String(turns));
				await input.press("Enter");
				await window.waitForTimeout(1100);
				await expect.poll(async () => (await measure())[1]).toBeLessThan(3);
				for (const dir of [-1, 1]) {
					const target = dir < 0 ? 1 : turns;
					const end = async () => {
						const g = await geometry(window, target);
						return g.offset !== null && g.offset < g.viewport && g.offset + g.height > 0 && (dir < 0 ? g.scrollTop : g.scrollHeight - g.viewport - g.scrollTop) < 3;
					};
					await window.evaluate(() => {
						const state = window as unknown as { motion: number[][]; virtualFrames: number[] };
						state.motion.length = 0;
						state.virtualFrames.length = 0;
					});
					await run(mode, dir, end);
					const frames = await window.evaluate(() => (window as unknown as { motion: number[][] }).motion);
					const virtualFrames = await window.evaluate(() => (window as unknown as { virtualFrames: number[] }).virtualFrames);
					expect(virtualFrames.length, "中间历史页必须实际进入虚拟区，不能整页常驻").toBeGreaterThan(0);
					const ranks = frames.map((f) => f[1]);
					const reverse = ranks.slice(1).filter((rank, i) => (rank - ranks[i]) * dir < 0);
					const seen = new Set(frames.flatMap((f) => f.slice(1)));
					const peak = Math.max(...frames.map((f) => f[0]));
					console.log("coverage", mode, dir, seen.size, peak, reverse.slice(0, 4), frames.filter((f) => f.length < 2).length);
					expect(peak).toBeLessThanOrEqual(54);
					expect(frames.filter((f) => f.length < 2)).toHaveLength(0);
					expect(reverse).toEqual([]);
					expect(seen.size).toBe(turns);
				}
			}
		});
	});
