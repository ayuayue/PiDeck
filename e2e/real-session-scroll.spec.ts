import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 使用指定的只读会话副本；未指定时使用仓库样本。
 *
 * 用户报的三件事，逐条量：
 *  1) 明明已经在最底部，却显示「加载中…」，加载完像被撤回；
 *  2) 滑动条长度随「加载/撤回」反复变长变短；
 *  3) 一滚动界面乱跳、轮次不连续。
 */
const project = makeSeedProject("real-session");
const sourceFile = process.env.PIDECK_REAL_SESSION_FILE;
const file = path.join(__dirname, "fixtures", "real-session.jsonl");
const entries: unknown[] = sourceFile
	? []
	: [
			{ type: "session", version: 3, id: "header", parentId: null, name: "real session", cwd: project.path, timestamp: "2026-11-27T02:00:00.000Z" },
			...fs
				.readFileSync(file, "utf8")
				.split(/\r?\n/)
				.filter(Boolean)
				.map((line) => JSON.parse(line) as unknown),
		];

test.use({ e2eWindowMode: "hidden", seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries, sourceFile }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("真实会话：贴底不加载、滑动条长度稳定、上下滚动不跳", async ({ window, app }) => {
	test.setTimeout(600_000);
	const main = await app.browserWindow(window);
	expect(await main.evaluate((win) => win.isVisible())).toBe(false);
	const capture = async (name: string) => {
		const bytes = await main.evaluate(async (win) => (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString("base64"));
		expect(bytes.length).toBeGreaterThan(500);
		fs.writeFileSync(test.info().outputPath(name + ".png"), Buffer.from(bytes, "base64"));
	};
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 120_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 30_000 });
	const sessionButton = sourceFile
		? window
				.getByRole("button")
				.filter({ has: window.locator("strong"), hasNotText: project.name })
				.last()
		: window.getByRole("button", { name: /^real session/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.evaluate((el: HTMLElement) => el.click());
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 120_000 });
	await expect(timeline.locator("article.user-turn").last()).toBeAttached({ timeout: 60_000 });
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
	// 首屏字体和虚拟行完成测量后再计时；不再二次写 scrollTop 掩盖脱底。
	await timeline.evaluate(async (node) => {
		await document.fonts.ready;
		const start = performance.now();
		let changed = start;
		let height = node.scrollHeight;
		while (performance.now() - changed < 1200) {
			if (performance.now() - start > 5000) throw new Error("首屏高度持续变化");
			await new Promise(requestAnimationFrame);
			if (height !== node.scrollHeight) {
				height = node.scrollHeight;
				changed = performance.now();
			}
		}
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
	await capture("at-bottom");

	expect.soft(Math.abs(afterIdle.top - afterIdle.max), "贴底时滑动条必须真的在底部").toBeLessThanOrEqual(4);
	expect(Math.abs(afterIdle.h - beforeIdle.h), "贴底静置 4 秒，内容高度不该变（滑条长度乱变的根源）").toBeLessThanOrEqual(8);
	expect(spinner, "贴底时不该出现「加载中」").toBe(0);

	// 2) 从底往上滚 60 步：轮次行必须连续覆盖视口（无大空白），且高度不反复抖动
	const worstBlanks: number[] = [];
	const originalTail = Number(await timeline.locator("article.user-turn").last().getAttribute("data-turn-index"));
	// 总高度随滑窗平移而变化。直接检查每个视口里的正文覆盖，避免把短页误判成空白。
	const checkCoverage = async (direction: string, step: number) => {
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
			return {
				center:
					worst > 150
						? document
								.elementsFromPoint(view.left + view.width / 2, view.top + view.height / 2)
								.filter((el) => node.contains(el))
								.slice(0, 7)
								.map((el) => [el.tagName, el.classList[0], el.getAttribute("data-run-kind")])
						: undefined,
				rows: worst > 150 ? Array.from(node.querySelectorAll<HTMLElement>("[data-virtual-run-id], [data-solid-run-id]")).map((el) => [el.dataset.index ?? "s", Math.round(el.getBoundingClientRect().top - view.top), el.offsetHeight, el.childElementCount]) : undefined,
				worst,
				h: Math.round(node.scrollHeight),
				top: Math.round(node.scrollTop),
			};
		});
		worstBlanks.push(scan.worst);
		expect(scan.worst, direction + step + ": " + JSON.stringify(scan)).toBeLessThanOrEqual(150);
	};
	for (let i = 0; i < 60; i += 1) {
		await checkCoverage("up", i);
		await timeline.evaluate((node) => {
			node.dispatchEvent(new WheelEvent("wheel", { deltaY: -600, bubbles: true }));
			node.scrollTop = Math.max(0, node.scrollTop - 600);
		});
		await window.waitForTimeout(500);
	}
	await capture("after-up-60");
	const tail = Number(await timeline.locator("article.user-turn").last().getAttribute("data-turn-index"));
	expect(tail).toBeLessThan(originalTail);
	let returned = false;
	// 各页高度不同，返回所需步数不一定与上翻相同。另设停滞和总步数上限。
	let previousPosition = "";
	let stalled = 0;
	for (let i = 0; i < 120; i++) {
		await checkCoverage("down", i);
		const view = await timeline.evaluate((node) => {
			const box = node.getBoundingClientRect();
			const turns = Array.from(node.querySelectorAll("article.user-turn"))
				.filter((el) => {
					const r = el.getBoundingClientRect();
					return r.bottom > box.top && r.top < box.bottom;
				})
				.map((el) => Number(el.getAttribute("data-turn-index")));
			const bottom = node.scrollHeight - node.scrollTop - node.clientHeight < 4;
			const latest = Number(Array.from(node.querySelectorAll("article.user-turn")).at(-1)?.getAttribute("data-turn-index"));
			node.dispatchEvent(new WheelEvent("wheel", { deltaY: 600, bubbles: true }));
			node.scrollTop += 600;
			return { top: Math.round(node.scrollTop), turns, latest, bottom, height: node.scrollHeight };
		});
		const position = [view.latest, view.top, view.height].join(":");
		stalled = position === previousPosition ? stalled + 1 : 0;
		previousPosition = position;
		expect(stalled, "反向翻页停在 " + position).toBeLessThan(12);
		expect(view.turns.every((v, j, a) => !j || v === a[j - 1] + 1)).toBe(true);
		if (view.latest === originalTail && view.bottom) {
			returned = true;
			break;
		}
		if (i % 5 === 0) console.log("down", i, JSON.stringify(view));
		await window.waitForTimeout(350);
	}
	expect(returned, "反向滚动必须能返回末轮 " + originalTail).toBe(true);
	await capture("after-return");

	console.log("[coverage]", { originalTail, tail, worstBlank: Math.max(...worstBlanks), samples: worstBlanks.length });
	console.log("[real] open_ms=" + (Date.now() - opened));
});
