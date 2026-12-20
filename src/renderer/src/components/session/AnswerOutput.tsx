import { memo, useRef } from "react";
import { streamingTextBySessionIdAtomFamily } from "../../atoms/session-atoms";
import { useHoldTextWhileSelecting } from "../../hooks/useHoldTextWhileSelecting";
import { MarkdownStream } from "./MarkdownStream";
import { usePacedAtomValue, useSessionPaneRenderMode } from "./sessionPaneActive";
import { RawToolCallFallback } from "./RawToolCallFallback";
import { SettledLongAnswer } from "./SettledLongAnswer";
import { cleanAnswerText } from "./timeline/answerText.ts";
import { detectLeakedToolCallXml } from "./timeline/leakedToolCallText.ts";

/**
 * 中间回答视觉档位。
 * 两档正文都走 chat 主尺寸/主色（中间段也是回答）；
 * process 只加上下间距，从密度上把它和紧贴的思考/工具行拉开。
 * OpenCode 相邻 assistant part 约 pt-3；Codex/Cursor 过程行紧、正文段松。
 */
export type AnswerOutputVariant = "process" | "answer";

/** execution-interim 是 typewriter E2E / settle 动画锚点，不能改名。 */
function answerOutputClassName(variant: AnswerOutputVariant): string {
	// 折叠区 gap 为 0：settled 中间段必须自己留空，否则贴着思考/工具行。
	// live 挂在折叠容器外，父级 flex gap-3 已经分隔，不能再叠 mt-3。
	if (variant === "process") {
		// my-5 = 段前段后各 20px（--spacing 4px × 5，原为 my-3 的 12px）。
		// ⑤ 在这里用**段前段后距**而不是加大行高把中间回复"托"出来：
		//   - 段前段后距与回复行数无关，10 行也不会再加倍；
		//   - 行高（leading-*）会随行数线性变高，且会让中间回复与最终回复在同一屏
		//     出现两种行距（都是正文，行距不一致看着像 bug）。
		// 行高保持 --line-height-chat(1.6)，不额外加 leading-*。
		return "execution-interim markdown-body my-5 text-chat text-text-primary";
	}
	return "execution-interim markdown-body text-chat text-text-primary";
}

/**
 * 助手正文唯一输出入口。
 *
 * - live：读 streamingTextByIdAtom，MarkdownStream 轻量渲染（与思考同构，
 *   打字机/超长纯文本兜底都在 MarkdownStream 内部）
 * - settled：原文一次交给全量 Streamdown（高亮/mermaid/math）
 *
 * 视觉容器仍用 execution-interim.markdown-body，兼容 typewriter E2E 选择器。
 */
export const AnswerOutput = memo(function AnswerOutput(props: {
	mode: "live" | "settled";
	/** live 模式：订阅该 session 的独立正文通道 */
	sessionId?: string;
	/** settled 模式：History 消息正文 */
	text?: string;
	hidden?: boolean;
	isStreaming?: boolean;
	/** live→settled 交接时播放一次淡入（assistant-answer-settle） */
	settle?: boolean;
	/** 视觉档位；live 忽略，始终按 answer 渲染（边打边读）。 */
	variant?: AnswerOutputVariant;
	/** 引用锚点：settled 中间回复透传消息 id，渲染为 data-message-id（划选引用解析用）。 */
	messageId?: string;
	onOpenExternal: (url: string, forceSystem?: boolean) => void;
	onOpenFile?: (path: string) => void;
}) {
	// 必须无条件调用（live/settled 两个分支共用）：放在 mode 分支之后会违反 Hooks 规则。
	// 非激活栏（未聚焦分屏 / 窗口不可见）：settled 正文也先保持轻量渲染，
	// 不在这里做 shiki/mermaid 全量高亮；恢复后 MarkdownStream 自己补全量。
	const renderMode = useSessionPaneRenderMode();
	if (props.mode === "live") {
		return <LiveAnswerBody sessionId={props.sessionId ?? ""} hidden={props.hidden} isStreaming={props.isStreaming} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />;
	}
	const cleanText = cleanAnswerText(props.text ?? "");
	if (!cleanText) return null;
	const streaming = Boolean(props.isStreaming);
	// 兜底（issue #315）：服务端漏出的工具调用协议原文不走 markdown，折叠展示。
	// 非 live 通道但仍在流式追加的片段（如 ACP 的 pending interim）：走 MarkdownStream
	// 流式模式（逐字平滑 + 出字淡入 + 轻量插件），避免每 80ms flush 跑全量 settled 插件。
	return (
		<div className={answerOutputClassName(props.variant ?? "process")} data-message-id={props.messageId} data-is-streaming={streaming ? "1" : "0"} data-variant={props.variant ?? "process"} data-settle={props.settle ? "1" : undefined} style={{ display: props.hidden ? "none" : undefined }}>
			{detectLeakedToolCallXml(cleanText) ? (
				<RawToolCallFallback text={cleanText} messageId={props.messageId} />
			) : streaming ? (
				<MarkdownStream text={cleanText} isStreaming paused={renderMode === "hidden"} background={renderMode === "background"} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />
			) : (
				<SettledLongAnswer messageId={props.messageId} text={cleanText} paused={renderMode === "hidden"} background={renderMode === "background"} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />
			)}
		</div>
	);
});

/**
 * Live 正文：atom → MarkdownStream（打字机在 MarkdownStream 内部，
 * 不再自持打字机，避免双重逐字；流式轻量渲染与思考同构）。
 */
const LiveAnswerBody = memo(function LiveAnswerBody(props: { sessionId: string; hidden?: boolean; isStreaming?: boolean; onOpenExternal: (url: string, forceSystem?: boolean) => void; onOpenFile?: (path: string) => void }) {
	// 按渲染模式读 atom：active 正常订阅；background 1s 粗采样（可见分屏仍能看到进度，
	// 但不被每个 delta 驱动重渲染）；hidden 冻结。配合 useSmoothStream 的「恢复即追平」。
	const renderMode = useSessionPaneRenderMode();
	const streaming = usePacedAtomValue(streamingTextBySessionIdAtomFamily(props.sessionId), renderMode);
	const sourceText = streaming?.content ?? "";
	const text = cleanAnswerText(sourceText);
	// 划选期间冻结正文渲染：指针按下到松开之间只要来一个新 chunk，文本节点就会重挂，
	// 浏览器会把正在拖选的 Selection 当场收掉（快照都来不及拍）。冻结只影响渲染用文本，
	// streaming atom 照常接收；松手后立刻换回最新文本，打字机自己追平。
	// 详见 useHoldTextWhileSelecting 头注释（这是刻意的产品行为：指针下的文字不能动）。
	const liveRef = useRef<HTMLDivElement | null>(null);
	const displayText = useHoldTextWhileSelecting(text, liveRef);
	return (
		<div ref={liveRef} className={answerOutputClassName("answer")} data-live-answer="true" data-is-streaming={props.isStreaming ? "1" : "0"} data-variant="answer" style={{ display: props.hidden ? "none" : undefined }}>
			{/* 兜底判定要求闭标记已到（见 detectLeakedToolCallXml）：流式半截 XML 仍走 markdown，落定后切换。 */}
			{detectLeakedToolCallXml(displayText) ? <RawToolCallFallback text={displayText} /> : <MarkdownStream text={displayText} isStreaming={Boolean(props.isStreaming)} paused={renderMode === "hidden"} background={renderMode === "background"} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />}
		</div>
	);
});
