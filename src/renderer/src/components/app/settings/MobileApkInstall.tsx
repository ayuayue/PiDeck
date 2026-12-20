import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { settingsFocusAtom } from "../../../atoms";
import type { WebNetworkAddress, WebServiceStatusInfo } from "../../../../../shared/types";
import type { MobileApkInfo, MobileInstallCatalog } from "../../../../../shared/types/mobilePairing";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui-shadcn/button";
import { mobileApkDownloadUrl } from "./mobileApkUrl";
import { useQrDataUrl } from "./useQrDataUrl";
import { RETIRED_SETTINGS_TAB_ALIASES } from "./settingsTabLayout";
import { WebTab, type WebTabProps } from "./WebTab";

type InstallPlatform = "android" | "browser";

/**
 * 安装手机端 / 用手机浏览器访问。iOS 商店入口暂不开放（上架流程处理中）。
 * 打开本页只读本机缓存，不联网、不下载；Android 安装包要用户点了才去读。
 * 浏览器入口直接复用原来的 Web 服务配置与外网渠道，选浏览器就能在这里配置。
 */
export function MobileApkInstall({ remoteBaseUrl, webSettings }: { remoteBaseUrl?: string; webSettings: WebTabProps }) {
	const focus = useAtomValue(settingsFocusAtom);
	const [platform, setPlatform] = useState<InstallPlatform>("android");

	// Web 配置锚点只在浏览器页挂载。搜索或旧「Web 服务」深链落到这些 slug 时先切过去，否则 2 秒内滚不到。
	useEffect(() => {
		const section = focus?.section;
		const tab = focus ? (RETIRED_SETTINGS_TAB_ALIASES[focus.tab] ?? focus.tab) : undefined;
		if (tab === "phone" && section?.startsWith("web-")) setPlatform("browser");
	}, [focus]);
	const [info, setInfo] = useState<MobileApkInfo>();
	const [catalog, setCatalog] = useState<MobileInstallCatalog>();
	const [catalogChecked, setCatalogChecked] = useState(false);
	const [busy, setBusy] = useState<"save" | "prepare" | "catalog">();
	const [failed, setFailed] = useState<"android" | null>(null);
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

	async function lookupCatalog() {
		setBusy("catalog");
		setFailed(null);
		try {
			const next = await desktopApi.settings.mobileApk({ action: "catalog" });
			setCatalog(next.catalog ?? {});
			setCatalogChecked(true);
			if (next.ready) setInfo((current) => ({ ...current, ready: true, version: next.version ?? current?.version }));
		} catch {
			setFailed("android");
		} finally {
			setBusy(undefined);
		}
	}

	return (
		<div className={cn("grid gap-3", platform === "android" && "rounded-md border border-border-subtle p-3")}>
			<div className="grid gap-1">
				<h3 className="text-sm font-semibold">{t("settings.mobile.apkTitle")}</h3>
				<p className="text-caption text-text-secondary">{t("settings.mobile.apkHint")}</p>
			</div>
			<div className="flex gap-2" role="tablist" aria-label={t("settings.mobile.apkTitle")}>
				{(["android", "browser"] as const).map((item) => (
					<Button key={item} size="sm" variant={platform === item ? "default" : "outline"} role="tab" aria-selected={platform === item} onClick={() => setPlatform(item)}>
						{t(item === "android" ? "settings.mobile.apkAndroid" : "settings.mobile.apkBrowser")}
					</Button>
				))}
			</div>
			{platform === "android" ? (
				<>
					<p className="text-caption text-text-tertiary">{t("settings.mobile.apkIosNote")}</p>
					{info?.ready && info.version ? <p className="text-caption text-text-secondary">{t("settings.mobile.apkReady", { version: info.version })}</p> : null}
					{catalogChecked && catalog?.android && !info?.ready ? <p className="text-caption text-text-secondary">{t("settings.mobile.apkCatalogVersion", { version: catalog.android.version })}</p> : null}
					{catalogChecked && !catalog?.android && !info?.ready ? <p className="text-caption text-text-secondary">{t("settings.mobile.apkCatalogMissing")}</p> : null}
					<div className="flex flex-wrap gap-2">
						<Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void lookupCatalog()}>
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
				<WebTab {...webSettings} />
			)}
		</div>
	);
}
