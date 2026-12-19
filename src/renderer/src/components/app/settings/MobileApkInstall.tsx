import { useCallback, useEffect, useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import type { RemoteAccessState, WebNetworkAddress, WebServiceStatusInfo } from "../../../../../shared/types";
import type { MobileApkInfo, MobileInstallCatalog } from "../../../../../shared/types/mobilePairing";
import type { TranslationKey } from "../../../i18n";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { openInSystemBrowser } from "../../../utils/openExternal";
import { Button } from "../../ui-shadcn/button";
import { type BrowserAccessLink, browserAccessLink, mobileApkDownloadUrl } from "./mobileApkUrl";
import { useQrDataUrl } from "./useQrDataUrl";

type InstallPlatform = "android" | "browser";

const BROWSER_VIA_LABEL: Record<BrowserAccessLink["via"], TranslationKey> = {
	cloudflare: "settings.mobile.browserViaCloudflare",
	tailscale: "settings.mobile.browserViaTailscale",
	easytier: "settings.mobile.browserViaEasytier",
	lan: "settings.mobile.browserViaLan",
};

/**
 * 安装手机端 / 用手机浏览器访问。iOS 商店入口暂不开放（上架流程处理中）。
 * 打开本页只读本机缓存，不联网、不下载；Android 安装包和网页端入口都要用户点了才去读。
 */
export function MobileApkInstall({ remoteBaseUrl }: { remoteBaseUrl?: string }) {
	const [platform, setPlatform] = useState<InstallPlatform>("android");
	const [info, setInfo] = useState<MobileApkInfo>();
	const [catalog, setCatalog] = useState<MobileInstallCatalog>();
	const [catalogChecked, setCatalogChecked] = useState(false);
	const [busy, setBusy] = useState<"save" | "prepare" | "catalog">();
	const [failed, setFailed] = useState<"android" | null>(null);
	const [savedPath, setSavedPath] = useState("");
	const [web, setWeb] = useState<WebServiceStatusInfo | null>(null);
	const [addresses, setAddresses] = useState<WebNetworkAddress[]>([]);
	const [remote, setRemote] = useState<RemoteAccessState | null>(null);
	const [copied, setCopied] = useState(false);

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

	// 网页端入口只在切到浏览器时查询，订阅主进程推送以便通道启停后二维码跟着变。
	const refreshBrowser = useCallback(() => {
		void desktopApi.settings
			.webServiceStatus()
			.then(setWeb)
			.catch(() => undefined);
		void desktopApi.settings
			.webRemoteAccessState()
			.then(setRemote)
			.catch(() => undefined);
	}, []);

	useEffect(() => {
		if (platform !== "browser") return;
		refreshBrowser();
		return desktopApi.settings.onWebRemoteAccessChanged((snapshot) => setRemote(snapshot));
	}, [platform, refreshBrowser]);

	const link = browserAccessLink({ web, remote, addresses });
	const linkQr = useQrDataUrl(platform === "browser" ? (link?.url ?? "") : "");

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

	function copyLink() {
		if (!link) return;
		void navigator.clipboard
			.writeText(link.url)
			.then(() => {
				setCopied(true);
				window.setTimeout(() => setCopied(false), 1500);
			})
			.catch(() => setCopied(false));
	}

	return (
		<div className="grid gap-3 rounded-md border border-border-subtle p-3">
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
			<p className="text-caption text-text-tertiary">{t("settings.mobile.apkIosNote")}</p>
			{platform === "android" ? (
				<>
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
				<>
					<p className="text-caption text-text-secondary">{t("settings.mobile.browserHint")}</p>
					{link && linkQr ? (
						<div className="flex flex-col items-center gap-2">
							<img className="rounded-md bg-white p-3" src={linkQr} width={192} height={192} alt={t("settings.mobile.browserScan")} />
							<p className="text-caption text-text-secondary">{t("settings.mobile.browserScan")}</p>
							<div className="flex w-full items-start gap-2 rounded-md border border-border-subtle/70 bg-bg-muted/40 p-2">
								<code className="block flex-1 break-all font-mono text-caption text-text-primary">{link.url}</code>
								<Button variant="ghost" size="icon-xs" className="size-7 shrink-0 rounded-sm text-text-tertiary hover:bg-bg-hover hover:text-text-secondary" title={copied ? t("settings.webCopied") : t("settings.webCopyUrl")} aria-label={copied ? t("settings.webCopied") : t("settings.webCopyUrl")} onClick={copyLink}>
									{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
								</Button>
							</div>
							<p className="text-caption text-text-tertiary">{t("settings.mobile.browserVia", { via: t(BROWSER_VIA_LABEL[link.via]) })}</p>
							<div className="flex flex-wrap justify-center gap-2">
								<Button size="sm" variant="outline" onClick={() => void openInSystemBrowser(link.url)}>
									{t("settings.mobile.browserOpen")}
								</Button>
								<Button size="sm" variant="ghost" onClick={refreshBrowser}>
									<RefreshCw size={14} aria-hidden="true" />
									{t("settings.mobile.browserRefresh")}
								</Button>
							</div>
						</div>
					) : web === null ? null : web.running ? (
						<>
							<p className="text-caption text-text-secondary">{t("settings.mobile.browserNoAddress")}</p>
							<Button size="sm" variant="ghost" className="justify-self-start" onClick={refreshBrowser}>
								<RefreshCw size={14} aria-hidden="true" />
								{t("settings.mobile.browserRefresh")}
							</Button>
						</>
					) : (
						<p className="text-caption text-text-secondary">{t("settings.mobile.browserNeedWeb")}</p>
					)}
				</>
			)}
		</div>
	);
}
