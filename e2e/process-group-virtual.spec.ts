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
		cacheDir: "node_modules/.vite-process-group-virtual",
		plugins: [tailwindcss()],
		esbuild: { jsx: "automatic" },
		resolve: { alias: { "@": resolve("src/renderer/src"), "@shared": resolve("src/shared") } },
		define: { __PIDECK_DEV_BUILD__: "false" },
		optimizeDeps: { entries: ["e2e/fixtures/process-group-virtual.html"] },
		server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
	});
	await server.listen();
	const address = server.httpServer?.address();
	baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/e2e/fixtures/process-group-virtual.html`;
});

test.afterAll(async () => {
	await server?.close();
});

async function openFixture(page: Page) {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	await page.setViewportSize({ width: 1000, height: 760 });
	await page.goto(baseUrl);
	await page.waitForFunction(() => (document.querySelector(".message-timeline") as HTMLElement & { __ready?: boolean })?.__ready === true);
	await expect(page.locator('[data-virtual-run-id="run-3"]')).toHaveCount(1);
	return errors;
}

test("虚拟区里的过程组展开：组底露进会话视口，虚拟器重测后滚动仍正常", async ({ page }) => {
	const errors = await openFixture(page);
	const timeline = page.locator(".message-timeline");
	const before = await timeline.evaluate((element) => element.scrollTop);
	await page.locator("[data-process-group-head]").click();
	await expect(page.getByTestId("open")).toHaveText("true");
	await expect(page.locator("[data-process-group-body]")).toBeVisible();

	// 虚拟行高度由虚拟器异步实测：等组底落进外层视口后仍保持虚拟化行，不退回整表渲染。
	await expect
		.poll(() =>
			page.evaluate(() => {
				const viewport = document.querySelector(".message-timeline")?.getBoundingClientRect();
				const last = document.querySelector('.tool-card[data-message-id="tool-19"]')?.getBoundingClientRect();
				return Boolean(viewport && last && last.top >= viewport.top - 1 && last.bottom <= viewport.bottom + 1);
			}),
		)
		.toBe(true);
	await expect(page.locator('[data-virtual-run-id="run-3"]')).toHaveCount(1);
	await expect(page.getByTestId("following")).toHaveText("false");
	expect(await timeline.evaluate((element) => element.scrollTop)).toBeGreaterThan(before);
	// 虚拟器按实测新行高重排后续行：目标行变高后下一行紧接其底部，不重叠不留旧高度空洞。
	const geometry = await page.evaluate(() => {
		const row3 = document.querySelector<HTMLElement>('[data-virtual-run-id="run-3"]')?.getBoundingClientRect();
		const row4 = document.querySelector<HTMLElement>('[data-virtual-run-id="run-4"]')?.getBoundingClientRect();
		const body = document.querySelector<HTMLElement>("[data-process-group-scroller]")?.getBoundingClientRect();
		return { row3Bottom: row3?.bottom ?? null, row4Top: row4?.top ?? null, bodyHeight: body?.height ?? null };
	});
	expect(geometry.bodyHeight).toBeGreaterThan(400);
	expect(geometry.row3Bottom).not.toBeNull();
	expect(geometry.row4Top).not.toBeNull();
	expect(Math.abs((geometry.row4Top ?? 0) - (geometry.row3Bottom ?? 0))).toBeLessThanOrEqual(2);

	// 展开后虚拟列表继续正常换窗：滚到底能看到尾部真实行，滚回仍能挂载目标轮。
	await timeline.evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});
	await expect(page.getByTestId("run-9")).toBeVisible();
	await timeline.evaluate((element) => {
		element.scrollTop = 3 * 420 - 40;
	});
	await expect(page.locator('[data-virtual-run-id="run-3"]')).toHaveCount(1);
	expect(errors).toEqual([]);
});
