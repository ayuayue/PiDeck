/**
 * 图标主题包磁盘读写纯逻辑（Node fs/path，零 Electron 依赖，可注入临时目录进 Node 单测）。
 * 目录布局：<baseDir>/<packKey>/theme.json + assets/a0.svg…
 *
 * - 原子替换：先完整写临时目录，再把旧目录改名备份并改名新目录；崩溃中断留下的 .tmp-/.bak- 在 list 时自恢复。
 * - 不信任磁盘内容：读取 theme.json 时重新校验 key、assets 相对路径与 manifest 映射引用。
 * - 目录导入遍历：不跟随符号链接，限制深度与文件大小/总预算，复用 ZIP 白名单过滤。
 */
import { access, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { pickIconThemeAssociations } from "../../shared/fileIconThemeManifest";
import { customFileIconThemeValue, isPackKey, type IconThemeImportErrorCode, type IconThemeManifest, type ImportedFileIconThemeInfo } from "../../shared/types/fileIconTheme";
import type { IconPackInputEntry, ParsedIconThemeUnit } from "./iconPackParser";
import { ZIP_IMPORT_LIMITS, sanitizeArchiveEntryPath } from "./zipArchive";

const META_FILE = "theme.json";
const ASSET_REL_RE = /^assets\/[a-z0-9]+\.(svg|png)$/i;

async function exists(p: string): Promise<boolean> {
	return access(p).then(
		() => true,
		() => false,
	);
}

function cleanAssetMap(raw: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (k && typeof v === "string" && ASSET_REL_RE.test(v)) out[k] = v;
	}
	return out;
}

async function toInfoFromDisk(baseDir: string, key: string): Promise<ImportedFileIconThemeInfo | null> {
	if (!isPackKey(key)) return null;
	let raw: Record<string, unknown> | null = null;
	try {
		raw = JSON.parse(await readFile(join(baseDir, key, META_FILE), "utf8")) as Record<string, unknown>;
	} catch {
		return null;
	}
	if (!raw || raw.format !== 1 || typeof raw.label !== "string" || !raw.label) return null;
	const assets = cleanAssetMap(raw.assets);
	if (Object.keys(assets).length === 0) return null;
	const manifest: IconThemeManifest<string> = pickIconThemeAssociations(raw.manifest, (defId) => (assets[defId] ? defId : null));
	if (manifest.file === undefined) manifest.file = Object.keys(assets)[0];
	const packLabel = typeof raw.packLabel === "string" && raw.packLabel ? raw.packLabel : raw.label;
	const version = typeof raw.packVersion === "string" && raw.packVersion ? raw.packVersion : undefined;
	return {
		key,
		value: customFileIconThemeValue(key),
		label: raw.label.slice(0, 90),
		packLabel: packLabel.slice(0, 90),
		...(version ? { version: version.slice(0, 40) } : {}),
		baseUrl: `pideck-icon-theme://${key}/`,
		manifest,
		assets,
	};
}

/** 崩溃中途恢复：目标目录缺失但备份在 → 还原备份；随后清理残留临时目录。 */
async function recoverInterruptedSwaps(baseDir: string): Promise<void> {
	const entries = await readdir(baseDir).catch(() => [] as string[]);
	const names = new Set(entries);
	for (const name of entries) {
		if (name.startsWith(".tmp-")) {
			await rm(join(baseDir, name), { recursive: true, force: true }).catch(() => undefined);
			continue;
		}
		const bakMatch = name.match(/^([a-z0-9][a-z0-9-]{0,62})\.bak-/);
		if (bakMatch && isPackKey(bakMatch[1])) {
			const target = join(baseDir, bakMatch[1]);
			const bak = join(baseDir, name);
			if (!(await exists(target))) {
				await rename(bak, target).catch(() => undefined);
			} else if (names.has(bakMatch[1])) {
				await rm(bak, { recursive: true, force: true }).catch(() => undefined);
			}
		}
	}
}

export async function listIconThemesOnDisk(baseDir: string): Promise<ImportedFileIconThemeInfo[]> {
	await mkdir(baseDir, { recursive: true }).catch(() => undefined);
	await recoverInterruptedSwaps(baseDir);
	const entries = await readdir(baseDir).catch(() => [] as string[]);
	const out: ImportedFileIconThemeInfo[] = [];
	for (const key of entries.filter(isPackKey).sort()) {
		const info = await toInfoFromDisk(baseDir, key);
		if (info) out.push(info);
	}
	return out;
}

