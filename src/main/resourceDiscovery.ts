import { access, readFile, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { readSettingsObjectAsync, readStringArray, resolveFromBase, splitResourceEntries, applyPatterns, SKILL_FILE } from "./resourceWhitelist";
import { projectResourceEnabled } from "./config/piResourceRules";
import { resolvePiAgentDirForHome } from "./config/localPiAgentDir";
import { resolveConfiguredPackageResources } from "./packageResourceResolver";
import { collectAncestorAgentSkillFiles } from "./ancestorAgentSkills";

/**
 * 运行时可发现资源（packages、settings 显式路径、祖先 .agents/skills、显式扩展路径）的
 * 只读描述。它与 pi 0.85 的 resolver 共用同一个发现实现，让配置管理页能看到「pi 实际会
 * 加载哪些资源」，同时把不可直接编辑的来源与可编辑的本地文件目录严格区分。
 *
 * 所有条目都带 `managed: true`（由 package 或 settings 声明管理）或来自祖先目录，
 * 因此 UI 只允许启停/卸载操作，禁止把这些文件接入 Skill/Prompt 的内联编辑/重命名/
 * 文件删除流——受包管理器管理的资源不允许被当作本地文件直接修改。
 */

export type ResourceDiscoverySourceId = "package-user" | "package-project" | "settings-user" | "settings-project" | "ancestor-agents";

export type DiscoveredSkillResource = {
	/** 稳定身份：sourceId:name（与 ProjectResourceOverrides.disabledGlobalSkills 同构）。 */
	id: string;
	name: string;
	/** SKILL.md 绝对路径。 */
	path: string;
	/** 技能目录绝对路径。 */
	dir: string;
	sourceId: ResourceDiscoverySourceId;
	sourceLabel: string;
	description: string;
	/** Pi 禁止模型自动调用，但用户仍可通过 /skill:name 手动调用。 */
	userOnly: boolean;
	/** 包来源技能：所属包 source 与包根内相对路径（用于包内单项开关）。 */
	packageSource?: string;
	packageRelativePath?: string;
	/** 是否可用（排除 PiDeck settings 禁用列表后）。 */
	enabled: boolean;
	/** 由 package / settings 声明或来自祖先目录：不得当作本地文件直接编辑。 */
	managed: boolean;
};

export type DiscoveredPromptResource = {
	/** 稳定身份：规范化名称（与 disabledGlobalPrompts 同构）。 */
	name: string;
	path: string;
	sourceId: ResourceDiscoverySourceId;
	sourceLabel: string;
	description: string;
	enabled: boolean;
	managed: boolean;
};

export type DiscoveredExtensionResource = {
	/** 稳定身份：source（scope-qualified 禁用列表同构）。 */
	source: string;
	path: string;
	sourceId: ResourceDiscoverySourceId;
	sourceLabel: string;
	/** 物理安装位置的作用域（user 全局 npm / project .pi/npm）。 */
	physicalScope: "user" | "project";
	enabled: boolean;
	managed: boolean;
	/** 包版本（package.json 就近向上查）；settings-* 行恒缺省。 */
	version?: string;
};

export type ResourceDiscoveryOptions = {
	/** WSL 场景传入 Windows 侧 home；缺省 homedir()。 */
	agentHomeDir?: string;
	/** 会话项目根（pi 的 cwd）。 */
	cwd?: string;
	/** False when the trust decision rejects project resources. */
	includeProjectResources?: boolean;
	/** PiDeck 全局 settings 中禁用的全局技能名（比较时小写）。 */
	disabledSkillNames?: string[];
	/** PiDeck 项目 .pi/settings.json 中完全禁用的项目技能名。 */
	disabledProjectSkillNames?: string[];
	/** PiDeck 全局 settings 中禁用的全局模板名（比较时小写）。 */
	disabledPromptNames?: string[];
	/** PiDeck 项目 .pi/settings.json 中禁用的项目模板名。 */
	disabledProjectPromptNames?: string[];
	/** 当前项目禁用的全局模板名。 */
	disabledGlobalPromptNames?: string[];
	/** PiDeck settings 中禁用的扩展条目（scope+source）。 */
	disabledExtensions?: { scope: "user" | "project" | "unknown"; source: string }[];
};

/**
 * 原生过滤投影：该资源在给定层的 settings 条目下是否加载。
 * 迁移后禁用列表已清空，列表必须按原生 `!`/`+`/`-` 规则判定，否则会把用户停用的资源显示成启用。
 * `baseEntries` 是下层条目（项目层判定时传全局条目），支持「全局排除、项目精确 + 恢复」的形态。
 */
function nativeResourceEnabled(options: { entries: readonly string[]; baseEntries?: readonly string[]; value: string; baseDir: string }): boolean {
	return projectResourceEnabled({ entries: options.entries, baseEntries: options.baseEntries, value: options.value, baseDir: options.baseDir });
}

export async function discoverSkills(options: ResourceDiscoveryOptions): Promise<DiscoveredSkillResource[]> {
	const home = options.agentHomeDir?.trim() || homedir();
	const agentDir = resolvePiAgentDirForHome(options.agentHomeDir?.trim() || undefined);
	const cwd = options.cwd ? resolve(options.cwd) : process.cwd();
	const projectBaseDir = join(cwd, ".pi");
	const includeProjectResources = options.includeProjectResources !== false;

	const userSettings = await readSettingsObjectAsync(join(agentDir, "settings.json"));
	const projectSettings = includeProjectResources ? await readSettingsObjectAsync(join(projectBaseDir, "settings.json")) : {};
	const disabledGlobalKeys = new Set((options.disabledSkillNames ?? []).map((name) => name.toLowerCase()));
	const disabledProjectKeys = new Set((options.disabledProjectSkillNames ?? []).map((name) => name.toLowerCase()));
	const isGlobalSkillEnabled = (name: string) => !disabledGlobalKeys.has(name.toLowerCase());
	const isProjectSkillEnabled = (name: string) => !disabledProjectKeys.has(name.toLowerCase());
	// 原生条目（迁移后禁用列表为空，列表状态必须按 `!`/`+`/`-` 规则投影）。
	const userSkills = (Array.isArray(userSettings.skills) ? userSettings.skills : []).filter((entry): entry is string => typeof entry === "string");
	const projectSkills = (Array.isArray(projectSettings.skills) ? projectSettings.skills : []).filter((entry): entry is string => typeof entry === "string");

	const result: DiscoveredSkillResource[] = [];
	const seen = new Set<string>();
	const add = (resource: DiscoveredSkillResource) => {
		if (seen.has(resource.id)) return;
		seen.add(resource.id);
		result.push(resource);
	};

	// settings.skills 显式路径（user + project），按 settings 过滤后作为 managed 条目。
	const { plain: userPlain, patterns: userPatterns } = splitResourceEntries(Array.isArray(userSettings.skills) ? userSettings.skills : []);
	const { plain: projectPlain, patterns: projectPatterns } = splitResourceEntries(Array.isArray(projectSettings.skills) ? projectSettings.skills : []);
	for (const item of await collectSettingsFiles(agentDir, userPlain, userPatterns, (directory) => collectMarkdown(directory, "pi"))) {
		const { name, description, userOnly } = await readMetadata(item);
		add({
			id: `settings-user:${name}`,
			name,
			path: item,
			dir: dirname(item),
			sourceId: "settings-user",
			sourceLabel: "settings.skills",
			description,
			userOnly,
			enabled: isGlobalSkillEnabled(name) && nativeResourceEnabled({ entries: userSkills, value: item, baseDir: agentDir }),
			managed: true,
		});
	}
	if (includeProjectResources) {
		for (const item of await collectSettingsFiles(projectBaseDir, projectPlain, projectPatterns, (directory) => collectMarkdown(directory, "pi"))) {
			const { name, description, userOnly } = await readMetadata(item);
			add({
				id: `settings-project:${name}`,
				name,
				path: item,
				dir: dirname(item),
				sourceId: "settings-project",
				sourceLabel: "settings.skills",
				description,
				userOnly,
				enabled: isProjectSkillEnabled(name) && nativeResourceEnabled({ entries: projectSkills, baseEntries: userSkills, value: item, baseDir: projectBaseDir }),
				managed: true,
			});
		}
	}

	// Ancestor .agents/skills directories (project scope only).
	// 项目根自己的 .agents/skills 已由 ProjectResourceManager 的 project-agents 本地目录列出，
	// 用户全局 ~/.agents/skills 已由全局 agents-global 目录列出；发现行只补它们之外的祖先目录，
	// 否则同一份 SKILL.md 会以「本地行 + 只读发现行」出现两次。
	if (includeProjectResources) {
		const locallyManagedAgentsDirs = [join(cwd, ".agents", "skills"), join(home, ".agents", "skills")];
		for (const item of await collectAncestorAgentSkillFiles(cwd, locallyManagedAgentsDirs, (dir) => collectMarkdown(dir, "agents"))) {
			const { name, description, userOnly } = await readMetadata(item);
			add({
				id: `ancestor-agents:${name}`,
				name,
				path: item,
				dir: dirname(item),
				sourceId: "ancestor-agents",
				sourceLabel: ".agents/skills",
				description,
				userOnly,
				enabled: isProjectSkillEnabled(name) && nativeResourceEnabled({ entries: projectSkills, baseEntries: userSkills, value: item, baseDir: projectBaseDir }),
				managed: true,
			});
		}
	}

	// Package skills.
	for (const resource of await resolveConfiguredPackageResources({
		resourceType: "skills",
		userSettingsFile: join(agentDir, "settings.json"),
		userBaseDir: agentDir,
		projectSettingsFile: includeProjectResources ? join(projectBaseDir, "settings.json") : undefined,
		projectBaseDir: includeProjectResources ? projectBaseDir : undefined,
		collectDirectory: (directory) => collectMarkdown(directory, "pi"),
	})) {
		const { name, description, userOnly } = await readMetadata(resource.path);
		add({
			id: `${resource.scope === "project" ? "package-project" : "package-user"}:${name}`,
			name,
			path: resource.path,
			dir: dirname(resource.path),
			sourceId: resource.scope === "project" ? "package-project" : "package-user",
			sourceLabel: resource.scope === "project" ? "package (project)" : "package (user)",
			description,
			userOnly,
			packageSource: resource.source,
			packageRelativePath: resource.relativePath,
			enabled: resource.enabled && (resource.scope === "project" ? isProjectSkillEnabled(name) : isGlobalSkillEnabled(name)),
			managed: true,
		});
	}

	return result.sort((a, b) => a.name.localeCompare(b.name));
}

export async function discoverPrompts(options: ResourceDiscoveryOptions): Promise<DiscoveredPromptResource[]> {
	const agentDir = resolvePiAgentDirForHome(options.agentHomeDir?.trim() || undefined);
	const cwd = options.cwd ? resolve(options.cwd) : process.cwd();
	const projectBaseDir = join(cwd, ".pi");
	const includeProjectResources = options.includeProjectResources !== false;

	const userSettings = await readSettingsObjectAsync(join(agentDir, "settings.json"));
	const projectSettings = includeProjectResources ? await readSettingsObjectAsync(join(projectBaseDir, "settings.json")) : {};
	const disabledGlobalKeys = new Set((options.disabledPromptNames ?? []).map((name) => name.toLowerCase()));
	const disabledProjectKeys = new Set((options.disabledProjectPromptNames ?? []).map((name) => name.toLowerCase()));
	const userPrompts = (Array.isArray(userSettings.prompts) ? userSettings.prompts : []).filter((entry): entry is string => typeof entry === "string");
	const projectPrompts = (Array.isArray(projectSettings.prompts) ? projectSettings.prompts : []).filter((entry): entry is string => typeof entry === "string");
	const disabledInheritedKeys = new Set((options.disabledGlobalPromptNames ?? []).map((name) => name.toLowerCase()));
	const isGlobalPromptEnabled = (name: string) => {
		const key = name.toLowerCase();
		return !disabledGlobalKeys.has(key) && !disabledInheritedKeys.has(key);
	};
	const isProjectPromptEnabled = (name: string) => !disabledProjectKeys.has(name.toLowerCase());

	const result: DiscoveredPromptResource[] = [];
	const seen = new Set<string>();
	const add = (resource: DiscoveredPromptResource) => {
		const key = `${resource.sourceId}\u0000${resource.name}`;
		if (seen.has(key)) return;
		seen.add(key);
		result.push(resource);
	};

	const { plain: userPlain, patterns: userPatterns } = splitResourceEntries(Array.isArray(userSettings.prompts) ? userSettings.prompts : []);
	const { plain: projectPlain, patterns: projectPatterns } = splitResourceEntries(Array.isArray(projectSettings.prompts) ? projectSettings.prompts : []);
	for (const item of await collectSettingsFiles(agentDir, userPlain, userPatterns, (directory) => collectMarkdown(directory, "prompts"))) {
		const name = promptName(item);
		add({
			name,
			path: item,
			sourceId: "settings-user",
			sourceLabel: "settings.prompts",
			description: (await readMetadata(item)).description,
			enabled: isGlobalPromptEnabled(name) && nativeResourceEnabled({ entries: userPrompts, value: item, baseDir: agentDir }),
			managed: true,
		});
	}
	if (includeProjectResources) {
		for (const item of await collectSettingsFiles(projectBaseDir, projectPlain, projectPatterns, (directory) => collectMarkdown(directory, "prompts"))) {
			const name = promptName(item);
			add({
				name,
				path: item,
				sourceId: "settings-project",
				sourceLabel: "settings.prompts",
				description: (await readMetadata(item)).description,
				enabled: isProjectPromptEnabled(name) && nativeResourceEnabled({ entries: projectPrompts, baseEntries: userPrompts, value: item, baseDir: projectBaseDir }),
				managed: true,
			});
		}
	}

	for (const resource of await resolveConfiguredPackageResources({
		resourceType: "prompts",
		userSettingsFile: join(agentDir, "settings.json"),
		userBaseDir: agentDir,
		projectSettingsFile: includeProjectResources ? join(projectBaseDir, "settings.json") : undefined,
		projectBaseDir: includeProjectResources ? projectBaseDir : undefined,
		collectDirectory: (directory) => collectMarkdown(directory, "prompts"),
	})) {
		const name = promptName(resource.path);
		add({
			name,
			path: resource.path,
			sourceId: resource.scope === "project" ? "package-project" : "package-user",
			sourceLabel: resource.scope === "project" ? "package (project)" : "package (user)",
			description: (await readMetadata(resource.path)).description,
			enabled: resource.enabled && (resource.scope === "project" ? isProjectPromptEnabled(name) : isGlobalPromptEnabled(name)),
			managed: true,
		});
	}

	return result.sort((a, b) => a.name.localeCompare(b.name));
}

export async function discoverExtensions(options: ResourceDiscoveryOptions): Promise<DiscoveredExtensionResource[]> {
	const agentDir = resolvePiAgentDirForHome(options.agentHomeDir?.trim() || undefined);
	const cwd = options.cwd ? resolve(options.cwd) : process.cwd();
	const projectBaseDir = join(cwd, ".pi");
	const includeProjectResources = options.includeProjectResources !== false;

	const userSettings = await readSettingsObjectAsync(join(agentDir, "settings.json"));
	const projectSettings = includeProjectResources ? await readSettingsObjectAsync(join(projectBaseDir, "settings.json")) : {};
	const disabledKeys = new Set((options.disabledExtensions ?? []).map((entry) => `${entry.scope}:${entry.source.trim()}`));

	const result: DiscoveredExtensionResource[] = [];
	const seen = new Set<string>();
	const add = (resource: DiscoveredExtensionResource) => {
		const key = `${resource.physicalScope}\u0000${resource.source}`;
		if (seen.has(key)) return;
		seen.add(key);
		result.push(resource);
	};

	const { plain: userPlain, patterns: userPatterns } = splitResourceEntries(Array.isArray(userSettings.extensions) ? userSettings.extensions : []);
	const { plain: projectPlain, patterns: projectPatterns } = splitResourceEntries(Array.isArray(projectSettings.extensions) ? projectSettings.extensions : []);
	const userExtensions = (Array.isArray(userSettings.extensions) ? userSettings.extensions : []).filter((entry): entry is string => typeof entry === "string");
	const projectExtensions = (Array.isArray(projectSettings.extensions) ? projectSettings.extensions : []).filter((entry): entry is string => typeof entry === "string");
	for (const item of await collectSettingsFiles(agentDir, userPlain, userPatterns, collectExtensionEntryFiles)) {
		const source = extensionSource(item);
		add({
			source,
			path: item,
			sourceId: "settings-user",
			sourceLabel: "settings.extensions",
			physicalScope: "user",
			enabled: !disabledKeys.has(`user:${source}`) && nativeResourceEnabled({ entries: userExtensions, value: item, baseDir: agentDir }),
			managed: true,
		});
	}
	if (includeProjectResources) {
		for (const item of await collectSettingsFiles(projectBaseDir, projectPlain, projectPatterns, collectExtensionEntryFiles)) {
			const source = extensionSource(item);
			add({
				source,
				path: item,
				sourceId: "settings-project",
				sourceLabel: "settings.extensions",
				physicalScope: "project",
				enabled: !disabledKeys.has(`project:${source}`) && nativeResourceEnabled({ entries: projectExtensions, baseEntries: userExtensions, value: item, baseDir: projectBaseDir }),
				managed: true,
			});
		}
	}

	for (const resource of await resolveConfiguredPackageResources({
		resourceType: "extensions",
		userSettingsFile: join(agentDir, "settings.json"),
		userBaseDir: agentDir,
		projectSettingsFile: includeProjectResources ? join(projectBaseDir, "settings.json") : undefined,
		projectBaseDir: includeProjectResources ? projectBaseDir : undefined,
		collectDirectory: (directory) => collectExtensionEntryFiles(directory),
	})) {
		const source = resource.source;
		add({
			source,
			path: resource.path,
			sourceId: resource.scope === "project" ? "package-project" : "package-user",
			sourceLabel: resource.scope === "project" ? "package (project)" : "package (user)",
			physicalScope: resource.physicalScope,
			enabled: resource.enabled && !disabledKeys.has(`${resource.scope}:${source}`),
			managed: true,
			version: resource.version,
		});
	}

	return result.sort((a, b) => a.source.localeCompare(b.source));
}

async function readMetadata(path: string) {
	const fields = new Map<string, string>();
	try {
		const raw = await readFile(path, "utf8");
		const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1];
		for (const line of header?.split(/\r?\n/) ?? []) {
			const index = line.indexOf(":");
			if (index < 0) continue;
			const key = line.slice(0, index).trim();
			if (!fields.has(key))
				fields.set(
					key,
					line
						.slice(index + 1)
						.trim()
						.replace(/^['"]|['"]$/g, ""),
				);
		}
	} catch {
		// 不可读的文件仍保留候选项，沿用目录名与默认元数据。
	}
	return { name: fields.get("name") || basename(dirname(path)), description: fields.get("description") ?? "", userOnly: fields.get("disable-model-invocation") === "true" };
}

function promptName(path: string): string {
	return basename(path).replace(/\.md$/i, "");
}

async function collectSettingsFiles(base: string, plain: string[], patterns: string[], collectDirectory: (path: string) => Promise<string[]>): Promise<string[]> {
	const files: string[] = [];
	for (const rawPath of plain) {
		const resolved = resolveFromBase(rawPath, base);
		if (!resolved) continue;
		try {
			if ((await stat(resolved)).isDirectory()) files.push(...(await collectDirectory(resolved)));
			else files.push(resolved);
		} catch {
			// 显式路径失效时忽略该项。
		}
	}
	const enabled = applyPatterns(files, patterns, base);
	return files.filter((file) => enabled.has(file));
}

// 每个声明根独立防环。保留链接的逻辑路径供原生过滤，实际目录只遍历一次。
async function collectMarkdown(root: string, mode: "pi" | "agents" | "prompts"): Promise<string[]> {
	const files: string[] = [];
	const visited = new Set<string>();
	async function walk(dir: string): Promise<void> {
		const canonical = await realpath(dir).catch(() => undefined);
		if (!canonical || visited.has(canonical)) return;
		visited.add(canonical);
		const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
		if (mode !== "prompts") {
			const skill = entries.find((entry) => entry.name === SKILL_FILE);
			if (skill) {
				const path = join(dir, skill.name);
				if (skill.isFile() || (skill.isSymbolicLink() && (await stat(path).catch(() => undefined))?.isFile())) files.push(path);
				return;
			}
		}
		for (const entry of entries) {
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const path = join(dir, entry.name);
			const info = entry.isSymbolicLink() ? await stat(path).catch(() => undefined) : entry;
			if (info?.isDirectory()) await walk(path);
			else if (info?.isFile() && entry.name.toLowerCase().endsWith(".md") && (mode !== "agents" || dir !== root)) files.push(path);
		}
	}
	await walk(root);
	return files;
}

async function collectExtensionEntryFiles(dir: string): Promise<string[]> {
	const files: string[] = [];
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name.endsWith(".d.ts")) continue;
		const path = join(dir, entry.name);
		const info = entry.isSymbolicLink() ? await stat(path).catch(() => undefined) : entry;
		if (info?.isDirectory()) {
			for (const index of ["index.ts", "index.js"]) {
				const candidate = join(path, index);
				if (
					await access(candidate).then(
						() => true,
						() => false,
					)
				) {
					files.push(candidate);
					break;
				}
			}
		} else if (entry.name.endsWith(".ts") || entry.name.endsWith(".js")) files.push(path);
	}
	return files;
}

function extensionSource(path: string): string {
	return path.split(sep).pop() ?? basename(path);
}
