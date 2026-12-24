import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "./mock-pi-fixture";
import { settleStartupOverlays } from "./startupOverlays";

const projectAPath = mkdtempSync(join(tmpdir(), "pideck-composer-project-a-"));
const projectBPath = mkdtempSync(join(tmpdir(), "pideck-composer-project-b-"));

test.afterAll(async () => {
	await rm(projectAPath, { recursive: true, force: true });
	await rm(projectBPath, { recursive: true, force: true });
});

test("切换目录后回显、草稿与首发目标一致，发送后锁定目录和后端", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await settleStartupOverlays(window);
	const [projectA, projectB] = await window.evaluate(
		async (paths) => {
			const first = await window.piDesktop.projects.addByPath(paths[0]);
			const second = await window.piDesktop.projects.addByPath(paths[1]);
			return [first, second];
		},
		[projectAPath, projectBPath],
	);
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window.getByText(projectA.name, { exact: true }).first().click();
	await window.getByTestId("composer-add-menu").click();
	await expect(window.getByTestId("start-project-context")).toBeVisible();
	const picker = window.getByRole("combobox", { name: "选择要创建会话的项目" });
	await expect(picker).toContainText(projectA.name);
	const composer = window.locator(".composer .rich-input");
	await composer.fill("切换目录后保留的草稿");
	await picker.click();
	await window.getByRole("option", { name: projectB.name, exact: true }).click();
	await expect(picker).toContainText(projectB.name);
	await expect(composer).toHaveText("切换目录后保留的草稿");
	await expect(window.locator(".composer")).toHaveAttribute("data-session-id", "renderer:guide-bootstrap");
	await expect(window.locator('.composer .backend[role="combobox"]')).toBeVisible();
	await picker.press("Escape");
	await expect(window.getByRole("menu")).toHaveCount(0);
	await composer.click();
	await composer.press("Enter");
	await expect(window.locator(".message-timeline")).toContainText("Mock 回复：「切换目录后保留的草稿」", { timeout: 20_000 });
	await expect(picker).toHaveCount(0);
	await expect(window.locator('.composer .backend[role="combobox"]')).toHaveCount(0);
	await expect(window.locator(".composer .backend")).toHaveAttribute("title", "后端已锁定（已发送消息后不可切换）");
	const sessionId = await window.locator(".composer").getAttribute("data-session-id");
	const records = await window.evaluate((projectId) => window.piDesktop.sessions.listCatalog(projectId, { scan: false }), projectB.id);
	expect(records.find((record) => record.id === sessionId)?.projectId).toBe(projectB.id);
	await expect(window.locator('.session-tabs-bar [role="tab"]')).toHaveCount(1);
});
