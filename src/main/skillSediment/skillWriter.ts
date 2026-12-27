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
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { SKILL_TARGET_KINDS, type SkillSedimentManagedEntry, type SkillSedimentProposalAction, type SkillSedimentReferenceFile, type SkillTargetKind } from "../../shared/types/skillSediment";
import { scanSkillContent } from "./contentScan";
import { normalizePathKey } from "./sedimentHelpers";
import { managedAt } from "./skillIdentity";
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
	projectId?: string;
	onPrepared?: (result: Extract<SkillWriteResult, { ok: true }>, previousRefs?: Record<string, string | null>) => void;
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

/** 新建和恢复使用相同的跨目录冲突检查。 */
export async function hasSkillCollision(roots: SkillWriterRoots, name: string) {
	// 同一工作区的四个可发现目录不能创建互相遮蔽的同名技能。
	for (const kind of SKILL_TARGET_KINDS) {
		const root = resolveTargetBase(kind, roots);
		if (!root) continue;
		const safeRoot = await resolveSafeDirectory(root.boundaryRoot, root.skillsDir);
		if (!safeRoot) continue;
		const names = await readdir(safeRoot).catch((err: unknown) => {
			if (hasErrno(err, "ENOENT")) return [];
			throw err;
		});
		if (names.some((item) => item.toLowerCase() === name || item.toLowerCase() === name + ".md")) return true;
	}

	return false;
}

type Change = { file: string; previous: string | null; next: string };

/** 未知内容一律不替换，拒绝文件链接和意外的大文件。 */
async function currentText(file: string): Promise<string | null> {
	const stat = await lstat(file).catch((err: unknown) => {
		if (hasErrno(err, "ENOENT")) return null;
		throw err;
	});
	if (!stat) return null;
	if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("path-outside-root");
	if (stat.size > 256 * 1024) throw new Error("base-content-changed");
	return readFile(file, "utf8");
}
export async function replaceChecked(file: string, expected: string | null, content: string | null) {
	const tmp = join(dirname(file), "." + randomUUID() + ".tmp");
	try {
		if (content !== null) await writeFile(tmp, content, { encoding: "utf8", flag: "wx" });
		if ((await currentText(file)) !== expected) throw new Error("base-content-changed");
		if (content === null) await rm(file);
		else await rename(tmp, file);
	} finally {
		await rm(tmp, { force: true }).catch(() => undefined);
	}
}

