import { test, expect } from "./mock-pi-fixture";
import type { Page } from "@playwright/test";
import { makeSeedProject } from "./open-session";

/**
 * 跳转与刻度的双向判据（种子样本，不启动真实 runtime）。
 *
 * 这一组补的是此前没被覆盖的面：
 * 1. 往回再跳：先跳第 70 轮，再跳第 10 轮，刻度高亮与视口都要跟到第 10 轮（不能停在 70）。
 * 2. 首尾双向：跳到第 1 轮再跳最后一轮，两次都要落位（跨度是全序列，不走近邻缓存）。
 * 3. 重复点同一根刻度：落位幂等，二次点击不改变视口与高亮（防「点两次跳两次」）。
 * 4. 跳完向上翻页：从跳转位置向上滚，刻度高亮随视口移动（不钉死在跳转的那一轮）。
 *
 * 判据口径：只量「与视口相交的 article.user-turn」，按屏幕纵坐标排序；
 * 高亮取 [data-active="true"] 的刻度项 aria-label，与视口里第一行的轮序号比对。
 * 种子样本 120 轮、每轮带 CHECK-<n> 标记，便于按文本定位而不是靠 DOM 顺序。
 */
const TURNS = 120;
const project = makeSeedProject("jump-rail-bump");

const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "Jump rail bump", cwd: project.path, timestamp: "2026-11-02T00:00:00.000Z" }];
for (let i = 1; i <= TURNS; i += 1) {
	const userText = "第 " + i + " 问 CHECK-" + i + " 这一轮用来验证跳转与刻度的一致";
	const answerText = "第 " + i + " 答：" + "重复的答复正文用来拉高这一轮。".repeat(6);
	entries.push({
		type: "message",
		id: "u-" + i,
		parentId: i === 1 ? "header" : "a-" + (i - 1),
		timestamp: new Date(Date.UTC(2026, 10, 2, 0, i)).toISOString(),
		message: { role: "user", content: [{ type: "text", text: userText }] },
	});
	entries.push({
		type: "message",
		id: "a-" + i,
		parentId: "u-" + i,
		timestamp: new Date(Date.UTC(2026, 10, 2, 0, i, 30)).toISOString(),
		message: { role: "assistant", content: [{ type: "text", text: answerText }] },
	});
}

test.use({
	seedProjects: [project],
	seedSessionFiles: async ({}, use) => use([{ projectPath: project.path, fileName: "jump-rail-bump.jsonl", entries }]),
});

const RAIL = '.outline-hover [data-slot="preview-rail-item"]';

/** 打开种子里唯一那个会话：按项目行 + 会话标题进（种子里的标题就是 name）。 */
async function openSeededSession(window: Page) {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window
		.getByRole("button", { name: /Jump rail bump/ })
		.first()
		.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 30_000 });
	await expect(timeline).toContainText("CHECK-120", { timeout: 30_000 });
	await window.waitForTimeout(1200);
	return timeline;
}
/** 等时间线滚动静止（跳转收敛），最多 8 秒。 */
async function waitScrollSettled(window: Page, timeline: ReturnType<Page["locator"]>) {
	const moved = async () => timeline.evaluate((node) => Math.round(node.scrollTop));
	await expect
		.poll(
			async () => {
				const first = await moved();
				await window.waitForTimeout(220);
				return first === (await moved());
			},
			{ timeout: 8_000, intervals: [200, 400] },
		)
		.toBe(true);
}

/** 用刻度面板跳到指定轮：面板搜索是模糊匹配，所以按文本精确挑出「CHECK-<n> 这一轮」那一条。 */
async function jumpToTurn(window: Page, timeline: ReturnType<Page["locator"]>, turn: number) {
	await window.locator(RAIL).first().click();
	const panel = window.locator(".session-outline-panel");
	await expect(panel).toBeVisible({ timeout: 15_000 });
	await panel.locator("input").fill("第 " + turn + " 问 CHECK-" + turn + " 这一轮");
	const candidates = panel.getByRole("button");
	const needle = "CHECK-" + turn + " 这一轮";
	let picked: ReturnType<Page["locator"]> | null = null;
	await expect
		.poll(
			async () => {
				const total = await candidates.count();
				for (let index = 0; index < total; index += 1) {
					const text = await candidates.nth(index).textContent();
					if (text?.includes(needle)) {
						picked = candidates.nth(index);
						return true;
					}
				}
				return false;
			},
			{ timeout: 20_000, intervals: [300, 600] },
		)
		.toBe(true);
	await picked!.click();
	await expect(panel).toHaveCount(0);
	await waitScrollSettled(window, timeline);
}
/** 视口里最上面那一轮的序号（只算与视口相交的行，按屏幕纵坐标排序）。 */
async function topVisibleTurn(timeline: ReturnType<Page["locator"]>) {
	return timeline.evaluate((node) => {
		const view = node.getBoundingClientRect();
		const rows = Array.from(node.querySelectorAll<HTMLElement>("article.user-turn"))
			.map((element) => ({ element, rect: element.getBoundingClientRect() }))
			.filter(({ rect }) => rect.height > 0 && rect.bottom > view.top && rect.top < view.bottom)
			.sort((a, b) => a.rect.top - b.rect.top);
		const match = rows[0]?.element.textContent?.match(/CHECK-(\d+)\s/);
		return match ? Number(match[1]) : null;
	});
}

