import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** 向上找最近的 git 仓库根（与 pi 的 findGitRepoRoot 同口径；没有 .git 时返回 null）。 */
function findGitRepoRoot(startDir: string): string | null {
	let dir = resolve(startDir);
	while (true) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

function directoryKey(path: string): string {
	const resolved = resolve(path);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * 收集祖先目录的 .agents/skills（从 startDir 向上，与 pi 的 collectAncestorAgentsSkillDirs 对齐：
 * 有 git 仓库时扫描到仓库根为止）。
 *
 * excludedSkillDirs 里的目录由 PiDeck 本地/全局资源目录单独管理，这里跳过，避免同一份 SKILL.md
 * 同时出现在「本地可编辑行」和「只读发现行」。路径比较在 Windows 上忽略大小写。
 */
export function collectAncestorAgentSkillFiles(startDir: string, excludedSkillDirs: readonly string[], collectDirectory: (dir: string) => string[]): string[] {
	const excluded = new Set(excludedSkillDirs.map(directoryKey));
	const gitRepoRoot = findGitRepoRoot(startDir);
	const files: string[] = [];
	let dir = resolve(startDir);
	while (true) {
		const skillDir = join(dir, ".agents", "skills");
		if (!excluded.has(directoryKey(skillDir))) files.push(...collectDirectory(skillDir));
		if (gitRepoRoot !== null && directoryKey(dir) === directoryKey(gitRepoRoot)) break;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return files;
}
