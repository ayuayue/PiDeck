/** 更新提案只能覆盖用户看到的那一份文件。路径和基线始终由宿主重新定位。 */
import { parseSkillFrontmatter } from "../skills/skillCatalog";
import { scanSkillContent } from "./contentScan";
import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SKILL_TARGET_KINDS, type SkillSedimentProposal, type SkillTargetKind } from "../../shared/types/skillSediment";
import { normalizePathKey, targetFileForKind } from "./sedimentHelpers";
import { remoteSkillCanonicalPath } from "./remoteSkillSediment";
import { computeSha256, isValidReferenceFilename, isValidSkillSlug } from "./sedimentRules";
import { resolveSafeDirectory, resolveTargetBase, type SkillWriterRoots } from "./skillWriter";

type Source = { name: string; path: string; content?: string };
export type UpdateBase = { content: string; hash: string; path: string; kind: SkillTargetKind };

function checkedBase(content: string, path: string, kind: SkillTargetKind, name: string): UpdateBase {
	const parsed = parseSkillFrontmatter(content);
	if (parsed.name !== name || !parsed.description?.trim()) throw new Error("managed-skill-changed");
	const issue = scanSkillContent(content);
	if (issue) throw new Error(issue.code);
	return { content, hash: computeSha256(content), path, kind };
}

/** 远端的版本号按原始字节计算，内容校验使用与本地审批相同的换行语义。 */
export async function readUpdateBase(roots: SkillWriterRoots, skills: readonly Source[], name: string | undefined, hostId?: string, preferred?: SkillTargetKind, scope?: "project" | "global", allowDraftFallback = false): Promise<UpdateBase> {
	if (!name || !isValidSkillSlug(name)) throw new Error("invalid-skill-name");
	const match = skills.find((skill) => skill.name.toLowerCase() === name);
	// 只有用户打开已有草稿时才允许按已选作用域从磁盘补齐旧基线，模型不能指名读取清单外的文件。
	if (!match && !allowDraftFallback) throw new Error("target-skill-not-found");
	const kinds = preferred ? [preferred] : SKILL_TARGET_KINDS;
	for (const kind of kinds) {
		if (scope && !kind.startsWith(scope + "-")) continue;
		if (hostId) {
			const path = remoteSkillCanonicalPath(hostId, kind, name);
			const item = skills.find((skill) => skill.path === path && skill.name === name);
			if (item?.content) return checkedBase(item.content, path, kind, name);
			continue;
		}
		const base = resolveTargetBase(kind, roots);
		const path = targetFileForKind(roots, kind, name);
		if (!base || !path || (!preferred && match && normalizePathKey(match.path) !== normalizePathKey(path))) continue;
		const dir = await resolveSafeDirectory(base.boundaryRoot, dirname(path));
		if (!dir) continue;
		const file = join(dir, "SKILL.md");
		const st = await lstat(file).catch(() => null);
		if (!st?.isFile() || st.isSymbolicLink() || st.size > 256 * 1024) continue;
		const content = await readFile(file, "utf8");
		return checkedBase(content, normalizePathKey(file), kind, name);
	}
	throw new Error("target-skill-not-found");
}

/** 只记录将被替换的附件的版本，不向模型或渲染层暴露附件原文。 */
export async function bindUpdatePreview(proposal: SkillSedimentProposal, base: UpdateBase | undefined): Promise<SkillSedimentProposal> {
	if (proposal.action !== "update") return proposal;
	const draft = proposal.draft;
	if (!draft || !base || proposal.targetSkill !== draft.name) throw new Error("target-skill-not-found");
	const versions: Record<string, string | null> = {};
	if (!proposal.remoteHostId && draft.references?.length) {
		const dir = dirname(base.path);
		const refsDir = await resolveSafeDirectory(dir, join(dir, "references"));
		if (!refsDir) throw new Error("path-outside-root");
		for (const { filename } of draft.references) {
			if (!isValidReferenceFilename(filename)) throw new Error("invalid-reference-name");
			const file = join(refsDir, filename);
			const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT") return null;
				throw error;
			});
			if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024)) throw new Error("path-outside-root");
			versions[filename] = stat ? computeSha256(await readFile(file, "utf8")) : null;
		}
	}
	return { ...proposal, scope: base.kind.startsWith("project-") ? "project" : "global", suggestedTargetKind: base.kind, draft: { ...draft, baseHash: base.hash, baseContent: base.content, basePath: base.path, baseReferenceHashes: versions, previewId: randomUUID() } };
}
