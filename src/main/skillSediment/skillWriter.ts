/**
 * 技能沉淀 7 步确定性落盘器（无 Electron 依赖）。
 *
 * 1. approvalHash 绑定校验；
 * 2. SKILL.md 结构/长度/行数/安全扫描校验；
 * 3. targetKind 白名单校验（永不含 pideck-global）；
 * 4. 作用域根目录解析 + 项目信任门禁；
 * 5. lstat + realpath 防 symlink/junction 逃逸（mkdir 前后及 rename 前重复校验）；
 * 6. create 重名检查 / update 非受管保护 + expectedBaseHash CAS；
 * 7. 原子写 + 写后重读解析校验 + 失败自动回滚。
 */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { SKILL_TARGET_KINDS, type SkillSedimentManagedEntry, type SkillSedimentProposalAction, type SkillSedimentReferenceFile, type SkillTargetKind } from "../../shared/types/skillSediment";
import { parseSkillFrontmatter } from "../skills/skillCatalog";
import { validateReferenceFiles, validateRenderedSkillMarkdown } from "./sedimentPrompts";
import { computeApprovalHash, computeSha256 } from "./sedimentRules";

const SKILL_FILE = "SKILL.md";

export type SkillWriterRoots = {
	globalHome: string;
	globalAgentDir: string;
	projectRoot?: string;
};

export type SkillWriteRequest = {
	action: SkillSedimentProposalAction;
	targetKind: SkillTargetKind;
	name: string;
	markdown: string;
	approvalHash: string;
	expectedBaseHash?: string;
	baseReferenceHashes?: Readonly<Record<string, string | null>>;
	expectedPath?: string;
	/** 登记失败也要在原有回滚范围内撤销文件改动。 */
	onVerified?: (result: Extract<SkillWriteResult, { ok: true }>) => void;
	confirmUnmanagedOverwrite?: boolean;
	references?: readonly SkillSedimentReferenceFile[];
	isProjectTrusted: () => Promise<boolean>;
	isChatProject?: boolean;
	registry: readonly SkillSedimentManagedEntry[];
	roots: SkillWriterRoots;
	onAfterWrite?: () => void;
};

export type SkillWriteResult = { ok: true; path: string; scope: "project" | "global"; contentHash: string; references?: string[] } | { ok: false; code: string; detail?: string };

export function isPathInside(root: string, target: string): boolean {
	const r = process.platform === "win32" ? resolve(root).toLowerCase() : resolve(root);
	const t = process.platform === "win32" ? resolve(target).toLowerCase() : resolve(target);
	if (t === r) return true;
	const prefix = r.endsWith("\\") || r.endsWith("/") ? r : `${r}${process.platform === "win32" ? "\\" : "/"}`;
	return t.startsWith(prefix);
}

function hasErrno(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && Reflect.get(error, "code") === code;
}

export function resolveTargetBase(targetKind: SkillTargetKind, roots: SkillWriterRoots): { boundaryRoot: string; skillsDir: string; scope: "project" | "global" } | null {
	if (targetKind === "global-agents") {
		return { boundaryRoot: roots.globalHome, skillsDir: join(roots.globalHome, ".agents", "skills"), scope: "global" };
	}
	if (targetKind === "global-pi") {
		return { boundaryRoot: roots.globalAgentDir, skillsDir: join(roots.globalAgentDir, "skills"), scope: "global" };
	}
	if (!roots.projectRoot) return null;
	if (targetKind === "project-agents") {
		return { boundaryRoot: roots.projectRoot, skillsDir: join(roots.projectRoot, ".agents", "skills"), scope: "project" };
	}
	if (targetKind === "project-pi") {
		return { boundaryRoot: roots.projectRoot, skillsDir: join(roots.projectRoot, ".pi", "skills"), scope: "project" };
	}
	return null;
}

