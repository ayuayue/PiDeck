/**
 * SkillSedimentService 的纯辅助与提案构造工具（无 Electron 依赖）。
 */

import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { SkillSedimentProposal, SkillTargetKind } from "../../shared/types/skillSediment";
import type { ExistingSkillSummary } from "./sedimentPrompts";
import { computeSha256 } from "./sedimentRules";
import type { SkillWriterRoots } from "./skillWriter";

export function normalizePathKey(p: string): string {
	let canonical: string;
	try {
		canonical = realpathSync.native(p);
	} catch {
		const resolved = resolve(p);
		try {
			canonical = join(realpathSync.native(dirname(resolved)), basename(resolved));
		} catch {
			canonical = resolved;
		}
	}
	return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

export function defaultTargetKind(scope: "project" | "global", hasLocalProject: boolean): SkillTargetKind {
	if (scope === "project" && hasLocalProject) return "project-agents";
	return "global-agents";
}

export function isActiveProposal(p: SkillSedimentProposal): boolean {
	return p.status === "pending-brief" || p.status === "materializing" || p.status === "ready";
}

export function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function targetFileForKind(roots: SkillWriterRoots, targetKind: SkillTargetKind, name: string): string | null {
	if (targetKind === "global-agents") return join(roots.globalHome, ".agents", "skills", name, "SKILL.md");
	if (targetKind === "global-pi") return join(roots.globalAgentDir, "skills", name, "SKILL.md");
	if (!roots.projectRoot) return null;
	if (targetKind === "project-agents") return join(roots.projectRoot, ".agents", "skills", name, "SKILL.md");
	return join(roots.projectRoot, ".pi", "skills", name, "SKILL.md");
}

export function readExistingSkillBase(existingSkills: ReadonlyArray<ExistingSkillSummary & { path: string }>, targetSkill?: string): { content: string; hash: string } | undefined {
	if (!targetSkill) return undefined;
	const hit = existingSkills.find((item) => item.name.toLowerCase() === targetSkill.toLowerCase());
	if (!hit) return undefined;
	try {
		const content = readFileSync(hit.path, "utf8");
		return { content, hash: computeSha256(content) };
	} catch {
		return undefined;
	}
}
