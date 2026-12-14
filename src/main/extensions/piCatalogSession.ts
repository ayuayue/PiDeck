import { BrowserWindow, session, type IpcMainInvokeEvent, type Session } from "electron";
import { buildDesktopProxyConfig } from "../settings/DesktopProxy";

import type { PiPackageCatalogQuery } from "../../shared/types";
import { catalogPageUrl } from "./piPackageCatalog";

function guardNavigation(event: { url: string; isMainFrame: boolean; preventDefault(): void }) {
	try {
		const url = new URL(event.url);
		if (url.protocol === "https:" && !url.username && !url.password) {
			if (url.origin === "https://pi.dev") return;
			if (!event.isMainFrame && url.origin === "https://challenges.cloudflare.com") return;
		}
	} catch {
		// Malformed destinations are denied too.
	}
	event.preventDefault();
}

/** Only Chromium manages the site's cookies. No preload, cookie export or renderer-provided destination. */
export function createPiCatalogSession(settings: () => Parameters<typeof buildDesktopProxyConfig>[0], mainWindow: () => BrowserWindow | null) {
	let partition: Session | undefined;
	let pending: Promise<boolean> | undefined;
	let dialog: BrowserWindow | undefined;

	async function getSession() {
		if (!partition) {
			partition = session.fromPartition("persist:pideck-pi-catalog");
			partition.setPermissionCheckHandler(() => false);
			partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
			partition.on("will-download", (event) => event.preventDefault());
		}
		await partition.setProxy(buildDesktopProxyConfig(settings()));
		return partition;
	}

	async function open(parent: BrowserWindow, query: PiPackageCatalogQuery): Promise<boolean> {
		const destination = catalogPageUrl(query);
		const isolated = await getSession();
		if (parent.isDestroyed() || parent !== mainWindow()) return false;
		const win = new BrowserWindow({
			parent,
			modal: true,
			width: 840,
			height: 680,
			autoHideMenuBar: true,
			webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false },
		});
		dialog = win;
		win.webContents.on("will-frame-navigate", guardNavigation);
		win.webContents.on("will-redirect", guardNavigation);
		win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		return new Promise((resolve) => {
			// Closing means retry, not verification success. Only the next catalog response can establish that.
			win.once("closed", () => resolve(true));
			void win.loadURL(destination).catch((error: unknown) => {
				if (win.isDestroyed() || (error instanceof Error && error.message.includes("ERR_ABORTED"))) return;
				resolve(false);
				win.destroy();
			});
		});
	}

	return {
		async fetch(url: string, init: RequestInit) {
			const target = new URL(url);
			if (target.origin !== "https://pi.dev" || target.pathname !== "/packages") throw new Error("Invalid catalog URL");
			const isolated = await getSession();
			return isolated.fetch(url, { ...init, credentials: "include", redirect: "error", cache: "no-store" });
		},
		async verify(event: IpcMainInvokeEvent, query: PiPackageCatalogQuery): Promise<boolean> {
			const parent = mainWindow();
			if (!parent || parent.isDestroyed() || event.sender !== parent.webContents || event.senderFrame !== event.sender.mainFrame) return false;
			if (pending) {
				if (dialog && !dialog.isDestroyed()) dialog.focus();
				return pending;
			}
			pending = open(parent, query).finally(() => {
				dialog = undefined;
				pending = undefined;
			});
			return pending;
		},
	};
}
