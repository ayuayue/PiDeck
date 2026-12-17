/**
 * pi 原生资源配置规则的纯函数层（计划 A2）。
 *
 * 语义（pi 0.99.2 `package-manager.js` / `settings.md`）：
 * - `extensions/skills/prompts/themes` 数组支持：`!pattern` 排除、`+path` 精确包含、
 *   `-path` 精确排除；生效顺序是 排除 → 精确包含 → 精确排除（不是「最后一条赢」）。
 * - 精确等于目标路径的规则由本模块生成；用户手写的 glob/其它路径一律不动。
 * - `builtin:<name>`（扩展）用同一套 `+`/`-` 语法。
 *
 * 这里只做「怎么改数组」的纯计算，不读写文件、不解析真实资源来源——
 * 那是 PiResourceConfigService 的职责。
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { minimatch } from "minimatch";
import type { PiBuiltinExtension, PiResourceKind } from "../../shared/types/piResources";
import { builtinSpecifier } from "../../shared/types/piResources";

/** 归一化用于比较；大小写与分隔符差异在 Windows 上不构成不同资源。 */
export function normalizeResourceValue(value: string, platform: NodeJS.Platform = process.platform): string {
	const trimmed = value.trim();
	const unified = trimmed.replace(/\\/g, "/");
	return platform === "win32" ? unified.toLowerCase() : unified;
}

function isExactMatch(entry: string, value: string, platform: NodeJS.Platform): boolean {
	if (entry.startsWith("+") || entry.startsWith("-")) {
		return normalizeResourceValue(entry.slice(1), platform) === normalizeResourceValue(value, platform);
	}
	return normalizeResourceValue(entry, platform) === normalizeResourceValue(value, platform);
}

/** 数组里是否已有「精确等于该值」的条目（不含更宽的 glob）。 */
export function hasExactResourceEntry(entries: readonly string[], value: string, platform: NodeJS.Platform = process.platform): boolean {
	return entries.some((entry) => isExactMatch(entry, value, platform));
}

/**
 * 去掉所有精确指向该值的 `+value`/`-value` 过滤规则。
 * **显式路径条目（plain）一律保留**：它是来源声明而不是过滤规则，删掉资源就从发现集合消失，
 * 「停用再启用」永远回不来（见计划 4.1）。
 */
export function stripExactResourceRules(entries: readonly string[], value: string, platform: NodeJS.Platform = process.platform): string[] {
	return entries.filter((entry) => {
		if (!entry.startsWith("+") && !entry.startsWith("-")) return true;
		return !isExactMatch(entry, value, platform);
	});
}

/**
 * 去掉「恰好指向某个包安装目录」的精确规则（`+`/`-` 前缀）。
 *
 * 背景（2026-10 事故）：旧禁用记录迁移曾把「指向包安装的禁用」写成顶层 `extensions` 的
 * `-<包目录>`。pi 的精确匹配只认资源文件路径（包内入口文件），包目录规则对 pi 是惰性的，
 * 但列表投影按值相等比对会命中 → 包内扩展显示成已停用，开关写成功后弹回（Windows/Linux
 * 同码，差别只在磁盘上是否残留这条规则）。
 *
 * 只删除「精确等于包目录」的规则：包内**文件**路径的精确规则对 pi 有效，动了会改变真实
 * 加载结果；plain 声明条目一律保留（删掉会让来源从发现集合消失，见 stripExactResourceRules）。
 */
export function stripPackageRootResourceRules(options: { entries: readonly string[]; packageDirs: readonly string[]; platform?: NodeJS.Platform }): { entries: string[]; removed: string[] } {
	const platform = options.platform ?? process.platform;
	const targets = new Set(options.packageDirs.map((dir) => normalizeResourceValue(dir, platform)));
	const entries: string[] = [];
	const removed: string[] = [];
	for (const entry of options.entries) {
		const isRule = entry.startsWith("+") || entry.startsWith("-");
		if (isRule && targets.has(normalizeResourceValue(entry.slice(1), platform))) {
			removed.push(entry);
			continue;
		}
		entries.push(entry);
	}
	return { entries, removed };
}

/**
 * 把一条资源置为启用/停用。
 *
 * - 启用：移除精确负项，再按需补一个精确 `+value`（覆盖用户更宽的 `!glob`）。
 * - 停用：移除精确正项，写精确 `-value`。
 * - 不删除显式路径条目（`plain`）：显式来源被删掉后，`-` 也匹配不到，资源会直接消失；
 *   「停用再启用」必须能回到原状（见计划 4.1）。
 */
