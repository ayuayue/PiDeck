import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/** Exact user identities and viewport geometry, not just a mounted row, prove a jump. */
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
		test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", processGroupDisplay: true, standbyRuntimeEnabled: false } });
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
				// The head tick opens the full outline; the numeric query highlights the exact ordinal.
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
				// A short final answer cannot put its user row at y=0 without inventing blank space.
				const clampedAtEnd = turn === turns && stats.scrollHeight - stats.scrollTop - stats.viewport <= 2;
				expect(stats.offset ?? -Infinity, JSON.stringify(stats)).toBeGreaterThanOrEqual(-1);
				expect(stats.offset ?? Infinity, JSON.stringify(stats)).toBeLessThanOrEqual(clampedAtEnd ? stats.viewport - stats.height : 28);
				expect(stats.visible.length, JSON.stringify(stats)).toBeGreaterThan(0);
				await window.waitForTimeout(800);
				const settled = await geometry(window, turn);
				expect(Math.abs((settled.offset ?? Infinity) - (stats.offset ?? 0)), JSON.stringify(settled)).toBeLessThanOrEqual(2);
			}
			// Saved anchors must refer to the requested identity after leaving and returning.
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

			// Drag the browser's actual scrollbar, not a synthetic scroll event.
			let previousVisibleTurn = 100;
			for (const ratio of [0.5, 0, 1]) {
				const track = await window.locator(".message-timeline").evaluate((timeline) => {
					const rect = timeline.getBoundingClientRect();
					const scale = rect.height / timeline.clientHeight;
					// Windows classic thin scrollbars reserve one gutter-width arrow at each end.
					const gutter = timeline.offsetWidth - timeline.clientWidth;
					const trackHeight = timeline.clientHeight - 2 * gutter;
					const thumb = Math.max(gutter, (trackHeight * timeline.clientHeight) / timeline.scrollHeight);
					const travel = trackHeight - thumb;
					return { x: rect.right - 4, top: rect.top + gutter * scale, gutter, thumb: thumb * scale, travel: travel * scale, start: (travel * scale * timeline.scrollTop) / (timeline.scrollHeight - timeline.clientHeight), scrollTop: timeline.scrollTop };
				});
				expect(track.x, "native scrollbar must be inside the browser viewport").toBeLessThan(await window.evaluate(() => innerWidth));
				console.log("scrollbar track", turns, ratio, track);
				await window.mouse.move(track.x, track.top + track.start + track.thumb / 2);
				await window.mouse.down();
				const from = track.top + track.start + track.thumb / 2;
				const to = track.top + track.travel * ratio + track.thumb / 2;
				for (let step = 1; step <= 16; step++) {
					await window.mouse.move(track.x, from + ((to - from) * step) / 16);
					await window.waitForTimeout(30);
				}
				await window.waitForTimeout(200);
				await window.mouse.up();
				await window.waitForTimeout(900);
				const moved = await geometry(window, 100);
				console.log("scrollbar geometry", turns, ratio, moved);
				expect(Math.abs(moved.scrollTop - track.scrollTop), "native drag must actually move the viewport").toBeGreaterThan(30);
				if (ratio === 0) expect(moved.scrollTop, "dragging to the head must not scroll toward the tail").toBeLessThan(track.scrollTop);
				expect(moved.visible.length, JSON.stringify(moved)).toBeGreaterThan(0);
				const visibleTurn = Number(moved.visible[0]?.match(/(?:checkpoint-|answer-)(\d+)/)?.[1]);
				expect(Number.isFinite(visibleTurn), "drag must expose a known turn identity").toBe(true);
				if (ratio === 1) expect(visibleTurn).toBeGreaterThan(previousVisibleTurn);
				else expect(visibleTurn).toBeLessThan(previousVisibleTurn);
				previousVisibleTurn = visibleTurn;
				expect(moved.coveredPixels, JSON.stringify(moved)).toBeGreaterThan(moved.viewport * 0.5);
			}
		});
	});
