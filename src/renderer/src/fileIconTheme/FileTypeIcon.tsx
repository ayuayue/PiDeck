/**
 * 统一文件/文件夹图标组件（替代退役的 Seti 图标）：
 * - 内置 A Material / B Catppuccin（Latte/Mocha 随明暗自动）/ C Symbols，多色 SVG 转 data URI 后用 <img> 渲染，
 *   不进入 DOM HTML 解析、不强刷 fill-current、不产生 clipPath id 冲突；
 * - 第三方导入包通过本地 pideck-icon-theme:// 协议供 <img> 加载；
 * - 尺寸跟随设置的 fileIconSize（外部显式传 size 时以 size 为准，如紧凑 chip 场景）。
 */
import { useState, useSyncExternalStore } from "react";
import { lookupFileIcon, lookupFolderIcon } from "../../../shared/fileIconThemeManifest";
import { DEFAULT_FILE_ICON_THEME, isBuiltinFileIconTheme, type BuiltinFileIconThemeId } from "../../../shared/types/fileIconTheme";
import { cn } from "../lib/utils";
import { BUILTIN_ICON_THEME_BUNDLES, ensureBuiltinIconTheme } from "../assets/fileIconThemes";
import { bumpFileIconRuntime, getActiveFileIconSize, getActiveFileIconThemeSetting, getCustomPackByValue, getFileIconRuntimeToken, getServerFileIconToken, isDarkAppearance, subscribeFileIconRuntime, useEnsureCustomIconThemes } from "./runtimeState";

// SVG 字符串 → data URI 的轻量缓存（只缓存实际显示过的图标；超过上限整体清理防膨胀）
const uriCache = new Map<string, string>();
function svgToDataUri(svg: string): string {
	let uri = uriCache.get(svg);
	if (!uri) {
		if (uriCache.size > 4096) uriCache.clear();
		uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
		uriCache.set(svg, uri);
	}
	return uri;
}

const fallbackCache = new Map<string, string>();

function builtinSvgUrl(bundleId: BuiltinFileIconThemeId, fileName: string, isDir: boolean, isExpanded: boolean, isDark: boolean): string | null {
	const bundle = BUILTIN_ICON_THEME_BUNDLES[bundleId];
	if (!bundle) {
		void ensureBuiltinIconTheme?.(bundleId, bumpFileIconRuntime);
		return null;
	}
	const manifest = isDark && bundle.darkManifest ? bundle.darkManifest : bundle.manifest;
	const r = isDir ? lookupFolderIcon(manifest, fileName, isExpanded, false, isDark) : lookupFileIcon(manifest, fileName, isDark);
	if (typeof r.id !== "number") return null;
	const svg = bundle.icons[r.id];
	return typeof svg === "string" ? svgToDataUri(svg) : null;
}

function getFallbackSrc(isDir: boolean, isExpanded: boolean, isDark: boolean): string {
	const key = `${isDark ? "d" : "l"}:${isDir ? "dir" : "file"}:${isDir && isExpanded ? "open" : "closed"}`;
	const cached = fallbackCache.get(key);
	if (cached) return cached;
	const bundle = BUILTIN_ICON_THEME_BUNDLES[DEFAULT_FILE_ICON_THEME];
	if (!bundle) return "";
	const manifest = bundle.manifest;
	const r = isDir ? lookupFolderIcon(manifest, "fallback", isExpanded, false, isDark) : lookupFileIcon(manifest, "fallback.zzzunknown", false);
	const svg = typeof r.id === "number" ? bundle.icons[r.id] : undefined;
	const src = svg ? svgToDataUri(svg) : "";
	fallbackCache.set(key, src);
	return src;
}

function resolveIconSrc(input: { themeValue: string; name: string; isDir: boolean; isExpanded: boolean; isDark: boolean }): string {
	const { themeValue, name, isDir, isExpanded, isDark } = input;
	if (!isBuiltinFileIconTheme(themeValue)) {
		const pack = getCustomPackByValue(themeValue);
		if (pack) {
			const r = isDir ? lookupFolderIcon(pack.manifest, name, isExpanded, false, isDark) : lookupFileIcon(pack.manifest, name, isDark);
			if (r.id !== null) {
				const rel = pack.assets[r.id];
				if (rel) return pack.baseUrl + rel;
			}
		}
	}
	const builtinId: BuiltinFileIconThemeId = isBuiltinFileIconTheme(themeValue) ? themeValue : DEFAULT_FILE_ICON_THEME;
	return builtinSvgUrl(builtinId, name, isDir, isExpanded, isDark) || getFallbackSrc(isDir, isExpanded, isDark);
}

export interface FileTypeIconProps {
	name: string;
	isDirectory?: boolean;
	isExpanded?: boolean;
	/** 显式像素尺寸；缺省跟随设置的 fileIconSize。 */
	size?: number;
	className?: string;
}

export function FileTypeIcon({ name, isDirectory = false, isExpanded = false, size, className }: FileTypeIconProps) {
	useSyncExternalStore(subscribeFileIconRuntime, getFileIconRuntimeToken, getServerFileIconToken);
	useEnsureCustomIconThemes();

	const isDark = isDarkAppearance();
	const sizePx = size ?? getActiveFileIconSize();
	const themeValue = getActiveFileIconThemeSetting();
	const src = resolveIconSrc({ themeValue, name, isDir: isDirectory, isExpanded, isDark });
	const fallbackSrc = getFallbackSrc(isDirectory, isExpanded, isDark);
	// 第三方 SVG 若异常加载失败（例如刚删除包），自动换内置默认兜底图标
	const [failedSrc, setFailedSrc] = useState<string | null>(null);
	const effectiveSrc = failedSrc === src ? fallbackSrc : src;

	return (
		<span aria-hidden="true" className={cn("file-type-icon inline-flex shrink-0 items-center justify-center", className)} style={{ width: sizePx, height: sizePx, maxWidth: "100%", maxHeight: "100%" }}>
			<img src={effectiveSrc} alt="" draggable={false} width={sizePx} height={sizePx} className="block select-none object-contain" style={{ width: sizePx, height: sizePx, maxWidth: "100%", maxHeight: "100%" }} onError={() => setFailedSrc(src)} />
		</span>
	);
}
