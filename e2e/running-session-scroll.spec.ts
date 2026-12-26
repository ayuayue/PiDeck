import type { ElectronApplication, Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("running-scroll");

function entries(title: string) {
	const rows: unknown[] = [{ type: "session", version: 3, id: `${title}-header`, parentId: null, name: title, cwd: project.path, timestamp: new Date(Date.now() - 60_000).toISOString() }];
	for (let index = 1; index <= 5; index += 1) {
		rows.push(
			{ type: "message", id: `${title}-u${index}`, parentId: index === 1 ? `${title}-header` : `${title}-a${index - 1}`, timestamp: new Date(Date.now() - 55_000 + index * 1_000).toISOString(), message: { role: "user", content: [{ type: "text", text: `${title}-question-${index}` }] } },
			{ type: "message", id: `${title}-a${index}`, parentId: `${title}-u${index}`, timestamp: new Date(Date.now() - 55_500 + index * 1_000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: `${title}-answer-${index}\n${"long context line\n".repeat(8)}` }] } },
		);
	}
	return rows;
}

test.use({
	seedProjects: [project],
	seedSessionFiles: async ({}, use) =>
		use([
			{ projectPath: project.path, fileName: "running-a.jsonl", entries: entries("Running A") },
			{ projectPath: project.path, fileName: "running-b.jsonl", entries: entries("Running B") },
		]),
	seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true },
});

async function openRunningProject(app: ElectronApplication, window: Page) {
	await app.evaluate(({ BrowserWindow }) => {
		const win = BrowserWindow.getAllWindows()[0];
		if (win?.isMaximized()) win.unmaximize();
		win?.setBounds({ width: 1000, height: 560 });
	});
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
}

async function openSeeded(window: Page, title: string) {
	await window
		.getByRole("button", { name: new RegExp(title) })
		.first()
		.click();
	await expect(window.locator(".message-timeline:not([inert] *)")).toContainText(`${title}-answer-5`, { timeout: 20_000 });
	await expect(window.locator(".composer:not([inert] *) .rich-input")).toHaveAttribute("contenteditable", "true");
}

async function startTools(window: Page, prompt: string, count: number) {
	await window.locator(".composer:not([inert] *) .rich-input").fill(prompt);
	await window.getByRole("button", { name: "发送", exact: true }).click();
	// 虚拟列表只挂可见行；按工具序号而非 DOM 总数等待流式进度。
	await expect(
		window
			.locator("[data-flat-timeline-viewport]:not([inert] *) [data-runtime-tool]")
			.filter({ hasText: "echo step-" + (count - 1) })
			.first(),
	).toBeAttached({ timeout: 20000 });
}

async function scrollMetrics(window: Page) {
	return window.evaluate(() => {
		const timeline = document.querySelector<HTMLElement>(".message-timeline:not([inert] *)");
		return {
			distance: timeline ? timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight : null,
			button: Boolean(document.querySelector("[data-scroll-to-bottom]:not([inert] *)")),
			selected: document.querySelector('[role="tab"][data-session-id][aria-selected="true"]')?.textContent,
		};
	});
}

test("运行中的工具组由唯一会话视口滚动，虚拟行不再创建内层纵向滚轮", async ({ app, window }) => {
	test.setTimeout(90_000);
	await openRunningProject(app, window);
	await openSeeded(window, "Running A");
	await startTools(window, "SLOW TOOLMANY 40 running-scrollbar", 20);
	const viewport = window.locator("[data-flat-timeline-viewport]:not([inert] *)");
	await expect(viewport).toHaveCount(1);
	await expect(viewport.locator("[data-process-group-scroller]")).toHaveCount(0);
	await expect(viewport.locator("[data-runtime-tool]").last()).toBeInViewport();
	const before = await viewport.evaluate((node) => node.scrollTop);
	expect(before).toBeGreaterThan(0);
	await viewport.hover({ position: { x: 100, y: 100 } });
	await window.mouse.wheel(0, -80);
	await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBeLessThan(before);
	const nested = await window
		.locator(".message-timeline:not([inert] *)")
		.first()
		.evaluate((element) =>
			Array.from(element.querySelectorAll<HTMLElement>("*"))
				.filter((child) => {
					const style = getComputedStyle(child);
					return /auto|scroll/.test(style.overflowY) && child.scrollHeight - child.clientHeight > 2;
				})
				.map((child) => child.className),
		);
	expect(nested).toEqual([]);
});

