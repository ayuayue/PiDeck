import { messageEntryId } from "../../../utils/sessionCommands";
import { type RefObject, memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentBackend, ChatMessage, ImageContent } from "../../../../../shared/types";
import type { PendingHistoryMutation } from "../../../atoms/session-atoms";
import { useStreamSelectionPreserve } from "../../../hooks/useStreamSelectionPreserve";
import { stripMarkdownAsync } from "../../../utils/stripMarkdownAsync";
import { favoriteMessageKey } from "../../favorites/favoriteIdentity";
import { buildTurnDisplay } from "../timeline/buildTurnDisplay";
import { useLazyValue } from "../../../lib/hooks/use-render-reuse";
import { pickEditableAssistantMessage, visibleAssistantText } from "../timeline/editableAnswerTarget";
import type { AgentRunItem, MessageItem } from "../timeline/types";
import { sameAgentRunForRender } from "../../app/AppUtils";
import { runContainsMessage } from "../timeline/runMessageLookup";
import { FinalAnswer } from "./FinalAnswer";
import { TurnRowActions } from "./TurnRowActions";
import { TurnAuthorHeader } from "./TurnAuthorHeader";
import { TurnFileChanges } from "./TurnFileChanges";
import type { DiffFileHandler } from "../ToolCallComponents";

/** Pure assistant outcome shared by the timeline and static image export. */
export type TurnRowProps = {
	run: AgentRunItem;
	/** Static image exports include the author; the viewport projects its own author row. */
	includeAuthor?: boolean;
	/** 所属会话 id（转交给 live InterimAnswer） */
	sessionId?: string;
	/** 运行时后端（pi/dsh）：决定行头回复者署名；缺省 "pi"（旧调用方兼容） */
	backend?: AgentBackend;
	/** ACP 工具 id（会话记录绑定）：行头按它显示对应 CLI 的品牌 logo，缺省回退通用终端图标。 */
	acpToolId?: string;
	/** 新消息入场动画：仅发送后尾部新增的消息播放一次 */
	fresh?: boolean;
	onPreviewImage: (image: ImageContent) => void;
	showThinking?: boolean;
	isStreaming?: boolean;
	/** 当前 live 思考段稳定 id（msg-thinking-*），交给 buildTurnDisplay 同身份挂载 */
	liveThinkingId?: string;
	onOpenExternal: (url: string) => void;
	onOpenFile?: (path: string, line?: number) => void;
	onDiffFile?: DiffFileHandler;
	onResendUserMessage?: (message: never) => void;
	onDeleteMessage?: (messageId: string, entryId?: string) => void;
	/** 从本轮回复之后分叉：nextUserMessage 为紧随其后的用户消息（undefined = 最后一轮，上层走 clone）。 */
	onForkAssistantTurn?: (nextUserMessage: ChatMessage | undefined) => void;
	/** 紧随本轮回复之后的下一条用户消息（由时间线预计算，引用稳定）。 */
	forkNextUserMessage?: ChatMessage;
	/** 当前模型回合活跃时为 true，驱动正文/过程的 live 渲染与完成判定。 */
	agentRunning?: boolean;
	/** 会话 runtime 仍被占用（如压缩）；仅阻止会改写历史的操作，不把已结束回答重置为 live。 */
	isRuntimeBusy?: boolean;
	/** 用于新一轮开始时收起之前的过程，不能把“最新”当作“已完成”。 */
	isLatestRun?: boolean;
	/** 是否为时间线上最后一个 agent-run（live 正文挂载门：仅它可挂会话级流式槽） */
	isLastAgentRun?: boolean;
	/** 打开多选分享弹框 */
	onEnterMultiSelect?: () => void;
	/** 收藏/取消收藏本轮回复（正文为 Markdown 源码快照 + 该轮最终消息 id）；不传则不渲染星标按钮。 */
	onFavoriteReply?: (text: string, messageId: string | null) => void;
	/** 已收藏的「会话::消息」键集合：星标据此显示实心（已收藏）状态。 */
	favoritedMessageKeys?: ReadonlySet<string>;
	/** 历史进行中（本轮回复编辑/删除时，动作栏替换为 spinner；重发/fork 归用户气泡）。 */
	pendingHistoryMutation?: PendingHistoryMutation | null;
};

