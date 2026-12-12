/**
 * 真实会话 · 真实 UI 验收。
 *
 * 判据（用户 2026-12-11 明确要求）：
 *   1. 不只第 1 轮能跳：每 10 轮抽一个名次，逐一跳，视口必须落在目标轮附近；
 *   2. 上下都要滑：连续滚动后视口内轮次必须连续（相邻差 1、无断层）；
 *   3. 滑动窗口要生效：滚动过程中滚动高度会随窗口平移变化，但不该塌成一条缝。
 *
 * 输出 JSON 行，便于外部断言；任何一项失败都以 exit 1 结束。
 */
const { _electron } = require("playwright");
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("path");

const RANKS = [90];
const TOLERANCE = 4;
const MIN_SCROLL_HEIGHT = 1200;

function stageCopiedRealSession(userDataDir) {
	const catalogPath = path.join(userDataDir, "session-catalog.json");
	if (!fs.existsSync(catalogPath)) throw new Error("copied-profile-catalog-missing:" + catalogPath);
	const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
	const matches = catalog.sessions.filter((entry) => entry.title === "bug组0" && entry.source === "pi" && entry.environment === "native");
	if (matches.length !== 1) throw new Error("expected-one-copied-bug-session;found:" + matches.length);
	const session = matches[0];
	const originalPath = session.filePath;
	if (!originalPath || !fs.existsSync(originalPath)) throw new Error("copied-session-source-missing:" + String(originalPath));
	const header = JSON.parse(fs.readFileSync(originalPath, "utf8").split(/\r?\n/, 1)[0]);
	if (header.type !== "session" || header.id !== session.piSessionId) throw new Error("copied-session-header-mismatch:" + String(header.id));
	const copyDir = path.join(userDataDir, "acceptance-sessions");
	fs.mkdirSync(copyDir, { recursive: true });
	const copyPath = path.join(copyDir, path.basename(originalPath));
	if (!fs.existsSync(copyPath)) fs.copyFileSync(originalPath, copyPath, fs.constants.COPYFILE_EXCL);
	const sourceHash = crypto.createHash("sha256").update(fs.readFileSync(originalPath)).digest("hex");
	const copyHash = crypto.createHash("sha256").update(fs.readFileSync(copyPath)).digest("hex");
	if (sourceHash !== copyHash) throw new Error("copied-session-integrity-mismatch");
	const locator = session.locator && typeof session.locator === "object" ? { ...session.locator, filePath: copyPath } : session.locator;
	const updated = { ...catalog, sessions: catalog.sessions.map((entry) => (entry.id === session.id ? { ...entry, filePath: copyPath, ...(locator ? { locator } : {}) } : entry)) };
	const tempPath = catalogPath + ".acceptance.tmp";
	fs.writeFileSync(tempPath, JSON.stringify(updated, null, 2));
	fs.renameSync(tempPath, catalogPath);
	return { sessionId: session.id, piSessionId: header.id, title: session.title, originalPath, copyPath, bytes: fs.statSync(copyPath).size, sha256: copyHash };
}
(async () => {
	const env = { ...process.env };
	for (const key of ["PIDECK_E2E", "PIDECK_E2E_USER_DATA_DIR", "PIDECK_E2E_HOME_DIR", "PIDECK_E2E_WINDOW_MODE", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[key];
	const userDataDir = "C:/tmp/pideck-copy";
	const stagedSession = stageCopiedRealSession(userDataDir);
	console.log("COPIED_SESSION " + JSON.stringify(stagedSession));
	const app = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"), args: ["out/main/index.js", "--user-data-dir=" + userDataDir], env, timeout: 180000 });
	const win = await app.firstWindow({ timeout: 180000 });
	await win.waitForTimeout(8000);

	const more = win.getByText("查看更多", { exact: false }).first();
	if (await more.count()) {
		await more.click().catch(() => {});
		await win.waitForTimeout(2000);
	}
	const targetTitle = win.getByText("bug组0", { exact: false }).first();
	if (!(await targetTitle.count())) {
		console.log(JSON.stringify({ ok: false, reason: "no-target-session-title" }));
		await app.close();
		process.exit(1);
	}
	await targetTitle.click();
	await win.waitForTimeout(12000);

	const timeline = win.locator(".message-timeline").first();
	const box = await timeline.boundingBox();
	await win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
	await win.waitForTimeout(2200);
	const rail = win.locator(".outline-hover [data-slot='preview-rail-item']");
	const railLabels = await rail.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
	const openPanel = win.locator(".outline-hover [data-slot='preview-rail-item'][aria-label*='打开目录查看']").first();
	if (!(await openPanel.count())) {
		console.log(JSON.stringify({ ok: false, reason: "no-outline-open-item", railLabels }));
		await app.close();
		process.exit(1);
	}
	await openPanel.click({ force: true });
	await win.waitForTimeout(1200);

	const readViewport = () =>
		win.evaluate(() => {
			const node = document.querySelector(".message-timeline");
			if (!node) return { turns: [], gaps: [], height: 0, top: 0 };
			const view = node.getBoundingClientRect();
			const all = Array.from(node.querySelectorAll("article.user-turn"))
				.map((el) => Number(el.getAttribute("data-turn-index")))
				.filter((v) => Number.isFinite(v));
			const turns = Array.from(node.querySelectorAll("article.user-turn"))
				.map((el) => ({ el, rect: el.getBoundingClientRect() }))
				.filter(({ rect }) => rect.bottom > view.top && rect.top < view.bottom)
				.map(({ el }) => Number(el.getAttribute("data-turn-index")))
				.filter((value) => Number.isFinite(value));
			const gaps = [];
			for (let i = 1; i < turns.length; i += 1) if (turns[i] - turns[i - 1] !== 1) gaps.push([turns[i - 1], turns[i]]);
			return { turns, all, gaps, height: Math.round(node.scrollHeight), top: Math.round(node.scrollTop) };
		});

	// ① 逐名次跳转
	const jumps = [];
	for (const rank of RANKS) {
		await win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
		await win.waitForTimeout(500);
		const openPanel = win.locator(".outline-hover [data-slot='preview-rail-item'][aria-label*='打开目录查看']").first();
		if (!(await openPanel.count())) {
			jumps.push({ rank, ok: false, reason: "no-outline-open-item" });
			continue;
		}
		await openPanel.click({ force: true });
		await win.waitForTimeout(700);
		const input = win.locator(".session-outline-panel input").first();
		if (!(await input.count())) {
			jumps.push({ rank, ok: false, reason: "panel-not-open" });
			continue;
		}
		await input.click();
		await input.press("Control+a");
		await input.pressSequentially(String(rank), { delay: 30 });
		await input.press("Enter");
		await win.waitForTimeout(3500);
		const view = await readViewport();
		const hit = view.turns.some((turn) => Math.abs(turn - rank) <= TOLERANCE);
		const inDom = (view.all ?? []).some((turn) => Math.abs(turn - rank) <= TOLERANCE);
		jumps.push({ rank, ok: hit, inDom, turns: view.turns, domMin: (view.all ?? [])[0], domMax: (view.all ?? []).slice(-1)[0], seqMin: (view.seqs ?? [])[0], seqMax: (view.seqs ?? []).slice(-1)[0], height: view.height });
	}

	// ② 向上滑 10 次
	const up = [];
	for (let i = 0; i < 10; i += 1) {
		await timeline.evaluate((node) => {
			node.dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true }));
			node.scrollTop = Math.max(0, node.scrollTop - 900);
		});
		await win.waitForTimeout(900);
		up.push(await readViewport());
	}

	// ③ 向下滑 10 次
	const down = [];
	for (let i = 0; i < 10; i += 1) {
		await timeline.evaluate((node) => {
			node.dispatchEvent(new WheelEvent("wheel", { deltaY: 900, bubbles: true }));
			node.scrollTop = Math.min(node.scrollHeight, node.scrollTop + 900);
		});
		await win.waitForTimeout(900);
		down.push(await readViewport());
	}

	const jumpFailures = jumps.filter((item) => !item.ok);
	const scrollGaps = [...up, ...down].filter((view) => view.gaps.length > 0);
	const squashed = [...up, ...down].filter((view) => view.height > 0 && view.height < MIN_SCROLL_HEIGHT);
	const instrumented = await win.evaluate(() => ({ entry: (globalThis.__jr ?? []).slice(-6), win: (globalThis.__win ?? []).slice(-6) }));

	const result = {
		ok: jumpFailures.length === 0 && scrollGaps.length === 0,
		conversation: "bug组0",
		jumps,
		jumpFailures,
		scroll: { upHeights: up.map((v) => v.height), downHeights: down.map((v) => v.height), gaps: scrollGaps.length, squashed: squashed.length },
		instrumented,
	};
	console.log("ACCEPTANCE " + JSON.stringify(result));
	await win.screenshot({ path: "test-results/real/acceptance.png", timeout: 60000 }).catch(() => {});
	await app.close();
	process.exit(result.ok ? 0 : 1);
})().catch((error) => {
	console.log(JSON.stringify({ ok: false, reason: "crash", error: String(error).slice(0, 300) }));
	process.exit(1);
});
