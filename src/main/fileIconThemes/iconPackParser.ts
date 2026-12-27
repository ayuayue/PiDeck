/**
 * 第三方图标主题包解析器（纯逻辑，不 import Electron / fs，输入为内存中的白名单文件条目）。
 * .vsix、.zip 经 zipArchive 读入后，与磁盘文件夹遍历后的条目走**同一套解析/校验/清洗流程**。
 *
 * 安全与契约：
 * - iconPath 只允许包内相对路径（.svg/.png），拒绝绝对路径与逃逸上跳，目标文件必须在条目表中真实存在；
 * - 只保留被 manifest 引用或定义的有效图标，输出统一整理为 assets/a0.svg 等扁平目标名；
 * - SVG 经 normalizeIconSvg 去脚本/事件属性/嵌套截断/xlink 命名空间修复；
 * - packKey 由来源包名 + 主题标识哈希生成（不含版本号），同一主题重新导入幂等覆盖同一目录。
 */
import { posix } from "node:path";
import { pickIconThemeAssociations, stripJsoncText } from "../../shared/fileIconThemeManifest";
import { customFileIconThemeValue, type IconThemeImportErrorCode, type IconThemeManifest } from "../../shared/types/fileIconTheme";
import { ZIP_IMPORT_LIMITS, sanitizeArchiveEntryPath } from "./zipArchive";
import { normalizeIconSvg } from "./iconSvgNormalize";

export interface IconPackInputEntry {
	path: string;
	data: Buffer;
}

export interface ParsedIconThemeFile {
	targetPath: string;
	data: Buffer;
}

export interface ParsedIconThemeUnit {
	key: string;
	value: string;
	label: string;
	packLabel: string;
	version?: string;
	manifest: IconThemeManifest<string>;
	assets: Record<string, string>;
	files: ParsedIconThemeFile[];
}

export type ParseIconThemePackageResult = { ok: true; themes: ParsedIconThemeUnit[] } | { ok: false; errorCode: IconThemeImportErrorCode };

interface PackageCandidate {
	dir: string;
	pkg: Record<string, unknown>;
	jsonPath: string;
}

function slugify(value: string): string {
	const s = value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return s.slice(0, 28).replace(/-+$/g, "") || "theme";
}

/** 32-bit FNV-1a 稳定哈希（纯本地确定性，无随机数，重跑收敛到同一目录名）。 */
export function fnv1aHex(input: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		h ^= input.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, "0");
}

function safeStr(value: unknown, maxLen: number): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim().slice(0, maxLen) : undefined;
}

function resolveInside(fromDir: string, relTarget: string): string | null {
	if (!relTarget || typeof relTarget !== "string") return null;
	const normalizedTarget = relTarget.trim().replace(/\\/g, "/");
	if (!normalizedTarget || normalizedTarget.startsWith("/") || /^[a-zA-Z]:/.test(normalizedTarget)) return null;
	const joined = posix.normalize(posix.join(fromDir, normalizedTarget));
	if (joined === ".." || joined.startsWith("../") || joined.startsWith("/")) return null;
	return joined;
}