function useTurnOutcome(props: TurnRowProps, rowRef: RefObject<HTMLElement | null>, displayItems: ReturnType<typeof buildTurnDisplay>, settleId?: string) {
	const { run } = props;
	const isComplete = run.endedAt > 0;
	// 结束判定不能依赖 isComplete：groupToolMessages 里 endedAt 永远是最后一条消息时间戳，
	// 流式 run 也有空骨架消息（message_start/thinking 时创建），因此流式中 isComplete 恒为 true。
	// 真实语义：agentRunning 期间（仅末轮）实时读数在状态条（2026-10 迁入），
	// agent 空闲后才在行末显示固定值。
	const isRunLive = Boolean(props.agentRunning);
	// 回复耗时扣除本轮 ask_question 的等待：等待段由主进程从工具 durationMs 中排除，
	// 这里把等价量从轮时长里减去，含义为「agent 实际处理时长」。
	const effectiveStart = run.startedAt + (run.askWaitMs ?? 0);
	const duration = isComplete && effectiveStart > 0 ? Math.max(0, run.endedAt - effectiveStart) : 0;
	// 轮末固定耗时（endedAt - startedAt - ask 等待）。实时秒表 2026-10 移到状态条
	// （RespondingIndicator → StatusSuffix，与「正在执行命令…」同行），这里只在结束后显示，
	// 否则同一个时间会在状态条和轮尾各跳一次。
	const showDuration = isComplete && !isRunLive && duration > 0;
	// 中间内容统一收进执行过程折叠容器（stepsVisible 整体控制显隐），
	// 最终回答留在容器外常驻、永不折叠。
	const finalItems = useMemo(() => displayItems.filter((item) => item.kind === "final-answer"), [displayItems]);
	// 复制/收藏的正文口径只取最终回答（#601）：整轮聚合会把阶段性回复（「我先看一下…」）拼到
	// 结论前面，用户复制出来的是过程而不是回答。没有最终回答的轮（中断/纯工具轮）回退整轮聚合，
	// 否则操作栏会因为正文为空而整组消失。
	const finalText = useMemo(
		() =>
			finalItems
				.map((item) => visibleAssistantText(item.message.text))
				.filter(Boolean)
				.join("\n\n"),
		[finalItems],
	);
	// 收集本轮所有 assistant 消息（按 run.items 的时序保持原始顺序）
	const { assistantMessages, allImages, mergedText, containsImageGen, editableMessage, turnModel } = useMemo(() => {
		const messages = run.items.filter((item): item is MessageItem => item.kind === "message" && item.message.role === "assistant");
		const images: ImageContent[] = [];
		for (const item of messages) {
			if (item.message.images) images.push(...item.message.images);
		}
		// 整轮聚合正文：只作为「没有最终回答」时的回退（中断轮/纯工具轮），不再直接拿去复制。
		// 不得作为编辑初值（issue #310）。
		const merged = messages
			.map((item) => visibleAssistantText(item.message.text))
			.filter(Boolean)
			.join("\n\n");
		// 复制按钮要的纯文本**不在这里算**：`stripMarkdown` 需要解析整轮正文，
		// 而流式期间 run.items 每 50ms 变一次——挂在 useMemo 里等于每帧对整轮正文跑一遍正则。
		// 改成把 replyText 交给 CopyMenu，点「复制为文本」那一刻才算（见 CopyMenu 的 resolveText）。
		// 本轮模型名：取最后一条带 model 的 assistant 消息（同轮内一般同源），显示在底部耗时行。
		let model: ChatMessage["model"];
		for (let index = messages.length - 1; index >= 0 && !model; index -= 1) {
			model = messages[index]?.message.model;
		}
		return {
			assistantMessages: messages,
			allImages: images,
			mergedText: merged,
			containsImageGen: messages.some((item) => Boolean(item.message.meta?.imageGen)),
			// 收藏与删除的身份锚点：最后一条有可见正文的 assistant 消息（与 replyText 同源指向它）
			editableMessage: pickEditableAssistantMessage(messages),
			turnModel: model,
		};
	}, [run.items]);
	// 复制/收藏口径：有最终回答就只给最终回答（#601），否则回退整轮聚合。
	const replyText = finalText || mergedText;
	// 复制为文本需要 `stripMarkdown` 解析完整正文，只在用户点
	// 「复制为文本」那一刻才需要。走 useLazyValue 推迟到点击时算，流式期间不再每 50ms 跑一遍。
	const resolvePlainText = useLazyValue(() => (replyText ? stripMarkdownAsync(replyText) : ""), [replyText]);
	// 收藏身份与右键菜单同源（会话 + 消息 id）：星标显示实心即表示这条回复已在收藏里，再点即取消。
	const replyMessageId = editableMessage?.message.id ?? null;
	const replyFavoriteKey = replyMessageId ? favoriteMessageKey(props.sessionId ?? null, replyMessageId) : null;
	const replyFavorited = replyFavoriteKey ? (props.favoritedMessageKeys?.has(replyFavoriteKey) ?? false) : false;
	// 只在本轮结束后显示：流式期间模型名跟着正文一起长出来，既干扰阅读也像「已经定稿」的断言；
	// 回看历史轮用的是哪个模型只关心定论，故与固定耗时（showDuration 的非 live 分支）同一时机出现。
	const showTurnModel = !isRunLive && Boolean(turnModel);

	const deleteMessage = () => {
		const targetId = assistantMessages.at(-1)?.message.id;
		if (targetId) props.onDeleteMessage?.(targetId, messageEntryId(assistantMessages.at(-1)?.message));
	};
	// 助手回复编辑/删除的即时反馈：本轮即 pending 目标时动作栏转 spinner（重发/fork 目标是
	// 用户消息，不点亮这一行——气泡自有 spinner）。
	const pendingAssistantKind = props.pendingHistoryMutation && (props.pendingHistoryMutation.kind === "edit" || props.pendingHistoryMutation.kind === "delete") && runContainsMessage(run, props.pendingHistoryMutation.messageId) ? props.pendingHistoryMutation.kind : null;
	return {
		allImages,
		content: (
			<>
				{/* 最终回答：本轮最后一条 assistant 文本，常驻、永不折叠 */}
				{finalItems.map((item) => (
					<div key={item.id} data-final-answer={run.id} data-message-id={item.id}>
						<FinalAnswer sessionId={props.sessionId} message={item.message} images={allImages} isStreaming={props.isStreaming ?? false} settle={settleId === item.id} onPreviewImage={props.onPreviewImage} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />
					</div>
				))}

				{/* 本轮产物：修改的文件 chip 行（与正文左对齐，细线分隔）。
				    位置：正文之后、操作栏之前——「改了哪些文件」属于本轮结论，
				    而非下一轮的输入（旧实现在 composer 上方的常驻卡片里，与轮次脱节）。
				    流式中不渲染：文件列表还在长，逐条冒出来会让正文区持续抖动。 */}
				<TurnFileChanges run={run} streaming={isRunLive || Boolean(props.isStreaming)} onOpenFile={props.onOpenFile} onDiffFile={props.onDiffFile} />

				<TurnRowActions
					replyText={replyText}
					containsImageGen={containsImageGen}
					resolvePlainText={resolvePlainText}
					targetRef={rowRef}
					replyFavorited={replyFavorited}
					replyMessageId={replyMessageId}
					onFavoriteReply={props.onFavoriteReply}
					onEnterMultiSelect={props.onEnterMultiSelect}
					onForkReply={!props.isStreaming && !props.isRuntimeBusy && props.onForkAssistantTurn ? () => props.onForkAssistantTurn?.(props.forkNextUserMessage) : undefined}
					onDeleteReply={!props.isStreaming && !props.isRuntimeBusy && Boolean(editableMessage?.message.id) && props.onDeleteMessage ? deleteMessage : undefined}
					showDuration={showDuration}
					duration={duration}
					showTurnModel={showTurnModel}
					turnModel={turnModel}
					pendingKind={pendingAssistantKind}
					revealOnHover={!props.isLatestRun}
				/>
			</>
		),
	};
}

