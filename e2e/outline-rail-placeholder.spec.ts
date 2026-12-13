import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 「更早 N 条」占位项不是一轮。
 *
 * 大纲刻度的集合里，窗口起点之外的历史用一个占位项代表（点它打开面板，不跳转）。
 * 若把占位项当成一轮，刻度数就会比真实可跳轮数多一，用户点到它只会看到面板/空跳。
 * 本条用足够长的种子会话逼出这个占位项，再检验它的身份。
 */
const project = makeSeedProject("RailPlaceholder");

const message = (id: string, parentId: string, role: string, text: string) => ({
	type: "message",
	id,
	parentId,
	message: { role, content: [{ type: "text", text }] },
});

const entries: unknown[] = [{ id: "session", type: "session" }];
let parent = "session";
for (let round = 1; round <= 60; round += 1) {
	const userId = `u${round}`;
	const assistantId = `a${round}`;
	entries.push(message(userId, parent, "user", `第 ${round} 问：这一轮用来把会话撑长，好让大纲出现更早的占位项`));
	entries.push(message(assistantId, userId, "assistant", `第 ${round} 答：` + "重复的答复正文，用来占位。".repeat(30)));
	parent = assistantId;
}

test.use({
	seedProjects: [project],
	seedSessionFiles: async ({}, use) => use([{ projectPath: project.path, fileName: "rail.jsonl", entries }]),
});

// 「更早 N 条」占位项不是一轮：它是「窗口起点之外还有 N 条」的代表，点它打开目录面板、不跳转。
// 判据（同源）：刻度总数 = 1（占位项）+ 已加载轮数；占位项声明的 N 与总轮数、已加载轮数自洽。
// 本样本 60 轮、首屏加载最近 30 轮 → 占位项写「还有 30 条更早的」，刻度 31 根。
test("the 'older N' rail placeholder is not counted as a turn", async ({ window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	if ((await window.locator(".conversation", { hasText: "第 1 问" }).count()) === 0) await projectRow.click();
	await window.locator(".conversation", { hasText: "第 1 问" }).first().click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 30_000 });
	await window.waitForTimeout(1500);

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBeGreaterThan(1);
	const count = await ticks.count();
	const titles = await ticks.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? ""));
	const placeholder = titles[0];
	const older = Number(placeholder.match(/还有\s*(\d+)\s*条更早/)?.[1] ?? Number.NaN);
	expect(older, "60 轮的样本必须出现「还有 N 条更早的」占位项：实际第一根是 " + placeholder).toBeGreaterThan(0);

	// 占位项单独占一格：其余每一根都必须是已加载的一轮（60 − older 轮）。
	expect(count - 1, "刻度里除占位项之外的数量必须等于已加载轮数").toBe(60 - older);
	// 占位项不是轮：它的标题不能是任何一轮的提问文本。
	const runAsks = await timeline.evaluate((node) => Array.from(node.querySelectorAll<HTMLElement>("[data-virtual-run-id], [data-solid-run-id]")).map((element) => (element.querySelector("article.user-turn")?.innerText ?? "").replace(/\s+/g, " ")));
	expect(runAsks.some((ask) => ask.length > 0)).toBe(true);
	expect(
		runAsks.some((ask) => ask.includes(placeholder.slice(0, 8))),
		"占位项的文案不属于任何一轮",
	).toBe(false);

	// 点占位项：打开目录面板，不移动视口。
	const beforeTop = await timeline.evaluate((node) => Math.round(node.scrollTop));
	await ticks.first().click();
	await expect(window.locator(".session-outline-panel")).toHaveCount(1, { timeout: 10_000 });
	expect(await timeline.evaluate((node) => Math.round(node.scrollTop)), "占位项不得触发跳转").toBe(beforeTop);
});
