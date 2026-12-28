import { useCallback, useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { Check, Copy, Download, Loader2, RefreshCw, Server, ShieldCheck, Terminal } from "lucide-react";
import type { AppSettings, PiInstallStatus, PiRuntimeInstallProgressEvent } from "../../../../shared/types";
import { dshInstallProgressAtom, dshRuntimeStatusAtom } from "../../atoms/dsh-atoms";
import { desktopApi as api } from "../../desktopApi";
import { usePiEnvironmentGuide } from "../../hooks/usePiEnvironmentGuide";
import { t } from "../../i18n";
import { computeOnboardingInstallProgress } from "../../utils/onboardingLogic";
import { copyTextWithCopiedNotice } from "../../utils/clipboardNotice";
import type { NoticeKind } from "../../utils/notice";
import { Button } from "../ui-shadcn/button";
import { OnboardingScrollArea } from "./OnboardingScrollArea";

export interface OnboardingEnvStepProps {
	settings: AppSettings;
	setSettings: (next: AppSettings) => void;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	initialPiInstalled: boolean;
	initialPiVersion?: string;
	engine: "pi" | "dsh";
	onEngineChange: (engine: "pi" | "dsh") => void;
	onStatusChange: (status: { piInstalled: boolean; piVersion?: string; dshInstalled: boolean; installing?: boolean }) => void;
}

const WSL_INSTALL_COMMAND = "npm i -g @earendil-works/pi-coding-agent";

/** 引导第 2 步：运行环境准备（Pi 一键静默安装 / DSH 页内直装 / WSL 指引）。 */
export function OnboardingEnvStep(props: OnboardingEnvStepProps) {
	const { settings, setSettings, showToast, engine, onEngineChange, onStatusChange } = props;
	const wslEnabled = settings.wslEnabled === true;
	const dshStatus = useAtomValue(dshRuntimeStatusAtom);
	const dshProgress = useAtomValue(dshInstallProgressAtom);
	const dshInstalled = dshStatus.state === "installed";

	const [piStatus, setPiStatus] = useState<PiInstallStatus | null>(() => (props.initialPiInstalled ? { installed: true, command: "pi", version: props.initialPiVersion ?? "", searchedDirs: [] } : null));
	const [liveEvent, setLiveEvent] = useState<PiRuntimeInstallProgressEvent | null>(null);
	const [dshInstalling, setDshInstalling] = useState(false);
	const [dshError, setDshError] = useState<string | null>(null);
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const dshMountedRef = useRef(true);
	useEffect(() => {
		dshMountedRef.current = true;
		return () => {
			dshMountedRef.current = false;
		};
	}, []);

	const recheckPi = useCallback(async (): Promise<boolean> => {
		const status = await api.pi.check(true);
		setPiStatus(status);
		if (status.installed) {
			try {
				const saved = await api.settings.update({
					piInstall: status.command && status.version ? { command: status.command, version: status.version } : undefined,
				});
				if (saved) setSettings(saved);
			} catch {
				// 缓存写入失败不影响已检测到的安装态
			}
		}
		return Boolean(status.installed);
	}, [setSettings]);

	const guide = usePiEnvironmentGuide(api, recheckPi);
	const piInstalled = Boolean(guide.installed || piStatus?.installed);
	const piVersion = piStatus?.version;

	// 订阅便携 Node / Pi CLI 实时安装进度（主进程广播阶段与下载字节）
	useEffect(() => {
		return api.pi.onRuntimeInstallProgress((event) => {
			setLiveEvent(event);
		});
	}, []);

	// 进入本步时做一次轻量环境探测（WSL 模式不做宿主机探测）
	useEffect(() => {
		if (wslEnabled) return;
		void guide.checkNode();
		void guide.checkNpmForGuide();
		if (!piStatus) void recheckPi();
		// 仅在挂载时触发一次，guide 对象每次渲染都是新引用
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		onStatusChange({ piInstalled, piVersion, dshInstalled, installing: guide.installing || dshInstalling });
	}, [piInstalled, piVersion, dshInstalled, guide.installing, dshInstalling, onStatusChange]);

	const progress = computeOnboardingInstallProgress({
		installing: guide.installing,
		installed: piInstalled,
		activeStep: guide.activeStep,
		completedSteps: guide.completedSteps,
		liveEvent,
	});

	const handleInstallPi = useCallback(async () => {
		setLiveEvent(null);
		await guide.installAll();
	}, [guide]);

	// 安装结束后刷新一次真实 pi 状态（guide.installed 置真后由 recheckPi 回填版本）
	useEffect(() => {
		if (guide.installed && !piStatus?.installed) {
			void recheckPi();
		}
	}, [guide.installed, piStatus?.installed, recheckPi]);

	const handleInstallDsh = useCallback(async () => {
		setDshInstalling(true);
		setDshError(null);
		try {
			const result = await api.sessions.installDshRuntime();
			if (!dshMountedRef.current) return;
			if (!result.ok) {
				setDshError(result.error ?? t("onboarding.env.dshInstallFailed"));
				return;
			}
			onEngineChange("dsh");
			const saved = await api.settings.update({ defaultAgentBackend: "dsh", defaultAgentBackendManual: true, piEnvironmentChecked: true });
			if (saved) setSettings(saved);
			showToast(t("onboarding.env.dshInstalledToast"), 3200);
		} catch (error) {
			if (dshMountedRef.current) setDshError(error instanceof Error ? error.message : String(error));
		} finally {
			if (dshMountedRef.current) setDshInstalling(false);
		}
	}, [onEngineChange, setSettings, showToast]);

	const selectEngine = useCallback(
		async (next: "pi" | "dsh") => {
			onEngineChange(next);
			// 只有该引擎已就绪时才写入默认后端，避免把未安装的引擎设为默认。
			if (next === "pi" && !piInstalled) return;
			if (next === "dsh" && !dshInstalled) return;
			try {
				const patch: Partial<AppSettings> = next === "dsh" ? { defaultAgentBackend: "dsh", defaultAgentBackendManual: true, piEnvironmentChecked: true } : { defaultAgentBackend: "pi", defaultAgentBackendManual: true };
				const saved = await api.settings.update(patch);
				if (saved) setSettings(saved);
			} catch {
				// 引擎切换持久化失败时至少保持本页选择态，后续可重试
			}
		},
		[dshInstalled, onEngineChange, piInstalled, setSettings],
	);

	const piBusy = guide.installing;
	const failureText = guide.failure ? guide.failure.detail || t(`onboarding.env.fail.${guide.failure.reason}`) : null;
	const phaseLabel = progress.phase === 1 ? t("onboarding.env.phase.runtime") : progress.phase === 2 ? t("onboarding.env.phase.engine") : progress.phase === 3 ? t("onboarding.env.phase.verify") : progress.phase === 4 ? t("onboarding.env.phase.done") : t("onboarding.env.phase.idle");

	return (
		<OnboardingScrollArea>
			{/* 引擎选择 */}
			<div className="grid grid-cols-2 gap-2">
				<button
					type="button"
					onClick={() => void selectEngine("pi")}
					className={
						engine === "pi"
							? "flex flex-col gap-1.5 rounded-[10px] border-[1.5px] border-[var(--color-accent)] bg-[var(--color-bg-page-raised)] p-3 text-left"
							: "flex flex-col gap-1.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3 text-left hover:border-[var(--color-border-default)]"
					}
				>
					<div className="flex items-center justify-between">
						<span className="flex items-center gap-2 text-body font-semibold text-[var(--color-text-primary)]">
							<span className="font-mono text-title font-bold">π</span>
							<span>{t("onboarding.env.engine.piName")}</span>
						</span>
						{piInstalled ? (
							<span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-success-soft)] px-1.5 py-0.5 text-micro font-medium text-[var(--color-success)]">
								<Check className="size-3" aria-hidden="true" />
								{t("onboarding.env.ready")}
							</span>
						) : (
							<span className="rounded-full bg-[var(--color-bg-muted)] px-1.5 py-0.5 text-micro text-[var(--color-text-tertiary)]">{t("onboarding.env.recommended")}</span>
						)}
					</div>
					<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.env.engine.piDesc")}</span>
					<span className="mt-auto font-mono text-micro text-[var(--color-text-tertiary)]">{piInstalled && piVersion ? `v${piVersion.replace(/^v/, "")}` : t("onboarding.env.engine.piHint")}</span>
				</button>

				<button
					type="button"
					onClick={() => void selectEngine("dsh")}
					className={
						engine === "dsh"
							? "flex flex-col gap-1.5 rounded-[10px] border-[1.5px] border-[var(--color-accent)] bg-[var(--color-bg-page-raised)] p-3 text-left"
							: "flex flex-col gap-1.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3 text-left hover:border-[var(--color-border-default)]"
					}
				>
					<div className="flex items-center justify-between">
						<span className="flex items-center gap-2 text-body font-semibold text-[var(--color-text-primary)]">
							<Server className="size-4 text-[var(--color-info)]" aria-hidden="true" />
							<span>DSH</span>
						</span>
						{dshInstalled ? (
							<span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-success-soft)] px-1.5 py-0.5 text-micro font-medium text-[var(--color-success)]">
								<Check className="size-3" aria-hidden="true" />
								{t("onboarding.env.ready")}
							</span>
						) : (
							<span className="rounded-full bg-[var(--color-bg-muted)] px-1.5 py-0.5 text-micro text-[var(--color-text-tertiary)]">{t("onboarding.env.optional")}</span>
						)}
					</div>
					<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.env.engine.dshDesc")}</span>
					<span className="mt-auto font-mono text-micro text-[var(--color-text-tertiary)]">{dshInstalled ? (dshStatus.runtimeVersion ?? t("onboarding.env.ready")) : t("onboarding.env.engine.dshHint")}</span>
				</button>
			</div>

			{/* Pi 运行环境面板 */}
			{engine === "pi" && (
				<div className="flex flex-col gap-2.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
					{piInstalled ? (
						<div className="flex items-center gap-2.5">
							<span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--color-success-soft)] text-[var(--color-success)]">
								<Check className="size-4" aria-hidden="true" />
							</span>
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="text-control font-semibold text-[var(--color-text-primary)]">{t("onboarding.env.piReadyTitle")}</span>
								<span className="truncate font-mono text-micro text-[var(--color-text-tertiary)]">
									{piVersion ? `v${piVersion.replace(/^v/, "")}` : (piStatus?.command ?? "pi")} · {t("onboarding.env.piReadyDesc")}
								</span>
							</div>
							<Button variant="ghost" size="sm" onClick={() => void recheckPi()}>
								<RefreshCw className="size-3.5" aria-hidden="true" />
								{t("onboarding.env.recheck")}
							</Button>
						</div>
					) : wslEnabled ? (
						<div className="flex flex-col gap-2">
							<div className="text-control font-semibold text-[var(--color-text-primary)]">{t("onboarding.env.wslTitle")}</div>
							<p className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.env.wslDesc", { distro: settings.wslDistro || "WSL" })}</p>
							<div className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2.5 py-2 font-mono text-micro text-[var(--color-text-primary)]">
								<span className="truncate">{WSL_INSTALL_COMMAND}</span>
								<Button variant="secondary" size="sm" onClick={() => void copyTextWithCopiedNotice(WSL_INSTALL_COMMAND)}>
									<Copy className="size-3.5" aria-hidden="true" />
									{t("onboarding.env.copy")}
								</Button>
							</div>
							<div>
								<Button variant="secondary" size="sm" onClick={() => void recheckPi()}>
									<RefreshCw className="size-3.5" aria-hidden="true" />
									{t("onboarding.env.recheck")}
								</Button>
							</div>
						</div>
					) : (
						<div className="flex flex-col gap-2.5">
							<div className="flex items-center justify-between gap-2">
								<div className="flex flex-col">
									<span className="text-control font-semibold text-[var(--color-text-primary)]">{t("onboarding.env.installTitle")}</span>
									<span className="text-caption text-[var(--color-text-secondary)]">{t("onboarding.env.installDesc")}</span>
								</div>
								<Button size="sm" disabled={piBusy} onClick={() => void handleInstallPi()}>
									{piBusy ? <Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" /> : <Download className="size-3.5" aria-hidden="true" />}
									{piBusy ? t("onboarding.env.installing") : t("onboarding.env.installCta")}
								</Button>
							</div>

							{(piBusy || progress.phase > 0) && (
								<div className="flex flex-col gap-1.5 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2.5 py-2">
									<div className="flex items-center justify-between text-caption">
										<span className="flex items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
											{piBusy ? <Loader2 className="size-3.5 animate-pideck-spin text-[var(--color-accent)]" aria-hidden="true" /> : <ShieldCheck className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />}
											{phaseLabel}
										</span>
										<span className="font-mono text-micro text-[var(--color-text-secondary)]">
											{progress.bytesText ? `${progress.bytesText} · ` : ""}
											{progress.percent}%
										</span>
									</div>
									<div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-border-default)]">
										<div className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-base" style={{ width: `${progress.percent}%` }} />
									</div>
									<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.env.installFootnote")}</span>
								</div>
							)}

							{failureText && (
								<div className="flex items-start gap-1.5 rounded-[8px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-soft)] px-2.5 py-1.5 text-caption text-[var(--color-danger)]">
									<span className="min-w-0 break-words">{failureText}</span>
								</div>
							)}
							{guide.alreadyInstalled.length > 0 && !piInstalled && <div className="rounded-[8px] border border-[var(--color-warning)]/25 bg-[var(--color-warning-soft)] px-2.5 py-1.5 text-caption text-[var(--color-text-secondary)]">{t("onboarding.env.alreadyInstalledHint")}</div>}
						</div>
					)}
				</div>
			)}

			{/* DSH 页内直装面板 */}
			{engine === "dsh" && (
				<div className="flex flex-col gap-2.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
					{dshInstalled ? (
						<div className="flex items-center gap-2.5">
							<span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--color-success-soft)] text-[var(--color-success)]">
								<Check className="size-4" aria-hidden="true" />
							</span>
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="text-control font-semibold text-[var(--color-text-primary)]">{t("onboarding.env.dshReadyTitle")}</span>
								<span className="truncate font-mono text-micro text-[var(--color-text-tertiary)]">
									{dshStatus.runtimeVersion ?? "DSH"} · {t("onboarding.env.dshReadyDesc")}
								</span>
							</div>
						</div>
					) : (
						<div className="flex flex-col gap-2.5">
							<div className="flex items-center justify-between gap-2">
								<div className="flex flex-col">
									<span className="text-control font-semibold text-[var(--color-text-primary)]">{t("onboarding.env.dshInstallTitle")}</span>
									<span className="text-caption text-[var(--color-text-secondary)]">{t("onboarding.env.dshInstallDesc")}</span>
								</div>
								<Button size="sm" disabled={dshInstalling || (dshProgress.phase !== null && dshProgress.phase !== "done" && dshProgress.phase !== "error")} onClick={() => void handleInstallDsh()}>
									{dshInstalling ? <Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" /> : <Download className="size-3.5" aria-hidden="true" />}
									{dshInstalling ? t("onboarding.env.installing") : t("onboarding.env.dshInstallCta")}
								</Button>
							</div>
							{(dshInstalling || dshProgress.phase !== null) && dshProgress.phase !== "done" && (
								<div className="flex flex-col gap-1.5 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2.5 py-2">
									<div className="flex items-center justify-between text-caption">
										<span className="font-medium text-[var(--color-text-primary)]">{t("onboarding.env.dshInstallingLabel")}</span>
										<span className="font-mono text-micro text-[var(--color-text-secondary)]">{dshProgress.percent}%</span>
									</div>
									<div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-border-default)]">
										<div className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-base" style={{ width: `${dshProgress.percent}%` }} />
									</div>
								</div>
							)}
							{dshError && <div className="rounded-[8px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-soft)] px-2.5 py-1.5 text-caption text-[var(--color-danger)]">{dshError}</div>}
						</div>
					)}
				</div>
			)}

			{/* 折叠诊断区：保留 Node/npm 真实状态给排障，不打扰新手主流程 */}
			<div className="flex flex-col gap-2">
				<button type="button" onClick={() => setAdvancedOpen((v) => !v)} className="inline-flex w-fit items-center gap-1.5 text-caption text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]">
					<Terminal className="size-3.5" aria-hidden="true" />
					{t(advancedOpen ? "onboarding.env.advancedHide" : "onboarding.env.advancedShow")}
				</button>
				{advancedOpen && (
					<div className="flex flex-col gap-1.5 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2.5 py-2 text-micro text-[var(--color-text-secondary)]">
						<div className="flex items-center justify-between">
							<span>{t("onboarding.env.advNode")}</span>
							<span className="font-mono">{guide.nodeStatus?.installed ? guide.nodeStatus.version : guide.nodeStatus?.systemNodeAvailable ? (guide.nodeStatus.systemNodeVersion ?? "system") : t("onboarding.env.advMissing")}</span>
						</div>
						<div className="flex items-center justify-between">
							<span>{t("onboarding.env.advNpm")}</span>
							<span className="font-mono">{guide.npmVersion ?? (guide.npmChecking ? "…" : t("onboarding.env.advMissing"))}</span>
						</div>
						<div className="flex items-center justify-between">
							<span>{t("onboarding.env.advPi")}</span>
							<span className="font-mono">{piInstalled ? (piVersion ?? "installed") : t("onboarding.env.advMissing")}</span>
						</div>
						<label className="mt-1 flex items-center gap-2 text-caption text-[var(--color-text-secondary)]">
							<input type="checkbox" checked={guide.piUseMirror} onChange={(event) => guide.setPiUseMirror(event.target.checked)} className="size-3.5 accent-[var(--color-accent)]" />
							<span>{t("onboarding.env.mirrorToggle")}</span>
						</label>
					</div>
				)}
			</div>
		</OnboardingScrollArea>
	);
}
