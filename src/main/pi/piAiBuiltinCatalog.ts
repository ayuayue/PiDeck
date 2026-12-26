/**
 * pi-ai 内置模型目录索引（替代 resources/model-specs.db）。
 *
 * 构建期由 scripts/generate-pi-ai-catalog.mjs 从 pi-ai provider JSON 提取 artifact；
 * 运行时只读 resources/pi-ai-catalog*.json，不实例化 Provider、不拉 AWS/OpenAI SDK，
 * 也不依赖 node_modules 中的 pi-ai 版本。匹配规则对齐 dsh-web 的「catalog 有就用」，
 * 并对中转站做跨 provider 的 id 精确匹配（含大小写、路径尾段），
 * 不做 contains 模糊匹配——命不中就空着，避免短前缀误填。
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FetchedModel } from "../../shared/types/fetchedModel";
import type { ModelCompatFlags, ThinkingLevelMap } from "../../shared/types/modelSpecs";
import { parseThinkingLevelMap } from "./modelCapabilityMatch";
import { compareSemver } from "./piAiCatalogGenerate";

/** 官方 pi-ai 模型类型：chat 可缺省（缺省即 chat），image / classifier 显式声明。 */
export type PiAiModelType = "chat" | "image" | "classifier";

/**
 * 目录里一条模型的可信条目。
 *
 * 字段从「官方原始 JSON」取值，但只声明 PiDeck 实际消费的部分；未声明的官方字段
 * 仍保留在 artifact 文件里（后续需要时再声明即可，不用重新生成目录）。
 * 注意 `type` 参与查询身份：同一 provider + id 可能存在 chat 与 image 两种条目（如
 * openrouter/openrouter/auto），丢弃类型就会互相覆盖。
 */
export type PiAiCatalogEntry = FetchedModel & {
	provider?: string;
	/** 官方模型类型；缺省视为 chat（pi-ai 的 `type?: "chat"` 语义）。 */
	type?: PiAiModelType;
	/** pi-ai 内置 provider 的 API 协议（如 "openai-completions"）与默认端点；
	 *  迁移反向（pi→DSH）时用来补全内置 provider 的 profile。仅在 catalog 条目提供时存在。 */
	api?: string;
	baseUrl?: string;
	/** 官方声明的逐模型 compat（只保留布尔键；字符串/对象键见 ModelCompatFlags 注释）。 */
	compat?: ModelCompatFlags;
};

/** 条目类型归一化：官方仅显式标注 image / classifier，其余（含缺省）均为 chat。 */
export function piAiCatalogEntryType(entry: Pick<PiAiCatalogEntry, "type">): PiAiModelType {
	return entry.type === "image" || entry.type === "classifier" ? entry.type : "chat";
}

export type PiAiCatalogIndex = {
	/** 保留扁平可信条目，供第三方别名匹配和能力卡片候选使用。 */
	entries: readonly PiAiCatalogEntry[];
	/** 精确 id → 同 id 的全部条目（网关会复用官方 id） */
	byId: Map<string, PiAiCatalogEntry[]>;
	/** 小写 id → 同上 */
	byIdLower: Map<string, PiAiCatalogEntry[]>;
	/** provider → id → 条目（dsh catalogModels(provider) 的精确路径） */
	byProviderId: Map<string, Map<string, PiAiCatalogEntry>>;
};

/** 正整数容量；listing / catalog 里 0、小数、非数字一律视为未提供 */
export function positiveInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function pushIndex(map: Map<string, PiAiCatalogEntry[]>, key: string, entry: PiAiCatalogEntry): void {
	const list = map.get(key);
	if (list) list.push(entry);
	else map.set(key, [entry]);
}

/**
 * 从扁平条目构建内存索引。条目通常来自 pi-ai `dist/providers/data/*.json`。
 * 类型不参与查表键（PiDeck 的查询入口都是「按 provider+id 找一个模型」），但同一
 * provider+id 同时存在 chat 与 image 时（官方有 3 例，如 openrouter/auto），
 * 以 chat 为准——所有这些入口服务的都是聊天/聊天 provider 语义。
 */
