const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const data = "C:/tmp/pideck-copy";
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=" + data], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	await win.waitForTimeout(8000);
	const rows = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el) => (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30)));
	console.log("[copy] conversations=" + JSON.stringify(rows));
	if (!rows.length) {
		console.log("[copy] 副本侧栏为空");
		await app.close();
		return;
	}
	await win.locator(".conversation").nth(0).click();
	await win.waitForTimeout(6000);
	const tl = win.locator(".message-timeline").first();
	const geo = () => tl.evaluate((n) => ({ top: Math.round(n.scrollTop), max: Math.round(n.scrollHeight - n.clientHeight), h: Math.round(n.scrollHeight), v: Math.round(n.clientHeight) }));
	const g0 = await geo();
	console.log("[copy] opened h=" + g0.h + " v=" + g0.v + " max=" + g0.max);
	await win.screenshot({ path: "test-results/real/copy-open.png", timeout: 80000 }).catch(() => {});

	// A) 到底静置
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

	// B) 向上滚 20 步
	const blanks = [],
		hs = [];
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
		await win.waitForTimeout(450);
	}
	console.log("[B] blanks=" + JSON.stringify(blanks));
	console.log("[B] heights=" + JSON.stringify(hs));
	await win.screenshot({ path: "test-results/real/copy-after-up20.png", timeout: 80000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[copy] ERR " + e.message));
