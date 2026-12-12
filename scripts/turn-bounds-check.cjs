const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=C:/tmp/pideck-copy"], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	win.on("console", (m) => {
		const tx = m.text();
		if (/loadMore|jumpToRank|rank=/.test(tx)) console.log("[C] " + tx);
	});
	await win.waitForTimeout(8000);
	const more = win.getByText("查看更多", { exact: false }).first();
	if (await more.count()) {
		await more.click().catch(() => {});
		await win.waitForTimeout(2000);
	}
	const convs = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el, i) => ({ i, name: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 10) })));
	const t = convs.find((c) => c.name.includes("bug组0")) ?? convs.find((c) => /\d/.test(c.name)) ?? convs[0];
	if (!t) {
		console.log("[T] no conversation");
		await app.close();
		return;
	}
	await win.locator(".conversation").nth(t.i).click();
	await win.waitForTimeout(12000);
	const tl = win.locator(".message-timeline").first();
	const box = await tl.boundingBox();
	await win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
	await win.waitForTimeout(2200);
	const rail = win.locator(".outline-hover [data-slot='preview-rail-item']");
	const n = await rail.count();
	// 第 0 根刻度 = 展开完整目录面板（不是普通跳转）。
	await rail
		.nth(0)
		.click({ force: true })
		.catch(() => {});
	await win.waitForTimeout(1200);
	const panelInput = win.locator(".session-outline-panel input").first();
	const panelOpen = await panelInput.count();
	console.log("[T] panelInput=" + panelOpen);
	if (panelOpen) {
		await panelInput.fill("50");
		await panelInput.press("Enter");
	}
	await win.waitForTimeout(3000);
	const read = () =>
		win.evaluate(() => {
			const tlEl = document.querySelector(".message-timeline");
			const view = tlEl.getBoundingClientRect();
			const rows = Array.from(tlEl.querySelectorAll("article.user-turn")).filter((el) => {
				const b = el.getBoundingClientRect();
				return b.bottom > view.top && b.top < view.bottom;
			});
			const turns = rows.map((el) => Number(el.getAttribute("data-turn-index"))).filter((v) => Number.isFinite(v));
			const gaps = [];
			for (let i = 1; i < turns.length; i += 1) if (turns[i] - turns[i - 1] !== 1) gaps.push([turns[i - 1], turns[i]]);
			return { h: Math.round(tlEl.scrollHeight), turns, gaps };
		});
	console.log("[T] afterRail " + JSON.stringify(await read()));

	const panel = win.locator(".session-outline-panel input").first();
	const bounds = [];
	const totalText = await win
		.locator(".session-outline-panel")
		.first()
		.innerText()
		.catch(() => "");
	const totalMatch = /(\d+)\s*条/.exec(totalText);
	const lastTurn = totalMatch ? Number(totalMatch[1]) : undefined;
	for (const target of [1, lastTurn]) {
		if (!target) continue;
		await win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
		await win.waitForTimeout(600);
		await rail
			.nth(0)
			.click({ force: true })
			.catch(() => {});
		await win.waitForTimeout(800);
		await panel.click();
		await panel.press("Control+a");
		await panel.pressSequentially(String(target), { delay: 30 });
		await panel.press("Enter");
		await win.waitForTimeout(4000);
		const r = await read();
		bounds.push({ target, turns: r.turns, ok: r.turns.includes(target), h: r.h });
	}
	console.log("[T] bounds=" + JSON.stringify(bounds));
	await app.close();
})().catch((e) => console.log("[T] ERR " + e.message));