/** 单视口只挂载回答和动作，不重复订阅过程组的折叠、跟随和跳转。 */
function useTurnRowRef() {
	const rowRef = useRef<HTMLElement | null>(null);
	useStreamSelectionPreserve(rowRef);
	return rowRef;
}

function FlatTurnOutcome(props: TurnRowProps) {
	const rowRef = useTurnRowRef();
	const displayItems = useMemo(() => buildTurnDisplay(props.run, { showThinking: props.showThinking, isComplete: !props.agentRunning, liveThinkingId: props.liveThinkingId }), [props.run, props.showThinking, props.agentRunning, props.liveThinkingId]);
	// Animate only the same mounted answer when streaming settles. Scrolling
	// back to a finished answer or changing sessions must not replay the fade.
	const tail = displayItems.at(-1);
	const liveId = props.isStreaming && tail?.kind === "interim-answer" ? tail.id : undefined;
	const finalId = tail?.kind === "final-answer" ? tail.id : undefined;
	const prevLiveIdRef = useRef<{ session?: string; id: string } | undefined>(undefined);
	const [settleId, setSettleId] = useState<string>();
	useLayoutEffect(() => {
		const prev = prevLiveIdRef.current;
		prevLiveIdRef.current = liveId ? { session: props.sessionId, id: liveId } : undefined;
		if (!prev || prev.session !== props.sessionId || prev.id !== finalId) {
			setSettleId(undefined);
			return;
		}
		setSettleId(finalId);
		const timer = window.setTimeout(() => setSettleId(undefined), 320);
		return () => window.clearTimeout(timer);
	}, [props.sessionId, liveId, finalId]);
	const outcome = useTurnOutcome(props, rowRef, displayItems, settleId);
	return (
		<article ref={rowRef} className={`turn-row group/turn mb-6 w-full min-w-0 max-w-full ${props.fresh ? "turn-row--fresh" : ""}`} data-message-id={props.run.id}>
			{props.includeAuthor && <TurnAuthorHeader backend={props.backend} acpToolId={props.acpToolId} endedAt={props.run.endedAt} />}
			<div className="flex min-w-0 flex-col gap-3 pt-3">{outcome.content}</div>
		</article>
	);
}

