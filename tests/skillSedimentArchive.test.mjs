import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { archiveManagedSkill, restoreManagedSkill } = loadTsCommonJs("src/main/skillSediment/skillArchive.ts");
const { detectMentionedManagedSkills, computeSha256 } = loadTsCommonJs("src/main/skillSediment/sedimentRules.ts");

function makeEnv(t) {
	const base = mkdtempSync(join(tmpdir(), "pideck-sediment-archive-"));
	const globalHome = join(base, "home");
	const globalAgentDir = join(globalHome, ".pi", "agent");
	const projectRoot = join(base, "repo");
	const archiveRoot = join(base, "archive");
	mkdirSync(globalAgentDir, { recursive: true });
	mkdirSync(projectRoot, { recursive: true });
	t.after(() => rmSync(base, { recursive: true, force: true }));
	return { globalHome, globalAgentDir, projectRoot, archiveRoot };
}

test("archiveManagedSkill moves skill to archive and restoreManagedSkill brings it back safely", async (t) => {
	const env = makeEnv(t);
	const skillDir = join(env.projectRoot, ".agents", "skills", "deploy-check");
	const skillFile = join(skillDir, "SKILL.md");
	mkdirSync(join(skillDir, "references"), { recursive: true });
	const md = "---\nname: deploy-check\ndescription: Check deploys.\n---\n\n# deploy-check\n";
	writeFileSync(skillFile, md, "utf8");
	writeFileSync(join(skillDir, "references", "checklist.md"), "- ok\n", "utf8");

	const entry = { id: "m1", name: "deploy-check", path: skillFile, scope: "project", targetKind: "project-agents", contentHash: computeSha256(md), createdAt: 1, updatedAt: 1 };
	let invalidated = 0;

	const remoteBlocked = await archiveManagedSkill({ entry: { ...entry, hostId: "h1" }, roots: env, archiveRoot: env.archiveRoot });
	assert.equal(remoteBlocked.ok, false);
	assert.equal(remoteBlocked.code, "remote-archive-unsupported");

	const archived = await archiveManagedSkill({ entry, roots: env, archiveRoot: env.archiveRoot, onAfterWrite: () => (invalidated += 1) });
	assert.equal(archived.ok, true);
	assert.equal(existsSync(skillDir), false);
	assert.equal(readFileSync(join(archived.archivePath, "SKILL.md"), "utf8"), md);
	assert.equal(existsSync(join(archived.archivePath, "references", "checklist.md")), true);
	assert.equal(invalidated, 1);

	const archivedEntry = { ...entry, archivedAt: 100, archivePath: archived.archivePath };
	const doubleArchive = await archiveManagedSkill({ entry: archivedEntry, roots: env, archiveRoot: env.archiveRoot });
	assert.equal(doubleArchive.code, "already-archived");

	const escapedRestore = await restoreManagedSkill({ entry: { ...archivedEntry, archivePath: env.projectRoot }, roots: env, archiveRoot: env.archiveRoot });
	assert.equal(escapedRestore.ok, false);
	assert.equal(escapedRestore.code, "path-outside-root");

	const restored = await restoreManagedSkill({ entry: archivedEntry, roots: env, archiveRoot: env.archiveRoot, onAfterWrite: () => (invalidated += 1) });
	assert.equal(restored.ok, true);
	assert.equal(existsSync(skillFile), true);
	assert.equal(readFileSync(join(skillDir, "references", "checklist.md"), "utf8"), "- ok\n");
	assert.equal(existsSync(archived.archivePath), false);
	assert.equal(invalidated, 2);

	const notArchived = await restoreManagedSkill({ entry, roots: env, archiveRoot: env.archiveRoot });
	assert.equal(notArchived.code, "not-archived");
});