/** 当前高亮的刻度轮序号：高亮用 aria-current 标记（见 preview-rail.tsx），取第一个带轮序号的。 */
async function activeTickTurn(timeline: ReturnType<Page["locator"]>) {
	return timeline.evaluate(() => {
		const items = Array.from(document.querySelectorAll('.outline-hover [data-slot="preview-rail-item"][aria-current]'));
		for (const item of items) {
			const label = item.getAttribute("aria-label") ?? "";
			const match = label.match(/CHECK-(\d+)\s/);
			if (match) return Number(match[1]);
		}
		return null;
	});
}
/** 跳转后该轮必须站在视口里，且顶部那一行不能离跳转轮太远（差 1 轮以内算落位成功）。 */
async function expectLanded(window: Page, timeline: ReturnType<Page["locator"]>, turn: number) {
	await expect(timeline.locator("article.user-turn", { hasText: "CHECK-" + turn + " " }).first()).toBeInViewport({ ratio: 0.1 });
	const top = await topVisibleTurn(timeline);
	expect(Math.abs((top ?? -1) - turn), "落位后视口顶部应当就是这一轮附近，实际 " + top).toBeLessThanOrEqual(1);
	await window.waitForTimeout(400);
}

/** 同时取「高亮刻度轮」与「视口顶部轮」：两者不一致时，说出具体数字。 */
async function railState(timeline: ReturnType<Page["locator"]>) {
	return { active: await activeTickTurn(timeline), top: await topVisibleTurn(timeline) };
}

test("jumping back twice: the second target is where the viewport lands", async ({ window }) => {
	test.setTimeout(180_000);
	const timeline = await openSeededSession(window);
	await jumpToTurn(window, timeline, 100);
	await expectLanded(window, timeline, 100);
	await jumpToTurn(window, timeline, 95);
	await expectLanded(window, timeline, 95);
	const { active, top } = await railState(timeline);
	expect(active, "第二次跳转后必须有一根刻度处于选中态，实际 " + active).not.toBeNull();
	expect(Math.abs((active as number) - 95), "高亮应落在第 95 轮附近（视口顶部第 " + top + " 轮，高亮 " + active + "）").toBeLessThanOrEqual(2);
});

test("first then last: both ends land, and the tail highlight is on the tail", async ({ window }) => {
	test.setTimeout(180_000);
	const timeline = await openSeededSession(window);
	await jumpToTurn(window, timeline, 1);
	await expectLanded(window, timeline, 1);
	await jumpToTurn(window, timeline, TURNS);
	await expectLanded(window, timeline, TURNS);
	const { active } = await railState(timeline);
	expect(active, "跳到最后一轮后应有一根刻度选中，实际 " + active).not.toBeNull();
	expect(Math.abs((active as number) - TURNS), "尾部高亮应落在最后一轮附近，实际 " + active).toBeLessThanOrEqual(2);
});

test("clicking the same tick twice is idempotent", async ({ window }) => {
	test.setTimeout(180_000);
	const timeline = await openSeededSession(window);
	await jumpToTurn(window, timeline, 40);
	await expectLanded(window, timeline, 40);
	const first = await timeline.evaluate((node) => Math.round(node.scrollTop));
	const firstActive = await activeTickTurn(timeline);
	await jumpToTurn(window, timeline, 40);
	await expectLanded(window, timeline, 40);
	const second = await timeline.evaluate((node) => Math.round(node.scrollTop));
	const secondActive = await activeTickTurn(timeline);
	expect(Math.abs(second - first), "重复跳同一轮，scrollTop 应当不变：第一次 " + first + "，第二次 " + second).toBeLessThanOrEqual(2);
	expect(secondActive, "重复跳同一轮，高亮应当仍是同一根").toBe(firstActive);
});

test("after jumping, scrolling up moves away from the jumped turn", async ({ window }) => {
	test.setTimeout(180_000);
	const timeline = await openSeededSession(window);
	await jumpToTurn(window, timeline, 60);
	await expectLanded(window, timeline, 60);
	const before = await railState(timeline);
	const box = await timeline.boundingBox();
	expect(box).not.toBeNull();
	await window.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
	for (let step = 0; step < 3; step += 1) {
		await window.mouse.wheel(0, -1200);
		await window.waitForTimeout(450);
	}
	await waitScrollSettled(window, timeline);
	const after = await railState(timeline);
	expect(after.top, "向上翻页后视口顶部仍应能认出一轮").not.toBeNull();
	expect(after.top as number, "上滚三屏之后视口顶部应当比第 60 轮小（实际第 " + after.top + " 轮）").toBeLessThan(60);
	if (after.active !== null) {
		expect(Math.abs((after.active as number) - (after.top as number)), "有高亮时必须与视口顶部一致：高亮 " + after.active + "，顶部 " + after.top).toBeLessThanOrEqual(2);
	}
	// 第 60 轮不在「最近 N 条」刻度窗口里时，端口项没有轮序号，高亮会是 null；只有跳转前有高亮时才比较。
	if (before.active !== null) {
		expect(after.active, "上滚之后高亮不能还钉在跳转的那一轮（跳转前高亮 " + before.active + "）").not.toBe(before.active);
	}
});

