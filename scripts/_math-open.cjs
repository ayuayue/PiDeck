const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=C:/tmp/pideck-copy"], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	await win.waitForTimeout(8000);
	// 先切到「聊天」标签，确保会话列表全在
	const convs = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el, i) => ({ i, name: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 20) })));
	console.log("[list] " + JSON.stringify(convs));
	const target = convs.find((c) => c.name.includes("数学组"));
	if (!target) {
		console.log("[list] 没找到数学组0");
		await app.close();
		return;
	}
	await win.locator(".conversation").nth(target.i).click();
	await win.waitForTimeout(9000);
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
	const g0 = await geo();
	console.log("[math] opened " + JSON.stringify(g0));
	await win.screenshot({ path: "test-results/real/math-open.png", timeout: 90000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[list] ERR " + e.message));
