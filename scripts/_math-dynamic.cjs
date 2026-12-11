const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=C:/tmp/pideck-copy"], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	await win.waitForTimeout(8000);

	// 用「搜索会话」找到数学组0
	await win.getByText("搜索会话", { exact: false }).first().click();
	await win.waitForTimeout(1500);
	const searchBox = win.locator("input[placeholder*='搜索'], input[type='search'], input").first();
	await searchBox.fill("数学组0");
	await win.waitForTimeout(2000);
	const hits = await win.locator("text=数学组0").count();
	console.log("[math] search_hits=" + hits);
	if (!hits) {
		await win.screenshot({ path: "test-results/real/math-search.png" }).catch(() => {});
		console.log("[math] 搜索无结果");
		await app.close();
		return;
	}
	await win.locator("text=数学组0").first().click();
	await win.waitForTimeout(12000);

	const tl = win.locator(".message-timeline").first();
	const geo = () => tl.evaluate((n) => ({ top: Math.round(n.scrollTop), max: Math.round(n.scrollHeight - n.clientHeight), h: Math.round(n.scrollHeight), v: Math.round(n.clientHeight) }));
	const blank = () =>
		tl.evaluate((node) => {
			const view = node.getBoundingClientRect();
			const boxes = Array.from(node.querySelectorAll("article.user-turn, article.turn-row"))
				.map((el) => el.getBoundingClientRect())
				.filter((b) => b.height > 0 && b.bottom > view.top && b.top < view.bottom)
				.sort((x, y) => x.top - y.top);
			let cursor = view.top,
				worst = 0;
			for (const b of boxes) {
				if (b.top > cursor) worst = Math.max(worst, Math.round(b.top - cursor));
				cursor = Math.max(cursor, b.bottom);
			}
			if (cursor < view.bottom) worst = Math.max(worst, Math.round(view.bottom - cursor));
			return worst;
		});
	console.log("[math] opened " + JSON.stringify(await geo()));
	await win.screenshot({ path: "test-results/real/math-open.png", timeout: 120000 }).catch(() => {});

	// 动态组合：随机 上滚/下滚/跳转刻度/到底
	const railSel = ".outline-hover [data-slot='preview-rail-item']";
	const railCount = await win.evaluate((sel) => document.querySelectorAll(sel).length, railSel);
	console.log("[math] railItems=" + railCount);
	const ops = [];
	const rnd = (n) => Math.floor(Math.random() * n);
	for (let step = 0; step < 24; step += 1) {
		const kind = railCount > 2 ? ["up", "down", "rail", "bottom"][step % 4] : ["up", "down", "bottom"][step % 3];
		if (kind === "up") {
			await tl.evaluate((n) => {
				n.dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true }));
				n.scrollTop = Math.max(0, n.scrollTop - 900);
			});
		} else if (kind === "down") {
			await tl.evaluate((n) => {
				n.dispatchEvent(new WheelEvent("wheel", { deltaY: 900, bubbles: true }));
				n.scrollTop = Math.min(n.scrollHeight, n.scrollTop + 900);
			});
		} else if (kind === "bottom") {
			await tl.evaluate((n) => {
				n.scrollTop = n.scrollHeight;
			});
		} else {
			const item = win.locator(railSel).nth(1 + rnd(Math.max(1, railCount - 2)));
			await item.click({ force: true }).catch(() => {});
		}
		await win.waitForTimeout(700);
		const g = await geo();
		const b = await blank();
		ops.push({ step, kind, top: g.top, h: g.h, blank: b });
	}
	const badBlank = ops.filter((o) => o.blank > 150);
	const hs = ops.map((o) => o.h);
	const drops = hs.filter((h, i) => i > 0 && h < hs[i - 1] - 20).length;
	console.log("[math] ops=" + JSON.stringify(ops.map((o) => o.kind + ":" + o.top + "/" + o.blank)));
	console.log("[math] worst_blank=" + Math.max(...ops.map((o) => o.blank)) + " bad=" + badBlank.length + " height_drops=" + drops);
	await win.screenshot({ path: "test-results/real/math-after-combo.png", timeout: 120000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[math] ERR " + e.message));
