import { Download, ExternalLink, ScrollText } from "lucide-react";
import { useState } from "react";
import type { AppBuildOrigin, AppInfo, UpdateChannel } from "../../../../../shared/types";
import type { UpdateSourceId } from "../../../../../shared/types/settings";
import { t } from "../../../i18n";
import { desktopApi } from "../../../desktopApi";
import { useAtomValue } from "jotai";
import { updateStatusAtom } from "../../../atoms/update-atoms";
import { cn } from "../../../lib/utils";
import { manualUpdateTargetLabel } from "../../../utils/updateTargetLabel";
import { Button } from "../../ui-shadcn/button";
import { Progress } from "../../ui-shadcn/progress";
import { SettingRow } from "./SettingRows";
import { ChangelogDialog } from "./ChangelogDialog";
import { ChannelSwitchDialog } from "./ChannelSwitchDialog";

type AppUpdateCardProps = {
	/** 当前 PiDeck 版本（设置里显示 vX.Y.Z）。 */
	appVersion: string;
	/** 当前运行平台；macOS 无签名发行物使用手动更新交付。 */
	platform: AppInfo["platform"];
	/** 由主进程统一提供的受信任 Release 页面地址。 */
	releasesUrl: string;
	/** 当前更新通道（updateChannelInfoAtom，useChannelSwitchWatch 初拉）；徽章与切换方向依据。 */
	channel: UpdateChannel;
	/**
	 * 构建来源（同源 updateChannelInfoAtom）：与通道正交。本机打包/源码运行的版本号抄
	 * package.json、与发布版同号，卡片必须标出「本地构建」并说明「已是最新」只比版本字符串。
	 */
	buildOrigin: AppBuildOrigin;
	/**
	 * 启动时检测的安装类型。Win 便携版应用内更新仍走 NSIS setup
	 * （会装成安装版），需在 UI 说清区别；不改 deliveryMode。
	 */
	installationType?: "portable" | "installed";
	/** 当前更新源；官方 GitHub 直连失败时提示切镜像，不做自动回退。 */
	updateSource?: UpdateSourceId;
	/** 检查中（主进程快照 phase=checking 的渲染层派生，按钮 loading 用）。 */
	checking: boolean;
	onCheckUpdate: () => void;
	onDownloadUpdate: () => void;
	onInstallUpdate: () => void;
};

