import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 长会话版：130 轮（超过一页），跳到很早的轮之后，滚过的轮必须首尾相接。
 *
 * 为什么单独一条：60 轮的用例里目标段与尾部段一页就装得下；130 轮才会走到
 * 「分页 + 窗口替换 + 虚拟区」同时生效的路径，也就是用户真实会话（130 轮以上）的形状。
 */
const project = makeSeedProject("long-gap");
const ROUNDS = 130;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "long gap", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 30)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：继续" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 30 + 5)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 轮回答\n" + "line\n".repeat(2) }], stopReason: "stop" } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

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

test("long session: turning back to an early turn keeps the visible turns contiguous", async ({ window }) => {
	test.setTimeout(300_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^long gap/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(2500);

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => ticks.count(), { timeout: 30_000 }).toBeGreaterThan(4);
	// 点第 4 根（很早的轮），这一步才会触发「窗口替换」。
	await ticks.nth(3).click();
	await window.waitForTimeout(3000);

	const seen = new Set<number>();
	const record = async () => {
		const numbers = await visibleTurnNumbers(timeline);
		for (const value of numbers) seen.add(value);
		return numbers;
	};

	const afterJump = await record();
	expect(afterJump.length, "跳转后视口里应至少看到一轮，实际 " + JSON.stringify(afterJump)).toBeGreaterThan(0);
	assertVisibleContiguous(afterJump, "跳转后");

	for (let step = 0; step < 4; step += 1) {
		await timeline.evaluate((node) => {
			node.scrollTop = Math.max(0, node.scrollTop - node.clientHeight * 0.9);
		});
		await window.waitForTimeout(1500);
		assertVisibleContiguous(await record(), "向上第 " + (step + 1) + " 屏");
	}
	for (let step = 0; step < 4; step += 1) {
		await timeline.evaluate((node) => {
			node.scrollTop = Math.min(node.scrollHeight - node.clientHeight, node.scrollTop + node.clientHeight * 0.9);
		});
		await window.waitForTimeout(1500);
		assertVisibleContiguous(await record(), "向下第 " + (step + 1) + " 屏");
	}

	const cumulative = [...seen].sort((left, right) => left - right);
	// 横跨的区间里不许有洞：滚过 min..max 的每一轮都必须出现过。
	// 只查相邻差 1 不够：数据缺一段时，滚过去只是「跳过」，累计集合仍是两段各自连续。
	if (cumulative.length > 1) {
		expect(cumulative.length, "跨屏累计中间缺了轮：" + JSON.stringify(cumulative)).toBe(cumulative[cumulative.length - 1] - cumulative[0] + 1);
	}
});
