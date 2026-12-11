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
	await win
		.locator(railSel)
		.nth(Math.max(1, Math.round((railCount * 50) / 488)))
		.click({ force: true })
		.catch(() => {});
	await win.waitForTimeout(3000);

	// 用固定 message id 跟踪：滚前挑视口中间那一行，滚后测同一行的位置变化
	const pickAnchor = () =>
		tl.evaluate((node) => {
			const view = node.getBoundingClientRect();
			const rows = Array.from(node.querySelectorAll("article.user-turn[data-message-id], article.user-turn")).filter((el) => {
				const b = el.getBoundingClientRect();
				return b.top >= view.top && b.bottom <= view.bottom;
			});
			const mid = rows[Math.floor(rows.length / 2)];
			if (!mid) return null;
			return { id: mid.getAttribute("data-message-id") || (mid.textContent || "").slice(0, 20), top: Math.round(mid.getBoundingClientRect().top - view.top) };
		});
	const posOf = (idOrText) =>
		tl.evaluate((node, key) => {
			const view = node.getBoundingClientRect();
			const rows = Array.from(node.querySelectorAll("article.user-turn"));
			const hit = rows.find((el) => (el.getAttribute("data-message-id") || (el.textContent || "").slice(0, 20)) === key);
			return hit ? Math.round(hit.getBoundingClientRect().top - view.top) : null;
		}, idOrText);

	const run = async (dir, steps) => {
		const out = [];
		for (let i = 0; i < steps; i++) {
			const a = await pickAnchor();
			if (!a) {
				out.push({ step: i, note: "no anchor" });
				continue;
			}
			await tl.evaluate((n, d) => {
				n.dispatchEvent(new WheelEvent("wheel", { deltaY: d, bubbles: true }));
				n.scrollTop = Math.max(0, Math.min(n.scrollHeight, n.scrollTop + d));
			}, dir * 700);
			await win.waitForTimeout(850);
			const after = await posOf(a.id);
			out.push({ step: i, drift: after === null ? null : after - a.top - -dir * 700 * 0, delta: after === null ? null : after - a.top, expect: -dir * 700 });
		}
		return out;
	};
	const ups = await run(-1, 8);
	console.log("[fix] up8=" + JSON.stringify(ups));
	const downs = await run(1, 8);
	console.log("[fix] down8=" + JSON.stringify(downs));
	await win.screenshot({ path: "test-results/real/fix-anchor.png", timeout: 90000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[fix] ERR " + e.message));
