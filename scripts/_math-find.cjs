const { _electron } = require("playwright");
const path = require("path");
(async () => {
	const env = { ...process.env };
	for (const k of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=C:/tmp/pideck-copy"], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	await win.waitForTimeout(8000);
	const math = await win.evaluate(async () => {
		const api = window.piDesktop.sessions;
		const list = await api.list().catch(() => []);
		const cnt = Array.isArray(list) ? list.length : 0;
		const hit = (list || []).find((s) => /数学组/.test(s.title || s.name || ""));
		return { cnt, hit: hit ? { id: hit.id, title: hit.title || hit.name, projectId: hit.projectId } : null };
	});
	console.log("[math] sessions=" + JSON.stringify(math));
	const html = await win.evaluate(() => ({
		tabs: Array.from(document.querySelectorAll("[role='tab'], button"))
			.map((e) => (e.textContent || "").trim())
			.filter((t) => t && t.length < 12)
			.slice(0, 20),
	}));
	console.log("[math] buttons=" + JSON.stringify(html.tabs));
	await app.close();
})().catch((e) => console.log("[math] ERR " + e.message));
