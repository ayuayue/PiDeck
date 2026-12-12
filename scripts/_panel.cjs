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

	// 打开会话内查找（用户截图里那个「搜索，或输入条数回车」面板）
	await win.keyboard.press("Control+f").catch(() => {});
	await win.waitForTimeout(1200);
	let panel = await win.evaluate(() => {
		const inp = Array.from(document.querySelectorAll("input")).find((el) => /搜索，或输入条数/.test(el.getAttribute("placeholder") || ""));
		if (!inp) return null;
		const box = inp.closest("div[class]");
		const items = Array.from(document.querySelectorAll("[data-find-index]"))
			.slice(0, 5)
			.map((el) => ({ i: el.getAttribute("data-find-index"), text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 24) }));
		return { found: true, items, total: (document.querySelector('[aria-label="在当前会话中查找"]')?.textContent || "").slice(0, 60) };
	});
	console.log("[panel] " + JSON.stringify(panel));
	if (!panel) {
		// 退一步：点右上角搜索图标
		const btn = win.locator("button[aria-label*='查找'], button[aria-label*='搜索']").first();
		if (await btn.count()) {
			await btn.click().catch(() => {});
			await win.waitForTimeout(1500);
		}
		panel = await win.evaluate(() => ({ found: !!Array.from(document.querySelectorAll("input")).find((el) => /搜索，或输入条数/.test(el.getAttribute("placeholder") || "")) }));
		console.log("[panel2] " + JSON.stringify(panel));
	}
	await win.screenshot({ path: "test-results/real/panel.png", timeout: 90000 }).catch(() => {});
	await app.close();
})().catch((e) => console.log("[panel] ERR " + e.message));