export function buildPiAiCatalogIndex(entries: readonly PiAiCatalogEntry[]): PiAiCatalogIndex {
	const byId = new Map<string, PiAiCatalogEntry[]>();
	const byIdLower = new Map<string, PiAiCatalogEntry[]>();
	const byProviderId = new Map<string, Map<string, PiAiCatalogEntry>>();
	for (const entry of entries) {
		const id = entry.id.trim();
		if (!id) continue;
		pushIndex(byId, id, entry);
		pushIndex(byIdLower, id.toLowerCase(), entry);
		const provider = entry.provider?.trim();
		if (!provider) continue;
		let inner = byProviderId.get(provider);
		if (!inner) {
			inner = new Map();
			byProviderId.set(provider, inner);
		}
		// 同一 provider 重复 id：chat 覆盖非 chat（否则 image 条目会把聊天模型挤掉）；
		// 同类型重复保留第一条（生成 catalog 按 provider+id+type 唯一）。
		const existing = inner.get(id);
		if (!existing || (piAiCatalogEntryType(entry) === "chat" && piAiCatalogEntryType(existing) !== "chat")) {
			inner.set(id, entry);
		}
	}
	return { entries: [...entries], byId, byIdLower, byProviderId };
}

export function getPiAiCatalogEntries(index: PiAiCatalogIndex): readonly PiAiCatalogEntry[] {
	return index.entries;
}

/** 内置 provider 的默认 API 协议：从 catalog 条目的 provider 级 `api` 取第一个非空值。 */
export function lookupPiAiCatalogProviderApi(index: PiAiCatalogIndex, providerName: string): string | undefined {
	const inner = index.byProviderId.get(providerName);
	if (!inner) return undefined;
	for (const entry of inner.values()) {
		const api = typeof entry.api === "string" ? entry.api.trim() : "";
		if (api) return api;
	}
	return undefined;
}

/** OpenAI 兼容网关常把官方 id 写成 `openai/gpt-4o`；取最后一段做二次精确匹配 */
export function modelIdTail(modelId: string): string {
	const trimmed = modelId.trim();
	const slash = trimmed.lastIndexOf("/");
	if (slash >= 0 && slash < trimmed.length - 1) return trimmed.slice(slash + 1);
	return trimmed;
}

/**
 * 同 id 多条时优先本 provider，其次带 contextWindow 的条目。
 * 网关（opencode / copilot）会复用官方 id，容量通常一致。
 * 所有这些候选都服务聊天语义，因此 chat 优先于 image / classifier。
 */
function pickEntry(candidates: readonly PiAiCatalogEntry[] | undefined, providerName: string): PiAiCatalogEntry | undefined {
	if (!candidates || candidates.length === 0) return undefined;
	if (candidates.length === 1) return candidates[0];
	const named = candidates.filter((entry) => entry.provider === providerName);
	const pool = named.length > 0 ? named : candidates;
	return pool.find((entry) => piAiCatalogEntryType(entry) === "chat") ?? pool.find((entry) => entry.contextWindow != null) ?? pool[0];
}

function lookupExact(index: PiAiCatalogIndex, providerName: string, modelId: string): PiAiCatalogEntry | undefined {
	const named = index.byProviderId.get(providerName)?.get(modelId);
	if (named) return named;
	const exact = pickEntry(index.byId.get(modelId), providerName);
	if (exact) return exact;
	return pickEntry(index.byIdLower.get(modelId.toLowerCase()), providerName);
}

/**
 * 按模型 id 查 pi-ai 目录。顺序：本 provider 精确 → 全局精确 → 大小写 → 路径尾段。
 * 不做子串/前缀模糊匹配。
 */
