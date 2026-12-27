/**
 * SkillSedimentService 的纯辅助与提案构造工具（无 Electron 依赖）。
 */

import { realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { SkillSedimentProposal, SkillTargetKind } from "../../shared/types/skillSediment";
import type { SkillWriterRoots } from "./skillWriter";

export function normalizePathKey(p: string): string {
	// Windows 短路径与长路径在归档前后等价。文件和多层目录均可能已被移走。
	const resolved = resolve(p);
	let canonical = resolved;
	for (let ancestor = resolved; ; ancestor = dirname(ancestor)) {
		try {
			canonical = join(realpathSync.native(ancestor), relative(ancestor, resolved));
			break;
		} catch {
			if (dirname(ancestor) === ancestor) break;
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
	// 供应商异常可能包含请求原文、凭据或本地路径。状态文件与界面只接收短错误码。
	const raw = error instanceof Error ? error.message : String(error);
	const code = raw.split(":", 1)[0];
	return /^(?:[a-z]+-)*[a-z]+$/.test(code) && code.length <= 56 ? code : "operation-failed";
}

export function targetFileForKind(roots: SkillWriterRoots, targetKind: SkillTargetKind, name: string): string | null {
	if (targetKind === "global-agents") return join(roots.globalHome, ".agents", "skills", name, "SKILL.md");
	if (targetKind === "global-pi") return join(roots.globalAgentDir, "skills", name, "SKILL.md");
	if (!roots.projectRoot) return null;
	if (targetKind === "project-agents") return join(roots.projectRoot, ".agents", "skills", name, "SKILL.md");
	return join(roots.projectRoot, ".pi", "skills", name, "SKILL.md");
}
