import { useEffect, useState } from "react";
import type { WebNetworkAddress, WebServiceStatusInfo } from "../../../../../shared/types";
import type { MobileApkInfo, MobileInstallCatalog } from "../../../../../shared/types/mobilePairing";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { openInSystemBrowser } from "../../../utils/openExternal";
import { Button } from "../../ui-shadcn/button";
import { mobileApkDownloadUrl } from "./mobileApkUrl";
import { useQrDataUrl } from "./useQrDataUrl";

type InstallPlatform = "android" | "ios";

/**
 * 安装手机端。打开本页只读本机缓存，不联网、不下载。
 * Android 安装包和 iOS 商店链接都要用户点了才去读官方清单。
 */
export function MobileApkInstall({ remoteBaseUrl }: { remoteBaseUrl?: string }) {
	const [platform, setPlatform] = useState<InstallPlatform>("android");
	const [info, setInfo] = useState<MobileApkInfo>();
	const [catalog, setCatalog] = useState<MobileInstallCatalog>();
	const [catalogChecked, setCatalogChecked] = useState(false);
	const [busy, setBusy] = useState<"save" | "prepare" | "catalog">();
	const [failed, setFailed] = useState<"android" | "ios" | null>(null);
	const [savedPath, setSavedPath] = useState("");
	const [web, setWeb] = useState<WebServiceStatusInfo | null>(null);
	const [addresses, setAddresses] = useState<WebNetworkAddress[]>([]);

	useEffect(() => {
		let active = true;
		void desktopApi.settings
			.mobileApk({ action: "status" })
			.then((next) => {
				if (active) setInfo(next);
			})
			.catch(() => {
				if (active) setFailed("android");
			});
		void desktopApi.settings
			.webServiceStatus()
			.then((next) => {
				if (active) setWeb(next);
			})
			.catch(() => undefined);
		const loadAddresses = desktopApi.app.networkAddresses;
		if (typeof loadAddresses === "function") {
			void loadAddresses()
				.then((next) => {
					if (active) setAddresses(next);
				})
				.catch(() => undefined);
		}
		return () => {
			active = false;
		};
	}, []);

	useEffect(() => {
		if (!info?.ready || remoteBaseUrl) return;
		let active = true;
		void desktopApi.settings
			.webServiceStatus()
			.then((next) => {
				if (active) setWeb(next);
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, [info?.ready, remoteBaseUrl]);

	const url = info?.ready ? (mobileApkDownloadUrl({ remoteBaseUrl, web, addresses }) ?? "") : "";
	const qr = useQrDataUrl(url);
	const ios = catalog?.ios;
	const iosQr = useQrDataUrl(ios?.url ?? "");

	async function run(action: "prepare" | "save") {
		setBusy(action);
		setFailed(null);
		try {
			const next = await desktopApi.settings.mobileApk({ action });
			setInfo(next);
			if (next.savedPath) setSavedPath(next.savedPath);
		} catch {
			setFailed("android");
		} finally {
			setBusy(undefined);
		}
	}

	async function lookupCatalog(target: InstallPlatform) {
		setBusy("catalog");
		setFailed(null);
		try {
			const next = await desktopApi.settings.mobileApk({ action: "catalog" });
			setCatalog(next.catalog ?? {});
			setCatalogChecked(true);
			if (next.ready) setInfo((current) => ({ ...current, ready: true, version: next.version ?? current?.version }));
		} catch {
			setFailed(target);
		} finally {
			setBusy(undefined);
		}
	}

	return (
		<div className="grid gap-3 rounded-md border border-border-subtle p-3">
			<div className="grid gap-1">
				<h3 className="text-sm font-semibold">{t("settings.mobile.apkTitle")}</h3>
				<p className="text-caption text-text-secondary">{t("settings.mobile.apkHint")}</p>
			</div>
			<div className="flex gap-2" role="tablist" aria-label={t("settings.mobile.apkTitle")}>
				{(["android", "ios"] as const).map((item) => (
					<Button key={item} size="sm" variant={platform === item ? "default" : "outline"} role="tab" aria-selected={platform === item} onClick={() => setPlatform(item)}>
						{t(item === "android" ? "settings.mobile.apkAndroid" : "settings.mobile.apkIos")}
					</Button>
				))}
			</div>
			{platform === "android" ? (
				<>
					{info?.ready && info.version ? <p className="text-caption text-text-secondary">{t("settings.mobile.apkReady", { version: info.version })}</p> : null}
					{catalogChecked && catalog?.android && !info?.ready ? <p className="text-caption text-text-secondary">{t("settings.mobile.apkCatalogVersion", { version: catalog.android.version })}</p> : null}
					{catalogChecked && !catalog?.android && !info?.ready ? <p className="text-caption text-text-secondary">{t("settings.mobile.apkCatalogMissing")}</p> : null}
					<div className="flex flex-wrap gap-2">
						<Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void lookupCatalog("android")}>
							{busy === "catalog" ? t("settings.mobile.apkChecking") : t("settings.mobile.apkCheck")}
						</Button>
						<Button size="sm" disabled={Boolean(busy)} onClick={() => void run("prepare")}>
							{busy === "prepare" ? t("settings.mobile.apkPreparing") : t("settings.mobile.apkPrepare")}
						</Button>
						<Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void run("save")}>
							{busy === "save" ? t("settings.mobile.apkPreparing") : t("settings.mobile.apkDownload")}
						</Button>
					</div>
					{failed === "android" ? (
						<p role="alert" className="text-caption text-warning">
							{t("settings.mobile.apkFailed")}
						</p>
					) : null}
					{savedPath ? <p className="truncate text-caption text-text-secondary">{t("settings.mobile.apkSaved", { path: savedPath })}</p> : null}
					{info?.ready && url && qr ? (
						<div className="flex flex-col items-center gap-2">
							<img className="rounded-md bg-white p-3" src={qr} width={192} height={192} alt={t("settings.mobile.apkScan")} />
							<p className="text-caption text-text-secondary">{t("settings.mobile.apkScan")}</p>
						</div>
					) : null}
					{info?.ready && !url ? <p className="text-caption text-text-tertiary">{t("settings.mobile.apkNeedWeb")}</p> : null}
				</>
			) : (
				<>
					<p className="text-caption text-text-secondary">{t("settings.mobile.apkIosHint")}</p>
					<div>
						<Button size="sm" disabled={Boolean(busy)} onClick={() => void lookupCatalog("ios")}>
							{busy === "catalog" ? t("settings.mobile.apkChecking") : t("settings.mobile.apkIosLookup")}
						</Button>
					</div>
					{failed === "ios" ? (
						<p role="alert" className="text-caption text-warning">
							{t("settings.mobile.apkIosFailed")}
						</p>
					) : null}
					{catalogChecked && ios ? (
						<div className="grid justify-items-center gap-2">
							<p className="text-caption text-text-secondary">
								{t("settings.mobile.apkIosReady", { version: ios.version })}
								{" · "}
								{t(ios.route === "test-flight" ? "settings.mobile.apkIosTestFlight" : "settings.mobile.apkIosAppStore")}
							</p>
							{iosQr ? <img className="rounded-md bg-white p-3" src={iosQr} width={192} height={192} alt={t("settings.mobile.apkIosScan")} /> : null}
							<p className="text-caption text-text-secondary">{t("settings.mobile.apkIosScan")}</p>
							<Button size="sm" variant="outline" onClick={() => void openInSystemBrowser(ios.url)}>
								{t("settings.mobile.apkIosOpen")}
							</Button>
						</div>
					) : null}
					{catalogChecked && !ios && failed !== "ios" ? <p className="text-caption text-text-secondary">{t("settings.mobile.apkIosMissing")}</p> : null}
				</>
			)}
		</div>
	);
}
