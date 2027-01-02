import { appendFileSync, writeFileSync } from "node:fs";
let seedPath: string;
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

test.use({
	seedProjects: [project],
	seedSessionFiles: [
		{
			projectPath: project.path,
			entries,
			writeSeed(path) {
				seedPath = path;
				writeFileSync(path, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
			},
		},
	],
	seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true },
	e2eWindowMode: "visible",
});

for (const mode of ["single", "middle", "tick"] as const)
	for (const delayed of [true, false])
		test(mode + " runtime page and append " + delayed, async ({ app, window: w }) => {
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
			await app.evaluate(
				({ BrowserWindow, ipcMain }, { sessionId, mode }) => {
					const wc = BrowserWindow.getAllWindows().find((win) => !win.webContents.getURL().includes("selection-tool"))!.webContents;
					const g = globalThis as any;
					const row = (i: number) => ({ role: i % 2 ? "assistant" : "user", id: "row" + i, agentId: "timeline-agent", timestamp: 1700000000000 + i, text: "row" + i + "!" + (i % 2 ? "\n" + "line\n".repeat(28) : ""), meta: { entryId: "x" + i }, ...(i % 2 ? { stopReason: "stop" } : {}) });
					g.flushPage = (append: boolean | "first") =>
						wc.send("sessions:runtime-event", {
							sessionId,
							agentId: "timeline-agent",
							runtimeGeneration: 42,
							sourceChannel: "agents:message",
							payload: {
								agentId: "timeline-agent",
								messages: Array.from({ length: append === "first" ? 5 : append && mode !== "single" ? 7 : append ? 5 : 4 }, (_, i) => row(i + 10)),
								totalLength: append === "first" ? 15 : append && mode !== "single" ? 17 : append ? 15 : 14,
								windowStart: 10,
								windowStartFilePos: 10,
								fileVersion: append === "first" ? "2:750" : append ? "3:1100" : "1:500",
							},
						});
					g.calls = 0;
					const handlers = (ipcMain as any)._invokeHandlers;
					const ch = "sessions:catalog-read-message-page",
						orig = handlers.get(ch);
					handlers.set(ch, (e: any, ...args: any[]) => {
						// Automatic initial fill must use the same synthetic generation as the jump.
						if (mode === "tick" && args[0] === sessionId && args[3]?.beforeEntryId === "x10") return Promise.resolve({ messages: [row(6), row(7)], total: 14, nextBefore: null, indexVersion: "1:500" });
						if (args[0] !== sessionId || args[3]?.beforeEntryId !== (mode === "tick" ? "prewarm-u4" : "x10")) return orig(e, ...args);
						g.calls++;
						return new Promise((res) => (g.deliver = () => res({ messages: mode === "tick" ? [{ ...row(8), meta: { entryId: "prewarm-u4" } }, row(9)] : [row(8), row(9)], total: 14, nextBefore: null, indexVersion: mode === "single" ? "1:500" : "2:750" })));
					});
					g.flushPage(false);
				},
				{ sessionId, mode },
			);
			await expect(view).toContainText("row13!", { timeout: 6000 });
			if (mode === "tick") {
				await w.waitForTimeout(450);
				await app.evaluate(() => {
					(globalThis as any).flushPage("first");
				});
				await w.waitForTimeout(350);
			}
			if (mode === "tick") await w.locator('[data-slot="preview-rail-item"][aria-label="history-question-4"]').click({ timeout: 5000 });
			else {
				await view.hover({ position: { x: 12, y: 93 } });
				await w.mouse.wheel(0, -9000);
			}
			await expect.poll(() => app.evaluate(() => (globalThis as any).calls)).toBe(1);
			if (mode === "middle") {
				await app.evaluate(() => {
					(globalThis as any).flushPage("first");
				});
				await w.waitForTimeout(300);
			}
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
			if (mode !== "tick") {
				await view.hover({ position: { x: 12, y: 93 } });
				await w.mouse.wheel(0, -9000);
			}
			await expect(view.locator("article.user-turn", { hasText: "row8!" })).toBeInViewport({ timeout: 3000 });
			const y = await view.locator("article.user-turn", { hasText: "row8!" }).evaluate((el) => el.getBoundingClientRect().top);
			await w.waitForTimeout(550);
			expect(Math.abs((await view.locator("article.user-turn", { hasText: "row8!" }).evaluate((el) => el.getBoundingClientRect().top)) - y)).toBeLessThan(2);
			await expect(view.locator("article.user-turn", { hasText: "row8!" })).toBeInViewport();
			await w.locator("[data-scroll-to-bottom]").click({ timeout: 4000 });
			await expect(view.locator("article.user-turn", { hasText: mode !== "single" ? "row16!" : "row14!" })).toBeInViewport();
			expect(await app.evaluate(() => (globalThis as any).calls)).toBe(1);
		});

