import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function put(path, content) {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, content, "utf8");
}

test("显式目录异步遍历、跟随有效链接且截断环，每份技能只读一次", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-discovery-loop-"));
	try {
		const dir = join(root, "resources");
		const target = join(root, "target");
		put(join(root, ".pi", "agent", "settings.json"), JSON.stringify({ skills: [dir], prompts: [dir] }));
		put(join(target, "SKILL.md"), "---\nname: linked\ndescription: sample\ndisable-model-invocation: true\n---");
		mkdirSync(dir);
		symlinkSync(target, join(dir, "linked"), "junction");
		symlinkSync(dir, join(dir, "back"), "junction");
		let sync = 0,
			reads = 0,
			visits = 0;
		const { discoverSkills, discoverPrompts } = loadTsCommonJs("src/main/resourceDiscovery.ts", {
			stubs: {
				"node:fs": {
					...fs,
					readdirSync() {
						sync++;
						throw new Error("no sync scan");
					},
				},
				"node:fs/promises": {
					...fsp,
					async readdir(...args) {
						if (++visits > 6) throw new Error("loop");
						return fsp.readdir(...args);
					},
					async readFile(path, ...rest) {
						if (path.endsWith("SKILL.md")) reads++;
						return fsp.readFile(path, ...rest);
					},
				},
			},
		});
		const options = { agentHomeDir: root, cwd: root, includeProjectResources: false };
		const skills = await discoverSkills(options);
		assert.equal(sync, 0);
		assert.equal(reads, 1);
		assert.equal(skills.length, 1);
		assert.equal(skills[0].name, "linked");
		assert.equal(skills[0].description, "sample");
		assert.equal(skills[0].userOnly, true);
		const prompts = await discoverPrompts(options);
		assert.equal(prompts.length, 1);
		assert.equal(prompts[0].description, "sample");
		assert.equal(visits, 4);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

function skillPackage(root, packageRoot, name) {
	put(join(packageRoot, "package.json"), JSON.stringify({ name, pi: { skills: ["skills/"] } }));
	put(join(packageRoot, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} description\n---\n\n# ${name}\n`);
}

test("discoverSkills covers packages, explicit settings paths, and ancestor .agents/skills", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-discovery-"));
	try {
		const home = join(root, "home");
		const agentDir = join(home, ".pi", "agent");
		const projectDir = join(root, "project");
		const packageRoot = join(root, "pkg");
		const explicitSkillDir = join(root, "explicit-skills");
		skillPackage(root, packageRoot, "pkg-skill");
		put(join(explicitSkillDir, "custom-skill", "SKILL.md"), "---\nname: custom-skill\ndescription: custom description\n---\n\n# custom-skill\n");
		// Ancestor .agents/skills (parent of the project cwd).
		put(join(root, ".agents", "skills", "ancestor-skill", "SKILL.md"), "---\nname: ancestor-skill\ndescription: ancestor description\ndisable-model-invocation: true\n---\n\n# ancestor-skill\n");
		put(
			join(agentDir, "settings.json"),
			JSON.stringify({
				packages: [`${packageRoot}`],
				skills: [explicitSkillDir],
			}),
		);
		const { discoverSkills } = loadTsCommonJs("src/main/resourceDiscovery.ts");
		const skills = await discoverSkills({
			agentHomeDir: home,
			cwd: projectDir,
			includeProjectResources: true,
			disabledSkillNames: [],
		});
		const names = Array.from(
			skills
				.filter((skill) => skill.path.startsWith(root))
				.map((skill) => skill.name)
				.sort(),
		);
		assert.deepEqual(names, ["ancestor-skill", "custom-skill", "pkg-skill"]);
		const byName = new Map(skills.map((skill) => [skill.name, skill]));
		assert.equal(byName.get("pkg-skill").sourceId, "package-user");
		assert.equal(byName.get("pkg-skill").packageSource, packageRoot);
		assert.equal(byName.get("pkg-skill").packageRelativePath, "skills/pkg-skill/SKILL.md");
		assert.equal(byName.get("custom-skill").packageSource, undefined, "settings 显式路径不是包来源，不接包内开关");
		assert.equal(byName.get("custom-skill").sourceId, "settings-user");
		assert.equal(byName.get("ancestor-skill").sourceId, "ancestor-agents");
		assert.equal(byName.get("ancestor-skill").userOnly, true);
		assert.equal(byName.get("ancestor-skill").enabled, true);
		for (const skill of skills) {
			assert.equal(skill.managed, true);
			assert.equal(skill.enabled, true);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("discoverSkills does not re-list the project's own or user-global .agents/skills as ancestor rows", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-discovery-ancestor-"));
	try {
		const home = join(root, "home");
		// 临时目录本身建立仓库边界，避免测试把运行机器的真实用户 home 当成祖先环境。
		mkdirSync(join(root, ".git"));
		const projectDir = join(root, "workspace", "project");
		// 项目根自己的 .agents/skills 由 project-agents 本地目录列；真正的祖先目录仍应作为发现行出现。
		put(join(projectDir, ".agents", "skills", "project-skill", "SKILL.md"), "---\nname: project-skill\ndescription: project skill\n---\n\n# project-skill\n");
		put(join(root, "workspace", ".agents", "skills", "ancestor-skill", "SKILL.md"), "---\nname: ancestor-skill\ndescription: ancestor skill\n---\n\n# ancestor-skill\n");
		const { discoverSkills } = loadTsCommonJs("src/main/resourceDiscovery.ts");
		const skills = await discoverSkills({ agentHomeDir: home, cwd: projectDir, includeProjectResources: true, disabledSkillNames: [] });
		const ancestorNames = Array.from(skills.filter((skill) => skill.sourceId === "ancestor-agents").map((skill) => skill.name)).sort();
		assert.deepEqual(ancestorNames, ["ancestor-skill"]);

		// 项目位于 home 之下且没有 git 仓库时，向上遍历会经过 ~/.agents/skills；它由 agents-global 列出，不能重复成祖先行。
		const homeProjectDir = join(home, "project-under-home");
		put(join(homeProjectDir, ".agents", "skills", "home-project-skill", "SKILL.md"), "---\nname: home-project-skill\n---\n");
		put(join(home, ".agents", "skills", "user-skill", "SKILL.md"), "---\nname: user-skill\n---\n");
		const homeProjectSkills = await discoverSkills({ agentHomeDir: home, cwd: homeProjectDir, includeProjectResources: true, disabledSkillNames: [] });
		assert.equal(homeProjectSkills.filter((skill) => skill.sourceId === "ancestor-agents").length, 0, "project root and ~/.agents/skills are both locally managed; ancestor discovery must not duplicate them");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("discoverSkills stops ancestor .agents/skills discovery at the git repository root", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-discovery-gitroot-"));
	try {
		const home = join(root, "home");
		const repoDir = join(root, "repo");
		mkdirSync(join(repoDir, ".git"), { recursive: true });
		const projectDir = join(repoDir, "packages", "app");
		put(join(projectDir, ".agents", "skills", "cwd-skill", "SKILL.md"), "---\nname: cwd-skill\n---\n");
		put(join(repoDir, ".agents", "skills", "repo-skill", "SKILL.md"), "---\nname: repo-skill\n---\n");
		put(join(root, ".agents", "skills", "outside-skill", "SKILL.md"), "---\nname: outside-skill\n---\n");
		const { discoverSkills } = loadTsCommonJs("src/main/resourceDiscovery.ts");
		const skills = await discoverSkills({ agentHomeDir: home, cwd: projectDir, includeProjectResources: true, disabledSkillNames: [] });
		const ancestorNames = Array.from(skills.filter((skill) => skill.sourceId === "ancestor-agents").map((skill) => skill.name)).sort();
		assert.deepEqual(ancestorNames, ["repo-skill"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("discoverSkills keeps disable-model-invocation as user-only rather than PiDeck disabled", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-discovery-user-only-"));
	try {
		const home = join(root, "home");
		const skillDir = join(home, ".pi", "agent", "skills", "manual-only");
		const skillPath = join(skillDir, "SKILL.md");
		put(skillPath, "---\nname: manual-only\ndisable-model-invocation: true\n---\n\n# manual-only\n");
		put(join(home, ".pi", "agent", "settings.json"), JSON.stringify({ skills: ["skills/manual-only"] }));
		const { discoverSkills } = loadTsCommonJs("src/main/resourceDiscovery.ts");
		const skills = await discoverSkills({ agentHomeDir: home, includeProjectResources: false });
		assert.equal(skills.length, 1);
		assert.equal(skills[0].userOnly, true);
		assert.equal(skills[0].enabled, true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("discoverPrompts and discoverExtensions list package and settings sources", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-discovery2-"));
	try {
		const home = join(root, "home");
		const agentDir = join(home, ".pi", "agent");
		const projectDir = join(root, "project");
		const packageRoot = join(root, "pkg");
		put(join(packageRoot, "package.json"), JSON.stringify({ name: "pkg", pi: { prompts: ["prompts/"], extensions: ["extensions/"] } }));
		put(join(packageRoot, "prompts", "pkg-prompt.md"), "---\ndescription: pkg prompt\n---\n\nbody\n");
		put(join(packageRoot, "extensions", "pkg-ext.ts"), "export default () => {};\n");
		put(
			join(agentDir, "settings.json"),
			JSON.stringify({
				packages: [`${packageRoot}`],
				prompts: [],
				extensions: [],
			}),
		);
		const { discoverPrompts, discoverExtensions } = loadTsCommonJs("src/main/resourceDiscovery.ts");
		const prompts = await discoverPrompts({ agentHomeDir: home, cwd: projectDir, includeProjectResources: true, disabledPromptNames: [] });
		assert.equal(Array.from(prompts).length, 1);
		assert.equal(prompts[0].name, "pkg-prompt");
		assert.equal(prompts[0].sourceId, "package-user");
		assert.equal(prompts[0].managed, true);
		const extensions = await discoverExtensions({
			agentHomeDir: home,
			cwd: projectDir,
			includeProjectResources: true,
			disabledExtensions: [],
		});
		assert.equal(Array.from(extensions).length, 1);
		assert.equal(extensions[0].source, `${packageRoot}`);
		assert.equal(extensions[0].physicalScope, "user");
		assert.equal(extensions[0].managed, true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("discovery respects disabled lists and includeProjectResources=false", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-discovery3-"));
	try {
		const home = join(root, "home");
		const agentDir = join(home, ".pi", "agent");
		const projectDir = join(root, "project");
		const explicitSkillDir = join(root, "explicit-skills");
		put(join(explicitSkillDir, "custom-skill", "SKILL.md"), "---\nname: custom-skill\ndescription: custom description\n---\n\n# custom-skill\n");
		put(join(agentDir, "settings.json"), JSON.stringify({ skills: [explicitSkillDir] }));
		const { discoverSkills } = loadTsCommonJs("src/main/resourceDiscovery.ts");
		const disabled = await discoverSkills({
			agentHomeDir: home,
			cwd: projectDir,
			includeProjectResources: true,
			disabledSkillNames: ["custom-skill"],
		});
		assert.equal(Array.from(disabled).filter((skill) => skill.path.startsWith(root)).length, 1);
		assert.equal(Array.from(disabled).find((skill) => skill.path.startsWith(root)).enabled, false);
		const excludedProject = await discoverSkills({
			agentHomeDir: home,
			cwd: projectDir,
			includeProjectResources: false,
			disabledSkillNames: [],
		});
		assert.equal(Array.from(excludedProject).filter((skill) => skill.path.startsWith(root)).length, 1);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("PiDeck discovery applies global and project disable states only to their own scopes", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-discovery-scopes-"));
	try {
		const home = join(root, "home");
		const agentDir = join(home, ".pi", "agent");
		const projectDir = join(root, "project");
		const skillName = "same-name";
		const promptName = "same-prompt";
		put(join(root, "global-skills", skillName, "SKILL.md"), `---\nname: ${skillName}\n---\n`);
		put(join(projectDir, ".pi", "project-skills", skillName, "SKILL.md"), `---\nname: ${skillName}\n---\n`);
		put(join(root, "global-prompts", `${promptName}.md`), "global prompt");
		put(join(projectDir, ".pi", "project-prompts", `${promptName}.md`), "project prompt");
		put(join(agentDir, "settings.json"), JSON.stringify({ skills: [join(root, "global-skills")], prompts: [join(root, "global-prompts")] }));
		put(join(projectDir, ".pi", "settings.json"), JSON.stringify({ skills: ["project-skills"], prompts: ["project-prompts"] }));
		const { discoverSkills, discoverPrompts } = loadTsCommonJs("src/main/resourceDiscovery.ts");

		const globalDisabled = {
			agentHomeDir: home,
			cwd: projectDir,
			includeProjectResources: true,
			disabledSkillNames: [skillName],
			disabledPromptNames: [promptName],
		};
		const skillsWithGlobalDisabled = await discoverSkills(globalDisabled);
		assert.equal(skillsWithGlobalDisabled.find((skill) => skill.sourceId === "settings-user")?.enabled, false);
		assert.equal(skillsWithGlobalDisabled.find((skill) => skill.sourceId === "settings-project")?.enabled, true);
		const promptsWithGlobalDisabled = await discoverPrompts(globalDisabled);
		assert.equal(promptsWithGlobalDisabled.find((prompt) => prompt.sourceId === "settings-user")?.enabled, false);
		assert.equal(promptsWithGlobalDisabled.find((prompt) => prompt.sourceId === "settings-project")?.enabled, true);

		const projectDisabled = { agentHomeDir: home, cwd: projectDir, includeProjectResources: true, disabledProjectSkillNames: [skillName], disabledProjectPromptNames: [promptName] };
		assert.equal((await discoverSkills(projectDisabled)).find((skill) => skill.sourceId === "settings-user")?.enabled, true);
		assert.equal((await discoverSkills(projectDisabled)).find((skill) => skill.sourceId === "settings-project")?.enabled, false);
		assert.equal((await discoverPrompts(projectDisabled)).find((prompt) => prompt.sourceId === "settings-user")?.enabled, true);
		assert.equal((await discoverPrompts(projectDisabled)).find((prompt) => prompt.sourceId === "settings-project")?.enabled, false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
