import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openSettings } from "./open-session";

const seedProject = makeSeedProject("SkillSediment");

async function capture(page: Page, name: string) {
	if (!process.env.PIDECK_SEDIMENT_SHOTS) return;
	await page.waitForTimeout(450);
	await page.screenshot({ path: join(process.env.PIDECK_SEDIMENT_SHOTS, name + ".png"), scale: "css" });
}

async function expectReviewLayout(page: Page) {
	const dialog = page.getByTestId("skill-sediment-preview-dialog");
	await expect(dialog.getByTestId("skill-sediment-approve-btn")).toBeInViewport();
	await expect
		.poll(() =>
			dialog.evaluate((el) => {
				const box = el.getBoundingClientRect();
				const location = el.querySelector("#skill-sediment-target")!.getBoundingClientRect();
				const name = el.querySelector("#skill-sediment-name")!.getBoundingClientRect();
				const section = el.querySelector("section")!.getBoundingClientRect();
				if (section.height < 280 || section.bottom <= box.top) return false;
				const collision = location.left < name.right && location.right > name.left && location.top < name.bottom && location.bottom > name.top;
				return !collision && box.left >= 0 && box.right <= innerWidth && box.width >= Math.min(innerWidth - 80, 990) && el.scrollWidth <= el.clientWidth + 1 && location.right <= box.right + 1 && name.right <= box.right + 1;
			}),
		)
		.toBe(true);
}

const BASE_SKILL_CONTENT = `---\nname: demo-skill\ndescription: Use when running demo release checks.\n---\n\n# demo-skill\n\n## When to Use\n\nBefore releasing the demo service.\n\n## Procedure\n\n1. Run typecheck.\n`;

const UPDATED_SKILL_CONTENT = `---\nname: demo-skill\ndescription: Use when running demo release checks and smoke tests.\n---\n\n# demo-skill\n\n## When to Use\n\nBefore releasing the demo service.\n\n## Procedure\n\n1. Run typecheck.\n2. Run smoke verification.\n\n## Verification\n\n- Confirm exit code 0.\n`;

const CHECKLIST_REF_CONTENT = `- Verify typecheck exits 0\n- Verify smoke test passes\n`;

function sha256(text: string): string {
	return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

function approvalHash(markdown: string, references: Array<{ filename: string; content: string }>): string {
	if (references.length === 0) return sha256(markdown);
	const sorted = [...references].sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
	const parts = [markdown.replace(/\r\n/g, "\n"), ...sorted.map((ref) => `\0REF:${ref.filename}\0${ref.content.replace(/\r\n/g, "\n")}`)];
	return sha256(parts.join("\n"));
}

const sessionEntries = [
	{ id: "skill-sediment-session-hdr", type: "session" },
	{ id: "u1", parentId: "skill-sediment-session-hdr", type: "message", message: { role: "user", content: [{ type: "text", text: "技能沉淀 E2E 回归会话" }] } },
	{ id: "a1", parentId: "u1", type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "已完成 typecheck 与冒烟检查。" }] } },
];

test.use({
	seedProjects: [seedProject],
	seedSessionFiles: [{ projectPath: seedProject.path, entries: sessionEntries }],
});

test("skill sediment settings tab persists toggles and threshold", async ({ window }) => {
	test.setTimeout(120_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });

	const settings = await openSettings(window);
	await settings.getByRole("tab", { name: "技能沉淀", exact: true }).click();

	const autoSwitch = settings.locator("#settings-section-skillsediment-auto").getByRole("switch");
	await expect(autoSwitch).toBeVisible();
	await expect(autoSwitch).toHaveAttribute("aria-checked", "false");

	const thresholdInput = settings.getByRole("spinbutton", { name: "触发工具调用阈值" });
	await expect(thresholdInput).toHaveValue("8");

	await autoSwitch.click();
	await expect(autoSwitch).toHaveAttribute("aria-checked", "true");
	await thresholdInput.fill("12");
	await settings.getByRole("button", { name: "保存", exact: true }).click();
	await expect(settings.getByRole("button", { name: "取消", exact: true })).toHaveCount(0, { timeout: 10_000 });

	await settings.getByRole("button", { name: "关闭", exact: true }).click();
	const reopened = await openSettings(window);
	await reopened.getByRole("tab", { name: "技能沉淀", exact: true }).click();
	await expect(reopened.locator("#settings-section-skillsediment-auto").getByRole("switch")).toHaveAttribute("aria-checked", "true");
	await expect(reopened.getByRole("spinbutton", { name: "触发工具调用阈值" })).toHaveValue("12");
});

