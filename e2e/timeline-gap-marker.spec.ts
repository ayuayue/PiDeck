import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 断层占位的两条判据，都在真实界面里跑：
 *
 * 1. **不许静默跳号**：视口里任意两行相邻的提问，序号差大于 1 时，它们之间必须夹着一个
 *    「中间的历史还没加载」占位（`[data-run-kind="gap"]`）。
 * 2. **不许误报**：页面上每一个占位，其上方最近的提问与下方最近的提问，序号差必须大于 1；
 *    同一批消息的两份快照重叠时不该画占位。
 *
 * 现场怎么造的：先向上滚两屏加载早期页，再点靠后的刻度跳转。
 *
 * 这条用例能证明什么、不能证明什么，写清楚：端到端环境里没有真实 runtime，主进程不送
 * surface 历史，所以「两段身份不相交 → 插占位」这条分支**跑不到**。这一段由
 * tests/renderMessageMergeOrder.test.mjs 覆盖（把 hasSegmentGap 改成恒 false，它从 5 pass
 * 变 3 pass / 2 fail）。这条用例守的是反面：跳号时不许没有占位、占位不许画在紧邻的两行之间。
 * 实测现场三轮序号连续（第 56/57/58 问起，逐屏 54/55/56、52/53/54），占位数 0，不误报。
 *
 * 为什么按屏幕纵坐标而不是 DOM 顺序：时间线是虚拟列表，虚拟区与末尾真实渲染区会同时挂在
 * 页面上，DOM 顺序不是视觉顺序（第 3 轮踩过这个坑）。
 */
const project = makeSeedProject("gap-marker");
const ROUNDS = 60;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "gap marker", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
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

test.describe("短会话", () => {
	// 会话头和两组问答，沿用长会话的编号与父子关系。
	test.use({ seedSessionFiles: [{ projectPath: project.path, entries: entries.slice(0, 5) }] });
	test("只有两轮时上翻仍显示全部问答，不补空页", async ({ window, app }) => {
		test.setTimeout(120_000);
		const main = await app.browserWindow(window);
		expect(await main.evaluate((win) => win.isVisible())).toBe(false);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		const session = window.getByRole("button", { name: /^gap marker/ }).first();
		if (!(await session.isVisible())) await window.locator(".conversation", { hasText: project.name }).first().click();
		await session.click();
		const timeline = window.locator(".message-timeline").first();
		const check = async () => {
			await expect(timeline.locator("article.user-turn")).toHaveCount(2);
			for (const i of [1, 2]) {
				await expect(timeline.getByText("第 " + i + " 问：继续", { exact: true })).toBeInViewport();
				await expect(timeline.getByText("第 " + i + " 轮回答")).toBeInViewport();
			}
			await expect(timeline.locator('[data-run-kind="gap"], [aria-busy="true"]')).toHaveCount(0);
		};
		await check();
		await timeline.hover();
		await window.mouse.wheel(0, -600);
		await window.waitForTimeout(1500);
		await check();
	});
});

type Snapshot = { turns: number[]; gaps: Array<{ top: number }>; violations: string[] };

/** 一次取全：视口内的提问（序号 + 纵坐标）与占位（纵坐标），并按纵坐标判断两条规则。 */
const snapshot = (timeline: import("@playwright/test").Locator): Promise<Snapshot> =>
	timeline.evaluate((node) => {
		const view = node.getBoundingClientRect();
		const inside = (box: DOMRect) => box.height > 0 && box.bottom > view.top + 1 && box.top < view.bottom - 1;
		const turns: Array<{ top: number; value: number }> = [];
		for (const row of Array.from(node.querySelectorAll("article.user-turn"))) {
			const box = row.getBoundingClientRect();
			if (!inside(box)) continue;
			const match = (row.textContent ?? "").match(/第\s*(\d+)\s*问/);
			if (!match) continue;
			turns.push({ top: box.top, value: Number(match[1]) });
		}
		turns.sort((left, right) => left.top - right.top);
		const gaps = Array.from(node.querySelectorAll('[data-run-kind="gap"]'))
			.map((row) => row.getBoundingClientRect())
			.filter(inside)
			.map((box) => ({ top: box.top }));
		const violations: string[] = [];
		for (let index = 1; index < turns.length; index += 1) {
			const above = turns[index - 1];
			const below = turns[index];
			const delta = Math.abs(below.value - above.value);
			if (delta <= 1) continue;
			const between = gaps.some((gap) => gap.top > above.top - 1 && gap.top < below.top + 1);
			if (!between) violations.push("第 " + above.value + " 问与第 " + below.value + " 问之间跳号却没占位");
		}
		for (const gap of gaps) {
			let above: { top: number; value: number } | null = null;
			let below: { top: number; value: number } | null = null;
			for (const turn of turns) {
				if (turn.top < gap.top) above = turn;
				else if (!below) below = turn;
			}
			if (above && below && Math.abs(below.value - above.value) <= 1) {
				violations.push("第 " + above.value + " 问与第 " + below.value + " 问紧邻却画了占位");
			}
		}
		return { turns: turns.map((turn) => turn.value), gaps, violations };
	});

