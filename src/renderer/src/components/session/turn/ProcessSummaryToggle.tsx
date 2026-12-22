import { ChevronRight, LoaderCircle } from "lucide-react";
import { memo, useContext } from "react";
import { cn } from "../../../lib/utils";
import { MessageScrollerGeometryContext } from "../../agents/message-scroller-context";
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
export const ProcessSummaryToggle = memo(function ProcessSummaryToggle(props: { summary: ProcessSummary; expanded: boolean; onToggle: () => void }) {
	const geometry = useContext(MessageScrollerGeometryContext);
	const { summary } = props;
	if (isEmptySummary(summary)) return null;

	const { activity } = summary;
	const title = activityLabel(activity);
	const stats = [
		activity?.kind === "tool" && activity.count > 1 ? { key: "running", label: t("sessionStatus.subagentsRunning", { count: activity.count }), tone: "" } : null,
		summary.toolCount > 0 ? { key: "tools", label: t("activity.executionToolCount", { count: summary.toolCount }), tone: "" } : null,
		summary.failedToolCount > 0 ? { key: "failed", label: `${summary.failedToolCount}${t("tool.failedSuffix")}`, tone: "danger" } : null,
		summary.thinkingCount > 0 ? { key: "thinking", label: t("activity.executionThinkingCount", { count: summary.thinkingCount }), tone: "" } : null,
		summary.interimCount > 0 ? { key: "interim", label: t("activity.executionInterimCount", { count: summary.interimCount }), tone: "" } : null,
		summary.extensionCount > 0 ? { key: "extensions", label: t("timeline.processGroup.extension", { count: summary.extensionCount }), tone: "" } : null,
		summary.retryCount > 0 ? { key: "retry", label: t("activity.executionRetryCount", { count: summary.retryCount }), tone: "warning" } : null,
		summary.errorCount > 0 ? { key: "error", label: t("activity.executionErrorCount", { count: summary.errorCount }), tone: "danger" } : null,
	].filter((stat) => stat !== null);
	const label = t("activity.executionSummary", { summary: [activity && title, ...stats.map((stat) => stat.label)].filter(Boolean).join(" · ") });

	return (
		<button
			type="button"
			className="execution-summary-toggle group flex min-h-7 w-full cursor-pointer items-start gap-1.5 border-0 bg-transparent px-0 py-1 text-left text-chat-detail leading-5 text-text-secondary transition-colors focus-visible:outline-2 focus-visible:outline-offset-[var(--space-1)] focus-visible:outline-[var(--focus-ring)]"
			onClick={() => {
				const scroll = geometry?.scrollRef.current;
				if (scroll) geometry?.restoreAt(scroll.scrollTop);
				props.onToggle();
			}}
			aria-expanded={props.expanded}
			aria-label={label}
			title={props.expanded ? t("common.collapse") : t("common.expand")}
		>
			<ChevronRight size={14} aria-hidden="true" className={cn("mt-[3px] shrink-0 text-text-tertiary transition-transform duration-base ease-out-quint motion-reduce:transition-none", props.expanded && "rotate-90")} />
			<span className="execution-summary-stats flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums">
				<span className={cn("execution-summary-title inline-flex items-baseline gap-1.5 text-chat-row font-medium group-hover:text-text-primary", (activity || props.expanded) && "text-text-primary")}>
					{activity && <LoaderCircle size={13} aria-hidden="true" className="shrink-0 self-center text-[var(--color-tool)] animate-pideck-spin" />}
					{title}
				</span>
				{stats.map((stat, index) => (
					<span key={stat.key} className={cn("execution-summary-stat", index > 0 && "before:mr-1 before:text-text-faint before:content-['·']", stat.tone === "warning" ? "text-warning" : stat.tone === "danger" ? "text-danger" : "text-text-tertiary")}>
						{stat.label}
					</span>
				))}
			</span>
			<span aria-hidden="true" className="mt-2.5 h-px flex-1 bg-border-subtle transition-colors group-hover:bg-border-strong" />
		</button>
	);
});
