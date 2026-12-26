import { execFile } from "node:child_process";
import { sanitizePiChildEnv } from "./pi/piLocator/piLaunchEnv";
import { access, glob, readFile, realpath, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { applyAutoloadDisabledPatterns, applyPatterns, isOverridePattern, configuredNpmCommand, readSettingsObjectAsync, resolveFromBase } from "./resourceWhitelist";

export type PackageResourceType = "extensions" | "skills" | "prompts";
export type PackageResourceScope = "user" | "project";

export type ResolvedPackageResource = {
	path: string;
	scope: PackageResourceScope;
	/** Scope that owns the physical installation. A project delta can point at a user install. */
	physicalScope: PackageResourceScope;
	source: string;
	enabled: boolean;
	/** 资源相对包根目录的 POSIX 路径（包内单项 +/- 规则使用；本地裸文件缺省为 `.`）。 */
	relativePath: string;
	/** 包自身 package.json 的 version（向上就近查找）；本地裸文件/无清单时缺省。 */
	version?: string;
};

type CollectDirectory = (directory: string) => string[] | Promise<string[]>;

type PackageResourceOptions = {
	resourceType: PackageResourceType;
	userSettingsFile: string;
	userBaseDir: string;
	projectSettingsFile?: string;
	projectBaseDir?: string;
	collectDirectory: CollectDirectory;
};

type ConfiguredPackage = {
	raw: unknown;
	source: string;
	scope: PackageResourceScope;
	baseDir: string;
	npmCommand: string[];
	filter: Record<string, unknown> | null;
};

type ParsedPackageSource = { type: "npm"; name: string } | { type: "git"; host: string; path: string } | { type: "local"; path: string };

type PiManifest = Partial<Record<PackageResourceType, string[]>>;

const PACKAGE_RESOURCE_TYPES: PackageResourceType[] = ["extensions", "skills", "prompts"];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function configuredPackages(settingsFile: string, scope: PackageResourceScope, baseDir: string): Promise<ConfiguredPackage[]> {
	const settings = await readSettingsObjectAsync(settingsFile);
	const npmCommand = configuredNpmCommand(settings);
	const packages = settings.packages;
	if (!Array.isArray(packages)) return [];
	const result: ConfiguredPackage[] = [];
	for (const raw of packages) {
		const filter = isRecord(raw) ? raw : null;
		const source = typeof raw === "string" ? raw : filter?.source;
		if (typeof source !== "string" || !source.trim()) continue;
		result.push({ raw, source: source.trim(), scope, baseDir, npmCommand, filter });
	}
	return result;
}

function parseNpmName(spec: string): string | null {
	const match = spec.trim().match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
	const name = (match?.[1] ?? spec.trim()).trim();
	if (!name || name.split("/").some((part) => !part || part === "." || part === "..")) return null;
	return name;
}

function stripGitRef(path: string): string {
	const at = path.indexOf("@");
	return at >= 0 ? path.slice(0, at) : path;
}

function validGitLocation(host: string, path: string): { host: string; path: string } | null {
	const normalizedHost = host.trim();
	const normalizedPath = stripGitRef(path)
		.replace(/^\/+/, "")
		.replace(/\.git$/, "")
		.replace(/\/+$/, "");
	if (!normalizedHost || !normalizedPath || normalizedPath.split("/").length < 2) return null;
	const decoded = (value: string): string | null => {
		try {
			return decodeURIComponent(value);
		} catch {
			return null;
		}
	};
	const decodedHost = decoded(normalizedHost);
	const decodedPath = decoded(normalizedPath);
	if (decodedHost === null || decodedPath === null) return null;
	for (const candidate of [normalizedHost, decodedHost]) {
		if (candidate.includes("\0") || candidate.includes("/") || candidate.includes("\\") || candidate === "..") return null;
	}
	for (const candidate of [normalizedPath, decodedPath]) {
		if (candidate.includes("\0") || candidate.includes("\\") || candidate.startsWith("/") || candidate.split("/").includes("..")) return null;
	}
	return { host: normalizedHost, path: normalizedPath };
}

/** Parse the managed git source forms accepted by pi without importing pi's private runtime. */
function parseGitLocation(source: string): { host: string; path: string } | null {
	let value = source.trim();
	if (value.startsWith("git:")) value = value.slice(4).trim();
	if (value.startsWith("github:")) {
		return validGitLocation("github.com", value.slice("github:".length).replace(/#.*$/, ""));
	}
	const scp = /^git@([^:]+):(.+)$/.exec(value);
	if (scp) return validGitLocation(scp[1], scp[2]);
	if (/^(?:https?|ssh|git):\/\//i.test(value)) {
		try {
			const parsed = new URL(value);
			return validGitLocation(parsed.hostname, parsed.pathname);
		} catch {
			return null;
		}
	}
	const slash = value.indexOf("/");
	if (slash > 0) {
		const host = value.slice(0, slash);
		if (host.includes(".") || host === "localhost") {
			return validGitLocation(host, value.slice(slash + 1).replace(/#.*$/, ""));
		}
	}
	return null;
}

function parsePackageSource(source: string): ParsedPackageSource {
	if (source.startsWith("npm:")) {
		const name = parseNpmName(source.slice(4));
		return name ? { type: "npm", name } : { type: "local", path: source };
	}
	if (/^(?:git:|https?:\/\/|ssh:\/\/)/i.test(source)) {
		const git = parseGitLocation(source);
		if (git) return { type: "git", ...git };
	}
	return { type: "local", path: source };
}

function managedPath(root: string, ...parts: string[]): string | null {
	const resolvedRoot = resolve(root);
	const target = resolve(resolvedRoot, ...parts);
	const rel = relative(resolvedRoot, target);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)) ? target : null;
}

type GlobalPackageLookup = (packageName: string) => string | null;
const globalPackageCache = new Map<string, { lookup: Promise<GlobalPackageLookup | null>; expiresAt: number }>();
const PROBE_RETRY_MS = 30_000;

function packageManagerName(command: string[]): string {
	const separatorIndex = command.lastIndexOf("--");
	const executable = separatorIndex >= 0 ? command[separatorIndex + 1] : command[0];
	return basename(executable ?? "")
		.replace(/\.(?:cmd|exe)$/i, "")
		.toLowerCase();
}

function runPackageManager(command: string[], args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(command[0], [...command.slice(1), ...args], { encoding: "utf8", timeout: 2_000, windowsHide: true, env: sanitizePiChildEnv(process.env) }, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout.trim());
		});
	});
}

