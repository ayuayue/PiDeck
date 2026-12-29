import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron, type Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openSettings } from "./open-session";
import type { SkillSedimentProposal, SkillSedimentProposalStatus } from "../src/shared/types/skillSediment";

const project = makeSeedProject("SedimentLifecycle");
const now = Date.now();
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const name = "release-check";
const markdown = "---\nname: release-check\ndescription: Verify a release candidate.\n---\n\n# release-check\n\n## Procedure\n\n1. Run typecheck.\n";
const skillDir = join(project.path, ".agents", "skills", name);
const skillPath = join(skillDir, "SKILL.md");
function proposal(id: string, status: SkillSedimentProposalStatus, label: string): SkillSedimentProposal {
	return {
		id,
		status,
		name: label,
		description: "定位故障、验证修复，将多步操作整理成可复用工作流。",
		reason: "已验证流程，记录关键命令和验证方式。",
		action: "create",
		scope: "project",
		suggestedTargetKind: "project-agents",
		projectId: project.id,
		sessionId: "example-session",
		sessionTitle: "检查与验证",
		backend: "pi",
		sourceKind: "mcp",
		evidenceQuotes: [],
		confidence: "high",
		fingerprint: sha(id),
		createdAt: now - 60_000,
		updatedAt: now - 1000,
		expiresAt: now + 86_400_000,
	};
}
const dismissed = proposal("ignored", "dismissed", "clash-node-dns-hijack-diagnosis");
const expired = proposal("outdated", "expired", "a-long-workflow-name-for-release-checks-and-mixed-language-中文验证操作流程");
const saved = { ...proposal("saved", "approved", name), savedPath: skillPath, savedTargetKind: "project-agents" };
const pending = {
	...proposal("pending", "ready", "pending-check"),
	draft: { name: "pending-check", description: "Run checks", markdown: markdown.replaceAll(name, "pending-check"), whenToUse: "Before release", procedure: ["Run typecheck"], pitfalls: [], verification: ["Exit code 0"], approvalHash: sha(markdown.replaceAll(name, "pending-check")) },
};
const registry = { id: "managed-release", name, path: skillPath, targetKind: "project-agents", scope: "project", projectId: project.id, contentHash: sha(markdown), useCount: 4, createdAt: now - 10_000, updatedAt: now - 2000 };
const state = {
	version: 1,
	sessions: {},
	mutedSessions: ["session-a", "session-b"],
	consecutiveDismisses: 1,
	cooldownUntil: now + 86_400_000,
	dismissedFingerprints: [{ fingerprint: dismissed.fingerprint, dismissedAt: now - 1000 }],
	lastRunAt: now - 30_000,
	lastSkipReason: "上次只是一次性任务，没有跨场景复用价值。".repeat(5),
};
test.use({ seedProjects: [project], seedSettings: { theme: "light", skillSediment: { autoProposeEnabled: true, minToolCalls: 8, model: null } }, seedSkillSediment: { proposals: [dismissed, expired, saved, pending], registry: [registry], state } });

