import { ipcMain, type BrowserWindow } from "electron";
import { ipcChannels } from "../../shared/ipc";
import type { MobileAction } from "../../shared/types/mobilePairing";
import type { WebServiceManager } from "../web/WebServiceManager";

export function registerMobileHostIpc(getMainWindow: () => BrowserWindow | null, manager?: Partial<Pick<WebServiceManager, "manageMobile">>) {
	ipcMain.handle(ipcChannels.webMobilePairing, (event, input: MobileAction) => {
		const window = getMainWindow();
		if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !manager?.manageMobile) throw new Error("Mobile management unavailable");
		if (!input || !["status", "enable", "disable", "invite", "cancel", "revoke", "relay-save"].includes(input.action) || (input.action === "revoke" && typeof input.deviceId !== "string")) throw new Error("Invalid mobile action");
		if (input.action === "enable" && input.channel !== undefined && input.channel !== "cloudflare" && input.channel !== "cloudflareRelay" && input.channel !== "tailscale") throw new Error("Invalid mobile channel");
		if (input.action === "enable" && input.retryLocalProxy !== undefined && (typeof input.retryLocalProxy !== "boolean" || input.channel === "tailscale" || input.channel === "cloudflareRelay")) throw new Error("Invalid mobile proxy retry");
		if (input.action === "relay-save") {
			const relay = input.relay as Record<string, unknown> | undefined;
			if (!relay || typeof relay !== "object" || Array.isArray(relay) || typeof relay.origin !== "string" || typeof relay.port !== "number" || (relay.token !== undefined && typeof relay.token !== "string") || (relay.external !== undefined && typeof relay.external !== "boolean"))
				throw new Error("Invalid mobile relay config");
		}
		return manager.manageMobile(input);
	});
}