test("lost live entry recovers from the active file through catalog IPC", async ({ app, window: w }) => {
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
	await app.evaluate(
		({ BrowserWindow, ipcMain }, { sessionId }) => {
			const wc = BrowserWindow.getAllWindows().find((win) => !win.webContents.getURL().includes("selection-tool"))!.webContents;
			const g = globalThis as any;
			const row = (i: number) => ({ role: i % 2 ? "assistant" : "user", id: "row" + i, agentId: "timeline-agent", timestamp: 1700000000000 + i, text: "row" + i + "!" + (i % 2 ? "\n" + "line\n".repeat(28) : ""), meta: { entryId: "x" + i }, ...(i % 2 ? { stopReason: "stop" } : {}) });
			g.emitOldBranch = () => wc.send("sessions:runtime-event", { sessionId, agentId: "timeline-agent", runtimeGeneration: 42, sourceChannel: "agents:message", payload: { agentId: "timeline-agent", messages: [10, 11, 12, 13].map(row), totalLength: 14, windowStart: 10, windowStartFilePos: 10, fileVersion: "1:500" } });
			g.advanceBranch = (fileVersion: string) => {
				g.latestStamp = fileVersion;
				wc.send("sessions:runtime-event", {
					sessionId,
					agentId: "timeline-agent",
					runtimeGeneration: 42,
					sourceChannel: "agents:message",
					payload: {
						agentId: "timeline-agent",
						messages: [
							{ ...row(36), text: "verified-latest-user", meta: { entryId: "new-u" } },
							{ ...row(37), text: "verified-latest-answer", meta: { entryId: "new-a" } },
						],
						totalLength: 26,
						windowStart: 24,
						windowStartFilePos: 24,
						fileVersion,
					},
				});
			};
			g.branchReads = [];
			const handlers = (ipcMain as any)._invokeHandlers,
				ch = "sessions:catalog-read-message-page",
				orig = handlers.get(ch);
			handlers.set(ch, async (e: any, ...args: any[]) => {
				const result = await orig(e, ...args);
				if (args[0] === sessionId && g.latestStamp && result?.messages?.at(-1)?.meta?.entryId === "new-a") {
					g.advanceBranch(g.latestStamp);
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
				if (args[0] === sessionId) g.branchReads.push([args[3]?.beforeEntryId ?? null, args[1] ?? null, result?.anchorLost ?? false, result?.messages?.length, result?.messages?.at(-1)?.meta?.entryId]);
				return result;
			});
			g.emitOldBranch();
		},
		{ sessionId },
	);
	const trace = () => app.evaluate(() => (globalThis as any).branchReads);
	await w.waitForTimeout(550);
	await view.hover({ position: { x: 16, y: 93 } });
	await w.mouse.wheel(0, -8500);
	await expect.poll(async () => (await trace()).some((r: any) => r[0] === "x10" && r[2]), { timeout: 6000 }).toBe(true);
	await expect.poll(async () => (await trace()).some((r: any) => r[0] == null && r[1] == null && r[3] > 0), { timeout: 6000 }).toBe(true);
	await expect(view).not.toContainText("row13!");
	await view.hover({ position: { x: 16, y: 93 } });
	await w.mouse.wheel(0, 18000);
	await w.waitForTimeout(1050);
	const tail = view.getByText("history-answer-12", { exact: false }).last();
	await expect(tail).toBeInViewport({ timeout: 6000 });
	await app.evaluate(() => {
		(globalThis as any).emitOldBranch();
	});
	await w.waitForTimeout(1800);
	await expect(tail).toBeInViewport();
	await expect(view).not.toContainText("row13!");
	// The runtime skipped the recovery version and no longer contains the recovered tail.
	const next = ["user", "assistant"].map((role, i) => ({
		type: "message",
		id: i ? "new-a" : "new-u",
		parentId: i ? "new-u" : "prewarm-a12",
		timestamp: new Date().toISOString(),
		message: { role, content: [{ type: "text", text: i ? "verified-latest-answer" : "verified-latest-user" }], ...(i ? { stopReason: "stop" } : {}) },
	}));
	appendFileSync(seedPath, next.map((e) => JSON.stringify(e)).join("\n") + "\n");
	// Ask the same catalog reader for the opaque version used by the runtime.
	const stamp = await w.evaluate(async (id) => (await window.piDesktop.sessions.readRecordMessagePage(id, undefined, 3)).indexVersion, sessionId!);
	expect(stamp).toBeTruthy();
	const reads = (await trace()).length;
	await app.evaluate((_, stamp) => (globalThis as any).advanceBranch(stamp), stamp!);
	await expect(w.locator("[data-scroll-to-bottom]")).toBeVisible({ timeout: 4000 });
	await expect(tail).toBeInViewport();
	await w.locator("[data-scroll-to-bottom]").click();
	await expect.poll(async () => (await trace()).slice(reads).some((r: any) => r[0] == null && r[1] == null && r[4] === "new-a")).toBe(true);
	const answer = view.getByText("verified-latest-answer", { exact: false }).last();
	await expect(answer).toBeInViewport({ timeout: 5000 });
	await app.evaluate(() => {
		(globalThis as any).emitOldBranch();
	});
	await w.waitForTimeout(1800);
	await expect(answer).toBeInViewport();
	await expect(view).not.toContainText("row13!");
});
