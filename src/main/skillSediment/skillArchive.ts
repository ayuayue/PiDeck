/**
 * 受管技能「仅归档不删除」治理模块（无 Electron 依赖）。
 *
 * - 归档：将技能目录移至 <archiveRoot>/<entry.id>/<entry.name>，支持 EXDEV 复制+校验+清理降级；
 * - 恢复：校验归档目录未逃逸且目标未重名，移回原目标根并做 frontmatter 重读校验（失败退回归档）；
 * - 仅处理本机受管技能，拒绝远端 SSH 与非白名单目标根。
 */

import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readFile, realpath, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { SKILL_TARGET_KINDS, type SkillSedimentManagedEntry } from "../../shared/types/skillSediment";
import { parseSkillFrontmatter } from "../skills/skillCatalog";
import { isValidSkillSlug } from "./sedimentRules";
import { isPathInside, resolveSafeDirectory, resolveTargetBase, type SkillWriterRoots } from "./skillWriter";

const SKILL_FILE = "SKILL.md";

function hasErrno(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && Reflect.get(error, "code") === code;
}

async function moveDirectorySafe(sourceDir: string, destinationDir: string): Promise<void> {
	await mkdir(dirname(destinationDir), { recursive: true });
	try {
		await rename(sourceDir, destinationDir);
	} catch (error) {
		if (!hasErrno(error, "EXDEV")) throw error;
		await cp(sourceDir, destinationDir, { recursive: true, verbatimSymlinks: false, force: false, errorOnExist: true });
		const copiedSkill = await lstat(join(destinationDir, SKILL_FILE)).catch(() => null);
		if (!copiedSkill || copiedSkill.isSymbolicLink() || !copiedSkill.isFile()) {
			await rm(destinationDir, { recursive: true, force: true }).catch(() => undefined);
			throw new Error("copy-verify-failed");
		}
		await rm(sourceDir, { recursive: true, force: true });
	}
}

async function verifySkillFile(skillFile: string, expectedName: string): Promise<boolean> {
	try {
		const stats = await lstat(skillFile);
		if (stats.isSymbolicLink() || !stats.isFile()) return false;
		const parsed = parseSkillFrontmatter(await readFile(skillFile, "utf8"));
		return Boolean(parsed.name && parsed.name === expectedName && parsed.description && parsed.description.trim().length > 0);
	} catch {
		return false;
	}
}

export async function archiveManagedSkill(req: { entry: SkillSedimentManagedEntry; roots: SkillWriterRoots; archiveRoot: string; onAfterWrite?: () => void }): Promise<{ ok: true; archivePath: string } | { ok: false; code: string; detail?: string }> {
	const { entry } = req;
	if (!isValidSkillSlug(entry.name) || !/^[a-z0-9_-]+$/i.test(entry.id)) return { ok: false, code: "path-outside-root" };
	if (entry.archivedAt) return { ok: false, code: "already-archived" };
	if (entry.hostId) return { ok: false, code: "remote-archive-unsupported" };
	if (!(SKILL_TARGET_KINDS as readonly string[]).includes(entry.targetKind)) return { ok: false, code: "target-forbidden" };

	const targetBase = resolveTargetBase(entry.targetKind, req.roots);
	if (!targetBase) return { ok: false, code: "project-missing" };
	const sourceDir = await resolveSafeDirectory(targetBase.boundaryRoot, join(targetBase.skillsDir, entry.name));
	if (!sourceDir || !existsSync(sourceDir)) return { ok: false, code: "target-skill-not-found" };
	const skillStat = await lstat(join(sourceDir, SKILL_FILE)).catch(() => null);
	if (!skillStat || skillStat.isSymbolicLink() || !skillStat.isFile()) return { ok: false, code: "target-skill-not-found" };

	await mkdir(req.archiveRoot, { recursive: true });
	const archiveCanonical = await realpath(req.archiveRoot).catch(() => resolve(req.archiveRoot));
	const destinationDir = join(archiveCanonical, entry.id, entry.name);
	if (!isPathInside(archiveCanonical, destinationDir)) return { ok: false, code: "path-outside-root" };
	if (!(await resolveSafeDirectory(archiveCanonical, dirname(destinationDir)))) return { ok: false, code: "path-outside-root" };
	if (existsSync(destinationDir)) return { ok: false, code: "skill-already-exists" };

	try {
		await moveDirectorySafe(sourceDir, destinationDir);
	} catch (error) {
		return { ok: false, code: "write-failed", detail: error instanceof Error ? error.message : String(error) };
	}
	req.onAfterWrite?.();
	return { ok: true, archivePath: destinationDir };
}

export async function restoreManagedSkill(req: { entry: SkillSedimentManagedEntry; roots: SkillWriterRoots; archiveRoot: string; onAfterWrite?: () => void }): Promise<{ ok: true; path: string } | { ok: false; code: string; detail?: string }> {
	const { entry } = req;
	if (!isValidSkillSlug(entry.name) || !/^[a-z0-9_-]+$/i.test(entry.id)) return { ok: false, code: "path-outside-root" };
	if (!entry.archivedAt || !entry.archivePath) return { ok: false, code: "not-archived" };
	if (entry.hostId) return { ok: false, code: "remote-archive-unsupported" };
	if (!(SKILL_TARGET_KINDS as readonly string[]).includes(entry.targetKind)) return { ok: false, code: "target-forbidden" };

	const archiveCanonical = await realpath(req.archiveRoot).catch(() => null);
	if (!archiveCanonical) return { ok: false, code: "target-skill-not-found" };
	const sourceDir = await resolveSafeDirectory(archiveCanonical, entry.archivePath);
	if (!sourceDir || sourceDir !== join(archiveCanonical, entry.id, entry.name)) return { ok: false, code: "path-outside-root" };
	if (!existsSync(sourceDir)) return { ok: false, code: "target-skill-not-found" };
	if (!(await verifySkillFile(join(sourceDir, SKILL_FILE), entry.name))) return { ok: false, code: "target-skill-not-found" };

	const targetBase = resolveTargetBase(entry.targetKind, req.roots);
	if (!targetBase) return { ok: false, code: "project-missing" };
	const initialSkillsDir = await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir);
	if (!initialSkillsDir) return { ok: false, code: "path-outside-root" };
	await mkdir(initialSkillsDir, { recursive: true });
	const safeSkillsDir = await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir);
	if (!safeSkillsDir) return { ok: false, code: "path-outside-root" };

	const destinationDir = join(safeSkillsDir, entry.name);
	if (existsSync(destinationDir)) return { ok: false, code: "skill-already-exists" };

	try {
		await moveDirectorySafe(sourceDir, destinationDir);
	} catch (error) {
		return { ok: false, code: "write-failed", detail: error instanceof Error ? error.message : String(error) };
	}

	const restoredSkillFile = join(destinationDir, SKILL_FILE);
	const ok = await verifySkillFile(restoredSkillFile, entry.name);
	if (!ok) {
		await moveDirectorySafe(destinationDir, sourceDir).catch(() => undefined);
		req.onAfterWrite?.();
		return { ok: false, code: "post-write-verify-failed" };
	}
	await rmdir(dirname(sourceDir)).catch(() => undefined);
	req.onAfterWrite?.();
	return { ok: true, path: restoredSkillFile };
}
