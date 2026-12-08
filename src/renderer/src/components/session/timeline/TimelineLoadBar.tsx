import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../../lib/utils";

/**
 * 时间线里所有「加载更多」提示的统一外观。
 *
 * 真机反馈（2026-12-07）：「向上加载和向下加载，位置都不一样，样式也不一样。」
 * 此前同一个语义有 5 套 DOM：顶部历史按钮用 Button variant="outline"、底部「读取更新的对话」
 * 也用它、中间的断层占位却是手拼的内联 <button>、加载态又是另一套带 border-b 的 div、
 * 失败提示再一套。用户看到的就是「上下不一致」。
 *
 * 这里只定义外观与三种状态（loading / action / divider），不承担任何业务判断：
 * 谁在加载、点了做什么，仍由各自调用点决定。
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
			) : (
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
			)}
			{tone === "divider" && <span className="h-px w-8 shrink-0 bg-[var(--color-border)]" aria-hidden="true" />}
			{children}
		</div>
	);
}
