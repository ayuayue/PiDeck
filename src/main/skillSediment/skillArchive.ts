/**
 * 受管技能「仅归档不删除」治理模块（无 Electron 依赖）。
 *
 * - 归档：将技能目录移至 <archiveRoot>/<entry.id>/<entry.name>，支持 EXDEV 复制+校验+清理降级；
 * - 恢复：校验归档目录未逃逸且目标未重名，移回原目标根并做 frontmatter 重读校验（失败退回归档）；
 * - 仅处理本机受管技能，拒绝远端 SSH 与非白名单目标根。
 */

import { createHash, randomUUID } from "node:crypto";
import { existsSync, createReadStream } from "node:fs";
import { cp, lstat, mkdir, readFile, realpath, rename, rm, rmdir, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { SKILL_TARGET_KINDS, type SkillSedimentManagedEntry } from "../../shared/types/skillSediment";
import { parseSkillFrontmatter } from "../skills/skillCatalog";
import { isValidSkillSlug } from "./sedimentRules";
import { matchesSkillFile } from "./skillIdentity";
import { normalizePathKey } from "./sedimentHelpers";
import { hasSkillCollision, isPathInside, resolveSafeDirectory, resolveTargetBase, type SkillWriterRoots } from "./skillWriter";

const SKILL_FILE = "SKILL.md";

function hasErrno(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && Reflect.get(error, "code") === code;
}

/** 跨卷时只删除已经逐字节核对的源文件。额外文件和链接均不能跟随旧清单删除。 */
async function fileDigest(file: string) {
	const stat = await lstat(file);
	if (!stat.isFile()) throw new Error("copy-verify-failed");
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}
async function inventory(root: string) {
	const items: Array<{ name: string; digest: string | null }> = [];
	async function walk(path: string) {
		const dir = join(root, path);
		if (!(await lstat(dir)).isDirectory()) throw new Error("copy-verify-failed");
		for (const child of (await readdir(dir)).sort()) {
			const name = join(path, child),
				file = join(root, name);
			if ((await lstat(file)).isDirectory()) await walk(name);
			else items.push({ name, digest: await fileDigest(file) });
		}
		items.push({ name: path, digest: null });
	}
	await walk("");
	return items;
}
async function moveDirectorySafe(sourceDir: string, destinationDir: string) {
	await mkdir(dirname(destinationDir), { recursive: true });
	try {
		await rename(sourceDir, destinationDir);
		return;
	} catch (error) {
		if (!hasErrno(error, "EXDEV")) throw error;
	}
	const original = await inventory(sourceDir);
	const staging = join(dirname(destinationDir), "." + randomUUID() + ".tmp");
	await mkdir(staging);
	const copy = join(staging, "bundle");
	try {
		await cp(sourceDir, copy, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
		const manifest = JSON.stringify(original);
		if (JSON.stringify(await inventory(copy)) !== manifest || JSON.stringify(await inventory(sourceDir)) !== manifest || existsSync(destinationDir)) throw new Error("copy-verify-failed");
		await rename(copy, destinationDir);
	} finally {
		await rm(staging, { recursive: true, force: true }).catch(() => undefined);
	}
	// 不递归删除来源。出现并行改动时，保留新内容和已核验的目标副本。
	try {
		for (const { name, digest } of original) {
			const file = join(sourceDir, name);
			if (digest === null) {
				await rmdir(file).catch((error) => {
					if (!hasErrno(error, "ENOTEMPTY")) throw error;
				});
				continue;
			}
			if ((await resolveSafeDirectory(sourceDir, dirname(file))) !== dirname(file) || (await fileDigest(file)) !== digest || (await fileDigest(join(destinationDir, name))) !== digest) throw new Error("write-recovery-required");
			await rm(file);
		}
	} catch {
		throw new Error("write-recovery-required");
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
	const sourceFile = join(sourceDir, SKILL_FILE);
	if (normalizePathKey(sourceFile) !== normalizePathKey(entry.path) || !matchesSkillFile(entry, sourceFile)) return { ok: false, code: "managed-skill-changed" };
	try {
		await moveDirectorySafe(sourceDir, destinationDir);
	} catch (error) {
		return { ok: false, code: error instanceof Error && error.message === "write-recovery-required" ? error.message : "write-failed" };
	}
	req.onAfterWrite?.();
	return { ok: true, archivePath: destinationDir };
}

export async function restoreManagedSkill(req: { undoArchive?: boolean; entry: SkillSedimentManagedEntry; roots: SkillWriterRoots; archiveRoot: string; onAfterWrite?: () => void }): Promise<{ ok: true; path: string } | { ok: false; code: string; detail?: string }> {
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
	if (!matchesSkillFile(entry, join(sourceDir, SKILL_FILE))) return { ok: false, code: "managed-skill-changed" };

	const targetBase = resolveTargetBase(entry.targetKind, req.roots);
	if (!targetBase) return { ok: false, code: "project-missing" };
	const initialSkillsDir = await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir);
	if (!initialSkillsDir) return { ok: false, code: "path-outside-root" };
	await mkdir(initialSkillsDir, { recursive: true });
	const safeSkillsDir = await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir);
	if (!safeSkillsDir) return { ok: false, code: "path-outside-root" };

	const destinationDir = join(safeSkillsDir, entry.name);
	if (normalizePathKey(join(destinationDir, SKILL_FILE)) !== normalizePathKey(entry.path)) return { ok: false, code: "managed-skill-changed" };
	// 仅撤销刚才失败的归档时恢复原样。任何情况下都不能覆盖原路径的新目录。
	if (existsSync(destinationDir) || (!req.undoArchive && (await hasSkillCollision(req.roots, entry.name)))) return { ok: false, code: "skill-already-exists" };

	try {
		await moveDirectorySafe(sourceDir, destinationDir);
	} catch (error) {
		return { ok: false, code: error instanceof Error && error.message === "write-recovery-required" ? error.message : "write-failed" };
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