test("timeline strip, unified diff, secret scan block, references write, and cooldown reset", async ({ app, window }) => {
	test.setTimeout(150_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });

	// Create existing managed skill on disk inside the seeded project.
	const skillDir = join(seedProject.path, ".agents", "skills", "demo-skill");
	const skillFile = join(skillDir, "SKILL.md");
	mkdirSync(skillDir, { recursive: true });
	writeFileSync(skillFile, BASE_SKILL_CONTENT, "utf8");

	// Expand the seeded project first so background scan populates SessionCatalog.
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: seedProject.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	if ((await window.locator(".conversation", { hasText: "技能沉淀" }).count()) === 0) {
		await projectRow.click();
	}
	const sessionRow = window.locator(".conversation", { hasText: "技能沉淀" }).first();
	await expect(sessionRow).toBeVisible({ timeout: 30_000 });

	// Resolve real userData and catalog sessionId assigned by SessionCatalog.
	const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
	const sessionId = await window.evaluate(async (projectId) => {
		const api = (window as unknown as { piDesktop: { sessions: { listCatalog: (id: string, opts?: { scan?: boolean }) => Promise<Array<{ id: string; title?: string }>> } } }).piDesktop;
		const rows = await api.sessions.listCatalog(projectId, { scan: false });
		return rows.find((item) => item.title?.includes("技能沉淀"))?.id ?? rows[0]?.id ?? "";
	}, seedProject.id);
	expect(sessionId).toBeTruthy();

	const now = Date.now();
	const refs = [{ filename: "checklist.md", content: CHECKLIST_REF_CONTENT }];
	const sedimentRoot = join(userData, "skill-sediment");
	mkdirSync(sedimentRoot, { recursive: true });
	writeFileSync(
		join(sedimentRoot, "registry.json"),
		JSON.stringify({
			version: 1,
			entries: [
				{
					id: "managed-demo",
					name: "demo-skill",
					path: skillFile,
					scope: "project",
					targetKind: "project-agents",
					projectId: seedProject.id,
					sourceSessionId: sessionId,
					contentHash: sha256(BASE_SKILL_CONTENT),
					createdAt: now - 10_000,
					updatedAt: now - 10_000,
				},
			],
		}),
	);
	writeFileSync(
		join(sedimentRoot, "proposals.json"),
		JSON.stringify({
			version: 1,
			proposals: [
				{
					id: "prop-update-1",
					action: "update",
					status: "ready",
					confidence: "high",
					scope: "project",
					suggestedTargetKind: "project-agents",
					name: "demo-skill",
					description: "Updated demo release check",
					reason: "补充冒烟验证与检查清单",
					targetSkill: "demo-skill",
					sessionId,
					backend: "pi",
					projectId: seedProject.id,
					sessionTitle: "技能沉淀 E2E 回归会话",
					evidenceQuotes: [{ quote: "Confirmed smoke verification" }],
					fingerprint: sha256("demo-skill|update"),
					createdAt: now,
					updatedAt: now,
					expiresAt: now + 86_400_000,
					draft: {
						name: "demo-skill",
						description: "Use when running demo release checks and smoke tests.",
						whenToUse: "Before releasing the demo service.",
						procedure: ["Run typecheck.", "Run smoke verification."],
						pitfalls: [],
						verification: ["Confirm exit code 0."],
						markdown: UPDATED_SKILL_CONTENT,
						approvalHash: approvalHash(UPDATED_SKILL_CONTENT, refs),
						baseHash: sha256(BASE_SKILL_CONTENT),
						baseContent: BASE_SKILL_CONTENT,
						references: refs,
					},
				},
				{
					id: "prop-create-2",
					action: "create",
					status: "pending-brief",
					discovery: { version: "dismiss-only", messageCount: 2 },
					confidence: "medium",
					scope: "project",
					suggestedTargetKind: "project-agents",
					name: "second-skill",
					description: "Secondary workflow for dismiss test",
					reason: "测试忽略与冷却重置",
					sessionId,
					backend: "pi",
					projectId: seedProject.id,
					sessionTitle: "技能沉淀 E2E 回归会话",
					evidenceQuotes: [],
					fingerprint: sha256("second-skill|create"),
					createdAt: now - 1000,
					updatedAt: now - 1000,
					expiresAt: now + 86_400_000,
				},
			],
		}),
	);

	// Notify mounted atoms to reload proposals from disk, then open the session.
	await window.evaluate(async () => {
		const api = (window as unknown as { piDesktop: { skillSediment: { resetCooldown: () => Promise<unknown> } } }).piDesktop;
		await api.skillSediment.resetCooldown();
	});
	await sessionRow.click();

	const strip = window.getByTestId("session-skill-sediment-strip");
	await expect(strip).toBeVisible({ timeout: 15_000 });
	await expect(strip.getByText("demo-skill")).toBeVisible();

	// Open preview dialog -> Unified Diff & references/ checklist visible.
	await strip.getByRole("button", { name: "查看预览" }).click();
	const dialog = window.getByTestId("skill-sediment-preview-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog.getByTestId("skill-sediment-diff-view")).toBeVisible();
	await expect(dialog.getByTestId("skill-sediment-references")).toBeVisible();
	await expect(dialog.getByText("references/checklist.md")).toBeVisible();
	await expect(dialog.locator("#skill-sediment-target")).toBeDisabled();
	await expect(dialog.locator("#skill-sediment-name")).toHaveAttribute("readonly", "");
	await expectReviewLayout(window);
	await capture(window, "01-diff");
	await dialog.locator("section").getByRole("button", { name: "预览", exact: true }).click();
	await expect(dialog.getByTestId("skill-sediment-document")).toContainText("Run smoke verification");
	await capture(window, "02-read");

	// Switch to Edit -> inject secret -> approve must be blocked.
	await dialog.getByRole("button", { name: "编辑正文" }).click();
	const textarea = dialog.getByTestId("skill-sediment-markdown-input");
	await capture(window, "03-edit");
	await textarea.fill(`${UPDATED_SKILL_CONTENT}\nTOKEN=sk-ant-1234567890abcdefghijklmnop\n`);
	await dialog.getByTestId("skill-sediment-approve-btn").click();
	await expect(dialog.getByText("检测到疑似密钥或私钥内容")).toBeVisible({ timeout: 10_000 });
	expect(readFileSync(skillFile, "utf8")).toBe(BASE_SKILL_CONTENT);

	// 附件原先不存在。用户在审查期间新建同名文件也必须阻止覆盖。
	await textarea.fill(UPDATED_SKILL_CONTENT);
	const externalRef = join(skillDir, "references", "checklist.md");
	mkdirSync(join(skillDir, "references"), { recursive: true });
	writeFileSync(externalRef, "External checklist", "utf8");
	await dialog.getByTestId("skill-sediment-approve-btn").click();
	await expect(dialog.getByText(/正文或附件已变更/)).toBeVisible();
	expect(readFileSync(externalRef, "utf8")).toBe("External checklist");
	expect(readFileSync(skillFile, "utf8")).toBe(BASE_SKILL_CONTENT);
	await capture(window, "04-conflict");
	await expect(dialog.getByTestId("skill-sediment-approve-btn")).toBeDisabled();
	await dialog.getByRole("button", { name: "刷新差异" }).click();
	await expect(dialog.getByTestId("skill-sediment-diff-view")).toBeVisible();
	await expect(dialog.getByText(/将覆盖同名附件/)).toBeVisible();
	await dialog.getByRole("button", { name: "取消", exact: true }).click();
	await strip.getByRole("button", { name: "查看预览" }).click();
	await expect(dialog.getByTestId("skill-sediment-diff-view")).toBeVisible();
	await expect(dialog.getByText(/将覆盖同名附件/)).toBeVisible();
	await dialog.getByTestId("skill-sediment-approve-btn").click();
	await expect(dialog.getByText("已保存技能「demo-skill」")).toBeVisible({ timeout: 10_000 });
	expect(readFileSync(skillFile, "utf8")).toBe(UPDATED_SKILL_CONTENT);
	const checklistPath = join(skillDir, "references", "checklist.md");
	expect(existsSync(checklistPath)).toBe(true);
	expect(readFileSync(checklistPath, "utf8")).toBe(CHECKLIST_REF_CONTENT);
	await dialog.getByRole("button", { name: "关闭", exact: true }).first().click();

	// Open Settings -> Skill Sedimentation -> dismiss remaining proposal -> reset cooldown.
	const settings = await openSettings(window);
	await settings.getByRole("tab", { name: "技能沉淀", exact: true }).click();
	await expect(settings.getByText("second-skill")).toBeVisible({ timeout: 10_000 });
	await settings.getByRole("button", { name: "从记忆提炼" }).click();
	const memoryConfirm = window.getByRole("alertdialog");
	await expect(memoryConfirm).toContainText(/全局、本机和所有项目.*分析模型/);
	await memoryConfirm.getByRole("button", { name: "取消", exact: true }).click();
	await capture(window, "05-inbox");
	await settings.locator("article", { hasText: "second-skill" }).getByRole("button", { name: "忽略" }).click();
	const resetBtn = settings.getByRole("button", { name: "重置冷却" });
	await expect(resetBtn).toBeVisible({ timeout: 10_000 });
	await expect(settings.getByText(/冷却至/)).toBeVisible();
	await resetBtn.click();
	await expect(settings.getByText(/冷却至/)).toHaveCount(0, { timeout: 10_000 });

	// Expand managed skills -> archive demo-skill -> verify moved off disk -> restore -> verify back on disk.
	await settings.getByRole("tab", { name: /受管技能/ }).click();
	const managedRow = settings.getByTestId("skill-sediment-managed-demo-skill");
	await expect(managedRow).toBeVisible({ timeout: 10_000 });
	await managedRow.getByRole("button", { name: "归档" }).click();
	await expect(managedRow.getByText("已归档")).toBeVisible({ timeout: 10_000 });
	await capture(window, "06-archive");
	expect(existsSync(skillFile)).toBe(false);
	await managedRow.getByRole("button", { name: "恢复" }).click();
	await expect(managedRow.getByText("启用中")).toBeVisible({ timeout: 10_000 });
	expect(existsSync(skillFile)).toBe(true);
});