async function probeGlobalPackages(command: string[]): Promise<GlobalPackageLookup> {
	const manager = packageManagerName(command);
	if (manager === "pnpm") {
		const packages = new Map<string, string>();
		const parsed: unknown = JSON.parse(await runPackageManager(command, ["list", "-g", "--depth", "0", "--json"]));
		if (!Array.isArray(parsed)) throw new Error("Invalid pnpm global package list");
		for (const entry of parsed) {
			if (!isRecord(entry) || !isRecord(entry.dependencies)) continue;
			for (const [name, detail] of Object.entries(entry.dependencies)) {
				if (isRecord(detail) && typeof detail.path === "string") packages.set(name, detail.path);
			}
		}
		return (name) => packages.get(name) ?? null;
	}
	const output = await runPackageManager(command, manager === "bun" ? ["pm", "bin", "-g"] : ["root", "-g"]);
	if (!output) throw new Error("Empty global package directory");
	const root = manager === "bun" ? join(dirname(output), "install", "global", "node_modules") : output;
	return (name) => join(root, ...name.split("/"));
}

async function legacyGlobalNpmPackagePath(command: string[], packageName: string): Promise<string | null> {
	const key = JSON.stringify(command);
	let cached = globalPackageCache.get(key);
	if (!cached || cached.expiresAt <= Date.now()) {
		// 读历史和各类资源扫描会同时命中同一批缺包。共享在途探测，失败后短暂退避，不能逐包重试。
		const probe = {
			lookup: probeGlobalPackages(command).catch(() => {
				probe.expiresAt = Date.now() + PROBE_RETRY_MS;
				return null;
			}),
			expiresAt: Infinity,
		};
		globalPackageCache.set(key, probe);
		cached = probe;
	}
	const lookup = await cached.lookup;
	return lookup?.(packageName) ?? null;
}

