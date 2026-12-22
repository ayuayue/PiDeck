import { memo } from "react";
import { streamingThinkingEntryByIdAtomFamily } from "../../../atoms/session-atoms";
import { ThinkingBlock } from "../TimelineEventCards";
import { usePacedAtomValue, useSessionPaneRenderMode } from "../sessionPaneActive";
import type { ThinkingGroupItem } from "../timeline/types";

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
	hidden: boolean;
	stopped?: boolean;
	showThinking?: boolean;
	/** 是否为运行中刚到达的新思考步骤：仅在真正有可见文本挂载时播放底部渐入滑入，避免空文本提前消耗动画。 */
	fresh?: boolean;
	/** 虚拟化超长组内改走纯合成层底部剪裁滑入，避免逐帧改高扰动 VirtualStack 测量。 */
	clipOnly?: boolean;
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

	if (!props.showThinking || !text.trim()) return null;

	const content = (
		<ThinkingBlock
			text={text}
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

	if (props.fresh && !props.hidden) {
		if (props.clipOnly) {
			return <div className="motion-safe:animate-pideck-step-clip-in">{content}</div>;
		}
		return (
			<div className="step-enter motion-safe:animate-pideck-step-enter">
				<div className="step-enter-inner motion-safe:animate-pideck-step-enter-inner">{content}</div>
			</div>
		);
	}

	return <div style={{ display: props.hidden ? "none" : undefined }}>{content}</div>;
});
