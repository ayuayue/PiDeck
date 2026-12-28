import { test, expect } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
	server = await createServer({
		configFile: false,
		root: process.cwd(),
		cacheDir: "node_modules/.vite-git-drawer-wheel",
		plugins: [tailwindcss()],
		esbuild: { jsx: "automatic" },
		resolve: { alias: { "@": resolve("src/renderer/src"), "@shared": resolve("src/shared") } },
		define: { __PIDECK_DEV_BUILD__: "false" },
		optimizeDeps: { entries: ["e2e/fixtures/git-drawer-wheel.html"] },
		server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
	});
	await server.listen();
	const address = server.httpServer?.address();
	if (!address || typeof address === "string") throw new Error("Missing fixture server port");
	baseUrl = `http://127.0.0.1:${address.port}/e2e/fixtures/git-drawer-wheel.html`;
});

test.afterAll(async () => {
	await server?.close();
});

test("single repository: wheel scrolls the change list in both directions", async ({ page }) => {
	await page.goto(baseUrl);
	const panel = page.locator(".git-panel[aria-label]");
	const firstFile = panel.locator(".git-resource-name").first();
	const changes = panel.locator('[id$="-changes"] .overflow-y-auto');
	await expect(firstFile).toBeInViewport();
	await firstFile.hover();
	await page.mouse.wheel(0, 10_000);
	await expect(panel.getByText("file-119.ts", { exact: true })).toBeInViewport();
	await expect.poll(() => changes.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
	await page.mouse.wheel(0, -10_000);
	await expect.poll(() => changes.evaluate((element) => element.scrollTop)).toBe(0);
	await expect(panel.getByText("file-000.ts", { exact: true })).toBeInViewport();
});

for (const mode of ["single", "multiple"]) {
	test(`${mode} repository: long history subjects stay within the drawer and show an ellipsis`, async ({ page }) => {
		await page.setViewportSize({ width: 480, height: 600 });
		await page.goto(`${baseUrl}?mode=${mode}&width=300&history=long`);
		const fixture = page.getByTestId("git-drawer-fixture");
		await fixture.getByRole("button", { name: "源代码管理图", exact: true }).click();
		const row = fixture.locator(".git-history-row");
		await expect(row).toBeVisible();
		const layout = await row.evaluate((element) => {
			const bounds = element.getBoundingClientRect();
			const list = element.closest('[role="list"]')!;
			return { right: bounds.right, width: bounds.width, scrollWidth: list.scrollWidth, clientWidth: list.clientWidth };
		});
		const drawer = await fixture.boundingBox();
		if (!drawer) throw new Error("Missing drawer bounds");
		expect(layout.right).toBeLessThanOrEqual(drawer.x + drawer.width);
		expect(layout.width).toBeLessThanOrEqual(drawer.width);
		expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
		// 检查提交标题本身的省略呈现，外层裁剪会让文字突然截断而没有省略号。
		const subject = row.getByText(/^fix:/, { exact: false });
		await expect(subject).toHaveCSS("text-overflow", "ellipsis");
		expect(await subject.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
	});
	test(`source control graph opens on the checked-out branch and keeps a hand-picked filter (${mode})`, async ({ page }) => {
		await page.goto(`${baseUrl}?mode=${mode}&width=420&history=long`);
		const fixture = page.getByTestId("git-drawer-fixture");
		await fixture.getByRole("button", { name: "源代码管理图", exact: true }).click();
		const graph = fixture.locator('[id^="git-pane-"][id$="-graph"]');
		const filter = graph.getByRole("combobox", { name: "筛选引用" });
		// 默认不再拉全分支：跟随左上角的当前分支 main。
		await expect(filter).toHaveText("main");
		await expect.poll(() => page.evaluate(() => (window as unknown as { __commitLogCalls: { ref?: string; allBranches?: boolean }[] }).__commitLogCalls.at(-1))).toEqual({ ref: "main", allBranches: false });
		// 手选「全部」后，后续轮询（分支信息重新到达）不得把它抹回当前分支。
		await filter.click();
		await page.getByRole("option", { name: "全部" }).click();
		await expect(filter).toHaveText("全部");
		await graph.getByRole("button", { name: "刷新" }).click();
		await expect(filter).toHaveText("全部");
		await expect.poll(() => page.evaluate(() => (window as unknown as { __commitLogCalls: { ref?: string; allBranches?: boolean }[] }).__commitLogCalls.at(-1))).toEqual({ ref: undefined, allBranches: true });
	});
}

for (const count of [8, 120]) {
	test(`multiple repositories with ${count} files: wheel passes through files and headers to the repository list`, async ({ page }) => {
		await page.goto(`${baseUrl}?mode=multiple&count=${count}&height=360`);
		const fixture = page.getByTestId("git-drawer-fixture");
		const repositories = fixture.locator(":scope > .git-panel > .overflow-y-auto");
		const panels = fixture.locator(".git-panel[aria-label]");
		await expect(panels).toHaveCount(3);
		const firstPanel = panels.first();
		const firstFile = firstPanel.getByText("file-000.ts", { exact: true });
		await expect(firstFile).toBeInViewport();

		// Cover both VirtualStack's plain rows and virtual rows without scrolling locators into view.
		const targets = [firstFile, firstPanel.locator("button[aria-expanded]").first(), firstPanel.locator('[role="button"][aria-expanded]').first()];
		for (const target of targets) {
			await target.hover();
			await page.mouse.wheel(0, 120);
			await expect.poll(() => repositories.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
			await page.mouse.wheel(0, -120);
			await expect.poll(() => repositories.evaluate((element) => element.scrollTop)).toBe(0);
		}

		await firstFile.hover();
		await page.mouse.wheel(0, 10_000);
		const lastFile = panels.nth(1).getByText(`file-${String(count - 1).padStart(3, "0")}.ts`, { exact: true });
		await expect(lastFile).toBeInViewport();
		await lastFile.hover();
		await page.mouse.wheel(0, -10_000);
		await expect.poll(() => repositories.evaluate((element) => element.scrollTop)).toBe(0);
		await expect(firstFile).toBeInViewport();
	});
}
