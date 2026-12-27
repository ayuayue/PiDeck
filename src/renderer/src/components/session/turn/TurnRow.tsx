import { messageEntryId } from "../../../utils/sessionCommands";
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { atom, useAtomValue, useSetAtom } from "jotai";
import { selectAtom } from "jotai/utils";
import type { AgentBackend, ChatMessage, ImageContent } from "../../../../../shared/types";
import { liveTextActiveBySessionAtom, newTurnCollapseTickBySessionIdAtomFamily, runStepsVisibleMemoryBySessionIdAtomFamily, sendPinAnimatingBySessionIdAtomFamily, type PendingHistoryMutation, type RunStepsVisibleMemoryEntry } from "../../../atoms/session-atoms";
import { timelineRevealRequestsAtom, type TimelineRevealRequest } from "../../../atoms/timeline-reveal-atoms";
import { turnFlowSettingsAtom } from "../../../atoms/app-ui-atoms";
import { useStreamSelectionPreserve } from "../../../hooks/useStreamSelectionPreserve";
import { MessageScrollerGeometryContext, usePauseSessionFollow } from "../../agents/message-scroller-context";
import { Collapsible, CollapsibleContent } from "../../ui-shadcn/collapsible";
import { stripMarkdownAsync } from "../../../utils/stripMarkdownAsync";
import { favoriteMessageKey } from "../../favorites/favoriteIdentity";
import { buildTurnDisplay, hasFoldableContent, shouldShowReplyLoading } from "../timeline/buildTurnDisplay";
import { groupTurnProcess, lastProcessGroup } from "../timeline/groupTurnProcess";
import { sameTurnDisplayItem, sameTurnProcessNode } from "../timeline/structureReuse";
import { useLazyValue, useReusedList } from "../../../lib/hooks/use-render-reuse";
import { resolveLiveInterimId } from "../timeline/liveMount";
import { buildProcessSummary } from "../timeline/segmentSummary";
import { pickEditableAssistantMessage, visibleAssistantText } from "../timeline/editableAnswerTarget"; // visibleAssistantText 用于最终回答正文提取
import type { AgentRunItem, MessageItem } from "../timeline/types";
import { sameAgentRunForRender } from "../../app/AppUtils";
import { runContainsMessage } from "../timeline/runMessageLookup";
import { FinalAnswer } from "./FinalAnswer";
import { InterimAnswer } from "./InterimAnswer";
import { ReadingScope, useResetReadingScope, type ReadingScopePath } from "../timeline/useReadingState";
import { ProcessFold } from "./ProcessFold";
import { ProcessSummaryToggle } from "./ProcessSummaryToggle";
import { TurnRowActions } from "./TurnRowActions";
import { useProcessGroupOpenState } from "./useProcessGroupState";
import { TurnAuthorHeader } from "./TurnAuthorHeader";
import { SessionReplyLoading } from "../SessionTimelineOpeningState";
import { TurnFileChanges } from "./TurnFileChanges";
import { useTurnExecution } from "./useTurnExecution";
import { animateExecutionReveal, shouldKeepFollowingOnExpand } from "./executionReveal";
import type { DiffFileHandler } from "../ToolCallComponents";

/** sessionId 为空时的占位 atom：恒 false（无会话不挂 live）。 */
const NO_LIVE_TEXT_ATOM = atom(false);
/** sessionId 为空时的占位 atom：恒 0（无会话不订阅新一轮信号）。 */
const NO_TURN_TICK_ATOM = atom(0);
/** sessionId 为空时的占位 atom：恒 false（无会话不订阅发送置顶动画标记）。 */
const NO_SEND_PIN_ANIMATING_ATOM = atom(false);
/** sessionId 为空时的占位 atom：恒 undefined（无会话不订阅展开记忆）。 */
const NO_STEPS_MEMORY_ATOM = atom<RunStepsVisibleMemoryEntry | undefined>(undefined);
/** sessionId 为空时的占位 atom：恒 undefined（无会话不订阅跳转揭示请求）。 */
const NO_REVEAL_REQUEST_ATOM = atom<TimelineRevealRequest | undefined>(undefined);

/**
 * 一轮 AI 回答的扁平容器：左侧竖线聚合，内含思考/工具/回答。
 *
 * 展示语义（与用户确认）：
 * - 唯一「执行过程」折叠汇总按钮（run 开头，纯数字）；
 * - 思考/工具/中间回答原位穿插，共用一个 run 级折叠开关；
 * - 最终回答常驻、永不折叠；
 * - 生成时按设置展开。正常结束且最终回答就绪后收起；完成后用户可以自行重开。
 *
 * Live 正文由 InterimAnswer(mode=live) → AnswerOutput 订阅 atom，本组件不订 streaming store。
 */