export function setResourceRuleEnabled(options: { entries: readonly string[]; value: string; enabled: boolean; platform?: NodeJS.Platform }): string[] {
	const { entries, value, enabled } = options;
	const cleaned = stripExactResourceRules(entries, value, options.platform ?? process.platform);
	// 显式路径（plain）一律保留：删了后就再也匹配不到，停用-启用无法往返。
	return enabled ? [...cleaned, `+${value}`] : [...cleaned, `-${value}`];
}

/** 切换已启用资源时删除仅用于覆盖的 `+` 条目，同时保留用户显式路径。 */
export function restoreResourceRuleEntries(options: { entries: readonly string[]; value: string; before?: readonly string[]; platform?: NodeJS.Platform }): string[] {
	const platform = options.platform ?? process.platform;
	return stripExactResourceRules(options.entries, options.value, platform);
}

/**
 * 从原始条目 + 生效判定计算某条资源的有效状态。
 * `resolved` 是上游（pi 语义模拟）给出的「该值是否被加载」，未知时调用方传 undefined → unavailable。
 */
export function effectiveResourceState(resolved: boolean | undefined): "enabled" | "disabled" | "unavailable" {
	if (resolved === undefined) return "unavailable";
	return resolved ? "enabled" : "disabled";
}

// ── 包整体启停 ──────────────────────────────────────────────

/** 一组包过滤快照：四类资源各自的原始值（字符串 source 时是 undefined = 沿用包声明）。 */
export type PackageFilterSnapshot = Partial<Record<PiResourceKind, string[]>>;

export type PackageEntryShape = {
	source?: string;
	[filter: string]: unknown;
};

/**
 * 生成整包停用后的包条目：只覆盖四类过滤为 `[]`，保留 source 与其它未知字段。
 * （`[]` 表示「不加载该类」，与 pi 的普通包语义一致。）
 */
export function disablePackageFilters<T extends PackageEntryShape>(entry: T): T & PackageFilterSnapshot {
	return { ...entry, extensions: [], skills: [], prompts: [], themes: [] };
}

/** 该条目是否等于「被本模块整包停用」的形状（用于幂等判断）。 */
export function isPackageFullyDisabled(entry: PackageEntryShape): boolean {
	return (["extensions", "skills", "prompts", "themes"] as PiResourceKind[]).every((kind) => Array.isArray(entry[kind]) && (entry[kind] as unknown[]).length === 0);
}

/** 条目是否带任意资源过滤键（键存在即算，空数组也算——空数组是「全关」的显式声明）。 */
export function hasPackageFilterKeys(entry: PackageEntryShape): boolean {
	return (["extensions", "skills", "prompts", "themes"] as PiResourceKind[]).some((kind) => entry[kind] !== undefined);
}

/**
 * 把过滤清空后的普通包条目折回 pi 的默认安装形态（纯字符串）。
 *
 * 与 pi config TUI 的清理规则一致（config-selector：过滤键全没了就 `packages[i] = pkg.source`）：
 * 否则 `{ source }` 空对象会被 `pi list` 永久标成 `(filtered)`，用户只是关过一次开关，
 * 列表却长期显示「过滤式安装」徽标。只在没有其它字段时才折叠，避免丢未知字段；
 * delta（`autoload:false`）不走这里——它的键语义不同，调用方另有分支。
 */
export function collapsePackageEntry<T extends PackageEntryShape>(entry: T): T | string {
	const source = entry.source;
	if (typeof source !== "string" || !source) return entry;
	if (hasPackageFilterKeys(entry)) return entry;
	return Object.keys(entry).every((key) => key === "source") ? source : entry;
}

/**
 * 项目层 delta（`autoload:false`）的整包停用/强制启用过滤。
 * - 停用：`["!*", "!.*"]`（排除所有文件，含隐藏文件与隐藏目录下的文件）
 * - 强制启用：`["*", ".*"]`
 * 不能写成四个空数组：delta 里的 `[]` 是「没有覆盖」，不是「全部禁用」。
 */
export const PACKAGE_DELTA_DISABLE_PATTERNS: readonly string[] = ["!*", "!.*"];
export const PACKAGE_DELTA_ENABLE_PATTERNS: readonly string[] = ["*", ".*"];

export function disablePackageDeltaFilters<T extends PackageEntryShape>(entry: T): T & PackageFilterSnapshot {
	return {
		...entry,
		extensions: [...PACKAGE_DELTA_DISABLE_PATTERNS],
		skills: [...PACKAGE_DELTA_DISABLE_PATTERNS],
		prompts: [...PACKAGE_DELTA_DISABLE_PATTERNS],
		themes: [...PACKAGE_DELTA_DISABLE_PATTERNS],
	};
}

