import { useState } from "react";
import { Check, CreditCard, Globe, KeyRound, ShieldCheck } from "lucide-react";
import { t, type TranslationKey } from "../../i18n";
import type { OnboardingProviderTab } from "../../utils/onboardingLogic";
import type { NoticeKind } from "../../utils/notice";
import { OnboardingOfficialApiTab } from "./OnboardingOfficialApiTab";
import { OnboardingOAuthTab } from "./OnboardingOAuthTab";
import { OnboardingRelayTab } from "./OnboardingRelayTab";
import { OnboardingTokenDanceTab } from "./OnboardingTokenDanceTab";

export interface OnboardingProviderStepProps {
	onConfigured: (label: string) => void;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	configuredLabel: string | null;
}

const TABS: ReadonlyArray<{ id: OnboardingProviderTab; labelKey: TranslationKey; descKey: TranslationKey; Icon: typeof ShieldCheck }> = [
	{ id: "tokendance", labelKey: "onboarding.provider.tab.tokendance", descKey: "onboarding.provider.tab.tokendanceDesc", Icon: ShieldCheck },
	{ id: "official", labelKey: "onboarding.provider.tab.official", descKey: "onboarding.provider.tab.officialDesc", Icon: KeyRound },
	{ id: "oauth", labelKey: "onboarding.provider.tab.oauth", descKey: "onboarding.provider.tab.oauthDesc", Icon: Globe },
	{ id: "relay", labelKey: "onboarding.provider.tab.relay", descKey: "onboarding.provider.tab.relayDesc", Icon: CreditCard },
];

/** 引导第 3 步：配置模型供应商（TokenDance → 官方 API → 官方登录 → API 中转站，顺序固定）。 */
export function OnboardingProviderStep({ onConfigured, showToast, configuredLabel }: OnboardingProviderStepProps) {
	const [tab, setTab] = useState<OnboardingProviderTab>("tokendance");

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
			<div className="grid shrink-0 grid-cols-4 gap-1 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-1">
				{TABS.map((item) => {
					const active = tab === item.id;
					return (
						<button
							key={item.id}
							type="button"
							onClick={() => setTab(item.id)}
							className={
								active
									? "flex flex-col items-start gap-0.5 rounded-[7px] border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-2.5 py-2 text-left shadow-[var(--shadow-card)]"
									: "flex flex-col items-start gap-0.5 rounded-[7px] border border-transparent px-2.5 py-2 text-left hover:bg-[var(--color-bg-muted)]"
							}
						>
							<span className="flex w-full items-center justify-between gap-1">
								<span className="flex min-w-0 items-center gap-1.5">
									<item.Icon className={active ? "size-3.5 shrink-0 text-[var(--color-accent)]" : "size-3.5 shrink-0 text-[var(--color-text-tertiary)]"} aria-hidden="true" />
									<span className={active ? "truncate text-caption font-semibold text-[var(--color-text-primary)]" : "truncate text-caption font-medium text-[var(--color-text-secondary)]"}>{t(item.labelKey)}</span>
								</span>
								{active && item.id === "tokendance" && <span className="size-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" aria-hidden="true" />}
							</span>
							<span className="hidden truncate text-micro text-[var(--color-text-tertiary)] xl:block">{t(item.descKey)}</span>
						</button>
					);
				})}
			</div>

			{configuredLabel && (
				<div className="flex shrink-0 items-center gap-2 rounded-[8px] border border-[var(--color-success)]/25 bg-[var(--color-success-soft)] px-2.5 py-1.5 text-caption text-[var(--color-text-primary)]">
					<Check className="size-3.5 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
					<span className="min-w-0 truncate">{t("onboarding.provider.configuredBanner", { label: configuredLabel })}</span>
				</div>
			)}

			<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
				{tab === "tokendance" && <OnboardingTokenDanceTab onConfigured={onConfigured} showToast={showToast} />}
				{tab === "official" && <OnboardingOfficialApiTab onConfigured={onConfigured} showToast={showToast} />}
				{tab === "oauth" && <OnboardingOAuthTab onConfigured={onConfigured} showToast={showToast} />}
				{tab === "relay" && <OnboardingRelayTab onConfigured={onConfigured} showToast={showToast} />}
			</div>
		</div>
	);
}
