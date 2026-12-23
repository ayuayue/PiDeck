import { test, expect, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {} from "./fixtures/virtual-stack-lifecycle";

let server: ViteDevServer;
let cacheDir: string;
let baseUrl: string;

test.beforeAll(async () => {
	cacheDir = await mkdtemp(join(tmpdir(), "pideck-virtual-stack-"));
	server = await createServer({
		configFile: false,
		root: process.cwd(),
		cacheDir,
		esbuild: { jsx: "automatic" },
		optimizeDeps: { entries: ["e2e/fixtures/virtual-stack-lifecycle.html"] },
		server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
	});
	await server.listen();
	const address = server.httpServer?.address();
	if (!address || typeof address === "string") throw new Error("Missing fixture server port");
	baseUrl = `http://127.0.0.1:${address.port}/e2e/fixtures/virtual-stack-lifecycle.html`;
});

test.afterAll(async () => {
	await server?.close();
	if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
});

/** Wait for actual layout/ResizeObserver delivery, without depending on wall-clock sleeps. */
async function settle(page: Page) {
	await page.evaluate(async () => {
		for (let index = 0; index < 4; index++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	});
}

test("retained item keys preserve refs, focus, local selection and layout on reorder", async ({ page }) => {
	await page.goto(baseUrl);
	const selected = page.getByRole("button", { name: "probe-row-0-3", exact: true });
	await selected.click();
	await settle(page);
	await expect(selected).toHaveAttribute("data-selected", "true");
	const selectedNode = await selected.elementHandle();
	const before = await page.getByTestId("scroll").evaluate((element) => ({ top: element.scrollTop, height: element.scrollHeight }));
	await page.evaluate(() => {
		window.virtualStackProbe.reset();
		window.virtualStackProbe.saveRefs();
		window.virtualStackProbe.reorder();
	});
	await settle(page);
	await expect(selected).toBeFocused();
	await expect(selected).toHaveAttribute("data-selected", "true");
	await expect(selected.locator("..")).toHaveAttribute("data-index", "4");
	expect(await page.getByTestId("scroll").evaluate((element) => ({ top: element.scrollTop, height: element.scrollHeight }))).toEqual(before);
	expect(await selected.evaluate((node, original) => node === original, selectedNode)).toBe(true);
	const stats = await page.evaluate(() => window.virtualStackProbe.stats());
	// React may detach/attach a moved host node even with the same ref. Check
	// the ref identities themselves as well as the preserved DOM/state/focus.
	expect(await page.evaluate(() => window.virtualStackProbe.unchangedRefs())).toBe(stats.rowCount);
});

test("a retired ref's late null cannot evict the new ref for the same key", async ({ page }) => {
	await page.goto(baseUrl);
	await expect(page.getByRole("button", { name: "probe-row-0-0", exact: true })).toBeVisible();
	await settle(page);
	await page.evaluate(() => window.virtualStackProbe.saveFirstRef());
	await page.getByTestId("scroll").evaluate((element) => {
		element.scrollTop = 5_000;
	});
	await settle(page);
	expect(await page.evaluate(() => window.virtualStackProbe.stats().callbackKeys.includes("probe-row-0-0"))).toBe(false);
	await page.getByTestId("scroll").evaluate((element) => {
		element.scrollTop = 0;
	});
	await settle(page);
	const before = await page.evaluate(() => window.virtualStackProbe.stats().callbackCount);
	await page.evaluate(() => {
		window.virtualStackProbe.detachRetiredRef();
		window.virtualStackProbe.reset();
		window.virtualStackProbe.update();
	});
	await settle(page);
	const after = await page.evaluate(() => window.virtualStackProbe.stats());
	expect(after.callbackCount).toBe(before);
	expect(after.attaches).toBe(0);
	expect(after.detaches).toBe(0);
	await page.evaluate(() => window.virtualStackProbe.unmount());
	expect(await page.evaluate(() => window.virtualStackProbe.stats().callbackCount)).toBe(0);
});

for (const strict of [true, false]) {
	test(`stable rows keep refs and measurement options across 10 updates (StrictMode=${strict})`, async ({ page }) => {
		await page.goto(`${baseUrl}?strict=${strict}`);
		await expect(page.locator("[data-virtual-stack] [data-index]").first()).toBeVisible();
		await settle(page);
		const initial = await page.evaluate(() => window.virtualStackProbe.stats());
		expect(initial.rowCount).toBeGreaterThan(0);
		expect(initial.rowCount).toBeLessThan(30);
		await page.evaluate(() => window.virtualStackProbe.reset());
		for (let tick = 1; tick <= 10; tick++) {
			await page.evaluate(() => window.virtualStackProbe.update());
			await settle(page);
		}
		const after = await page.evaluate(() => window.virtualStackProbe.stats());
		console.log(JSON.stringify({ strict, initial, after }));
		expect(after.attaches, "unchanged rows must not reattach for a parent update").toBe(0);
		expect(after.detaches).toBe(0);
		expect(after.callbackCount).toBe(after.rowCount);
		// getKey is inline in the fixture. Only visible JSX rows should call it; changing
		// getItemKey's identity would also rebuild measurements for all 200 items.
		expect(after.keyCalls).toBeLessThanOrEqual(after.rowCount * 10 * (strict ? 2 : 1));
	});

	test(`scrolling and 30 item replacements bound callback retention (StrictMode=${strict})`, async ({ page }) => {
		await page.goto(`${baseUrl}?strict=${strict}`);
		await expect(page.locator("[data-virtual-stack] [data-index]").first()).toBeVisible();
		await settle(page);
		let peakCallbacks = 0;
		let peakElements = 0;
		for (let generation = 1; generation <= 30; generation++) {
			if (generation <= 10)
				await page.evaluate((generation) => {
					const scroll = document.querySelector<HTMLElement>('[data-testid="scroll"]')!;
					scroll.scrollTop = generation % 2 ? 5_000 : 0;
				}, generation);
			await settle(page);
			await page.evaluate(() => window.virtualStackProbe.replace());
			await settle(page);
			const stats = await page.evaluate(() => window.virtualStackProbe.stats());
			peakCallbacks = Math.max(peakCallbacks, stats.callbackCount);
			peakElements = Math.max(peakElements, stats.elementCount);
			expect(stats.callbackKeys.every((key) => typeof key === "string" && key.startsWith(`probe-row-${generation}-`))).toBe(true);
			expect(stats.callbackCount).toBe(stats.rowCount);
			// ref(null) precedes DOM removal. Allow at most one prior viewport of
			// disconnected entries, but never historical keys for connected rows.
			expect(stats.elementCount).toBeLessThanOrEqual(2 * stats.rowCount);
			expect(stats.connectedElements).toBe(stats.rowCount);
		}
		console.log(JSON.stringify({ strict, replacements: 30, peakCallbacks, peakElements, final: await page.evaluate(() => window.virtualStackProbe.stats()) }));
		const beforeLateResize = await page.evaluate(() => window.virtualStackProbe.stats());
		expect(await page.evaluate(() => window.virtualStackProbe.replayDetachedResizes())).toBeGreaterThan(0);
		await settle(page);
		expect(await page.evaluate(() => window.virtualStackProbe.stats())).toEqual(beforeLateResize);
		await page.evaluate(() => window.virtualStackProbe.shorten());
		await settle(page);
		expect(await page.evaluate(() => window.virtualStackProbe.stats().callbackCount)).toBe(0);
		await page.evaluate(() => window.virtualStackProbe.unmount());
		expect(await page.evaluate(() => window.virtualStackProbe.stats().callbackCount)).toBe(0);
	});
}
