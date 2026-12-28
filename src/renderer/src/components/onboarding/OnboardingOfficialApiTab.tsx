import { useCallback, useState } from "react";
import { Check, ExternalLink, KeyRound, Loader2 } from "lucide-react";
import { desktopApi as api } from "../../desktopApi";
import { t } from "../../i18n";
import { coerceAuthFile, mergeAuthKeyEntry, ONBOARDING_OFFICIAL_PRESETS, type OnboardingOfficialPreset } from "../../utils/onboardingLogic";
import { Button } from "../ui-shadcn/button";
import { Input } from "../ui-shadcn/input";
import { OnboardingScrollArea } from "./OnboardingScrollArea";
import type { OnboardingProviderTabProps } from "./OnboardingTokenDanceTab";

/** 引导供应商 Tab 2：官方直连 API（DeepSeek / OpenAI / Anthropic / Gemini / OpenRouter 等）写入 auth.json。 */
export function OnboardingOfficialApiTab({ onConfigured, showToast }: OnboardingProviderTabProps) {
	const [selectedId, setSelectedId] = useState<string>(ONBOARDING_OFFICIAL_PRESETS[0]?.id ?? "deepseek");
	const [apiKey, setApiKey] = useState("");
	const [saving, setSaving] = useState(false);
	const [savedName, setSavedName] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const preset: OnboardingOfficialPreset = ONBOARDING_OFFICIAL_PRESETS.find((item) => item.id === selectedId) ?? ONBOARDING_OFFICIAL_PRESETS[0];

	const selectPreset = (id: string) => {
		setSelectedId(id);
		setError(null);
		setSavedName(null);
	};

	const save = useCallback(async () => {
		const key = apiKey.trim();
		if (!key) {
			setError(t("onboarding.provider.official.keyRequired"));
			return;
		}
		setSaving(true);
		setError(null);
		try {
			const authRes = await api.config.getAuth();
			const merged = mergeAuthKeyEntry(coerceAuthFile(authRes.parsed), preset.id, key);
			const saveRes = await api.config.saveAuth(merged);
			if (!saveRes.valid) {
				setError(saveRes.error ?? t("onboarding.provider.official.saveFailed"));
				return;
			}
			setSavedName(preset.name);
			setApiKey("");
			onConfigured(`${preset.name} ${t("onboarding.provider.official.configuredSuffix")}`);
			showToast(t("onboarding.provider.official.savedToast", { provider: preset.name }), 3000);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}, [apiKey, onConfigured, preset, showToast]);

	return (
		<OnboardingScrollArea>
			<div className="flex flex-col gap-1">
				<span className="text-body font-semibold text-[var(--color-text-primary)]">{t("onboarding.provider.official.title")}</span>
				<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.provider.official.desc")}</span>
			</div>

			<div className="grid grid-cols-2 gap-1">
				{ONBOARDING_OFFICIAL_PRESETS.map((item) => (
					<button
						key={item.id}
						type="button"
						onClick={() => selectPreset(item.id)}
						className={
							item.id === preset.id
								? "flex flex-col gap-0.5 rounded-[8px] border-[1.5px] border-[var(--color-accent)] bg-[var(--color-bg-page-raised)] px-2.5 py-1.5 text-left"
								: "flex flex-col gap-0.5 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2.5 py-1.5 text-left hover:border-[var(--color-border-default)]"
						}
					>
						<span className="flex items-center justify-between gap-1.5 text-control font-medium text-[var(--color-text-primary)]">
							<span className="truncate">{item.name}</span>
							{item.dshMigratable && <span className="shrink-0 rounded-xs bg-[var(--color-bg-muted)] px-1 py-0.5 text-micro text-[var(--color-text-tertiary)]">DSH</span>}
						</span>
						<span className="truncate font-mono text-micro text-[var(--color-text-tertiary)]">{item.id}</span>
					</button>
				))}
			</div>

			<div className="flex flex-col gap-2 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-2.5">
				<div className="flex items-center justify-between gap-2">
					<span className="text-caption font-medium text-[var(--color-text-primary)]">{t(preset.subKey)}</span>
					<Button variant="ghost" size="sm" onClick={() => void api.app.openExternal(preset.docsUrl, true).catch(() => undefined)}>
						<ExternalLink className="size-3.5" aria-hidden="true" />
						{t("onboarding.provider.official.getKey")}
					</Button>
				</div>
				<div className="flex items-center gap-1.5">
					<Input value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={preset.placeholder} type="password" autoComplete="off" className="h-8 min-w-0 flex-1 font-mono" onKeyDown={(event) => event.key === "Enter" && void save()} />
					<Button size="sm" disabled={saving || !apiKey.trim()} onClick={() => void save()}>
						{saving ? <Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" /> : <KeyRound className="size-3.5" aria-hidden="true" />}
						{t("onboarding.provider.official.saveCta")}
					</Button>
				</div>
				<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.provider.official.storageHint")}</span>
			</div>

			{savedName && (
				<div className="flex items-center gap-2 rounded-[10px] border border-[var(--color-success)]/25 bg-[var(--color-success-soft)] px-2.5 py-1.5 text-caption text-[var(--color-text-primary)]">
					<Check className="size-4 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
					<span>{t("onboarding.provider.official.savedCard", { provider: savedName })}</span>
				</div>
			)}
			{error && <div className="rounded-[8px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-soft)] px-2.5 py-1.5 text-caption break-words text-[var(--color-danger)]">{error}</div>}
		</OnboardingScrollArea>
	);
}
