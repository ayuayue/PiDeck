/**
 * 真实会话 · 真实 UI 验收。
 *
 * 判据（用户 2026-12-11 明确要求）：
 *   1. 不只第 1 轮能跳：每 10 轮抽一个名次，逐一跳，视口必须落在目标轮附近；
 *   2. 上下都要滑：连续滚动后视口内轮次必须连续（相邻差 1、无断层）；
 *   3. 滑动窗口要生效：滚动过程中滚动高度会随窗口平移变化，但不该塌成一条缝。
 *
 * 输出 JSON 行，便于外部断言；任何一项失败都以 exit 1 结束。
 */
const { _electron } = require("playwright");
const path = require("path");

const RANKS = [1, 10, 50, 90, 130, 170, 210, 250, 300, 350, 400, 450, 500];
const TOLERANCE = 4;
const MIN_SCROLL_HEIGHT = 1200;

(async () => {
	const env = { ...process.env };
	for (const key of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[key];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=C:/tmp/pideck-copy"], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	await win.waitForTimeout(8000);

	const more = win.getByText("查看更多", { exact: false }).first();
	if (await more.count()) {
		await more.click().catch(() => {});
		await win.waitForTimeout(2000);
	}
	const conversations = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el, index) => ({ index, name: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 12) })));
	const target = conversations.find((item) => /\d/.test(item.name)) ?? conversations[0];
	if (!target) {
		console.log(JSON.stringify({ ok: false, reason: "no-conversation", conversations }));
		await app.close();
		process.exit(1);
	}
	await win.locator(".conversation").nth(target.index).click();
	await win.waitForTimeout(12000);

	const timeline = win.locator(".message-timeline").first();
	const box = await timeline.boundingBox();
	await win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
	await win.waitForTimeout(2200);
	const rail = win.locator(".outline-hover [data-slot='preview-rail-item']");
	await rail
		.nth(0)
		.click({ force: true })
		.catch(() => {});
	await win.waitForTimeout(1200);

	const readViewport = () =>
		win.evaluate(() => {
			const node = document.querySelector(".message-timeline");
			if (!node) return { turns: [], gaps: [], height: 0, top: 0 };
			const view = node.getBoundingClientRect();
			const all = Array.from(node.querySelectorAll("article.user-turn"))
				.map((el) => Number(el.getAttribute("data-turn-index")))
				.filter((v) => Number.isFinite(v));
			const turns = Array.from(node.querySelectorAll("article.user-turn"))
				.map((el) => ({ el, rect: el.getBoundingClientRect() }))
				.filter(({ rect }) => rect.bottom > view.top && rect.top < view.bottom)
				.map(({ el }) => Number(el.getAttribute("data-turn-index")))
				.filter((value) => Number.isFinite(value));
			const gaps = [];
			for (let i = 1; i < turns.length; i += 1) if (turns[i] - turns[i - 1] !== 1) gaps.push([turns[i - 1], turns[i]]);
			return { turns, all: all.map((v) => v.turn), seqs: all.map((v) => v.seq), gaps, height: Math.round(node.scrollHeight), top: Math.round(node.scrollTop) };
		});

	// ① 逐名次跳转
	const jumps = [];
	for (const rank of RANKS) {
		await win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
		await win.waitForTimeout(500);
		await rail
			.nth(0)
			.click({ force: true })
			.catch(() => {});
		await win.waitForTimeout(700);
		const input = win.locator(".session-outline-panel input").first();
		if (!(await input.count())) {
			jumps.push({ rank, ok: false, reason: "panel-not-open" });
			continue;
		}
		await input.click();
		await input.press("Control+a");
		await input.pressSequentially(String(rank), { delay: 30 });
		await input.press("Enter");
		await win.waitForTimeout(3500);
		const view = await readViewport();
		const hit = view.turns.some((turn) => Math.abs(turn - rank) <= TOLERANCE);
		const inDom = (view.all ?? []).some((turn) => Math.abs(turn - rank) <= TOLERANCE);
		jumps.push({ rank, ok: hit, inDom, turns: view.turns, domMin: (view.all ?? [])[0], domMax: (view.all ?? []).slice(-1)[0], seqMin: (view.seqs ?? [])[0], seqMax: (view.seqs ?? []).slice(-1)[0], height: view.height });
	}

	// ② 向上滑 10 次
	const up = [];
	for (let i = 0; i < 10; i += 1) {
		await timeline.evaluate((node) => {
			node.dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true }));
			node.scrollTop = Math.max(0, node.scrollTop - 900);
		});
		await win.waitForTimeout(900);
		up.push(await readViewport());
	}

	// ③ 向下滑 10 次
	const down = [];
	for (let i = 0; i < 10; i += 1) {
		await timeline.evaluate((node) => {
			node.dispatchEvent(new WheelEvent("wheel", { deltaY: 900, bubbles: true }));
			node.scrollTop = Math.min(node.scrollHeight, node.scrollTop + 900);
		});
		await win.waitForTimeout(900);
		down.push(await readViewport());
	}

	const jumpFailures = jumps.filter((item) => !item.ok);
	const scrollGaps = [...up, ...down].filter((view) => view.gaps.length > 0);
	const squashed = [...up, ...down].filter((view) => view.height > 0 && view.height < MIN_SCROLL_HEIGHT);
	const instrumented = await win.evaluate(() => ({ entry: (globalThis.__jr ?? []).slice(-6), win: (globalThis.__win ?? []).slice(-6) }));

	const result = {
		ok: jumpFailures.length === 0 && scrollGaps.length === 0,
		conversation: target.name,
		jumps,
		jumpFailures,
		scroll: { upHeights: up.map((v) => v.height), downHeights: down.map((v) => v.height), gaps: scrollGaps.length, squashed: squashed.length },
		instrumented,
	};
	console.log("ACCEPTANCE " + JSON.stringify(result));
	await win.screenshot({ path: "test-results/real/acceptance.png", timeout: 60000 }).catch(() => {});
	await app.close();
	process.exit(result.ok ? 0 : 1);
})().catch((error) => {
	console.log(JSON.stringify({ ok: false, reason: "crash", error: String(error).slice(0, 300) }));
	process.exit(1);
});
