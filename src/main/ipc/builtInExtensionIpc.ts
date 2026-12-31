import { ipcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { openSystemPath } from "../fs/openPath";
import type { BuiltInExtensionsUpdater } from "../extensions/builtInExtensionsUpdater";

/**
 * 内置扩展热更新 IPC（扩展设置页的「内置扩展」更新入口）。
 *
 * 与模型目录更新（catalogIpc）同构：状态/检测/更新/还原/恢复上一版 + 打开目录。
 * 检测与更新都走 AtomGit OpenAPI（默认）或 GitHub raw（用户切源后），
 * 磁盘落点是 `<userData>/builtin-extensions` 覆盖层——打包态 resources 不可写。
 *
 * 忽略旧渲染层传来的分支（包括 main），统一由主进程选择 Electron 维护分支。
 */
export function registerBuiltInExtensionIpc(updater: BuiltInExtensionsUpdater): void {
	ipcMain.handle(ipcChannels.extensionsBuiltInUpdateStatus, () => updater.getStatus());
	ipcMain.handle(ipcChannels.extensionsBuiltInUpdateCheck, () => updater.checkRemote());
	ipcMain.handle(ipcChannels.extensionsBuiltInUpdateApply, () => updater.update());
	ipcMain.handle(ipcChannels.extensionsBuiltInUpdateRestore, () => updater.restoreBuiltin());
	ipcMain.handle(ipcChannels.extensionsBuiltInUpdateRestorePrevious, () => updater.restorePrevious());
	// 打开当前生效的扩展目录（覆盖层优先，否则内置）：路径由主进程解析，渲染层不传路径。
	ipcMain.handle(ipcChannels.extensionsBuiltInOpenDir, async () => {
		const error = await openSystemPath(updater.resolveEffectiveExtensionsDir());
		// Electron 用返回字符串报告打开失败；显式抛出后前端才能提示路径不存在或系统无法打开。
		if (error) throw new Error(error);
	});
}
