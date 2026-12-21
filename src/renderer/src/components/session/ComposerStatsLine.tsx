import { memo, useEffect, useState, type ReactNode } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Ellipsis, Settings2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../ui-shadcn/popover";
import { ComposerStatsSummary } from "./ComposerStatsSummary";
import { t } from "../../i18n";
import type { AgentBackend, AgentRuntimeState, TpsDisplayMode } from "../../../../shared/types";
import type { ProviderUsageSource } from "../../../../shared/types/providerUsage";
import { COMPOSER_METRIC_IDS, toggleHiddenComposerMetric, type ComposerMetricId } from "../../../../shared/composerMetrics";
import { hiddenComposerMetricsAtom } from "../../atoms/composer-metrics-atoms";
import { tpsDisplayModeAtom } from "../../atoms/tps-atoms";
import { desktopApi } from "../../desktopApi";
import { showNotice } from "../../utils/notice";
import { buildTpsDisplay } from "../../utils/tpsDisplay";
import { cn } from "../../lib/utils";
import { Button } from "../ui-shadcn/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import { formatDuration } from "./TimelineFormat";
import { formatTokens } from "./SessionContextMeter";
import { useProviderUsageEntry } from "../../hooks/useProviderUsage";
import { formatUsageResetCountdown, formatUsageResetTooltip, shortUsageGroupLabel, USAGE_TONE_TEXT_CLASS, usageBadgeSegments, type UsageActiveModelHint } from "../../utils/providerUsageDisplay";

/** Stable metric identity lets visibility preferences filter values without parsing translated text. */
export type ComposerStatPart = { metric: ComposerMetricId; text: string; hint?: string };

/** Build only measured values; detailed context, cache and per-call breakdowns stay in the context panel. */
export function buildComposerStatsSegments(state: AgentRuntimeState | undefined, turnCount = 0, tpsMode: TpsDisplayMode = "streaming", hidden: readonly ComposerMetricId[] = []): ComposerStatPart[][] {
	const groups: ComposerStatPart[][] = [];
	const sessionStats = state?.dshSessionStats;
	if (sessionStats && sessionStats.turns > 0) {
		groups.push([{ metric: "turns", text: sessionStats.steps > 0 ? t("composerStats.counts", { turns: sessionStats.turns, steps: sessionStats.steps }) : t("composerStats.turns", { turns: sessionStats.turns }), hint: t("ctx.detail.turnsStepsHint") }]);
		const durations: ComposerStatPart[] = [];
		if (sessionStats.llmMs > 0) durations.push({ metric: "llmDuration", text: t("composerStats.llm", { duration: formatDuration(sessionStats.llmMs) }), hint: t("ctx.detail.llmDurationHint") });
		if (sessionStats.toolMs > 0) durations.push({ metric: "toolDuration", text: t("composerStats.toolCall", { duration: formatDuration(sessionStats.toolMs) }), hint: t("ctx.detail.toolDurationHint") });
		groups.push(durations);
		const speeds: ComposerStatPart[] = [];
		if (sessionStats.ttftAvgMs != null) speeds.push({ metric: "ttft", text: t("composerStats.ttftAverage", { duration: formatDuration(sessionStats.ttftAvgMs) }), hint: t("ctx.detail.ttftAverageHint") });
		if (sessionStats.tokensPerSecond != null || sessionStats.endToEndTokensPerSecond != null) speeds.push({ metric: "sessionTps", ...buildTpsDisplay(tpsMode, sessionStats.tokensPerSecond, sessionStats.endToEndTokensPerSecond, "session") });
		groups.push(speeds);
	} else {
		// Timeline turns remain reliable before the runtime snapshot arrives (#455).
		if (turnCount > 0) groups.push([{ metric: "turns", text: t("composerStats.turns", { turns: turnCount }), hint: t("composerStats.turnsHint") }]);
		const lastReply: ComposerStatPart[] = [];
		if (state?.ttftMs != null) lastReply.push({ metric: "ttft", text: t("composerStats.ttft", { duration: formatDuration(state.ttftMs) }), hint: t("ctx.detail.ttftHint") });
		if (state?.totalMs != null) lastReply.push({ metric: "replyDuration", text: t("composerStats.reply", { duration: formatDuration(state.totalMs) }), hint: t("ctx.detail.totalHint") });
		if (state?.tps != null || state?.endToEndTps != null) lastReply.push({ metric: "tps", ...buildTpsDisplay(tpsMode, state.tps, state.endToEndTps, "reply") });
		if (state?.sessionTps != null || state?.sessionEndToEndTps != null) lastReply.push({ metric: "sessionTps", ...buildTpsDisplay(tpsMode, state.sessionTps, state.sessionEndToEndTps, "sessionAverage") });
		groups.push(lastReply);
	}
	if (state?.cacheHitPercent != null) groups.push([{ metric: "cacheHit", text: t("composerStats.cacheHit", { percent: Math.round(state.cacheHitPercent) }), hint: t("ctx.detail.hitLatestHint") }]);
	if (state?.inputTokens != null || state?.outputTokens != null) {
		groups.push([{ metric: "tokens", text: t("composerStats.tokens", { input: state.inputTokens == null ? "—" : formatTokens(state.inputTokens), output: state.outputTokens == null ? "—" : formatTokens(state.outputTokens) }), hint: t("ctx.detail.tokensHint") }]);
	}
	if (state?.cacheRead != null || state?.cacheWrite != null) groups.push([{ metric: "cacheTokens", text: t("composerStats.cacheTokens", { read: state.cacheRead == null ? "—" : formatTokens(state.cacheRead), write: state.cacheWrite == null ? "—" : formatTokens(state.cacheWrite) }), hint: t("ctx.detail.cacheIOHint") }]);
	if (state?.cost != null) groups.push([{ metric: "cost", text: t("composerStats.cost", { cost: state.cost.toFixed(4) }), hint: t("ctx.detail.costHint") }]);
	if (state?.modelCalls?.length) groups.push([{ metric: "modelCalls", text: t("composerStats.modelCalls", { count: state.modelCalls.length }), hint: t("sessionContext.modelCallsHint") }]);
	return groups.map((parts) => parts.filter((part) => !hidden.includes(part.metric))).filter((parts) => parts.length > 0);
}

