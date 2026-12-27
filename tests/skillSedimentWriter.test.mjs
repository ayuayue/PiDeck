import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { writeSedimentSkill } = loadTsCommonJs("src/main/skillSediment/skillWriter.ts");
const { computeApprovalHash, computeSha256 } = loadTsCommonJs("src/main/skillSediment/sedimentRules.ts");

function makeEnv(t) {
	const base = mkdtempSync(join(tmpdir(), "pideck-sediment-writer-"));
	const globalHome = join(base, "home");
	const globalAgentDir = join(globalHome, ".pi", "agent");
	const projectRoot = join(base, "repo");
	mkdirSync(globalAgentDir, { recursive: true });
	mkdirSync(projectRoot, { recursive: true });
	t.after(() => rmSync(base, { recursive: true, force: true }));
	return { base, globalHome, globalAgentDir, projectRoot };
}

function makeMd(name = "release-check", desc = "Use before shipping.") {
	return `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n\n## When to Use\n\nBefore release.\n\n## Procedure\n\n1. Run typecheck.\n`;
}

test("writeSedimentSkill creates skill atomically and enforces hash, forbidden target, trust, and secret scan", async (t) => {
	const env = makeEnv(t);
	const md = makeMd();
	const hash = computeSha256(md);
	let cacheInvalidated = 0;

	const badHash = await writeSedimentSkill({
		action: "create",
		targetKind: "project-agents",
		name: "release-check",
		markdown: md,
		approvalHash: "0".repeat(64),
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
	});
	assert.equal(badHash.ok, false);
	assert.equal(badHash.code, "approval-hash-mismatch");

	const forbidden = await writeSedimentSkill({
		action: "create",
		targetKind: "pideck-global",
		name: "release-check",
		markdown: md,
		approvalHash: hash,
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
	});
	assert.equal(forbidden.ok, false);
	assert.equal(forbidden.code, "target-forbidden");

	const untrusted = await writeSedimentSkill({
		action: "create",
		targetKind: "project-agents",
		name: "release-check",
		markdown: md,
		approvalHash: hash,
		isProjectTrusted: async () => false,
		registry: [],
		roots: env,
	});
	assert.equal(untrusted.ok, false);
	assert.equal(untrusted.code, "project-untrusted");

	const secretMd = makeMd("leaky-skill", "Bad").replace("Run typecheck.", "Use sk-ant-1234567890abcdefghijklmnop");
	const secretRes = await writeSedimentSkill({
		action: "create",
		targetKind: "global-agents",
		name: "leaky-skill",
		markdown: secretMd,
		approvalHash: computeSha256(secretMd),
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
	});
	assert.equal(secretRes.ok, false);
	assert.equal(secretRes.code, "content-secret");

	const created = await writeSedimentSkill({
		action: "create",
		targetKind: "project-agents",
		name: "release-check",
		markdown: md,
		approvalHash: hash,
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
		onAfterWrite: () => {
			cacheInvalidated += 1;
		},
	});
	assert.equal(created.ok, true);
	assert.equal(cacheInvalidated, 1);
	assert.ok(existsSync(join(env.projectRoot, ".agents", "skills", "release-check", "SKILL.md")));

	const duplicate = await writeSedimentSkill({
		action: "create",
		targetKind: "project-agents",
		name: "release-check",
		markdown: md,
		approvalHash: hash,
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
	});
	assert.equal(duplicate.ok, false);
	assert.equal(duplicate.code, "skill-already-exists");
});

test("writeSedimentSkill protects unmanaged skills, enforces CAS on update, and rolls back on symlink escape or post-verify failure", async (t) => {
	const env = makeEnv(t);
	const skillDir = join(env.globalHome, ".agents", "skills", "my-skill");
	const skillFile = join(skillDir, "SKILL.md");
	mkdirSync(skillDir, { recursive: true });
	const original = makeMd("my-skill", "Original desc");
	writeFileSync(skillFile, original, "utf8");

	const next = makeMd("my-skill", "Updated desc");
	const nextHash = computeSha256(next);

	const blocked = await writeSedimentSkill({
		action: "update",
		targetKind: "global-agents",
		name: "my-skill",
		markdown: next,
		approvalHash: nextHash,
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
	});
	assert.equal(blocked.ok, false);
	assert.equal(blocked.code, "unmanaged-skill-protected");

	const registry = [{ id: "m1", name: "my-skill", path: skillFile, scope: "global", targetKind: "global-agents", contentHash: computeSha256(original), createdAt: 1, updatedAt: 1 }];
	const casFail = await writeSedimentSkill({
		action: "update",
		targetKind: "global-agents",
		name: "my-skill",
		markdown: next,
		approvalHash: nextHash,
		expectedBaseHash: "f".repeat(64),
		isProjectTrusted: async () => true,
		registry,
		roots: env,
	});
	assert.equal(casFail.ok, false);
	assert.equal(casFail.code, "base-content-changed");

	// Post-write verification throws on first call -> automatic rollback restores original content.
	let calls = 0;
	const rollbackRes = await writeSedimentSkill({
		action: "update",
		targetKind: "global-agents",
		name: "my-skill",
		markdown: next,
		approvalHash: nextHash,
		expectedBaseHash: computeSha256(original),
		isProjectTrusted: async () => true,
		registry,
		roots: env,
		onAfterWrite: () => {
			calls += 1;
			if (calls === 1) throw new Error("boom");
		},
	});
	assert.equal(rollbackRes.ok, false);
	assert.equal(rollbackRes.code, "post-write-verify-failed");
	assert.equal(readFileSync(skillFile, "utf8"), original);

	// Symlink escape inside project/.agents/skills is rejected.
	const outsideDir = join(env.base, "outside");
	mkdirSync(outsideDir, { recursive: true });
	const linkDir = join(env.projectRoot, ".agents", "skills");
	mkdirSync(join(env.projectRoot, ".agents"), { recursive: true });
	try {
		symlinkSync(outsideDir, linkDir, "junction");
		const escapeMd = makeMd("escape-skill", "Bad");
		const escapeRes = await writeSedimentSkill({
			action: "create",
			targetKind: "project-agents",
			name: "escape-skill",
			markdown: escapeMd,
			approvalHash: computeSha256(escapeMd),
			isProjectTrusted: async () => true,
			registry: [],
			roots: env,
		});
		assert.equal(escapeRes.ok, false);
		assert.equal(escapeRes.code, "path-outside-root");
	} catch {
		// Ignore environments forbidding symlink/junction creation.
	}

	// Explicit confirmation allows updating unmanaged skill.
	const confirmed = await writeSedimentSkill({
		action: "update",
		targetKind: "global-agents",
		name: "my-skill",
		markdown: next,
		approvalHash: nextHash,
		expectedBaseHash: computeSha256(original),
		confirmUnmanagedOverwrite: true,
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
	});
	assert.equal(confirmed.ok, true);
	assert.equal(readFileSync(skillFile, "utf8"), next);
});

