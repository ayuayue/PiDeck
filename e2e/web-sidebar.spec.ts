import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * Web 移动抽屉回归：项目和聊天已分区，项目页只展示工作目录。
 * - 搜索框、项目行、会话行共用同一左缘与至少 44px 触屏行高，选中行胶囊圆角；
 * - 搜索只保留有命中的项目（空项目不再占位），清除后完整恢复；
 * - 无结果时给统一的空态与「清除」出口。
 *
 * 按 aria-expanded 和 aria-current 检查展开及选中状态。
 */
const projectA = makeSeedProject("pideck-dev", "sidebar-a");
const projectB = makeSeedProject("proxy-bridge", "sidebar-b");
const projectC = makeSeedProject("mygo-demo", "sidebar-c");

test.use({
	seedProjects: async ({}, use) => use([projectA, projectB, projectC]),
	seedSettings: {
		webServiceEnabled: true,
		webServiceHost: "127.0.0.1",
		webServicePort: 8771,
		webServiceRequiresAuth: false,
	},
});

const BASE = "http://127.0.0.1:8771";

async function waitForHealthy() {
	for (let attempt = 0; attempt < 40; attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 500));
		const health = await fetch(`${BASE}/api/health`).catch(() => null);
		if (health?.ok) return true;
	}
	return false;
}

test("web sidebar: unified rows and search only keeps matching projects", async ({ app }) => {
	test.setTimeout(120_000);
	expect(await waitForHealthy()).toBe(true);
	const page = await app.firstWindow();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(BASE);
	await expect(page.locator(".app")).toBeVisible({ timeout: 20_000 });
	await expect(page.locator("textarea#prompt")).toBeVisible();

	// 通过 Web API 造会话：A 两条命中、B 一条、C 故意留空
	const created = await page.evaluate(async () => {
		const state = await (await fetch("/api/state")).json();
		const projects = (state.projects ?? []).filter((p: { kind?: string }) => p.kind !== "chat");
		const seeds = [
			{ projectId: projects[0]?.id, title: "Alpha probe" },
			{ projectId: projects[0]?.id, title: "Alpha follow-up" },
			{ projectId: projects[1]?.id, title: "Beta note" },
		];
		let count = 0;
		for (const seed of seeds) {
			if (!seed.projectId) continue;
			const res = await fetch("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: seed.projectId }) });
			const id = (await res.json())?.session?.id;
			if (!id) continue;
			await fetch(`/api/sessions/${encodeURIComponent(id)}/update`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: seed.title }) });
			count += 1;
		}
		return count;
	});
	expect(created).toBe(3);
	await page.reload();
	await expect(page.locator("textarea#prompt")).toBeVisible({ timeout: 20_000 });

	await page.locator(".mobile-sidebar-toggle").first().click();
	await expect(page.locator(".chat-list-pane")).toHaveClass(/mobile-open/);
	// 抽屉 180ms 滑入动画结束再量几何，否则会读到过渡中的偏移
	await expect.poll(async () => (await page.locator(".chat-list-pane").boundingBox())?.x ?? -1).toBe(0);

	const drawer = page.locator(".chat-list-pane");
	const projectsTab = drawer.getByTestId("mobile-drawer-tab-projects");
	await projectsTab.click();
	const projects = drawer.locator("[data-project-row-id]");
	const toggles = projects.locator(":scope > div:first-child > button[aria-expanded]");
	await expect(toggles).toHaveCount(3);
	for (const toggle of await toggles.all()) {
		if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
	}
	const sessions = projects.getByRole("button", { name: /Alpha probe|Alpha follow-up|Beta note/ });
	await expect(sessions).toHaveCount(3);
	await sessions.first().click();
	await expect(drawer).not.toHaveClass(/mobile-open/);
	await page.locator(".mobile-sidebar-toggle").first().click();
	await expect(drawer).toHaveClass(/mobile-open/);
	await projectsTab.click();
	await expect.poll(async () => (await drawer.boundingBox())?.x ?? -1).toBe(0);
	const active = projects.locator('button[aria-current="true"]');
	await expect(active).toHaveCount(1);

	const input = drawer.locator('input[inputmode="search"]');
	const field = input.locator("..");
	const fieldBox = (await field.boundingBox())!;
	for (const row of [field, toggles.first().locator(".."), active.locator("..")]) {
		const box = (await row.boundingBox())!;
		expect(box.height).toBeGreaterThanOrEqual(44);
		expect(Math.abs(box.x - fieldBox.x)).toBeLessThanOrEqual(1);
	}
	await expect(active.locator("..")).toHaveClass(/rounded-full/);

	const clear = field.getByRole("button");
	const empty = drawer.getByText(/无匹配结果|No results|No matches/i);
	await input.fill("Alpha");
	await expect(projects).toHaveCount(1);
	await expect(projects).toHaveAttribute("data-project-row-id", projectA.id);
	await expect(sessions).toHaveCount(2);
	await expect(empty).toBeHidden();
	await clear.click();
	await expect(input).toHaveValue("");
	await expect(projects).toHaveCount(3);

	await input.fill("zzz-no-such-session");
	await expect(empty).toBeVisible();
	await expect(projects).toHaveCount(0);
	await clear.click();
	await expect(input).toHaveValue("");
	await expect(projects).toHaveCount(3);
});