export function lookupPiAiCatalogEntry(index: PiAiCatalogIndex, providerName: string, modelId: string): PiAiCatalogEntry | undefined {
	const id = modelId.trim();
	if (!id) return undefined;
	const direct = lookupExact(index, providerName, id);
	if (direct) return direct;
	const tail = modelIdTail(id);
	if (tail !== id) return lookupExact(index, providerName, tail);
	return undefined;
}

export const PI_AI_CATALOG_SCHEMA_VERSION = 2;
export const PI_AI_CATALOG_FILE_NAME = "pi-ai-catalog.json";
export const PI_AI_CATALOG_MANIFEST_FILE_NAME = "pi-ai-catalog.manifest.json";

export type PiAiCatalogArtifactPaths = {
	catalogPath: string;
	manifestPath: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

// 与旧 runtime loader 一致：只规范化模型 ID；provider/name/baseUrl 保留上游原值，
// 避免在 artifact 边界将精确匹配悄然放宽。
function normalizedModelId(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * 目录 compat → 只保留布尔键。
 *
 * 非布尔值一律丢弃：string 枚举（thinkingFormat / maxTokensField）与对象
 * （openRouterRouting / allowedFallbackModels / chatTemplateArgs）在配置页无法可视化编辑，
 * 也不随「应用目录建议」写入 models.json。artifact 原文仍在，需要时再扩这里。
 */
function parseModelCompatFlags(value: unknown): ModelCompatFlags | undefined {
	if (!isRecord(value)) return undefined;
	const flags: ModelCompatFlags = {};
	for (const [key, flag] of Object.entries(value)) {
		if (typeof flag === "boolean") flags[key] = flag;
	}
	return Object.keys(flags).length > 0 ? flags : undefined;
}

/**
 * artifact 中一条原始模型记录 → 主进程可信条目；防御损坏资源或手工编辑。
 *
 * 只校验和归一化 PiDeck 实际消费的字段；官方其余字段（cost / inputLimits /
 * 非布尔 compat 等）留在 artifact 里不动，需要时再在这里声明。类型作为身份的一部分保留，
 * 非法值归为缺省（即 chat），不让坏数据伪造出第三种类型。
 */
function catalogEntryFromArtifact(model: Record<string, unknown>): PiAiCatalogEntry | undefined {
	const id = normalizedModelId(model.id);
	if (!id) return undefined;
	const name = nonEmptyString(model.name);
	const provider = nonEmptyString(model.provider);
	const contextWindow = positiveInt(model.contextWindow);
	const maxTokens = positiveInt(model.maxTokens);
	const reasoning = typeof model.reasoning === "boolean" ? model.reasoning : undefined;
	const input = Array.isArray(model.input) ? model.input.filter((item): item is "text" | "image" => item === "text" || item === "image") : undefined;
	const thinkingLevelMap = parseThinkingLevelMap(model.thinkingLevelMap);
	const compat = parseModelCompatFlags(model.compat);
	const api = nonEmptyString(model.api);
	const baseUrl = nonEmptyString(model.baseUrl);
	const type = model.type === "image" || model.type === "classifier" ? model.type : model.type === "chat" ? "chat" : undefined;
	return {
		id,
		...(name ? { name } : {}),
		...(provider ? { provider } : {}),
		...(type ? { type } : {}),
		...(contextWindow != null ? { contextWindow } : {}),
		...(maxTokens != null ? { maxTokens } : {}),
		...(reasoning !== undefined ? { reasoning } : {}),
		...(input && input.length > 0 ? { input } : {}),
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		...(compat ? { compat } : {}),
		...(api ? { api } : {}),
		...(baseUrl ? { baseUrl } : {}),
	};
}

function catalogSha256(content: string): string {
	return createHash("sha256").update(content, "utf8").digest("hex");
}

function isValidCatalogManifest(manifest: unknown, catalogRaw: string, entryCount: number): boolean {
	if (!isRecord(manifest) || manifest.schemaVersion !== PI_AI_CATALOG_SCHEMA_VERSION) return false;
	if (manifest.catalogSha256 !== catalogSha256(catalogRaw) || manifest.entryCount !== entryCount) return false;
	const source = manifest.source;
	if (!isRecord(source)) return false;
	return (
		source.packageName === "@earendil-works/pi-ai" && typeof source.packageVersion === "string" && source.packageVersion.length > 0 && typeof source.dataSha256 === "string" && /^[a-f0-9]{64}$/.test(source.dataSha256) && typeof source.fileCount === "number" && Number.isInteger(source.fileCount) && source.fileCount > 0
	);
}

/**
 * 解析并验证构建期 artifact。manifest 与 catalog 任一不匹配均返回空，避免损坏
 * 资源静默写入错误模型规格；上层会回退 endpoint /models 或用户手填。
 */
export function parsePiAiCatalogArtifact(catalogRaw: string, manifestRaw: string): PiAiCatalogEntry[] {
	try {
		const artifact: unknown = JSON.parse(catalogRaw);
		if (!isRecord(artifact) || artifact.schemaVersion !== PI_AI_CATALOG_SCHEMA_VERSION || !Array.isArray(artifact.entries)) {
			return [];
		}
		const entries = artifact.entries.flatMap((value) => {
			if (!isRecord(value)) return [];
			const entry = catalogEntryFromArtifact(value);
			return entry ? [entry] : [];
		});
		const manifest: unknown = JSON.parse(manifestRaw);
		return isValidCatalogManifest(manifest, catalogRaw, entries.length) ? entries : [];
	} catch {
		return [];
	}
}

function artifactPathsIn(resourceDir: string): PiAiCatalogArtifactPaths | undefined {
	const catalogPath = join(resourceDir, PI_AI_CATALOG_FILE_NAME);
	const manifestPath = join(resourceDir, PI_AI_CATALOG_MANIFEST_FILE_NAME);
	return existsSync(catalogPath) && existsSync(manifestPath) ? { catalogPath, manifestPath } : undefined;
}

/**
 * 解析内置（打包 resources / 项目 resources）artifact 路径；不含覆盖层。
 * 打包态直接读 process.resourcesPath；开发态从 out/main 或 cwd 向上定位项目 resources。
 * 不再扫描 node_modules，保证主进程 catalog 与 DSH 的 pi-ai runtime 依赖完全隔离。
 */
export function resolveBuiltinPiAiCatalogArtifactPaths(): PiAiCatalogArtifactPaths | undefined {
	const packagedResources = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
	if (packagedResources) {
		const direct = artifactPathsIn(packagedResources);
		if (direct) return direct;
	}
	const roots = [typeof __dirname === "string" ? __dirname : "", process.cwd(), packagedResources].filter(Boolean);
	for (const root of roots) {
		let dir = root;
		for (let index = 0; index < 12; index += 1) {
			const found = artifactPathsIn(join(dir, "resources"));
			if (found) return found;
			const parent = dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	}
	return undefined;
}

/**
 * 读取内置 pi-ai 目录清单的打包源版本（source.packageVersion），供「关于」面板展示。
 * 仅内置 artifact，不含 overlay；manifest 缺失或解析失败返回 undefined（UI 显示 —）。
 */
export function readBuiltinPiAiCatalogVersion(): string | undefined {
	const builtin = resolveBuiltinPiAiCatalogArtifactPaths();
	return builtin && readCatalogVersion(builtin);
}

function readCatalogVersion(paths: PiAiCatalogArtifactPaths): string | undefined {
	try {
		return manifestPackageVersion(readFileSync(paths.manifestPath, "utf8")) ?? undefined;
	} catch {
		return undefined;
	}
}

/** 仅用于排序和展示，完整性由 parsePiAiCatalogArtifact 校验。 */
export function manifestPackageVersion(manifestRaw: string): string | null {
	try {
		const manifest: unknown = JSON.parse(manifestRaw);
		const source = isRecord(manifest) ? manifest.source : undefined;
		return isRecord(source) && typeof source.packageVersion === "string" && source.packageVersion ? source.packageVersion : null;
	} catch {
		return null;
	}
}

/** 应用升级可能让旧覆盖层落后于内置目录。仅按清单排序，同版仍优先覆盖层，读取时逐份校验并回退。 */
export function resolvePiAiCatalogArtifactCandidates(userDataDir = userDataOverrideDir): PiAiCatalogArtifactPaths[] {
	const overlay = userDataDir ? artifactPathsIn(userDataDir) : undefined;
	const builtin = resolveBuiltinPiAiCatalogArtifactPaths();
	if (!overlay) return builtin ? [builtin] : [];
	if (!builtin) return [overlay];
	const overlayVersion = readCatalogVersion(overlay);
	const builtinVersion = readCatalogVersion(builtin);
	return builtinVersion && overlayVersion && compareSemver(builtinVersion, overlayVersion) > 0 ? [builtin, overlay] : [overlay, builtin];
}

/** 兼容旧调用：返回优先级最高的候选（无则 undefined）。 */
export function resolvePiAiCatalogArtifactPaths(): PiAiCatalogArtifactPaths | undefined {
	return resolvePiAiCatalogArtifactCandidates()[0];
}

export function loadPiAiCatalogEntries(paths: PiAiCatalogArtifactPaths | undefined | readonly PiAiCatalogArtifactPaths[] = resolvePiAiCatalogArtifactCandidates()): PiAiCatalogEntry[] {
	const list = paths ? (Array.isArray(paths) ? paths : [paths]) : [];
	if (list.length === 0) {
		console.error("[pi-ai-catalog] generated artifact not found");
		return [];
	}
	for (let index = 0; index < list.length; index += 1) {
		const artifact = list[index];
		try {
			const entries = parsePiAiCatalogArtifact(readFileSync(artifact.catalogPath, "utf8"), readFileSync(artifact.manifestPath, "utf8"));
			if (entries.length > 0) return entries;
			if (index === 0) console.warn("[pi-ai-catalog] artifact candidate invalid, trying next", artifact.catalogPath);
		} catch (error) {
			// 候选文件损坏/读取失败：继续下一层，全部失败才降级为空
			if (index === 0) console.warn("[pi-ai-catalog] artifact candidate failed to load, trying next", artifact.catalogPath, error);
		}
	}
	console.error("[pi-ai-catalog] generated artifact is invalid or empty");
	return [];
}

let cachedIndex: PiAiCatalogIndex | undefined;
/** 设置页更新功能写入的 userData 覆盖层目录；主进程装配后注入（app ready 后 userData 可用）。 */
let userDataOverrideDir: string | undefined;

/**
 * 注入 userData 目录，使覆盖层目录参与 artifact 版本比较和校验。
 * 目录切换意味着覆盖层内容可能变化，因此同时使索引缓存失效，下次读取重新加载。
 */
export function setPiAiCatalogUserDataDir(dir: string | undefined): void {
	userDataOverrideDir = dir;
	cachedIndex = undefined;
}

/** 使进程内索引缓存失效（目录更新/还原后调用），下次 getPiAiCatalogIndex() 重新读取。 */
export function invalidatePiAiCatalogIndex(): void {
	cachedIndex = undefined;
}

/** 进程内单例索引；测试可 resetPiAiCatalogIndexForTests() */
export function getPiAiCatalogIndex(): PiAiCatalogIndex {
	cachedIndex ??= buildPiAiCatalogIndex(loadPiAiCatalogEntries());
	return cachedIndex;
}

/** 仅单测：注入索引或清缓存 */
export function resetPiAiCatalogIndexForTests(index?: PiAiCatalogIndex): void {
	cachedIndex = index;
}
