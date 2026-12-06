import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 跳到很旧的轮之后，**滚过的轮**（视口里出现过的）必须首尾相接，跨屏也不许断档。
 *
 * 为什么只读视口：时间线是虚拟列表，只渲染视口 + overscan 的行，末尾 3 轮另走真实渲染区。
 * 把整个 DOM 的轮收进来数序号，会把「虚拟化没渲染的行」当成断层（第 2/3 轮踩过这个坑）。
 *
 * 现场（用户 2026-12-06）：跳到 12/05 13:45 那轮，下面直接接上 12/06 20:20 的提问，
 * 中间一百多轮没加载——要看的是「滚过去时视口里两条之间是不是缺了一片」。
 */
const project = makeSeedProject("jump-gap");
const ROUNDS = 60;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "jump gap", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：继续" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20 + 5)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 轮回答\n" + "line\n".repeat(2) }], stopReason: "stop" } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

/** 视口内可见的轮序号，按屏幕纵坐标排序（DOM 顺序在 virtual + solid 混排时不是视觉顺序）。 */
const visibleTurnNumbers = (timeline: import("@playwright/test").Locator) =>
	timeline.evaluate((node) => {
		const view = node.getBoundingClientRect();
		const rows: Array<{ top: number; value: number }> = [];
		for (const row of Array.from(node.querySelectorAll("article.user-turn"))) {
			const box = row.getBoundingClientRect();
			if (box.height <= 0) continue;
			if (box.bottom <= view.top + 1 || box.top >= view.bottom - 1) continue;
			const match = /第\s*(\d+)\s*问/.exec((row.textContent ?? "").replace(/\s+/g, " "));
			if (!match) continue;
			rows.push({ top: box.top, value: Number(match[1]) });
		}
		return rows.sort((left, right) => left.top - right.top).map((entry) => entry.value);
	});

const assertVisibleContiguous = (numbers: number[], where: string) => {
	for (let index = 1; index < numbers.length; index += 1) {
		expect(Math.abs(numbers[index] - numbers[index - 1]), where + " 视口里出现断档：" + JSON.stringify(numbers)).toBe(1);
	}
};

test("after jumping to an old turn every turn scrolled past stays contiguous", async ({ window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^jump gap/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBeGreaterThan(4);
	await ticks.nth(3).click();
	await window.waitForTimeout(2000);

	const seen = new Set<number>();
	const record = async () => {
		const numbers = await visibleTurnNumbers(timeline);
		for (const value of numbers) seen.add(value);
		return numbers;
	};

	const afterJump = await record();
	expect(afterJump.length, "跳转后视口里应至少看到一轮，实际 " + JSON.stringify(afterJump)).toBeGreaterThan(0);
	assertVisibleContiguous(afterJump, "跳转后");

	for (let step = 0; step < 3; step += 1) {
		await timeline.evaluate((node) => {
			node.scrollTop = Math.max(0, node.scrollTop - node.clientHeight * 0.9);
		});
		await window.waitForTimeout(1200);
		assertVisibleContiguous(await record(), "向上第 " + (step + 1) + " 屏");
	}

	for (let step = 0; step < 3; step += 1) {
		await timeline.evaluate((node) => {
			node.scrollTop = Math.min(node.scrollHeight - node.clientHeight, node.scrollTop + node.clientHeight * 0.9);
		});
		await window.waitForTimeout(1200);
		assertVisibleContiguous(await record(), "向下第 " + (step + 1) + " 屏");
	}

	// 跨屏累计：滚过的所有轮里，相邻两条也不能差超过 1（数据层真断了才会破这条）。
	const cumulative = [...seen].sort((left, right) => left - right);
	// 横跨的区间里不许有洞：滚过 min..max 的每一轮都必须出现过。
	// 只查相邻差 1 不够：数据缺一段时，滚过去只是「跳过」，累计集合仍是两段各自连续。
	if (cumulative.length > 1) {
		expect(cumulative.length, "跨屏累计中间缺了轮：" + JSON.stringify(cumulative)).toBe(cumulative[cumulative.length - 1] - cumulative[0] + 1);
	}
});
