import { dialog, ipcMain, type BrowserWindow } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { mobilePairingIpc } from "../../shared/mobilePairingIpc";
import type { MobileAction, MobileApkAction } from "../../shared/types/mobilePairing";
import type { WebServiceManager } from "../web/WebServiceManager";
import { getMobileApkOffer } from "../web/mobileApkOffer";
import { answerMobilePairingApproval, currentMobilePairingApproval, installMobilePairingApprovalWindow } from "../web/mobilePairingApproval";

export function registerMobileHostIpc(getMainWindow: () => BrowserWindow | null, manager?: Partial<Pick<WebServiceManager, "manageMobile">>) {
	installMobilePairingApprovalWindow(getMainWindow);
	ipcMain.handle(ipcChannels.webMobilePairing, (event, input: MobileAction) => {
		const window = getMainWindow();
		if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !manager?.manageMobile) throw new Error("Mobile management unavailable");
		if (!input || !["status", "enable", "disable", "invite", "cancel", "revoke", "rename", "relay-save"].includes(input.action)) throw new Error("Invalid mobile action");
		if ((input.action === "revoke" || input.action === "rename") && typeof input.deviceId !== "string") throw new Error("Invalid mobile action");
		if (input.action === "rename" && typeof input.deviceName !== "string") throw new Error("Invalid mobile action");
		if (input.action === "enable" && input.channel !== undefined && input.channel !== "cloudflare" && input.channel !== "cloudflareRelay" && input.channel !== "publicRelay" && input.channel !== "tailscale") throw new Error("Invalid mobile channel");
		if (input.action === "enable" && input.retryLocalProxy !== undefined && (typeof input.retryLocalProxy !== "boolean" || input.channel === "tailscale" || input.channel === "cloudflareRelay" || input.channel === "publicRelay")) throw new Error("Invalid mobile proxy retry");
		if (input.action === "relay-save") {
			const relay = input.relay as Record<string, unknown> | undefined;
			if (!relay || typeof relay !== "object" || Array.isArray(relay) || typeof relay.origin !== "string" || typeof relay.port !== "number" || (relay.token !== undefined && typeof relay.token !== "string") || (relay.external !== undefined && typeof relay.external !== "boolean"))
				throw new Error("Invalid mobile relay config");
		}
		return manager.manageMobile(input);
	});
	ipcMain.handle(ipcChannels.webMobileApk, async (event, input: MobileApkAction) => {
		const window = getMainWindow();
		if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error("Mobile install package unavailable");
		if (!input || (input.action !== "status" && input.action !== "prepare" && input.action !== "save" && input.action !== "catalog")) throw new Error("Invalid mobile apk action");
		const offer = getMobileApkOffer();
		if (!offer) throw new Error("Mobile install package unavailable");
		if (input.action === "status") return offer.status();
		if (input.action === "catalog") return offer.catalog();
		if (input.action === "prepare") return offer.prepare();
		const info = await offer.prepare();
		const { canceled, filePath } = await dialog.showSaveDialog(window, {
			defaultPath: `PiDeck-Mobile-${info.version ?? "latest"}.apk`,
			filters: [{ name: "Android Package", extensions: ["apk"] }],
		});
		if (canceled || !filePath) return { ...info, canceled: true };
		await offer.copyTo(filePath);
		return { ...info, canceled: false, savedPath: filePath };
	});
	ipcMain.handle(mobilePairingIpc.pending, (event) => {
		const window = getMainWindow();
		if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return null;
		return currentMobilePairingApproval();
	});
	ipcMain.handle(mobilePairingIpc.answer, (event, requestId: unknown, choice: unknown) => {
		const window = getMainWindow();
		if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return false;
		if (typeof requestId !== "string" || (choice !== "allow" && choice !== "deny")) return false;
		return answerMobilePairingApproval(requestId, choice);
	});
}
