/**
 * 图标主题导入包 Electron 存储层（userData/file-icon-themes/<packKey>/）。
 * 业务解析与磁盘原子写入在 iconPackParser.ts / iconThemeDisk.ts（纯逻辑），本文件只负责
 * Electron app 路径、原生文件选择对话与回收站删除（删除进回收站可恢复，不做物理删除用户数据）。
 */
import { app, dialog } from "electron";
import { access, readFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { getAppLogger } from "../logging/sharedLogger";
import { trashPath } from "../fs/trash";
import { isPackKey, type IconThemeImportErrorCode, type ImportedFileIconThemeInfo, type ImportFileIconThemesResult } from "../../shared/types/fileIconTheme";
import { ZIP_IMPORT_LIMITS, readZipInMemory } from "./zipArchive";
import { parseIconThemeEntries } from "./iconPackParser";
import { listIconThemesOnDisk, readFolderIconEntries, writeIconThemeUnitsOnDisk } from "./iconThemeDisk";

export function iconThemesDir(): string {
	return join(app.getPath("userData"), "file-icon-themes");
}

export async function listImportedIconThemes(): Promise<ImportedFileIconThemeInfo[]> {
	return listIconThemesOnDisk(iconThemesDir());
}

async function removeIconThemeDirSafe(baseDir: string, key: string): Promise<void> {
	if (!isPackKey(key)) return;
	const target = resolve(baseDir, key);
	if (!target.startsWith(resolve(baseDir) + sep)) return;
	if (
		!(await access(target).then(
			() => true,
			() => false,
		))
	)
		return;
	await trashPath(target, { source: "fileIconThemes:remove" });
}

export async function removeImportedIconTheme(key: string): Promise<ImportedFileIconThemeInfo[]> {
	// 删除失败必须抛错返回失败，不能交付假成功（与 CustomThemeStore 同契约）
	await removeIconThemeDirSafe(iconThemesDir(), key);
	return listImportedIconThemes();
}

async function readSourceEntries(kind: "archive" | "directory"): Promise<{ ok: true; entries: Parameters<typeof parseIconThemeEntries>[0] } | { ok: false; errorCode: IconThemeImportErrorCode }> {
	const options = kind === "directory" ? { title: "Import Icon Theme Folder", properties: ["openDirectory" as const] } : { title: "Import Icon Theme Package", properties: ["openFile" as const], filters: [{ name: "Icon Theme Package", extensions: ["vsix", "zip"] }] };
	const picked = await dialog.showOpenDialog(options);
	if (picked.canceled || !picked.filePaths[0]) return { ok: false, errorCode: "cancelled" };
	const selected = picked.filePaths[0];

	if (kind === "directory") return readFolderIconEntries(selected);

	try {
		const st = await stat(selected);
		if (!st.isFile() || st.size > ZIP_IMPORT_LIMITS.maxArchiveBytes) return { ok: false, errorCode: "archive-too-large" };
		const buf = await readFile(selected);
		const zr = readZipInMemory(buf);
		if (!zr.ok) return { ok: false, errorCode: zr.errorCode };
		return { ok: true, entries: zr.entries };
	} catch {
		return { ok: false, errorCode: "invalid-source" };
	}
}

export async function importIconThemePacks(kind: "archive" | "directory"): Promise<ImportFileIconThemesResult> {
	try {
		const source = await readSourceEntries(kind);
		if (!source.ok) {
			return { ok: false, imported: [], packs: await listImportedIconThemes(), errorCode: source.errorCode };
		}
		const parsed = parseIconThemeEntries(source.entries);
		if (!parsed.ok) {
			return { ok: false, imported: [], packs: await listImportedIconThemes(), errorCode: parsed.errorCode };
		}
		const baseDir = iconThemesDir();
		const installed = await writeIconThemeUnitsOnDisk(baseDir, parsed.themes);
		if (installed.length === 0) {
			// 清理可能残留的半写临时目录，保持重跑收敛
			return { ok: false, imported: [], packs: await listImportedIconThemes(), errorCode: "write-failed" };
		}
		getAppLogger()?.info("fileIconThemes", "Imported icon theme packs", { count: installed.length });
		return { ok: true, imported: installed, packs: await listImportedIconThemes() };
	} catch (err) {
		getAppLogger()?.error("fileIconThemes", "Icon theme import failed", { error: String(err) });
		return { ok: false, imported: [], packs: await listImportedIconThemes().catch(() => []), errorCode: "write-failed" };
	}
}
