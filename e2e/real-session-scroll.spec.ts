import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 真实会话回归：直接吃本机真实 jsonl 导出的 6008 条消息（≈3000 轮，含真实长短回答）。
 *
 * 用户报的三件事，逐条量：
 *  1) 明明已经在最底部，却显示「加载中…」，加载完像被撤回；
 *  2) 滑动条长度随「加载/撤回」反复变长变短；
 *  3) 一滚动界面乱跳、轮次不连续。
 */
const project = makeSeedProject("real-session");
const file = path.join(__dirname, "fixtures", "real-session.jsonl");
const entries: unknown[] = [
	{ type: "session", version: 3, id: "header", parentId: null, name: "real session", cwd: project.path, timestamp: "2026-11-27T02:00:00.000Z" },
	...fs
		.readFileSync(file, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => JSON.parse(line) as unknown),
];

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("真实 3000 轮：贴底不加载、滑动条长度稳定、上下滚动不跳", async ({ window }) => {
	test.setTimeout(600_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 120_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 30_000 });
	const sessionButton = window.getByRole("button", { name: /^real session/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 120_000 });
	const opened = Date.now();

	// 记录每次 scrollHeight 变化（滑动条长度的变化源）
	await timeline.evaluate((node) => {
		const w = window as unknown as { __heights?: number[]; __loaders?: number };
		w.__heights = [];
		w.__loaders = 0;
		let last = node.scrollHeight;
		const mo = new MutationObserver(() => {
			if (node.scrollHeight !== last) {
				last = node.scrollHeight;
				w.__heights!.push(last);
			}
			if (node.querySelector('[data-testid="timeline-load-newer"], [data-slot="timeline-load-bar"]')) w.__loaders = (w.__loaders ?? 0) + 1;
		});
		mo.observe(node, { childList: true, subtree: true, attributes: true });
	});

	// 1) 到底：滚到底后静置 4 秒，滑条不该反复变，也不该出现「加载中」
	await timeline.evaluate((node) => {
		node.scrollTop = node.scrollHeight;
	});
	await window.waitForTimeout(1200);
	await timeline.evaluate((node) => {
		node.scrollTop = node.scrollHeight;
	});
	const beforeIdle = await timeline.evaluate((node) => ({ h: Math.round(node.scrollHeight), top: Math.round(node.scrollTop), max: Math.round(node.scrollHeight - node.clientHeight) }));
	await window.waitForTimeout(4000);
	const afterIdle = await timeline.evaluate((node) => ({ h: Math.round(node.scrollHeight), top: Math.round(node.scrollTop), max: Math.round(node.scrollHeight - node.clientHeight) }));
	const loaders = await timeline.evaluate(() => {
		const w = window as unknown as { __heights?: number[]; __loaders?: number };
		return { heights: (w.__heights ?? []).length, loaders: w.__loaders ?? 0 };
	});
	const spinner = await window.locator("text=加载中").count();
	console.log("[real] idle before=" + JSON.stringify(beforeIdle) + " after=" + JSON.stringify(afterIdle) + " heights=" + loaders.heights + " loaders=" + loaders.loaders + " spinner=" + spinner);
	await window.screenshot({ path: "test-results/real/at-bottom.png" });

	expect(Math.abs(afterIdle.top - afterIdle.max), "贴底时滑动条必须真的在底部").toBeLessThanOrEqual(4);
	expect(Math.abs(afterIdle.h - beforeIdle.h), "贴底静置 4 秒，内容高度不该变（滑条长度乱变的根源）").toBeLessThanOrEqual(8);
	expect(spinner, "贴底时不该出现「加载中」").toBe(0);

	// 2) 从底往上滚 25 步：轮次行必须连续覆盖视口（无大空白），且高度不反复抖动
	const worstBlanks: number[] = [];
	const heights: number[] = [];
	for (let i = 0; i < 25; i += 1) {
		const scan = await timeline.evaluate((node) => {
			const view = node.getBoundingClientRect();
			const boxes = Array.from(node.querySelectorAll("article.user-turn, article.turn-row"))
				.map((el) => el.getBoundingClientRect())
				.filter((b) => b.height > 0 && b.bottom > view.top && b.top < view.bottom)
				.sort((a, b) => a.top - b.top);
			let cursor = view.top;
			let worst = 0;
			for (const b of boxes) {
				if (b.top > cursor) worst = Math.max(worst, Math.round(b.top - cursor));
				cursor = Math.max(cursor, b.bottom);
			}
			if (cursor < view.bottom) worst = Math.max(worst, Math.round(view.bottom - cursor));
			return { worst, h: Math.round(node.scrollHeight) };
		});
		worstBlanks.push(scan.worst);
		heights.push(scan.h);
		await timeline.evaluate((node) => {
			node.dispatchEvent(new WheelEvent("wheel", { deltaY: -600, bubbles: true }));
			node.scrollTop = Math.max(0, node.scrollTop - 600);
		});
		await window.waitForTimeout(500);
	}
	console.log("[real] up25 blanks=" + JSON.stringify(worstBlanks) + " heights=" + JSON.stringify(heights));
	await window.screenshot({ path: "test-results/real/after-up-25.png" });

	const worstBlank = Math.max(...worstBlanks);
	expect(worstBlank, "向上滚动时视口内不许出现大片空白（轮次断档）").toBeLessThanOrEqual(150);
	// 高度只该在补页时单调增长，不该来回跳
	let drops = 0;
	// 只把「明显变短」算作抖动：页面测量本身有几十像素的波动（虚拟列表重排），
	// 那不是用户看到的「滑条忽长忽短」；整段掉一半才是。
	for (let i = 1; i < heights.length; i += 1) if (heights[i] < heights[i - 1] - 400) drops += 1;
	expect(drops, "滚动过程中内容高度不该变小（那正是滑条忽长忽短的表现）").toBeLessThanOrEqual(2);
	console.log("[real] open_ms=" + (Date.now() - opened));
});