/** 校验 target 路径位于 boundaryRoot 之内且不经过逃逸的符号链接/junction。 */
export async function resolveSafeDirectory(boundaryRoot: string, lexicalTarget: string): Promise<string | null> {
	let canonicalBoundary: string;
	try {
		canonicalBoundary = await realpath(boundaryRoot);
	} catch {
		return null;
	}
	const resolvedTarget = resolve(lexicalTarget);
	if (!isPathInside(resolve(boundaryRoot), resolvedTarget) && !isPathInside(canonicalBoundary, resolvedTarget)) return null;

	const existing = await lstat(resolvedTarget).catch((err: unknown) => {
		if (hasErrno(err, "ENOENT")) return null;
		return "error" as const;
	});
	if (existing === "error") return null;
	if (existing) {
		if (existing.isSymbolicLink() || !existing.isDirectory()) return null;
		const canonicalTarget = await realpath(resolvedTarget).catch(() => null);
		if (!canonicalTarget || !isPathInside(canonicalBoundary, canonicalTarget)) return null;
		return canonicalTarget;
	}

	// 目标尚不存在：沿最近存在的祖先解析真实路径，防父级 junction 劫持 mkdir。
	let ancestor = dirname(resolvedTarget);
	while (true) {
		const entry = await lstat(ancestor).catch((err: unknown) => {
			if (hasErrno(err, "ENOENT")) return null;
			return "error" as const;
		});
		if (entry === "error") return null;
		if (entry) {
			if (entry.isSymbolicLink() || !entry.isDirectory()) return null;
			const canonicalAncestor = await realpath(ancestor).catch(() => null);
			if (!canonicalAncestor || !isPathInside(canonicalBoundary, canonicalAncestor)) return null;
			const candidate = resolve(canonicalAncestor, relative(ancestor, resolvedTarget));
			return isPathInside(canonicalBoundary, candidate) ? candidate : null;
		}
		const parent = dirname(ancestor);
		if (parent === ancestor) return null;
		ancestor = parent;
	}
}