test("a gap marker sits exactly between two non adjacent stretches", async ({ window }) => {
	test.setTimeout(300_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^gap marker/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	// 先把早期页加载进「已展开历史」。
	for (let step = 0; step < 2; step += 1) {
		await timeline.evaluate((node) => {
			node.scrollTop = Math.max(0, node.scrollTop - node.clientHeight * 0.9);
		});
		await window.waitForTimeout(1200);
	}

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	// 刻度只覆盖已加载的那部分消息，数量随滚动变化：取靠后的倒数第 5 根，落到与早期页不相邻的一段。
	await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBeGreaterThan(10);
	const tickCount = await ticks.count();
	await ticks.nth(Math.max(1, tickCount - 5)).click();
	await window.waitForTimeout(2500);

	const shots = [await snapshot(timeline)];
	for (let step = 0; step < 2; step += 1) {
		await timeline.evaluate((node) => {
			node.scrollTop = Math.max(0, node.scrollTop - node.clientHeight * 0.9);
		});
		await window.waitForTimeout(1200);
		shots.push(await snapshot(timeline));
	}

	const violations = shots.flatMap((shot) => shot.violations);
	expect(violations, "占位与跳号不匹配：" + JSON.stringify(violations) + "；各屏现场 " + JSON.stringify(shots.map((shot) => ({ turns: shot.turns, gaps: shot.gaps.length })))).toEqual([]);

	// 只要现场里出现过「序号差大于 1 的相邻行」，就一定得有过占位。
	const widest = shots.flatMap((shot) => {
		const out: number[] = [];
		for (let index = 1; index < shot.turns.length; index += 1) out.push(Math.abs(shot.turns[index] - shot.turns[index - 1]));
		return out;
	});
	process.stdout.write("[gap-marker] " + JSON.stringify(shots.map((shot) => ({ turns: shot.turns, gaps: shot.gaps.length }))) + " maxDelta=" + Math.max(0, ...widest) + "\n");
	expect(widest.length, "一屏都没数到两行提问，没法判").toBeGreaterThan(0);
	if (widest.some((delta) => delta > 1)) {
		expect(
			shots.some((shot) => shot.gaps.length > 0),
			"出现了跳号却全程没画占位；现场 " + JSON.stringify(shots.map((shot) => shot.turns)),
		).toBe(true);
	}
});

/**
 * 用户原话「时间线又乱了」的最直接判据：**从最上面一路翻到最下面，每一屏的轮次序号必须单调递增**。
 *
 * 与上面那条的区别：
 * - 上面那条只验「跳号时必须画占位」，且只看三屏；
 * - 这条按视口高度推进滚动位置并采样，不模拟滚轮输入；
 *   1. 同一屏内轮次严格递增；
 *   2. 向下滚时相邻屏允许重叠，比较两屏第一条可见轮次是否倒退。
 *
 * 跳号本身不算乱——历史是按页补的，中间确实可能缺一段；缺一段时必须有占位，
 * 这是上面那条守的。这条守的是「顺序」本身。
 */
test("从最上面一路翻到最下面：全程序号单调递增、不倒退", async ({ window }) => {
	test.setTimeout(420_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^gap marker/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	// 先到顶：可能是补页推进的，所以按「不再往上走且高度也不变」判停。
	let prevTop = Number.POSITIVE_INFINITY;
	let prevHeight = 0;
	for (let step = 0; step < 300; step += 1) {
		const now = await timeline.evaluate((node) => ({ top: node.scrollTop, height: node.scrollHeight }));
		if (now.top <= 2) break;
		if (step > 0 && now.top >= prevTop && now.height <= prevHeight + 4) break;
		prevTop = now.top;
		prevHeight = now.height;
		await timeline.evaluate((node) => {
			node.scrollTop = Math.max(0, node.scrollTop - node.clientHeight * 1.5);
		});
		await window.waitForTimeout(120);
	}

	// 再一路往下，逐屏采样。
	let lastFirstTurn: number | undefined;
	let greatestSeen = -1;
	const violations: string[] = [];
	for (let step = 0; step < 300; step += 1) {
		const shot = await snapshot(timeline);
		if (shot.turns.length > 1) {
			for (let index = 1; index < shot.turns.length; index += 1) {
				if (shot.turns[index] <= shot.turns[index - 1]) {
					violations.push("屏内序号不是递增：" + shot.turns.join(","));
					break;
				}
			}
		}
		const first = shot.turns[0];
		// 相邻视口允许重叠。比较首行才能识别向下滚动时的回退。
		const previousFirst = lastFirstTurn;
		if (first !== undefined && previousFirst !== undefined && first < previousFirst) {
			violations.push("往回退了：上一屏从第 " + previousFirst + " 问开始，这一屏从第 " + first + " 问开始");
		}
		if (first !== undefined) lastFirstTurn = first;
		const greatest = shot.turns[shot.turns.length - 1];
		if (greatest !== undefined) greatestSeen = Math.max(greatestSeen, greatest);
		const geometry = await timeline.evaluate((node) => ({
			top: node.scrollTop,
			dist: node.scrollHeight - node.scrollTop - node.clientHeight,
			view: node.clientHeight,
		}));
		if (geometry.dist <= 2) break;
		await timeline.evaluate((node) => {
			node.scrollTop = Math.min(node.scrollHeight - node.clientHeight, node.scrollTop + node.clientHeight * 0.9);
		});
		await window.waitForTimeout(140);
	}

	process.stdout.write("[monotonic] 最后一屏从第 " + (lastFirstTurn ?? "?") + " 问开始；最晚见到第 " + greatestSeen + " 问；违规 " + violations.length + " 条\n");
	expect(violations, "顺序乱了：" + JSON.stringify(violations.slice(0, 5))).toHaveLength(0);
	expect(greatestSeen, "一路翻下来应至少见到较后的轮次").toBeGreaterThan(1);
});
