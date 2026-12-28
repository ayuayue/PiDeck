import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import type { FetchedModel } from "../../../../shared/types";
import { desktopApi as api } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { deriveRelayProviderName, listModelProviderNames, mergeModelProviderIntoRaw, pickRecommendedFetchedModels } from "../../utils/onboardingLogic";
import { Button } from "../ui-shadcn/button";
import { Input } from "../ui-shadcn/input";
import { VirtualStack } from "../ui-shadcn/virtual-stack";
import { OnboardingScrollArea } from "./OnboardingScrollArea";
import type { OnboardingProviderTabProps } from "./OnboardingTokenDanceTab";

const PROTOCOLS = [
	{ id: "openai-completions", labelKey: "onboarding.provider.relay.proto.openaiCompletions" },
	{ id: "anthropic-messages", labelKey: "onboarding.provider.relay.proto.anthropic" },
	{ id: "openai-responses", labelKey: "onboarding.provider.relay.proto.openaiResponses" },
	{ id: "google-generative-ai", labelKey: "onboarding.provider.relay.proto.google" },
] as const satisfies ReadonlyArray<{ id: string; labelKey: TranslationKey }>;

/** 引导供应商 Tab 4：API 中转站（拉取真实模型列表 → 选择模型 → 真实 pi 探针测试 → 写入 models.json）。 */
export function OnboardingRelayTab({ onConfigured, showToast }: OnboardingProviderTabProps) {
	const [url, setUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [protocol, setProtocol] = useState<string>("openai-completions");
	const [existingNames, setExistingNames] = useState<string[]>([]);
	const [models, setModels] = useState<FetchedModel[]>([]);
	const modelScrollRef = useRef<HTMLDivElement>(null);
	// 同一组内按模型名宽度自动换行，虚拟栈测量整组高度，选中标记改变换行时也能重新定位。
	const modelGroups = useMemo(() => {
		const groups: FetchedModel[][] = [];
		const groupSize = 8;
		for (let i = 0; i < models.length; i += groupSize) groups.push(models.slice(i, i + groupSize));
		return groups;
	}, [models]);
	const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
	const [manualModel, setManualModel] = useState("");
	const [fetching, setFetching] = useState(false);
	const [testing, setTesting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [savedLabel, setSavedLabel] = useState<string | null>(null);
	const [canForceSave, setCanForceSave] = useState(false);

	useEffect(() => {
		void api.config
			.getModels()
			.then((res) => setExistingNames(listModelProviderNames(res.parsed)))
			.catch(() => undefined);
	}, []);

	const providerName = useMemo(() => deriveRelayProviderName(url, existingNames), [existingNames, url]);
	const selectedModels = useMemo(() => models.filter((model) => selectedIds.has(model.id)), [models, selectedIds]);

	const toggleModel = (id: string) => {
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
		setCanForceSave(false);
	};

	const fetchModels = useCallback(async () => {
		const baseUrl = url.trim();
		const key = apiKey.trim();
		if (!baseUrl || !key) {
			setError(t("onboarding.provider.relay.urlKeyRequired"));
			return;
		}
		setFetching(true);
		setError(null);
		setCanForceSave(false);
		try {
			const res = await api.config.fetchModels(baseUrl, key, protocol, undefined, "follow");
			if (!res.success || !res.models || res.models.length === 0) {
				setError(res.error ?? t("onboarding.provider.relay.fetchEmpty"));
				return;
			}
			if (res.suggestedBaseUrl && res.suggestedBaseUrl !== baseUrl) setUrl(res.suggestedBaseUrl);
			setModels(res.models);
			setSelectedIds(new Set(pickRecommendedFetchedModels(res.models, 5)));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setFetching(false);
		}
	}, [apiKey, protocol, url]);

	const addManualModel = useCallback(() => {
		const id = manualModel.trim();
		if (!id) return;
		setModels((prev) => (prev.some((m) => m.id === id) ? prev : [...prev, { id, name: id }]));
		setSelectedIds((prev) => new Set(prev).add(id));
		setManualModel("");
		setCanForceSave(false);
	}, [manualModel]);

	const saveRelay = useCallback(
		async (skipTest: boolean) => {
			const baseUrl = url.trim();
			const key = apiKey.trim();
			if (!baseUrl || !key) {
				setError(t("onboarding.provider.relay.urlKeyRequired"));
				return;
			}
			if (selectedModels.length === 0) {
				setError(t("onboarding.provider.relay.modelsRequired"));
				return;
			}
			setTesting(true);
			setError(null);
			setCanForceSave(false);
			try {
				const modelsRes = await api.config.getModels();
				const names = listModelProviderNames(modelsRes.parsed);
				const name = deriveRelayProviderName(baseUrl, names);
				const providerConfig = {
					baseUrl,
					api: protocol,
					apiKey: key,
					models: selectedModels.map((model) => ({
						id: model.id,
						name: model.name ?? model.id,
						...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
						...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
						...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
					})),
				};
				if (!skipTest) {
					const probe = await api.config.testProvider(name, selectedModels[0].id, providerConfig, key, "follow");
					if (!probe.success) {
						setError(probe.error ?? t("onboarding.provider.relay.testFailed"));
						setCanForceSave(true);
						return;
					}
				}
				const merged = mergeModelProviderIntoRaw(modelsRes.parsed, name, providerConfig);
				const saveRes = await api.config.saveModels(merged);
				if (!saveRes.valid) {
					setError(saveRes.error ?? t("onboarding.provider.relay.saveFailed"));
					return;
				}
				setExistingNames(names.includes(name) ? names : [...names, name]);
				const label = t("onboarding.provider.relay.configuredLabel", { name, count: selectedModels.length });
				setSavedLabel(label);
				onConfigured(label);
				showToast(t("onboarding.provider.relay.savedToast", { name, count: selectedModels.length }), 3200);
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				setTesting(false);
			}
		},
		[apiKey, onConfigured, protocol, selectedModels, showToast, url],
	);

	return (
		<OnboardingScrollArea>
			<div className="flex flex-col gap-1">
				<span className="text-body font-semibold text-[var(--color-text-primary)]">{t("onboarding.provider.relay.title")}</span>
				<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{t("onboarding.provider.relay.desc")}</span>
			</div>

			<div className="flex flex-col gap-2 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
				<div className="grid grid-cols-[1fr_1fr] gap-1.5">
					<Input value={url} onChange={(event) => setUrl(event.target.value)} placeholder={t("onboarding.provider.relay.urlPlaceholder")} className="h-8 min-w-0 font-mono" />
					<Input value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={t("onboarding.provider.relay.keyPlaceholder")} type="password" autoComplete="off" className="h-8 min-w-0 font-mono" />
				</div>
				<div className="flex flex-wrap items-center gap-1">
					{PROTOCOLS.map((item) => (
						<button
							key={item.id}
							type="button"
							onClick={() => setProtocol(item.id)}
							className={
								protocol === item.id
									? "inline-flex h-8 items-center rounded-[6px] border border-[var(--color-accent)] bg-[var(--color-accent)]/10 px-2 text-micro font-medium text-[var(--color-text-primary)]"
									: "inline-flex h-8 items-center rounded-[6px] border border-[var(--color-border-subtle)] px-2 text-micro text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-muted)]"
							}
						>
							{t(item.labelKey)}
						</button>
					))}
				</div>
				<div className="flex items-center justify-between gap-2">
					<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.provider.relay.nameHint", { name: providerName })}</span>
					<Button size="sm" disabled={fetching || testing} onClick={() => void fetchModels()}>
						{fetching ? <Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" /> : <RefreshCw className="size-3.5" aria-hidden="true" />}
						{t("onboarding.provider.relay.fetchCta")}
					</Button>
				</div>
			</div>

			<div className="flex flex-col gap-2 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-3">
				<div className="flex items-center justify-between">
					<span className="text-caption font-medium text-[var(--color-text-primary)]">{t("onboarding.provider.relay.modelsTitle", { selected: selectedModels.length, total: models.length })}</span>
					<div className="flex items-center gap-1">
						<Input value={manualModel} onChange={(event) => setManualModel(event.target.value)} placeholder={t("onboarding.provider.relay.manualPlaceholder")} className="h-8 w-[150px] font-mono text-micro" onKeyDown={(event) => event.key === "Enter" && addManualModel()} />
						<Button variant="ghost" size="sm" disabled={!manualModel.trim()} onClick={addManualModel}>
							<Plus className="size-3.5" aria-hidden="true" />
							{t("onboarding.provider.relay.addManual")}
						</Button>
					</div>
				</div>
				{models.length === 0 ? (
					<span className="rounded-[8px] border border-dashed border-[var(--color-border-default)] px-2.5 py-3 text-center text-caption text-[var(--color-text-tertiary)]">{t("onboarding.provider.relay.modelsEmpty")}</span>
				) : (
					<div ref={modelScrollRef} className="flex max-h-[132px] flex-wrap gap-1 overflow-y-auto">
						<VirtualStack
							scrollRef={modelScrollRef}
							items={modelGroups}
							getKey={(group) => group[0].id}
							minRows={2}
							estimateHeight={96}
							rowClassName="flex flex-wrap gap-1 pb-1"
							renderItem={(group) =>
								group.map((model) => {
									const active = selectedIds.has(model.id);
									return (
										<button
											key={model.id}
											type="button"
											aria-pressed={active}
											onClick={() => toggleModel(model.id)}
											className={
												active
													? "inline-flex items-center gap-1 rounded-[6px] border border-[var(--color-accent)] bg-[var(--color-accent)]/10 px-2 py-1 font-mono text-micro text-[var(--color-text-primary)]"
													: "inline-flex items-center gap-1 rounded-[6px] border border-[var(--color-border-subtle)] px-2 py-1 font-mono text-micro text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-muted)]"
											}
										>
											{active && <Check className="size-3" aria-hidden="true" />}
											<span className="break-all">{model.id}</span>
										</button>
									);
								})
							}
						/>
					</div>
				)}
			</div>

			{error && <div className="rounded-[8px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-soft)] px-2.5 py-1.5 text-caption break-words text-[var(--color-danger)]">{error}</div>}

			{savedLabel && (
				<div className="flex items-center gap-2 rounded-[10px] border border-[var(--color-success)]/25 bg-[var(--color-success-soft)] px-3 py-2 text-caption text-[var(--color-text-primary)]">
					<Check className="size-4 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
					<span>{savedLabel}</span>
				</div>
			)}

			<div className="flex flex-wrap items-center gap-2">
				<Button size="sm" disabled={testing || fetching || selectedModels.length === 0} onClick={() => void saveRelay(false)}>
					{testing ? <Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" /> : <ShieldCheck className="size-3.5" aria-hidden="true" />}
					{testing ? t("onboarding.provider.relay.testingCta") : t("onboarding.provider.relay.saveCta")}
				</Button>
				{canForceSave && (
					<Button variant="secondary" size="sm" disabled={testing} onClick={() => void saveRelay(true)}>
						{t("onboarding.provider.relay.saveWithoutTest")}
					</Button>
				)}
				<span className="text-micro text-[var(--color-text-tertiary)]">{testing ? t("onboarding.provider.relay.testingHint") : t("onboarding.provider.relay.footnote")}</span>
			</div>
		</OnboardingScrollArea>
	);
}
