import { ipcMain, type BrowserWindow } from "electron";
import { ipcChannels } from "../../shared/ipc";
import type { MobileAction } from "../../shared/types/mobilePairing";
import type { WebServiceManager } from "../web/WebServiceManager";

export function registerMobileHostIpc(getMainWindow: () => BrowserWindow | null, manager?: Partial<Pick<WebServiceManager, "manageMobile">>) {
	ipcMain.handle(ipcChannels.webMobilePairing, (event, input: MobileAction) => {
		const window = getMainWindow();
		if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !manager?.manageMobile) throw new Error("Mobile management unavailable");
		if (!input || !["status", "enable", "disable", "invite", "cancel", "revoke"].includes(input.action) || (input.action === "revoke" && typeof input.deviceId !== "string")) throw new Error("Invalid mobile action");
		return manager.manageMobile(input);
	});
}