function formatSpeed(bytesPerSecond?: number): string {
	if (!bytesPerSecond || bytesPerSecond <= 0) return "";
	const units = ["B/s", "KB/s", "MB/s"];
	let value = bytesPerSecond;
	let index = 0;
	while (value >= 1024 && index < units.length - 1) {
		value /= 1024;
		index += 1;
	}
	return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

/**
 * 版本与更新卡片（快照驱动，无本地状态副本）。
 *
 * 状态优先级（对齐 Netcatty 设置卡片）：
 *   downloading（进度条）> installing（等待退出）> ready（重启并安装 / 打开安装包）
 *   > error（重试/打开 Release）> checking（loading）> available（下载）
 *   > idle + hasUpdate（发现新版本）> idle + 已检查（已是最新）。
 *
 * manual 交付（macOS 无签名 / Linux arm64 / deb / tar.gz）不再把用户丢到 Release 页：
 * 主进程检查阶段已按设备匹配好安装包，卡片直接展示推荐包 + 一键下载。
 */
export function AppUpdateCard(props: AppUpdateCardProps) {
	const updateStatus = useAtomValue(updateStatusAtom);
	const app = updateStatus?.app ?? null;
	const nshTag = updateStatus?.nshTag;
	const releaseBaseUrl = props.releasesUrl.replace(/\/$/, "");
	const download = app?.download ?? null;
	const phase = download?.phase ?? "idle";
	const autoDownload = updateStatus?.autoDownload !== false;
	// 交付模式完全听主进程（macOS 签名包已能走 electron-updater，不再按平台硬编码 manual）。
	const isManualDelivery = updateStatus?.deliveryMode === "manual";
	const recommended = app?.recommendedDownload ?? null;
	const recommendedTarget = recommended ? manualUpdateTargetLabel(recommended) : null;
	const recommendedTargetText = recommendedTarget ? t(recommendedTarget.key, recommendedTarget.params) : "";
	// 「查看更新日志」弹窗受控状态：发现新版本时最需要知道「这版改了什么」，
	// 这是用户的决策点，所以入口放在这里有更新提示的分支里，而不是只留在关于弹框。
	const [changelogOpen, setChangelogOpen] = useState(false);
	// 通道切换向导（确认/下载/安装）：入口在卡片底部，流程状态由 channelSwitchStatusAtom 承载。
	const [switchOpen, setSwitchOpen] = useState(false);

	const openRelease = () => {
		if (recommended?.releasePageUrl) {
			void desktopApi.app.openExternal(recommended.releasePageUrl, true);
			return;
		}
		const version = app?.latestVersion?.replace(/^v/i, "");
		const releaseUrl = version ? `${releaseBaseUrl}/tag/v${encodeURIComponent(version)}` : releaseBaseUrl;
		void desktopApi.app.openExternal(releaseUrl, true);
	};

	const manualReadyLabel = props.platform === "darwin" ? t("settings.updateOpenInstaller") : t("settings.updateShowInstaller");

	return (
		/* 内容直接铺在 SettingsSection 的淡色外框里，不再自套边框（避免内外双框）。 */
		<div className="mb-3">
			{/* 首行固定最小行高 + 垂直居中：与「自动下载更新」等 SettingRow 同行高观感，按钮不致偏上。 */}
			<div className="flex min-h-10 items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<span className="text-body">{t("app.updateCardVersion", { version: props.appVersion })}</span>
					{/* 通道徽章：dev=琥珀、stable=绿，语义色区分当前跟踪的发布线。 */}
					<span className={cn("rounded px-1 py-1 text-micro font-medium", props.channel === "dev" ? "bg-warning/15 text-warning" : "bg-success/15 text-success")}>{t(props.channel === "dev" ? "settings.channelBadgeDev" : "settings.channelBadgeStable")}</span>
					{/* 来源徽章（中性色，与通道徽章的语义色区分）：只在非发布产物出现——
					    本机打包/源码运行的版本号抄 package.json，与发布版同号，不标出来会被误认为官方包。 */}
					{props.buildOrigin !== "release" && <span className="rounded bg-muted px-1 py-1 text-micro font-medium text-muted-foreground">{t("settings.buildOriginLocal")}</span>}
				</div>
				<Button variant="secondary" size="sm" onClick={props.onCheckUpdate} loading={props.checking || phase === "checking"}>
					{t("settings.checkUpdate")}
				</Button>
			</div>

			{/* 本机构建说明：「已是最新」只表示 package.json 的版本字符串与最新发布版相同，
			    不代表这份代码等于已发布的那个版本（本机包通常领先/落后若干提交）。 */}
			{props.buildOrigin !== "release" && <p className="mt-1 text-caption text-muted-foreground">{t("settings.buildOriginLocalHint")}</p>}

			{/* Win 便携版仍走 NSIS setup：会变成安装版；有更新时才提示这个差异。 */}
			{props.installationType === "portable" && props.platform === "win32" && app?.hasUpdate && (
				<div className="mt-2 space-y-1">
					<p className="text-caption text-muted-foreground">{t("settings.portableUpdateNotice")}</p>
					<Button variant="ghost" size="sm" onClick={openRelease}>
						<ExternalLink size={12} aria-hidden="true" />
						{t("settings.portableUpdateOpenRelease")}
					</Button>
				</div>
			)}

			{/* downloading：进度条 + 速度；manual 同时展示正在下载的推荐包文件名。 */}
			{download && download.phase === "downloading" && (
				<div className="mt-2 space-y-1">
					<div className="flex items-center justify-between text-caption text-muted-foreground">
						<span>{t("settings.updateDownloading", { version: download.version ?? "" })}</span>
						<span>
							{download.percent != null ? `${download.percent.toFixed(1)}%` : ""}
							{formatSpeed(download.bytesPerSecond) ? ` · ${formatSpeed(download.bytesPerSecond)}` : ""}
						</span>
					</div>
					<Progress value={download.percent ?? 0} aria-label={t("settings.updateDownloading", { version: "" })} />
					{isManualDelivery && recommended && <p className="truncate text-caption text-muted-foreground">{t("settings.updateRecommendedPackage", { name: recommended.assetName, target: recommendedTargetText })}</p>}
				</div>
			)}

			{/* installing：已向主进程请求退出，等待 electron-updater 接管安装。 */}
			{download && download.phase === "installing" && (
				<div className="mt-2 flex items-center gap-2">
					<p className="text-caption text-muted-foreground">{t("settings.updateInstalling", { version: download.version ?? app?.latestVersion ?? "" })}</p>
				</div>
			)}

			{/* ready：automatic 重启安装；manual 只打开已下载的安装包，不退出应用。 */}
			{download && download.phase === "ready" && (
				<div className="mt-2 flex items-center justify-between gap-2">
					<p className={`text-caption ${download.error ? "text-destructive" : "text-success"}`}>
						{download.error
							? t(isManualDelivery ? "settings.updateOpenInstallerFailed" : "settings.updateInstallFailed", { error: download.error })
							: isManualDelivery
								? t("settings.updateManualReady", { name: recommended?.assetName ?? "" })
								: t("settings.updateReadyToInstall", { version: download.version ?? app?.latestVersion ?? "" })}
					</p>
					<Button variant="default" size="sm" onClick={props.onInstallUpdate}>
						{isManualDelivery ? manualReadyLabel : t("settings.updateInstallNow")}
					</Button>
				</div>
			)}

			{/* error：失败可重试；官方 GitHub 直连失败只提示切镜像，不自动回退。 */}
			{download && download.phase === "error" && (
				<div className="mt-2 flex flex-col gap-1">
					<p className="text-caption text-destructive">{t(download.errorKind === "download" ? "update.downloadFailedDetail" : "update.checkFailedDetail", { error: download.error ?? t("common.unknown") })}</p>
					{props.updateSource === "github" && download.errorKind !== "download" && <p className="text-caption text-muted-foreground">{t("settings.updateGithubFailHint")}</p>}
					<div className="flex gap-2">
						<Button variant="ghost" size="sm" onClick={isManualDelivery && download.errorKind === "download" ? props.onDownloadUpdate : props.onCheckUpdate}>
							{isManualDelivery && download.errorKind === "download" ? t("settings.updateRetryDownload") : t("settings.checkUpdateRetry")}
						</Button>
						<Button variant="ghost" size="sm" onClick={openRelease}>
							{recommended ? t("settings.updateViewAllDownloads") : t("update.openRelease")}
						</Button>
					</div>
				</div>
			)}

			{/* available manual：展示设备匹配的推荐包，一键下载；未匹配时才退化到发布页。 */}
			{download && download.phase === "available" && isManualDelivery && (
				<div className="mt-2 space-y-1">
					<p className="text-caption text-primary">{t("settings.updateAvailable", { version: download.version ?? "" })}</p>
					{recommended ? (
						<>
							<p className="text-caption text-muted-foreground">{t("settings.updateRecommendedPackage", { name: recommended.assetName, target: recommendedTargetText })}</p>
							<div className="flex gap-2">
								<Button variant="secondary" size="sm" onClick={props.onDownloadUpdate}>
									<Download size={12} aria-hidden="true" />
									{t("settings.updateDownloadRecommended")}
								</Button>
								<Button variant="ghost" size="sm" onClick={openRelease}>
									{t("settings.updateViewAllDownloads")}
								</Button>
							</div>
						</>
					) : (
						<>
							<p className="text-caption text-muted-foreground">{t("settings.updateNoRecommendedAsset")}</p>
							<Button variant="secondary" size="sm" onClick={openRelease}>
								{t("update.openRelease")}
							</Button>
						</>
					)}
				</div>
			)}

			{/* available：自动下载关闭时手动下载 */}
			{download && download.phase === "available" && !isManualDelivery && !autoDownload && (
				<div className="mt-2 flex items-center justify-between gap-2">
					<p className="text-caption text-primary">{t("settings.updateAvailable", { version: download.version ?? "" })}</p>
					<div className="flex gap-2">
						<Button variant="secondary" size="sm" onClick={props.onDownloadUpdate}>
							{t("settings.updateDownloadNow")}
						</Button>
						<Button variant="ghost" size="sm" onClick={() => setChangelogOpen(true)}>
							<ScrollText size={12} aria-hidden="true" />
							{t("about.changelog")}
						</Button>
						<Button variant="ghost" size="sm" onClick={openRelease}>
							{t("update.openRelease")}
						</Button>
					</div>
				</div>
			)}

			{/* idle + hasUpdate（已提示过/已跳过版本时仅展示信息） */}
			{phase === "idle" && app?.hasUpdate && (
				<div className="mt-2 flex items-center justify-between gap-2">
					<p className="text-caption text-primary">{t("settings.updateAvailable", { version: app.latestVersion ?? "" })}</p>
					<div className="flex gap-2">
						<Button variant="ghost" size="sm" onClick={() => setChangelogOpen(true)}>
							<ScrollText size={12} aria-hidden="true" />
							{t("about.changelog")}
						</Button>
						{isManualDelivery && recommended && (
							<Button variant="secondary" size="sm" onClick={props.onDownloadUpdate}>
								<Download size={12} aria-hidden="true" />
								{t("settings.updateDownloadRecommended")}
							</Button>
						)}
						<Button variant="ghost" size="sm" onClick={openRelease}>
							{recommended ? t("settings.updateViewAllDownloads") : t("update.openRelease")}
						</Button>
					</div>
				</div>
			)}

			{/* 已是最新（成功检查且无更新） */}
			{phase === "idle" && app && !app.hasUpdate && updateStatus?.lastCheckAt && <p className="mt-2 text-caption text-success">{t("settings.updateUpToDate")}</p>}

			{/* 通道切换入口：按当前通道展示反向目标（stable→开发版 / dev→稳定版）。 */}
			<div className="mt-1 flex justify-end">
				<Button variant="ghost" size="sm" onClick={() => setSwitchOpen(true)}>
					{t(props.channel === "dev" ? "settings.channelSwitchToStable" : "settings.channelSwitchToDev")}
				</Button>
			</div>

			{nshTag && (
				<SettingRow title={t("settings.nshVersion", { tag: nshTag })} description={t("settings.nshDescription")}>
					<Button variant="secondary" size="sm" onClick={() => void desktopApi.app.openExternal(`${releaseBaseUrl}/tag/${encodeURIComponent(nshTag)}`, true)}>
						<ExternalLink size={12} aria-hidden="true" />
						{t("settings.installNsh")}
					</Button>
				</SettingRow>
			)}

			<ChangelogDialog open={changelogOpen} onOpenChange={setChangelogOpen} />
			<ChannelSwitchDialog open={switchOpen} onOpenChange={setSwitchOpen} releasesUrl={props.releasesUrl} />
		</div>
	);
}
