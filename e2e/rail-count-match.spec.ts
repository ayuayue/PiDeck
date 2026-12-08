import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 刻度条根数与状态栏「N 轮」的关系：刻度画最近 30 条，状态栏写全部轮数。
 *
 * 这不是「两边必须相等」——刻度条有尾部窗口（RAIL_RECENT_TICK_ITEMS = 30），
 * 超过的部分收进展开面板；状态栏写的是会话总轮数。两者故意不同。
 *
 * 之前真正的 bug 是「78 轮 / 79 条」：两处各算一遍，输入快照不同，差 1。
 * 现在两边同源（SessionView 的 railItems），所以这里守的是那条可算的关系：
 *
 *     刻度根数 = min(轮数, 30) + 1（顶端「更早 · 前 N 条」或「大纲」入口）
 *
 * 任何一侧算错、快照不一致，这个等式就会破。
 *
 * 附带守住第二个真缺陷：冷会话（runtime 未预热）时状态栏此前一个字都不写，
 * 元素占着高度却空白。现在 state 缺失也要写出轮数。
 */
const project = makeSeedProject("rail-count-match");
const ROUNDS = 40;
const TAIL = 30;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "rail count", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20 + 5)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 轮回答" }], stopReason: "stop" } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("刻度画最近 30 条、状态栏写全部轮数，两者同源且对得上", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^rail count/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(2000);

	// 先到顶：让历史补齐，否则状态栏数与刻度都只反映「已加载」那一段。
	for (let step = 0; step < 60; step += 1) {
		const atTop = await timeline.evaluate((node) => (node as HTMLElement).scrollTop <= 2);
		if (atTop) break;
		await timeline.evaluate((node) => {
			const el = node as HTMLElement;
			el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight * 1.5);
		});
		await window.waitForTimeout(150);
	}
	await window.waitForTimeout(1500);

	// 状态栏在「时间线有轮次、runtime 快照还没到」的空档里是 visibility:hidden
	//（占布局防抖动），innerText 读不到，所以用 textContent。
	const probe = await window.evaluate(() => {
		const line = document.querySelector("[data-testid='composer-stats-line']");
		const text = line ? line.textContent || "" : "";
		const match = text.match(/(\d+)\s*轮/);
		return {
			ticks: document.querySelectorAll(".outline-hover [data-slot='preview-rail-item']").length,
			hasLine: Boolean(line),
			lineText: text.slice(0, 100),
			turns: match ? Number(match[1]) : null,
		};
	});
	process.stdout.write("[rail-count] " + JSON.stringify(probe) + "\n");

	expect(probe.hasLine, "状态栏元素应存在").toBe(true);
	expect(probe.turns, "状态栏应写出「N 轮」；实际内容 " + JSON.stringify(probe.lineText)).not.toBeNull();
	// 状态栏的轮数应等于种子里的提问数：多算少算都会露头。
	expect(probe.turns, "状态栏轮数应等于种子提问数 " + ROUNDS).toBe(ROUNDS);
	// 刻度 = 最近 30 条 + 1 个顶端入口。
	expect(probe.ticks, "刻度应画最近 " + TAIL + " 条再加顶端入口，共 " + (TAIL + 1) + " 根").toBe(TAIL + 1);
});