export function enablePackageDeltaFilters<T extends PackageEntryShape>(entry: T): T & PackageFilterSnapshot {
	return {
		...entry,
		extensions: [...PACKAGE_DELTA_ENABLE_PATTERNS],
		skills: [...PACKAGE_DELTA_ENABLE_PATTERNS],
		prompts: [...PACKAGE_DELTA_ENABLE_PATTERNS],
		themes: [...PACKAGE_DELTA_ENABLE_PATTERNS],
	};
}

/** 该条目是否等于「被本模块整包停用」的 delta 形状。 */
export function isPackageDeltaFullyDisabled(entry: PackageEntryShape): boolean {
	return (["extensions", "skills", "prompts", "themes"] as PiResourceKind[]).every((kind) => {
		const value = entry[kind];
		return Array.isArray(value) && value.length === PACKAGE_DELTA_DISABLE_PATTERNS.length && PACKAGE_DELTA_DISABLE_PATTERNS.every((pattern, index) => value[index] === pattern);
	});
}

/**
 * 包内资源过滤的精确匹配值：统一成相对包根的 POSIX 路径。
 * 写入 `+/-` 规则与列表投影必须用同一形态，否则 Windows 反斜杠/`./` 差异会让规则静默失配。
 */
export function normalizePackageResourcePath(value: string): string {
	let normalized = value.trim().replace(/\\/g, "/");
	while (normalized.startsWith("./")) normalized = normalized.slice(2);
	return normalized;
}

/** 边界校验：包内相对路径不能是绝对路径/盘符、不能逃出包根、不能注入控制字符或 glob。 */
export function isValidPackageResourceRelativePath(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > 1024 || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
	const normalized = trimmed.replace(/\\/g, "/");
	if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return false;
	return normalized.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".." && !segment.includes("*") && !segment.includes("?"));
}

function exactPackageRuleTarget(entry: string): string | null {
	if (!entry.startsWith("+") && !entry.startsWith("-")) return null;
	return normalizePackageResourcePath(entry.slice(1));
}

function stripExactPackageRulesFor(patterns: readonly string[], target: string): string[] {
	return patterns.filter((entry) => {
		const ruleTarget = exactPackageRuleTarget(entry);
		return ruleTarget === null || ruleTarget !== target;
	});
}

/**
 * 普通包条目（非 delta）的单项资源开关。
 *
 * - `undefined`（没有该类过滤）启用时保持无过滤，避免凭空写出对象；停用时写精确 `-path`。
 * - `[]` 是「该类全部关闭」，从 `[]` 开启一项必须转成 `["!*", "+path"]`；
 *   直接写 `+path` 在 pi 的 applyPatterns 语义下等于加载全部（includes 为空 = 全部）。
 * - 其余模式保留用户的 `!`/普通 include 与其它精确规则，只替换目标项的 `+/-`。
 */
export function setPackageFilterResourceEnabled(options: { patterns?: readonly string[]; value: string; enabled: boolean }): string[] | undefined {
	const target = normalizePackageResourcePath(options.value);
	const patterns = options.patterns;
	if (patterns === undefined) return options.enabled ? undefined : [`-${target}`];
	if (patterns.length === 0) return options.enabled ? ["!*", `+${target}`] : [];
	const cleaned = stripExactPackageRulesFor(patterns, target);
	// 普通包条目没有过滤就是默认启用：只凭一条 `-target` 临时关过，重新开启时回到默认形态，不留下 `+target` 让包永远显示过滤式安装。
	if (options.enabled && cleaned.length === 0) return undefined;
	return [...cleaned, `${options.enabled ? "+" : "-"}${target}`];
}

/**
 * 项目层 `autoload:false` delta 的单项资源开关。
 * delta 的 `applyAutoloadDisabledPatterns` 按顺序命中、后写覆盖前写，因此全关的
 * `["!*", "!.*"]` 后追加 `+path` 即可只恢复该资源；空的 `[]` 表示不覆盖，绝不能当整类关闭。
 */
export function setPackageDeltaResourceEnabled(options: { patterns?: readonly string[]; value: string; enabled: boolean }): string[] {
	const target = normalizePackageResourcePath(options.value);
	const cleaned = stripExactPackageRulesFor(options.patterns ?? [], target);
	return [...cleaned, `${options.enabled ? "+" : "-"}${target}`];
}

