import { StoredHistoryBody } from "../timeline/StoredHistoryBody";
import { timelineBodySegments } from "../timeline/timelineStoredHistoryProjection";
import type { ChatMessage } from "../../../../../shared/types";

function LegacyStoredInterim({ sessionId, message, onOpenExternal, onOpenFile }: { sessionId: string; message: ChatMessage; onOpenExternal: (url: string) => void; onOpenFile?: (path: string) => void }) {
	const body = useMemo(() => timelineBodySegments([message], "text"), [message]);
	return <StoredHistoryBody sessionId={sessionId} messageId={message.id} text={message.text} body={body} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />;
}
import { ChevronUp } from "lucide-react";
import { memo, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useReadingState } from "../timeline/useReadingState";
import { MessageScrollerGeometryContext } from "../../agents/message-scroller-context";
import { t } from "../../../i18n";
import type { TurnProcessNode } from "../timeline/groupTurnProcess";
import { boundMountedSteps, PROCESS_FOLD_NODE_LIMIT } from "../timeline/turnMountBudget";
import { useStableKeyedHandlers } from "../../../lib/hooks/use-render-reuse";
import { ErrorStep } from "./ErrorStep";
import { InterimAnswer } from "./InterimAnswer";
import { ProcessGroupStep } from "./ProcessGroupStep";
import { RetryStep } from "./RetryStep";
import { useFreshEntryIds } from "./useFreshEntryIds";
import type { ProcessGroupOpenState } from "./useProcessGroupState";
import { isGroupOpen } from "./useProcessGroupState";

/**
 * 大折叠栏的内容区（过程组模式）。
 *
 * 语义（用户已确认，对齐 DSH standard 模式）：
 * - 严格按 `groupTurnProcess` 给出的原始时序交替渲染「中间回复 / 过程组 / 一级行」；
 * - 中间回复保持正文样式，不加任何视觉标记；
 * - 过程组自行折叠，组体默认收起（由 `open` 控制）；
 * - 重试 / 错误是**与中间回复同级**的一级行（它们同时是组边界，由分组层决定）；
 * - 最终回答不在这里（`FinalAnswer` 在大折叠栏外常驻）。
 *
 * 挂载预算：`nodes` 与组内成员各自套 `boundMountedSteps`（尾部窗口 + 「显示更早」入口），
 * 否则极端会话（一轮上百步、单组上百成员）会重演 2026-08 渲染进程 OOM 事故。
 */
export type ProcessFoldProps = {
	nodes: readonly TurnProcessNode[];
	readingId?: string;
	/** 大折叠栏是否展开（本组件只在展开时被挂载，保留该 prop 供入口按钮与收起按钮使用） */
	stepsVisible: boolean;
	/** 本轮是否仍在跑：决定最后一个过程组走「正在…」文案 */
	agentRunning?: boolean;
	showThinking?: boolean;
	sessionId?: string;
	/** 当前 live 中间回复 id：它由 TurnRow 挂在大折叠栏外渲染，这里跳过以免双份 */
	liveInterimId?: string;
	/** 本轮的组开合状态（手风琴：自动槽 + 手动集合） */
	groupState: ProcessGroupOpenState;
	revealMessageId?: string;
	onToggleGroup: (groupId: string, open: boolean) => void;
	onOpenFile?: (path: string) => void;
	onOpenExternal: (url: string) => void;
	onCollapse: () => void;
	onUnmount?: () => void;
};

