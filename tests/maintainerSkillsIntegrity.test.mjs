import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const SKILLS_ROOT = join(REPO_ROOT, ".pi", "skills");

function collectSkillMarkdown(dir, out = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) collectSkillMarkdown(full, out);
		else if (entry.name.endsWith(".md")) out.push(full);
	}
	return out;
}

function listSkillDirs() {
	return readdirSync(SKILLS_ROOT, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && entry.name.startsWith("pideck-"))
		.map((entry) => entry.name)
		.sort();
}

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
const npmScripts = pkg.scripts ?? {};
const skillDirs = listSkillDirs();
const allMdFiles = skillDirs.flatMap((dir) => collectSkillMarkdown(join(SKILLS_ROOT, dir)));

test("maintainer skills have valid frontmatter and bilingual triggers", () => {
	assert.ok(skillDirs.length >= 5, `expected >= 5 pideck-* skills, got ${skillDirs.length}`);
	for (const dir of skillDirs) {
		const skillMd = join(SKILLS_ROOT, dir, "SKILL.md");
		assert.ok(existsSync(skillMd), `missing SKILL.md in ${dir}`);
		const text = readFileSync(skillMd, "utf8");
		const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
		assert.ok(fm, `${dir}/SKILL.md missing YAML frontmatter`);
		const nameMatch = fm[1].match(/^name:\s*(.+)$/m);
		assert.equal(nameMatch?.[1].trim(), dir, `${dir}/SKILL.md frontmatter name must match directory`);
		const descMatch = fm[1].match(/^description:\s*(.+)$/m);
		assert.ok(descMatch && descMatch[1].trim().length > 20, `${dir}/SKILL.md missing detailed description`);
		assert.match(descMatch[1], /Use when /i, `${dir}/SKILL.md description should include English "Use when ..." trigger`);
	}
});

test("maintainer skills never hardcode personal machine paths", () => {
	const personalPathPatterns = [
		{ name: "Windows drive absolute path", re: /(?:^|[=\s"'`(])[A-Za-z]:[\\/]/m },
		{ name: "POSIX home path", re: /\/(?:home|Users)\/[A-Za-z0-9._-]+\// },
		{ name: "MSYS repo path", re: /\/[a-z]\/PiDeck(?:\b|[-/])/ },
		{ name: "file:// absolute URL", re: /file:\/\/\/[A-Za-z]:\// },
	];
	const hits = [];
	for (const file of allMdFiles) {
		const rel = file.slice(REPO_ROOT.length + 1).replaceAll("\\", "/");
		const text = readFileSync(file, "utf8");
		for (const { name, re } of personalPathPatterns) {
			if (re.test(text)) hits.push(`${rel}: matched ${name}`);
		}
	}
	assert.deepEqual(hits, []);
});

test("maintainer skills references and repo paths resolve on disk", () => {
	const missing = [];
	const repoPathRe = /(?<![A-Za-z0-9_./-])((?:src|resources|docs|docs-site|scripts|tests|e2e|mobile-capacitor|\.impeccable)\/[A-Za-z0-9_./-]+\.(?:tsx|ts|mjs|cjs|json|js|md|css)|node_modules\/@deepseek-ai\/[A-Za-z0-9_./-]+\.js|AGENTS\.md|DESIGN\.md)(?![A-Za-z0-9_])/g;
	for (const file of allMdFiles) {
		const rel = file.slice(REPO_ROOT.length + 1).replaceAll("\\", "/");
		const text = readFileSync(file, "utf8");

		// references/*.md resolved relative to the skill root
		if (file.endsWith("SKILL.md")) {
			const skillDir = dirname(file);
			for (const m of text.matchAll(/references\/[A-Za-z0-9_.-]+\.md/g)) {
				const target = resolve(skillDir, m[0]);
				if (!existsSync(target)) missing.push(`${rel}: missing ${m[0]}`);
			}
		}

		// explicit repo paths in prose and fenced code blocks (ignore placeholders / wildcards / parent dirs)
		for (const m of text.matchAll(repoPathRe)) {
			const p = m[1];
			if (p.includes("*") || p.includes("<") || p.includes("..") || /\/(?:domain|name|spec)\./.test(p) || p.includes("domainIpc")) continue;
			if (!existsSync(join(REPO_ROOT, p))) missing.push(`${rel}: missing repo path ${p}`);
		}
	}
	assert.deepEqual(missing, []);
});

test("maintainer skills reference only existing npm scripts", () => {
	const missing = [];
	for (const file of allMdFiles) {
		const rel = file.slice(REPO_ROOT.length + 1).replaceAll("\\", "/");
		const text = readFileSync(file, "utf8");
		for (const m of text.matchAll(/npm run ([A-Za-z0-9:_-]+)/g)) {
			const scriptName = m[1];
			if (!Object.prototype.hasOwnProperty.call(npmScripts, scriptName)) {
				missing.push(`${rel}: missing npm script "${scriptName}"`);
			}
		}
	}
	assert.deepEqual(missing, []);
});
