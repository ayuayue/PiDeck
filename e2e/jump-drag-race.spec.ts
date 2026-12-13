import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 刻度跳转途中用户滚轮：视角必须跟着滚轮走，不被跳转拽回。
 *
 * 为什么单独一条：点刻度后落位是逐帧纠偏，滚轮也在改 scrollTop。
 * 两者同时进行时，若跳转不认输，用户手上就是「滚不动」或「一松手弹回去」。
 *
 * 判据（可算，不是感觉）：滚轮期间逐帧取样 scrollTop，任相邻两帧朝反方向
 * 超过 8px 即失败；松手两秒后位置偏移超过 40px 也失败。
 *
 * 阈值：单帧滚动落点有取整误差，8px 盖住它；跳转纠偏一次是几十到几百 px。
 *
 * 这条用例守的是「实际接线上滚轮没被拽回」这个终态，不守 planJumpSettleStep 的
 * interrupted 分支——那个分支由 tests/jumpSettle.test.mjs 的 3 条断言守住
 * （删掉该分支，单测从 10 passed 变 9 passed / 1 failed）。
 *
 * 变异检查记录：删掉 interrupted 分支后本文件仍然绿，说明滚轮与纠偏在这个
 * 场景下没有真正竞争。所以不要用本文件去证明中断逻辑。
 */
const ROUNDS = 400;
const project = makeSeedProject("jump-drag-race");
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "jump drag race", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：继续" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20 + 10)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 答：好" }] } });
	parent = aid;
}

test.use({
	seedProjects: [project],
	seedSessionFiles: [{ projectPath: project.path, entries }],
});

test("刻度跳转途中拖滑条：跳转让出控制权，不把视角拽回去", async ({ window }) => {
	test.setTimeout(300_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^jump drag race/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	const tickCount = await ticks.count();
	test.skip(tickCount < 2, "刻度不足两根，无法构造跳转，跳过（不是判据失败）");

	// 点最远的那根刻度：制造长距离跳转，纠偏要跑很多帧，才有机会被滚轮打断。
	// 点最近的一根常常一帧就收敛，没有在途纠偏，测不到中断逻辑。
	const last = tickCount - 1;
	await ticks.nth(last).click({ noWaitAfter: true });
	await window.mouse.move(400, 400);

	const samples: number[] = [];
	for (let step = 0; step < 8; step += 1) {
		const priorTop = await timeline.evaluate((node) => node.scrollTop);
		await window.mouse.wheel(0, -120);
		await expect.poll(() => timeline.evaluate((node) => node.scrollTop)).toBeLessThanOrEqual(Math.max(0, priorTop - 119));
		samples.push(await timeline.evaluate((node) => (node as HTMLElement).scrollTop));
	}

	const backward: string[] = [];
	for (let i = 1; i < samples.length; i += 1) {
		const delta = samples[i] - samples[i - 1];
		// 往上滚就是 scrollTop 减小，反向即增大。
		if (delta > 8) backward.push("第" + i + "帧反向 " + delta.toFixed(1) + "px");
	}
	expect(backward, "滚轮期间视角不得被跳转拽回").toEqual([]);

	// 松手后也要停住：等两秒，位置不能再被拉走。
	const landed = samples[samples.length - 1];
	await window.waitForTimeout(2000);
	const settled = await timeline.evaluate((node) => (node as HTMLElement).scrollTop);
	expect(Math.abs(settled - landed), "松手后视角必须停在用户滚到的位置").toBeLessThan(40);
});
