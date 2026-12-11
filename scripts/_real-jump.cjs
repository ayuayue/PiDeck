const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=C:/tmp/pideck-copy"], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	await win.waitForTimeout(8000);
	await win.locator(".conversation").nth(0).click();
	await win.waitForTimeout(6000);
	const tl = win.locator(".message-timeline").first();
	const geo = () => tl.evaluate((n) => ({ top: Math.round(n.scrollTop), max: Math.round(n.scrollHeight - n.clientHeight), h: Math.round(n.scrollHeight) }));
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

	// 导轨：悬停出刻度再点
	const railCount = await win.evaluate(() => document.querySelectorAll(".outline-hover [data-slot='preview-rail-item']").length);
	console.log("[jump] railItems=" + railCount);

	// 跳转：点第 1/3 处的刻度
	const idx = Math.max(1, Math.floor(railCount / 3));
	const item = win.locator(".outline-hover [data-slot='preview-rail-item']").nth(idx);
	if (await item.count()) {
		await item.click({ force: true });
		await win.waitForTimeout(2500);
		const g = await geo();
		const b = await blank();
		console.log("[jump] after rail#" + idx + " " + JSON.stringify(g) + " blank=" + b);
		await win.screenshot({ path: "test-results/real/jump-rail.png", timeout: 80000 }).catch(() => {});

		// 组合：跳转后立刻滚动
		const before = await geo();
		for (let i = 0; i < 6; i += 1) {
			await tl.evaluate((n) => {
				n.dispatchEvent(new WheelEvent("wheel", { deltaY: -700, bubbles: true }));
				n.scrollTop = Math.max(0, n.scrollTop - 700);
			});
			await win.waitForTimeout(350);
		}
		const after = await geo();
		const b2 = await blank();
		console.log("[combo] jump+scroll before=" + JSON.stringify(before) + " after=" + JSON.stringify(after) + " blank=" + b2);
		await win.screenshot({ path: "test-results/real/combo.png", timeout: 80000 }).catch(() => {});
	} else {
		console.log("[jump] 没有刻度可点");
	}
	await app.close();
})().catch((e) => console.log("[jump] ERR " + e.message));