test.describe("readable skill review", () => {
	const name = "release-check";
	const description = "在发布候选版本前运行类型检查与冒烟验证。";
	const markdown = [
		"---",
		"name: " + name,
		"description: " + description,
		"---",
		"",
		"# " + name,
		"",
		"## When to Use",
		"",
		"每次提交发布候选版本前执行。",
		"",
		"## Procedure",
		"",
		"1. 在项目根目录运行 npm run typecheck。",
		"2. 启动应用并打开设置页。",
		"3. 打开首页，检查首屏与导航。",
		"",
		"## Pitfalls",
		"",
		"- 保留失败日志，修复后重新运行。",
		"",
		"## Verification",
		"",
		"- 检查退出码为 0。",
		"",
	].join("\n");
	const refs = [{ filename: "checklist.md", content: "- [ ] 类型检查通过\n- [ ] 设置页可用\n" }];
	const now = Date.now();
	const proposal = {
		id: "review-create",
		name,
		description,
		reason: "把反复执行的发布前检查整理为可复用流程。",
		sessionId: "preview-s",
		sessionTitle: "发布前检查流程",
		action: "create",
		status: "ready",
		confidence: "high",
		scope: "project",
		suggestedTargetKind: "project-agents",
		projectId: seedProject.id,
		backend: "pi",
		evidenceQuotes: [{ quote: "类型检查通过，首页和设置页都能正常打开。" }],
		createdAt: now,
		updatedAt: now,
		expiresAt: now + 86400000,
		fingerprint: sha256(name),
		draft: { name, description, markdown, references: refs, approvalHash: approvalHash(markdown, refs) },
	};
	test.use({ seedSkillSediment: { proposals: [proposal] } });

	async function openReview(page: Page) {
		await expect(page.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
		const settings = await openSettings(page);
		await settings.getByRole("tab", { name: "技能沉淀", exact: true }).click();
		await settings.locator("article", { hasText: name }).getByRole("button", { name: "查看预览" }).click();
		return page.getByTestId("skill-sediment-preview-dialog");
	}

	test.describe("unavailable original project", () => {
		test.use({ seedSkillSediment: { proposals: [{ ...proposal, projectId: "missing-project" }] } });
		test("orphaned create keeps its original project location and cannot be approved", async ({ window }) => {
			const dialog = await openReview(window);
			await expect(dialog.getByRole("alert")).toContainText("原项目不可用");
			await expect(dialog.locator("#skill-sediment-target")).toHaveText(/项目.*\.agents\/skills/);
			await expect(dialog.locator("#skill-sediment-target")).toBeDisabled();
			await expect(dialog.getByTestId("skill-sediment-approve-btn")).toBeDisabled();
			await capture(window, "10-orphan");
		});
	});

	test.describe("update conflict", () => {
		const suggested = markdown.replace("在项目根目录运行 npm run typecheck。", "运行发布检查。");
		const update = { ...proposal, action: "update", sourceKind: "mcp", targetSkill: name, draft: { ...proposal.draft, markdown: suggested, approvalHash: approvalHash(suggested, refs) } };
		test.use({ seedSkillSediment: { proposals: [update] } });
		test("refresh compares with the latest file, keeps edits and unchecked attachments and requires fresh consent", async ({ window }) => {
			const dir = join(seedProject.path, ".agents", "skills", name);
			const file = join(dir, "SKILL.md");
			mkdirSync(dir, { recursive: true });
			writeFileSync(file, markdown);
			const dialog = await openReview(window);
			const approve = dialog.getByTestId("skill-sediment-approve-btn");
			const attachment = dialog.getByRole("checkbox", { name: "checklist.md" });
			const consent = dialog.getByRole("checkbox", { name: /确认覆盖/ });
			await dialog.getByRole("button", { name: "编辑正文" }).click();
			const edited = suggested + "\n手工补充的验收条件\n";
			await dialog.getByTestId("skill-sediment-markdown-input").fill(edited);
			await attachment.uncheck();
			await approve.click();
			await expect(consent).not.toBeChecked();
			await consent.check();
			const external = markdown + "\n外部编辑器的修改\n";
			writeFileSync(file, external);
			await approve.click();
			await expect(dialog.getByRole("alert")).toContainText("正文或附件已变更");
			await expect(approve).toBeDisabled();
			await capture(window, "11-edit-conflict");
			await dialog.getByRole("button", { name: "刷新差异" }).click();
			const diff = dialog.getByTestId("skill-sediment-diff-view");
			await expect(diff.getByText("外部编辑器的修改")).toBeVisible();
			await expect(diff.getByText("手工补充的验收条件")).toBeVisible();
			await expect(attachment).not.toBeChecked();
			await expect(consent).not.toBeChecked();
			await expect(approve).toBeDisabled();
			expect(readFileSync(file, "utf8")).toBe(external);
			await capture(window, "12-refreshed");
			await consent.check();
			await approve.click();
			await expect(dialog.getByText("已保存技能「release-check」")).toBeVisible();
			expect(readFileSync(file, "utf8")).toBe(edited);
			expect(existsSync(join(dir, "references", "checklist.md"))).toBe(false);
		});
	});

	test.describe("managed directory identity", () => {
		const path = join(seedProject.path, ".agents", "skills", name, "SKILL.md");
		const record = { id: "managed-release", name, path, scope: "project", targetKind: "project-agents", projectId: seedProject.id, contentHash: sha256(markdown), createdAt: now - 4000, updatedAt: now - 4000 };
		const update = { ...proposal, action: "update", targetSkill: name, sourceKind: "mcp" };
		test.use({ seedSkillSediment: { proposals: [update], registry: [record] } });
		test("a handwritten replacement needs new consent and stays outside archive operations", async ({ window }) => {
			const dir = join(seedProject.path, ".agents", "skills", name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(path, markdown);
			renameSync(dir, join(seedProject.path, "previous-bundle"));
			mkdirSync(dir);
			const outside = markdown.replace("每次提交发布候选版本前执行。", "用户新建的独立手写版本。");
			writeFileSync(path, outside);
			const notes = join(dir, "notes.md");
			writeFileSync(notes, "独立笔记");
			const dialog = await openReview(window);
			const approve = dialog.getByTestId("skill-sediment-approve-btn");
			await approve.click();
			await expect(dialog.getByRole("checkbox", { name: /确认覆盖/ })).not.toBeChecked();
			await expect(approve).toBeDisabled();
			expect(readFileSync(path, "utf8")).toBe(outside);
			await capture(window, "14-handwritten");
			await dialog.getByRole("button", { name: "取消", exact: true }).click();
			await window.getByRole("tab", { name: /受管技能/ }).click();
			const row = window.getByTestId("skill-sediment-managed-release-check");
			await row.getByRole("button", { name: "归档" }).click();
			await expect(window.getByText(/技能与受管记录不符/).first()).toBeVisible();
			expect(readFileSync(path, "utf8")).toBe(outside);
			expect(readFileSync(notes, "utf8")).toBe("独立笔记");
			await capture(window, "15-archive-guard");
			renameSync(dir, join(seedProject.path, "handwritten-preserved"));
		});
		test("cross-root duplicate stops restoration and can be resolved without losing the old archive", async ({ window }) => {
			mkdirSync(join(seedProject.path, ".agents", "skills", name), { recursive: true });
			writeFileSync(path, markdown);
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
			const settings = await openSettings(window);
			await settings.getByRole("tab", { name: "技能沉淀", exact: true }).click();
			await settings.getByRole("tab", { name: /受管技能/ }).click();
			const row = settings.getByTestId("skill-sediment-managed-release-check");
			await row.getByRole("button", { name: "归档" }).click();
			await expect(row.getByText("已归档")).toBeVisible();
			const other = join(seedProject.path, ".pi", "skills", name);
			mkdirSync(other, { recursive: true });
			const outside = markdown + "\n外部修改\n";
			writeFileSync(join(other, "SKILL.md"), outside);
			await row.getByRole("button", { name: "恢复" }).click();
			await expect(window.getByText(/已有同名技能/).first()).toBeVisible();
			await expect(row.getByText("已归档")).toBeVisible();
			expect(existsSync(path)).toBe(false);
			await capture(window, "16-restore-guard");
			const kept = join(seedProject.path, "pi-preserved");
			renameSync(other, kept);
			await row.getByRole("button", { name: "恢复" }).click();
			await expect(row.getByText("启用中")).toBeVisible();
			expect(readFileSync(path, "utf8")).toBe(markdown);
			expect(readFileSync(join(kept, "SKILL.md"), "utf8")).toBe(outside);
		});
	});
	test("create preview adapts to narrow windows, preserves edits and keeps unchecked files off disk", async ({ app, window }) => {
		test.setTimeout(90000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
		const main = await app.browserWindow(window);
		await main.evaluate((win) => win.setContentSize(1440, 900));
		const dialog = await openReview(window);
		await expect(dialog.getByTestId("skill-sediment-document")).toContainText("执行步骤");
		await expectReviewLayout(window);
		await capture(window, "07-create");
		await dialog.getByTestId("skill-sediment-references").getByRole("button", { name: "预览", exact: true }).click();
		await expect(dialog.locator("pre")).toContainText("类型检查通过");
		await window.evaluate(() => {
			document.documentElement.dataset.theme = "dark";
		});
		await capture(window, "08-dark");
		await window.evaluate(() => {
			document.documentElement.dataset.theme = "light";
		});
		await main.evaluate((win) => {
			win.setMinimumSize(440, 500);
			win.setContentSize(760, 710);
		});
		await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThan(900);
		await expectReviewLayout(window);
		await dialog.getByTestId("skill-sediment-workspace").evaluate((el) => (el.scrollTop = 0));
		await expect(dialog.getByTestId("skill-sediment-document")).toBeInViewport();
		await capture(window, "09-narrow");
		const renamed = "renamed-workflow";
		const field = dialog.locator("#skill-sediment-name");
		await field.fill(renamed);
		await expect(dialog.getByTestId("skill-sediment-document")).not.toContainText(name);
		await dialog.getByRole("button", { name: "编辑正文" }).click();
		const text = dialog.getByTestId("skill-sediment-markdown-input");
		const renamedMarkdown = markdown.replaceAll(name, renamed);
		await expect(text).toHaveValue(renamedMarkdown);
		await text.fill(renamedMarkdown.replace(`# ${renamed}`, "# 自定义标题"));
		await field.fill("another-workflow");
		await expect(text).toHaveValue(/name: another-workflow[\s\S]*# 自定义标题/);
		await field.fill(renamed);
		await text.fill(renamedMarkdown + "\n手动补充验证步骤。\n");
		await dialog.locator("section").getByRole("button", { name: "预览", exact: true }).click();
		await expect(dialog.getByTestId("skill-sediment-document")).toContainText("手动补充验证步骤。");
		await dialog.getByRole("checkbox", { name: "checklist.md" }).click();
		await dialog.locator("#skill-sediment-target").click();
		await window.getByRole("option", { name: /全局.*仅 pi/ }).click();
		const target = dialog.getByTestId("skill-sediment-final-target");
		await expect(target).toContainText(/全局.*~\/\.pi\/agent\/skills\/renamed-workflow\/SKILL\.md/);
		await dialog.locator("#skill-sediment-target").click();
		await window.getByRole("option", { name: /项目.*仅 pi/ }).click();
		await main.evaluate((win) => win.setContentSize(470, 518));
		await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThan(500);
		await dialog.getByTestId("skill-sediment-workspace").evaluate((el) => (el.scrollTop = 0));
		await expect(dialog.locator("#skill-sediment-target")).not.toBeInViewport();
		await expect(target).toContainText(/项目.*\.pi\/skills\/renamed-workflow\/SKILL\.md/);
		await expect(target).toBeInViewport({ ratio: 1 });
		await expect(dialog.getByTestId("skill-sediment-approve-btn")).toBeInViewport({ ratio: 1 });
		await capture(window, "13-narrow-target");
		await dialog.getByTestId("skill-sediment-approve-btn").click();
		await expect(dialog.getByText("已保存技能「renamed-workflow」")).toBeVisible();
		const dir = join(seedProject.path, ".pi", "skills", renamed);
		expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toBe(renamedMarkdown + "\n手动补充验证步骤。\n");
		expect(existsSync(join(dir, "references", "checklist.md"))).toBe(false);
	});
});