// ── 有效状态投影 ────────────────────────────────────────────

/**
 * 按 pi 的原生顺序判定一个资源值是否被加载：排除(`!`) → 强制包含(`+`) → 强制排除(`-`)。
 * 这是给「列表显示」用的投影，运行时真值仍是 pi 自己（见计划 3.3）。
 * `baseEntries` 为下层（项目层读全局层时传入）原始条目。
 */
export function projectResourceEnabled(options: { baseEntries?: readonly string[]; entries: readonly string[]; value: string; baseDir: string; matcher?: (value: string, patterns: string[], baseDir: string) => boolean }): boolean {
	const evaluate = (entries: readonly string[]): boolean => {
		const excludes = entries.filter((entry) => entry.startsWith("!")).map((entry) => entry.slice(1));
		const forceIncludes = entries.filter((entry) => entry.startsWith("+") && !entry.startsWith("++")).map((entry) => entry.slice(1));
		const forceExcludes = entries.filter((entry) => entry.startsWith("-")).map((entry) => entry.slice(1));
		let enabled = true;
		if (excludes.some((pattern) => patternMatches(options.value, pattern, options.baseDir))) enabled = false;
		if (forceIncludes.some((pattern) => patternMatches(options.value, pattern, options.baseDir))) enabled = true;
		if (forceExcludes.some((pattern) => patternMatches(options.value, pattern, options.baseDir))) enabled = false;
		return enabled;
	};
	// 项目层：先按全局得出结果，再叠加项目层条目（与 pi 的两层合并近似一致）。
	if (options.baseEntries && options.baseEntries.length > 0 && !evaluate(options.baseEntries)) {
		// 全局已排除：只有项目层精确 `+` 才能重新启用。
		const forceIncludes = options.entries.filter((entry) => entry.startsWith("+")).map((entry) => entry.slice(1));
		return forceIncludes.some((pattern) => patternMatches(options.value, pattern, options.baseDir));
	}
	return evaluate(options.entries);
}

/**
 * 对齐 pi 1.2 `normalizePath()` 的条目归一：展开 `~`（含 Windows `~\`）、`file://` 转本地路径。
 *
 * pi 1.2 起 `!~/skills/pdf` 这类条目会真正参与匹配（此前是惰性死条目，见上游 #10765），
 * 投影必须同口径，否则展示的已加载 / 已停用会与 pi 实际行为不一致。
 * 不在此处剥 `./`：pi 的通配分支（`matchesAnyPattern`）不剥，只有精确分支剥。
 */
function expandRulePath(entry: string): string {
	let value = entry;
	const home = homedir();
	if (value === "~") value = home;
	else if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) value = join(home, value.slice(2));
	if (/^file:\/\//.test(value)) {
		try {
			value = fileURLToPath(value);
		} catch {
			// 非法 file:// 保持原值：投影只做展示，不能让坏条目抛错（pi 自己会报错）。
		}
	}
	return value;
}

/**
 * 精确规则匹配，**逐条对齐 pi 的 matchesAnyExactPattern**（真实冒烟校准，2026-10-01；
 * 2026-10-13 补 pi 1.2 的 `~` / `file://` 归一）：
 * - 非技能文件：条目 === 相对路径（相对 baseDir）或 === 绝对路径才命中；
 * - SKILL.md：额外命中父目录的相对路径 / 绝对路径；
 * - **不匹配裸文件名或裸目录名**——此前实现多加了 basename 匹配，导致投影把
 *   pi 实际会加载的资源显示成已停用（pi 对 `-目录名` 不生效，冒烟已复现）。
 * `!`/`+`/`-` 前缀由调用方剥掉后传入；`*` 通配走简化全路径/文件名匹配（仅 `!` 排除用）。
 */
