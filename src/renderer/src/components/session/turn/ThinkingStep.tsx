import { memo, useMemo } from "react";
import { streamingThinkingEntryByIdAtomFamily } from "../../../atoms/session-atoms";
import { ThinkingBlock } from "../TimelineEventCards";
import { usePacedAtomValue, useSessionPaneRenderMode } from "../sessionPaneActive";
import type { ThinkingGroupItem } from "../timeline/types";
import { timelineBodySegments } from "../timeline/timelineStoredHistoryProjection";

/**
 * 思考步骤（单步形态，原位穿插）。
 *
 * 身份与 History 共用 msg-thinking-*：id 命中 live 通道时用 atom 文本/endedAt，
 * 否则回退 group（终态落盘后，或 ACP 直接投影到 pending 消息的思考流）。
 * hidden 用 CSS display:none 而非卸载，保留打字机状态。
 *
 * 禁止用「整轮 isStreaming」兜底：上一则已落盘的思考已封口（endedAt > 0），
 * 仅允许 live.streaming 通道或未封口且未停止的 pending 思考（group.endedAt <= 0 && !stopped）
 * 驱动实时秒表与流式预览，避免「两段一起打字」。
 */
export const ThinkingStep = memo(function ThinkingStep(props: {
	group: ThinkingGroupItem;
	sessionId?: string;
	hidden: boolean;
	stopped?: boolean;
	showThinking?: boolean;
	/** 是否为运行中刚到达的新思考步骤：仅在真正有可见文本挂载时播放底部剪裁滑入，避免空文本提前消耗动画。 */
	fresh?: boolean;
	onOpenExternal: (url: string) => void;
	onOpenFile?: (path: string) => void;
}) {
	// 按渲染模式读 atom：active 正常订阅；background 1s 粗采样；折叠行直接按 hidden 冻结。
	// 数据仍进 atom，展开/聚焦时一次追平。
	const renderMode = useSessionPaneRenderMode();
	const live = usePacedAtomValue(streamingThinkingEntryByIdAtomFamily(props.group.id), props.hidden ? "hidden" : renderMode);
	const text = live?.text ?? props.group.text;
	const startedAt = live?.startedAt ?? props.group.startedAt;
	const endedAt = live ? live.endedAt : props.group.endedAt;
	const isStreaming = Boolean((live?.streaming && live.endedAt <= 0) || (!live && !props.stopped && props.group.endedAt <= 0));

	const body = useMemo(() => timelineBodySegments(props.group.messages, "thinking"), [props.group.messages]);
	if (!props.showThinking || (!body && !text.trim())) return null;

	const content = (
		<ThinkingBlock
			text={text}
			body={body}
			sessionId={props.sessionId}
			messageId={props.group.id}
			startedAt={startedAt}
			endedAt={endedAt}
			showThinking={props.showThinking}
			isStreaming={isStreaming}
			paused={renderMode === "hidden" || props.hidden}
			background={renderMode === "background" && !props.hidden}
			// 不传 defaultExpanded：永远默认单行跑马灯，用户点开才展开正文。
			onOpenExternal={props.onOpenExternal}
			onOpenFile={props.onOpenFile}
		/>
	);

	// 保持单一稳定外层 div（仅切换纯合成层剪裁滑入类），避免 fresh true→false 时改变层级导致 ThinkingBlock 卸载重挂。
	return (
		<div className={props.fresh && !props.hidden ? "motion-safe:animate-pideck-step-clip-in" : undefined} style={{ display: props.hidden ? "none" : undefined }}>
			{content}
		</div>
	);
});
