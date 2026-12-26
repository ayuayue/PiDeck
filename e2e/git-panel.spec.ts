import { test, expect } from "./mock-pi-fixture";
import { execSync } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Git 面板端到端（#113 3.4-14）：真实临时 git 仓库 + mock pi 环境，
 * 覆盖 状态(status) → 行内 diff → 暂存 → 提交 的完整链路，
 * 并在仓库侧用 git log 复核提交真实落盘。
 */

// 仓库路径避开 isEphemeralProjectPath 过滤名单（pideck-git-e2e 会被启动时清掉）
const repoDir = join(tmpdir(), "pideck-seed-git-repo");

function git(args: string) {
	return execSync(`git ${args}`, { cwd: repoDir, encoding: "utf8" }).trim();
}

// 仓库在模块加载时就绪（fixture 启动 app 前执行），用固定路径便于用例内直接变更文件
rmSync(repoDir, { recursive: true, force: true });
mkdirSync(repoDir, { recursive: true });
git("init -b main");
git("config user.email e2e@pideck.local");
git("config user.name pideck-e2e");
writeFileSync(join(repoDir, "a.txt"), "hello\n");
git("add .");
git("commit -m init");

test.use({
	seedProjects: [{ id: "e2e-git-repo", name: "GitE2E", path: repoDir }],
});

test("git panel: status -> diff -> stage -> commit", async ({ window }) => {
	test.setTimeout(120_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });

	// 侧栏分段(56469f95)后默认停在「聊天」分段，工作区项目行在「项目」分段下，先切换
	await window.getByRole("tab", { name: "项目" }).click();
	// 选中种子项目（项目行显示项目 name，非路径 basename），并在该项目下新建会话草案
	// （头部抽屉开关只在有会话视图时渲染；注意「新建 Agent」图标每个项目行都有，
	//  必须限定在目标项目行内点击，否则会落到聊天项目上）
	const projectRow = window.locator(".conversation", { hasText: "GitE2E" }).first();
	await projectRow.click();
	await projectRow.getByTitle("普通会话").first().click();
	await expect(window.locator(".composer .rich-input")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });

	// 先展开抽屉（rail 只在抽屉打开期间渲染），再切到 Git tab
	await window.locator(".header-drawer-toggle").first().click();
	await expect(window.locator(".detail-drawer")).toHaveAttribute("data-open", "true", { timeout: 5000 });
	await window.locator('[data-testid="drawer-launcher-git"]').click();
	// GitPanel 新组件（带 aria-label）与旧 GitDrawerHost 都带 .git-panel class，
	// 用 aria-label 精确定位新面板（旧壳无 aria-label），不用 bg 类区分新旧。
	const panel = window.locator(".git-panel[aria-label]");
	await expect(panel).toBeVisible({ timeout: 15_000 });
	// 分支标签反映真实仓库状态
	await expect(panel.locator(".git-branch-label")).toHaveText("main", { timeout: 15_000 });

	// 面板头的紧凑下拉（分支筛选 chip）必须整个落在 32px 标题栏内。
	// 回归：基类 data-[size=default]:h-9（36px）特定性压过 h-6，chip 被撑到 36px，
	// 上下各溢 2px 并盖过标题栏下边线。
	const chipFit = await panel.evaluate((root) => {
		const trigger = root.querySelector('[data-slot="select-trigger"]');
		const header = trigger?.parentElement?.parentElement ?? null;
		if (!trigger || !header) return null;
		const triggerRect = trigger.getBoundingClientRect();
		const headerRect = header.getBoundingClientRect();
		return { triggerHeight: triggerRect.height, headerHeight: headerRect.height, overflowBottom: triggerRect.bottom - headerRect.bottom };
	});
	expect(chipFit).not.toBeNull();
	expect(chipFit!.overflowBottom).toBeLessThanOrEqual(0);
	expect(chipFit!.triggerHeight).toBeLessThanOrEqual(chipFit!.headerHeight - 4);

	// 制造一处工作区改动并刷新状态
	appendFileSync(join(repoDir, "a.txt"), "changed by e2e\n");
	// 刷新按钮在顶部仓库/分支栏的「同步组」里（aria-label="刷新"）；旧的 #git-pane-changes id
	// 已改为 useId 动态 id（git-pane-:rN:-changes），无法硬编码，按可访问名定位。
	await panel.getByRole("button", { name: "刷新" }).first().click();
	const changedFile = panel.locator(".git-resource-name", { hasText: "a.txt" }).first();
	await expect(changedFile).toBeVisible({ timeout: 15_000 });

	// 行内 diff：点击文件名打开工作区 diff 查看器，确认内容后关闭
	await panel.locator(".git-resource-open", { hasText: "a.txt" }).first().click();
	const diffHeader = window.locator(".file-diff-header");
	await expect(diffHeader).toBeVisible({ timeout: 10_000 });
	// 文件名已移到外置 chrome Tab 栏（chromeTabsExternal，tab 文本 “a.txt (更改)”），
	// FileDiffViewer 内嵌 .file-diff-tab 只在非外置（showInlineTabs）时渲染。
	await expect(window.locator('[role="tab"]', { hasText: "a.txt" })).toBeVisible({ timeout: 10_000 });
	// 再点已激活的 Git 标签只退出差异视图，不收起面板。
	await window.getByTestId("drawer-rail-git").click();
	await expect(diffHeader).toBeHidden();
	await expect(panel).toBeVisible();
	await panel.locator(".git-resource-open", { hasText: "a.txt" }).first().click();
	await expect(diffHeader).toBeVisible();
	// 关闭按钮已从 .file-diff-close class 改为 aria-label="关闭"（FileDiffViewer header 区）
	await window.locator(".file-diff-header-actions").getByRole("button", { name: "关闭" }).click();
	await expect(diffHeader).toBeHidden();

	// 全部暂存 → 提交
	await panel.getByRole("button", { name: "全部暂存" }).click();
	await expect(panel.locator(".git-scm-input")).toBeEnabled({ timeout: 10_000 });
	await panel.locator(".git-scm-input").fill("e2e: update a.txt");
	await panel.locator(".git-commit-btn").click();

	// 提交后面板回到「没有待提交的更改」
	await expect(panel.locator(".git-status-msg")).toContainText("没有待提交的更改", { timeout: 15_000 });

	// 仓库侧复核：提交真实存在且为最新一条
	const log = git("log --oneline -2");
	expect(log.split("\n")[0]).toContain("e2e: update a.txt");
});