function resolveLocalSource(source: string, baseDir: string): string | null {
	if (source.startsWith("file://")) {
		try {
			return fileURLToPath(source);
		} catch {
			return null;
		}
	}
	return resolveFromBase(source.startsWith("file:") ? source.slice(5) : source, baseDir);
}

async function exists(path: string): Promise<boolean> {
	return access(path).then(
		() => true,
		() => false,
	);
}

async function resolveInstalledPath(entry: ConfiguredPackage): Promise<{ path: string; parsed: ParsedPackageSource } | null> {
	const { source, baseDir } = entry;
	const parsed = parsePackageSource(source);
	let candidate: string | null;
	if (parsed.type === "npm") {
		const managed = managedPath(join(baseDir, "npm", "node_modules"), ...parsed.name.split("/"));
		if (managed && (await exists(managed))) return { path: managed, parsed };
		const legacy = entry.scope === "user" ? await legacyGlobalNpmPackagePath(entry.npmCommand, parsed.name) : null;
		candidate = legacy && (await exists(legacy)) ? legacy : managed;
	} else if (parsed.type === "git") {
		candidate = managedPath(join(baseDir, "git"), parsed.host, ...parsed.path.split("/"));
	} else {
		candidate = resolveLocalSource(parsed.path, baseDir);
	}
	return candidate && (await exists(candidate)) ? { path: candidate, parsed } : null;
}

function packageIdentity(entry: ConfiguredPackage): string {
	const parsed = parsePackageSource(entry.source);
	if (parsed.type === "npm") return `npm:${parsed.name}`;
	if (parsed.type === "git") return `git:${parsed.host}/${parsed.path}`;
	return `local:${resolveLocalSource(parsed.path, entry.baseDir) ?? parsed.path}`;
}

/** Project package configuration wins; `autoload:false` remains a delta over the user package. */
function dedupePackages(entries: ConfiguredPackage[]): ConfiguredPackage[] {
	const result: ConfiguredPackage[] = [];
	const seen = new Map<string, number>();
	for (const entry of entries) {
		const identity = packageIdentity(entry);
		const existingIndex = seen.get(identity);
		if (existingIndex === undefined) {
			seen.set(identity, result.length);
			result.push(entry);
			continue;
		}
		const existing = result[existingIndex];
		if (existing.scope === "project" && entry.scope === "user") {
			if (existing.filter?.autoload === false) result.push(entry);
		} else if (entry.scope === "project") {
			result[existingIndex] = entry;
		}
	}
	return result;
}

/**
 * 就近向上查 package.json 读包版本：遇到第一个 package.json 就停（无 version 也停），
 * 防止把 pnpm store 根/祖先目录的版本串报给子包；仅 ENOENT 才继续向上，最多 6 跳。
 */
export async function readPackageVersion(startPath: string): Promise<string | undefined> {
	let current = resolve(startPath);
	for (let hops = 0; hops < 6; hops += 1) {
		try {
			const parsed: unknown = JSON.parse((await readFile(join(current, "package.json"), "utf8")).replace(/^\uFEFF/, ""));
			if (isRecord(parsed) && typeof parsed.version === "string" && parsed.version.trim()) return parsed.version.trim();
			return undefined;
		} catch (error) {
			// 文件不存在才向上找；读不了/解析失败视为「该包无版本」，不再向上串。
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
		}
		const parent = dirname(current);
		if (parent === current) return undefined;
		current = parent;
	}
	return undefined;
}

