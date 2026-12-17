import { checkLocalSlider } from "./timeline-inputs";
import { readFileSync } from "node:fs";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
const file = process.env.PIDECK_DRAG_FILE;
if (file) {
	const project = makeSeedProject("drag-real");
	const entries = readFileSync(file, "utf8")
		.trim()
		.split(/\r?\n/)
		.map((line) => JSON.parse(line));
	const title = entries.find((e) => e.type === "session_info").name;
	const ids: string[] = entries.filter((e) => e.message?.role === "user").map((e) => e.id);
	entries[0].name = title;
	entries[0].cwd = project.path;
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });
	test("real session local scrolling in both directions", async ({ app, window }, info) => {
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
			.getByRole("button", { name: new RegExp(title) })
			.first()
			.click();
		const bar = window.locator(".turn-scrollbar");
		await expect(bar).toBeVisible({ timeout: 30000 });
		const timeline = window.locator(".message-timeline");
		await expect(bar).toHaveAttribute("data-count", String(ids.length));
		await expect.poll(() => timeline.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3);
		const ranks: Record<string, number> = {};
		let n = 0;
		for (const e of entries) {
			if (e.message?.role === "user") n++;
			ranks[e.id] = n;
		}
		await timeline.evaluate((el, ranks) => {
			const frames: number[][] = [];
			Object.assign(window, { framesLog: frames });

			function tick() {
				const v = el.getBoundingClientRect();
				const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]")).filter((node) => {
					const b = node.getBoundingClientRect();
					return b.height > 0 && b.bottom > v.top && b.top < v.bottom;
				});
				const visible = rows.map((row) => ranks[row.dataset.messageId?.split("-history-").at(-1) ?? ""]).filter(Boolean);
				frames.push([Math.round(performance.now()), el.querySelectorAll("[data-message-id]").length, el.scrollTop, rows.length, ...visible]);
				requestAnimationFrame(tick);
			}
			tick();
		}, ranks);
		const read = () => window.evaluate(() => (window as unknown as { framesLog: number[][] }).framesLog);
		const { measure, run } = await checkLocalSlider(window);
		for (const mode of ["wheel", "middle", "drag"])
			for (const dir of [-1, 1]) {
				const index = (await read()).length;
				await run(mode, dir, async () => {
					const frame = (await read()).at(-1)!;
					return dir < 0 ? frame[4] <= ids.length - 4 : frame.slice(4).includes(ids.length) && (await measure())[1] < 3;
				});
				const frames = (await read()).slice(index);
				const visible = frames.map((f) => f[4]).filter(Boolean);
				const reverse = visible.slice(1).filter((v, i) => (v - visible[i]) * dir < 0);
				if (reverse.length) console.log("reverse frames", JSON.stringify(frames.flatMap((f, i) => (i && (f[4] - frames[i - 1][4]) * dir < 0 ? frames.slice(Math.max(0, i - 2), i + 2) : []))));
				console.log("view", mode, dir, visible[0], visible.at(-1), "reverse", reverse, "mounted", Math.max(...frames.map((f) => f[1])));
				expect(frames.filter((f) => !f[3])).toHaveLength(0);
				expect(Math.max(...frames.map((f) => f[1]))).toBeLessThanOrEqual(512);
				expect(reverse).toEqual([]);
			}
		expect(errors).toEqual([]);
		await info.attach("frames", { body: JSON.stringify(await read()), contentType: "application/json" });
	});
}
