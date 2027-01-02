import { ChevronRight } from "lucide-react";
import { memo } from "react";
import { cn } from "../../../lib/utils";
import { t } from "../../../i18n";
import { isEmptySummary, type ProcessSummary } from "../timeline/segmentSummary";
import { activityCategoryLabelKey } from "../timeline/toolCategory";

function activityLabel(activity: ProcessSummary["activity"]) {
	switch (activity?.kind) {
		case "tool":
			return t(activityCategoryLabelKey(activity.category, "running"));
		case "thinking":
			return t("thinking.streaming");
		case "responding":
			return t("thinking.responding");
		case "retrying":
			return t("agent.loading.retrying");
		default:
			return t("activity.executionTitle");
	}
}

/** 摘要固定从正文左缘开始。窄栏按整项折行，状态和计数不被截断。 */
export const ProcessSummaryToggle = memo(function ProcessSummaryToggle(props: { flat?: boolean; turnId?: string; summary: ProcessSummary; expanded: boolean; onToggle: () => void }) {
	const { summary } = props;
	if (isEmptySummary(summary)) return null;

	const { activity } = summary;
	const title = t("activity.executionTitle");
	const stats = [
		activity?.kind === "tool" && activity.count > 1 ? { key: "running", label: t("sessionStatus.subagentsRunning", { count: activity.count }), tone: "" } : null,
		summary.toolCount > 0 ? { key: "tools", label: t("activity.executionToolCount", { count: summary.toolCount }), tone: "" } : null,
		summary.abortedToolCount ? { key: "aborted", label: `${t("tool.statusAborted")} × ${summary.abortedToolCount}`, tone: "warning" } : null,
		summary.failedToolCount > 0 ? { key: "failed", label: `${summary.failedToolCount}${t("tool.failedSuffix")}`, tone: "danger" } : null,
		summary.thinkingCount > 0 ? { key: "thinking", label: t("activity.executionThinkingCount", { count: summary.thinkingCount }), tone: "" } : null,
		summary.interimCount > 0 ? { key: "interim", label: t("activity.executionInterimCount", { count: summary.interimCount }), tone: "" } : null,
		summary.extensionCount > 0 ? { key: "extensions", label: t("timeline.processGroup.extension", { count: summary.extensionCount }), tone: "" } : null,
		summary.retryCount > 0 ? { key: "retry", label: t("activity.executionRetryCount", { count: summary.retryCount }), tone: "warning" } : null,
		summary.errorCount > 0 ? { key: "error", label: t("activity.executionErrorCount", { count: summary.errorCount }), tone: "danger" } : null,
	].filter((stat) => stat !== null);
	// 常驻只保留调用量和异常，当前动作由输入框上方的状态条展示。
	const visibleStats = stats.filter((stat) => stat.key === "tools" || stat.tone);
	const label = t("activity.executionSummary", { summary: [activity && activityLabel(activity), ...stats.map((stat) => stat.label)].filter(Boolean).join(" · ") });

	return (
		<button
			type="button"
			data-stored-execution={props.flat ? "" : undefined}
			className="execution-summary-toggle group flex min-h-7 w-full cursor-pointer items-start gap-1.5 border-0 bg-transparent px-0 py-1 text-left text-chat-detail leading-5 text-text-secondary transition-colors focus-visible:outline-2 focus-visible:outline-offset-[var(--space-1)] focus-visible:outline-[var(--focus-ring)]"
			onClick={() => {
				// TurnRow owns follow and reveal for the legacy presentation.
				props.onToggle();
			}}
			aria-expanded={props.expanded}
			data-timeline-turn-id={props.turnId}
			aria-label={label}
			title={label}
		>
			<ChevronRight size={14} aria-hidden="true" className={cn("mt-[3px] shrink-0 text-text-tertiary transition-transform duration-base ease-out-quint motion-reduce:transition-none", props.expanded && "rotate-90")} />
			<span className="execution-summary-stats flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums">
				<span className="execution-summary-title text-chat-row font-medium group-hover:text-text-primary">{title}</span>
				{visibleStats.map((stat, index) => (
					<span key={stat.key} className={cn("execution-summary-stat whitespace-nowrap", index > 0 && "before:mr-1 before:text-text-faint before:content-['·']", stat.tone === "warning" ? "text-warning" : stat.tone === "danger" ? "text-danger" : "text-text-tertiary")}>
						{stat.label}
					</span>
				))}
			</span>
		</button>
	);
});
