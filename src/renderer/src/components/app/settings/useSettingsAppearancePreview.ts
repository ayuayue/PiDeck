import { useCallback, useEffect, type MutableRefObject } from "react";
import type { AppSettings } from "../../../../../shared/types";
import { applyAppearanceAttributes, type AppearanceSettings } from "../../../themeAppearance";
import { applyCustomThemeTokens, applyFontSizeAttributes, applyWallpaperTokens } from "../../../hooks/appearance/useAppAppearance";

type UseSettingsAppearancePreviewParams = {
	active: boolean;
	settingsTheme: AppSettings["theme"];
	draftSettings: AppSettings;
	draftRef: MutableRefObject<AppSettings>;
	baseSnapshotRef: MutableRefObject<AppSettings>;
	applyDraft: (next: AppSettings) => void;
	onBaselineBump: () => void;
};

/**
 * 设置页外观实时预览与快照回滚（明暗 / 配色 / 自定义主题 / 壁纸 / 字号）。
 *
 * 与 `useAppAppearance` 共用同一套 `applyAppearanceAttributes → applyCustomThemeTokens → applyWallpaperTokens`
 * 顺序，确保预览期亮暗切换时壁纸基色与遮罩同步刷新，不会出现文字已翻色而壁纸底色停留在旧主题的反色不可读。
 */
export function useSettingsAppearancePreview(params: UseSettingsAppearancePreviewParams) {
	const { active, settingsTheme, draftSettings, draftRef, baseSnapshotRef, applyDraft, onBaselineBump } = params;

	// 设置页以 Tab 形式保持挂载：用户切回会话并点底栏明暗切换按钮时，
	// 若草稿尚未手工改过 theme，同步推进基准与草稿，避免切回设置页时被旧草稿盖回原主题。
	useEffect(() => {
		if (settingsTheme === baseSnapshotRef.current.theme) return;
		const themeWasClean = draftRef.current.theme === baseSnapshotRef.current.theme;
		baseSnapshotRef.current = { ...baseSnapshotRef.current, theme: settingsTheme };
		if (themeWasClean) {
			applyDraft({ ...draftRef.current, theme: settingsTheme });
		}
		onBaselineBump();
	}, [settingsTheme, applyDraft, baseSnapshotRef, draftRef, onBaselineBump]);

	// 外观实时预览：仅在设置页激活时写入，避免后台保挂载 Tab 覆盖主工作台（如底栏快捷切换明暗）。
	useEffect(() => {
		if (!active) return;
		const media = window.matchMedia?.("(prefers-color-scheme: dark)");
		const root = document.documentElement;
		applyAppearanceAttributes(root, draftSettings as AppearanceSettings, Boolean(media?.matches));
		const isDark = root.dataset.theme === "dark";
		applyCustomThemeTokens(root, draftSettings, isDark);
		applyWallpaperTokens(root, draftSettings, isDark);
	}, [
		active,
		draftSettings.theme,
		draftSettings.themeScheduleLightStart,
		draftSettings.themeScheduleDarkStart,
		draftSettings.themeStyle,
		draftSettings.themePalette,
		draftSettings.accent,
		draftSettings.customTheme,
		draftSettings.customThemeOverrides,
		draftSettings.backgroundImage,
		draftSettings.backgroundImageOpacity,
		draftSettings.weWorkshopDir,
		draftSettings.weWallpaperId,
		draftSettings.fileIconTheme,
		draftSettings.fileIconSize,
	]);

	// 字号档位实时预览：草稿变化立即写入 <html> dataset（含 Tab 栏字号）。
	useEffect(() => {
		applyFontSizeAttributes(document.documentElement, draftSettings);
	}, [draftSettings.fontSize, draftSettings.uiFontSize, draftSettings.tabBarFontSize, draftSettings.chatFontSize, draftSettings.inputFontSize]);

	/** 把 <html> 的 data-* 外观属性、字号与壁纸 token 还原为打开设置页时的快照。 */
	const restoreAppearanceFromSnapshot = useCallback(() => {
		const media = window.matchMedia?.("(prefers-color-scheme: dark)");
		const root = document.documentElement;
		applyAppearanceAttributes(root, baseSnapshotRef.current as AppearanceSettings, Boolean(media?.matches));
		applyFontSizeAttributes(root, baseSnapshotRef.current);
		const isDark = root.dataset.theme === "dark";
		applyCustomThemeTokens(root, baseSnapshotRef.current, isDark);
		applyWallpaperTokens(root, baseSnapshotRef.current, isDark);
	}, [baseSnapshotRef]);

	return { restoreAppearanceFromSnapshot };
}
