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
	const convs = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el, i) => ({ i, name: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 16) })));
	const t = convs.find((c) => c.name.includes("bug组0"));
	console.log("[b] convs=" + JSON.stringify(convs.map((c) => c.name)));
	if (!t) {
		console.log("[b] no bug组0");
		await app.close();
		return;
	}
	await win.locator(".conversation").nth(t.i).click();
	await win.waitForTimeout(14000);
	const tl = win.locator(".message-timeline").first();
	const dump = async (tag) => {
		const d = await tl.evaluate((node) => {
			const rows = Array.from(node.querySelectorAll("article.user-turn, article.turn-row, [data-run-kind]"));
			const items = rows.map((el) => {
				const m = /(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})/.exec(el.textContent || "");
				return (el.getAttribute("data-run-kind") || "row") + "@" + (m ? m[1] + "/" + m[2] + " " + m[3] + ":" + m[4] : "-");
			});
			return { h: Math.round(node.scrollHeight), top: Math.round(node.scrollTop), n: items.length, items: items.slice(0, 40) };
		});
		console.log("[" + tag + "] h=" + d.h + " top=" + d.top + " rows=" + d.n);
		console.log("[" + tag + "] " + JSON.stringify(d.items));
	};
	await dump("open");
	const stats = await win.evaluate(() => (document.querySelector("[data-testid='composer-stats-line']")?.textContent || "").trim().slice(0, 40));
	console.log("[b] stats=" + stats);
	await win.screenshot({ path: "test-results/real/bug0-open.png", timeout: 120000 }).catch(() => {});
	// 往上滚 15 步，看断档处
	for (let i = 0; i < 15; i += 1) {
		await tl.evaluate((n) => {
			n.dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true }));
			n.scrollTop = Math.max(0, n.scrollTop - 900);
		});
		await win.waitForTimeout(600);
	}
	await dump("up15");
	await win.screenshot({ path: "test-results/real/bug0-up15.png", timeout: 120000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[b] ERR " + e.message));
