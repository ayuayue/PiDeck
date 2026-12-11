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
	const seqInfo = await win.evaluate(() => {
		const rows = Array.from(document.querySelectorAll(".message-timeline article.user-turn, .message-timeline article.turn-row"));
		return rows.slice(0, 6).map((el) => {
			const id = el.getAttribute("data-message-id") || el.querySelector("[data-message-id]")?.getAttribute("data-message-id") || "";
			return { id: id.slice(-24), hasSeq: null };
		});
	});
	console.log("[seq] rows=" + JSON.stringify(seqInfo));
	// 从 React 状态里读一条消息的 meta（通过 DOM 上的 entryId 反查不可行，改读 __pinDbg 之类）
	const gapCount = await win.evaluate(() => document.querySelectorAll(".message-timeline [data-run-kind='gap'], .message-timeline [data-slot='timeline-load-bar']").length);
	console.log("[seq] gapElements=" + gapCount);
	await app.close();
})().catch((e) => console.log("[seq] ERR " + e.message));
