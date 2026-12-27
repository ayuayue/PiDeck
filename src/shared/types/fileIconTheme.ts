/**
 * 文件图标主题设置与资源包契约（纯契约层，不 import 任何运行时模块）。
 *
 * 内置主题固定为 A/B/C 三套（Seti 已退役）；用户通过设置项 `fileIconTheme` 选择：
 * - 内置："material" | "catppuccin" | "symbols"
 * - 第三方导入包："custom:<packKey>"（packKey 只允许小写字母数字与连字符）
 * 图标大小通过 `fileIconSize` 档位控制（16 / 18 / 20 / 24，默认 20）。
 */

export const BUILTIN_FILE_ICON_THEME_IDS = ["material", "catppuccin", "symbols"] as const;
export type BuiltinFileIconThemeId = (typeof BUILTIN_FILE_ICON_THEME_IDS)[number];

export const DEFAULT_FILE_ICON_THEME: BuiltinFileIconThemeId = "material";
export const DEFAULT_FILE_ICON_SIZE = 20;
export const FILE_ICON_SIZE_OPTIONS = [16, 18, 20, 24] as const;

/** AppSettings 混入字段（设为可选以兼容既有测试夹具与旧 settings.json，运行时由 SettingsStore 归一为非空）。 */
export type FileIconThemeSettings = {
	/** 内置 id 或 `custom:<packKey>`；非法值在 SettingsStore load/update 时归一为 material。 */
	fileIconTheme?: string;
	/** 图标像素边长：16 / 18 / 20 / 24；非法值归一为 20。 */
	fileIconSize?: number;
};

const PACK_KEY_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function isPackKey(value: unknown): value is string {
	return typeof value === "string" && PACK_KEY_RE.test(value);
}

export function isBuiltinFileIconTheme(value: unknown): value is BuiltinFileIconThemeId {
	return typeof value === "string" && (BUILTIN_FILE_ICON_THEME_IDS as readonly string[]).includes(value);
}

export function customFileIconThemeValue(key: string): string {
	return `custom:${key}`;
}

export function normalizeFileIconTheme(value: unknown): string {
	if (isBuiltinFileIconTheme(value)) return value;
	if (typeof value === "string" && value.startsWith("custom:") && isPackKey(value.slice(7))) return value;
	return DEFAULT_FILE_ICON_THEME;
}

export function normalizeFileIconSize(value: unknown): number {
	return typeof value === "number" && (FILE_ICON_SIZE_OPTIONS as readonly number[]).includes(value) ? value : DEFAULT_FILE_ICON_SIZE;
}

/** 与 VS Code icon-theme.json 同构的纯映射结构；标量/映射值为 T（内置=SVG 池下标，导入包=defId 字符串）。 */
export type IconThemeLightAssociations<T> = {
	file?: T;
	folder?: T;
	folderExpanded?: T;
	rootFolder?: T;
	rootFolderExpanded?: T;
	fileNames?: Record<string, T>;
	fileExtensions?: Record<string, T>;
	languageIds?: Record<string, T>;
	folderNames?: Record<string, T>;
	folderNamesExpanded?: Record<string, T>;
	rootFolderNames?: Record<string, T>;
	rootFolderNamesExpanded?: Record<string, T>;
};

export type IconThemeManifest<T> = IconThemeLightAssociations<T> & {
	light?: IconThemeLightAssociations<T>;
};

export interface BuiltinFileIconThemeBundle {
	id: BuiltinFileIconThemeId;
	label: string;
	/** 主映射（material/symbols 内含 light 覆盖；catppuccin 此字段为浅底 Latte）。 */
	manifest: IconThemeManifest<number>;
	/** 暗色专用映射（仅 catppuccin Mocha 需要与 Latte 分离；其余复用 manifest）。 */
	darkManifest?: IconThemeManifest<number>;
	/** 去重后的 SVG 字符串池，manifest 内整数索引指向这里。 */
	icons: string[];
}

/** 导入的主题包条目（一个 .vsix 可能声明多个 iconThemes，每个条目独立可选）。 */
export interface ImportedFileIconThemeInfo {
	/** 目录主键（同时用于 URL host，严格小写字母数字连字符）。 */
	key: string;
	/** 写入设置的值："custom:<key>"。 */
	value: string;
	label: string;
	packLabel: string;
	version?: string;
	/** 资源根 URL：`pideck-icon-theme://<key>/`。 */
	baseUrl: string;
	manifest: IconThemeManifest<string>;
	/** defId → 包内相对安全路径（如 assets/a0.svg）。 */
	assets: Record<string, string>;
}

export type IconThemeImportErrorCode = "cancelled" | "invalid-source" | "invalid-zip" | "archive-too-large" | "package-too-large" | "no-icon-theme" | "no-usable-icons" | "write-failed";

export interface ImportFileIconThemesResult {
	ok: boolean;
	/** 本次导入成功的主题条目（多 iconThemes 的包会返回多条）。 */
	imported: ImportedFileIconThemeInfo[];
	/** 导入后当前全部已安装导入包列表（供 UI 直接刷新，无需二次 IPC）。 */
	packs: ImportedFileIconThemeInfo[];
	errorCode?: IconThemeImportErrorCode;
}