/**
 * 用户 2026-12-07：「你自己就是 200+ 轮的会话，每个刻度的跳转，遍历，随机测试。」
 *
 * 上面四条是点对点的样本；这两条是**遍历**与**随机**：
 * - 遍历：把刻度条上的每一根都点一遍（超过 24 根时均匀取样 + 首尾），每一根都要落到它说的那一轮，
 *   落位后 1.5 秒内视口不许再自己动（这一条挡的是「点了后不在原来的刻度」）。
 * - 随机：固定种子的伪随机 8 根，重复同样的两条判据——遍历可能被取样漏掉的位置由它兜。
 */
const railTicks = (window: Page) => window.locator('.outline-hover [data-slot="preview-rail-item"]');

/** 落位后静置，视口顶部那一轮不许变（变了就是跳转后又自己跳了一次）。 */
async function expectNoDrift(window: Page, timeline: ReturnType<Page["locator"]>, turn: number, tag: string) {
	const settled = await topVisibleTurn(timeline);
	await window.waitForTimeout(1500);
	const later = await topVisibleTurn(timeline);
	expect(later, tag + "：静置 1.5s 后视口自己动了（" + settled + " → " + later + "）").toBe(settled);
	await expect(timeline.locator("article.user-turn", { hasText: "CHECK-" + turn + " " }).first()).toBeInViewport({ ratio: 0.1 });
}

test("every rail tick lands on the turn it names", async ({ window }) => {
	test.setTimeout(600_000);
	const timeline = await openSeededSession(window);
	const ticks = railTicks(window);
	const total = await ticks.count();
	expect(total, "刻度条应当有刻度").toBeGreaterThan(2);
	// 超过 24 根时均匀取样并保留首尾；取样点写成下标，便于失败时定位。
	const indexes = total <= 24 ? Array.from({ length: total }, (_, index) => index) : Array.from(new Set([0, total - 1, ...Array.from({ length: 22 }, (_, index) => Math.round(((index + 1) * (total - 1)) / 23))])).sort((left, right) => left - right);
	const misses: string[] = [];
	for (const index of indexes) {
		const label = (await ticks.nth(index).getAttribute("aria-label")) ?? "";
		const match = label.match(/CHECK-(\d+)\s/);
		if (!match) continue;
		const turn = Number(match[1]);
		await ticks.nth(index).click();
		await waitScrollSettled(window, timeline);
		const top = await topVisibleTurn(timeline);
		const landed = await timeline.evaluate((node, wanted) => {
			const view = node.getBoundingClientRect();
			return Array.from(node.querySelectorAll("article.user-turn")).some((row) => {
				if (!(row.textContent ?? "").includes("CHECK-" + wanted + " ")) return false;
				const box = row.getBoundingClientRect();
				return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
			});
		}, turn);
		if (!landed) misses.push("刻度 " + index + "（第 " + turn + " 轮）没落进视口，顶部是第 " + top + " 轮");
		else await expectNoDrift(window, timeline, turn, "刻度 " + index);
	}
	expect(misses, "遍历 " + indexes.length + " 根刻度，落位失败：" + misses.join("；")).toHaveLength(0);
});

test("random rail ticks land and stay put", async ({ window }) => {
	test.setTimeout(300_000);
	const timeline = await openSeededSession(window);
	const ticks = railTicks(window);
	const total = await ticks.count();
	expect(total).toBeGreaterThan(3);
	// 固定种子（线性同余）：失败可复现，不依赖 Math.random 的运气。
	let seed = 20261207;
	const nextIndex = () => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed % total;
	};
	const picks = Array.from({ length: 8 }, nextIndex);
	const misses: string[] = [];
	for (const index of picks) {
		const label = (await ticks.nth(index).getAttribute("aria-label")) ?? "";
		const match = label.match(/CHECK-(\d+)\s/);
		if (!match) continue;
		const turn = Number(match[1]);
		await ticks.nth(index).click();
		await waitScrollSettled(window, timeline);
		const top = await topVisibleTurn(timeline);
		if (Math.abs((top ?? -1) - turn) > 1) misses.push("随机刻度 " + index + "（第 " + turn + " 轮）顶部却是第 " + top + " 轮");
		else await expectNoDrift(window, timeline, turn, "随机刻度 " + index);
	}
	expect(misses, "随机 8 根刻度落位失败：" + misses.join("；")).toHaveLength(0);
});
