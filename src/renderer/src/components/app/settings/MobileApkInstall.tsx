import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { settingsFocusAtom } from "../../../atoms";
import type { WebNetworkAddress, WebServiceStatusInfo } from "../../../../../shared/types";
import type { MobileApkInfo } from "../../../../../shared/types/mobilePairing";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../ui-shadcn/tabs";
import { Button } from "../../ui-shadcn/button";
import { mobileApkDownloadUrl } from "./mobileApkUrl";
import { useQrDataUrl } from "./useQrDataUrl";
import { RETIRED_SETTINGS_TAB_ALIASES } from "./settingsTabLayout";
import { WebTab, type WebTabProps } from "./WebTab";

type PackageAction = "prepare" | "save" | "catalog";

/**
 * 安装手机端 / 用手机浏览器访问。iOS 商店入口暂不开放（上架流程处理中）。
 * 打开本页只读本机缓存，不联网、不下载；Android 安装包要用户点了才去读。
 * 浏览器入口直接复用原来的 Web 服务配置与外网渠道，选浏览器就能在这里配置。
 */
export function MobileApkInstall({ remoteBaseUrl, webSettings }: { remoteBaseUrl?: string; webSettings: WebTabProps }) {
	const focus = useAtomValue(settingsFocusAtom);
	const [platform, setPlatform] = useState("android");

	// Web 配置锚点只在浏览器页挂载。搜索或旧「Web 服务」深链落到这些 slug 时先切过去，否则 2 秒内滚不到。
	useEffect(() => {
		const section = focus?.section;
		const tab = focus ? (RETIRED_SETTINGS_TAB_ALIASES[focus.tab] ?? focus.tab) : undefined;
		if (tab === "connections" && section?.startsWith("web-")) setPlatform("browser");
	}, [focus]);
	const [info, setInfo] = useState<MobileApkInfo>();
	const [busy, setBusy] = useState<PackageAction>();
	const [failed, setFailed] = useState(false);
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
				if (active) setFailed(true);
			});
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
		if (platform !== "android" || !info?.ready || remoteBaseUrl) return;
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
	}, [info?.ready, remoteBaseUrl, platform]);

	const url = info?.ready ? (mobileApkDownloadUrl({ remoteBaseUrl, web, addresses }) ?? "") : "";
	const qr = useQrDataUrl(url);

	async function run(action: PackageAction) {
		setBusy(action);
		setFailed(false);
		try {
			const next = await desktopApi.settings.mobileApk({ action });
			setInfo(next);
		} catch {
			setFailed(true);
		} finally {
			setBusy(undefined);
		}
	}

	return (
		<Tabs value={platform} onValueChange={setPlatform} className="min-w-0 gap-3 border-b border-border-subtle pb-4">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<TabsList className="w-fit" aria-label={t("settings.connections.phone.title")}>
					<TabsTrigger value="android">{t("settings.mobile.apkAndroid")}</TabsTrigger>
					<TabsTrigger value="browser">{t("settings.mobile.apkBrowser")}</TabsTrigger>
				</TabsList>
				{platform === "android" && <p className="text-caption text-muted-foreground">{t("settings.mobile.apkIosNote")}</p>}
			</div>
			<TabsContent value="android" className="min-w-0">
				<AndroidPackage info={info} busy={busy} failed={failed} qr={url ? qr : ""} onAction={run} />
			</TabsContent>
			<TabsContent value="browser" className="min-w-0">
				<WebTab {...webSettings} />
			</TabsContent>
		</Tabs>
	);
}

type AndroidPackageProps = {
	info?: MobileApkInfo;
	busy?: PackageAction;
	failed: boolean;
	qr: string;
	onAction: (action: PackageAction) => void;
};

export function AndroidPackage({ info, busy, failed, qr, onAction }: AndroidPackageProps) {
	const version = info?.catalog?.android?.version;
	const canPrepare = !info?.ready || (version !== undefined && version !== info.version);
	const disabled = Boolean(busy) || (!info && !failed);
	const status = (() => {
		if (info?.catalog && !version) return t("settings.mobile.apkCatalogMissing");
		if (version && canPrepare) return t("settings.mobile.apkCatalogVersion", { version });
		if (version) return t("settings.mobile.apkCurrent");
		if (!info?.ready) return t("settings.mobile.apkHint");
		return t(qr ? "settings.mobile.apkScan" : "settings.mobile.apkNeedWeb");
	})();

	return (
		<div className="flex min-w-0 flex-wrap items-center gap-4">
			<div className="grid min-w-0 flex-1 basis-64 grid-cols-1 gap-2">
				<div className="grid gap-1" role="status">
					<h3 className="text-sm font-semibold">{info?.ready && info.version ? t("settings.mobile.apkReady", { version: info.version }) : t("settings.mobile.apkTitle")}</h3>
					<p className="text-caption text-muted-foreground">{status}</p>
				</div>
				<div className="flex flex-wrap gap-1.5">
					{canPrepare && (
						<Button size="sm" loading={busy === "prepare"} disabled={disabled} onClick={() => onAction("prepare")}>
							{t(info?.ready ? "settings.mobile.apkUpdate" : "settings.mobile.apkPrepare")}
						</Button>
					)}
					<Button size="sm" variant="outline" loading={busy === "save"} disabled={disabled} onClick={() => onAction("save")}>
						{t("settings.mobile.apkDownload")}
					</Button>
					<Button size="sm" variant="ghost" loading={busy === "catalog"} disabled={disabled} onClick={() => onAction("catalog")}>
						{t("settings.mobile.apkCheck")}
					</Button>
				</div>
				{failed && (
					<p role="alert" className="text-caption text-warning">
						{t("settings.mobile.apkFailed")}
					</p>
				)}
				{info?.savedPath && (
					<p className="truncate text-caption text-muted-foreground" title={info.savedPath}>
						{t("settings.mobile.apkSaved", { path: info.savedPath })}
					</p>
				)}
			</div>
			{qr && <img className="mx-auto rounded-md bg-white p-2" src={qr} width={144} height={144} alt={t("settings.mobile.apkScan")} />}
		</div>
	);
}
