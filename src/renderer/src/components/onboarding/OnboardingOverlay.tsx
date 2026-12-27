import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue } from "jotai";
import { Check, ChevronLeft, ChevronRight, Circle, Cpu, FolderOpen, KeyRound, Sparkles, Terminal, X } from "lucide-react";
import type { AppSettings } from "../../../../shared/types";
import { dshRuntimeStatusAtom } from "../../atoms/dsh-atoms";
import { desktopApi as api } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { listConfiguredProviderNames, type OnboardingStep } from "../../utils/onboardingLogic";
import type { NoticeKind } from "../../utils/notice";
import { Button } from "../ui-shadcn/button";
import { OnboardingEnvStep } from "./OnboardingEnvStep";
import { OnboardingProviderStep } from "./OnboardingProviderStep";
import { ONBOARDING_REEL_DURATION, OnboardingShowcaseReel } from "./OnboardingShowcaseReel";

export interface OnboardingOverlayProps {
	initialStep: OnboardingStep;
	settings: AppSettings;
	setSettings: (next: AppSettings) => void;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	onOpenProject?: () => void;
	onClose: () => void;
}

const STEP_META: ReadonlyArray<{ titleKey: TranslationKey; descKey: TranslationKey }> = [
	{ titleKey: "onboarding.step.welcome", descKey: "onboarding.step.welcomeDesc" },
	{ titleKey: "onboarding.step.env", descKey: "onboarding.step.envDesc" },
	{ titleKey: "onboarding.step.provider", descKey: "onboarding.step.providerDesc" },
	{ titleKey: "onboarding.step.ready", descKey: "onboarding.step.readyDesc" },
];

/** 每步默认对应的右侧实录场景：欢迎→多引擎、环境→Skill、供应商→并发分屏、就绪→浏览器批注。 */
const STEP_TO_DEMO: readonly number[] = [0, 2, 1, 3];

const SHORTCUTS: ReadonlyArray<{ key: string; titleKey: TranslationKey; descKey: TranslationKey }> = [
	{ key: "@", titleKey: "onboarding.ready.shortcutAtTitle", descKey: "onboarding.ready.shortcutAtDesc" },
	{ key: "/", titleKey: "onboarding.ready.shortcutSlashTitle", descKey: "onboarding.ready.shortcutSlashDesc" },
	{ key: "Ctrl+P", titleKey: "onboarding.ready.shortcutPaletteTitle", descKey: "onboarding.ready.shortcutPaletteDesc" },
];

