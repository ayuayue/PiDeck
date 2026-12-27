import { test, expect, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
	server = await createServer({
		configFile: false,
		root: process.cwd(),
		cacheDir: "node_modules/.vite-execution-reveal",
		plugins: [tailwindcss()],
		esbuild: { jsx: "automatic" },
		resolve: { alias: { "@": resolve("src/renderer/src"), "@shared": resolve("src/shared") } },
		define: { __PIDECK_DEV_BUILD__: "false" },
		optimizeDeps: { entries: ["e2e/fixtures/execution-reveal.html"] },
		server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
	});
	await server.listen();
	const address = server.httpServer?.address();
	if (!address || typeof address === "string") throw new Error("Missing fixture server port");
	baseUrl = `http://127.0.0.1:${address.port}/e2e/fixtures/execution-reveal.html`;
});

test.afterAll(async () => {
	await server?.close();
});

type Frame = { t: number; scrollTop: number; blockHeight: number | null };

async function openFixture(page: Page, query: string) {
	await page.setViewportSize({ width: 1000, height: 760 });
	await page.goto(baseUrl + query);
	await expect(page.locator('[data-testid="following"]')).toHaveText(query.includes("paused") ? "false" : "true");
	// 等初始贴底 / 暂停定位落定。
	await page.waitForTimeout(160);
}

