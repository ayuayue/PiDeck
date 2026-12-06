import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openFirstSession } from "./open-session";

/**
 * 流式新增一轮后，大纲刻度必须恰好 +1，且新刻度指向新提问。
 *
 * 刻度数是「逐项贡献之和」（莫比乌斯反演里那步逐项），不是「至少多了一根」：
 * 少一根 = 跳不到最新；多一根或错位 = 用户点到会跳到别处。两者都是「刻度乱了」。
 * 这里用新建会话（agent 就绪）连发两问，观察 0 → 1 → 2 的增量。
 */
const project = makeSeedProject("RailStreaming");

test.use({ seedProjects: [project] });

// 刻度集合里除「轮」之外还有顶端入口项（「会话定位」或「还有 N 条更早的」），它不是轮。
const turnTicks = (titles: string[]) => titles.filter((title) => !title.includes("会话定位") && !/还有\s*\d+\s*条更早/.test(title));
const tickTitles = (window: import("@playwright/test").Page) => window.locator('.outline-hover [data-slot="preview-rail-item"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? ""));

test("each newly sent question adds exactly one rail tick naming it", async ({ window }) => {
	test.setTimeout(240_000);
	const composer = await openFirstSession(window);
	const first = "流式刻度第一问：请回答一个短句";
	await composer.click();
	await composer.fill(first);
	await window.keyboard.press("Enter");
	await expect(window.locator(".message-timeline").first()).toContainText(first.slice(0, 8), { timeout: 30_000 });

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => turnTicks(await tickTitles(window)).length, { timeout: 30_000, intervals: [300, 600, 1200] }).toBe(1);
	const afterFirst = turnTicks(await tickTitles(window));
	expect(afterFirst[0].includes(first.slice(0, 8)), "刻度必须指向刚发的问题：" + afterFirst[0]).toBe(true);

	const second = "流式刻度第二问：再回答一个短句";
	await composer.click();
	await composer.fill(second);
	await window.keyboard.press("Enter");
	await expect(window.locator(".message-timeline").first()).toContainText(second.slice(0, 8), { timeout: 30_000 });

	await expect.poll(async () => turnTicks(await tickTitles(window)).length, { timeout: 30_000, intervals: [300, 600, 1200] }).toBe(2);
	const afterSecond = turnTicks(await tickTitles(window));
	const added = afterSecond.filter((title) => !afterFirst.includes(title));
	expect(added.length, "第二问只应新增一根刻度：本次 " + JSON.stringify(added)).toBe(1);
	expect(added[0].includes(second.slice(0, 8)), "新刻度必须指向第二个问题：" + added[0]).toBe(true);
});
