import { test, expect, type Page } from "@playwright/test";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

let server: any;
let baseUrl: string;
test.beforeAll(async () => {
	server = await createServer({
		configFile: false,
		root: process.cwd(),
		cacheDir: "node_modules/.vite-execution-reveal-debug",
		plugins: [tailwindcss()],
		esbuild: { jsx: "automatic" },
		resolve: { alias: { "@": resolve("src/renderer/src"), "@shared": resolve("src/shared") } },
		define: { __PIDECK_DEV_BUILD__: "false" },
		optimizeDeps: { entries: ["e2e/fixtures/execution-reveal-virtual.html"] },
		server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
	});
	await server.listen();
	const a = server.httpServer?.address();
	baseUrl = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/e2e/fixtures/execution-reveal-virtual.html`;
});
test.afterAll(async () => {
	await server?.close();
});

type Frame = { t: number; st: number; bh: number | null; anim: string | null };

async function openFixture(page: Page) {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(m.text());
	});
	await page.setViewportSize({ width: 1000, height: 760 });
	await page.goto(baseUrl);
	await page.waitForFunction(() => (document.querySelector(".message-timeline") as any)?.__ready === true);
	await page.waitForTimeout(300);
	return errors;
}

async function sample(page: Page, selector: string) {
	await page.evaluate((selector) => {
		const scroller = document.querySelector<HTMLElement>(".message-timeline")!;
		const w = window as any;
		w.__s = [];
		const t0 = performance.now();
		const tick = () => {
			const b = document.querySelector<HTMLElement>(selector);
			w.__s.push({
				t: Math.round(performance.now() - t0),
				st: +scroller.scrollTop.toFixed(1),
				bh: b ? +b.getBoundingClientRect().height.toFixed(1) : null,
				anim: b ? getComputedStyle(b).animationName : null,
			} satisfies Frame);
			if (performance.now() - t0 < 1600) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	}, selector);
}

test("真实 VirtualRunList 虚拟区行展开：高度瞬时、视口不动、虚拟器重测后稳定且后续滚动正常", async ({ page }) => {
	const errors = await openFixture(page);
	const info0 = await page.evaluate(() => {
		const scroller = document.querySelector<HTMLElement>(".message-timeline")!;
		return {
			virtualRows: Array.from(document.querySelectorAll<HTMLElement>("[data-virtual-run-id]")).map((el) => el.dataset.virtualRunId),
			st: scroller.scrollTop,
			sh: scroller.scrollHeight,
		};
	});
	expect(info0.virtualRows).toContain("run-3");
	await sample(page, '[data-virtual-run-id="run-3"] .execution-summary-details');
	await page.locator('[data-testid="toggle-3"]').click();
	await page.waitForTimeout(1700);
	const info = await page.evaluate(() => {
		const scroller = document.querySelector<HTMLElement>(".message-timeline")!;
		const block = document.querySelector<HTMLElement>('[data-virtual-run-id="run-3"] .execution-summary-details')!;
		const w = window as any;
		return {
			st: scroller.scrollTop,
			sh: scroller.scrollHeight,
			blockHeight: block.getBoundingClientRect().height,
			animName: getComputedStyle(block).animationName,
			samples: w.__s as Frame[],
			visibleRows: Array.from(document.querySelectorAll<HTMLElement>("[data-virtual-run-id]")).map((el) => el.dataset.virtualRunId),
		};
	});
	const heights = [
		...new Set(
			info.samples
				.map((x) => x.bh)
				.filter((h): h is number => h !== null && h > 1)
				.map((h) => Math.round(h)),
		),
	];
	// 虚拟行高度仍是瞬时落定（animation:none + 不补 WAAPI），只出现一个最终高度。
	expect(info.animName).toBe("none");
	expect(heights).toHaveLength(1);
	expect(info.blockHeight).toBeGreaterThan(800);
	// 视口保持原位（旧阅读语义：不把摘要滚走）。
	expect(Math.abs(info.st - info0.st)).toBeLessThanOrEqual(1);
	// 虚拟器重测到新行高：总高增加、可见行正常渲染、无报错。
	expect(info.sh).toBeGreaterThan(info0.sh + 800);
	expect(info.visibleRows.length).toBeGreaterThan(0);
	expect(info.visibleRows).toContain("run-3");
	expect(errors).toEqual([]);
	// 之后用户滚轮仍正常（虚拟器还活着）。
	const before = info.st;
	await page.locator(".message-timeline").hover({ position: { x: 200, y: 200 } });
	await page.mouse.wheel(0, -240);
	await page.waitForTimeout(400);
	const after = await page.evaluate(() => document.querySelector<HTMLElement>(".message-timeline")!.scrollTop);
	expect(after).toBeLessThan(before - 50);
});

test("真实 VirtualRunList 尾部真实渲染行展开：补高度动画、视口不动、虚拟区不受影响", async ({ page }) => {
	const errors = await openFixture(page);
	// 真实区（run-7..9）常驻 DOM；先滚到底让尾部行可见，再程序化点击避免 Playwright 自动滚动干扰。
	await page.evaluate(() => {
		const scroller = document.querySelector<HTMLElement>(".message-timeline")!;
		scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
	});
	await page.waitForTimeout(200);
	await sample(page, '[data-solid-run-id="run-8"] .execution-summary-details');
	const before = await page.evaluate(() => document.querySelector<HTMLElement>(".message-timeline")!.scrollTop);
	await page.evaluate(() => document.querySelector<HTMLElement>('[data-testid="toggle-8"]')!.click());
	await page.waitForTimeout(1700);
	const info = await page.evaluate(() => {
		const scroller = document.querySelector<HTMLElement>(".message-timeline")!;
		const block = document.querySelector<HTMLElement>('[data-solid-run-id="run-8"] .execution-summary-details')!;
		const w = window as any;
		return {
			st: scroller.scrollTop,
			animName: getComputedStyle(block).animationName,
			blockHeight: block.getBoundingClientRect().height,
			samples: w.__s as Frame[],
			vrows: document.querySelectorAll("[data-virtual-run-id]").length,
		};
	});
	const heights: number[] = [];
	for (const frame of info.samples) {
		if (frame.bh === null || frame.bh <= 0.5) continue;
		if (heights.length === 0 || Math.abs(heights[heights.length - 1] - frame.bh) > 0.5) heights.push(frame.bh);
	}
	// 首开被 Radix 压制 keyframes → WAAPI 补出多帧增长。
	expect(heights.length).toBeGreaterThanOrEqual(4);
	expect(Math.abs(info.st - before)).toBeLessThanOrEqual(1);
	expect(info.blockHeight).toBeGreaterThan(800);
	expect(info.vrows).toBeGreaterThan(0);
	expect(errors).toEqual([]);
});
