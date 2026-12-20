import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
const turns = 36;
const project = makeSeedProject("retry-history-" + turns);
const title = "Retry history " + turns;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
for (let i = 1; i <= turns; i++)
	entries.push(
		{ type: "message", id: "user-" + i, parentId: i === 1 ? "header" : "answer-" + (i - 1), timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(), message: { role: "user", content: [{ type: "text", text: "checkpoint-" + i + ": unique question" }] } },
		{ type: "message", id: "answer-" + i, parentId: "user-" + i, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "persisted variable height context\n".repeat(1 + (i % 3)) }], stopReason: "stop" } },
	);
test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true, standbyRuntimeEnabled: false } });
test("翻页失败保留正文，读者重试同一页后恢复浏览", async ({ app, window }) => {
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
	// 只令隔离测试窗口的下一次历史页读取失败；首次加载与重试仍走原 IPC 和磁盘。
	await app.evaluate(({ ipcMain }) => {
		const channel = "sessions:catalog-read-message-page";
		const handlers = Reflect.get(ipcMain, "_invokeHandlers") as Map<string, (...args: unknown[]) => unknown>;
		const read = handlers.get(channel);
		if (!read) throw new Error("History page handler missing");
		ipcMain.removeHandler(channel);
		ipcMain.handle(channel, (...args) => {
			ipcMain.removeHandler(channel);
			ipcMain.handle(channel, read);
			throw new Error("E2E_PAGE_UNAVAILABLE");
		});
	});
	const timeline = window.locator(".message-timeline");
	// 滚轮会让虚拟列表挂载更早的行；只能在错误出现后比较重试前后的边界。
	const firstCheckpoint = async () => Number((await timeline.locator("article.user-turn").first().textContent())?.match(/checkpoint-([0-9]+)/)?.[1]);
	await timeline.hover();
	await window.mouse.wheel(0, -8000);
	const alert = window.locator(".message-timeline-host").getByRole("alert");
	await expect(alert).toContainText("更早的历史加载失败");
	const oldest = await firstCheckpoint();
	expect(oldest).toBeGreaterThan(1);
	await expect(timeline).toContainText("checkpoint-" + oldest + ": unique question");
	await expect(alert).toBeInViewport();
	await alert.getByRole("button", { name: "重试", exact: true }).click();
	await expect.poll(firstCheckpoint).toBeLessThan(oldest);
	await expect(alert).toHaveCount(0);
});