/** 单主题原子落盘：写临时目录 → 旧目录换名备份 → 临时目录改名就位 → 清备份（失败回滚备份）。 */
async function writeOneUnitAtomic(baseDir: string, unit: ParsedIconThemeUnit): Promise<boolean> {
	if (!isPackKey(unit.key)) return false;
	const targetDir = join(baseDir, unit.key);
	const stamp = `${process.pid}-${Date.now()}`;
	const tmpDir = join(baseDir, `.tmp-${unit.key}-${stamp}`);
	const bakDir = join(baseDir, `${unit.key}.bak-${stamp}`);
	let movedOld = false;
	try {
		await mkdir(tmpDir, { recursive: false });
		for (const f of unit.files) {
			if (!ASSET_REL_RE.test(f.targetPath)) return false;
			const full = join(tmpDir, f.targetPath);
			await mkdir(dirname(full), { recursive: true });
			await writeFile(full, f.data, { flag: "wx" });
		}
		const meta = {
			format: 1,
			label: unit.label,
			packLabel: unit.packLabel,
			...(unit.version ? { packVersion: unit.version } : {}),
			manifest: unit.manifest,
			assets: unit.assets,
		};
		await writeFile(join(tmpDir, META_FILE), JSON.stringify(meta), { flag: "wx" });

		if (await exists(targetDir)) {
			await rename(targetDir, bakDir);
			movedOld = true;
		}
		try {
			await rename(tmpDir, targetDir);
		} catch (err) {
			if (movedOld) await rename(bakDir, targetDir).catch(() => undefined);
			throw err;
		}
		if (movedOld) await rm(bakDir, { recursive: true, force: true }).catch(() => undefined);
		return true;
	} catch {
		return false;
	} finally {
		await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

export async function writeIconThemeUnitsOnDisk(baseDir: string, units: ParsedIconThemeUnit[]): Promise<ImportedFileIconThemeInfo[]> {
	await mkdir(baseDir, { recursive: true });
	const installed: ImportedFileIconThemeInfo[] = [];
	for (const u of units) {
		if (!(await writeOneUnitAtomic(baseDir, u))) continue;
		const info = await toInfoFromDisk(baseDir, u.key);
		if (info) installed.push(info);
	}
	return installed;
}

/** 遍历用户选择的文件夹为统一内存条目（不跟随软链接，限制预算与扩展名白名单）。 */
export async function readFolderIconEntries(rootDir: string): Promise<{ ok: true; entries: IconPackInputEntry[] } | { ok: false; errorCode: IconThemeImportErrorCode }> {
	const entries: IconPackInputEntry[] = [];
	let totalBytes = 0;

	async function walk(dir: string, rel: string, depth: number): Promise<boolean> {
		if (depth > 8) return true;
		const list = await readdir(dir, { withFileTypes: true }).catch(() => null);
		if (!list) return false;
		for (const d of list) {
			if (d.name === ".git" || d.name.toLowerCase() === "node_modules") continue;
			const abs = join(dir, d.name);
			const childRel = rel ? `${rel}/${d.name}` : d.name;
			if (d.isSymbolicLink()) continue; // 安全：不跟随符号链接到目录外部
			if (d.isDirectory()) {
				if (!(await walk(abs, childRel, depth + 1))) return false;
			} else if (d.isFile()) {
				const safeRel = sanitizeArchiveEntryPath(childRel);
				if (!safeRel) continue;
				const st = await stat(abs).catch(() => null);
				if (!st || !st.isFile()) continue;
				if (st.size > ZIP_IMPORT_LIMITS.maxFileBytes) return false;
				totalBytes += st.size;
				if (totalBytes > ZIP_IMPORT_LIMITS.maxTotalBytes || entries.length >= ZIP_IMPORT_LIMITS.maxCollectedFiles) return false;
				entries.push({ path: safeRel, data: await readFile(abs) });
			}
		}
		return true;
	}

	const ok = await walk(rootDir, "", 0);
	return ok ? { ok: true, entries } : { ok: false, errorCode: "package-too-large" };
}

export interface IconAssetPayload {
	data: Buffer;
	mime: string;
}

/** 协议 handler 的文件读取：严格限制在 <baseDir>/<key>/ 内、仅 .svg/.png、单文件 ≤ 4MiB。 */
export async function readIconAssetForProtocol(baseDir: string, rawKey: string, rawRelPath: string): Promise<IconAssetPayload | null> {
	try {
		if (!isPackKey(rawKey)) return null;
		const rel = normalize(rawRelPath).replace(/\\/g, "/").replace(/^\/+/, "");
		if (!rel || rel.startsWith("../") || rel.includes("/../") || isAbsolute(rel)) return null;
		const packDir = resolve(baseDir, rawKey);
		if (!packDir.startsWith(resolve(baseDir) + sep)) return null;
		const full = resolve(packDir, rel);
		if (!full.startsWith(packDir + sep)) return null;
		const ext = full.slice(full.lastIndexOf(".") + 1).toLowerCase();
		if (ext !== "svg" && ext !== "png") return null;
		const st = await stat(full);
		if (!st.isFile() || st.size > ZIP_IMPORT_LIMITS.maxFileBytes) return null;
		const data = await readFile(full);
		return { data, mime: ext === "png" ? "image/png" : "image/svg+xml" };
	} catch {
		return null;
	}
}
