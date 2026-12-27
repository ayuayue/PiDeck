/**
 * 文件图标主题导入包 IPC 通道子表（挂在 themes: 前缀下，preload 落在 customThemes 命名空间）。
 * 新增/改名必须同步：main/src/main/ipc/fileIconThemeIpc.ts 与 preload/src/preload/api/workspace.ts。
 */
export const fileIconThemeChannels = {
	listIconThemePacks: "themes:icon-packs-list",
	importIconThemePacks: "themes:icon-packs-import",
	removeIconThemePack: "themes:icon-packs-remove",
} as const;
