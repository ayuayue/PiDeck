const { chromium } = require("playwright");
(async () => {
	const b = await chromium.connectOverCDP("http://127.0.0.1:9223");
	const ctx = b.contexts()[0];
	const pages = ctx.pages();
	const page = pages.find((p) => p.url().includes("index.html")) || pages[0];
	await page.waitForTimeout(2500);
	const title = await page.title();
	// 会话列表：找行数最多/名字里带 0 的会话
	const rows = await page.evaluate(() =>
		Array.from(document.querySelectorAll(".conversation, [data-session-id]"))
			.slice(0, 40)
			.map((el) => (el.textContent || "").trim().slice(0, 30)),
	);
	console.log("[app] title=" + title);
	console.log("[app] rows=" + JSON.stringify(rows.slice(0, 12)));
	await page.screenshot({ path: "test-results/real/app-open.png" });
	await b.close();
})().catch((e) => {
	console.log("[app] ERROR " + e.message);
});