async function startSampling(page: Page) {
	await page.evaluate(() => {
		const scroller = document.querySelector<HTMLElement>(".message-timeline")!;
		const frames: Frame[] = [];
		const w = window as unknown as { __frames?: Frame[]; __followEvents?: boolean[] };
		w.__frames = frames;
		w.__followEvents = [];
		const startedAt = performance.now();
		const tick = () => {
			const block = document.querySelector<HTMLElement>(".execution-summary-details");
			frames.push({ t: performance.now() - startedAt, scrollTop: scroller.scrollTop, blockHeight: block ? block.getBoundingClientRect().height : null });
			if (performance.now() - startedAt < 1000) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
}

async function initialScrollTop(page: Page) {
	return page.evaluate(() => document.querySelector<HTMLElement>(".message-timeline")!.scrollTop);
}

async function readResult(page: Page) {
	return page.evaluate(() => {
		const scroller = document.querySelector<HTMLElement>(".message-timeline")!;
		const block = document.querySelector<HTMLElement>(".execution-summary-details")!;
		const s = scroller.getBoundingClientRect();
		const b = block.getBoundingClientRect();
		const w = window as unknown as { __frames?: Frame[]; __followEvents?: boolean[] };
		return {
			scrollTop: scroller.scrollTop,
			maxScroll: scroller.scrollHeight - scroller.clientHeight,
			blockBottomGap: s.bottom - b.bottom,
			blockHeight: b.height,
			frames: w.__frames ?? [],
			followEvents: w.__followEvents ?? [],
			following: document.querySelector('[data-testid="following"]')?.textContent,
			animationName: getComputedStyle(block).animationName,
		};
	});
}

function distinctNonZeroHeights(frames: Frame[]): number[] {
	const values: number[] = [];
	for (const frame of frames) {
		const height = frame.blockHeight;
		if (height === null || height <= 0.5) continue;
		if (values.length === 0 || Math.abs(values[values.length - 1] - height) > 0.5) values.push(height);
	}
	return values;
}

function distinctScrollSteps(frames: Frame[]): number[] {
	const values: number[] = [];
	for (const frame of frames) {
		if (values.length === 0 || Math.abs(values[values.length - 1] - frame.scrollTop) > 0.5) values.push(frame.scrollTop);
	}
	return values;
}

test("非跟底读者展开：高度平滑撑开，但视口停在原地（不把摘要/正在读的内容滚走）", async ({ page }) => {
	await openFixture(page, "?below=600&paused=1");
	const before = await initialScrollTop(page);
	await startSampling(page);
	await page.locator(".execution-summary-toggle").click();
	await page.waitForTimeout(900);
	const result = await readResult(page);
	const heights = distinctNonZeroHeights(result.frames);
	expect(heights.length, "首次展开被 Radix 压制 keyframes 时也必须有多帧高度增长").toBeGreaterThanOrEqual(4);
	expect(heights[heights.length - 1]).toBeGreaterThan(heights[0]);
	expect(Math.abs(result.scrollTop - before), "非跟底展开不得滚动视口").toBeLessThanOrEqual(1);
	expect(result.following).toBe("false");
});

test("跟底 + 正在跑的最新轮：保留跟底，逐帧贴底并继续跟随（不闪回底按钮）", async ({ page }) => {
	await openFixture(page, "?below=40&live=1");
	await startSampling(page);
	await page.locator(".execution-summary-toggle").click();
	await page.waitForTimeout(900);
	const result = await readResult(page);
	expect(result.following).toBe("true");
	expect(result.followEvents).not.toContain(false);
	expect(Math.abs(result.scrollTop - result.maxScroll)).toBeLessThanOrEqual(1.5);
	// 块底边仍然可见（在视口底边之上，下面是等待状态行 + 底部留白）。
	expect(result.blockBottomGap).toBeGreaterThan(20);
	expect(result.blockBottomGap).toBeLessThan(160);
	const heights = distinctNonZeroHeights(result.frames);
	expect(heights.length).toBeGreaterThanOrEqual(4);
	const scrolled = distinctScrollSteps(result.frames);
	expect(scrolled.length).toBeGreaterThanOrEqual(5);
});

test("跟底 + 已完成轮且整块放得下：保留跟底，展开后全部内容仍在视口内", async ({ page }) => {
	await openFixture(page, "?below=40&rows=4&vh=1400");
	const before = await initialScrollTop(page);
	await startSampling(page);
	await page.locator(".execution-summary-toggle").click();
	await page.waitForTimeout(900);
	const result = await readResult(page);
	expect(result.followEvents).not.toContain(false);
	expect(result.following).toBe("true");
	expect(Math.abs(result.scrollTop - result.maxScroll)).toBeLessThanOrEqual(1.5);
	expect(result.scrollTop).toBeGreaterThan(before);
	// 整块（含下方内容）都在视口内可见。
	expect(result.blockBottomGap).toBeGreaterThan(20);
	expect(distinctScrollSteps(result.frames).length).toBeGreaterThanOrEqual(3);
});

test("跟底 + 已完成轮且放不下：沿用旧阅读语义，解锁跟底且视口不滚走", async ({ page }) => {
	await openFixture(page, "?below=300");
	const before = await initialScrollTop(page);
	await startSampling(page);
	await page.locator(".execution-summary-toggle").click();
	await page.waitForTimeout(900);
	const result = await readResult(page);
	expect(result.following).toBe("false");
	expect(Math.abs(result.scrollTop - before), "放不下的已完成轮不得把视口滚到展开块底部").toBeLessThanOrEqual(1);
	expect(distinctNonZeroHeights(result.frames).length).toBeGreaterThanOrEqual(4);
});

test("再次展开：走 Radix 展开 CSS token（360ms 减速曲线）并平滑增高、视口不动", async ({ page }) => {
	await openFixture(page, "?below=600&paused=1");
	const toggle = page.locator(".execution-summary-toggle");
	await toggle.click();
	await page.waitForTimeout(900);
	// 用摘要按钮关闭（始终在视口内，避免 Playwright 为点击底部收起按钮自动滚动）。
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await page.waitForTimeout(320);
	const before = await initialScrollTop(page);
	await startSampling(page);
	await toggle.click();
	await page.waitForTimeout(900);
	const result = await readResult(page);
	expect(result.animationName).toBe("pideck-collapsible-down");
	const style = await page.locator(".execution-summary-details").evaluate((el) => {
		const computed = getComputedStyle(el);
		return { duration: computed.animationDuration, timing: computed.animationTimingFunction };
	});
	expect(style.duration).toBe("0.36s");
	expect(style.timing).toBe("cubic-bezier(0.3, 0.85, 0.35, 1)");
	const heights = distinctNonZeroHeights(result.frames);
	expect(heights.length).toBeGreaterThanOrEqual(4);
	expect(Math.abs(result.scrollTop - before)).toBeLessThanOrEqual(1);
	expect(result.following).toBe("false");
});

test("应用内减弱动效（data-motion=reduced）也瞬时落点，不播 WAAPI 高度与滚动缓动", async ({ page }) => {
	await openFixture(page, "?below=600&paused=1");
	const before = await initialScrollTop(page);
	await page.evaluate(() => document.documentElement.setAttribute("data-motion", "reduced"));
	await startSampling(page);
	await page.locator(".execution-summary-toggle").click();
	await page.waitForTimeout(900);
	const result = await readResult(page);
	expect(distinctNonZeroHeights(result.frames).length, "应用内减弱动效下高度必须一次到位").toBe(1);
	expect(Math.abs(result.scrollTop - before)).toBeLessThanOrEqual(1);
});

test("虚拟区行：高度瞬时落定（不逐帧改行高），视口保持原位", async ({ page }) => {
	await openFixture(page, "?virtual=1&below=600&paused=1");
	const before = await initialScrollTop(page);
	await startSampling(page);
	await page.locator(".execution-summary-toggle").click();
	await page.waitForTimeout(900);
	const result = await readResult(page);
	// 虚拟行 CSS 仍把折叠高度压成瞬时（animation: none !important）。
	expect(result.animationName).toBe("none");
	const heights = distinctNonZeroHeights(result.frames);
	expect(heights.length, "虚拟行高度只能一次到位，不能逐帧变化扰动虚拟器实测").toBe(1);
	expect(result.blockHeight).toBeGreaterThan(800);
	expect(Math.abs(result.scrollTop - before)).toBeLessThanOrEqual(1);
	expect(result.following).toBe("false");
});
