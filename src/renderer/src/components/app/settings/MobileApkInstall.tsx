import { useEffect, useState } from "react";
import type { WebNetworkAddress, WebServiceStatusInfo } from "../../../../../shared/types";
import type { MobileApkInfo } from "../../../../../shared/types/mobilePairing";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { mobileApkDownloadUrl } from "./mobileApkUrl";
import { useQrDataUrl } from "./useQrDataUrl";

export function MobileApkInstall({ remoteBaseUrl }: { remoteBaseUrl?: string }) {
	const [info, setInfo] = useState<MobileApkInfo>();
	const [busy, setBusy] = useState<"save" | "prepare">();
	const [failed, setFailed] = useState(false);
	const [savedPath, setSavedPath] = useState("");
	const [web, setWeb] = useState<WebServiceStatusInfo | null>(null);
	const [addresses, setAddresses] = useState<WebNetworkAddress[]>([]);

	useEffect(() => {
		let active = true;
		void desktopApi.settings
			.mobileApk({ action: "status" })
			.then((next) => {
				if (!active) return;
				setInfo(next);
				if (next.ready) return;
				setBusy("prepare");
				return desktopApi.settings.mobileApk({ action: "prepare" }).then((prepared) => {
					if (!active) return;
					setInfo(prepared);
					setFailed(false);
				});
			})
			.catch(() => {
				if (active) setFailed(true);
			})
			.finally(() => {
				if (active) setBusy((current) => (current === "prepare" ? undefined : current));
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
		setFailed(false);
		try {
			const next = await desktopApi.settings.mobileApk({ action });
			setInfo(next);
			if (next.savedPath) setSavedPath(next.savedPath);
		} catch {
			setFailed(true);
		} finally {
			setBusy(undefined);
		}
	}

	return (
		<div className="grid gap-3 rounded-md border border-border-subtle p-3">
			<div className="grid gap-1">
				<h3 className="text-sm font-semibold">{t("settings.mobile.apkTitle")}</h3>
				<p className="text-caption text-text-secondary">{t("settings.mobile.apkHint")}</p>
				{info?.ready && info.version ? <p className="text-caption text-text-secondary">{t("settings.mobile.apkReady", { version: info.version })}</p> : null}
			</div>
			<div className="flex flex-wrap gap-2">
				<Button size="sm" disabled={Boolean(busy)} onClick={() => void run("save")}>
					{busy === "save" ? t("settings.mobile.apkPreparing") : t("settings.mobile.apkDownload")}
				</Button>
				{!info?.ready && (
					<Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void run("prepare")}>
						{busy === "prepare" ? t("settings.mobile.apkPreparing") : t("settings.mobile.apkPrepare")}
					</Button>
				)}
			</div>
			{failed ? (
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
		</div>
	);
}
