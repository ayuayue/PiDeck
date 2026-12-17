import { ipcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import type { PiPackageCatalogQuery } from "../../shared/types";
import { applyCatalogVerification, getPiPackageCatalog, type CatalogFetcher } from "../extensions/piPackageCatalog";
import type { StoreIpcDeps } from "./storeIpc";

type CatalogIpcDeps = Pick<StoreIpcDeps, "catalogSession" | "appLogger" | "mainCopy"> & { fetchImpl: CatalogFetcher };

export function registerPiCatalogIpc({ catalogSession, fetchImpl, appLogger, mainCopy }: CatalogIpcDeps): void {
	ipcMain.handle(ipcChannels.extensionsVerifyCatalog, async (event, query: PiPackageCatalogQuery) => {
		try {
			const result = await catalogSession.verify(event, query ?? {});
			if (!result) return false;
			applyCatalogVerification(query ?? {}, result);
			return true;
		} catch {
			void appLogger.warn("extension-store", "Could not open catalog verification window", {});
			return false;
		}
	});
	// 官网会话只用于 pi.dev；npm 沿用普通商店的网络实现。
	const catalogFetch: CatalogFetcher = (url, init) => (new URL(url).origin === "https://pi.dev" ? catalogSession.fetch(url, init) : fetchImpl(url, init));
	ipcMain.handle(ipcChannels.extensionsCatalog, async (_event, query: PiPackageCatalogQuery) => {
		try {
			return await getPiPackageCatalog({ page: query?.page, query: query?.query, type: query?.type, sort: query?.sort, refresh: query?.refresh, fetchImpl: catalogFetch });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			void appLogger.warn("extension-store", "Catalog fetch failed", {
				query: { page: query?.page, query: query?.query, type: query?.type, sort: query?.sort },
				error: message,
			});
			throw new Error(mainCopy("store.packageCatalogFailed"));
		}
	});
}
