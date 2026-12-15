import { readFileSync } from "node:fs";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
const file = process.env.PIDECK_FULL_SCROLL_FILE;
if (file) {
	const project = makeSeedProject("drag-real");
	const entries = readFileSync(file, "utf8")
		.trim()
		.split(/\r?\n/)
		.map((line) => JSON.parse(line));
	const title = entries.filter((e) => e.type === "session_info").at(-1).name;
	const ids: string[] = entries.filter((e) => e.message?.role === "user").map((e) => e.id);
	entries[0].name = title;
	entries[0].cwd = project.path;
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });
	test("full session: both endpoints and frame intervals", async ({ app, window }, info) => {
		test.setTimeout(1200000);
		const errors: string[] = [];
		window.on("pageerror", (e) => errors.push(e.message));
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await app.evaluate(({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("selection-tool"));
			if (win?.isMaximized()) win.unmaximize();
			win?.setBounds({ width: 1850, height: 1180 });
		});
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		const expand = window.getByRole("button", { name: "展开全部项目", exact: true });
		if (await expand.isVisible()) await expand.click();
		await window
			.getByRole("button", { name: new RegExp(title) })
			.first()
			.click();
		const bar = window.locator(".turn-scrollbar");
		await expect(bar).toBeVisible({ timeout: 30000 });
		const timeline = window.locator(".message-timeline");
		await expect(bar).toHaveAttribute("data-count", String(ids.length));
		await expect(timeline.locator("[data-message-id]").first()).toBeAttached({ timeout: 30000 });
		// Read geometry only at the ends. Scanning every row in each frame changes the profile.
		const box = (await bar.boundingBox())!;
		const x = box.x + box.width / 2,
			y = box.y + box.height / 2;
		const thumb = Math.min(112, Math.max(44, box.height * 0.13));
		const modes = (process.env.PIDECK_SCROLL_MODES ?? "drag,middle,wheel,rail,page,home,arrow").split(",");
		await window.evaluate(() => {
			const samples: number[] = [];
			Object.assign(window, { scrollSamples: samples });
			function sample(t: number) {
				samples.push(t);
				requestAnimationFrame(sample);
			}
			requestAnimationFrame(sample);
		});
		const endpoint = (dir: number) =>
			timeline.evaluate(
				(el, { dir, id }) => {
					const gap = dir < 0 ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop;
					if (gap > 2) return false;
					return !!el.querySelector('article.user-turn[data-message-id$="-history-' + CSS.escape(id) + '"]');
				},
				{ dir, id: dir < 0 ? ids[0] : ids.at(-1)! },
			);
		await expect.poll(() => endpoint(1), { timeout: 30000 }).toBe(true);
		for (const mode of modes)
			for (const dir of [-1, 1]) {
				await window.evaluate(() => ((window as unknown as { scrollSamples: number[] }).scrollSamples.length = 0));
				const dragging = mode === "drag" || mode === "middle";
				const button = mode === "drag" ? "left" : "middle";
				if (mode === "drag") {
					await window.mouse.move(x, box.y + thumb / 2 + ((box.height - thumb) * Number(await bar.inputValue())) / 10000);
					await window.mouse.down();
					await window.mouse.move(x, box.y + (dir < 0 ? 1 : box.height - 1), { steps: 40 });
				} else if (mode === "middle") {
					await window.mouse.move(x - 130, y);
					await window.mouse.down({ button });
					await window.mouse.move(x - 130, y + dir * 260, { steps: 6 });
					await expect(bar).toHaveAttribute("data-moving", "middle");
				} else if (mode === "wheel" || mode === "rail") await window.mouse.move(mode === "rail" ? x : x - 130, y);
				else await bar.focus();
				try {
					await expect
						.poll(
							async () => {
								if (mode === "wheel" || mode === "rail") await window.mouse.wheel(0, dir * 520);
								else if (!dragging) {
									const key = mode === "page" ? (dir > 0 ? "PageDown" : "PageUp") : mode === "home" ? (dir > 0 ? "End" : "Home") : dir > 0 ? "ArrowDown" : "ArrowUp";
									for (let i = 0; i < (mode === "arrow" ? 8 : 1); i++) await window.keyboard.press(key);
								}
								return endpoint(dir);
							},
							{ timeout: 240000, intervals: [dragging ? 180 : mode === "arrow" ? 10 : 45] },
						)
						.toBe(true);
				} finally {
					if (dragging) await window.mouse.up({ button });
				}
				await window.waitForTimeout(350);
				expect(await endpoint(dir)).toBe(true);
				const samples = await window.evaluate(() => (window as unknown as { scrollSamples: number[] }).scrollSamples);
				const gaps = samples
					.slice(1)
					.map((v, i) => v - samples[i])
					.sort((a, b) => a - b);
				console.log("FRAMES", mode, dir, JSON.stringify({ n: gaps.length, p95: Math.round(gaps[Math.floor(gaps.length * 0.95)]), slow: gaps.filter((x) => x > 50).length, max: Math.round(gaps.at(-1) ?? 0) }));
				expect(gaps.length).toBeGreaterThan(0);
			}
		expect(errors).toEqual([]);
	});
}
