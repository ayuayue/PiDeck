const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=C:/tmp/pideck-copy"], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	await win.waitForTimeout(8000);
	const more = win.getByText("查看更多", { exact: false }).first();
	if (await more.count()) {
		await more.click().catch(() => {});
		await win.waitForTimeout(2500);
	}
	const convs = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el, i) => ({ i, name: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 18) })));
	console.log("[x] convs=" + JSON.stringify(convs));
	const t = convs.find((c) => c.name.includes("数学组"));
	if (!t) {
		console.log("[x] 还没有数学组0");
		await app.close();
		return;
	}
	await win.locator(".conversation").nth(t.i).click();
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
	const g0 = await geo();
	console.log("[x] opened " + JSON.stringify(g0));
	await win.screenshot({ path: "test-results/real/math-open.png", timeout: 120000 }).catch(() => {});
	const railSel = ".outline-hover [data-slot='preview-rail-item']";
	const railCount = await win.evaluate((s2) => document.querySelectorAll(s2).length, railSel);
	const ops = [];
	for (let step = 0; step < 24; step += 1) {
		const kind = ["up", "down", "rail", "bottom"][step % 4];
		if (kind === "up")
			await tl.evaluate((n) => {
				n.dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true }));
				n.scrollTop = Math.max(0, n.scrollTop - 900);
			});
		else if (kind === "down")
			await tl.evaluate((n) => {
				n.dispatchEvent(new WheelEvent("wheel", { deltaY: 900, bubbles: true }));
				n.scrollTop = Math.min(n.scrollHeight, n.scrollTop + 900);
			});
		else if (kind === "bottom")
			await tl.evaluate((n) => {
				n.scrollTop = n.scrollHeight;
			});
		else if (railCount > 2)
			await win
				.locator(railSel)
				.nth(1 + (step % Math.max(1, railCount - 2)))
				.click({ force: true })
				.catch(() => {});
		await win.waitForTimeout(650);
		const g = await geo();
		const b = await blank();
		ops.push(kind + ":" + g.top + "/b" + b + "/h" + g.h);
	}
	console.log("[x] ops=" + JSON.stringify(ops));
	const worst = Math.max(...ops.map((o) => Number(o.split("/b")[1].split("/")[0])));
	console.log("[x] railItems=" + railCount + " worst_blank=" + worst);
	await win.screenshot({ path: "test-results/real/math-after-combo.png", timeout: 120000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[x] ERR " + e.message));
