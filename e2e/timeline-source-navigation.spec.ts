import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Navigation source");
const title = "Navigation fixture";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
let parentId = "header";
function addMessage(id: string, message: object) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
	parentId = id;
}
for (let i = 1; i <= 90; i++) {
	addMessage("q" + i, { role: "user", content: [{ type: "text", text: "question-" + i + "!" }] });
	if (i === 88)
		for (let j = 0; j < 76; j++) {
			const call = { type: "toolCall", id: "call" + j, name: "read", arguments: { path: "sample-" + j + ".txt" } };
			addMessage("req" + j, { role: "assistant", content: [call], stopReason: "toolUse" });
			addMessage("out" + j, { role: "toolResult", toolCallId: call.id, toolName: "read", content: [{ type: "text", text: "detail-" + j }], isError: false });
		}
	addMessage("a" + i, { role: "assistant", content: [{ type: "text", text: "answer-" + i + "!" }], stopReason: "stop" });
}
test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false, expandLatestProcessGroup: false } });
test("source rows survive successive jumps, tool reveal and explicit return", async ({ window }, info) => {
	test.setTimeout(120000);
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
	const rail = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	const check = async (selector: string, label: string) => {
		const target = timeline.locator(selector).filter({ hasText: label });
		await expect(target).toBeInViewport({ timeout: 12000 });
		const sample = () =>
			target.evaluate((el) => {
				const r = el.getBoundingClientRect(),
					v = el.closest("[data-flat-timeline-viewport]")!.getBoundingClientRect();
				const x = r.left + r.width * 0.3,
					top = Math.max(0, v.top),
					bottom = Math.min(innerHeight, v.bottom);
				return { y: r.top - top, visible: r.bottom > top && r.top < bottom, hit: el.contains(document.elementFromPoint(x, (Math.max(top, r.top) + Math.min(bottom, r.bottom)) / 2)), id: el.closest("[data-timeline-row-id]")?.getAttribute("data-timeline-row-id") };
			});
		await expect.poll(async () => (await sample()).hit).toBe(true);
		const before = await sample();
		await window.waitForTimeout(400);
		const after = await sample();
		console.log(label, before, after);
		expect(after.visible && after.hit).toBe(true);
		expect(after.id).toBeTruthy();
		expect(after.id).toBe(before.id);
		expect(Math.abs(after.y - before.y)).toBeLessThan(2);
		await timeline.screenshot({ path: info.outputPath(label + ".png") });
	};
	await expect(timeline).toContainText("answer-90!", { timeout: 20000 });
	await expect(window.locator(".turn-scrollbar")).toHaveAttribute("data-count", "90");
	for (const n of [17, 42, 11]) {
		await rail.first().click();
		const panel = window.locator(".session-outline-panel");
		await panel.locator("input").fill("question-" + n + "!");
		await panel
			.getByRole("button", { name: new RegExp("question-" + n + "!") })
			.first()
			.click();
		await check("article.user-turn", "question-" + n + "!");
	}
	await window.locator("[data-scroll-to-bottom]").click({ timeout: 8000 });
	await check("[data-final-answer]", "answer-90!");
	await window.evaluate(() => window.dispatchEvent(new CustomEvent("pideck:reveal-timeline-entry", { detail: { entryId: "out62" } })));
	const tool = timeline.locator('[data-timeline-row-id="tool:out62"]');
	await expect(tool).toBeInViewport({ timeout: 12000 });
	await expect(tool).toContainText("sample-62.txt");
	await check('[data-timeline-row-id="tool:out62"]', "sample-62.txt");
});

for (const order of [["jump", "tail"], ["tail", "jump"], ["wheel"]] as const) {
	test("pending outline read yields to " + order.join("-"), async ({ app, window }) => {
		test.setTimeout(120000);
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
		const rail = window.locator('.outline-hover [data-slot="preview-rail-item"]');

		const jump = async (n: number) => {
			await rail.first().click();
			const panel = window.locator(".session-outline-panel");
			await panel.locator("input").fill("question-" + n + "!");
			await panel
				.getByRole("button", { name: new RegExp("question-" + n + "!") })
				.first()
				.click();
		};
		await expect(timeline).toContainText("answer-90!", { timeout: 20000 });
		await jump(17);
		await expect(timeline.locator("article.user-turn").filter({ hasText: "question-17!" })).toBeInViewport();
		await window.waitForTimeout(500);
		await app.evaluate(({ ipcMain, app }) => {
			if (!app.getPath("userData").includes("pideck-mockpi-")) throw Error("expected an isolated instance");
			const handlers = (ipcMain as any)._invokeHandlers;
			const key = "sessions:catalog-read-message-page",
				read = handlers.get(key);
			const holds = ((globalThis as any).heldNavigation = new Map());
			handlers.set(key, async (e: unknown, ...args: any[]) => {
				const page = await read(e, ...args);
				const target = args[3]?.beforeEntryId === "q65" ? "jump" : args[1] == null && !args[3]?.beforeEntryId && !args[3]?.afterEntryId ? "tail" : null;
				if (target && !holds.has(target)) await new Promise<void>((resolve) => holds.set(target, resolve));
				return page;
			});
		});
		const pending = (id: string) => app.evaluate((_, id) => (globalThis as any).heldNavigation.has(id), id);
		const release = (id: string) => app.evaluate((_, id) => (globalThis as any).heldNavigation.get(id)(), id);
		await jump(65);
		await expect.poll(() => pending("jump")).toBeTruthy();
		if (order[0] === "wheel") {
			await timeline.hover({ position: { x: 12, y: 120 } });
			// Playwright may resolve wheel() before Chromium delivers the event.
			await timeline.evaluate((el) =>
				el.addEventListener(
					"wheel",
					() => {
						el.setAttribute("data-wheel-received", "yes");
					},
					{ once: true },
				),
			);
			await window.mouse.wheel(0, 120);
			await expect(timeline).toHaveAttribute("data-wheel-received", "yes");
			await release("jump");
			await window.waitForTimeout(800);
			await expect(timeline).not.toContainText("question-65!");
			await expect(timeline.locator("[data-timeline-row-id]").first()).toBeAttached();
		} else {
			await window.locator("[data-scroll-to-bottom]").click({ timeout: 4000 });
			await expect.poll(() => pending("tail")).toBeTruthy();
			for (const id of order) {
				await release(id);
				await window.waitForTimeout(300);
			}
			const answer = timeline.locator("[data-final-answer]").filter({ hasText: "answer-90!" });
			await expect(answer).toBeInViewport({ timeout: 7000 });
			await window.waitForTimeout(600);
			await expect(answer).toBeInViewport();
			await expect(window.getByTestId("timeline-load-newer")).toHaveCount(0);
		}
		await expect(window.locator('[role="alert"]')).toHaveCount(0);
	});
}