/** Text projection used by consumers that do not need individual metric hints. */
export function buildComposerStatsGroups(state: AgentRuntimeState | undefined, turnCount = 0, tpsMode: TpsDisplayMode = "streaming"): string[] {
	return buildComposerStatsSegments(state, turnCount, tpsMode).map((parts) => parts.map((part) => part.text).join(" · "));
}

/** Resolve only a real provider/tool identity; unsupported ACP tools never query Pi quotas. */
export function resolveComposerUsageProvider(backend: AgentBackend | undefined, state: Pick<AgentRuntimeState, "provider"> | undefined, dshProvider?: string, bootstrapProvider?: string, acpUsageToolId?: string): string | undefined {
	if (backend === "acp") return acpUsageToolId?.trim() || undefined;
	return state?.provider?.trim() || dshProvider?.trim() || bootstrapProvider?.trim() || undefined;
}

export const ComposerStatsLine = memo(function ComposerStatsLine(props: { state?: AgentRuntimeState; turnCount?: number; contextMeter?: ReactNode; provider?: string; usageBackend?: ProviderUsageSource; activeModelHint?: UsageActiveModelHint; compact?: boolean }) {
	const tpsMode = useAtomValue(tpsDisplayModeAtom);
	const hidden = useAtomValue(hiddenComposerMetricsAtom);
	const setHidden = useSetAtom(hiddenComposerMetricsAtom);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [detailsOpen, setDetailsOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const usageEntry = useProviderUsageEntry(props.provider, props.usageBackend);
	const segments = buildComposerStatsSegments(props.state, props.turnCount, tpsMode, hidden);
	const usageSegments = !hidden.includes("providerUsage") && usageEntry.result?.success ? usageBadgeSegments(usageEntry.result, t, { preferActiveGroup: true, activeModel: props.activeModelHint }) : null;
	const hasResetCountdown = Boolean(usageSegments?.some((segment) => Boolean(segment.resetsAt)));
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!hasResetCountdown) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 30_000);
		return () => window.clearInterval(timer);
	}, [hasResetCountdown]);
	// Serialize writes in this menu and use the shared settings mirror so split panes agree.
	async function toggleMetric(id: ComposerMetricId, visible: boolean) {
		if (saving) return;
		const next = toggleHiddenComposerMetric(hidden, id, visible);
		setSaving(true);
		try {
			await desktopApi.settings.update({ hiddenComposerMetrics: next });
			setHidden(next);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 4000);
		} finally {
			setSaving(false);
		}
	}
	const usageGroupShort = shortUsageGroupLabel(usageSegments?.[0]?.group);
	const usageParts: ComposerStatPart[] = (usageSegments ?? []).map((segment) => {
		const label = segment.labelKey != null ? t(segment.labelKey) : segment.labelText;
		const resetText = formatUsageResetCountdown(segment.resetsAt, t, now);
		return {
			metric: "providerUsage",
			text: `${label} ${segment.text}${resetText ? ` ${resetText}` : ""}`,
			hint: formatUsageResetTooltip(segment.resetsAt, t) ?? t("sessionContext.usageBalance"),
		};
	});
	return (
		<div className={cn("flex min-h-7 w-full min-w-0 items-center gap-1 text-caption leading-5 text-text-tertiary", props.compact ? "justify-end" : "justify-center px-1 pt-1")} data-testid="composer-stats-line">
			<ComposerStatsSummary parts={[...segments.flat(), ...usageParts]} onDetails={() => setDetailsOpen(true)} detailsOpen={detailsOpen} />
			{!hidden.includes("context") && <span className="shrink-0">{props.contextMeter}</span>}
			<Popover open={detailsOpen} onOpenChange={setDetailsOpen}>
				<PopoverTrigger asChild>
					<Button type="button" variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground" aria-label={t("composerStats.details")} title={t("composerStats.details")}>
						<Ellipsis size={16} aria-hidden="true" />
					</Button>
				</PopoverTrigger>
				{/* scroll-ok: transient — bounded details popup; fixed metrics, not a growing session list. */}
				<PopoverContent align="end" side="top" className="max-h-[min(70vh,32rem)] w-80 max-w-[calc(100vw-var(--space-8))] overflow-y-auto p-3" aria-label={t("composerStats.details")} data-testid="composer-stats-details">
					<h3 className="mb-2 text-sm font-medium text-foreground">{t("composerStats.details")}</h3>
					<p className="mb-3 text-caption text-muted-foreground">{t("composerStats.summaryHint")}</p>
					<div className="flex flex-col gap-3">
						{segments.flat().map((part) => (
							<div key={part.metric} data-metric={part.metric} title={part.hint} className="min-w-0 break-words">
								<div className="text-caption text-muted-foreground">{t(`composerStats.metric.${part.metric}`)}</div>
								<div className="text-sm tabular-nums text-foreground">{part.text}</div>
							</div>
						))}
						{usageSegments && usageSegments.length > 0 && (
							<div className="flex flex-col gap-1 text-sm" data-testid="composer-provider-usage">
								<div className="text-caption text-muted-foreground">
									{t("composerStats.metric.providerUsage")}
									{usageGroupShort ? ` · ${usageGroupShort}` : ""}
								</div>
								{usageSegments.map((segment, index) => {
									const resetText = formatUsageResetCountdown(segment.resetsAt, t, now);
									const resetTitle = formatUsageResetTooltip(segment.resetsAt, t);
									return (
										<div key={index} className="flex flex-wrap gap-x-2" title={resetTitle}>
											<span>{segment.labelKey != null ? t(segment.labelKey) : segment.labelText}</span>
											<span className={`font-mono tabular-nums ${USAGE_TONE_TEXT_CLASS[segment.tone]}`}>{segment.text}</span>
											{resetText && <span className="text-caption text-muted-foreground">{resetText}</span>}
										</div>
									);
								})}
							</div>
						)}
					</div>
					<Button
						variant="ghost"
						size="sm"
						className="mt-3"
						onClick={() => {
							setDetailsOpen(false);
							setSettingsOpen(true);
						}}
					>
						{t("composerStats.configure")}
					</Button>
				</PopoverContent>
			</Popover>
			<DropdownMenu open={settingsOpen} onOpenChange={setSettingsOpen}>
				<DropdownMenuTrigger asChild>
					<Button type="button" variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground" aria-label={t("composerStats.configure")} title={t("composerStats.configure")}>
						<Settings2 size={14} aria-hidden="true" />
					</Button>
				</DropdownMenuTrigger>
				{/* scroll-ok: bounded — the menu contains the fixed COMPOSER_METRIC_IDS set. */}
				<DropdownMenuContent align="end" side="top" className="max-h-80 overflow-y-auto">
					<DropdownMenuLabel>{t("composerStats.configure")}</DropdownMenuLabel>
					<p className="max-w-60 px-2 py-1 text-caption text-muted-foreground">{t("composerStats.availableHint")}</p>
					{COMPOSER_METRIC_IDS.map((id) => (
						<DropdownMenuCheckboxItem key={id} checked={!hidden.includes(id)} disabled={saving} onSelect={(event) => event.preventDefault()} onCheckedChange={(checked) => void toggleMetric(id, checked)}>
							{t(`composerStats.metric.${id}`)}
						</DropdownMenuCheckboxItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
});
