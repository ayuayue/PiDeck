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
test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true, expandInterimDuringStream: true, standbyRuntimeEnabled: false } });
test.beforeEach(async ({ window }) => {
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
});

test("翻页失败保留正文，读者重试同一页后恢复浏览", async ({ app, window }) => {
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
	const alert = window.locator("[data-stored-history-pilot]").getByRole("alert");
	await expect(alert).toContainText("更早的历史加载失败");
	const oldest = await firstCheckpoint();
	expect(oldest).toBeGreaterThan(1);
	await expect(timeline).toContainText("checkpoint-" + oldest + ": unique question");
	await expect(alert).toBeInViewport();
	await alert.getByRole("button", { name: "重试", exact: true }).click();
	await expect(alert).toHaveCount(0);
	// Retry must preserve the reading point. Newly available rows may be outside the mounted slice.
	await expect(timeline).toContainText("checkpoint-" + oldest + ": unique question");
	await timeline.hover();
	await window.mouse.wheel(0, -600);
	await expect.poll(firstCheckpoint).toBeLessThan(oldest);
});

for (const mode of ["滚轮", "刻度跳转"])
	test("连续调用工具时仍能用" + mode + "回到第一条", async ({ app, window }) => {
		test.setTimeout(100_000);
		const timeline = window.locator(".message-timeline");
		await window.locator(".composer .rich-input").fill("SLOW TOOLMANY 260 reading");
		await window.getByRole("button", { name: "发送", exact: true }).click();
		await expect(
			timeline
				.getByRole("button", { name: /^执行 echo step-[0-9]+$/ })
				.and(timeline.locator('button[data-runtime-tool][title^="bash"]'))
				.first(),
		).toBeAttached({ timeout: 20_000 });
		// 延迟的是隔离窗口的真实读页结果。让每次读取都跨过一次工具更新，不能靠停止执行才通过。
		await app.evaluate(({ ipcMain }) => {
			const channel = "sessions:catalog-read-message-page";
			const handlers = Reflect.get(ipcMain, "_invokeHandlers") as Map<string, (...args: unknown[]) => unknown>;
			const read = handlers.get(channel);
			if (!read) throw Error("History page handler missing");
			ipcMain.removeHandler(channel);
			ipcMain.handle(channel, async (...args) => {
				const page = await read(...args);
				await new Promise((resolve) => setTimeout(resolve, 420));
				return page;
			});
		});
		const first = timeline.locator("article.user-turn").filter({ hasText: "checkpoint-1: unique question" });
		if (mode === "滚轮") {
			const box = (await timeline.boundingBox())!;
			await window.mouse.move(box.x + 55, box.y + box.height / 2);
			await expect
				.poll(
					async () => {
						if ((await first.count()) && (await timeline.evaluate((el) => el.scrollTop < 2))) return true;
						await window.mouse.wheel(0, -530);
						return false;
					},
					{ timeout: 34000, intervals: [110] },
				)
				.toBe(true);
		} else {
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const input = window.locator(".session-outline-panel input");
			await input.fill("1");
			await input.press("Enter");
		}
		await expect(first).toBeInViewport({ timeout: 10_000 });
		await expect(timeline).toContainText("answer-1");
		await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "停止");
		// 停止时宿主重发的尾部窗口会向前多覆盖一轮，不能把正在看的首条裁掉。
		const y = () => first.evaluate((el) => el.getBoundingClientRect().top);
		expect(await timeline.evaluate((el) => el.scrollTop)).toBeLessThan(2);
		const top = await y();
		const send = window.locator(".composer-send-primary");
		await send.click();
		await expect(send).toHaveAttribute("aria-label", "发送", { timeout: 15000 });
		await expect(first).toBeInViewport();
		expect(Math.abs((await y()) - top)).toBeLessThan(1);
		await expect(window.locator("[data-stored-history-pilot]").getByRole("alert")).toHaveCount(0);
	});
