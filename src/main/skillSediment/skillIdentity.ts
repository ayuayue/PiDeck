/** 技能目录可被外部工具替换。登记的路径、范围和内容版本必须一起核验。 */
import { readFileSync, lstatSync } from "node:fs";
import type { SkillSedimentManagedEntry, SkillTargetKind } from "../../shared/types/skillSediment";
import { parseSkillFrontmatter } from "../skills/skillCatalog";
import { normalizePathKey } from "./sedimentHelpers";
import { computeSha256 } from "./sedimentRules";

export type SkillIdentity = { path: string; name: string; kind: SkillTargetKind; hostId?: string; projectId?: string };
export function sameLocation(entry: SkillSedimentManagedEntry, target: SkillIdentity): boolean {
	const project = target.kind.startsWith("project-");
	return (
		!entry.archivedAt &&
		entry.name === target.name &&
		entry.targetKind === target.kind &&
		entry.hostId === target.hostId &&
		entry.scope === (project ? "project" : "global") &&
		(!project || entry.projectId === target.projectId) &&
		(entry.hostId ? entry.path === target.path : normalizePathKey(entry.path) === normalizePathKey(target.path))
	);
}
export function managedAt(registry: readonly SkillSedimentManagedEntry[], target: SkillIdentity, hash: string) {
	return registry.find((entry) => entry.contentHash === hash && sameLocation(entry, target));
}
/** 扫描只对已登记的候选做额外读取，不把同一路径的新文件当作已授权版本。 */
export function matchesSkillFile(entry: SkillSedimentManagedEntry, path: string): boolean {
	try {
		const stat = lstatSync(path);
		if (!stat.isFile() || stat.size > 256 * 1024) return false;
		const raw = readFileSync(path, "utf8");
		const parsed = parseSkillFrontmatter(raw);
		return parsed.name === entry.name && !!parsed.description?.trim() && computeSha256(raw) === entry.contentHash;
	} catch {
		return false;
	}
}
