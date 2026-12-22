import { CircleArrowDown } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import type { SessionTimelineController } from "../../hooks/useSessionTimelineController";
import type { SessionMessageTimelineProps } from "./SessionMessageTimeline";
import { SessionMessageTimeline } from "./SessionMessageTimeline";
import { liveThinkingStreamingBySessionAtom, liveTextStreamingBySessionAtom, outlineItemsBySessionIdAtomFamily, sessionHistoryMutationOverlayBySessionIdAtomFamily } from "../../atoms";
import { ReadingSession } from "./timeline/useReadingState";
import { isPendingRailItemId, mergeOutlineRailItems, pendingEntryIdOf } from "./timeline/outlineRailTicks";
import type { SessionOutlineEntry } from "../../../../shared/types/outline";
import { formatTime, summarizeMessage } from "../app/AppUtils";
import { replaceExpandedRefBlocksWithLabels } from "../../../../shared/expandedRefBlocks";
import { Button } from "../ui-shadcn/button";
import { chatContentWidthStyle } from "./chatContentWidth";
import { getI18nLocale, t, type TranslationKey } from "../../i18n";
import type { AgentRunItem } from "./timeline/types";
import { ConversationOutline } from "./SurfaceComponents";
import { areOutlineRailItemsEqual } from "./timeline/outlineRailActive";

const HISTORY_OVERLAY_COPY: Record<string, TranslationKey> = {
	stopping: "message.historyOverlay.stopping",
	mutating: "message.historyOverlay.mutating",
	reloading: "message.historyOverlay.reloading",
	activating: "message.historyOverlay.activating",
	forking: "message.historyOverlay.forking",
	resending: "message.historyOverlay.resending",
	editing: "message.historyOverlay.editing",
	deleting: "message.historyOverlay.deleting",
	rewinding: "message.historyOverlay.rewinding",
};

/**
 * 中栏表面：只承载对话时间线。轨迹复盘已迁到右侧抽屉独立 tab。
 */
