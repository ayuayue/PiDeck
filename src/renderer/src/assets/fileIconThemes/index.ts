/**
 * 内置文件图标主题（A Material 默认 / B Catppuccin 双风味 / C Symbols）离线资源入口。
 * JSON 由 scripts/build-builtin-icon-themes.mjs 从上游官方包编译并提交。
 * 非默认主题包（catppuccin / symbols）改为按需动态导入，避免随首屏 bundle 加载 ~2.15 MB。
 */
import materialRaw from "./material.json" with { type: "json" };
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

export const BUILTIN_ICON_THEME_BUNDLES: Partial<Record<BuiltinFileIconThemeId, BuiltinFileIconThemeBundle>> = {
	material: toBundle("material", materialRaw),
};

const pendingLoads = new Map<BuiltinFileIconThemeId, Promise<void>>();
const loadCallbacks = new Map<BuiltinFileIconThemeId, Set<() => void>>();

/** 按需动态加载非默认内置图标主题包（去重在途请求，加载完成后回调一次刷新订阅方）。 */
export function ensureBuiltinIconTheme(id: BuiltinFileIconThemeId, onLoaded?: () => void): Promise<void> {
	if (BUILTIN_ICON_THEME_BUNDLES[id]) return Promise.resolve();
	if (onLoaded) {
		let cbs = loadCallbacks.get(id);
		if (!cbs) {
			cbs = new Set();
			loadCallbacks.set(id, cbs);
		}
		cbs.add(onLoaded);
	}
	const existing = pendingLoads.get(id);
	if (existing) return existing;
	const loader = id === "catppuccin" ? import("./catppuccin.json") : id === "symbols" ? import("./symbols.json") : null;
	if (!loader) return Promise.resolve();
	const task = loader
		.then((mod) => {
			const raw = "default" in mod ? mod.default : mod;
			BUILTIN_ICON_THEME_BUNDLES[id] = toBundle(id, raw);
			const cbs = loadCallbacks.get(id);
			loadCallbacks.delete(id);
			if (cbs) for (const cb of cbs) cb();
		})
		.catch(() => {
			loadCallbacks.delete(id);
		})
		.finally(() => {
			pendingLoads.delete(id);
		});
	pendingLoads.set(id, task);
	return task;
}
