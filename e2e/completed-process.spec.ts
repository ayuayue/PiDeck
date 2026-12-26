import { test, expect } from "./mock-pi-fixture";
test.use({ mockSessionInProject: true, seedSettings: { showThinking: true, expandLatestProcessGroup: true, expandInterimDuringStream: true } });

for (const flat of [true, false]) {
	test.describe(flat ? "默认单视口" : "嵌套兼容视口", () => {
		const executionSelector = flat ? "[data-stored-execution]" : ".execution-summary-toggle";
		const groupSelector = flat ? '[data-stored-timeline-row="group"]' : "[data-process-group-head]";
		const answerSelector = flat ? `[data-timeline-row-id^='["answer",']` : "[data-final-answer]";
		test.beforeEach(async ({ window }) => {
			if (flat) return;
			const url = new URL(window.url());
			url.searchParams.set("storedHistoryPilot", "0");
			await window.goto(url.href);
		});

		test("上滚阅读时本轮全部执行组仍在最终正文完成时收起，之后可手动打开", async ({ app, window }) => {
			// 模拟历史索引稍后才返回：不能依赖更换行编号或卸载整行来收起。
			await app.evaluate(({ BrowserWindow }) => {
				const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("selection-tool"))!;
				const held: Array<() => void> = [];
				Reflect.set(win, "releaseHistory", () => {
					win.webContents.send = original;
					for (const send of held) send();
					return held.length;
				});
				const original = win.webContents.send.bind(win.webContents);
				win.webContents.send = (channel: string, ...args: unknown[]) => {
					const event = args[0] as { sourceChannel?: string; payload?: { messages?: Array<{ id: string; role: string; text: string; stopReason?: string }> } };
					if (channel === "sessions:runtime-event" && event?.payload?.messages?.some((m) => m.role === "assistant" && m.id?.includes("-history-"))) {
						held.push(() => original(channel, ...args));
						return;
					}
					original(channel, ...args);
				};
			});
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
			const timeline = window.locator(".message-timeline");
			const process = timeline.locator(executionSelector).last();
			const composer = window.locator(".composer .rich-input");
			const send = window.locator(".composer-send-primary");
			await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 20000 });
			await composer.fill("PROCESS 4 SLOW LONG");
			await send.click();
			await expect(process).toHaveAttribute("aria-expanded", "true", { timeout: 15000 });
			await expect(timeline.locator(groupSelector).nth(2)).toBeAttached();
			// 主动打开一次：跨最终快照重建也不能恢复成“尚在运行”的展开状态。
			await process.press("Enter");
			await expect(process).toHaveAttribute("aria-expanded", "false");
			await process.press("Enter");
			await expect(timeline).toContainText("第 20 行");
			await expect(send).toHaveAttribute("aria-label", "停止");
			await expect(process).toHaveAttribute("aria-expanded", "true");
			await timeline.hover({ position: { x: 40, y: 120 } });
			await window.mouse.wheel(0, -490);
			await expect(window.locator("[data-scroll-to-bottom]")).toBeVisible();
			await expect(send).toHaveAttribute("aria-label", "发送", { timeout: 30000 });
			const final = timeline.locator(answerSelector).last();
			await expect(final).toContainText("第 120 行");
			await expect(process).toHaveAttribute("aria-expanded", "false", { timeout: 1100 });
			await expect(timeline.locator(groupSelector)).toHaveCount(0);
			const held = await app.evaluate(({ BrowserWindow }) => Reflect.get(BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("selection-tool"))!, "releaseHistory")());
			expect(held).toBeGreaterThan(0);
			if (flat) {
				// 单视口保留正文 id，落盘信号是执行节点换为历史回复 id。
				await expect(timeline.locator('[data-timeline-row-id*="-history-"]').filter({ has: window.locator(executionSelector) })).toHaveCount(1);
			} else await expect(final).toHaveAttribute("data-final-answer", /-history-/);
			await expect(process).toHaveAttribute("aria-expanded", "false");
			const text = await final.textContent();
			await process.click();
			// 兼容版把思考合并进组；单视口将思考与四个工具组分别计数。
			await expect(timeline.locator(groupSelector)).toHaveCount(flat ? 4 : 5);
			if (flat) await expect(timeline.locator("[data-stored-thinking]")).toHaveCount(4);
			await expect(process).toHaveAttribute("aria-expanded", "true");
			await process.press("Enter");
			await expect(process).toHaveAttribute("aria-expanded", "false");
			expect(await final.textContent()).toBe(text);
		});

		test("连续回复和刷新后，历史正文仍完整且可以按键盘查看过程", async ({ window }) => {
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
			const composer = window.locator(".composer .rich-input");
			const send = window.locator(".composer-send-primary");
			const timeline = window.locator(".message-timeline");
			const answers = timeline.locator(answerSelector);
			const buttons = timeline.locator(executionSelector);
			await window.emulateMedia({ reducedMotion: "reduce" });
			for (const [i, prompt] of ["PROCESS 1 SLOW", "PROCESS 3 SLOW"].entries()) {
				await composer.fill(prompt);
				await send.click();
				await expect(buttons.nth(i)).toHaveAttribute("aria-expanded", "true", { timeout: 20000 });
				await expect(answers.nth(i)).toContainText("Mock 回复：「" + prompt + "」流式渲染验证完成。", { timeout: 20000 });
				await expect(send).toHaveAttribute("aria-label", "发送");
				await expect(buttons.nth(i)).toHaveAttribute("aria-expanded", "false");
			}
			await expect(answers).toHaveCount(2);
			const text = await answers.allTextContents();
			await buttons.first().press("Space");
			await expect(buttons.first()).toHaveAttribute("aria-expanded", "true");
			await expect(buttons.last()).toHaveAttribute("aria-expanded", "false");
			await buttons.first().press("Space");
			await expect(buttons.first()).toHaveAttribute("aria-expanded", "false");
			await window.reload();
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
			await window.locator(".conversation", { hasText: "PROCESS 1 SLOW" }).first().click();
			await expect(answers).toHaveCount(2, { timeout: 20000 });
			expect(await answers.allTextContents()).toEqual(text);
			await expect(buttons).toHaveCount(2);
			await expect(timeline.locator(`${executionSelector}[aria-expanded="true"]`)).toHaveCount(0);
		});
	});
}