async function canonicalPathKey(p: string): Promise<string> {
	const canonical = await realpath(p).catch(() => resolve(p));
	return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

async function verifyWrittenSkill(skillFile: string, expectedName: string): Promise<boolean> {
	try {
		const raw = await readFile(skillFile, "utf8");
		const parsed = parseSkillFrontmatter(raw);
		return Boolean(parsed.name && parsed.name === expectedName && parsed.description && parsed.description.trim().length > 0);
	} catch {
		return false;
	}
}

/** 原子写单个文件（同目录临时文件 + rename）。 */
async function writeFileAtomic(targetFile: string, content: string): Promise<void> {
	const tmp = join(dirname(targetFile), `.${randomUUID()}.tmp`);
	try {
		await writeFile(tmp, content, { encoding: "utf8", flag: "wx" });
		await rename(tmp, targetFile);
	} finally {
		await rm(tmp, { force: true }).catch(() => undefined);
	}
}

async function restoreUpdatedReferences(snapshots: Map<string, string | null>): Promise<void> {
	for (const [refFile, previous] of snapshots) {
		if (previous === null) await rm(refFile, { force: true }).catch(() => undefined);
		else await writeFileAtomic(refFile, previous).catch(() => undefined);
	}
}

/** 执行 7 步确定性技能落盘。 */
export async function writeSedimentSkill(req: SkillWriteRequest): Promise<SkillWriteResult> {
	// Step 1: 批准哈希绑定（含可选 references/）
	if (computeApprovalHash(req.markdown, req.references) !== req.approvalHash) {
		return { ok: false, code: "approval-hash-mismatch" };
	}

	// Step 2: 格式/长度/行数/安全扫描（SKILL.md 与全部 references/）
	const validation = validateRenderedSkillMarkdown(req.name, req.markdown);
	if (!validation.ok) {
		return { ok: false, code: validation.code, ...(validation.detail ? { detail: validation.detail } : {}) };
	}
	const refValidation = validateReferenceFiles(req.references);
	if (!refValidation.ok) {
		return { ok: false, code: refValidation.code, ...(refValidation.detail ? { detail: refValidation.detail } : {}) };
	}
	const validatedRefs = refValidation.files;
	const refFilenames = validatedRefs.map((ref) => ref.filename);

	// Step 3: targetKind 白名单（永不含 pideck-global）
	if (!(SKILL_TARGET_KINDS as readonly string[]).includes(req.targetKind)) {
		return { ok: false, code: "target-forbidden" };
	}

	// Step 4: 解析根与项目信任
	const targetBase = resolveTargetBase(req.targetKind, req.roots);
	if (!targetBase) return { ok: false, code: "project-missing" };
	if (targetBase.scope === "project") {
		if (req.isChatProject) return { ok: false, code: "chat-project-unsupported" };
		const trusted = await req.isProjectTrusted();
		if (!trusted) return { ok: false, code: "project-untrusted" };
	}

	// Step 5: 路径与 symlink 防逃逸
	const initialSkillsDir = await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir);
	if (!initialSkillsDir) return { ok: false, code: "path-outside-root" };
	await mkdir(initialSkillsDir, { recursive: true });
	const safeSkillsDir = await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir);
	if (!safeSkillsDir) return { ok: false, code: "path-outside-root" };

	const normalizedContent = req.markdown.replace(/\r\n/g, "\n");
	const contentHash = computeSha256(normalizedContent);
	const success = (path: string): Extract<SkillWriteResult, { ok: true }> => ({ ok: true, path, scope: targetBase.scope, contentHash, ...(refFilenames.length ? { references: refFilenames } : {}) });
	const isStoreFailure = (error: unknown) => error instanceof Error && error.message === "sediment-store-write-failed";

	if (req.action === "create") {
		// 同一工作区的四个可发现目录不能创建互相遮蔽的同名技能。
		for (const kind of SKILL_TARGET_KINDS) {
			const root = resolveTargetBase(kind, req.roots);
			if (!root) continue;
			const safeRoot = await resolveSafeDirectory(root.boundaryRoot, root.skillsDir);
			if (!safeRoot) continue;
			const names = await readdir(safeRoot).catch((err: unknown) => {
				if (hasErrno(err, "ENOENT")) return [];
				throw err;
			});
			if (names.some((item) => item.toLowerCase() === req.name || item.toLowerCase() === req.name + ".md")) return { ok: false, code: "skill-already-exists" };
		}
		const targetDir = join(safeSkillsDir, req.name);
		const tmpDir = join(safeSkillsDir, `.${req.name}.${randomUUID()}.tmp`);
		const targetFile = join(targetDir, SKILL_FILE);
		try {
			await mkdir(tmpDir, { recursive: false });
			await writeFile(join(tmpDir, SKILL_FILE), normalizedContent, { encoding: "utf8", flag: "wx" });
			if (validatedRefs.length > 0) {
				const tmpRefsDir = join(tmpDir, "references");
				await mkdir(tmpRefsDir, { recursive: false });
				for (const ref of validatedRefs) {
					await writeFile(join(tmpRefsDir, ref.filename), ref.content, { encoding: "utf8", flag: "wx" });
				}
			}
			if ((await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir)) !== safeSkillsDir) {
				return { ok: false, code: "path-outside-root" };
			}
			if (existsSync(targetDir)) return { ok: false, code: "skill-already-exists" };
			await rename(tmpDir, targetDir);
		} catch (error) {
			return { ok: false, code: "write-failed", detail: error instanceof Error ? error.message : String(error) };
		} finally {
			await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
		}

		const result = success(targetFile);
		// Step 7: 写后重读校验，失败自动回滚（删除新建目录，含 references/）
		try {
			req.onAfterWrite?.();
			const ok = await verifyWrittenSkill(targetFile, req.name);
			if (!ok) {
				await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
				req.onAfterWrite?.();
				return { ok: false, code: "post-write-verify-failed" };
			}
			req.onVerified?.(result);
		} catch (error) {
			await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
			if (isStoreFailure(error)) throw error;
			return { ok: false, code: "post-write-verify-failed" };
		}
		return result;
	}

	// Update 分支
	const targetDir = await resolveSafeDirectory(targetBase.boundaryRoot, join(safeSkillsDir, req.name));
	if (!targetDir || !existsSync(targetDir)) return { ok: false, code: "target-skill-not-found" };
	const targetFile = join(targetDir, SKILL_FILE);
	const fileStat = await lstat(targetFile).catch(() => null);
	if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile()) {
		return { ok: false, code: "target-skill-not-found" };
	}

	const targetKey = await canonicalPathKey(targetFile);
	if (req.expectedPath && targetKey !== req.expectedPath) return { ok: false, code: "base-content-changed" };
	const managedKeys = await Promise.all(req.registry.filter((entry) => !entry.archivedAt && !entry.hostId).map((entry) => canonicalPathKey(entry.path)));
	const managed = managedKeys.includes(targetKey);
	if (!managed && !req.confirmUnmanagedOverwrite) {
		return { ok: false, code: "unmanaged-skill-protected" };
	}

	let previousContent: string;
	try {
		previousContent = await readFile(targetFile, "utf8");
	} catch {
		return { ok: false, code: "target-skill-not-found" };
	}
	if (!req.expectedBaseHash || computeSha256(previousContent) !== req.expectedBaseHash) {
		return { ok: false, code: "base-content-changed" };
	}

	const refSnapshots = new Map<string, string | null>();
	const changedRefs = new Map<string, string | null>();
	try {
		if ((await resolveSafeDirectory(targetBase.boundaryRoot, join(safeSkillsDir, req.name))) !== targetDir) {
			return { ok: false, code: "path-outside-root" };
		}
		if (validatedRefs.length > 0) {
			const lexicalRefsDir = join(targetDir, "references");
			const initialRefsDir = await resolveSafeDirectory(targetBase.boundaryRoot, lexicalRefsDir);
			if (!initialRefsDir) return { ok: false, code: "path-outside-root" };
			await mkdir(initialRefsDir, { recursive: true });
			const safeRefsDir = await resolveSafeDirectory(targetBase.boundaryRoot, lexicalRefsDir);
			if (!safeRefsDir) return { ok: false, code: "path-outside-root" };
			for (const ref of validatedRefs) {
				const refFile = join(safeRefsDir, ref.filename);
				const refStat = await lstat(refFile).catch((err: unknown) => {
					if (hasErrno(err, "ENOENT")) return null;
					throw err;
				});
				if (refStat && (refStat.isSymbolicLink() || !refStat.isFile())) return { ok: false, code: "path-outside-root" };
				if (refStat && refStat.size > 256 * 1024) return { ok: false, code: "base-content-changed" };
				const previous = refStat ? await readFile(refFile, "utf8") : null;
				if (req.baseReferenceHashes?.[ref.filename] !== (previous === null ? null : computeSha256(previous))) return { ok: false, code: "base-content-changed" };
				refSnapshots.set(refFile, previous);
			}
			for (const ref of validatedRefs) {
				const refFile = join(safeRefsDir, ref.filename);
				await writeFileAtomic(refFile, ref.content);
				changedRefs.set(refFile, refSnapshots.get(refFile) ?? null);
			}
		}
		// 附件落盘期间外部编辑器仍可能改动正文，替换前再核对一次。
		if ((await readFile(targetFile, "utf8")) !== previousContent) {
			await restoreUpdatedReferences(changedRefs);
			return { ok: false, code: "base-content-changed" };
		}
		await writeFileAtomic(targetFile, normalizedContent);
	} catch (error) {
		await restoreUpdatedReferences(changedRefs);
		return { ok: false, code: "write-failed", detail: error instanceof Error ? error.message : String(error) };
	}

	const result = success(targetFile);
	try {
		req.onAfterWrite?.();
		const ok = await verifyWrittenSkill(targetFile, req.name);
		if (!ok) {
			await writeFileAtomic(targetFile, previousContent).catch(() => undefined);
			await restoreUpdatedReferences(refSnapshots);
			req.onAfterWrite?.();
			return { ok: false, code: "post-write-verify-failed" };
		}
		req.onVerified?.(result);
	} catch (error) {
		await writeFileAtomic(targetFile, previousContent).catch(() => undefined);
		await restoreUpdatedReferences(refSnapshots);
		if (isStoreFailure(error)) throw error;
		return { ok: false, code: "post-write-verify-failed" };
	}
	return result;
}
