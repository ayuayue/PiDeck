import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../../i18n";
import type { AgentBackend, AgentRuntimeState, TpsDisplayMode } from "../../../../shared/types";
import type { ProviderUsageSource } from "../../../../shared/types/providerUsage";
import { useAtomValue } from "jotai";
import { tpsDisplayModeAtom } from "../../atoms/tps-atoms";
import { buildTpsDisplay } from "../../utils/tpsDisplay";
import { cn } from "../../lib/utils";
import { formatDuration } from "./TimelineFormat";
import { formatTokens } from "./SessionContextMeter";
import { useProviderUsageEntry } from "../../hooks/useProviderUsage";
import { formatUsageResetCountdown, formatUsageResetTooltip, shortUsageGroupLabel, USAGE_TONE_TEXT_CLASS, usageBadgeSegments, type UsageActiveModelHint } from "../../utils/providerUsageDisplay";

/**
 * 输入卡正下方的会话指标条（dsh-web StatsLine / conversation.composer.dock）。
 *
 * DSH：整段日志的回合/步骤、LLM/工具墙钟、平均首字、生成速度 + 累计 token。
 * pi：没有 sessionStats 投影，改用「上次回复」性能组（TTFT / 总耗时 / tps）+ 累计 token。
 * 无任何可展示数字时整条卸载（含底距），有数字才占 12px 行高 + pt/pb。
 */
/** 单个可悬停指标：text 为展示文本，hint 为悬停说明（计算口径），缺省不渲染 title。 */
export type ComposerStatPart = { text: string; hint?: string };

export function buildComposerStatsSegments(
	state: Pick<AgentRuntimeState, "dshSessionStats" | "inputTokens" | "outputTokens" | "cacheHitPercent" | "ttftMs" | "totalMs" | "tps" | "endToEndTps" | "sessionTps" | "sessionEndToEndTps"> | undefined,
	turnCount = 0,
	tpsMode: TpsDisplayMode = "streaming",
): ComposerStatPart[][] {
	// 冷会话（runtime 还没预热）也要能看到轮数：轮次来自时间线的 railItems，
	// 与 runtime 快照无关，是此刻唯一可靠的信号。此前这里直接 return []，
	// 于是状态栏占着 32px 位置却一个字都不写（visibility:hidden），用户看不到轮数。
	if (!state) return turnCount > 0 ? [[{ text: t("composerStats.turns", { turns: turnCount }), hint: t("composerStats.turnsHint") }]] : [];
	const groups: ComposerStatPart[][] = [];
	const sessionStats = state.dshSessionStats;
	// 门控用 turns（完成对话轮）而非 steps：纯工具执行轮没有投影出的 assistant 消息，
	// steps 会为 0，但模型已执行、官方 sessionStats 也会计入（对齐 dsh-web 的显示时机）。
	if (sessionStats && sessionStats.turns > 0) {
		// 步数只在 >0 时拼接（官方投影 steps≥1 恒有值；兜底 fallback 的纯工具轮
		// steps=0，此时只显示轮数，避免「1 轮 · 0 步」）。
		groups.push([
			{
				text:
					sessionStats.steps > 0
						? t("composerStats.counts", {
								turns: sessionStats.turns,
								steps: sessionStats.steps,
							})
						: t("composerStats.turns", { turns: sessionStats.turns }),
				hint: t("ctx.detail.turnsStepsHint"),
			},
		]);
		const durations: ComposerStatPart[] = [];
		if (sessionStats.llmMs > 0) {
			durations.push({ text: t("composerStats.llm", { duration: formatDuration(sessionStats.llmMs) }), hint: t("ctx.detail.llmDurationHint") });
		}
		if (sessionStats.toolMs > 0) {
			durations.push({ text: t("composerStats.toolCall", { duration: formatDuration(sessionStats.toolMs) }), hint: t("ctx.detail.toolDurationHint") });
		}
		if (durations.length > 0) groups.push(durations);
		const speeds: ComposerStatPart[] = [];
		if (sessionStats.ttftAvgMs != null) {
			speeds.push({ text: t("composerStats.ttftAverage", { duration: formatDuration(sessionStats.ttftAvgMs) }), hint: t("ctx.detail.ttftAverageHint") });
		}
		const throughput = buildTpsDisplay(tpsMode, sessionStats.tokensPerSecond, sessionStats.endToEndTokensPerSecond, "session");
		speeds.push({ text: throughput.text, hint: throughput.hint });
		if (speeds.length > 0) groups.push(speeds);
	} else {
		// pi 没有 DSH 的 sessionStats：轮次由 SessionView 用 countUserTurns 传入
		// （发言权周期，与内部分页/缓存协议同口径），保证历史/实时一致。
		if (turnCount > 0) groups.push([{ text: t("composerStats.turns", { turns: turnCount }), hint: t("composerStats.turnsHint") }]);
		// pi 无整段 sessionStats：用最近一条回复的性能组填同一条带，语义在文案里标清。
		const lastReply: ComposerStatPart[] = [];
		if (state.ttftMs != null) {
			lastReply.push({ text: t("composerStats.ttft", { duration: formatDuration(state.ttftMs) }), hint: t("ctx.detail.ttftHint") });
		}
		if (state.totalMs != null) {
			lastReply.push({ text: t("composerStats.reply", { duration: formatDuration(state.totalMs) }), hint: t("ctx.detail.totalHint") });
		}
		if (state.tps != null || state.endToEndTps != null || state.totalMs != null) {
			const throughput = buildTpsDisplay(tpsMode, state.tps, state.endToEndTps, "reply");
			lastReply.push({ text: throughput.text, hint: throughput.hint });
		}
		if (state.sessionTps != null || state.sessionEndToEndTps != null) {
			const sessionThroughput = buildTpsDisplay(tpsMode, state.sessionTps, state.sessionEndToEndTps, "sessionAverage");
			lastReply.push({ text: sessionThroughput.text, hint: sessionThroughput.hint });
		}
		if (lastReply.length > 0) groups.push(lastReply);
	}
	const input = state.inputTokens ?? 0;
	const output = state.outputTokens ?? 0;
	if (input > 0 || output > 0) {
		if (state.cacheHitPercent != null) {
			groups.push([{ text: t("composerStats.cacheHit", { percent: Math.round(state.cacheHitPercent) }), hint: t("ctx.detail.hitLatestHint") }]);
		}
		groups.push([
			{
				text: t("composerStats.tokens", {
					input: formatTokens(input),
					output: formatTokens(output),
				}),
				hint: t("ctx.detail.tokensHint"),
			},
		]);
	}
	return groups;
}

