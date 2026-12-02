import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { codeOf } from "../../shared/op";
import type { FileSearchResult, FileTreeNode, ProjectFileTarget } from "../../shared/types";
import type { ProjectDirectoryEntry, ProjectFileStatResult } from "../../shared/types/projectFiles";
import { createProjectFileReadBoundary, resolveProjectFileReadPath, resolveProjectFileWritePath, type ProjectFileReadBoundary } from "./projectFileAccess";
import { parseProjectFileTarget, resolveLocalProjectFileTarget } from "./projectFileTarget";
import { assertTrustedStatSize, readTextFileGuarded } from "./textFileRead";
import { writeTextFileGuarded } from "./textFileWrite";
import type { ProjectFileBackend } from "./ProjectFileBackend";
import { applyDirectoryIgnore } from "./DirectoryIgnore";
import type { FileSystemService } from "../fs/FileSystemService";
import { copyLocalEntries } from "./copyLocalEntries";
import { moveLocalEntries } from "./moveLocalEntries";

export type LocalProjectFileBackendDeps = {
	fileSystemService: Pick<FileSystemService, "listTree" | "listTreePage" | "searchNames" | "create" | "delete" | "rename">;
	resolveProjectRoot: (projectId: string) => string;
	/**
	 * 目录页的 Git ignore 判定（只读）：返回与路径逐位对应的布尔数组；无法判定返回 `undefined`。
	 * 未装配（旧装配/测试）时目录页不带 `ignored`——缺字段表示“没判定”，不是“未忽略”。
	 */
	checkIgnore?: (cwd: string, relativePaths: readonly string[]) => Promise<readonly boolean[] | undefined>;
	/** 注入时钟：ignore 结果缓存的 TTL 判定（测试用）。 */
	now?: () => number;
};

/** 同目录 ignore 结果的复用窗口：目录页刷新频繁，写操作会主动清空，5s 只兜住短时间内的重复读。 */
const IGNORE_RESULT_TTL_MS = 5_000;

type ResolvedTarget = {
	target: ProjectFileTarget;
	root: string;
	boundary: ProjectFileReadBoundary;
	path: string;
};