test("existing archive contents are never removed when a destination already exists", async (t) => {
	const roots = makeEnv(t);
	const dir = join(roots.projectRoot, ".agents", "skills", "release-check");
	const archived = join(roots.archiveRoot, "existing", "release-check");
	for (const location of [dir, archived]) mkdirSync(location, { recursive: true });
	const name = "release-check";
	const path = join(dir, "SKILL.md");
	writeFileSync(path, "new");
	writeFileSync(join(archived, "SKILL.md"), "original");
	const result = await archiveManagedSkill({ entry: { id: "existing", name, path, targetKind: "project-agents" }, roots, archiveRoot: roots.archiveRoot });
	assert.equal(result.code, "skill-already-exists");
	assert.equal(readFileSync(join(archived, "SKILL.md"), "utf8"), "original");
	assert.equal(readFileSync(path, "utf8"), "new");
});

for (const mode of ["normal", "extra", "corrupt"])
	test("cross-volume archive only removes verified originals · " + mode, async (t) => {
		const roots = makeEnv(t),
			name = "deploy-check";
		const dir = join(roots.projectRoot, ".agents", "skills", name);
		mkdirSync(dir, { recursive: true });
		const path = join(dir, "SKILL.md");
		const md = "---\nname: deploy-check\ndescription: run checks\n---\n# deploy-check\n";
		writeFileSync(path, md);
		writeFileSync(join(dir, "extra.md"), "original");
		const fs = await import("node:fs/promises");
		const { archiveManagedSkill: archive } = loadTsCommonJs("src/main/skillSediment/skillArchive.ts", {
			stubs: {
				"node:fs/promises": {
					...fs,
					rename: async (from, to) => {
						if (from.endsWith(name) && to.endsWith(name)) throw Object.assign(Error("across drives"), { code: "EXDEV" });
						await fs.rename(from, to);
					},
					cp: async (from, to, opts) => {
						await fs.cp(from, to, opts);
						if (mode === "extra") writeFileSync(join(from, "user-note.md"), "user");
						if (mode === "corrupt") writeFileSync(join(to, "extra.md"), "wrong");
					},
				},
			},
		});
		const result = await archive({ entry: { id: "test", name, path, targetKind: "project-agents", scope: "project", contentHash: computeSha256(md) }, archiveRoot: roots.archiveRoot, roots });
		if (mode === "normal") {
			assert.ok(result.ok);
			assert.ok(!existsSync(dir));
			assert.equal(readFileSync(join(result.archivePath, "extra.md"), "utf8"), "original");
			return;
		}
		assert.equal(result.ok, false);
		assert.equal(readFileSync(path, "utf8"), md);
		assert.equal(readFileSync(join(dir, "extra.md"), "utf8"), "original");
		if (mode === "extra") assert.equal(readFileSync(join(dir, "user-note.md"), "utf8"), "user");
	});

test("detectMentionedManagedSkills matches slash and path references and skips archived entries", () => {
	const entries = [
		{ id: "a", name: "deploy-check", path: "/p/SKILL.md", scope: "project", targetKind: "project-agents", contentHash: "x", createdAt: 1, updatedAt: 1 },
		{ id: "b", name: "old-skill", path: "/p2/SKILL.md", scope: "project", targetKind: "project-agents", contentHash: "x", archivedAt: 2, createdAt: 1, updatedAt: 1 },
		{ id: "c", name: "lint", path: "/p3/SKILL.md", scope: "global", targetKind: "global-agents", contentHash: "x", createdAt: 1, updatedAt: 1 },
	];
	const hits = detectMentionedManagedSkills(
		[
			{ role: "user", content: "Please run /skill:deploy-check and check .agents/skills/old-skill" },
			{ role: "assistant", content: "No mention of linting here (only /skill:lint-extra)." },
		],
		entries,
	);
	assert.deepEqual([...hits], ["a"]);

	const pathHit = detectMentionedManagedSkills([{ role: "assistant", content: "Loaded /repo/.pi/skills/lint/SKILL.md" }], entries);
	assert.deepEqual([...pathHit], ["c"]);
});
