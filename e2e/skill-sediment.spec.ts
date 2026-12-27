import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openSettings } from "./open-session";

const seedProject = makeSeedProject("SkillSediment");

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

	// Switch to Edit -> inject secret -> approve must be blocked.
	await dialog.getByRole("button", { name: "编辑正文" }).click();
	const textarea = dialog.getByTestId("skill-sediment-markdown-input");
	await textarea.fill(`${UPDATED_SKILL_CONTENT}\nTOKEN=sk-ant-1234567890abcdefghijklmnop\n`);
	await dialog.getByTestId("skill-sediment-approve-btn").click();
	await expect(dialog.getByText("检测到疑似密钥或私钥内容")).toBeVisible({ timeout: 10_000 });
	expect(readFileSync(skillFile, "utf8")).toBe(BASE_SKILL_CONTENT);

	// Restore valid markdown -> approve writes SKILL.md and references/checklist.md.
	await textarea.fill(UPDATED_SKILL_CONTENT);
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
	await settings.locator("article", { hasText: "second-skill" }).getByRole("button", { name: "忽略" }).click();
	const resetBtn = settings.getByRole("button", { name: "重置冷却" });
	await expect(resetBtn).toBeVisible({ timeout: 10_000 });
	await expect(settings.getByText(/冷却至/)).toBeVisible();
	await resetBtn.click();
	await expect(settings.getByText(/冷却至/)).toHaveCount(0, { timeout: 10_000 });

	// Expand managed skills -> archive demo-skill -> verify moved off disk -> restore -> verify back on disk.
	await settings.getByRole("button", { name: /已沉淀的受管技能/ }).click();
	const managedRow = settings.getByTestId("skill-sediment-managed-demo-skill");
	await expect(managedRow).toBeVisible({ timeout: 10_000 });
	await managedRow.getByRole("button", { name: "归档" }).click();
	await expect(managedRow.getByText("已归档")).toBeVisible({ timeout: 10_000 });
	expect(existsSync(skillFile)).toBe(false);
	await managedRow.getByRole("button", { name: "恢复" }).click();
	await expect(managedRow.getByText("启用中")).toBeVisible({ timeout: 10_000 });
	expect(existsSync(skillFile)).toBe(true);
});