function patternMatches(value: string, pattern: string, baseDir: string): boolean {
	const valuePosix = value.replace(/\\/g, "/");
	// 与 pi 1.2 同口径：通配分支走 normalizePath（展开 `~` / `file://`，不剥 `./`），
	// 精确分支走 normalizeExactPattern（先剥 `./` 再归一）。
	const patternPosix = expandRulePath(pattern).replace(/\\/g, "/");
	const stripped = pattern.startsWith("./") || pattern.startsWith(".\\") ? pattern.slice(2) : pattern;
	const normalized = expandRulePath(stripped).replace(/\\/g, "/");
	const baseDirPosix = baseDir.replace(/\\/g, "/").replace(/\/$/, "");
	const rel = baseDirPosix ? relativePosix(baseDirPosix, valuePosix) : valuePosix;
	const isSkillFile = (valuePosix.split("/").pop() ?? "") === "SKILL.md";
	const parentDir = isSkillFile ? valuePosix.slice(0, valuePosix.lastIndexOf("/")) : undefined;
	const parentRel = parentDir && baseDirPosix ? relativePosix(baseDirPosix, parentDir) : undefined;
	if (patternPosix.includes("*") || patternPosix.includes("?")) {
		// 通配（仅 `!` 排除路径用到）：全路径或文件名的简化 glob。
		const escaped = patternPosix
			.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
			.replace(/\*/g, ".*")
			.replace(/\?/g, ".");
		try {
			const re = new RegExp(`^${escaped}$`);
			return re.test(valuePosix) || re.test(valuePosix.split("/").pop() ?? "") || (parentDir ? re.test(parentDir) : false);
		} catch {
			return false;
		}
	}
	if (normalized === rel || normalized === valuePosix) return true;
	if (!isSkillFile) return false;
	return normalized === parentRel || normalized === parentDir;
}

/** POSIX 版 path.relative（分隔符已归一，纯字符串推导避免跨平台 path 语义差异）。 */
function relativePosix(from: string, to: string): string {
	const a = from.split("/");
	const b = to.split("/");
	let i = 0;
	while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
	const up = a
		.slice(i)
		.filter((segment) => segment.length > 0)
		.map(() => "..");
	const rest = b.slice(i);
	return [...up, ...rest].join("/");
}

// ── 原生内置扩展 ────────────────────────────────────────────

/**
 * 切换某个原生内置扩展在本层的状态。
 * 与原生的关系：`-builtin:mcp` 停用；启用时删除精确负项并补 `+builtin:mcp`
 * （覆盖用户更宽的 `!builtin:*`）。
 */
export function setBuiltinExtensionEnabled(options: { entries: readonly string[]; name: PiBuiltinExtension; enabled: boolean }): string[] {
	const specifier = builtinSpecifier(options.name);
	// builtin 是虚拟标识符，不是 Windows 文件路径；按 pi 的精确规则清理，保留用户 glob。
	const cleaned = options.entries.filter((entry) => !(entry.startsWith("+") || entry.startsWith("-")) || !builtinPatternMatches(specifier, entry.slice(1), true));
	return options.enabled ? [...cleaned, `+${specifier}`] : [...cleaned, `-${specifier}`];
}

/**
 * 投影 pi 的内置扩展规则：全局按 ! → + → - 生效，项目按最后一条匹配的覆盖规则生效。
 * 两层顺序不同（package-manager 的 isEnabledByOverrides / applyAutoloadDisabledPatterns），
 * 不能合并成同一套求值；plain 来源声明不算显式覆盖。
 */
export function resolveBuiltinExtensionState(options: { baseEntries?: readonly string[]; entries: readonly string[]; name: PiBuiltinExtension; platform?: NodeJS.Platform }): { enabled: boolean; explicitInLayer: boolean; explicitInBase: boolean } {
	const specifier = builtinSpecifier(options.name);
	const matches = (entry: string): boolean => {
		if (entry.startsWith("!")) return builtinPatternMatches(specifier, entry.slice(1), false);
		return (entry.startsWith("+") || entry.startsWith("-")) && builtinPatternMatches(specifier, entry.slice(1), true);
	};
	const evaluateGlobal = (entries: readonly string[]): boolean => {
		let enabled = !entries.some((entry) => entry.startsWith("!") && matches(entry));
		if (entries.some((entry) => entry.startsWith("+") && matches(entry))) enabled = true;
		if (entries.some((entry) => entry.startsWith("-") && matches(entry))) enabled = false;
		return enabled;
	};
	let enabled = evaluateGlobal(options.baseEntries ?? options.entries);
	if (options.baseEntries !== undefined) {
		for (const entry of options.entries) {
			if (matches(entry)) enabled = entry.startsWith("+");
		}
	}
	return {
		enabled,
		explicitInLayer: options.entries.some(matches),
		explicitInBase: (options.baseEntries ?? []).some(matches),
	};
}

/** 虚拟路径区分大小写；! 用 minimatch，+/- 只剥 ./ 前缀后精确匹配，与 pi 一致。 */
function builtinPatternMatches(value: string, pattern: string, exact: boolean): boolean {
	const normalized = pattern.replace(/\\/g, "/");
	if (exact) return (normalized.startsWith("./") ? normalized.slice(2) : normalized) === value;
	return minimatch(value, normalized);
}