export function SessionSurfaceStage(props: {
	sessionId: string;
	sessionTimeline: SessionTimelineController;
	timelineProps: Omit<SessionMessageTimelineProps, "sessionId" | "controller">;
	isRestarting: boolean;
	isReloading?: boolean /** 由 SessionView 统一取一次后下传（判据 outlineDirectorySingleSource）。 */;
	outlineDirectory: SessionOutlineEntry[];
}) {
	const { sessionId, sessionTimeline, timelineProps, isRestarting, isReloading = false, outlineDirectory } = props;
	// 切换已缓存的会话时，目录可能先于正文挂载。按实际节点更新滑块与目录的订阅。
	const [viewport, setViewport] = useState<HTMLElement | null>(null);
	const timelineRef = timelineProps.timelineRef ?? sessionTimeline.timelineRef;
	const attachViewport = useCallback(
		(node: HTMLElement | null) => {
			timelineRef.current = node;
			setViewport(node);
		},
		[timelineRef],
	);
	const outlineViewport = useMemo(() => ({ current: viewport }), [viewport]);
	// Assistant streaming rebuilds the derived array; equal user checkpoints should not rerender the rail.
	const outlineItemsAtom = useMemo(() => selectAtom(outlineItemsBySessionIdAtomFamily(sessionId), (items) => items, areOutlineRailItemsEqual), [sessionId]);
	const outlineItems = useAtomValue(outlineItemsAtom);
	// 刻度只收用户提问（buildOutline），条数就是提问数；助手回复增删都不必重拉目录。
	// 目录由 SessionView 取一次、作为 prop 传下来 —— 本组件不再自己调 useSessionOutlineDirectory。
	// 事故（2026-11-27）：两处各调一次、第二个参数不同（messages.length vs outlineItems.length），
	// 于是两条路径在不同时刻重拉目录、各自存一份快照，过渡期间长度不同：
	// 状态栏读一份、导轨读另一份，「78 轮 / 79 条」以反方向再出现。
	// 判据：tests/outlineDirectorySingleSource.test.mjs（调用点必须恰好 1 处）。
	const directory = outlineDirectory;
	// 目录项 → 导轨卡片：标题用索引预览（与已加载标题同一套归一，加载前后是同一句话），
	// 时间与已加载项同一格式化口（此前误塞原始 ISO）。
	// 标题兜底走 t()，而 t() 读模块级 locale 且不订阅变化：locale 必须进依赖，
	// 否则切语言后未加载项的标题会停在旧语言（依赖里那次调用就是判据本身）。
	const directoryRailItems = useMemo(
		() =>
			directory.map((entry) => ({
				entryId: entry.entryId,
				persistedTimestamp: entry.persistedTimestamp,
				title: entry.preview ? summarizeMessage(replaceExpandedRefBlocksWithLabels(entry.preview)) : t("outline.turnFallback", { index: entry.turnOrdinal + 1 }),
				time: entry.timestamp ? formatTime(Date.parse(entry.timestamp)) : "",
			})),
		[directory, getI18nLocale()],
	);
	const railItems = useMemo(() => mergeOutlineRailItems(outlineItems, directoryRailItems), [outlineItems, directoryRailItems]);
	// 由同一控制器处理双向精确条目读取，导轨仅解析目标身份。
	const pendingRailJump = useCallback(
		(id: string) => {
			const target = isPendingRailItemId(id) ? pendingEntryIdOf(id) : id;
			if (target) sessionTimeline.jumpToMessage(target);
		},
		[sessionTimeline],
	);
	const mutationKind = useAtomValue(sessionHistoryMutationOverlayBySessionIdAtomFamily(sessionId));
	// 「回到底部」上的新内容提示：用户上滚阅读时，流式文本/思考继续产出或尾部新增了消息 → 亮小圆点；
	// 回到最新（showScrollToBottom 变 false）即清除。只做布尔提示，不显示跳动的计数。
	const liveTextStreaming = useAtomValue(liveTextStreamingBySessionAtom(sessionId));
	const liveThinkingStreaming = useAtomValue(liveThinkingStreamingBySessionAtom(sessionId));
	// 盯尾部消息对象本身，而不是 totalMessageCount：上滚触发的历史 prepend 也会让总数变多，
	// 那不是「新内容」；真正的追加/更新会替换尾部消息引用。
	const tailMessage = sessionTimeline.visibleMessages[sessionTimeline.visibleMessages.length - 1];
	const showScrollToBottom = sessionTimeline.showScrollToBottom;
	const [hasNewOutput, setHasNewOutput] = useState(false);
	// 首次/切会话：以当前尾部消息为基线，不在刚打开会话时误报「新内容」。
	const newOutputBaselineRef = useRef<{ sessionId: string; tail: typeof tailMessage }>({ sessionId, tail: tailMessage });
	if (newOutputBaselineRef.current.sessionId !== sessionId) newOutputBaselineRef.current = { sessionId, tail: tailMessage };
	useEffect(() => {
		if (!showScrollToBottom) {
			newOutputBaselineRef.current = { sessionId, tail: tailMessage };
			setHasNewOutput(false);
			return;
		}
		const tailChanged = tailMessage !== newOutputBaselineRef.current.tail;
		newOutputBaselineRef.current = { sessionId, tail: tailMessage };
		if (tailChanged || liveTextStreaming || liveThinkingStreaming) setHasNewOutput(true);
	}, [sessionId, showScrollToBottom, tailMessage, liveTextStreaming, liveThinkingStreaming]);
	// 热重载（扩展/技能）不重启进程、也不改会话文件，但它会重建扩展运行时；
	// 只转小按钮时用户看不出会话侧有任何变化，所以同样落一层「正在重载」遮罩。
	const liveOverlayVisible = isRestarting || isReloading || Boolean(mutationKind);
	const showNewOutputHint = showScrollToBottom && hasNewOutput && !liveOverlayVisible;
	const liveOverlayLabel = isReloading ? t("message.historyOverlay.reloadingResources") : isRestarting ? t("app.restarting") : mutationKind ? t(HISTORY_OVERLAY_COPY[mutationKind] ?? "message.historyOverlay.mutating") : t("app.restarting");
	// 转场衔接：fork 切会话时新会话侧的遮罩在首帧前即挂好（hook 侧先挂目标、再清源），
	// 这里只需冻结旧文案 60ms 避免淡出瞬间文案跳变，真实淡出走 transition-opacity。
	const [overlayVisible, setOverlayVisible] = useState(liveOverlayVisible);
	const [overlayLabel, setOverlayLabel] = useState(liveOverlayLabel);
	const labelFrozenRef = useRef(false);
	const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => {
		if (hideTimerRef.current) {
			clearTimeout(hideTimerRef.current);
			hideTimerRef.current = null;
		}
		if (liveOverlayVisible) {
			labelFrozenRef.current = false;
			setOverlayLabel(liveOverlayLabel);
			setOverlayVisible(true);
			return;
		}
		if (!labelFrozenRef.current) labelFrozenRef.current = true;
		hideTimerRef.current = setTimeout(() => {
			labelFrozenRef.current = false;
			setOverlayVisible(false);
		}, 60);
		return () => {
			if (hideTimerRef.current) {
				clearTimeout(hideTimerRef.current);
				hideTimerRef.current = null;
			}
		};
	}, [liveOverlayVisible, liveOverlayLabel]);
	return (
		<div className="relative h-full min-h-0">
			<ConversationOutline
				older={sessionTimeline.hasMoreMessages}
				newer={sessionTimeline.hasNewerMessages}
				isReadingRowFrozen={sessionTimeline.isReadingRowFrozen}
				directoryKey={directory.length ? sessionId : undefined}
				className="session-outline-pane"
				timelineRef={outlineViewport}
				onTimelineWheel={sessionTimeline.scrollTimelineBy}
				items={railItems}
				onJump={pendingRailJump}
			/>
			<ReadingSession value={sessionId}>
				<SessionMessageTimeline sessionId={sessionId} controller={sessionTimeline} {...timelineProps} viewportRef={attachViewport} />
			</ReadingSession>

			{sessionTimeline.showScrollToBottom && (
				// 右下角小圆形按钮，跟随消息列/输入框列宽（chatContentWidthStyle 同一基准），
				// 不贴面板最右：输入框宽度可设比例，按钮右缘必须与内容列右缘对齐。
				// 外层 pointer-events-none 不影响时间线交互；按钮自身恢复接收点击。
				<div className="pointer-events-none absolute inset-0 z-20">
					<div style={chatContentWidthStyle} className="relative h-full">
						<Button
							variant="ghost"
							size="icon"
							// 稳定 DOM 锚点：e2e 用它守卫组内滚轮不会幽灵解锁外层；
							// 按钮仍须暴露给辅助技术，不得把父层标成 aria-hidden。
							data-scroll-to-bottom=""
							// 浮动提问卡压住列底中线时由 FloatingAskLayer 下发抬高量，按钮停在卡片上方而不是被盖住。
							style={{ bottom: "calc(0.375rem + var(--ask-float-scroll-lift, 0px))" }}
							className="pointer-events-auto absolute left-1/2 size-8 -translate-x-1/2 border border-border-strong bg-bg-panel text-text-secondary shadow-md backdrop-blur-sm animate-in fade-in-0 zoom-in-90 slide-in-from-bottom-2 transition-[background-color,color,border-color,box-shadow,transform] duration-fast ease-out-quint hover:-translate-y-0.5 hover:border-accent hover:bg-bg-hover hover:text-foreground active:translate-y-0 active:scale-95"
							onClick={sessionTimeline.scrollToBottom}
							title={showNewOutputHint ? t("app.scrollToBottomNew") : t("app.scrollToBottom")}
							aria-label={showNewOutputHint ? t("app.scrollToBottomNew") : t("app.scrollToBottom")}
						>
							<CircleArrowDown size={18} className="size-4.5" />
							{showNewOutputHint && <span aria-hidden="true" className="pointer-events-none absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-bg-panel" />}
						</Button>
					</div>
				</div>
			)}
			{/* 重启 / 历史改写遮罩：opacity 过渡 + loader 旋转走合成器，始终挂载以便淡出。
			   旋转类只在可见时挂上——隐藏态 opacity:0 不能代表动画停下，一直在转的
			   loader 仍会每帧参与合成（issue #510：DOM 里那个透明 overlay 的 spinner）。 */}
			<div className={`absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-bg-panel/70 transition-opacity duration-base ${overlayVisible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`} role={overlayVisible ? "status" : undefined} aria-hidden={!overlayVisible}>
				<div className={`loader${overlayVisible ? " animate-pideck-spin" : ""}`} />
				<span className="text-body text-text-secondary">{overlayLabel}</span>
			</div>
		</div>
	);
}
