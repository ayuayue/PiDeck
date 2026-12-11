const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const realData = "C:/Users/15066212pp/AppData/Roaming/PiDeck";
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=" + realData], env, timeout: 120000 });
	const win = await app.firstWindow({ timeout: 120000 });
	await win.waitForTimeout(6000);

	// 侧栏会话：名字 + 挂载数据
	const rows = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el) => (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40)));
	console.log("[real] conversations=" + JSON.stringify(rows));

	// 逐个打开，读底部状态栏轮数，找最大的那个
	let best = { idx: -1, name: "", turns: 0 };
	for (let i = 0; i < rows.length; i += 1) {
		try {
			await win.locator(".conversation").nth(i).click();
			await win.waitForTimeout(3500);
			const stats = await win.evaluate(() => {
				const line = document.querySelector("[data-testid='composer-stats-line']");
				const m = (line?.textContent || "").match(/(\d+)\s*轮/);
				const tl = document.querySelector(".message-timeline");
				return { turns: m ? Number(m[1]) : 0, h: tl ? Math.round(tl.scrollHeight) : 0 };
			});
			console.log("[real] open#" + i + " " + rows[i] + " turns=" + stats.turns + " h=" + stats.h);
			if (stats.turns > best.turns) best = { idx: i, name: rows[i], turns: stats.turns };
		} catch (e) {
			console.log("[real] open#" + i + " FAIL " + e.message.slice(0, 80));
		}
	}
	console.log("[real] BEST " + JSON.stringify(best));
	await win.screenshot({ path: "test-results/real/best-session.png", timeout: 90000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[real] ERR " + e.message));