/** 另一写者新增或改变的文件不属于本次操作，失败后只撤销仍匹配本次写入的文件。 */
async function rollback(dir: string, changes: Change[], created: boolean) {
	let complete = true;
	for (const change of changes.reverse()) {
		try {
			if ((await resolveSafeDirectory(dir, dirname(change.file))) !== dirname(change.file)) throw new Error("path-outside-root");
			await replaceChecked(change.file, change.next, change.previous);
		} catch {
			complete = false;
		}
	}
	if (created) {
		if (changes.some((change) => dirname(change.file) !== dir)) await rmdir(join(dir, "references")).catch(() => undefined);
		await rmdir(dir).catch(() => undefined);
	}
	return complete;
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

	const dir = join(safeSkillsDir, req.name),
		file = join(dir, SKILL_FILE);
	const result: Extract<SkillWriteResult, { ok: true }> = { ok: true, path: file, scope: targetBase.scope, contentHash, ...(refFilenames.length ? { references: refFilenames } : {}) };
	const creating = req.action === "create";
	const changes: Change[] = [];
	const installed: Change[] = [];
	const previousRefs: Record<string, string | null> = {};
	let phase: "prepare" | "publish" | "verify" = "prepare";
	try {
		if (creating) {
			if (await hasSkillCollision(req.roots, req.name)) return { ok: false, code: "skill-already-exists" };
		} else if ((await resolveSafeDirectory(targetBase.boundaryRoot, dir)) !== dir || !existsSync(dir)) return { ok: false, code: "target-skill-not-found" };
		const previous = creating ? null : await currentText(file);
		if (!creating) {
			if (previous === null) return { ok: false, code: "target-skill-not-found" };
			if (req.expectedPath && normalizePathKey(file) !== req.expectedPath) return { ok: false, code: "base-content-changed" };
			if (req.expectedBaseHash && computeSha256(previous) !== req.expectedBaseHash) return { ok: false, code: "base-content-changed" };
			const owner = managedAt(req.registry, { kind: req.targetKind, projectId: req.projectId, path: file, name: req.name }, computeSha256(previous));
			if (!owner && !req.confirmUnmanagedOverwrite) return { ok: false, code: "unmanaged-skill-protected" };
			if (!req.expectedBaseHash) return { ok: false, code: "base-content-changed" };
			if (parseSkillFrontmatter(previous).name !== req.name) return { ok: false, code: "managed-skill-changed" };
		}
		const refsDir = join(dir, "references");
		if (!creating && validatedRefs.length && (await resolveSafeDirectory(dir, refsDir)) !== refsDir) return { ok: false, code: "path-outside-root" };
		for (const ref of validatedRefs) {
			const refFile = join(refsDir, ref.filename);
			const old = creating ? null : await currentText(refFile);
			if (!creating && req.baseReferenceHashes?.[ref.filename] !== (old === null ? null : computeSha256(old))) return { ok: false, code: "base-content-changed" };
			if (old?.trim()) {
				const issue = scanSkillContent(old);
				if (issue) return { ok: false, code: issue.code };
			}
			previousRefs[ref.filename] = old;
			changes.push({ file: refFile, previous: old, next: ref.content });
		}
		// 主文件是发布的最后一步，进程重启时仍需核对所有已选附件。
		changes.push({ file, previous, next: normalizedContent });
		if ((await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir)) !== safeSkillsDir) return { ok: false, code: "path-outside-root" };
		if (creating) {
			const staging = join(safeSkillsDir, "." + req.name + "." + randomUUID() + ".tmp");
			await mkdir(staging);
			try {
				if (validatedRefs.length) await mkdir(join(staging, "references"));
				for (const change of changes) await writeFile(join(staging, relative(dir, change.file)), change.next, { flag: "wx" });
				if ((await resolveSafeDirectory(targetBase.boundaryRoot, targetBase.skillsDir)) !== safeSkillsDir) return { ok: false, code: "path-outside-root" };
				if (existsSync(dir)) return { ok: false, code: "skill-already-exists" };
				req.onPrepared?.(result);
				phase = "publish";
				await rename(staging, dir);
				installed.push(...changes);
			} finally {
				await rm(staging, { recursive: true, force: true }).catch(() => undefined);
			}
		} else {
			if (validatedRefs.length) await mkdir(refsDir, { recursive: true });
			req.onPrepared?.(result, previousRefs);
			phase = "publish";
			for (const change of changes) {
				if ((await resolveSafeDirectory(targetBase.boundaryRoot, dirname(change.file))) !== dirname(change.file)) throw new Error("path-outside-root");
				await replaceChecked(change.file, change.previous, change.next);
				installed.push(change);
			}
		}
		phase = "verify";
		req.onAfterWrite?.();
		const parsed = parseSkillFrontmatter(normalizedContent);
		if (parsed.name !== req.name || !parsed.description?.trim()) throw new Error("invalid-frontmatter");
		for (const change of changes) {
			if ((await resolveSafeDirectory(targetBase.boundaryRoot, dirname(change.file))) !== dirname(change.file) || (await currentText(change.file)) !== change.next) throw new Error("verification-failed");
		}
		req.onVerified?.(result);
		return result;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		if (installed.length && !(await rollback(dir, installed, creating))) return { ok: false, code: "write-recovery-required" };
		if (reason === "sediment-store-write-failed") throw error;
		if (phase === "verify") return { ok: false, code: "post-write-verify-failed" };
		return { ok: false, code: reason === "path-outside-root" || reason === "base-content-changed" ? reason : "write-failed" };
	}
}