async function readPiManifest(packageRoot: string): Promise<PiManifest | null> {
	try {
		const parsed: unknown = JSON.parse((await readFile(join(packageRoot, "package.json"), "utf8")).replace(/^\uFEFF/, ""));
		if (!isRecord(parsed) || !isRecord(parsed.pi)) return null;
		const manifest: PiManifest = {};
		for (const type of PACKAGE_RESOURCE_TYPES) {
			const entries = parsed.pi[type];
			if (Array.isArray(entries) && entries.every((entry) => typeof entry === "string")) {
				manifest[type] = entries;
			}
		}
		return manifest;
	} catch {
		return null;
	}
}

function hasGlobPattern(value: string): boolean {
	return value.includes("*") || value.includes("?");
}

async function expandManifestSource(entry: string, root: string): Promise<string[]> {
	if (!hasGlobPattern(entry)) return [resolve(root, entry)];
	try {
		const matches: string[] = [];
		for await (const match of glob(entry, { cwd: root })) matches.push(match);
		return matches
			.map((match) => resolve(root, match))
			.filter((path) =>
				relative(root, path)
					.split(sep)
					.every((segment) => segment === ".." || !segment.startsWith(".")),
			)
			.sort((left, right) => left.localeCompare(right));
	} catch {
		return [];
	}
}

async function collectFilesFromPaths(paths: string[], collectDirectory: CollectDirectory): Promise<string[]> {
	const files: string[] = [];
	const seen = new Set<string>();
	for (const path of paths) {
		try {
			const collected = (await stat(path)).isDirectory() ? await collectDirectory(path) : [path];
			for (const file of collected) {
				const normalized = resolve(file);
				if (!seen.has(normalized)) {
					seen.add(normalized);
					files.push(normalized);
				}
			}
		} catch {
			// An unreadable package entry is ignored, matching pi's package resolver.
		}
	}
	return files;
}

async function collectManifestFiles(packageRoot: string, entries: string[], collectDirectory: CollectDirectory): Promise<string[]> {
	const sourceEntries = entries.filter((entry) => !isOverridePattern(entry));
	const paths: string[] = [];
	for (const entry of sourceEntries) paths.push(...(await expandManifestSource(entry, packageRoot)));
	const allFiles = await collectFilesFromPaths(paths, collectDirectory);
	const overrides = entries.filter(isOverridePattern);
	const enabled = applyPatterns(allFiles, overrides, packageRoot);
	return allFiles.filter((path) => enabled.has(path));
}

async function conventionFiles(packageRoot: string, resourceType: PackageResourceType, collectDirectory: CollectDirectory): Promise<string[]> {
	const directory = join(packageRoot, resourceType);
	return (await exists(directory)) ? collectDirectory(directory) : [];
}

async function allFilterableFiles(packageRoot: string, resourceType: PackageResourceType, manifest: PiManifest | null, collectDirectory: CollectDirectory): Promise<string[]> {
	const entries = manifest?.[resourceType];
	return entries && entries.length > 0 ? collectManifestFiles(packageRoot, entries, collectDirectory) : conventionFiles(packageRoot, resourceType, collectDirectory);
}