function isMissingPath(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function withProjectTargets(nodes: FileTreeNode[], projectId: string): FileTreeNode[] {
	return nodes.map((node) => ({
		...node,
		displayPath: node.displayPath ?? node.path ?? node.relativePath,
		target: { projectId, relativePath: node.relativePath },
		...(node.children ? { children: withProjectTargets(node.children, projectId) } : {}),
	}));
}

function validateName(name: unknown): asserts name is string {
	if (typeof name !== "string" || !name.trim() || name.length > 255 || name === "." || name === ".." || /[\\/\0]/.test(name)) {
		throw new Error("INVALID_PROJECT_FILE_NAME");
	}
}

function childTarget(parent: ProjectFileTarget, name: string): ProjectFileTarget {
	return { projectId: parent.projectId, relativePath: parent.relativePath ? `${parent.relativePath}/${name}` : name };
}

/** Local implementation of the portable project-relative file contract. */
export class LocalProjectFileBackend implements ProjectFileBackend {
	/** 目录页 ignore 判定缓存：key 含根与路径集；任何写操作清空（.gitignore 可能被写）。 */
	private readonly ignoreCache = new Map<string, { readonly value: readonly boolean[]; readonly at: number }>();
	readonly locationKind = "local" as const;

	constructor(private readonly deps: LocalProjectFileBackendDeps) {}

	private async resolveTarget(rawTarget: ProjectFileTarget): Promise<ResolvedTarget> {
		const target = parseProjectFileTarget(rawTarget);
		const root = this.deps.resolveProjectRoot(target.projectId);
		const boundary = await createProjectFileReadBoundary(root);
		const localPath = resolveLocalProjectFileTarget(root, target.relativePath);
		const path = await resolveProjectFileReadPath(boundary, localPath);
		return { target, root, boundary, path };
	}

	async list(target: ProjectFileTarget, maxDepth = 0): Promise<FileTreeNode[]> {
		try {
			const resolved = await this.resolveTarget(target);
			const nodes = await this.deps.fileSystemService.listTree(resolved.root, maxDepth, resolved.path);
			return withProjectTargets(nodes, resolved.target.projectId);
		} catch (error) {
			if (isMissingPath(error)) throw new Error("PROJECT_DIRECTORY_MISSING");
			throw error;
		}
	}

	/**
	 * 公共目录页（T6）：只读一层，带 exact 的 hasChildren 与显式 truncated。
	 * 本机 `generation` 是稳定常量（同一个本地项目不存在连接代切换），`revision` 由调用方每次读取计。
	 */
	async checkIgnore(target: ProjectFileTarget, relativePaths: readonly string[]): Promise<readonly boolean[] | undefined> {
		if (this.deps.checkIgnore === undefined || relativePaths.length === 0) return undefined;
		let canonicalRoot: string;
		try {
			canonicalRoot = (await this.resolveTarget(target)).boundary.canonicalRoot;
		} catch {
			return undefined;
		}
		const now = this.deps.now?.() ?? Date.now();
		const key = createHash("sha256").update(canonicalRoot).update("\0").update(relativePaths.join("\0")).digest("hex");
		const cached = this.ignoreCache.get(key);
		if (cached !== undefined && now - cached.at < IGNORE_RESULT_TTL_MS) return cached.value;
		try {
			const value = await this.deps.checkIgnore(canonicalRoot, relativePaths);
			// 失败不缓存：失败不是「查过了」。
			if (value !== undefined) this.ignoreCache.set(key, { value, at: now });
			return value;
		} catch {
			// 判定不是目录页的前置条件：失败就是不修饰。
			return undefined;
		}
	}

	async directoryPage(target: ProjectFileTarget, limit = 2000): Promise<{ entries: ProjectDirectoryEntry[]; truncated: boolean }> {
		let page;
		let canonicalRoot = "";
		try {
			const resolved = await this.resolveTarget(target);
			canonicalRoot = resolved.boundary.canonicalRoot;
			page = await this.deps.fileSystemService.listTreePage(canonicalRoot, 0, resolved.path);
		} catch (error) {
			if (isMissingPath(error)) throw new Error("PROJECT_DIRECTORY_MISSING");
			throw error;
		}
		const projectId = target.projectId;
		const mapped: ProjectDirectoryEntry[] = page.nodes
			.filter((node) => node.type === "file" || node.type === "directory")
			.map((node) => ({
				target: { projectId, relativePath: node.relativePath },
				relativePath: node.relativePath,
				type: node.type,
				hasChildren: node.type === "directory" ? (node.hasChildren ?? false) : false,
				// 本机条目的绝对路径/元数据：文件树的 path、排序与打开文件/Git 着色都依赖它们。
				path: node.path,
				mtimeMs: node.mtimeMs,
				ctimeMs: node.ctimeMs,
				size: node.size,
			}));
		// 本机 ignore 修饰：判定失败只是“没修饰”，它绝不能让一次成功的目录读变成失败。
		// 目录页的 ignore 修饰：判定失败只是「没有修饰」，不影响这一次成功的目录读。
		const ignored = await this.checkIgnore(
			{ projectId, relativePath: target.relativePath },
			mapped.map((entry) => entry.relativePath),
		);
		const truncated = page.truncated || mapped.length > limit;
		return { entries: applyDirectoryIgnore(mapped.slice(0, limit), ignored?.slice(0, limit)), truncated, ...(truncated ? { totalEntries: mapped.length } : {}) };
	}

	async search(target: ProjectFileTarget, query: string): Promise<FileSearchResult[]> {
		const resolved = await this.resolveTarget(target);
		const results = await this.deps.fileSystemService.searchNames(resolved.root, query);
		return results.map((result) => ({
			...result,
			displayPath: result.displayPath ?? result.path ?? result.relativePath,
			target: { projectId: resolved.target.projectId, relativePath: result.relativePath },
		}));
	}

	async readContent(target: ProjectFileTarget, maxBytes?: number): Promise<string> {
		try {
			const { path } = await this.resolveTarget(target);
			// 大小可信性/文本性判定与 files:read-content 共用同一守卫，避免两条路径给出不同诊断。
			return await readTextFileGuarded(path, maxBytes);
		} catch (error) {
			if (isMissingPath(error)) return "";
			throw error;
		}
	}

	async readBase64(target: ProjectFileTarget, maxBytes?: number): Promise<string> {
		try {
			const { path } = await this.resolveTarget(target);
			if (Number.isFinite(maxBytes) && (maxBytes ?? 0) > 0) await this.assertWithinSize(path, maxBytes as number);
			return (await readFile(path)).toString("base64");
		} catch (error) {
			if (isMissingPath(error)) return "";
			throw error;
		}
	}

	async writeContent(target: ProjectFileTarget, content: string, expectedRevision?: string): Promise<void> {
		// 写可能改 .gitignore：目录页的 ignore 结果一律作废。
		this.ignoreCache.clear();
		if (typeof content !== "string") throw new Error("Invalid file content");
		const { path } = await this.resolveTarget(target);
		await writeTextFileGuarded(path, content, expectedRevision);
	}

	async pathsExist(targets: ProjectFileTarget[]): Promise<boolean[]> {
		const parsedTargets = targets.map((target) => parseProjectFileTarget(target));
		return Promise.all(
			parsedTargets.map(async (target) => {
				try {
					const result = await this.resolveTarget(target);
					const fileStat = await stat(result.path);
					return fileStat.isFile() || fileStat.isDirectory();
				} catch {
					return false;
				}
			}),
		);
	}

	async stat(target: ProjectFileTarget): Promise<ProjectFileStatResult> {
		try {
			const resolved = await this.resolveTarget(target);
			const fileStat = await stat(resolved.path);
			return { availability: "present", exists: true, isDirectory: fileStat.isDirectory() };
		} catch (error) {
			if (isMissingPath(error)) return { availability: "missing", exists: false, isDirectory: false, code: "ENOENT" };
			return { availability: "unavailable", exists: false, isDirectory: false, code: codeOf(error, "PROJECT_FILE_STAT_UNAVAILABLE") };
		}
	}

	async create(parent: ProjectFileTarget, name: string, type: "file" | "directory"): Promise<ProjectFileTarget> {
		// 写可能改 .gitignore：目录页的 ignore 结果一律作废。
		this.ignoreCache.clear();
		validateName(name);
		const resolved = await this.resolveTarget(parent);
		if (!(await stat(resolved.path)).isDirectory()) throw new Error("PROJECT_FILE_PARENT_NOT_DIRECTORY");
		const target = childTarget(resolved.target, name);
		const localTarget = resolveLocalProjectFileTarget(resolved.root, target.relativePath);
		await resolveProjectFileWritePath(resolved.boundary, localTarget);
		await this.deps.fileSystemService.create(resolved.path, name, type);
		return target;
	}

	async delete(target: ProjectFileTarget, recursive = false): Promise<void> {
		// 写可能改 .gitignore：目录页的 ignore 结果一律作废。
		this.ignoreCache.clear();
		const resolved = await this.resolveTarget(target);
		const writablePath = await resolveProjectFileWritePath(resolved.boundary, resolveLocalProjectFileTarget(resolved.root, resolved.target.relativePath));
		await this.deps.fileSystemService.delete(writablePath, recursive);
	}

	async rename(target: ProjectFileTarget, newName: string): Promise<ProjectFileTarget> {
		// 写可能改 .gitignore：目录页的 ignore 结果一律作废。
		this.ignoreCache.clear();
		validateName(newName);
		const resolved = await this.resolveTarget(target);
		const writablePath = await resolveProjectFileWritePath(resolved.boundary, resolveLocalProjectFileTarget(resolved.root, resolved.target.relativePath));
		await this.deps.fileSystemService.rename(writablePath, newName);
		const parentPath = resolved.target.relativePath.split("/").slice(0, -1).join("/");
		return childTarget({ projectId: resolved.target.projectId, relativePath: parentPath }, newName);
	}

	async copy(sources: ProjectFileTarget[], targetDir: ProjectFileTarget): Promise<ProjectFileTarget[]> {
		const parsedSources = sources.map((source) => parseProjectFileTarget(source));
		const destination = await this.resolveTarget(targetDir);
		const sourcePaths = await Promise.all(parsedSources.map(async (source) => ({ source, path: (await this.resolveTarget(source)).path })));
		const entries = [];
		for (const { source, path } of sourcePaths) {
			const name = basename(source.relativePath);
			if (!name) throw new Error("PROJECT_FILE_ROOT_CANNOT_BE_COPIED");
			const target = childTarget(destination.target, name);
			const destinationPath = resolveLocalProjectFileTarget(destination.root, target.relativePath);
			const writableDestination = await resolveProjectFileWritePath(destination.boundary, destinationPath);
			entries.push({ source: path, destination: writableDestination, target });
		}
		this.ignoreCache.clear();
		await copyLocalEntries(entries);
		return entries.map((entry) => entry.target);
	}

	async move(sources: ProjectFileTarget[], targetDir: ProjectFileTarget): Promise<ProjectFileTarget[]> {
		// 写可能改 .gitignore：目录页的 ignore 结果一律作废。
		this.ignoreCache.clear();
		const parsedSources = sources.map((source) => parseProjectFileTarget(source));
		const destination = await this.resolveTarget(targetDir);
		const sourcePaths = await Promise.all(parsedSources.map(async (source) => ({ source, resolved: await this.resolveTarget(source) })));
		const entries = sourcePaths.map(({ source, resolved }) => {
			const name = basename(source.relativePath);
			if (!name) throw new Error("PROJECT_FILE_ROOT_CANNOT_BE_MOVED");
			// The directory is already canonical and authorized. Keep the leaf spelling, including existing symlinks.
			return { source: resolved.path, destination: join(destination.path, name), target: childTarget(destination.target, name) };
		});
		await moveLocalEntries(entries);
		return entries.map((entry) => entry.target);
	}

	/**
	 * 一次写移动到目标全路径：跨目录改名与同目录改名走同一条路径（不再 move→rename 两步）。
	 * 跨设备失败时回退 cp + rm，与 `move` 相同。
	 */
	async moveTo(source: ProjectFileTarget, target: ProjectFileTarget): Promise<ProjectFileTarget> {
		// 写可能改 .gitignore：目录页的 ignore 结果一律作废。
		this.ignoreCache.clear();
		const parsedSource = parseProjectFileTarget(source);
		if (parsedSource.relativePath === "") throw new Error("PROJECT_FILE_ROOT_CANNOT_BE_MOVED");
		const parsedDestination = parseProjectFileTarget(target);
		if (parsedDestination.relativePath === "" || parsedDestination.relativePath.endsWith("/")) throw new Error("INVALID_PROJECT_FILE_TARGET");
		if (parsedDestination.projectId !== parsedSource.projectId) throw new Error("CROSS_BACKEND_FILE_OPERATION_UNSUPPORTED");
		const resolvedSource = await this.resolveTarget(parsedSource);
		const destinationPath = resolveLocalProjectFileTarget(resolvedSource.root, parsedDestination.relativePath);
		const parent = await resolveProjectFileReadPath(resolvedSource.boundary, dirname(destinationPath));
		await moveLocalEntries([{ source: resolvedSource.path, destination: join(parent, basename(destinationPath)) }]);
		return parsedDestination;
	}

	private async assertWithinSize(path: string, maxBytes: number): Promise<void> {
		const fileStat = await stat(path);
		assertTrustedStatSize(fileStat.size);
		if (fileStat.size > maxBytes) throw new Error(`FILE_TOO_LARGE:${fileStat.size}:${Math.floor(maxBytes)}`);
	}
}