/** 字符串版（兼容既有调用/测试）：每组用「 · 」拼接成单段文本。 */
export function buildComposerStatsGroups(state: Pick<AgentRuntimeState, "dshSessionStats" | "inputTokens" | "outputTokens" | "cacheHitPercent" | "ttftMs" | "totalMs" | "tps" | "endToEndTps" | "sessionTps" | "sessionEndToEndTps"> | undefined, turnCount = 0, tpsMode: TpsDisplayMode = "streaming"): string[] {
	return buildComposerStatsSegments(state, turnCount, tpsMode).map((parts) => parts.map((part) => part.text).join(" · "));
}

/**
 * 统计行用量徽章的 provider 解析。真实 pi 会话只有 runtime 快照带 provider；
 * bootstrapDefaults 只在无 record 的引导页解析，dshDefaultModel 只在 DSH 后端有值，
 * 因此必须先取 state.provider，否则徽章在真实会话里永远不出现。
 * ACP 仅在当前工具支持 CLI 配额探测（如 Antigravity `agy usage --json`）时返回该工具 id，
 * 其余 ACP 工具返回 undefined 不查。
 */
export function resolveComposerUsageProvider(backend: AgentBackend | undefined, state: Pick<AgentRuntimeState, "provider"> | undefined, dshProvider?: string, bootstrapProvider?: string, acpUsageToolId?: string): string | undefined {
	if (backend === "acp") return acpUsageToolId?.trim() || undefined;
	return state?.provider?.trim() || dshProvider?.trim() || bootstrapProvider?.trim() || undefined;
}

