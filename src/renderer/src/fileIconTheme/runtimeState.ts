/**
 * 文件图标主题运行时状态（渲染层浏览器环境）：
 * - 当前生效主题/尺寸/明暗直接读 <html> 的 dataset（由 themeAppearance.applyAppearanceAttributes 统一写入，
 *   持久设置与设置弹窗草稿预览共用同一入口，因此草稿预览天然零接线生效）。
 * - 通过 MutationObserver 监听 dataset 变化 + 自定义注册表版本号，用 useSyncExternalStore 驱动 <FileTypeIcon> 刷新。
 * - 第三方导入包元数据按 value（custom:<key>）缓存在内存 Map；首次使用时懒加载一次。
 */
import { useEffect } from "react";
import { desktopApi } from "../desktopApi";
import { DEFAULT_FILE_ICON_SIZE, DEFAULT_FILE_ICON_THEME, normalizeFileIconSize, type ImportedFileIconThemeInfo } from "../../../shared/types/fileIconTheme";

const customPacks = new Map<string, ImportedFileIconThemeInfo>();
const listeners = new Set<() => void>();
let registryVersion = 0;
let observer: MutationObserver | null = null;
let loadPromise: Promise<void> | null = null;

function emit(): void {
	for (const l of listeners) l();
}

export function subscribeFileIconRuntime(cb: () => void): () => void {
	if (typeof document === "undefined") return () => undefined;
	listeners.add(cb);
	if (!observer && listeners.size === 1) {
		observer = new MutationObserver(() => emit());
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-file-icon-theme", "data-file-icon-size", "data-theme"],
		});
	}
	return () => {
		listeners.delete(cb);
		if (listeners.size === 0 && observer) {
			observer.disconnect();
			observer = null;
		}
	};
}

/** 返回原始类型字符串快照（引用稳定，满足 useSyncExternalStore 不得返回新对象的约束）。 */
export function getFileIconRuntimeToken(): string {
	if (typeof document === "undefined") return `${DEFAULT_FILE_ICON_THEME}|${DEFAULT_FILE_ICON_SIZE}|light|0`;
	const ds = document.documentElement.dataset;
	return `${ds.fileIconTheme || DEFAULT_FILE_ICON_THEME}|${ds.fileIconSize || DEFAULT_FILE_ICON_SIZE}|${ds.theme || "light"}|${registryVersion}`;
}

export function getServerFileIconToken(): string {
	return `${DEFAULT_FILE_ICON_THEME}|${DEFAULT_FILE_ICON_SIZE}|light|0`;
}

export function getActiveFileIconThemeSetting(): string {
	if (typeof document === "undefined") return DEFAULT_FILE_ICON_THEME;
	return document.documentElement.dataset.fileIconTheme || DEFAULT_FILE_ICON_THEME;
}

export function getActiveFileIconSize(): number {
	if (typeof document === "undefined") return DEFAULT_FILE_ICON_SIZE;
	return normalizeFileIconSize(Number(document.documentElement.dataset.fileIconSize));
}

export function isDarkAppearance(): boolean {
	if (typeof document === "undefined") return false;
	return document.documentElement.dataset.theme === "dark";
}

export function getCustomPackByValue(value: string): ImportedFileIconThemeInfo | undefined {
	return customPacks.get(value);
}

/** 递增版本号并通知所有 <FileTypeIcon> 重渲染（如内置主题包异步加载完成）。 */
export function bumpFileIconRuntime(): void {
	registryVersion++;
	emit();
}

/** 同步替换已导入主题注册表并通知组件刷新（设置页导入/删除后立即生效）。 */
export function registerCustomIconThemePacks(packs: ReadonlyArray<ImportedFileIconThemeInfo>): void {
	customPacks.clear();
	for (const p of packs) customPacks.set(p.value, p);
	bumpFileIconRuntime();
}

export function ensureCustomIconThemesLoaded(force = false): Promise<void> {
	if (loadPromise && !force) return loadPromise;
	loadPromise = Promise.resolve()
		.then(async () => {
			const api = desktopApi.customThemes;
			if (!api || typeof api.listIconThemePacks !== "function") return;
			const list = await api.listIconThemePacks();
			if (Array.isArray(list)) registerCustomIconThemePacks(list);
		})
		.catch(() => {
			// 预览壳 / Web 无桌面 IPC 时静默忽略，回退内置主题
		})
		.finally(() => {
			loadPromise = null;
		});
	return loadPromise;
}

/** 供 <FileTypeIcon> 首挂载时确保第三方列表已加载的 hook（无条件调用，符合 hooks 规则）。 */
export function useEnsureCustomIconThemes(): void {
	useEffect(() => {
		void ensureCustomIconThemesLoaded();
	}, []);
}
