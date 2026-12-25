import type { BrowserWindow } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { SessionAutoArchiver, type SessionAutoArchiveAction } from "../sessions/SessionAutoArchiver";
import type { SessionCatalog } from "../sessions/SessionCatalog";
import type { SessionRuntimeCoordinator, SessionRuntimeLogger } from "../sessions/SessionRuntimeCoordinator";
import type { SettingsStore } from "../settings/SettingsStore";

export interface SessionAutoArchiveStartupDeps {
	sessionCatalog: Pick<SessionCatalog, "listEntries" | "getLocalFilePath">;
	sessionRuntimeCoordinator: Pick<SessionRuntimeCoordinator, "getFocusedSession" | "hasBoundRuntime" | "isActivating" | "listPendingUiRequests">;
	settingsStore: Pick<SettingsStore, "get">;
	windowVisibleSessions: { isVisible(sessionId: string): boolean };
	archiveSession: SessionAutoArchiveAction;
	getMainWindow: () => BrowserWindow | null;
	appLogger: SessionRuntimeLogger;
}

/** 装配并启动低频会话自动归档器，返回 quitCleanup 可直接等待的 stop 函数。 */
export function startSessionAutoArchiver(deps: SessionAutoArchiveStartupDeps): () => Promise<void> {
	const archiver = new SessionAutoArchiver({
		catalog: deps.sessionCatalog,
		runtime: {
			getFocusedSession: () => deps.sessionRuntimeCoordinator.getFocusedSession(),
			hasLiveRuntime: (sessionId) => deps.sessionRuntimeCoordinator.hasBoundRuntime(sessionId),
			isActivating: (sessionId) => deps.sessionRuntimeCoordinator.isActivating(sessionId),
		},
		getSettings: () => deps.settingsStore.get(),
		archiveSession: deps.archiveSession,
		isSessionVisible: (sessionId) => deps.windowVisibleSessions.isVisible(sessionId),
		hasPendingUiRequest: (sessionId) => deps.sessionRuntimeCoordinator.listPendingUiRequests(sessionId).length > 0,
		logger: deps.appLogger,
		onArchived: (projectIds) => {
			const mainWindow = deps.getMainWindow();
			if (!mainWindow || mainWindow.isDestroyed()) return;
			for (const projectId of projectIds) {
				mainWindow.webContents.send(ipcChannels.sessionsCatalogRefreshed, { projectId });
			}
		},
	});
	archiver.start();
	return () => archiver.stop();
}
