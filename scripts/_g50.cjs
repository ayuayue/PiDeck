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
		await win.waitForTimeout(2000);
	}
	const convs = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el, i) => ({ i, name: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 10) })));
	const t = convs.find((c) => c.name.includes("bug组0"));
	await win.locator(".conversation").nth(t.i).click();
	await win.waitForTimeout(12000);
	const tl = win.locator(".message-timeline").first();
	const railSel = ".outline-hover [data-slot='preview-rail-item']";
	const railCount = await win.evaluate((s2) => document.querySelectorAll(s2).length, railSel);
	// 跳到第 50 轮：导轨按比例（共 488 轮、31 根刻度）
	const targetIdx = Math.max(1, Math.round((railCount * 50) / 488));
	await win
		.locator(railSel)
		.nth(targetIdx)
		.click({ force: true })
		.catch(() => {});
	await win.waitForTimeout(3000);
	const anchorPos = () =>
		tl.evaluate((node) => {
			const view = node.getBoundingClientRect();
			const rows = Array.from(node.querySelectorAll("article.user-turn"))
				.filter((el) => {
					const b = el.getBoundingClientRect();
					return b.bottom > view.top + 1 && b.top < view.bottom - 1;
				})
				.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
			const first = rows[0];
			const m = first ? /(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})/.exec(first.textContent || "") : null;
			return { h: Math.round(node.scrollHeight), top: Math.round(node.scrollTop), anchorTop: first ? Math.round(first.getBoundingClientRect().top - view.top) : null, anchor: m ? m[1] + "/" + m[2] + " " + m[3] + ":" + m[4] : "-", rows: rows.length };
		});
	console.log("[g50] jumped " + JSON.stringify(await anchorPos()));
	await win.screenshot({ path: "test-results/real/g50-jump.png", timeout: 90000 }).catch(() => {});
	// 上滚 8 步，每步记录锚点位移（视角稳定性）
	const ups = [];
	for (let i = 0; i < 8; i++) {
		const b = await anchorPos();
		await tl.evaluate((n) => {
			n.dispatchEvent(new WheelEvent("wheel", { deltaY: -700, bubbles: true }));
			n.scrollTop = Math.max(0, n.scrollTop - 700);
		});
		await win.waitForTimeout(800);
		const a = await anchorPos();
		ups.push({ step: i, dTop: a.anchorTop === null || b.anchorTop === null ? null : a.anchorTop - b.anchorTop, hDelta: a.h - b.h, from: b.anchor, to: a.anchor });
	}
	console.log("[g50] up8=" + JSON.stringify(ups));
	// 再下滚 8 步
	const downs = [];
	for (let i = 0; i < 8; i++) {
		const b = await anchorPos();
		await tl.evaluate((n) => {
			n.dispatchEvent(new WheelEvent("wheel", { deltaY: 700, bubbles: true }));
			n.scrollTop = Math.min(n.scrollHeight, n.scrollTop + 700);
		});
		await win.waitForTimeout(800);
		const a = await anchorPos();
		downs.push({ step: i, dTop: a.anchorTop === null || b.anchorTop === null ? null : a.anchorTop - b.anchorTop, hDelta: a.h - b.h, from: b.anchor, to: a.anchor });
	}
	console.log("[g50] down8=" + JSON.stringify(downs));
	await win.screenshot({ path: "test-results/real/g50-after.png", timeout: 90000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[g50] ERR " + e.message));