async function workspace(page: Page) {
	await expect(page.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const settings = await openSettings(page);
	await settings.getByRole("tab", { name: "技能沉淀", exact: true }).click();
	return settings;
}
async function photo(page: Page, file: string) {
	if (!process.env.PIDECK_SEDIMENT_SHOTS) return;
	const notices = page.locator('[data-sonner-toast] button[title="关闭"], [data-sonner-toast] button[title="Close"]');
	for (let i = 0; i < 8; i++) {
		const button = notices.first();
		if (!(await button.isVisible().catch(() => false))) break;
		await button.click({ timeout: 1500 }).catch(() => undefined);
	}
	await page.waitForTimeout(300);
	await page.screenshot({ path: join(process.env.PIDECK_SEDIMENT_SHOTS, file + ".png"), scale: "css" });
}

test("history deletion, cancellation and state controls never delete managed skill files; deletion survives restart", async ({ app, window }) => {
	test.setTimeout(150_000);
	mkdirSync(skillDir, { recursive: true });
	writeFileSync(skillPath, markdown);
	const settings = await workspace(window);
	await expect(settings.getByRole("tab", { name: "待处理 (1)", exact: true })).toBeVisible();
	await expect(settings.getByTestId("skill-sediment-proposal-pending")).toBeVisible();
	await expect(settings.getByTestId("skill-sediment-proposal-pending").getByRole("button", { name: "删除记录" })).toHaveCount(0);
	await settings.getByRole("tab", { name: "历史记录 (3)", exact: true }).click();
	const ignored = settings.getByTestId("skill-sediment-proposal-ignored");
	await ignored.getByRole("button", { name: "删除记录" }).click();
	const confirm = window.getByRole("alertdialog");
	await expect(confirm).toContainText("会话内容、冷却和静音设置都不会改变");
	await photo(window, "02-delete-confirm");
	await window.keyboard.press("Escape");
	await expect(ignored).toBeVisible();
	await ignored.getByRole("button", { name: "删除记录" }).click();
	await confirm.getByRole("button", { name: "删除记录", exact: true }).click();
	await expect(ignored).toHaveCount(0);
	await expect(settings.getByRole("tab", { name: "历史记录 (2)", exact: true })).toBeFocused();
	await settings.getByRole("combobox", { name: "筛选提案历史" }).click();
	await window.getByRole("option", { name: "已忽略", exact: true }).click();
	await expect(settings.getByText("没有匹配的记录", { exact: true })).toBeVisible();
	await settings.getByRole("combobox", { name: "筛选提案历史" }).click();
	await window.getByRole("option", { name: "已保存", exact: true }).click();
	await settings.getByTestId("skill-sediment-proposal-saved").getByRole("button", { name: "删除记录" }).click();
	await confirm.getByRole("button", { name: "删除记录", exact: true }).click();
	await expect(settings.getByRole("tab", { name: "历史记录 (1)", exact: true })).toBeVisible();
	await settings.getByRole("tab", { name: "受管技能 (1)", exact: true }).click();
	await expect(settings.getByTestId("skill-sediment-managed-release-check")).toBeVisible();
	expect(readFileSync(skillPath, "utf8")).toBe(markdown);
	const userData = await app.evaluate(({ app }) => app.getPath("userData"));
	const records = () => JSON.parse(readFileSync(join(userData, "skill-sediment", "proposals.json"), "utf8")).proposals.map((p: SkillSedimentProposal) => p.id);
	expect(records()).toEqual(expect.arrayContaining(["outdated", "pending"]));
	expect(records()).not.toContain("ignored");
	expect(records()).not.toContain("saved");
	await settings.getByRole("button", { name: "解除全部静音", exact: true }).click();
	await expect(settings.getByText(/冷却至/)).toBeVisible();
	await expect(settings.getByRole("button", { name: "解除全部静音", exact: true })).toHaveCount(0);
	await settings.getByRole("button", { name: "重置冷却", exact: true }).click();
	await expect(settings.getByText(/冷却至/)).toHaveCount(0);
	expect(JSON.parse(readFileSync(join(userData, "skill-sediment", "state.json"), "utf8")).dismissedFingerprints).toHaveLength(1);
	const launch = await app.evaluate(() => ({ executablePath: process.execPath, args: process.argv.slice(1), env: process.env }));
	await app.close();
	const restarted = await electron.launch(launch);
	try {
		const page = await restarted.firstWindow();
		await page.waitForLoadState("domcontentloaded");
		await expect(page.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await page.waitForFunction(() => !!window.piDesktop);
		const proposals = await page.evaluate(async () => window.piDesktop.skillSediment.list());
		expect(proposals.ok && proposals.value.map((p) => p.id)).toEqual(expect.arrayContaining(["outdated", "pending"]));
		if (!proposals.ok) throw Error(proposals.code);
		expect(proposals.value.map((p) => p.id)).not.toContain("ignored");
		expect(proposals.value.map((p) => p.id)).not.toContain("saved");
		expect(existsSync(skillPath)).toBe(true);
	} finally {
		await restarted.close();
	}
});

test("confirmation rejects stale status, retains the error, and cancellation leaves the record", async ({ app, window }) => {
	const settings = await workspace(window);
	await settings.getByRole("tab", { name: /历史记录/ }).click();
	await settings.getByTestId("skill-sediment-proposal-ignored").getByRole("button", { name: "删除记录" }).click();
	const userData = await app.evaluate(({ app }) => app.getPath("userData"));
	const path = join(userData, "skill-sediment", "proposals.json");
	const file = JSON.parse(readFileSync(path, "utf8"));
	file.proposals = file.proposals.map((p: SkillSedimentProposal) => (p.id === "ignored" ? { ...p, status: "approved" } : p));
	writeFileSync(path, JSON.stringify(file));
	const confirm = window.getByRole("alertdialog");
	await confirm.getByRole("button", { name: "删除记录", exact: true }).click();
	await expect(confirm.getByRole("alert")).toContainText("此提案已失效");
	await photo(window, "03-delete-error");
	await confirm.getByRole("button", { name: "取消", exact: true }).click();
	expect(JSON.parse(readFileSync(path, "utf8")).proposals).toHaveLength(4);
});

test("workspace layouts and controls fit wide, narrow, dark, terminal, wallpaper and English", async ({ app, window }) => {
	test.setTimeout(150_000);
	const settings = await workspace(window);
	await settings.getByRole("tab", { name: /历史记录/ }).click();
	await expect(settings.getByText(state.lastSkipReason, { exact: false })).toBeHidden();
	await photo(window, "01-history-wide");
	await expect.poll(() => settings.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
	const configs = [
		{ width: 880, theme: "light", themeStyle: "classic", themePalette: "classic-green", accent: "default", language: "zh-CN", navLabel: "技能沉淀", file: "11-history-minimum" },
		{ width: 760, theme: "light", themeStyle: "classic", themePalette: "classic-green", accent: "default", language: "zh-CN", navLabel: "技能沉淀", file: "12-history-horizontal" },
		{ width: 1050, theme: "dark", themeStyle: "classic", themePalette: "sea-blue", accent: "blue", language: "zh-CN", navLabel: "技能沉淀", file: "04-history-dark" },
		{ width: 900, theme: "dark", themeStyle: "terminal", themePalette: "tui", accent: "default", language: "zh-CN", navLabel: "技能沉淀", file: "05-history-terminal" },
		{ width: 760, theme: "light", themeStyle: "classic", themePalette: "classic-green", accent: "default", language: "en-US", navLabel: "Skill Sedimentation", file: "06-history-english" },
	];
	for (const config of configs) {
		await app.evaluate(({ BrowserWindow }, width) => {
			const win = BrowserWindow.getAllWindows().find((w) => w.getURL().includes("index.html"))!;
			win.setMinimumSize(500, 500);
			win.setSize(width, 900);
		}, config.width);
		await window.evaluate(async (config) => {
			const before = await window.piDesktop.settings.get();
			await window.piDesktop.settings.update({ ...before, ...config });
		}, config);
		await window.waitForTimeout(400);
		await expect(window.locator("html")).toHaveAttribute("data-theme", config.theme);
		await expect(window.locator("html")).toHaveAttribute("data-appearance", config.themeStyle);
		await expect(window.locator("html")).toHaveAttribute("data-palette", config.themePalette);
		// 共享设置外壳在视口 ≤820px 时把设置导航移到上方；其余宽度保持左侧竖排。
		const horizontal = await window.evaluate(() => innerWidth <= 820);
		await expect
			.poll(() =>
				settings.evaluate((el, horizontal) => {
					const nav = [...el.querySelectorAll('[role="tablist"]')].find((node) => node.querySelector("strong") && node.querySelectorAll('[role="tab"]').length > 3);
					const input = [...el.querySelectorAll('input[type="search"]')].find((node) => node.getBoundingClientRect().width > 0);
					if (!nav || !input) return false;
					const a = nav.getBoundingClientRect(),
						b = input.getBoundingClientRect();
					const fits = el.scrollWidth <= el.clientWidth + 1;
					return a.width > 0 && b.width > 0 && b.right <= innerWidth + 1 && fits && (horizontal ? a.bottom <= b.top + 1 && a.left <= b.left : a.right <= b.left + 1 && a.bottom > b.bottom);
				}, horizontal),
			)
			.toBe(true);
		if (horizontal) {
			const activeNav = settings.getByRole("tab", { name: config.navLabel, exact: true });
			await activeNav.scrollIntoViewIfNeeded();
			await expect(activeNav).toBeVisible();
		}
		await expect.poll(() => settings.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
		await photo(window, config.file);
	}
	const userData = await app.evaluate(({ app }) => app.getPath("userData"));
	mkdirSync(join(userData, "backgrounds"), { recursive: true });
	writeFileSync(join(userData, "backgrounds", "bg-sediment-test.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
	await window.evaluate(async () => {
		const current = await window.piDesktop.settings.get();
		await window.piDesktop.settings.update({ ...current, theme: "light", language: "zh-CN", themeStyle: "classic", themePalette: "classic-green", backgroundImage: "bg-sediment-test.png", backgroundImageOpacity: 0.2 });
	});
	await expect(window.locator("html")).toHaveAttribute("data-bg-image", "on");
	await window.waitForTimeout(300);
	await photo(window, "07-history-wallpaper");
	await window.evaluate(async () => {
		const current = await window.piDesktop.settings.get();
		await window.piDesktop.settings.update({ ...current, backgroundImage: "" });
	});
	await expect(window.locator("html")).toHaveAttribute("data-bg-image", "off");
	await settings.getByRole("tab", { name: /受管技能/ }).click();
	await photo(window, "08-managed-narrow");
	await settings.getByRole("tab", { name: /待处理/ }).click();
	await settings.getByTestId("skill-sediment-proposal-pending").getByRole("button", { name: "忽略", exact: true }).click();
	await expect(settings.getByText("暂无待处理提案", { exact: true })).toBeVisible();
	await photo(window, "09-empty-pending");
	await settings.getByRole("button", { name: "从记忆提炼", exact: true }).click();
	const confirm = window.getByRole("alertdialog");
	await expect(confirm).toContainText("全局、本机和所有项目");
	await photo(window, "10-memory-scope");
	await confirm.getByRole("button", { name: "取消", exact: true }).click();
});
