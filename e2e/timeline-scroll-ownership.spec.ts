import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Scroll ownership");
const title = "One row per page";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
let parentId = "header";
function addMessage(id: string, message: object) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
	parentId = id;
}

for (let turn = 1; turn <= 34; turn += 1) {
	addMessage(`earlier-question-${turn}`, { role: "user", content: [{ type: "text", text: `Earlier question ${turn}` }] });
	addMessage(`earlier-answer-${turn}`, { role: "assistant", content: [{ type: "text", text: `Earlier answer ${turn}` }], stopReason: "stop" });
}
test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false, expandLatestProcessGroup: false } });
test("nested wheel while streaming", async ({ window: w }) => {
	await expect(w.locator("#boot-overlay")).toHaveCount(0, { timeout: 30000 });
	await w.getByRole("button", { name: "新建会话", exact: true }).first().click();
	const box = w.locator(".composer .rich-input").first();
	await box.fill("LONG SLOWDRIP");
	await box.press("Enter");
	const view = w.locator("[data-flat-timeline-viewport]:visible").first();
	await expect.poll(() => view.evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 20000 }).toBeGreaterThan(230);
	const snapshot = () => view.evaluate((el) => [el.scrollTop, el.scrollHeight - el.clientHeight - el.scrollTop, el.dataset.timelineFollowing, el.querySelector("pre")?.scrollTop]);
	// Keep a native inner scroller under the pointer as the real stream grows.
	await view.evaluate((el) => {
		const p = document.createElement("pre");
		p.textContent = "result line\n".repeat(100);
		p.style.cssText = "position:absolute;bottom:10px;left:40px;z-index:99999;overflow:auto;width:270px;height:120px;overscroll-behavior:auto";
		el.append(p);
		p.scrollTop = 200;
	});
	const point = async () => {
		const r = await view.evaluate((el) => {
			const p = el.querySelector("pre")!;
			p.style.bottom = "auto";
			p.style.top = el.scrollTop + 180 + "px";
			const b = p.getBoundingClientRect();
			const x = b.x + 45,
				y = b.y + 55;
			return { x, y, hit: document.elementFromPoint(x, y) === p };
		});
		expect(r.hit).toBe(true);
		await w.mouse.move(r.x, r.y);
	};
	await point();
	await w.waitForTimeout(120);
	const start = await snapshot();
	await w.mouse.wheel(0, -48);
	await w.waitForTimeout(250);
	const moved = await snapshot();
	await w.waitForTimeout(1450);
	const more = await snapshot();
	console.log("INNER", start, moved, more);
	expect(start[3]).toBe(200);
	expect(start[2]).toBe("true");
	expect(Number(moved[3])).toBeLessThan(200);
	expect(moved[2]).toBe("true");
	expect(Math.abs(Number(more[1]))).toBeLessThan(1);
	const panel = view.locator("pre");
	await panel.evaluate((p) => {
		p.scrollTop = 0;
		p.style.overscrollBehavior = "contain";
	});
	await point();
	await w.mouse.wheel(0, -66);
	await w.waitForTimeout(160);
	expect((await snapshot())[2]).toBe("true");
	await panel.evaluate((p) => {
		p.style.overscrollBehavior = "auto";
		p.addEventListener("wheel", (e) => e.preventDefault(), { once: true, passive: false });
	});
	await point();
	await w.mouse.wheel(0, -66);
	await w.waitForTimeout(180);
	expect((await snapshot())[2]).toBe("true");
	await point();
	await w.mouse.wheel(0, -68);
	await w.waitForTimeout(250);
	expect((await snapshot())[2]).toBeUndefined();
});
for (const action of ["Home", "rail", "drag", "body", "middle"])
	test("underfill " + action, async ({ window, app }) => {
		await app.evaluate(({ ipcMain, app }) => {
			if (!app.getPath("userData").includes("pideck-mockpi-")) throw Error("not isolated");
			// Limit responses, not the viewport. Delay the next page to observe duplicate requests.
			const c = "sessions:catalog-read-message-page",
				h = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<{ messages: { meta?: { entryId?: string } }[] }>> })._invokeHandlers.get(c),
				rows: number[] = ((globalThis as typeof globalThis & { reads: number[]; hold?: boolean }).reads = []);
			ipcMain.removeHandler(c);
			ipcMain.handle(c, async (e, ...args) => {
				if (!h) throw Error("Missing page handler");
				const page = await h(e, ...args);
				rows.push(page.messages.length);
				if ((globalThis as typeof globalThis & { reads: number[]; hold?: boolean }).hold) await new Promise((r) => setTimeout(r, 700));
				const m = page.messages.slice(-1);
				return { ...page, messages: m, nextBefore: Math.max(1, page.messages.length - 1), nextBeforeEntryId: m[0]?.meta?.entryId };
			});
		});
		test.setTimeout(120_000);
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
		const timeline = window.locator("[data-flat-timeline-viewport]");
		await window.waitForTimeout(2500);
		const bar = window.locator(".turn-scrollbar");
		const stats = async () => [await app.evaluate(() => (globalThis as typeof globalThis & { reads: number[]; hold?: boolean }).reads.length), await timeline.evaluate((el) => [el.clientHeight, el.scrollHeight, el.scrollTop]), await bar.isVisible()];
		console.log("INITIAL", await stats());
		await expect(bar).toBeVisible();
		const readCount = () => app.evaluate(() => (globalThis as typeof globalThis & { reads: number[]; hold?: boolean }).reads.length);
		const count = await readCount();
		expect(await timeline.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
		await app.evaluate(() => {
			(globalThis as typeof globalThis & { reads: number[]; hold?: boolean }).hold = true;
		});
		await bar.press("End");
		await window.waitForTimeout(150);
		expect(await readCount()).toBe(count);
		if (action === "Home") {
			await bar.press("Home");
			await bar.press("ArrowUp");
		} else if (action === "rail" || action === "body") {
			await (action === "rail" ? bar : timeline).hover();
			await window.mouse.wheel(0, -110);
		} else if (action === "drag") {
			const r = (await bar.boundingBox())!;
			await window.mouse.move(r.x + r.width / 2, r.y + r.height - 34);
			await window.mouse.down();
			await window.mouse.move(r.x + r.width / 2, r.y + 155, { steps: 5 });
			await window.mouse.up();
		} else {
			const r = (await timeline.boundingBox())!;
			await window.mouse.move(r.x + 8, r.y + 370);
			await window.mouse.down({ button: "middle" });
			await window.mouse.move(r.x + 8, r.y + 180);
			await window.waitForTimeout(145);
			await window.mouse.up({ button: "middle" });
		}
		await window.waitForTimeout(220);
		console.log(action, count, await stats());
		expect(await readCount()).toBe(count + 1);
		await expect.poll(() => timeline.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
	});