export const TurnRow = memo(FlatTurnOutcome, turnRowPropsEqual);

/**
 * TurnRow 自定义 memo 比较（阶段 0：历史 run 跳过重渲染）。
 *
 * 比较项：
 * - run：深度比较内容（sameAgentRunForRender），未变化的 run 不重渲染；
 * - 标量 props（backend/fresh/showThinking/isStreaming/liveThinkingId/agentRunning/isRuntimeBusy）：=== 比较；
 * - onOpenFile：栏级 cwd/project 变化时引用会更新，必须参与比较，否则历史工具按钮会继续调用旧栏上下文；
 * - 其余回调函数（onPreviewImage/onOpenExternal/onDiffFile/onEditMessage/onDeleteMessage/
 *   onEnterMultiSelect）：行为稳定（读 ref/setState），引用变化不影响渲染结果，忽略（同 FinalAnswer 惯例）。
 */
function turnRowPropsEqual(prev: TurnRowProps, next: TurnRowProps): boolean {
	// 流式 run：Live AnswerOutput 随 atom 更新；父级仍需在 isStreaming 边沿重渲染折叠态。
	if (prev.includeAuthor !== next.includeAuthor || prev.acpToolId !== next.acpToolId) return false;
	if (prev.isStreaming || next.isStreaming) return false;
	if (!sameAgentRunForRender(prev.run, next.run)) return false;
	return (
		prev.sessionId === next.sessionId &&
		prev.backend === next.backend &&
		prev.fresh === next.fresh &&
		prev.showThinking === next.showThinking &&
		prev.liveThinkingId === next.liveThinkingId &&
		prev.agentRunning === next.agentRunning &&
		prev.isRuntimeBusy === next.isRuntimeBusy &&
		prev.isLatestRun === next.isLatestRun &&
		prev.isLastAgentRun === next.isLastAgentRun &&
		// 收藏表变化才换引用（时间线 useMemo）：已收藏态变了星标要重绘，未变时保持记忆化。
		prev.favoritedMessageKeys === next.favoritedMessageKeys &&
		// pending 翻转必须重渲染：否则 spinner 永不出现（pending 是唯一会变的对象引用）。
		prev.pendingHistoryMutation === next.pendingHistoryMutation &&
		prev.onOpenFile === next.onOpenFile &&
		prev.forkNextUserMessage === next.forkNextUserMessage &&
		prev.onForkAssistantTurn === next.onForkAssistantTurn
	);
}
