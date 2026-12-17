import { BrowserWindow, session, type IpcMainInvokeEvent, type Session } from "electron";
import type { PiPackageCatalogQuery } from "../../shared/types";
import { buildDesktopProxyConfig } from "../settings/DesktopProxy";
import { catalogPageUrl } from "./piPackageCatalog";

type Verification = false | { destination: string; html?: string };

// 只取公开的目录卡片和分页信息，不读取验证表单、脚本、Cookie 或子框架。
const readCatalog = `(() => {
	const nodes = document.querySelectorAll('article[data-package-card="true"], .packages-count, .packages-empty, .packages-pagination');
	if (!nodes.length || nodes.length > 210) return null;
	let html = '';
	for (const node of nodes) {
		html += node.outerHTML;
		if (html.length > 2_000_000) return null;
	}
	return { url: location.href, html };
})()`;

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
	let pending: Promise<Verification> | undefined;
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

	async function open(parent: BrowserWindow, query: PiPackageCatalogQuery): Promise<Verification> {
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
		const result: Exclude<Verification, false> = { destination };
		const capture = async () => {
			try {
				if (win.webContents.getURL() !== destination) return;
				const snapshot = await win.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: readCatalog }]);
				if (snapshot?.url === destination && typeof snapshot.html === "string") result.html = snapshot.html;
			} catch {
				// 导航或关闭可能中断读取；未拿到目录时仍走会话重试。
			}
		};
		win.webContents.on("dom-ready", capture);
		win.webContents.on("did-finish-load", capture);
		// 验证后页面可能用 history.replaceState 恢复原查询地址。
		win.webContents.on("did-navigate-in-page", capture);
		return new Promise((resolve) => {
			win.once("closed", () => resolve(result));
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
		async verify(event: IpcMainInvokeEvent, query: PiPackageCatalogQuery): Promise<Verification> {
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
