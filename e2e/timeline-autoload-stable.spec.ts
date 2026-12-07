import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 两条用户体验判据，都在真实界面里跑（用户 2026-12-07：「按钮只是兜底，要自动加载；
 * 而且加载的时候稳定视角，不要跳转」）。
 *
 * 1. **向下补页要自动**：跳到旧轮之后，下面还有没加载的新轮；只要滚到离底一屏内，
 *    新轮就自己补进来——补到最新时「读取更新的对话」这个兜底按钮自己消失。全程不点按钮。
 * 2. **补页不许挪动视角**：静止着让补页发生，用户正读的那一行必须停在屏幕上原处（±2px）。
 *    判的是「那一行的屏幕纵坐标」，不是 scrollTop——补页若在可见区上方插了内容，
 *    正确的做法正是让 scrollTop 反向变化，把那一行按住。
 *
 * 注意：e2e 跑的是 out/ 里的构建产物，改完 src 必须先 npm run build:fast，
 * 否则测的是旧代码（本项目已因此白跑过三轮）。
 */
const project = makeSeedProject("autoload-stable");
const ROUNDS = 400;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "autoload stable", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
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

/** 视口里最靠上的一问：序号 + 相对视口的纵坐标。 */
const topAnchor = (timeline: import("@playwright/test").Locator) =>
	timeline.evaluate((node) => {
		const view = node.getBoundingClientRect();
		const rows: Array<{ top: number; value: number }> = [];
		for (const row of Array.from(node.querySelectorAll("article.user-turn"))) {
			const box = row.getBoundingClientRect();
			if (box.height <= 0 || box.bottom <= view.top + 1 || box.top >= view.bottom - 1) continue;
			const match = /第\s*(\d+)\s*问/.exec((row.textContent ?? "").replace(/\s+/g, " "));
			if (!match) continue;
			rows.push({ top: Math.round(box.top - view.top), value: Number(match[1]) });
		}
		if (rows.length === 0) return null;
		const mid = view.height / 2;
		rows.sort((left, right) => Math.abs(left.top - mid) - Math.abs(right.top - mid));
		return rows[0];
	});

const heightOf = (timeline: import("@playwright/test").Locator) => timeline.evaluate((node) => node.scrollHeight);

test("向下补页自动触发，且补页瞬间不动视角", async ({ window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^autoload stable/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	// 跳到靠旧的刻度：制造「下面还有没加载的新轮」，这是向下补页唯一的存在场景。
	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBeGreaterThan(4);
	await ticks.nth(3).click();
	// 只等落位，不等补页：补页正是要观测的那一段。
	await window.waitForTimeout(600);

	await window.evaluate(() => {
		(window as unknown as { __PIDECK_PREFETCH_LOG__?: unknown[] }).__PIDECK_PREFETCH_LOG__ = [];
	});

	// ── 判据二：滚动守恒 ──
	// 用户自己滚多远，屏幕上的内容就该正好移动多远：Δ屏幕 + ΔscrollTop ≈ 0。
	// 补页若在可见区上方插了内容、或把上面的东西裁掉又没补偿，这个等式就会破。
	// 这比「补页那一帧的绝对坐标」更严：每一步都在算，任何一次额外位移都跑不掉。
	let conservation = 0;
	let maxResidual = 0;
	let steps = 0;
	for (; steps < 600; steps += 1) {
		const before = await timeline.evaluate((node) => ({ top: node.scrollTop, height: node.scrollHeight, view: node.clientHeight }));
		if (before.height - before.top - before.view <= 2) break;
		const anchorBefore = await topAnchor(timeline);
		await timeline.evaluate((node) => {
			node.scrollTop = Math.min(node.scrollHeight - node.clientHeight, node.scrollTop + node.clientHeight * 0.6);
		});
		await window.waitForTimeout(50);
		const anchorAfter = await topAnchor(timeline);
		const after = await timeline.evaluate((node) => ({ top: node.scrollTop, height: node.scrollHeight }));
		if (anchorBefore && anchorAfter && anchorBefore.value === anchorAfter.value) {
			conservation += 1;
			const residual = Math.abs(anchorAfter.top - anchorBefore.top + (after.top - before.top));
			if (residual > maxResidual) maxResidual = residual;
			if (residual > 2) console.log("[autoload] residual " + residual.toFixed(1) + "px 第 " + anchorBefore.value + " 问 屏移 " + (anchorAfter.top - anchorBefore.top) + " 滚移 " + Math.round(after.top - before.top) + " 补页 " + (after.height - before.height));
		}
	}
	console.log("[autoload] conservationSteps=" + conservation + " maxResidual=" + maxResidual.toFixed(2));
	// 步数不会多：跳到旧刻度后，预取往往在几百毫秒内就把后续页补齐，能观察到的滚动态只有一两步。
	// 所以只看「至少比过一次」，把严格度放在残差上。
	expect(conservation, "至少要有一步能拿同一问做守恒比对").toBeGreaterThan(0);

	expect(maxResidual, "补页/重排让视口额外移动了 " + maxResidual.toFixed(1) + "px（上限 2px）").toBeLessThanOrEqual(2);
	const atBottom = await timeline.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
	expect(atBottom, "应该滚到最底，实际还剩 " + Math.round(atBottom) + "px（滚了 " + steps + " 次）").toBeLessThanOrEqual(2);
	// ── 判据一：一路滚到底，全程不点按钮，新轮自己补齐 ──
	await expect(window.locator('[data-testid="timeline-load-newer"]'), "补到最新后兜底按钮不该再出现").toHaveCount(0);
	const visibleValues = await timeline.evaluate((node) => {
		const view = node.getBoundingClientRect();
		const values: number[] = [];
		for (const row of Array.from(node.querySelectorAll("article.user-turn"))) {
			const box = row.getBoundingClientRect();
			if (box.height <= 0 || box.bottom <= view.top + 1 || box.top >= view.bottom - 1) continue;
			const match = /第\s*(\d+)\s*问/.exec((row.textContent ?? "").replace(/\s+/g, " "));
			if (match) values.push(Number(match[1]));
		}
		return values;
	});
	expect(Math.max(...visibleValues), "滚到最底应看到最后一问，实际最大是第 " + Math.max(...visibleValues) + " 问").toBe(ROUNDS);

	const log = await window.evaluate(() => (window as unknown as { __PIDECK_PREFETCH_LOG__?: Array<{ fired: boolean }> }).__PIDECK_PREFETCH_LOG__ ?? []);
	console.log("[autoload] probes=" + log.length + " fired=" + log.filter((entry) => entry.fired).length);
	expect(log.filter((entry) => entry.fired).length, "向下滚动过程中应至少一次触发预取").toBeGreaterThan(0);
});
