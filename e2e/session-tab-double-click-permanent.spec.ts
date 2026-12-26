import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("TabDoubleClick");
const titles = ["双击固定一", "双击固定二"];
const seedSessionFiles = titles.map((title, index) => ({
	projectPath: project.path,
	fileName: `tab-double-click-${index}.jsonl`,
	entries: [
		{ type: "session", version: 3, id: `tab-double-click-${index}`, name: title, cwd: project.path, timestamp: new Date().toISOString() },
		{ type: "message", id: "u1", parentId: `tab-double-click-${index}`, timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: title }] } },
	],
}));
test.use({ seedProjects: [project], seedSessionFiles: async ({}, use) => use(seedSessionFiles), seedSettings: { sessionTabOpenMode: "preview", standbyRuntimeEnabled: false } });

test("sidebar double-click opens permanent tabs under normal motion", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window.locator(".conversation", { hasText: project.name }).first().click();
	for (const title of titles) {
		const row = window.locator(".history-session-row", { hasText: title }).first();
		await expect(row).toBeVisible({ timeout: 10_000 });
		await row.dblclick();
	}
	const tabs = window.locator(".session-tabs-bar [role=tab]");
	await expect(tabs).toHaveCount(2);
	for (const tab of await tabs.all()) await expect(tab).not.toHaveClass(/italic/);
});

test("double-clicking a preview tab promotes it to permanent", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window.locator(".conversation", { hasText: project.name }).first().click();
	const row = window.locator(".history-session-row", { hasText: titles[0] }).first();
	await expect(row).toBeVisible({ timeout: 10_000 });
	await row.click();
	const tab = window.locator(".session-tabs-bar [role=tab]").filter({ hasText: titles[0] }).first();
	await expect(tab).toBeVisible({ timeout: 10_000 });
	await expect(tab).toHaveClass(/italic/);
	await tab.dblclick();
	await expect(tab).not.toHaveClass(/italic/, { timeout: 5_000 });
});
