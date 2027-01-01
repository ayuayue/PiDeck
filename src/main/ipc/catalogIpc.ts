import { ipcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { openSystemPath } from "../fs/openPath";
import type { PiAiCatalogUpdater } from "../pi/PiAiCatalogUpdater";

/** 目录状态变更通知：kind 区分「更新」与「还原」，供装配层决定是否顺手自动重试。 */
export type CatalogIpcHooks = {
	onCatalogChanged?: (kind: "update" | "restore") => void;
};

/**
 * 忽略旧渲染层传来的分支（包括 main），统一由主进程选择 Electron 维护分支。
 *
 * hooks.onCatalogChanged：手动更新/还原成功后通知更新服务用同一条链路重取结论。
 * 目录提示与侧栏红点都来自主进程的更新快照，手动路径不回写就会「更新了状态不变」。
 */
export function registerCatalogIpc(updater: PiAiCatalogUpdater, hooks: CatalogIpcHooks = {}): void {
	ipcMain.handle(ipcChannels.catalogUpdateStatus, () => updater.getStatus());
	ipcMain.handle(ipcChannels.catalogUpdateCheck, () => updater.checkRemote());
	ipcMain.handle(ipcChannels.catalogUpdateFromGithub, async () => {
		const result = await updater.update();
		// 失败也刷新：本轮结论已经变了（例如「远端不高于本地」），提示不该停在旧结论上。
		hooks.onCatalogChanged?.("update");
		return result;
	});
	ipcMain.handle(ipcChannels.catalogUpdateRestore, () => {
		const result = updater.restoreBuiltin();
		hooks.onCatalogChanged?.("restore");
		return result;
	});
	ipcMain.handle(ipcChannels.catalogUpdateRestorePrevious, () => {
		const result = updater.restorePrevious();
		hooks.onCatalogChanged?.("restore");
		return result;
	});
	// 打开当前生效目录文件（覆盖层或内置）：路径由主进程解析，渲染层只发意图，不传路径。
	ipcMain.handle(ipcChannels.catalogOpenFile, async () => {
		const catalogPath = updater.resolveEffectiveCatalogPath();
		if (!catalogPath) throw new Error("catalog artifact not found");
		const error = await openSystemPath(catalogPath);
		// Electron 通过返回字符串报告打开失败；显式抛出后前端才能提示路径不存在或系统无法打开。
		if (error) throw new Error(error);
	});
}