export type TurnRowProps = {
	run: AgentRunItem;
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

export const TurnRow = memo(function TurnRow(props: TurnRowProps) {
	const { run } = props;
	const rowRef = useRef<HTMLElement | null>(null);
	// 流式期间保持划选（MarkdownStream 每帧重渲染会挤掉浏览器选区，见 hook 头注释）。
	// 挂在本轮容器上：live 正文与 settled 正文都在 rowRef 内，流式 churn 与 settle 换树都能覆盖。
	useStreamSelectionPreserve(rowRef);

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

	// 扁平展示序列：Live 与 History 共用 msg-thinking-* 身份（liveThinkingId 命中即挂步）。
	//
	// 结构复用（见 timeline/structureReuse）：`buildTurnDisplay` 每次调用都新建 entry 包装对象，
	// 即使 run.items 的条目引用没变。这里把内容等价的条目换回上一轮的对象，否则
	// `buildProcessSummary` / `groupTurnProcess` / `ProcessFold` 的 memo 全部按新引用失效，
	// 已展开的执行过程组每 50ms flush 重渲染一次。
	const displayItems = useReusedList(
		() =>
			buildTurnDisplay(run, {
				showThinking: props.showThinking,
				isComplete: !props.agentRunning,
				liveThinkingId: props.liveThinkingId,
			}),
		[run, props.showThinking, props.agentRunning, props.liveThinkingId],
		sameTurnDisplayItem,
	);

	const showProcessToggle = hasFoldableContent(displayItems);

	// 流式中最后一条中间回答 id（Live 挂载锚点）。
	const lastInterimId = useMemo(() => {
		let last: string | undefined;
		for (const item of displayItems) {
			if (item.kind === "interim-answer") last = item.id;
		}
		return last;
	}, [displayItems]);

	// 末条 Live 正文：挂在折叠容器外常显（避免 Radix Collapsible 卸载/收起导致无 DOM）。
	// 要求「存在活动正文流」且「本轮是最后一个 agent-run」才挂 live：
	// - 中间回复 message_end 后槽删（streaming=false）立即落回容器内 settled，
	//   消除双失明消失窗口（live 读空 + 容器内被跳过）；
	// - 被 steer 打断的旧轮尾部是空文本 interim（骨架挂载点），若允许旧轮挂 live，
	//   新一轮流式时旧轮会把会话槽里的新一轮正文再打印一遍——同一中间回复前后双份
	//   （2026-08 回归：判定逻辑见 resolveLiveInterimId，按轮级门控）。
	// 流式期间 content 每 50ms 变化但 streaming 不变 → 派生 boolean 引用稳定 → 零额外重渲染。
	const liveTextActive = useAtomValue(props.sessionId ? liveTextActiveBySessionAtom(props.sessionId) : NO_LIVE_TEXT_ATOM);
	const liveInterimId = useMemo(() => {
		const last = displayItems.find((item) => item.kind === "interim-answer" && item.id === lastInterimId);
		if (!last || last.kind !== "interim-answer") return undefined;
		return resolveLiveInterimId({
			sessionId: props.sessionId,
			lastInterimId,
			liveTextActive,
			lastMessageText: last.message.text,
			agentRunning: props.agentRunning,
			isStreaming: props.isStreaming,
			isLastAgentRun: props.isLastAgentRun,
		});
	}, [props.sessionId, props.agentRunning, props.isStreaming, props.isLastAgentRun, lastInterimId, displayItems, liveTextActive]);

	const processSummary = useMemo(() => buildProcessSummary(displayItems, isRunLive, liveInterimId), [displayItems, isRunLive, liveInterimId]);

	// live plain 卸下 → settled Markdown 挂上：只给刚卸下的那条 id 打一次 settle 淡入。
	const prevLiveIdRef = useRef<string | undefined>(undefined);
	const [settleId, setSettleId] = useState<string | undefined>(undefined);
	useEffect(() => {
		const prev = prevLiveIdRef.current;
		const next = liveInterimId;
		if (prev && !next) {
			setSettleId(prev);
			const timer = window.setTimeout(() => setSettleId(undefined), 320);
			prevLiveIdRef.current = next;
			return () => window.clearTimeout(timer);
		}
		prevLiveIdRef.current = next;
		return undefined;
	}, [liveInterimId]);

	// run 级折叠状态（一个开关控制全部思考/工具/中间回答步骤）
	// 最终回答在过程之外；只有它到达才结束本轮自动展开。
	// 翻页会改变行首、React key 和 DOM 锚点，但不会产生一次新的回复。
	const first = run.items[0];
	const owner = first && ("messages" in first ? first.messages[0] : first.message)?.meta;
	const disclosureId = typeof owner?.historyReplyId === "string" ? "history:" + owner.historyReplyId : run.id;
	const hasFinalAnswer = owner?.historyReplyFinished === true || displayItems.some((item) => item.kind === "final-answer");
	// 流式对话行为设置（App 同步写入）+ 新一轮信号（composer 发送成功后 bump）。
	// 设置变化低频；tick 经 atomFamily selectAtom 隔离，跨会话 bump 不触发本行重渲染。
	const flowSettings = useAtomValue(turnFlowSettingsAtom);
	const newTurnCollapseTick = useAtomValue(props.sessionId ? newTurnCollapseTickBySessionIdAtomFamily(props.sessionId) : NO_TURN_TICK_ATOM);
	// 发送置顶动画进行中：此时收起上一轮会让上方内容骤缩，视口先向上再向下（见 useTurnExecution）。
	const sendPinAnimating = useAtomValue(props.sessionId ? sendPinAnimatingBySessionIdAtomFamily(props.sessionId) : NO_SEND_PIN_ANIMATING_ATOM);
	// 只记录用户操作，按会话与回复隔离。
	const stepsVisibleMemoryAtom = useMemo(() => (props.sessionId ? selectAtom(runStepsVisibleMemoryBySessionIdAtomFamily(props.sessionId), (map) => map[disclosureId] ?? undefined, Object.is) : NO_STEPS_MEMORY_ATOM), [props.sessionId, disclosureId]);
	const stepsVisibleMemory = useAtomValue(stepsVisibleMemoryAtom);
	const setRunStepsMemoryAtom = useSetAtom(runStepsVisibleMemoryBySessionIdAtomFamily(props.sessionId ?? ""));
	const onStepsVisibleMemoryChange = useCallback(
		(entry: RunStepsVisibleMemoryEntry | undefined) => {
			const runId = disclosureId;
			if (!props.sessionId || !runId) return;
			setRunStepsMemoryAtom((prev) => {
				if (!entry && !prev[runId]) return prev;
				const next = { ...prev };
				if (!entry) delete next[runId];
				else next[runId] = entry;
				return next;
			});
		},
		[props.sessionId, disclosureId, setRunStepsMemoryAtom],
	);
	// 展开「执行过程」会当场把会话内容撑高。跟底且正在跑的最新轮保留跟底（逐帧贴底、继续跟随）；
	// 其它情形沿用旧阅读语义：解锁跟底、视口停在原地，只平滑撑开高度（策略见 executionReveal.ts）。
	const geometry = useContext(MessageScrollerGeometryContext);
	const pauseSessionFollow = usePauseSessionFollow();
	const executionDetailsRef = useRef<HTMLDivElement | null>(null);
	const cancelExecutionRevealRef = useRef<(() => void) | null>(null);
	// 用户点开折叠时记下：点之前 controller 是否在跟底（restoreAt 之后读不到原值）。
	const pendingExecutionRevealRef = useRef<{ following: boolean; at: number } | null>(null);
	useEffect(
		() => () => {
			cancelExecutionRevealRef.current?.();
			cancelExecutionRevealRef.current = null;
		},
		[],
	);
	const { stepsVisible, setStepsVisibleFromUser } = useTurnExecution({
		runId: disclosureId,
		agentRunning: props.agentRunning,
		hasFinalAnswer,
		isLatestRun: props.isLatestRun,
		expandInterimDuringStream: flowSettings.expandInterimDuringStream,
		newTurnCollapseTick,
		sendPinAnimating,
		stepsVisibleMemory,
		onStepsVisibleMemoryChange: props.sessionId ? onStepsVisibleMemoryChange : undefined,
	});

	// 跳转揭示请求：目标消息（会话内查找/跨会话搜索的命中）属于本轮时展开执行过程折叠栏，
	// 让折叠区里的中间回答/工具节点挂载出来——已完成轮默认折叠，Radix 收起会整块卸载，
	// controller 只扩轮次窗口永远挂不出这些节点，旧行为最后只能弹「未能跳转」。
	// 每个请求对象只处理一次。清除后重新跳同一目标也能再次打开。
	const revealSessionId = props.sessionId;
	const revealRequestAtom = useMemo(() => (revealSessionId ? selectAtom(timelineRevealRequestsAtom, (requests) => requests[revealSessionId], Object.is) : NO_REVEAL_REQUEST_ATOM), [revealSessionId]);
	const revealRequest = useAtomValue(revealRequestAtom);
	const lastReveal = useRef<TimelineRevealRequest | undefined>(undefined);
	useEffect(() => {
		if (!revealRequest || lastReveal.current === revealRequest) return;
		if (!runContainsMessage(run, revealRequest.messageId)) return;
		lastReveal.current = revealRequest;
		setStepsVisibleFromUser(true);
	}, [revealRequest, run, setStepsVisibleFromUser]);

	// 中间内容（思考/工具/中间回答）与最终回答分组：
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
	/* ── 过程组（唯一展示方式；平铺渲染已于 2027-02 下线） ──
	 * 纯函数把扁平序列切成「中间回复 / 过程组 / 一级行」交替序列（见 timeline/groupTurnProcess.ts）。
	 * 手风琴语义（与用户确认）：
	 * - 开关「自动展开最新过程组」开启时，自动槽指向**最新**的那个过程组；
	 * - 出现新组 → 槽位推进 → 上一个自动组随之关闭；用户手动打开的组不受影响；
	 * - 开关关闭（默认）→ 自动槽永远为空，所有组保持折叠，只能手动点开；
	 * - 大折叠栏关闭 → 退场后清空两通道；翻页导致的展开态卸载则保留组开合记忆。
	 */
	// 同上一层的道理：`groupTurnProcess` 每次新建过程组节点对象，成员引用相同时也一样。
	const processNodes = useReusedList(() => groupTurnProcess(displayItems), [displayItems], sameTurnProcessNode);
	const latestProcessGroupId = useMemo(() => lastProcessGroup(processNodes)?.id, [processNodes]);
	// 历史页初次挂载时，不让折叠内容逐行读取动画样式。首次打开后保留退场动画。
	const [processMounted, setProcessMounted] = useState(stepsVisible);
	useEffect(() => {
		if (stepsVisible) setProcessMounted(true);
	}, [stepsVisible]);
	const { groupState: processGroupState, toggleGroup: toggleProcessGroup, syncLatestGroup: syncLatestProcessGroup, clearAutoGroup: clearAutoProcessGroup, reset: resetProcessGroups } = useProcessGroupOpenState(props.sessionId, disclosureId);
	const readingScope = useMemo<ReadingScopePath>(() => [disclosureId], [disclosureId]);
	const resetNestedReading = useResetReadingScope(readingScope);
	// Let only the outer fold animate. A quick reopen applies the pending reset before showing the subtree.
	const pendingNestedReset = useRef<{ latestGroupId: string | undefined } | undefined>(undefined);
	const suppressAutoOnOuterOpenRef = useRef(false);
	const finishNestedReset = useCallback(
		(force = false) => {
			const pending = pendingNestedReset.current;
			if (!pending && !force) return;
			pendingNestedReset.current = undefined;
			resetNestedReading();
			resetProcessGroups(pending?.latestGroupId ?? latestProcessGroupId);
		},
		[latestProcessGroupId, resetNestedReading, resetProcessGroups],
	);
	const setExecutionOpen = (open: boolean) => {
		cancelExecutionRevealRef.current?.();
		cancelExecutionRevealRef.current = null;
		if (open) {
			// 先记下读者点开前是否真的在跟底（引擎 isAtBottom 且 controller autoScroll，可选链在无几何时返回 undefined→false）。
			pendingExecutionRevealRef.current = { following: geometry?.isFollowing?.() === true, at: Date.now() };
			suppressAutoOnOuterOpenRef.current = true;
			finishNestedReset(true);
		} else {
			pendingExecutionRevealRef.current = null;
			pauseSessionFollow();
			pendingNestedReset.current = { latestGroupId: latestProcessGroupId };
		}
		setStepsVisibleFromUser(open);
	};
	// 用户点开外层折叠后，在同一提交的布局阶段决定「保留跟底 / 解锁停在原地」并启动高度动画。
	// 自动展开（流式/跳转揭示）不置 pending 标记，保持原行为不走动画。
	useLayoutEffect(() => {
		const pending = pendingExecutionRevealRef.current;
		if (!stepsVisible || !pending) return;
		pendingExecutionRevealRef.current = null;
		// 过期标记（点击后 stepsVisible 并未变真）：丢弃，不让之后的自动展开误用旧跟底状态。
		if (Date.now() - pending.at > 1000) return;
		const scroller = geometry?.scrollRef.current;
		const block = executionDetailsRef.current;
		if (!scroller || !block || !geometry) return;
		const scrollerRect = scroller.getBoundingClientRect();
		const blockRect = block.getBoundingClientRect();
		const blockBottom = blockRect.bottom - scrollerRect.top + scroller.scrollTop;
		const belowBlockPx = scroller.scrollHeight - blockBottom;
		// 首次挂载时 Radix 已把 inline animationName 置 none（块为自然全高）；二次展开时 CSS 动画在 0% 起点、
		// scrollHeight 仍能给出完整内容高度。两种情形都取「完整展开高度」参与可容纳判定。
		const blockHeightPx = Math.max(blockRect.height, block.scrollHeight);
		// 正在跑的最新轮：还没有最终回答，折叠栏下面的 live 中间段属于同一轮的过程输出。
		const liveLatest = props.isLatestRun === true && !hasFinalAnswer && Boolean(props.agentRunning || props.isStreaming);
		const keepFollowing = shouldKeepFollowingOnExpand({
			following: pending.following,
			liveLatest,
			virtualRow: block.closest("[data-virtual-run-id]") !== null,
			blockHeightPx,
			belowBlockPx,
			clientHeightPx: scroller.clientHeight,
		});
		// 不保留跟底：先解锁并停在原地（旧语义），只让高度平滑撑开；不把摘要/最终回答滚走。
		if (!keepFollowing) geometry.restoreAt(scroller.scrollTop);
		cancelExecutionRevealRef.current?.();
		cancelExecutionRevealRef.current = animateExecutionReveal({ block });
	}, [stepsVisible, geometry]);
	// 收起（手动点收起、自动收起、新一轮收起）时取消在途的首次展开 WAAPI，让 CSS 收起动画接管。
	useLayoutEffect(() => {
		if (stepsVisible) return;
		pendingExecutionRevealRef.current = null;
		cancelExecutionRevealRef.current?.();
		cancelExecutionRevealRef.current = null;
	}, [stepsVisible]);
	useEffect(() => {
		if (!stepsVisible) return;
		if (suppressAutoOnOuterOpenRef.current) {
			if (latestProcessGroupId === undefined) return;
			suppressAutoOnOuterOpenRef.current = false;
			resetProcessGroups(latestProcessGroupId);
			return;
		}
		// 关闭自动展开：只清掉自动槽（已亲手点开的组保持打开），之后新组也不再自动弹开。
		if (!flowSettings.expandLatestProcessGroup) {
			clearAutoProcessGroup();
			return;
		}
		syncLatestProcessGroup(latestProcessGroupId);
	}, [flowSettings.expandLatestProcessGroup, stepsVisible, latestProcessGroupId, clearAutoProcessGroup, resetProcessGroups, syncLatestProcessGroup]);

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
	// 「复制为文本」那一刻才按需加载并解析，避免 remark-parse/unified 进首屏。
	const resolvePlainText = useLazyValue(() => (replyText ? stripMarkdownAsync(replyText) : ""), [replyText]);
	// 收藏身份与右键菜单同源（会话 + 消息 id）：星标显示实心即表示这条回复已在收藏里，再点即取消。
	const replyMessageId = editableMessage?.message.id ?? null;
	const replyFavoriteKey = replyMessageId ? favoriteMessageKey(props.sessionId ?? null, replyMessageId) : null;
	const replyFavorited = replyFavoriteKey ? (props.favoritedMessageKeys?.has(replyFavoriteKey) ?? false) : false;
	// 只在本轮结束后显示：流式期间模型名跟着正文一起长出来，既干扰阅读也像「已经定稿」的断言；
	// 回看历史轮用的是哪个模型只关心定论，故与固定耗时（showDuration 的非 live 分支）同一时机出现。
	const showTurnModel = !isRunLive && Boolean(turnModel);

	const showReplyLoading = allImages.length === 0 && shouldShowReplyLoading(displayItems, isRunLive, liveInterimId);
	if (!showReplyLoading && displayItems.length === 0 && allImages.length === 0) return null;

	const deleteMessage = () => {
		const targetId = assistantMessages.at(-1)?.message.id;
		if (targetId) props.onDeleteMessage?.(targetId, messageEntryId(assistantMessages.at(-1)?.message));
	};
	// 助手回复编辑/删除的即时反馈：本轮即 pending 目标时动作栏转 spinner（重发/fork 目标是
	// 用户消息，不点亮这一行——气泡自有 spinner）。
	const pendingAssistantKind = props.pendingHistoryMutation && (props.pendingHistoryMutation.kind === "edit" || props.pendingHistoryMutation.kind === "delete") && runContainsMessage(run, props.pendingHistoryMutation.messageId) ? props.pendingHistoryMutation.kind : null;

	return (
		<article
			ref={rowRef}
			className={`turn-row group/turn mb-6 w-full min-w-0 max-w-full ${props.agentRunning && !isComplete ? "turn-row--running" : isComplete ? "turn-row--complete" : "turn-row--pending"} ${props.fresh ? "turn-row--fresh" : ""}`}
			data-message-id={run.id}
			data-collapsed-history-reply-id={!stepsVisible && typeof owner?.historyReplyId === "string" ? owner.historyReplyId : undefined}
		>
			<div className="flex min-w-0 flex-col gap-3">
				{/* 行头：头像 + Pi/DSH 署名 + 时间。耗时与本轮模型名都不放行头——回复生成时用户视线在底部，
				    统一显示在 turn 尾部（见底部耗时行），不用翻回开头看跑了多久、用的是哪个模型。 */}
				<TurnAuthorHeader backend={props.backend} acpToolId={props.acpToolId} endedAt={run.endedAt} />
				{showReplyLoading && <SessionReplyLoading />}

				{/* 执行过程折叠栏：中间内容（思考/工具/中间回答）统一收进容器，
				    由 stepsVisible 整体控制显隐；最终回答在容器外常驻。
				    CollapsibleContent 自带高度过渡动画（scrollHeight 渐变），
				    折叠/展开是 scrollHeight 高度渐变而非 display:none 突变。 */}
				{showProcessToggle && (
					<Collapsible
						className="execution-summary"
						open={stepsVisible}
						// Radix 传入目标 open；必须 set 而非 toggle，否则受控更新会把状态打反。
						onOpenChange={setExecutionOpen}
					>
						<ProcessSummaryToggle summary={processSummary} expanded={stepsVisible} onToggle={() => setExecutionOpen(!stepsVisible)} />
						{(stepsVisible || processMounted) && (
							<CollapsibleContent ref={executionDetailsRef} inert={!stepsVisible} motionClassName="motion-safe:data-[state=open]:animate-pideck-execution-expand motion-safe:data-[state=closed]:animate-pideck-execution-collapse" className="execution-summary-details data-[state=open]:overflow-visible">
								{/* 过程组是唯一展示方式：扁平渲染已下线，这里只保留一条路径 */}
								<ReadingScope.Provider value={readingScope}>
									<ProcessFold
										nodes={processNodes}
										readingId={disclosureId}
										stepsVisible={stepsVisible}
										agentRunning={props.agentRunning}
										showThinking={props.showThinking}
										sessionId={props.sessionId}
										liveInterimId={liveInterimId}
										groupState={processGroupState}
										revealMessageId={revealRequest?.messageId}
										onToggleGroup={toggleProcessGroup}
										onOpenFile={props.onOpenFile}
										onOpenExternal={props.onOpenExternal}
										onCollapse={() => setExecutionOpen(false)}
										onUnmount={finishNestedReset}
									/>
								</ReadingScope.Provider>
							</CollapsibleContent>
						)}
					</Collapsible>
				)}
				{/* Live 正文：折叠容器外常显，确保流式 DOM 可采样、不被 Collapsible 卸载 */}
				{liveInterimId && props.sessionId && <InterimAnswer mode="live" sessionId={props.sessionId} hidden={false} isStreaming={Boolean(props.isStreaming || props.agentRunning || liveInterimId)} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />}

				{/* 最终回答：本轮最后一条 assistant 文本，常驻、永不折叠 */}
				{finalItems.map((item) => (
					<div key={item.id} data-final-answer={run.id} data-message-id={item.id}>
						<FinalAnswer message={item.message} images={allImages} isStreaming={props.isStreaming ?? false} settle={settleId === item.id} onPreviewImage={props.onPreviewImage} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />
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
			</div>
		</article>
	);
}, turnRowPropsEqual);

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
