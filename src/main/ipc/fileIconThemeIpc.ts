/**
 * 文件图标主题导入包 IPC（themes: 域下的图标包子集，handler 注册进 registerThemesIpc 调用链）。
 * 入参一律在主进程校验；list/remove 返回最新全量导入包列表便于 UI 一次刷新。
 */
import { ipcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { importIconThemePacks, listImportedIconThemes, removeImportedIconTheme } from "../fileIconThemes/FileIconThemeStore";
import { registerFileIconThemeProtocol } from "../fileIconThemes/fileIconThemeProtocol";

export function registerFileIconThemeIpc(): void {
	registerFileIconThemeProtocol();
	ipcMain.handle(ipcChannels.listIconThemePacks, () => listImportedIconThemes());
	ipcMain.handle(ipcChannels.importIconThemePacks, (_event, kind: unknown) => importIconThemePacks(kind === "directory" ? "directory" : "archive"));
	ipcMain.handle(ipcChannels.removeIconThemePack, async (_event, key: unknown) => {
		if (typeof key === "string") await removeImportedIconTheme(key);
		return listImportedIconThemes();
	});
}