export function OnboardingOverlay({ initialStep, settings, setSettings, showToast, onOpenProject, onClose }: OnboardingOverlayProps) {
	const [step, setStep] = useState<OnboardingStep>(initialStep);
	const [engine, setEngine] = useState<"pi" | "dsh">(settings.defaultAgentBackend === "dsh" ? "dsh" : "pi");
	const dshStatus = useAtomValue(dshRuntimeStatusAtom);
	const [envStatus, setEnvStatus] = useState({ piInstalled: false, piVersion: undefined as string | undefined, dshInstalled: dshStatus.state === "installed", installing: false });
	const [configuredProviders, setConfiguredProviders] = useState<string[]>([]);
	const [configuredLabel, setConfiguredLabel] = useState<string | null>(null);
	const [demoIndex, setDemoIndex] = useState<number>(STEP_TO_DEMO[initialStep] ?? 0);

	const refreshConfigured = useCallback(async (): Promise<string[]> => {
		try {
			const [authRes, modelsRes] = await Promise.all([api.config.getAuth().catch(() => null), api.config.getModels().catch(() => null)]);
			const names = listConfiguredProviderNames(authRes?.parsed, modelsRes?.parsed);
			setConfiguredProviders(names);
			return names;
		} catch {
			return [];
		}
	}, []);

	// 初始探测 Pi / 已配置供应商（不阻塞首屏渲染）
	useEffect(() => {
		let cancelled = false;
		void api.pi
			.check(false)
			.then((status) => {
				if (!cancelled) setEnvStatus((prev) => ({ ...prev, piInstalled: Boolean(status.installed), piVersion: status.version }));
			})
			.catch(() => undefined);
		void refreshConfigured();
		return () => {
			cancelled = true;
		};
	}, [refreshConfigured]);

	useEffect(() => {
		const dshInstalled = dshStatus.state === "installed";
		setEnvStatus((prev) => (prev.dshInstalled === dshInstalled ? prev : { ...prev, dshInstalled }));
	}, [dshStatus.state]);

	// 进入供应商步骤时刷新一次（可能刚在环境步装完 DSH 写入配置，或用户外部改过）
	useEffect(() => {
		if (step === 2) void refreshConfigured();
	}, [step, refreshConfigured]);

	const handleEnvStatusChange = useCallback((status: { piInstalled: boolean; piVersion?: string; dshInstalled: boolean; installing?: boolean }) => {
		setEnvStatus((prev) => {
			if (prev.piInstalled === status.piInstalled && prev.piVersion === status.piVersion && prev.dshInstalled === status.dshInstalled && prev.installing === Boolean(status.installing)) return prev;
			return { piInstalled: status.piInstalled, piVersion: status.piVersion, dshInstalled: status.dshInstalled, installing: Boolean(status.installing) };
		});
	}, []);

	const handleConfigured = useCallback(
		(label: string) => {
			setConfiguredLabel(label);
			void refreshConfigured();
		},
		[refreshConfigured],
	);

	const goStep = useCallback((next: OnboardingStep) => {
		setStep(next);
		setDemoIndex(STEP_TO_DEMO[next] ?? 0);
	}, []);

	const envReady = envStatus.piInstalled || envStatus.dshInstalled;
	const providerReady = configuredProviders.length > 0 || Boolean(configuredLabel);
	const reduceMotion = settings.reduceMotion === true;

	const primaryAction = useMemo(() => {
		if (step === 0) {
			if (envReady && !providerReady) return { label: t("onboarding.action.toProvider"), run: () => goStep(2) };
			if (envReady && providerReady) return { label: t("onboarding.action.finish"), run: onClose };
			return { label: t("onboarding.action.startEnv"), run: () => goStep(1) };
		}
		if (step === 1) return { label: t("onboarding.action.toProvider"), run: () => goStep(2), disabled: envStatus.installing };
		if (step === 2) return { label: t("onboarding.action.toReady"), run: () => goStep(3) };
		return { label: t("onboarding.action.enterWorkbench"), run: onClose };
	}, [envReady, envStatus.installing, goStep, onClose, providerReady, step]);

	const engineSummary =
		engine === "dsh" && envStatus.dshInstalled ? `DSH ${dshStatus.runtimeVersion ?? ""}`.trim() : envStatus.piInstalled ? `Pi ${envStatus.piVersion ? `v${envStatus.piVersion.replace(/^v/, "")}` : ""}`.trim() : envStatus.dshInstalled ? `DSH ${dshStatus.runtimeVersion ?? ""}`.trim() : t("onboarding.ready.envMissing");

	return (
		<div className="fixed inset-x-0 top-10 bottom-0 z-[100] flex flex-col bg-[var(--color-bg-app)] text-[var(--color-text-primary)]" role="dialog" aria-modal="true" aria-label={t("onboarding.title")}>
			{/* 顶部条（保留窗口标题栏 40px 可拖拽/最小化/关闭） */}
			<div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] px-5">
				<div className="flex min-w-0 items-center gap-2.5">
					<span className="grid size-7 shrink-0 place-items-center rounded-[7px] bg-[#16222D]">
						<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
							<path fill="#FAF8F2" d="M2.5 2.5H8A5.5 5.5 0 0 1 8 13.5H6.25V11H8A3 3 0 0 0 8 5H2.5Z" />
							<path fill="#FF7445" d="M2.5 6.25H8A1.75 1.75 0 0 1 8 9.75H5V13.5H2.5Z" />
						</svg>
					</span>
					<span className="text-control font-semibold text-[var(--color-text-primary)]">{t("onboarding.title")}</span>
					<span className="hidden truncate text-caption text-[var(--color-text-tertiary)] sm:inline">{t("onboarding.subtitle")}</span>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<span className="font-mono text-micro text-[var(--color-text-tertiary)]">{step + 1} / 4</span>
					<Button variant="ghost" size="sm" onClick={onClose}>
						{t("onboarding.skip")}
						<X className="size-3.5" aria-hidden="true" />
					</Button>
				</div>
			</div>

			<div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,46%)_minmax(0,54%)]">
				{/* 左侧：步骤导航 + 真实配置区 + 底部操作 */}
				<div className="flex min-h-0 flex-col overflow-hidden px-5 pt-4 pb-4 lg:px-7 lg:pt-5">
					<nav className="grid shrink-0 grid-cols-4 gap-1.5" aria-label={t("onboarding.stepsAria")}>
						{STEP_META.map((meta, index) => {
							const i = index as OnboardingStep;
							const active = step === i;
							const done = (i === 0 && step > 0) || (i === 1 && envReady) || (i === 2 && providerReady);
							return (
								<button
									key={meta.titleKey}
									type="button"
									onClick={() => goStep(i)}
									aria-current={active ? "step" : undefined}
									className={active ? "flex min-w-0 flex-col gap-0.5 rounded-[8px] border border-[var(--color-border-default)] bg-[var(--color-bg-page-raised)] px-2.5 py-2 text-left" : "flex min-w-0 flex-col gap-0.5 rounded-[8px] border border-transparent px-2.5 py-2 text-left hover:bg-[var(--color-bg-muted)]"}
								>
									<span className="flex items-center gap-1.5">
										<span
											className={
												done
													? "grid size-4 shrink-0 place-items-center rounded-full bg-[var(--color-success-soft)] text-[var(--color-success)]"
													: active
														? "grid size-4 shrink-0 place-items-center rounded-full bg-[var(--color-accent)] font-mono text-micro font-bold text-[var(--color-text-inverse)]"
														: "grid size-4 shrink-0 place-items-center rounded-full border border-[var(--color-border-default)] font-mono text-micro text-[var(--color-text-tertiary)]"
											}
										>
											{done ? <Check className="size-2.5" aria-hidden="true" /> : index + 1}
										</span>
										<span className={active ? "truncate text-caption font-semibold text-[var(--color-text-primary)]" : "truncate text-caption text-[var(--color-text-secondary)]"}>{t(meta.titleKey)}</span>
									</span>
									<span className="hidden truncate text-micro text-[var(--color-text-tertiary)] xl:block">{t(meta.descKey)}</span>
								</button>
							);
						})}
					</nav>

					<div className="mt-4 flex min-h-0 flex-1 flex-col overflow-hidden">
						{step === 0 && (
							<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
								<div className="flex flex-col gap-1">
									<span className="text-title font-semibold text-[var(--color-text-primary)]">{t("onboarding.welcome.heading")}</span>
									<span className="text-control leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.welcome.sub")}</span>
								</div>

								<div className="grid grid-cols-2 gap-2">
									<div className="flex flex-col gap-1.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
										<div className="flex items-center justify-between">
											<span className="flex items-center gap-1.5 text-caption font-medium text-[var(--color-text-primary)]">
												<Cpu className="size-3.5 text-[var(--color-text-secondary)]" aria-hidden="true" />
												{t("onboarding.welcome.runtimeTitle")}
											</span>
											{envReady ? <Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" /> : <Circle className="size-3 text-[var(--color-text-faint)]" aria-hidden="true" />}
										</div>
										<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{envReady ? (envStatus.piInstalled ? t("onboarding.welcome.runtimePiReady", { version: envStatus.piVersion ?? "" }) : t("onboarding.welcome.runtimeDshReady")) : t("onboarding.welcome.runtimeMissing")}</span>
										<span className="mt-auto text-micro text-[var(--color-text-tertiary)]">{t("onboarding.welcome.runtimeFootnote")}</span>
									</div>

									<div className="flex flex-col gap-1.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
										<div className="flex items-center justify-between">
											<span className="flex items-center gap-1.5 text-caption font-medium text-[var(--color-text-primary)]">
												<KeyRound className="size-3.5 text-[var(--color-text-secondary)]" aria-hidden="true" />
												{t("onboarding.welcome.providerTitle")}
											</span>
											{providerReady ? <Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" /> : <Circle className="size-3 text-[var(--color-text-faint)]" aria-hidden="true" />}
										</div>
										<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{providerReady ? t("onboarding.welcome.providerReady", { count: configuredProviders.length || 1 }) : t("onboarding.welcome.providerMissing")}</span>
										<span className="mt-auto text-micro text-[var(--color-text-tertiary)]">{t("onboarding.welcome.providerFootnote")}</span>
									</div>
								</div>

								<div className="flex flex-col gap-2 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
									<span className="text-caption font-semibold text-[var(--color-text-primary)]">{t("onboarding.welcome.planTitle")}</span>
									<div className="flex items-start gap-2 text-caption text-[var(--color-text-secondary)]">
										<span className="grid size-4 shrink-0 place-items-center rounded-full bg-[var(--color-accent)]/12 font-mono text-micro font-semibold text-[var(--color-accent)]">1</span>
										<span>{t("onboarding.welcome.plan1")}</span>
									</div>
									<div className="flex items-start gap-2 text-caption text-[var(--color-text-secondary)]">
										<span className="grid size-4 shrink-0 place-items-center rounded-full bg-[var(--color-accent)]/12 font-mono text-micro font-semibold text-[var(--color-accent)]">2</span>
										<span>{t("onboarding.welcome.plan2")}</span>
									</div>
									<div className="flex items-start gap-2 text-caption text-[var(--color-text-secondary)]">
										<span className="grid size-4 shrink-0 place-items-center rounded-full bg-[var(--color-accent)]/12 font-mono text-micro font-semibold text-[var(--color-accent)]">3</span>
										<span>{t("onboarding.welcome.plan3")}</span>
									</div>
								</div>
							</div>
						)}

						{step === 1 && <OnboardingEnvStep settings={settings} setSettings={setSettings} showToast={showToast} initialPiInstalled={envStatus.piInstalled} initialPiVersion={envStatus.piVersion} engine={engine} onEngineChange={setEngine} onStatusChange={handleEnvStatusChange} />}

						{step === 2 && <OnboardingProviderStep onConfigured={handleConfigured} showToast={showToast} configuredLabel={configuredLabel ?? (configuredProviders.length > 0 ? configuredProviders.join(" / ") : null)} />}

						{step === 3 && (
							<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
								<div className="flex flex-col gap-1">
									<span className="text-title font-semibold text-[var(--color-text-primary)]">{t("onboarding.ready.heading")}</span>
									<span className="text-control leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.ready.sub")}</span>
								</div>

								<div className="grid grid-cols-2 gap-2">
									<div className="flex flex-col gap-1 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
										<span className="flex items-center gap-1.5 text-micro text-[var(--color-text-tertiary)]">
											<Terminal className="size-3.5" aria-hidden="true" />
											{t("onboarding.ready.envTitle")}
										</span>
										<span className="truncate text-control font-semibold text-[var(--color-text-primary)]">{engineSummary}</span>
										<span className="text-micro text-[var(--color-text-secondary)]">{envReady ? t("onboarding.ready.envReady") : t("onboarding.ready.envPending")}</span>
									</div>
									<div className="flex flex-col gap-1 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
										<span className="flex items-center gap-1.5 text-micro text-[var(--color-text-tertiary)]">
											<KeyRound className="size-3.5" aria-hidden="true" />
											{t("onboarding.ready.providerTitle")}
										</span>
										<span className="truncate text-control font-semibold text-[var(--color-text-primary)]">{configuredLabel ?? (configuredProviders.length > 0 ? configuredProviders.join(" / ") : t("onboarding.ready.providerNone"))}</span>
										<span className="text-micro text-[var(--color-text-secondary)]">{providerReady ? t("onboarding.ready.providerReady") : t("onboarding.ready.providerPending")}</span>
									</div>
								</div>

								<div className="flex flex-col gap-2 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
									<span className="flex items-center gap-1.5 text-caption font-semibold text-[var(--color-text-primary)]">
										<Sparkles className="size-3.5" aria-hidden="true" />
										{t("onboarding.ready.shortcutsTitle")}
									</span>
									<div className="grid grid-cols-3 gap-1.5">
										{SHORTCUTS.map((item) => (
											<div key={item.key} className="flex flex-col gap-0.5 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2.5 py-2">
												<span className="font-mono text-caption font-semibold text-[var(--color-accent)]">{item.key}</span>
												<span className="text-caption font-medium text-[var(--color-text-primary)]">{t(item.titleKey)}</span>
												<span className="text-micro leading-relaxed text-[var(--color-text-tertiary)]">{t(item.descKey)}</span>
											</div>
										))}
									</div>
								</div>

								<div className="flex flex-wrap items-center gap-2">
									{onOpenProject && (
										<Button
											variant="secondary"
											size="sm"
											onClick={() => {
												onClose();
												onOpenProject();
											}}
										>
											<FolderOpen className="size-3.5" aria-hidden="true" />
											{t("onboarding.ready.openProject")}
										</Button>
									)}
									<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.ready.reopenHint")}</span>
								</div>
							</div>
						)}
					</div>

					<div className="mt-4 flex shrink-0 items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] pt-3">
						{step > 0 ? (
							<Button variant="ghost" size="sm" onClick={() => goStep((step - 1) as OnboardingStep)}>
								<ChevronLeft className="size-3.5" aria-hidden="true" />
								{t("onboarding.action.back")}
							</Button>
						) : (
							<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.welcome.skipHint")}</span>
						)}
						<div className="flex items-center gap-2">
							{step === 2 && !providerReady && <span className="hidden text-micro text-[var(--color-text-tertiary)] sm:inline">{t("onboarding.provider.notConfiguredHint")}</span>}
							<Button size="sm" disabled={"disabled" in primaryAction && primaryAction.disabled} onClick={primaryAction.run}>
								{primaryAction.label}
								{step < 3 ? <ChevronRight className="size-3.5" aria-hidden="true" /> : <Check className="size-3.5" aria-hidden="true" />}
							</Button>
						</div>
					</div>
				</div>

				{/* 右侧：1:1 真实界面特色实录（22s，4 段） */}
				<div className="hidden min-h-0 flex-col justify-center gap-3 overflow-y-auto border-l border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-6 py-6 lg:flex xl:px-9">
					<div className="flex items-center justify-between gap-2">
						<span className="text-caption font-semibold text-[var(--color-text-primary)]">{t("onboarding.reel.heading")}</span>
						<span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2 py-0.5 font-mono text-micro text-[var(--color-text-tertiary)]">
							{Math.round(ONBOARDING_REEL_DURATION)}s · {t("onboarding.reel.badge")}
						</span>
					</div>
					<OnboardingShowcaseReel chapter={demoIndex} reduceMotion={reduceMotion} onChapterChange={setDemoIndex} />
					<span className="text-micro leading-relaxed text-[var(--color-text-tertiary)]">{t("onboarding.reel.footnote")}</span>
				</div>
			</div>
		</div>
	);
}