function parseJsonSafe(data: Buffer): Record<string, unknown> | null {
	try {
		const v: unknown = JSON.parse(stripJsoncText(data.toString("utf8")));
		return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

export function parseIconThemeEntries(rawEntries: ReadonlyArray<IconPackInputEntry>): ParseIconThemePackageResult {
	// 再兜一层路径清洗与总预算（zip 与文件夹两条来源同一闸门）
	const entries: IconPackInputEntry[] = [];
	const seenPaths = new Set<string>();
	let totalBytes = 0;
	for (const e of rawEntries) {
		const safe = sanitizeArchiveEntryPath(e.path);
		if (!safe || seenPaths.has(safe)) continue;
		if (e.data.length > ZIP_IMPORT_LIMITS.maxFileBytes) return { ok: false, errorCode: "package-too-large" };
		totalBytes += e.data.length;
		if (totalBytes > ZIP_IMPORT_LIMITS.maxTotalBytes || entries.length >= ZIP_IMPORT_LIMITS.maxCollectedFiles) {
			return { ok: false, errorCode: "package-too-large" };
		}
		seenPaths.add(safe);
		entries.push({ path: safe, data: e.data });
	}

	const byExact = new Map<string, Buffer>();
	const byLower = new Map<string, string>();
	for (const e of entries) {
		byExact.set(e.path, e.data);
		const l = e.path.toLowerCase();
		if (!byLower.has(l)) byLower.set(l, e.path);
	}
	const lookupData = (rel: string): Buffer | undefined => {
		const direct = byExact.get(rel);
		if (direct) return direct;
		const lowerHit = byLower.get(rel.toLowerCase());
		return lowerHit !== undefined ? byExact.get(lowerHit) : undefined;
	};

	// 1. 收集带 contributes.iconThemes 的 package.json
	const packages: PackageCandidate[] = [];
	for (const e of entries) {
		const base = posix.basename(e.path).toLowerCase();
		if (base !== "package.json") continue;
		const pkg = parseJsonSafe(e.data);
		if (!pkg) continue;
		const dir = posix.dirname(e.path) === "." ? "" : posix.dirname(e.path);
		packages.push({ dir, pkg, jsonPath: e.path });
	}
	packages.sort((a, b) => {
		const aExt = a.jsonPath === "extension/package.json" ? 0 : 1;
		const bExt = b.jsonPath === "extension/package.json" ? 0 : 1;
		if (aExt !== bExt) return aExt - bExt;
		const da = a.dir === "" ? 0 : a.dir.split("/").length;
		const db = b.dir === "" ? 0 : b.dir.split("/").length;
		if (da !== db) return da - db;
		return a.jsonPath.localeCompare(b.jsonPath);
	});

	interface ThemeJob {
		themeJsonPath: string;
		pkg: Record<string, unknown>;
		label?: string;
		id?: string;
	}
	const jobs: ThemeJob[] = [];
	const jobSeen = new Set<string>();
	for (const c of packages) {
		const cont = c.pkg.contributes as Record<string, unknown> | undefined;
		const list = cont && Array.isArray(cont.iconThemes) ? cont.iconThemes : null;
		if (!list) continue;
		for (const item of list) {
			if (!item || typeof item !== "object") continue;
			const rec = item as Record<string, unknown>;
			const themeJsonPath = typeof rec.path === "string" ? resolveInside(c.dir, rec.path) : null;
			if (!themeJsonPath || !lookupData(themeJsonPath) || jobSeen.has(themeJsonPath)) continue;
			jobSeen.add(themeJsonPath);
			jobs.push({
				themeJsonPath,
				pkg: c.pkg,
				label: safeStr(rec.label, 90),
				id: safeStr(rec.id, 90),
			});
		}
	}

	// 2. 没有 package.json iconThemes 声明时：扫描含 iconDefinitions 的 json 文件（兼容直接拖入解包文件夹）
	if (jobs.length === 0) {
		const standalone = entries
			.filter((e) => e.path.toLowerCase().endsWith(".json") && posix.basename(e.path).toLowerCase() !== "package.json")
			.sort((a, b) => {
				const da = a.path.split("/").length;
				const db = b.path.split("/").length;
				return da !== db ? da - db : a.path.localeCompare(b.path);
			});
		for (const e of standalone) {
			if (jobSeen.has(e.path)) continue;
			const obj = parseJsonSafe(e.data);
			const defs = obj?.iconDefinitions;
			if (!obj || !defs || typeof defs !== "object" || Object.keys(defs).length === 0) continue;
			jobSeen.add(e.path);
			const stem =
				posix
					.basename(e.path)
					.replace(/\.json$/i, "")
					.replace(/-icon-theme$/i, "") || undefined;
			jobs.push({ themeJsonPath: e.path, pkg: {}, label: stem, id: stem });
		}
	}

	if (jobs.length === 0) return { ok: false, errorCode: "no-icon-theme" };

	const outByKey = new Map<string, ParsedIconThemeUnit>();
	for (const job of jobs) {
		const themeBuf = lookupData(job.themeJsonPath);
		if (!themeBuf) continue;
		const raw = parseJsonSafe(themeBuf);
		if (!raw) continue;
		const themeDir = posix.dirname(job.themeJsonPath) === "." ? "" : posix.dirname(job.themeJsonPath);

		const baseDefs = raw.iconDefinitions && typeof raw.iconDefinitions === "object" && !Array.isArray(raw.iconDefinitions) ? (raw.iconDefinitions as Record<string, unknown>) : {};
		const lightDefsRaw = raw.light && typeof raw.light === "object" && !Array.isArray(raw.light) ? (raw.light as Record<string, unknown>).iconDefinitions : undefined;
		const lightDefs = lightDefsRaw && typeof lightDefsRaw === "object" && !Array.isArray(lightDefsRaw) ? (lightDefsRaw as Record<string, unknown>) : undefined;

		const unitFiles: ParsedIconThemeFile[] = [];
		const assetPathToTarget = new Map<string, string>(); // 源资源路径 -> assets/aN.ext
		const normalizedSvgCache = new Map<string, Buffer | null>();
		const assetsOut: Record<string, string> = {};
		const baseDefToKey = new Map<string, string | null>();
		const lightDefToKey = new Map<string, string | null>();
		let counter = 0;

		const registerDef = (origId: string, def: unknown): string | null => {
			if (!def || typeof def !== "object" || Array.isArray(def)) return null;
			const iconPath = (def as Record<string, unknown>).iconPath;
			if (typeof iconPath !== "string" || !iconPath.trim()) return null;
			const ext = posix.extname(iconPath.trim()).toLowerCase();
			if (ext !== ".svg" && ext !== ".png") return null; // 字体字形或其它格式跳过
			const srcRel = resolveInside(themeDir, iconPath);
			if (!srcRel) return null;
			let target = assetPathToTarget.get(srcRel);
			if (!target) {
				if (ext === ".svg") {
					let norm = normalizedSvgCache.get(srcRel);
					if (norm === undefined) {
						const rawSvg = lookupData(srcRel);
						const clean = rawSvg ? normalizeIconSvg(rawSvg.toString("utf8")) : null;
						norm = clean ? Buffer.from(clean, "utf8") : null;
						normalizedSvgCache.set(srcRel, norm);
					}
					if (!norm) return null;
					target = `assets/a${counter++}.svg`;
					unitFiles.push({ targetPath: target, data: norm });
				} else {
					const png = lookupData(srcRel);
					if (!png) return null;
					target = `assets/a${counter++}.png`;
					unitFiles.push({ targetPath: target, data: png });
				}
				assetPathToTarget.set(srcRel, target);
			}
			return target;
		};

		// 用稳定 canonical key（icon0/icon1…）作为 defId 键，与文件名解耦
		const canonicalByTarget = new Map<string, string>();
		let keyCounter = 0;
		const canonicalForTarget = (target: string): string => {
			let k = canonicalByTarget.get(target);
			if (!k) {
				k = `icon${keyCounter++}`;
				canonicalByTarget.set(target, k);
				assetsOut[k] = target;
			}
			return k;
		};
		const baseMapper = (origId: string): string | null => {
			if (baseDefToKey.has(origId)) return baseDefToKey.get(origId) ?? null;
			const target = registerDef(origId, baseDefs[origId]);
			const k = target ? canonicalForTarget(target) : null;
			baseDefToKey.set(origId, k);
			return k;
		};
		const lightMapper = (origId: string): string | null => {
			if (!lightDefs || !(origId in lightDefs)) return baseMapper(origId);
			if (lightDefToKey.has(origId)) return lightDefToKey.get(origId) ?? null;
			const target = registerDef(origId, lightDefs[origId]);
			const k = target ? canonicalForTarget(target) : baseMapper(origId);
			lightDefToKey.set(origId, k);
			return k;
		};

		// 先预热注册所有定义里的资源，保证键名分配与文件遍历顺序稳定
		for (const origId of Object.keys(baseDefs)) baseMapper(origId);
		if (lightDefs) for (const origId of Object.keys(lightDefs)) lightMapper(origId);

		const manifest = pickIconThemeAssociations(raw, baseMapper, lightMapper);
		if (Object.keys(assetsOut).length === 0 || unitFiles.length === 0) continue;
		// 默认兜底文件图标：保证未知扩展名一定有包内图标可显示
		if (manifest.file === undefined) {
			const firstKey = Object.keys(assetsOut)[0];
			manifest.file = firstKey;
		}

		const pkgName = safeStr(job.pkg.name, 80) || safeStr(job.pkg.displayName, 80) || posix.basename(job.themeJsonPath, ".json");
		const packLabel = safeStr(job.pkg.displayName, 90) || safeStr(job.pkg.name, 90) || "Icon Theme";
		const label = job.label || packLabel || pkgName;
		const identity = `${pkgName}|${job.id || job.label || job.themeJsonPath}|${label}`;
		const key = `${slugify(pkgName)}-${fnv1aHex(identity)}`;
		if (outByKey.has(key)) continue;

		outByKey.set(key, {
			key,
			value: customFileIconThemeValue(key),
			label,
			packLabel,
			version: safeStr(job.pkg.version, 40),
			manifest,
			assets: assetsOut,
			files: unitFiles.sort((a, b) => a.targetPath.localeCompare(b.targetPath)),
		});
	}

	const themes = [...outByKey.values()];
	return themes.length > 0 ? { ok: true, themes } : { ok: false, errorCode: "no-usable-icons" };
}