export const ProcessFold = memo(function ProcessFold(props: ProcessFoldProps) {
	const geometry = useContext(MessageScrollerGeometryContext);
	// “显示更早”是阅读选择，重挂不应抹掉已经打开的批次。
	const [nodeExpansion, setNodeExpansion] = useReadingState("steps", props.readingId);
	const mounted = useMemo(() => boundMountedSteps(props.nodes, PROCESS_FOLD_NODE_LIMIT, nodeExpansion), [props.nodes, nodeExpansion]);
	// 自然高度由会话时间线统一滚动和跟随；这里仅用分批挂载约束长过程的 DOM。
	// 只有本轮仍在跑、且**最后一个节点就是这个组**时它才算「运行中」（决定 shimmer 与「正在…」文案）。
	// 用**节点 id** 而不是数组下标判定：下面渲染的是下界切片 `mounted.items`，
	// 下标在裁剪后与 `props.nodes` 不对应，按下标比较会把「运行中」标到错误的组上。
	// 尾部判定不能用「最后一个组」（2026-08 审计修复）：尾部一旦追加中间回复 / 重试 / 错误行，
	// 说明那个组已经跑完，继续挂 shimmer 报「正在…」就是在撒谎。
	// 组开合回调按 node.id 缓存稳定引用：`onToggle` 原来每次渲染都是新的内联箭头，
	// 会把 59 个 ProcessGroupStep 的 memo 全部击穿（等于每个都没写 memo）。
	// 行为侧读 ref，所以回调始终调用最新的 onToggleGroup，引用却保持不变。
	const onToggleGroupRef = useRef(props.onToggleGroup);
	onToggleGroupRef.current = props.onToggleGroup;
	const onUnmountRef = useRef(props.onUnmount);
	onUnmountRef.current = props.onUnmount;
	useEffect(() => () => onUnmountRef.current?.(), []);
	const getToggle = useStableKeyedHandlers((nodeId: string) => (open: boolean) => onToggleGroupRef.current(nodeId, open));

	const lastNode = props.nodes[props.nodes.length - 1];
	const runningGroupId = props.agentRunning && lastNode?.kind === "group" ? lastNode.id : undefined;
	const visibleNodes = useMemo(() => mounted.items.filter((node) => !(node.kind === "interim" && node.id === props.liveInterimId)), [mounted.items, props.liveInterimId]);
	const freshNodeIds = useFreshEntryIds(
		visibleNodes.map((node) => node.id),
		Boolean(props.agentRunning && props.stepsVisible),
	);
	// ACP 等不走 agents:text-stream 独立通道的后端会把流式正文直接投影到末条 pending
	// interim；标为运行中后交给 AnswerOutput 走 MarkdownStream 流式路径（平滑出字 + 淡入 + 轻量插件），
	// 不影响 pi/DSH（后者由外层 liveInterimId 接管，且已落盘中间段 stopReason 为 toolUse 而非 pending）。
	const runningInterimId = props.agentRunning && lastNode?.kind === "interim" && lastNode.id !== props.liveInterimId && lastNode.message.stopReason === "pending" ? lastNode.id : undefined;

	const renderNode = (node: TurnProcessNode): ReactNode => {
		switch (node.kind) {
			case "group":
				return (
					<ProcessGroupStep
						group={node}
						revealMessageId={props.revealMessageId}
						running={node.id === runningGroupId}
						open={isGroupOpen(props.groupState, node.id)}
						onToggle={getToggle(node.id)}
						showThinking={props.showThinking}
						sessionId={props.sessionId}
						onOpenFile={props.onOpenFile}
						onOpenExternal={props.onOpenExternal}
					/>
				);
			case "interim":
				// live 那一条由 TurnRow 挂在大折叠栏外，这里跳过以免同一段正文出现两份
				if (node.id === props.liveInterimId) return null;
				// 中间回复引用锚点：settled 正文根节点带 data-message-id，划选可解析来源消息。
				if (props.sessionId && node.message.meta?.timelineDeferredText === true) {
					return <LegacyStoredInterim sessionId={props.sessionId} message={node.message} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />;
				}
				return <InterimAnswer mode="settled" text={node.message.text} hidden={false} isStreaming={node.id === runningInterimId} variant="process" messageId={node.id} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />;
			case "entry": {
				// 自动重试 / 错误诊断：与中间回复同级的一级行（状态色沿用现状，不做改动）。
				// `TurnStandaloneEntry` 的联合只有这两种，用局部常量收窄即可，不需要兜底分支。
				const { entry } = node;
				return entry.kind === "retry-entry" ? <RetryStep group={{ kind: "retry-group", id: entry.id, message: entry.message }} hidden={false} /> : <ErrorStep group={{ kind: "error-group", id: entry.id, message: entry.message }} hidden={false} />;
			}
		}
	};

	return (
		// 块级流而非 flex 列：这里是无间距的一长串行，flex 的每次重排都要遍历全部 item，
		// 而展开态下一级节点可达上百个（见 timeline.css 的 .execution-summary-details 说明）。
		// 不在根节点挂 `onClickCapture`（2026-11 修正）：整块捕获等于「点一下就永久停掉会话跟随」，
		// 点外链/划选/复制都被误伤；真正需要停的只有「显示更早」这类当场长高的动作。
		<div className="min-w-0">
			{mounted.hiddenCount > 0 && (
				// 超出挂载预算的早期条目入口：与既有「显示更早的 N 条步骤」同款观感；
				// 收起动画期间保留占位（仅禁用点击）避免第 0 帧骤缩，随 Radix 退场一并卸载。
				<button
					type="button"
					disabled={!props.stepsVisible}
					className="mt-1 inline-flex h-[26px] items-center gap-2 self-start rounded-[var(--radius-md)] border border-border-subtle bg-[var(--color-chat-card-bg)] px-3 text-chat-detail font-medium text-text-secondary transition-colors hover:border-border-strong hover:bg-bg-hover hover:text-text-primary"
					onClick={() => {
						// 多挂一批一级节点就是把「上方内容」变高：先停会话跟底，否则阅读位置会被抽走。
						const scroll = geometry?.scrollRef.current;
						if (scroll) geometry?.restoreAt(scroll.scrollTop);
						setNodeExpansion((prev) => (prev ? { anchor: prev.anchor, batches: prev.batches + 1 } : { anchor: props.nodes.length, batches: 1 }));
					}}
					title={t("timeline.showEarlierSteps", { count: Math.min(PROCESS_FOLD_NODE_LIMIT, mounted.hiddenCount) })}
				>
					<ChevronUp size={12} aria-hidden="true" />
					<span>{t("timeline.showEarlierSteps", { count: Math.min(PROCESS_FOLD_NODE_LIMIT, mounted.hiddenCount) })}</span>
				</button>
			)}
			<div data-process-fold-content="" className="flow-root min-w-0">
				{mounted.items.map((node) => {
					const rendered = renderNode(node);
					if (rendered === null) return null;
					const isFresh = freshNodeIds.has(node.id);
					return (
						<div key={node.id} className={isFresh ? "min-w-0 [contain:layout] motion-safe:animate-pideck-step-clip-in" : "min-w-0 [contain:layout]"}>
							{rendered}
						</div>
					);
				})}
			</div>
			<button type="button" disabled={!props.stepsVisible} className="execution-summary-collapse" onClick={props.onCollapse} title={t("common.collapse")}>
				<ChevronUp size={12} aria-hidden="true" />
				<span>{t("common.collapse")}</span>
			</button>
		</div>
	);
});