test("两个运行中工具会话切回时持续跟随，且不误显回底按钮", async ({ app, window }) => {
	test.setTimeout(120_000);
	await openRunningProject(app, window);
	await openSeeded(window, "Running A");
	await startTools(window, "SLOW TOOLMANY 40 running-live-edge-A", 20);
	const sourceTab = window.locator('[role="tab"][data-session-id][aria-selected="true"]');
	const sourceId = await sourceTab.getAttribute("data-session-id");
	expect(sourceId).toBeTruthy();
	const moveToLatest = window.locator("[data-scroll-to-bottom]:not([inert] *)");
	if (await moveToLatest.isVisible().catch(() => false)) await moveToLatest.click();
	await window.waitForTimeout(300);

	await openSeeded(window, "Running B");
	await startTools(window, "SLOW TOOLMANY 40 running-live-edge-B", 5);
	await window.locator(`[role="tab"][data-session-id="${sourceId}"]`).click();
	for (let index = 0; index < 10; index += 1) {
		await window.waitForTimeout(200);
		const sample = await scrollMetrics(window);
		expect(sample.distance ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(28);
		expect(sample.button).toBe(false);
		expect(sample.selected).toContain("Running A");
	}
});

test("运行中工具尾部在历史阅读切回后保持锚点与回底入口", async ({ app, window }) => {
	test.setTimeout(180_000);
	await openRunningProject(app, window);
	await openSeeded(window, "Running A");
	for (const prompt of ["running-anchor-one", "running-anchor-two", "running-anchor-three", "running-anchor-four", "running-anchor-five", "running-anchor-six", "running-anchor-seven"]) {
		const composer = window.locator(".composer:not([inert] *) .rich-input");
		await composer.fill(prompt);
		await window.waitForTimeout(250);
		const trust = window.getByRole("button", { name: "本次信任", exact: true });
		if (await trust.isVisible().catch(() => false)) await trust.click();
		await window.getByRole("button", { name: "发送", exact: true }).click();
		await expect(window.locator(".message-timeline:not([inert] *)")).toContainText(`Mock 回复：「${prompt}」流式渲染验证完成`, { timeout: 20_000 });
	}
	await startTools(window, "SLOW TOOLMANY 40 running-anchor-tools", 20);
	const sourceId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
	// 先用真实上滚退出跟随，再精确安排阅读锚点；直接改 scrollTop 不代表用户意图，
	// 自然高度的工具组继续增长时，引擎会按仍在跟随的状态把程序定位带回尾部。
	const timeline = window.locator(".message-timeline:not([inert] *)");
	await timeline.hover({ position: { x: 100, y: 100 } });
	await window.mouse.wheel(0, -120);
	// 工具行不再挤在定高组体里，先用滚轮把目标读入挂载窗口。
	const target = timeline.locator("article.user-turn", { hasText: "running-anchor-seven" });
	for (let step = 0; step < 15 && !(await target.count()); step++) {
		await window.mouse.wheel(0, -180);
		await window.waitForTimeout(65);
	}
	await expect(target).toBeAttached();
	await expect(window.locator("[data-scroll-to-bottom]:not([inert] *)")).toBeVisible();
	const readOffset = () =>
		window.evaluate(() => {
			const timeline = document.querySelector<HTMLElement>(".message-timeline:not([inert] *)");
			const anchor = Array.from(document.querySelectorAll<HTMLElement>("article.user-turn:not([inert] *)")).find((element) => element.textContent?.includes("running-anchor-seven"));
			return timeline && anchor ? anchor.getBoundingClientRect().top - timeline.getBoundingClientRect().top : null;
		});
	await window.evaluate(() => {
		const timeline = document.querySelector<HTMLElement>(".message-timeline:not([inert] *)");
		const anchor = Array.from(document.querySelectorAll<HTMLElement>("article.user-turn:not([inert] *)")).find((element) => element.textContent?.includes("running-anchor-seven"));
		if (!timeline || !anchor) throw new Error("anchor is not mounted");
		const current = anchor.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
		timeline.scrollTop += current - 96;
		timeline.dispatchEvent(new Event("scroll", { bubbles: true }));
	});
	await window.waitForTimeout(350);
	const before = await readOffset();
	expect(before).not.toBeNull();
	expect(Math.abs((before ?? 0) - 96)).toBeLessThanOrEqual(28);
	expect((await scrollMetrics(window)).distance ?? 0).toBeGreaterThan(16);

	await openSeeded(window, "Running B");
	await window.locator(`[role="tab"][data-session-id="${sourceId}"]`).click();
	await expect(window.locator("article.user-turn:not([inert] *)", { hasText: "running-anchor-seven" })).toBeVisible({ timeout: 15_000 });
	await expect.poll(async () => Math.abs(((await readOffset()) ?? 10_000) - (before ?? 0)), { timeout: 8_000 }).toBeLessThanOrEqual(28);
	await expect(window.locator("[data-scroll-to-bottom]:not([inert] *)")).toBeVisible();
});

test("正文流式跟底时切走再切回：继续跟随且不冒回底按钮", async ({ app, window }) => {
	test.setTimeout(150_000);
	await openRunningProject(app, window);
	await openSeeded(window, "Running A");
	const sourceId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
	expect(sourceId).toBeTruthy();
	const moveToLatest = window.locator("[data-scroll-to-bottom]:not([inert] *)");
	if (await moveToLatest.isVisible().catch(() => false)) await moveToLatest.click();
	await window.waitForTimeout(300);

	// SLOW LONG：18 chunk × 220ms 的长正文，在流式中途切走（此时的跟随动画滞后几十 px，
	// 曾被当成用户上滚写成阅读锚点，切回就变 autoScroll=false —— 正文还在输出却不再跟随）。
	await window.locator(".composer:not([inert] *) .rich-input").fill("SLOW LONG running-text-follow");
	await window.getByRole("button", { name: "发送", exact: true }).click();
	await expect.poll(async () => (await scrollMetrics(window)).distance ?? 10_000, { timeout: 20_000 }).toBeLessThanOrEqual(28);

	await openSeeded(window, "Running B");
	await window.locator(`[role="tab"][data-session-id="${sourceId}"]`).click();
	for (let index = 0; index < 12; index += 1) {
		await window.waitForTimeout(250);
		const sample = await scrollMetrics(window);
		expect(sample.button).toBe(false);
		expect(sample.distance ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(160);
	}
	await expect(window.locator(".message-timeline:not([inert] *)")).toContainText("第 120 行", { timeout: 30_000 });
	await expect.poll(async () => (await scrollMetrics(window)).distance ?? 10_000, { timeout: 10_000 }).toBeLessThanOrEqual(8);
});
