import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("prewarm-history");
const title = "Prewarm history";
const entries: unknown[] = [{ type: "session", version: 3, id: "prewarm-header", parentId: null, name: title, cwd: project.path, timestamp: new Date(Date.now() - 60_000).toISOString() }];
for (let index = 1; index <= 12; index += 1) {
	entries.push(
		{ type: "message", id: `prewarm-u${index}`, parentId: index === 1 ? "prewarm-header" : `prewarm-a${index - 1}`, timestamp: new Date(Date.now() - 55_000 + index * 1_000).toISOString(), message: { role: "user", content: [{ type: "text", text: `history-question-${index}` }] } },
		{ type: "message", id: `prewarm-a${index}`, parentId: `prewarm-u${index}`, timestamp: new Date(Date.now() - 54_500 + index * 1_000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: `history-answer-${index}\n${"persisted context line\n".repeat(8)}` }], stopReason: "stop" } },
	);
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true }, e2eWindowMode: "visible" });

for (const delayed of [true, false])
	test("runtime page and append " + delayed, async ({ app, window: w }) => {
		test.setTimeout(60000);
		await expect(w.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await w.getByRole("tab", { name: "项目", exact: true }).click();
		await w
			.getByRole("button", { name: new RegExp(project.name) })
			.first()
			.press("Enter");
		await w
			.getByRole("button", { name: new RegExp(title) })
			.first()
			.click();
		await expect(w.locator(".message-timeline")).toContainText("history-answer-12", { timeout: 20_000 });
		await w.waitForTimeout(350); // 初次读盘的合法入场动画完成后才观测预热。
		const sessionId = await w.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
		expect(sessionId).toBeTruthy();
		const view = w.locator(".message-timeline").first();
		await app.evaluate(({ BrowserWindow, ipcMain }, sessionId) => {
			const wc = BrowserWindow.getAllWindows().find((win) => !win.webContents.getURL().includes("selection-tool"))!.webContents;
			const g = globalThis as any;
			const row = (i: number) => ({ role: i % 2 ? "assistant" : "user", id: "row" + i, agentId: "timeline-agent", timestamp: 1700000000000 + i, text: "row" + i + "!" + (i % 2 ? "\n" + "line\n".repeat(28) : ""), meta: { entryId: "x" + i }, ...(i % 2 ? { stopReason: "stop" } : {}) });
			g.flushPage = (append: boolean) =>
				wc.send("sessions:runtime-event", {
					sessionId,
					agentId: "timeline-agent",
					runtimeGeneration: 42,
					sourceChannel: "agents:message",
					payload: { agentId: "timeline-agent", messages: Array.from({ length: append ? 5 : 4 }, (_, i) => row(i + 10)), totalLength: append ? 15 : 14, windowStart: 10, windowStartFilePos: 10, fileVersion: append ? "3:1100" : "1:500" },
				});
			g.calls = 0;
			const handlers = (ipcMain as any)._invokeHandlers;
			const ch = "sessions:catalog-read-message-page",
				orig = handlers.get(ch);
			handlers.set(ch, (e: any, ...args: any[]) => {
				if (args[0] !== sessionId || args[3]?.beforeEntryId !== "x10") return orig(e, ...args);
				g.calls++;
				return new Promise((res) => (g.deliver = () => res({ messages: [row(8), row(9)], total: 14, nextBefore: null, indexVersion: "1:500" })));
			});
			g.flushPage(false);
		}, sessionId);
		await expect(view).toContainText("row13!", { timeout: 6000 });
		await view.hover({ position: { x: 12, y: 93 } });
		await w.mouse.wheel(0, -9000);
		await expect.poll(() => app.evaluate(() => (globalThis as any).calls)).toBe(1);
		const send = () =>
			app.evaluate(() => {
				(globalThis as any).flushPage(true);
			});
		const release = () =>
			app.evaluate(() => {
				(globalThis as any).deliver();
			});
		if (delayed) {
			await send();
			await w.waitForTimeout(300);
		}
		await release();
		if (!delayed) {
			await w.waitForTimeout(300);
			await send();
		}
		await w.waitForTimeout(650);
		await expect(w.getByText("会话在翻页期间有新内容，再点一次即可")).toHaveCount(0);
		await view.hover({ position: { x: 12, y: 93 } });
		await w.mouse.wheel(0, -9000);
		await expect(view.locator("article.user-turn", { hasText: "row8!" })).toBeInViewport({ timeout: 3000 });
		const y = await view.locator("article.user-turn", { hasText: "row8!" }).evaluate((el) => el.getBoundingClientRect().top);
		await w.waitForTimeout(550);
		expect(Math.abs((await view.locator("article.user-turn", { hasText: "row8!" }).evaluate((el) => el.getBoundingClientRect().top)) - y)).toBeLessThan(2);
		await expect(view.locator("article.user-turn", { hasText: "row8!" })).toBeInViewport();
		await w.locator("[data-scroll-to-bottom]").click({ timeout: 4000 });
		await expect(view.locator("article.user-turn", { hasText: "row14!" })).toBeInViewport();
		expect(await app.evaluate(() => (globalThis as any).calls)).toBe(1);
	});
