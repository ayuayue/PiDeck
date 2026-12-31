import { test, expect } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

/**
 * Diff 大文件滚动回归：滚到最底端后不得再被拉回（用户报的「滑到最底端滚轴小幅上弹」）。
 *
 * 根因是库的虚拟化估算 metrics 与 PiDeck CSS 不一致（默认 lineHeight 20 / 分隔条 32，
 * 实际 CSS 是 22 / 28），逐行测量后 scrollHeight 在底部持续修正，把 scrollTop 往上顶。
 * 修复：把 PIERRE_DIFF_METRICS（lineHeight 22 / hunkSeparatorHeight 28）传给 FileDiff。
 */

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
	server = await createServer({
		configFile: false,
		root: process.cwd(),
		cacheDir: "node_modules/.vite-diff-scroll",
		plugins: [tailwindcss()],
		esbuild: { jsx: "automatic" },
		resolve: { alias: { "@": resolve("src/renderer/src"), "@shared": resolve("src/shared") } },
		define: { __PIDECK_DEV_BUILD__: "false" },
		optimizeDeps: { entries: ["e2e/fixtures/diff-scroll.html"] },
		server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
	});
	await server.listen();
	const address = server.httpServer?.address();
	if (!address || typeof address === "string") throw new Error("Missing fixture server port");
	baseUrl = `http://127.0.0.1:${address.port}/e2e/fixtures/diff-scroll.html`;
});

test.afterAll(async () => {
	await server?.close();
});

for (const mode of ["split", "unified"] as const) {
	test(`${mode}: scrollHeight stays stable and bottom stays pinned`, async ({ page }) => {
		await page.goto(`${baseUrl}?lines=6000&every=6`);
		await page.waitForTimeout(1500);
		if (mode === "unified") await page.click("#toggle-view");
		await page.waitForTimeout(800);
		const result = await page.evaluate(async () => {
			const el = document.querySelector(".code-diff-view") as HTMLElement;
			const max = () => el.scrollHeight - el.clientHeight;
			const heights = new Set<number>();
			// 逐段滚到底：期间 scrollHeight 不应变化（估算与实际一致）
			for (let i = 0; i < 200; i++) {
				el.scrollTop = Math.min(max(), i * 500);
				await new Promise((r) => requestAnimationFrame(() => r(null)));
				heights.add(Math.round(el.scrollHeight));
			}
			// 到底后连帧观察：scrollTop 不应被往上顶
			el.scrollTop = el.scrollHeight;
			const gaps: number[] = [];
			for (let i = 0; i < 30; i++) {
				await new Promise((r) => requestAnimationFrame(() => r(null)));
				gaps.push(Math.round(max() - el.scrollTop));
			}
			return { heights: [...heights], gaps };
		});
		expect(result.heights.length, `scrollHeight 在滚动中变化: ${result.heights.join(",")}`).toBe(1);
		expect(Math.max(...result.gaps), `到底后被上顶: ${result.gaps.join(",")}`).toBeLessThanOrEqual(1);
	});
}
