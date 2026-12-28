import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ExternalLink, KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { desktopApi as api } from "../../desktopApi";
import { t } from "../../i18n";
import type { NoticeKind } from "../../utils/notice";
import { Button } from "../ui-shadcn/button";
import { OnboardingScrollArea } from "./OnboardingScrollArea";
import { Input } from "../ui-shadcn/input";

export interface OnboardingProviderTabProps {
	onConfigured: (label: string) => void;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
}

type TdPhase = "idle" | "waiting" | "installing" | "manual" | "done";

/** 引导供应商 Tab 1：TokenDance 一键授权（本地回环 PKCE）并写入 Pi models.json + DSH。 */
export function OnboardingTokenDanceTab({ onConfigured, showToast }: OnboardingProviderTabProps) {
	const [phase, setPhase] = useState<TdPhase>("idle");
	const [error, setError] = useState<string | null>(null);
	const [flow, setFlow] = useState<{ flowId: string; authUrl: string } | null>(null);
	const [code, setCode] = useState("");
	const [pastedKey, setPastedKey] = useState("");
	const [catalogCount, setCatalogCount] = useState<number | null>(null);
	const [installedCount, setInstalledCount] = useState<number | null>(null);
	const [manualOpen, setManualOpen] = useState(false);
	const flowRef = useRef<string | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (flowRef.current) {
				void api.config.tokendanceAuthCancel(flowRef.current).catch(() => undefined);
				flowRef.current = null;
			}
		};
	}, []);

	useEffect(() => {
		void api.config
			.getTokendanceModels(false)
			.then((res) => {
				if (mountedRef.current) setCatalogCount(res.models.length);
			})
			.catch(() => undefined);
	}, []);

	const installWithKey = useCallback(
		async (apiKey: string) => {
			setPhase("installing");
			setError(null);
			try {
				const result = await api.config.installTokendance(apiKey);
				if (!mountedRef.current) return;
				if (!result.ok) {
					setPhase("manual");
					setManualOpen(true);
					setError(result.error ?? t("onboarding.provider.td.installFailed"));
					return;
				}
				setInstalledCount(result.modelCount);
				setPhase("done");
				flowRef.current = null;
				setFlow(null);
				setCode("");
				setPastedKey("");
				const label = t("onboarding.provider.td.configuredLabel", { count: result.modelCount });
				onConfigured(label);
				showToast(t("onboarding.provider.td.savedToast", { count: result.modelCount }), 3200);
			} catch (err) {
				if (!mountedRef.current) return;
				setPhase("manual");
				setManualOpen(true);
				setError(err instanceof Error ? err.message : String(err));
			}
		},
		[onConfigured, showToast],
	);

	const startOAuth = useCallback(async () => {
		setError(null);
		setPhase("waiting");
		try {
			const start = await api.config.tokendanceAuthStart("callback");
			if (!mountedRef.current) {
				if (start.ok) void api.config.tokendanceAuthCancel(start.flowId).catch(() => undefined);
				return;
			}
			if (!start.ok) {
				setPhase("manual");
				setManualOpen(true);
				setError(start.error);
				return;
			}
			setFlow({ flowId: start.flowId, authUrl: start.authUrl });
			flowRef.current = start.flowId;
			if (start.mode === "headless") {
				setPhase("manual");
				setManualOpen(true);
				setError(start.fallbackReason ? `${t("config.tokendance.headlessFallback")}（${start.fallbackReason}）` : t("config.tokendance.headlessFallback"));
				return;
			}
			flowRef.current = start.flowId;
			void api.app.openExternal(start.authUrl, true).catch(() => undefined);
			const exchanged = await api.config.tokendanceAuthAwait(start.flowId);
			if (!mountedRef.current) return;
			if (!exchanged.ok) {
				setPhase("manual");
				setManualOpen(true);
				setError(exchanged.error);
				return;
			}
			flowRef.current = null;
			await installWithKey(exchanged.key);
		} catch (err) {
			if (!mountedRef.current) return;
			setPhase("manual");
			setManualOpen(true);
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [installWithKey]);

	const exchangeCode = useCallback(async () => {
		const trimmed = code.trim();
		if (!trimmed || !flow) return;
		setError(null);
		setPhase("installing");
		try {
			const result = await api.config.tokendanceAuthExchange(flow.flowId, trimmed);
			if (!result.ok) {
				setPhase("manual");
				setError(result.error);
				return;
			}
			flowRef.current = null;
			await installWithKey(result.key);
		} catch (err) {
			setPhase("manual");
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [code, flow, installWithKey]);

	const applyPastedKey = useCallback(async () => {
		const trimmed = pastedKey.trim();
		if (!trimmed) return;
		await installWithKey(trimmed);
	}, [installWithKey, pastedKey]);

	const busy = phase === "waiting" || phase === "installing";

	return (
		<OnboardingScrollArea>
			<div className="flex items-start justify-between gap-3">
				<div className="flex min-w-0 flex-col gap-1">
					<span className="text-body font-semibold text-[var(--color-text-primary)]">{t("onboarding.provider.td.title")}</span>
					<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.provider.td.desc")}</span>
				</div>
				<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-accent)]/10 px-2 py-0.5 text-micro font-medium text-[var(--color-accent)]">{t("onboarding.provider.recommended")}</span>
			</div>

			<div className="grid gap-1.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
				<span className="flex items-start gap-1.5 text-caption text-[var(--color-text-secondary)]">
					<span className="mt-1.5 size-1 shrink-0 rounded-full bg-[var(--color-accent)]" aria-hidden="true" />
					{t("config.tokendance.advantageOne")}
				</span>
				<span className="flex items-start gap-1.5 text-caption text-[var(--color-text-secondary)]">
					<span className="mt-1.5 size-1 shrink-0 rounded-full bg-[var(--color-accent)]" aria-hidden="true" />
					{t("config.tokendance.advantageTwo")}
				</span>
				<span className="flex items-start gap-1.5 text-caption text-[var(--color-text-secondary)]">
					<span className="mt-1.5 size-1 shrink-0 rounded-full bg-[var(--color-accent)]" aria-hidden="true" />
					{t("config.tokendance.advantageCredit")}
				</span>
				<span className="mt-1 rounded-[6px] bg-[var(--color-bg-muted)] px-2 py-1.5 text-micro text-[var(--color-text-tertiary)]">{catalogCount !== null ? t("onboarding.provider.td.catalogHint", { count: catalogCount }) : t("config.tokendance.installWrites")}</span>
			</div>

			{phase === "done" && (
				<div className="flex items-center gap-2.5 rounded-[10px] border border-[var(--color-success)]/25 bg-[var(--color-success-soft)] px-3 py-2.5">
					<span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--color-bg-panel)] text-[var(--color-success)]">
						<Check className="size-4" aria-hidden="true" />
					</span>
					<div className="flex min-w-0 flex-1 flex-col">
						<span className="text-control font-semibold text-[var(--color-text-primary)]">{t("onboarding.provider.td.doneTitle")}</span>
						<span className="text-caption text-[var(--color-text-secondary)]">{t("onboarding.provider.td.doneDesc", { count: installedCount ?? 0 })}</span>
					</div>
					<Button variant="ghost" size="sm" onClick={() => setPhase("idle")}>
						{t("onboarding.provider.td.updateKey")}
					</Button>
				</div>
			)}

			{phase !== "done" && (
				<div className="flex flex-wrap items-center gap-2">
					<Button size="sm" disabled={busy} onClick={() => void startOAuth()}>
						{busy ? <Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" /> : <ShieldCheck className="size-3.5" aria-hidden="true" />}
						{phase === "waiting" ? t("onboarding.provider.td.waitingBrowser") : phase === "installing" ? t("onboarding.provider.td.writing") : t("onboarding.provider.td.oauthCta")}
					</Button>
					<Button variant="ghost" size="sm" onClick={() => void api.app.openExternal("https://tokendance.space/", true).catch(() => undefined)}>
						<ExternalLink className="size-3.5" aria-hidden="true" />
						{t("onboarding.provider.td.openSite")}
					</Button>
					<Button variant="ghost" size="sm" disabled={busy} onClick={() => setManualOpen((v) => !v)}>
						<KeyRound className="size-3.5" aria-hidden="true" />
						{t("onboarding.provider.td.manualToggle")}
					</Button>
				</div>
			)}

			{phase === "waiting" && (
				<div className="flex items-center gap-2 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2.5 py-2 text-caption text-[var(--color-text-secondary)]">
					<Loader2 className="size-3.5 shrink-0 animate-pideck-spin text-[var(--color-accent)]" aria-hidden="true" />
					<span>{t("onboarding.provider.td.waitingHint")}</span>
				</div>
			)}

			{error && <div className="rounded-[8px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-soft)] px-2.5 py-1.5 text-caption break-words text-[var(--color-danger)]">{error}</div>}

			{(manualOpen || phase === "manual") && phase !== "done" && (
				<div className="flex flex-col gap-2.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
					<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.provider.td.manualHint")}</span>
					{flow && (
						<div className="flex flex-col gap-1.5">
							<div className="flex items-center justify-between gap-2">
								<span className="text-caption text-[var(--color-text-secondary)]">{t("onboarding.provider.td.codeLabel")}</span>
								<Button variant="ghost" size="sm" onClick={() => void api.app.openExternal(flow.authUrl, true).catch(() => undefined)}>
									<ExternalLink className="size-3.5" aria-hidden="true" />
									{t("config.tokendance.oauthReopen")}
								</Button>
							</div>
							<div className="flex items-center gap-1.5">
								<Input value={code} onChange={(event) => setCode(event.target.value)} placeholder={t("config.tokendance.oauthCodePlaceholder")} className="h-8 min-w-0 flex-1 font-mono" />
								<Button variant="secondary" size="sm" disabled={!code.trim() || busy} onClick={() => void exchangeCode()}>
									{t("config.tokendance.oauthExchange")}
								</Button>
							</div>
						</div>
					)}
					<div className="flex flex-col gap-1.5">
						<span className="text-caption text-[var(--color-text-secondary)]">{t("config.tokendance.keyOptionPaste")}</span>
						<div className="flex items-center gap-1.5">
							<Input value={pastedKey} onChange={(event) => setPastedKey(event.target.value)} placeholder={t("config.tokendance.keyPastePlaceholder")} type="password" className="h-8 min-w-0 flex-1 font-mono" />
							<Button variant="secondary" size="sm" disabled={!pastedKey.trim() || busy} onClick={() => void applyPastedKey()}>
								{t("config.tokendance.keyApply")}
							</Button>
						</div>
					</div>
				</div>
			)}
		</OnboardingScrollArea>
	);
}
