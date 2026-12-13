import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../../lib/utils";

/**
 * 时间线里所有「加载更多」提示的统一外观。
 *
 * 三种状态：loading（正在拉）/ action（可点击）/ divider（中间断层的占位）。
 * 上下两个方向的加载提示、断层占位、失败重试都用这一个组件，行高与重心一致；
 * 此前同一语义有五套 DOM，用户看到的就是「上下不一致」。
 *
 * 按钮是兜底，不是主路径：自动加载（向下预取、缺口进视口、向上扩窗）没赶上时
 * 才留给人点。真机上不该常态出现。
 */
export type TimelineLoadBarTone = "action" | "loading" | "divider";

export function TimelineLoadBar({ tone = "action", label, onClick, disabled = false, testId, hint, children }: { tone?: TimelineLoadBarTone; label?: ReactNode; hint?: string; onClick?: () => void; disabled?: boolean; testId?: string; children?: ReactNode }) {
	return (
		<div data-slot="timeline-load-bar" data-tone={tone} className="flex h-9 items-center justify-center gap-3 text-xs text-text-secondary">
			{tone === "divider" && <span className="h-px w-8 shrink-0 bg-[var(--color-border)]" aria-hidden="true" />}
			{tone === "loading" ? (
				<span role="status" aria-live="polite" className="flex items-center gap-2 text-muted-foreground">
					{/* 系统开了「减少动态效果」就不转：转圈是最容易让人不适的那类动画。 */}
					<Loader2 className="size-3.5 animate-pideck-spin motion-reduce:animate-none" aria-hidden="true" />
					{label}
				</span>
			) : onClick ? (
				<button
					type="button"
					data-testid={testId}
					disabled={disabled}
					// 说明性文案（例如失败原因）挂在按钮 title 上：摆成按钮右侧的一段文字
					// 会让整行重心偏左，与其余状态不是同一风格。
					title={hint}
					onClick={onClick}
					// 断层占位读屏时要说清「这里缺了一段」，而不是只念一个按钮名。
					aria-label={tone === "divider" ? (typeof label === "string" ? label : undefined) : undefined}
					className={cn("rounded-full border border-[var(--color-border)] px-3 py-1 text-xs text-text-secondary transition-colors", "hover:border-[var(--color-border-strong,var(--color-border))] hover:text-text-primary", "disabled:cursor-not-allowed disabled:opacity-60")}
				>
					{label}
				</button>
			) : (
				<span>{label}</span>
			)}
			{tone === "divider" && <span className="h-px w-8 shrink-0 bg-[var(--color-border)]" aria-hidden="true" />}
			{children}
		</div>
	);
}

type HistoryGapProps = { description: string } & ({ kind: "notice" } | { kind: "loadable"; label: string; loading: boolean; error?: string; load: () => void });

/** An unloaded span is visible even when there is no paging action. */
export function TimelineHistoryGap(props: HistoryGapProps) {
	if (props.kind === "notice") return <TimelineLoadBar tone="divider" label={props.description} />;
	return <TimelineLoadBar tone="divider" label={props.label} testId="timeline-gap-load" disabled={props.loading} hint={props.error} onClick={props.load} />;
}
