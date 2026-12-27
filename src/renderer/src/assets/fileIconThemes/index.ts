/**
 * 内置文件图标主题（A Material 默认 / B Catppuccin 双风味 / C Symbols）离线资源入口。
 * JSON 由 scripts/build-builtin-icon-themes.mjs 从上游官方包编译并提交；LICENSE 原文一并打包。
 */
import materialRaw from "./material.json" with { type: "json" };
import catppuccinRaw from "./catppuccin.json" with { type: "json" };
import symbolsRaw from "./symbols.json" with { type: "json" };
import materialLicense from "./material.LICENSE.txt?raw";
import catppuccinLicense from "./catppuccin.LICENSE.txt?raw";
import symbolsLicense from "./symbols.LICENSE.txt?raw";
import type { BuiltinFileIconThemeId, BuiltinFileIconThemeBundle, IconThemeLightAssociations, IconThemeManifest } from "../../../../shared/types/fileIconTheme";

const SCALAR_FIELDS = ["file", "folder", "folderExpanded", "rootFolder", "rootFolderExpanded"] as const;
const MAP_FIELDS = ["fileNames", "fileExtensions", "languageIds", "folderNames", "folderNamesExpanded", "rootFolderNames", "rootFolderNamesExpanded"] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseLightLevel(raw: Record<string, unknown>, maxIndex: number): IconThemeLightAssociations<number> {
	const out: IconThemeLightAssociations<number> = {};
	const rec = raw;
	for (const field of SCALAR_FIELDS) {
		const v = rec[field];
		if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < maxIndex) {
			Object.assign(out, { [field]: v });
		}
	}
	for (const field of MAP_FIELDS) {
		const m = rec[field];
		if (!isRecord(m)) continue;
		const clean: Record<string, number> = {};
		for (const [k, v] of Object.entries(m)) {
			if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < maxIndex) clean[k] = v;
		}
		if (Object.keys(clean).length) Object.assign(out, { [field]: clean });
	}
	return out;
}

function parseManifest(raw: unknown, maxIndex: number): IconThemeManifest<number> {
	if (!isRecord(raw)) return {};
	const manifest: IconThemeManifest<number> = parseLightLevel(raw, maxIndex);
	if (isRecord(raw.light)) {
		const light = parseLightLevel(raw.light, maxIndex);
		if (Object.keys(light).length) manifest.light = light;
	}
	return manifest;
}

function toBundle(id: BuiltinFileIconThemeId, raw: unknown): BuiltinFileIconThemeBundle {
	if (!isRecord(raw) || !Array.isArray(raw.icons)) throw new Error(`Invalid builtin icon bundle: ${id}`);
	const icons: string[] = [];
	for (const item of raw.icons) {
		if (typeof item !== "string") throw new Error(`Invalid SVG pool item in ${id}`);
		icons.push(item);
	}
	const max = icons.length;
	const bundle: BuiltinFileIconThemeBundle = {
		id,
		label: typeof raw.label === "string" ? raw.label : id,
		manifest: parseManifest(raw.manifest, max),
		icons,
	};
	if (isRecord(raw.darkManifest)) bundle.darkManifest = parseManifest(raw.darkManifest, max);
	return bundle;
}

export const BUILTIN_ICON_THEME_BUNDLES: Record<BuiltinFileIconThemeId, BuiltinFileIconThemeBundle> = {
	material: toBundle("material", materialRaw),
	catppuccin: toBundle("catppuccin", catppuccinRaw),
	symbols: toBundle("symbols", symbolsRaw),
};

/** 随包分发的上游许可证原文（MIT 合规），设置页「查看许可」弹窗展示。 */
export const BUILTIN_ICON_THEME_LICENSES: Array<{ id: BuiltinFileIconThemeId; label: string; text: string }> = [
	{ id: "material", label: "Material Icon Theme", text: materialLicense },
	{ id: "catppuccin", label: "Catppuccin Icons", text: catppuccinLicense },
	{ id: "symbols", label: "Symbols", text: symbolsLicense },
];
