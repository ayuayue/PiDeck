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
	await tl.evaluate((n) => {
		n.scrollTop = n.scrollHeight;
	});
	await win.waitForTimeout(2500);
	const info = await win.evaluate(() => {
		const hits = Array.from(document.querySelectorAll("*")).filter((el) => (el.textContent || "").trim() === "加载中" || (/加载中/.test((el.textContent || "").trim()) && el.children.length === 0));
		return hits.slice(0, 3).map((el) => ({ tag: el.tagName, slot: el.getAttribute("data-slot"), testid: el.getAttribute("data-testid"), html: (el.parentElement?.outerHTML || "").slice(0, 240) }));
	});
	console.log("[spin] " + JSON.stringify(info));
	await app.close();
})().catch((e) => console.log("[spin] ERR " + e.message));
