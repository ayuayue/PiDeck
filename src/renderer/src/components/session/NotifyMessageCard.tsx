import { memo, useId, useMemo, useState } from "react";
import { Bell, Bot, ChevronRight, Clock3 } from "lucide-react";
import type { ChatMessage } from "../../../../shared/types";
import { t, type TranslationKey } from "../../i18n";
import { cn } from "../../lib/utils";
import { Collapsible, CollapsibleContent } from "../ui-shadcn/collapsible";
import { MarkdownStream } from "./MarkdownStream";
import { formatDuration, formatTime, stripAnsi } from "./TimelineFormat";
import { TimelineMarker, type TimelineMarkerTone } from "./TimelineMarker";
import { isNotifiableCustomType, parseNotifySummary, type NotifySummaryStatus } from "./notifySummary";

const TASK_STATES: Record<NotifySummaryStatus, { label: TranslationKey; tone: TimelineMarkerTone; icon: string }> = {
	completed: { label: "notify.subagent.completed", tone: "success", icon: "text-success" },
	failed: { label: "notify.subagent.failed", tone: "error", icon: "text-danger" },
	paused: { label: "notify.subagent.paused", tone: "warning", icon: "text-warning" },
	stopped: { label: "notify.subagent.stopped", tone: "warning", icon: "text-warning" },
	unknown: { label: "sessionSubagents.title", tone: "neutral", icon: "text-text-secondary" },
};

type NotifyMessageCardProps = {
	message: ChatMessage;
	onOpenExternal: (url: string, forceSystem?: boolean) => void;
	onOpenFile?: (path: string) => void;
};

/** 通知是唤醒父会话的回合边界。仅解释回报，不把后续助手答复并入通知。 */
export const NotifyMessageCard = memo(function NotifyMessageCard({ message, onOpenExternal, onOpenFile }: NotifyMessageCardProps) {
	const [expanded, setExpanded] = useState(false);
	const contentId = useId();
	const source = useMemo(() => stripAnsi(message.text ?? ""), [message.text]);
	const summary = useMemo(() => parseNotifySummary(source), [source]);
	const task = summary.kind === "subagent";
	const state = TASK_STATES[summary.status];
	const preview = summary.agents.join(", ") || summary.headline;
	const timestamp = formatTime(message.timestamp);
	const raw = <p className="m-0 whitespace-pre-wrap text-caption leading-relaxed text-text-secondary [overflow-wrap:anywhere]">{source}</p>;

	return (
		<TimelineMarker kind="diagnostic" tone={state.tone} hideRail>
			<article className={cn("@container min-w-0 rounded-md", task && "bg-bg-hover/50")} data-message-id={message.id} data-role={message.role} data-custom-type={message.meta?.customType} data-notify-kind={summary.kind} data-notify-status={summary.status}>
				<button
					type="button"
					className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-caption transition-colors duration-fast hover:bg-bg-hover focus-visible:-outline-offset-1 focus-visible:outline-1 focus-visible:outline-ring"
					onClick={() => setExpanded((value) => !value)}
					aria-expanded={expanded}
					aria-controls={contentId}
					title={expanded ? t("notify.collapse") : t("notify.expand")}
				>
					{task ? <Bot size={16} className={cn("shrink-0", state.icon)} aria-hidden /> : <Bell size={14} className="shrink-0 text-text-tertiary" aria-hidden />}
					<span className="shrink-0 font-medium text-text-secondary">{task ? t(state.label) : t("notify.customTitle")}</span>
					<span className={cn("min-w-0 flex-1", expanded ? "[overflow-wrap:anywhere]" : "truncate", task ? "font-medium text-text-primary" : "text-text-tertiary")}>{expanded && !task ? null : preview}</span>
					{summary.toolUses != null && <span className="hidden shrink-0 text-micro tabular-nums text-text-tertiary @xl:inline">{t("activity.executionToolCount", { count: summary.toolUses })}</span>}
					{summary.durationMs != null && (
						<span className="hidden shrink-0 items-center gap-1 text-micro tabular-nums text-text-tertiary @md:flex">
							<Clock3 size={12} aria-hidden />
							{formatDuration(summary.durationMs)}
						</span>
					)}
					<time className="hidden shrink-0 text-micro tabular-nums text-text-tertiary @sm:inline">{timestamp}</time>
					<ChevronRight size={14} className={cn("shrink-0 text-text-tertiary", expanded && "rotate-90")} aria-hidden />
				</button>
				<Collapsible open={expanded} className="contents">
					<CollapsibleContent id={contentId} className="px-3 pb-2 pt-1">
						<time className="block text-micro tabular-nums text-text-tertiary @sm:hidden">{timestamp}</time>
						{task ? (
							<>
								{summary.body && <MarkdownStream text={summary.body} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />}
								<details className="mt-2 text-caption text-text-tertiary">
									<summary className="cursor-pointer hover:text-text-primary">{t("agentInvoke.sourceTitle")}</summary>
									{raw}
								</details>
							</>
						) : (
							raw
						)}
					</CollapsibleContent>
				</Collapsible>
			</article>
		</TimelineMarker>
	);
});

export function shouldRenderNotifyCard(message: ChatMessage): boolean {
	return isNotifiableCustomType(message.meta?.customType);
}