export const ComposerStatsLine = memo(function ComposerStatsLine(props: { state?: AgentRuntimeState; turnCount?: number; contextMeter?: ReactNode; provider?: string; usageBackend?: ProviderUsageSource; activeModelHint?: UsageActiveModelHint }) {
	const tpsMode = useAtomValue(tpsDisplayModeAtom);
	const usageEntry = useProviderUsageEntry(props.provider, props.usageBackend);
	const segments = buildComposerStatsSegments(props.state, props.turnCount, tpsMode);
	const usageSegments = usageEntry.result?.success ? usageBadgeSegments(usageEntry.result, t, { preferActiveGroup: true, activeModel: props.activeModelHint }) : null;
	const hasResetCountdown = Boolean(usageSegments?.some((segment) => Boolean(segment.resetsAt)));
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!hasResetCountdown) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 30_000);
		return () => window.clearInterval(timer);
	}, [hasResetCountdown]);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const [truncated, setTruncated] = useState(false);
	const line = segments.map((parts) => parts.map((part) => part.text).join(" · ")).join(" | ");

	useLayoutEffect(() => {
		const el = rootRef.current;
		if (!el) return;
		const measure = () => {
			setTruncated(el.scrollWidth > el.clientWidth);
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [line]);

	// 没有数字时不再把整条卸载：卸载→挂载会让 footer 整块长高（统计行 = 行首 pt-1 4px +
	// 上下文圆环 size-7 28px = 32px），输入卡随之上移。而「已关闭会话首次输入 → runtime
	// 预热」必然经过一段「时间线已有轮次、runtime 快照还没到」的空档，高度抖动正好落在
	// 合成期，会打断 preedit（issue #455 根因 A）。
	// 有空档可能时就按同样高度预留（visibility:hidden 仍占布局，圆环本来就常驻渲染）：
	// 数据到达只换内容不换高度。turnCount 来自时间线、与 runtime 无关，是最早的可靠信号。
	// 支持配额查询的 ACP 工具（如 Antigravity）在草稿期即常驻渲染统计行与圆环，
	// 既让用户发首条消息前即可看配额/点开圆环，又避免异步查询回来时高度跳动。
	const keepForAcpUsage = props.usageBackend === "acp" && Boolean(props.provider);
	const reserved = segments.length === 0 && !keepForAcpUsage;
	const placeholder = reserved && (props.turnCount ?? 0) > 0;
	// 首轮尚未产生统计数据、且没有任何轮次时才整条不渲染：新会话不该凭空多出 32px 空档。
	if (reserved && !placeholder) return null;
	const usageGroupShort = shortUsageGroupLabel(usageSegments?.[0]?.group);
	return (
		<div
			ref={rootRef}
			className={cn("flex w-full min-w-0 items-center justify-center gap-2 px-1 pb-0 pt-1 text-caption leading-5 text-text-tertiary", placeholder && "invisible")}
			aria-hidden={placeholder || undefined}
			title={truncated ? line : undefined}
			data-testid="composer-stats-line"
			data-placeholder={placeholder ? "true" : undefined}
		>
			{segments.length > 0 && (
				<div className="min-w-0 truncate text-center">
					{segments.map((parts, i) => (
						<Fragment key={parts.map((part) => part.text).join("|") + i}>
							{i > 0 && (
								<>
									<span className="mx-2.5 text-border-strong" aria-hidden>
										|
									</span>{" "}
								</>
							)}
							{parts.map((part, j) => (
								<Fragment key={part.text + j}>
									{j > 0 && <span aria-hidden> · </span>}
									{/* 每个数字悬停可看计算口径（title 不改变布局，缺 hint 时不渲染属性） */}
									<span title={part.hint}>{part.text}</span>
								</Fragment>
							))}
						</Fragment>
					))}
				</div>
			)}
			{/* 用量徽章放在 truncate 容器外：放在里面时长行会把它先截掉。
			    与上下文圆环同列（shrink-0），只让左侧统计文本自身省略。 */}
			{usageSegments && usageSegments.length > 0 && (
				<span className={cn("inline-flex shrink-0 items-baseline gap-1.5 whitespace-nowrap", segments.length > 0 && "border-l border-border-strong pl-2.5")} data-testid="composer-provider-usage">
					{usageGroupShort && (
						<span className="font-medium text-text-secondary" title={usageSegments[0]?.group}>
							{usageGroupShort}
						</span>
					)}
					{usageSegments.map((segment, index) => {
						const resetText = formatUsageResetCountdown(segment.resetsAt, t, now);
						const resetTitle = formatUsageResetTooltip(segment.resetsAt, t);
						const itemTitle = resetTitle ?? t("sessionContext.usageBalance");
						return (
							<Fragment key={`${segment.labelKey ?? segment.labelText ?? "usage"}-${index}`}>
								<span title={itemTitle}>{segment.labelKey != null ? t(segment.labelKey) : segment.labelText}</span>
								<span className={`font-mono font-semibold tabular-nums ${USAGE_TONE_TEXT_CLASS[segment.tone]}`} title={itemTitle}>
									{segment.text}
								</span>
								{resetText && (
									<span className="font-mono text-micro text-text-tertiary" title={resetTitle}>
										{resetText}
									</span>
								)}
							</Fragment>
						);
					})}
				</span>
			)}
			<span className="shrink-0">{props.contextMeter}</span>
		</div>
	);
});
