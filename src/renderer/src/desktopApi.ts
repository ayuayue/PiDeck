import type { PiDesktopApi } from "../../preload";
import { t } from "./i18n";
import { createBrowserApi } from "./browserApi";
import { createPreviewApi } from "./previewApi";

export const isLanWeb = typeof window !== "undefined" && !window.piDesktop && window.location.protocol.startsWith("http");
export const isElectronRuntime = typeof navigator !== "undefined" && navigator.userAgent.includes("Electron/");
export const missingElectronPreload = isElectronRuntime && typeof window !== "undefined" && !window.piDesktop;

function createUnavailableDesktopApi(): PiDesktopApi {
	const fail = () => {
		throw new Error(t("app.preloadMissing"));
	};
	return new Proxy(
		{},
		{
			get: fail,
			set: fail,
		},
	) as PiDesktopApi;
}

const hostDesktopApi = typeof window === "undefined" ? undefined : window.piDesktop;
export const desktopApi: PiDesktopApi = hostDesktopApi ?? (missingElectronPreload ? createUnavailableDesktopApi() : isLanWeb ? createBrowserApi() : createPreviewApi());
