const { _electron } = require("playwright");
const path = require("path");
const fs = require("fs");
(async () => {
	const exe = "node_modules/electron/dist/electron.exe";
	const realData = "C:/Users/15066212pp/AppData/Roaming/PiDeck";
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({
		executablePath: path.resolve(exe),
		args: ["out/main/index.js", "--user-data-dir=" + realData],
		env,
		timeout: 120000,
	});
	const win = await app.firstWindow({ timeout: 120000 });
	await win.waitForTimeout(6000);
	const info = await app.evaluate(({ app: a }) => ({ userData: a.getPath("userData"), name: a.getName() }));
	console.log("[probe] " + JSON.stringify(info));
	const sessions = await win.evaluate(() => document.querySelectorAll(".conversation").length);
	const title = await win.title();
	console.log("[probe] title=" + title + " conversationRows=" + sessions);
	await win.screenshot({ path: "test-results/real/probe.png", timeout: 60000 }).catch((e) => console.log("[probe] shot fail " + e.message));
	await app.close();
})().catch((e) => console.log("[probe] ERR " + e.message));
