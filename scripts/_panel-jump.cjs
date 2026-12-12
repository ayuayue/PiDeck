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
	const box = await tl.boundingBox();
	// hover 右缘触发大纲面板
	await win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
	await win.waitForTimeout(2500);
	const panel = await win.evaluate(() => {
		const root = document.querySelector(".outline-hover");
		if (!root) return null;
		const inp = root.querySelector("input");
		const items = Array.from(root.querySelectorAll("button, [role='listitem'], li"));
		return { hasInput: !!inp, n: items.length, sample: items.slice(0, 3).map((el) => (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 26)) };
	});
	console.log("[p] panel=" + JSON.stringify(panel));
	if (!panel || panel.n === 0) {
		await win.screenshot({ path: "test-results/real/panel2.png", timeout: 90000 }).catch(() => {});
		await app.close();
		return;
	}
	// 点第 50 条（列表项按出现顺序即轮次顺序）
	const items = win.locator(".outline-hover button, .outline-hover [role='listitem'], .outline-hover li");
	const idx = Math.min(49, panel.n - 1);
	await items
		.nth(idx)
		.click({ force: true })
		.catch((e) => console.log("[p] click fail " + e.message.slice(0, 60)));
	await win.waitForTimeout(3500);
	const readSeq = () =>
		win.evaluate(() => {
			const root = document.querySelector(".outline-hover");
			const tlEl = document.querySelector(".message-timeline");
			if (!tlEl) return null;
			const view = tlEl.getBoundingClientRect();
			const rows = Array.from(tlEl.querySelectorAll("article.user-turn")).filter((el) => {
				const b = el.getBoundingClientRect();
				return b.bottom > view.top + 1 && b.top < view.bottom - 1;
			});
			const panelRows = root ? Array.from(root.querySelectorAll("button, [role='listitem'], li")).map((el) => (el.textContent || "").replace(/\s+/g, " ").trim()) : [];
			const seq = rows.map((el) => {
				const txt = (el.textContent || "").replace(/\s+/g, " ").trim();
				const hit = panelRows.findIndex((p) => p && (p.includes(txt.slice(0, 14)) || txt.includes(p.slice(0, 14))));
				return hit >= 0 ? hit + 1 : null;
			});
			return { h: Math.round(tlEl.scrollHeight), top: Math.round(tlEl.scrollTop), seq };
		});
	console.log("[p] after jump idx" + idx + " " + JSON.stringify(await readSeq()));
	const steps = [];
	for (let i = 0; i < 6; i++) {
		await tl.evaluate((n) => {
			n.dispatchEvent(new WheelEvent("wheel", { deltaY: -800, bubbles: true }));
			n.scrollTop = Math.max(0, n.scrollTop - 800);
		});
		await win.waitForTimeout(900);
		const r = await readSeq();
		steps.push({ dir: "up", h: r.h, seq: r.seq });
	}
	for (let i = 0; i < 6; i++) {
		await tl.evaluate((n) => {
			n.dispatchEvent(new WheelEvent("wheel", { deltaY: 800, bubbles: true }));
			n.scrollTop = Math.min(n.scrollHeight, n.scrollTop + 800);
		});
		await win.waitForTimeout(900);
		const r = await readSeq();
		steps.push({ dir: "down", h: r.h, seq: r.seq });
	}
	console.log("[p] steps=" + JSON.stringify(steps));
	await win.screenshot({ path: "test-results/real/panel-jump50.png", timeout: 90000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[p] ERR " + e.message));