async function resolveOnePackage(entry: ConfiguredPackage, physicalEntry: ConfiguredPackage, resourceType: PackageResourceType, collectDirectory: CollectDirectory): Promise<Array<{ path: string; enabled: boolean; relativePath: string }>> {
	const installed = await resolveInstalledPath(physicalEntry);
	if (!installed) return [];
	const packageRoot = installed.path;
	const withRelativePath = (items: Array<{ path: string; enabled: boolean }>) =>
		items.map((item) => ({
			...item,
			relativePath: (relative(packageRoot, item.path) || ".").split(sep).join("/"),
		}));
	if (installed.parsed.type === "local") {
		try {
			if ((await stat(packageRoot)).isFile()) {
				return resourceType === "extensions" ? withRelativePath([{ path: packageRoot, enabled: true }]) : [];
			}
		} catch {
			return [];
		}
	}

	const manifest = await readPiManifest(packageRoot);
	const patternsValue = entry.filter?.[resourceType];
	const patterns = Array.isArray(patternsValue) ? patternsValue.filter((item): item is string => typeof item === "string") : undefined;
	let resolved: Array<{ path: string; enabled: boolean }>;
	if (entry.filter?.autoload === false) {
		if (!patterns || patterns.length === 0) return [];
		const allFiles = await allFilterableFiles(packageRoot, resourceType, manifest, collectDirectory);
		resolved = [...applyAutoloadDisabledPatterns(allFiles, patterns, packageRoot)].map(([path, enabled]) => ({ path, enabled }));
	} else if (patterns !== undefined) {
		const allFiles = await allFilterableFiles(packageRoot, resourceType, manifest, collectDirectory);
		const enabled = patterns.length > 0 ? applyPatterns(allFiles, patterns, packageRoot) : new Set<string>();
		resolved = allFiles.map((path) => ({ path, enabled: enabled.has(path) }));
	} else if (entry.filter !== null) {
		const entries = manifest?.[resourceType];
		resolved = entries !== undefined ? (await collectManifestFiles(packageRoot, entries, collectDirectory)).map((path) => ({ path, enabled: true })) : (await conventionFiles(packageRoot, resourceType, collectDirectory)).map((path) => ({ path, enabled: true }));
	} else if (manifest) {
		const entries = manifest[resourceType];
		resolved = entries ? (await collectManifestFiles(packageRoot, entries, collectDirectory)).map((path) => ({ path, enabled: true })) : [];
	} else {
		resolved = (await conventionFiles(packageRoot, resourceType, collectDirectory)).map((path) => ({ path, enabled: true }));
	}

	if (resolved.length === 0 && resourceType === "extensions" && installed.parsed.type === "local" && entry.filter === null && manifest === null && !(await Promise.all(["extensions", "skills", "prompts", "themes"].map((name) => exists(join(packageRoot, name))))).some(Boolean)) {
		return withRelativePath([{ path: packageRoot, enabled: true }]);
	}
	return withRelativePath(resolved);
}

async function canonicalResourceKey(path: string): Promise<string> {
	try {
		return await realpath(path);
	} catch {
		// A package can disappear between collection and deduplication; retain its lexical identity
		// so the resolver remains best-effort instead of turning a transient race into a crash.
		return resolve(path);
	}
}

/**
 * Resolve configured package resources using pi 0.85 ordering and filter semantics. The result
 * retains disabled delta entries so a lower-precedence user package cannot add them back.
 */
export async function resolveConfiguredPackageResources(options: PackageResourceOptions): Promise<ResolvedPackageResource[]> {
	const projectEntries = options.projectSettingsFile && options.projectBaseDir ? await configuredPackages(options.projectSettingsFile, "project", options.projectBaseDir) : [];
	const userEntries = await configuredPackages(options.userSettingsFile, "user", options.userBaseDir);
	const allEntries = [...projectEntries, ...userEntries];
	const entries = dedupePackages(allEntries);
	const resources = new Map<string, ResolvedPackageResource>();

	for (const entry of entries) {
		let physicalEntry = entry;
		if (entry.scope === "project" && entry.filter?.autoload === false) {
			const identity = packageIdentity(entry);
			physicalEntry = userEntries.find((candidate) => packageIdentity(candidate) === identity) ?? entry;
		}
		for (const resource of await resolveOnePackage(entry, physicalEntry, options.resourceType, options.collectDirectory)) {
			const path = resolve(resource.path);
			const resourceKey = await canonicalResourceKey(path);
			if (!resources.has(resourceKey)) {
				resources.set(resourceKey, {
					path,
					scope: entry.scope,
					physicalScope: physicalEntry.scope,
					source: entry.source,
					enabled: resource.enabled,
					relativePath: resource.relativePath,
					version: await readPackageVersion(path),
				});
			}
		}
	}
	return [...resources.values()];
}
