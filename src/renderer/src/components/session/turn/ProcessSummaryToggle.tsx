import { ChevronRight } from "lucide-react";
import { Fragment, memo, useContext } from "react";
import { cn } from "../../../lib/utils";
import { MessageScrollerGeometryContext } from "../../agents/message-scroller-context";
import { t } from "../../../i18n";
import type { ProcessSummary } from "../timeline/segmentSummary";
import { isEmptySummary } from "../timeline/segmentSummary";

/**
 * 执行过程唯一折叠汇总按钮。
 *
 * 一条贯穿整行的发丝线，中间居中显示「执行过程 · N个工具调用 · …」摘要：
 * 无卡片底、无边框、无圆角，展开指示由箭头旋转 + 文字提色承担。
 * 展开后仍保留原有过程节点与挂载预算。
 * 位置：run 开头（先看到「这轮干了什么」摘要，再看到结论；点开从上往下展开顺序自然）。
 */
export const ProcessSummaryToggle = memo(function ProcessSummaryToggle(props: { summary: ProcessSummary; expanded: boolean; onToggle: () => void }) {
	const geometry = useContext(MessageScrollerGeometryContext);
	if (isEmptySummary(props.summary)) return null;

	const stats = [
		props.summary.toolCount > 0 ? { key: "tools", label: t("activity.executionToolCount", { count: props.summary.toolCount }), tone: "" } : null,
		props.summary.thinkingCount > 0 ? { key: "thinking", label: t("activity.executionThinkingCount", { count: props.summary.thinkingCount }), tone: "" } : null,
		props.summary.interimCount > 0 ? { key: "interim", label: t("activity.executionInterimCount", { count: props.summary.interimCount }), tone: "" } : null,
		props.summary.retryCount > 0 ? { key: "retry", label: t("activity.executionRetryCount", { count: props.summary.retryCount }), tone: "warning" } : null,
		props.summary.errorCount > 0 ? { key: "error", label: t("activity.executionErrorCount", { count: props.summary.errorCount }), tone: "danger" } : null,
	].filter((stat): stat is { key: string; label: string; tone: string } => stat !== null);
	const summaryText = stats.map((stat) => stat.label).join(" ");
	const label = summaryText ? t("activity.executionSummary", { summary: summaryText }) : "";

	return (
		<button
			type="button"
			className="execution-summary-toggle group flex min-h-7 w-full cursor-pointer items-center gap-3 border-0 bg-transparent px-0 py-1 text-chat-detail font-medium text-text-secondary transition-colors focus-visible:outline-2 focus-visible:outline-offset-[var(--space-1)] focus-visible:outline-[var(--focus-ring)]"
			onClick={() => {
				const scroll = geometry?.scrollRef.current;
				if (scroll) geometry?.restoreAt(scroll.scrollTop);
				props.onToggle();
			}}
			aria-expanded={props.expanded}
			title={props.expanded ? t("common.collapse") : t("common.expand")}
		>
			<span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border-subtle transition-colors group-hover:bg-border-strong" />
			<span className={cn("inline-flex min-w-0 items-center gap-1 overflow-hidden", props.expanded ? "text-text-primary" : "text-text-secondary")}>
				<ChevronRight size={13} aria-hidden="true" className={cn("shrink-0 text-text-faint transition-transform duration-base ease-out-quint group-hover:text-text-tertiary", props.expanded && "rotate-90")} />
				<span className="execution-summary-title shrink-0 whitespace-nowrap">{t("activity.executionTitle")}</span>
				<span className="execution-summary-stats inline-flex min-w-0 items-center gap-1">
					{stats.map((stat) => (
						<Fragment key={stat.key}>
							<span aria-hidden="true" className="shrink-0 text-text-faint">
								·
							</span>
							<span className={cn("execution-summary-stat whitespace-nowrap tabular-nums", stat.tone === "warning" ? "text-warning" : stat.tone === "danger" ? "text-danger" : "text-text-tertiary")} title={stat.label}>
								{stat.label}
							</span>
						</Fragment>
					))}
				</span>
			</span>
			<span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border-subtle transition-colors group-hover:bg-border-strong" />
			<span className="sr-only">{label}</span>
		</button>
	);
});
