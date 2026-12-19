import { memo, useEffect, useRef, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { createInlineFadeTracker, INLINE_FADE_DURATION_MS, type InlineFadeTracker } from "../../utils/inlineStreamFade";
import { firstLine, latestLine } from "../../utils/thinkingSummary";

const INLINE_FADE_STYLE = {
	"--sd-duration": `${INLINE_FADE_DURATION_MS}ms`,
	"--sd-easing": "ease-out",
} as CSSProperties;

/**
 * 单行折叠预览：折叠态思考文本的单行摘要（ThinkingBlock / WebThinkingBlock 共用）。
 *
 * 形态约定：
 * - 流式中显示最新一行（latestLine，终端 tail -f 语义，容器 scrollLeft 跟随尾部），
 *   同时叠加增量出字淡入与换段上浮过渡（解决总结式思维链短行不溢出、换段硬跳的问题）；
 *   结束后显示第一行（firstLine，从头部读摘要）+ 尾部省略号，零动画残留；
 * - 流式动感来自行上「扫光」渐变光带（pointer-events 穿透、不遮挡文字），
 *   思考结束（running=false）光带即消失，与状态完全同步；
 *   prefers-reduced-motion 与应用内「减弱动效」下自动降级；
 * - 文本内空白（含换行、制表）压成单个空格，保证视觉单行；
 * - 外层 padding/字号由调用方通过 className 传入，组件只管预览行。
 */
export const SingleLinePreview = memo(function SingleLinePreview(props: {
	text: string;
	/** 思考是否仍在流式：true 显示最新一行并跟随尾部；false 显示第一行并静止 */
	running?: boolean;
	/** 流式扫光。嵌进工具式单行头时由外层 trigger 负责扫光，避免叠两道光带。 */
	showSweep?: boolean;
	className?: string;
}) {
	const showSweep = props.showSweep ?? true;
	const running = Boolean(props.running);
	const scrollRef = useRef<HTMLDivElement>(null);
	const fadeTrackerRef = useRef<InlineFadeTracker | undefined>(undefined);
	if (running && !fadeTrackerRef.current) fadeTrackerRef.current = createInlineFadeTracker();
	const summary = running ? latestLine(props.text) : firstLine(props.text);
	const fadeFrame = fadeTrackerRef.current ? fadeTrackerRef.current.update(summary, running) : { lineKey: 0, segments: summary ? [{ key: "static", text: summary, animated: false }] : [] };

	// 流式中跟随尾部：思考增量追加在末尾，容器滚动到最右让最新内容可见；
	// 结束后 scrollLeft 显式归零，从头部显示第一行——不归零会残留流式期的尾部
	// scrollLeft，长首行时结束态仍从第一行中段/尾部显示（对齐 ReasoningRow 的
	// `running ? scrollWidth - clientWidth : 0` 写法）。
	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		if (!running) {
			el.scrollLeft = 0;
			return;
		}
		const follow = () => {
			el.scrollLeft = el.scrollWidth - el.clientWidth;
		};
		follow();
		const ro = new ResizeObserver(follow);
		ro.observe(el);
		return () => ro.disconnect();
	}, [running, summary]);

	return (
		<div
			ref={scrollRef}
			className={cn(
				"relative min-w-0 overflow-hidden whitespace-nowrap",
				// 流式中尾部可见，省略号无意义（text-clip）；结束后 ellipsis 提示还有内容
				running ? "text-clip" : "text-ellipsis",
				props.className,
			)}
			// hover 看全文；流式中全文每帧在变，tooltip 会闪，只给结束态挂
			title={running ? undefined : props.text.replace(/\s+/g, " ").trim()}
		>
			{running && showSweep && (
				// 扫光：仅流式中存在，思考结束即消失；motion-reduce 时关闭
				<span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-[300px] animate-thinking-sweep motion-reduce:animate-none bg-[linear-gradient(90deg,transparent,color-mix(in_srgb,var(--color-bg-app)_55%,transparent),transparent)]" />
			)}
			{running ? (
				<span key={fadeFrame.lineKey > 1 ? `line-${fadeFrame.lineKey}` : "line-active"} className={cn("inline-block whitespace-nowrap", fadeFrame.lineKey > 1 && "motion-safe:animate-pideck-step-in")}>
					{fadeFrame.segments.map((segment) =>
						segment.animated ? (
							<span key={segment.key} data-sd-animate="" style={INLINE_FADE_STYLE}>
								{segment.text}
							</span>
						) : (
							<span key={segment.key}>{segment.text}</span>
						),
					)}
				</span>
			) : (
				<span className="whitespace-nowrap">{summary}</span>
			)}
		</div>
	);
});