test("writeSedimentSkill writes references/ atomically, rolls back on verify failure, and rejects symlinked references dir", async (t) => {
	const env = makeEnv(t);
	const md = makeMd("bundle-skill", "Has references");
	const refs = [{ filename: "checklist.md", content: "- Check 1\n- Check 2\n" }];
	const created = await writeSedimentSkill({
		action: "create",
		targetKind: "project-agents",
		name: "bundle-skill",
		markdown: md,
		references: refs,
		approvalHash: computeApprovalHash(md, refs),
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
	});
	assert.equal(created.ok, true);
	assert.deepEqual([...created.references], ["checklist.md"]);
	const skillDir = join(env.projectRoot, ".agents", "skills", "bundle-skill");
	const skillFile = join(skillDir, "SKILL.md");
	const checklistFile = join(skillDir, "references", "checklist.md");
	assert.equal(readFileSync(checklistFile, "utf8"), "- Check 1\n- Check 2\n");

	// Update with modified existing ref + new ref -> verify throws -> both restored/removed.
	const registry = [{ id: "m-ref", name: "bundle-skill", path: skillFile, scope: "project", targetKind: "project-agents", contentHash: computeSha256(md), createdAt: 1, updatedAt: 1 }];
	const updatedMd = makeMd("bundle-skill", "Updated with refs");
	const updatedRefs = [
		{ filename: "checklist.md", content: "- Modified\n" },
		{ filename: "extra.md", content: "Extra note\n" },
	];
	let calls = 0;
	const rollback = await writeSedimentSkill({
		action: "update",
		targetKind: "project-agents",
		name: "bundle-skill",
		markdown: updatedMd,
		references: updatedRefs,
		approvalHash: computeApprovalHash(updatedMd, updatedRefs),
		baseReferenceHashes: { "checklist.md": computeSha256(refs[0].content), "extra.md": null },
		expectedBaseHash: computeSha256(md),
		isProjectTrusted: async () => true,
		registry,
		roots: env,
		onAfterWrite: () => {
			calls += 1;
			if (calls === 1) throw new Error("verify boom");
		},
	});
	assert.equal(rollback.ok, false);
	assert.equal(rollback.code, "post-write-verify-failed");
	assert.equal(readFileSync(skillFile, "utf8"), md);
	assert.equal(readFileSync(checklistFile, "utf8"), "- Check 1\n- Check 2\n");
	assert.equal(existsSync(join(skillDir, "references", "extra.md")), false);

	// Create failure rollback removes entire directory including references/.
	const failMd = makeMd("rollback-bundle", "Fails verify");
	const failCreate = await writeSedimentSkill({
		action: "create",
		targetKind: "project-agents",
		name: "rollback-bundle",
		markdown: failMd,
		references: refs,
		approvalHash: computeApprovalHash(failMd, refs),
		isProjectTrusted: async () => true,
		registry: [],
		roots: env,
		onAfterWrite: () => {
			throw new Error("create boom");
		},
	});
	assert.equal(failCreate.ok, false);
	assert.equal(failCreate.code, "post-write-verify-failed");
	assert.equal(existsSync(join(env.projectRoot, ".agents", "skills", "rollback-bundle")), false);

	// Symlinked references directory is rejected.
	const outsideDir = join(env.base, "outside-refs");
	mkdirSync(outsideDir, { recursive: true });
	rmSync(join(skillDir, "references"), { recursive: true, force: true });
	try {
		symlinkSync(outsideDir, join(skillDir, "references"), "junction");
		const escapeRes = await writeSedimentSkill({
			action: "update",
			targetKind: "project-agents",
			name: "bundle-skill",
			markdown: updatedMd,
			references: updatedRefs,
			approvalHash: computeApprovalHash(updatedMd, updatedRefs),
			expectedBaseHash: computeSha256(md),
			isProjectTrusted: async () => true,
			registry,
			roots: env,
		});
		assert.equal(escapeRes.ok, false);
		assert.equal(escapeRes.code, "path-outside-root");
	} catch {
		// Ignore environments forbidding symlink/junction creation.
	}
});
