const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const realData = "C:/Users/15066212pp/AppData/Roaming/PiDeck";
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=" + realData], env, timeout: 120000 });
	const win = await app.firstWindow({ timeout: 120000 });
	await win.waitForTimeout(6000);
	await win.locator(".conversation").nth(0).click();
	await win.waitForTimeout(5000);

	const tl = win.locator(".message-timeline").first();
	const geo = () => tl.evaluate((n) => ({ top: Math.round(n.scrollTop), max: Math.round(n.scrollHeight - n.clientHeight), h: Math.round(n.scrollHeight), v: Math.round(n.clientHeight) }));

	// A. 到底静置：滑条长度不许变、不许出现「加载中」
	await tl.evaluate((n) => {
		n.scrollTop = n.scrollHeight;
	});
	await win.waitForTimeout(1500);
	await tl.evaluate((n) => {
		n.scrollTop = n.scrollHeight;
	});
	const a1 = await geo();
	await win.waitForTimeout(4000);
	const a2 = await geo();
	const spinner = await win.locator("text=加载中").count();
	console.log("[A] bottom before=" + JSON.stringify(a1) + " after=" + JSON.stringify(a2) + " spinner=" + spinner);

	// B. 从底往上滚 20 步：视口空白 + 高度抖动
	const blanks = [];
	const hs = [];
	for (let i = 0; i < 20; i += 1) {
		const scan = await tl.evaluate((node) => {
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
			return { worst, h: Math.round(node.scrollHeight) };
		});
		blanks.push(scan.worst);
		hs.push(scan.h);
		await tl.evaluate((n) => {
			n.dispatchEvent(new WheelEvent("wheel", { deltaY: -620, bubbles: true }));
			n.scrollTop = Math.max(0, n.scrollTop - 620);
		});
		await win.waitForTimeout(500);
	}
	console.log("[B] up20 blanks=" + JSON.stringify(blanks));
	console.log("[B] up20 heights=" + JSON.stringify(hs));
	await win.screenshot({ path: "test-results/real/B-after-up20.png", timeout: 90000 }).catch(() => {});

	// C. 跳转：点导轨中部刻度
	const rails = await win.evaluate(() => document.querySelectorAll(".outline-hover [data-slot='preview-rail-item'], [data-rail-index]").length);
	console.log("[C] railItems=" + rails);
	await app.close();
})().catch((e) => console.log("[real] ERR " + e.message));
