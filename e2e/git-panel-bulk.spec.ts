import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "./mock-pi-fixture";

/**
 * 真实 Electron + 真实 Git 的大批量链路：5001 项超出单仓初始窗口，
 * 未加载完整时禁止批量与提交；加载后按 1000 个 IPC 目标上限分批暂存并提交。
 * 目标路径较长，同时覆盖超过命令行长度阈值后的 --pathspec-from-file=- stdin 通道。
 */
const repoDir = join(tmpdir(), "pideck-seed-bulk-git-repo");

function git(args: string) {
	return execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
}

rmSync(repoDir, { recursive: true, force: true });
mkdirSync(repoDir, { recursive: true });
git(["init", "-b", "main"]);
git(["config", "user.email", "e2e@pideck.local"]);
git(["config", "user.name", "pideck-e2e"]);
writeFileSync(join(repoDir, "a.txt"), "hello\n");
git(["add", "."]);
git(["commit", "-m", "init"]);

test.use({
	seedProjects: [{ id: "e2e-git-bulk", name: "GitBulkE2E", path: repoDir }],
});

test("git panel: 5001 files load window, batch past the 1000-target IPC cap and commit", async ({ window }) => {
	test.setTimeout(120_000);
	const bulkDir = join(repoDir, "bulk");
	mkdirSync(bulkDir, { recursive: true });
	const pad = "long-name-segment-".repeat(4);
	for (let i = 0; i < 5001; i++) {
		writeFileSync(join(bulkDir, `f-${String(i).padStart(4, "0")}-${pad}.txt`), "x\n");
	}

	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目" }).click();
	const projectRow = window.locator(".conversation", { hasText: "GitBulkE2E" }).first();
	await projectRow.click();
	await projectRow.getByTitle("普通会话").first().click();
	await expect(window.locator(".composer .rich-input")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
	await window.locator(".header-drawer-toggle").first().click();
	await expect(window.locator(".detail-drawer")).toHaveAttribute("data-open", "true", { timeout: 5000 });
	await window.getByTestId("drawer-launcher-git").click();
	const panel = window.locator(".git-panel[aria-label]");

	await expect(panel.locator('[data-testid="git-status-truncated"]')).toContainText("5000 / 5001", { timeout: 20_000 });
	await panel.locator("textarea").fill("e2e: bulk 5001");
	await expect(panel.locator(".git-commit-btn")).toBeDisabled();
	await expect(panel.getByRole("button", { name: "全部暂存" })).toHaveCount(0);

	await panel.getByRole("button", { name: "加载更多" }).click();
	await expect(panel.locator('[data-testid="git-status-truncated"]')).toHaveCount(0, { timeout: 20_000 });
	const stageAll = panel.getByRole("button", { name: "全部暂存" });
	await expect(stageAll).toBeEnabled({ timeout: 20_000 });
	await stageAll.click();

	await expect.poll(() => git(["diff", "--cached", "--name-only"]).split("\n").filter(Boolean).length, { timeout: 30_000 }).toBe(5001);
	await expect(panel.locator(".git-commit-btn")).toBeEnabled({ timeout: 20_000 });
	await panel.locator(".git-commit-btn").click();
	await expect(panel.locator(".git-status-msg")).toContainText("没有待提交的更改", { timeout: 30_000 });
	expect(git(["log", "-1", "--format=%s"])).toBe("e2e: bulk 5001");
	expect(git(["status", "--porcelain"])).toBe("");
});
