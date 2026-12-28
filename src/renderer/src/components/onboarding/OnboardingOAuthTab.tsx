import { useCallback, useEffect, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Check, Loader2, LogIn, RefreshCw } from "lucide-react";
import type { PiAuthProviderOption } from "../../../../shared/types/piAuth";
import { openProviderLoginAtom, providerLoginRequestAtom } from "../../atoms/providerLoginAtoms";
import { desktopApi as api } from "../../desktopApi";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { OnboardingScrollArea } from "./OnboardingScrollArea";
import type { OnboardingProviderTabProps } from "./OnboardingTokenDanceTab";

const PREFERRED_IDS = ["anthropic", "openai", "google", "github-copilot", "kimi-coding", "minimax", "qwen", "zai"];

/** 引导供应商 Tab 3：官方 OAuth / 订阅登录（复用 pi-auth 既有登录弹框，不复制状态机）。 */
export function OnboardingOAuthTab({ onConfigured }: OnboardingProviderTabProps) {
	const [providers, setProviders] = useState<PiAuthProviderOption[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const openLogin = useSetAtom(openProviderLoginAtom);
	const request = useAtomValue(providerLoginRequestAtom);
	const wasOpenRef = useRef(request.open);
	const lastReportedRef = useRef<string>("");

	const load = useCallback(async (silent = false) => {
		if (!silent) setLoading(true);
		try {
			const result = await api.piAuth.listProviders();
			if (!result.ok) {
				if (!silent) setError(result.error);
				return;
			}
			setError(null);
			setProviders(result.list.providers);
		} catch (err) {
			if (!silent) setError(err instanceof Error ? err.message : String(err));
		} finally {
			if (!silent) setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	// 登录弹框关闭后回读凭据，并把已登录供应商同步给外层引导汇总
	useEffect(() => {
		const wasOpen = wasOpenRef.current;
		wasOpenRef.current = request.open;
		if (wasOpen && !request.open) {
			void load(true).then(() => undefined);
		}
	}, [request.open, load]);

	const loggedIn = providers.filter((provider) => Boolean(provider.credential));
	const loginable = providers.filter((provider) => Boolean(provider.oauth) || provider.apiKey?.canLogin === true);
	const ordered = loginable.toSorted((a, b) => {
		const ai = PREFERRED_IDS.indexOf(a.id);
		const bi = PREFERRED_IDS.indexOf(b.id);
		if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
		return a.name.localeCompare(b.name);
	});
	const visible = ordered.slice(0, 10);

	useEffect(() => {
		if (loggedIn.length === 0) return;
		const names = loggedIn.map((provider) => provider.name || provider.id).join(" / ");
		if (lastReportedRef.current === names) return;
		lastReportedRef.current = names;
		onConfigured(t("onboarding.provider.oauth.configuredLabel", { providers: names }));
	}, [loggedIn, onConfigured]);

	return (
		<OnboardingScrollArea>
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-1">
					<span className="text-body font-semibold text-[var(--color-text-primary)]">{t("onboarding.provider.oauth.title")}</span>
					<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.provider.oauth.desc")}</span>
				</div>
				<Button variant="ghost" size="sm" disabled={loading} onClick={() => void load()}>
					<RefreshCw className="size-3.5" aria-hidden="true" />
					{t("onboarding.provider.oauth.refresh")}
				</Button>
			</div>

			{loggedIn.length > 0 && (
				<div className="flex flex-col gap-1.5 rounded-[10px] border border-[var(--color-success)]/25 bg-[var(--color-success-soft)] px-3 py-2">
					<span className="text-caption font-medium text-[var(--color-text-primary)]">{t("onboarding.provider.oauth.loggedInTitle", { count: loggedIn.length })}</span>
					<div className="flex flex-wrap gap-1.5">
						{loggedIn.map((provider) => (
							<span key={provider.id} className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2 py-0.5 text-micro text-[var(--color-text-primary)]">
								<Check className="size-3 text-[var(--color-success)]" aria-hidden="true" />
								{provider.name || provider.id}
							</span>
						))}
					</div>
				</div>
			)}

			{loading ? (
				<div className="flex items-center justify-center gap-2 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] py-8 text-caption text-[var(--color-text-secondary)]">
					<Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" />
					{t("onboarding.provider.oauth.loading")}
				</div>
			) : error ? (
				<div className="rounded-[8px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-soft)] px-2.5 py-1.5 text-caption break-words text-[var(--color-danger)]">{error}</div>
			) : visible.length === 0 ? (
				<div className="rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-3 py-4 text-caption text-[var(--color-text-secondary)]">{t("onboarding.provider.oauth.empty")}</div>
			) : (
				<div className="grid grid-cols-2 gap-1.5">
					{visible.map((provider) => (
						<div key={provider.id} className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2.5 py-2">
							<div className="flex min-w-0 flex-col">
								<span className="truncate text-control font-medium text-[var(--color-text-primary)]">{provider.name || provider.id}</span>
								<span className="truncate text-micro text-[var(--color-text-tertiary)]">{provider.oauth ? provider.oauth.label : (provider.apiKey?.name ?? provider.id)}</span>
							</div>
							<Button variant={provider.credential ? "ghost" : "secondary"} size="sm" className="shrink-0" onClick={() => openLogin({ providerId: provider.id, method: provider.oauth ? "oauth" : "api_key" })}>
								{provider.credential ? <Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" /> : <LogIn className="size-3.5" aria-hidden="true" />}
								{provider.credential ? t("onboarding.provider.oauth.relogin") : provider.oauth ? t("onboarding.provider.oauth.loginCta") : t("onboarding.provider.oauth.apiKeyCta")}
							</Button>
						</div>
					))}
				</div>
			)}

			<span className="text-micro leading-relaxed text-[var(--color-text-tertiary)]">{t("onboarding.provider.oauth.footnote")}</span>
		</OnboardingScrollArea>
	);
}
