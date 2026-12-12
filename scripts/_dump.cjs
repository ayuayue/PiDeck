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
	const conversations = await win.evaluate(() => Array.from(document.querySelectorAll(".conversation")).map((el, i) => ({ i, name: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 12) })));
	const t = conversations.find((c) => /\d/.test(c.name)) ?? conversations[0];
	await win.locator(".conversation").nth(t.i).click();
	await win.waitForTimeout(12000);
	const tl = win.locator(".message-timeline").first();
	const box = await tl.boundingBox();
	await win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
	await win.waitForTimeout(2200);
	const rail = win.locator(".outline-hover [data-slot='preview-rail-item']");
	await rail
		.nth(0)
		.click({ force: true })
		.catch(() => {});
	await win.waitForTimeout(1000);
	const input = win.locator(".session-outline-panel input").first();
	await input.click();
	await input.press("Control+a");
	await input.pressSequentially("500", { delay: 30 });
	await input.press("Enter");
	await win.waitForTimeout(4000);
	const dump = await win.evaluate(() =>
		Array.from(document.querySelectorAll("article.user-turn")).map((el) => ({
			turn: el.getAttribute("data-turn-index"),
			seq: el.getAttribute("data-msg-seq"),
			id: (el.getAttribute("data-message-id") || "").slice(0, 12),
		})),
	);
	console.log("DUMP " + JSON.stringify(dump.slice(0, 10)));
	const probe = await win.evaluate(() => (globalThis.__jr ?? []).slice(-3));
	console.log("JR " + JSON.stringify(probe));
	await app.close();
})().catch((e) => console.log("ERR " + String(e).slice(0, 300)));
