import { CircleArrowDown } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import type { SessionTimelineController } from "../../hooks/useSessionTimelineController";
import type { SessionMessageTimelineProps } from "./SessionMessageTimeline";
import { SessionMessageTimeline } from "./SessionMessageTimeline";
import { sessionHistoryMutationOverlayBySessionIdAtomFamily } from "../../atoms";
import { isPendingRailItemId, pendingEntryIdOf, type OutlineRailItem } from "./timeline/outlineRailTicks";
import type { SessionOutlineEntry } from "../../../../shared/types/outline";
import { Button } from "../ui-shadcn/button";
import { chatContentWidthStyle } from "./chatContentWidth";
import { t, type TranslationKey } from "../../i18n";
import type { AgentRunItem } from "./timeline/types";
import { ConversationOutline } from "./SurfaceComponents";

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
	/** 已合并好的导轨项（SessionView 唯一计算点）：刻度数与状态栏「N 轮」同源。 */
	railItems: OutlineRailItem[];
}) {
	const { sessionId, sessionTimeline, timelineProps, isRestarting, isReloading = false, outlineDirectory, railItems } = props;
	// Assistant streaming rebuilds the derived array; equal user checkpoints should not rerender the rail.
	// 导轨项由 SessionView 算一次后下传（判据 outlineDirectorySingleSource）：本组件不再调
	// mergeOutlineRailItems，也不再读 outlineItems atom —— 否则「状态栏 N 轮」与「导轨条数」
	// 会在两个组件里各算一遍，输入快照不同就会再次出现「78 轮 / 79 条」。
	// 由同一控制器处理双向精确条目读取，导轨仅解析目标身份。
	/** 名次很小时把时间线置顶：翻页后容器位置未必跟着走，直接置顶最稳。 */
	const timelineTop = useCallback(() => {
		const node = sessionTimeline.timelineRef.current ?? document.querySelector<HTMLElement>(".message-timeline");
		if (!node) return;
		// 先发一次滚轮让引擎解除贴底/锚定，再置顶：只改 scrollTop 会被锚点校正拉回。
		node.dispatchEvent(new WheelEvent("wheel", { deltaY: -1e6, bubbles: true }));
		node.scrollTop = 0;
	}, [sessionTimeline.timelineRef]);
	const pendingRailJump = useCallback(
		(id: string, rank?: number) => {
			const target = isPendingRailItemId(id) ? pendingEntryIdOf(id) : id;
			// 目录里的数字跳转：目标可能远在窗口外（第 1 轮与当前第 300 轮之间隔几百页）。
			// 逐页逼近要补上百页，直接按跳表名次取一页，再落位到目标消息。
			if (target && rank === undefined) {
				sessionTimeline.jumpToMessage(target);
				return;
			}
			if (rank !== undefined) {
				// 先按名次把那段取回来，落位要等这一页渲染完：同一帧里调 jumpToMessage，
				// 目标节点还没挂上，会静默放弃（实测跳第 1 条时视口纹丝不动）。
				sessionTimeline.jumpToRank(rank);
				// 名次很小 = 目标就是会话开头：翻页落地后置顶即可，不必再按 id 找节点
				// （节点可能还没挂上，jumpToMessage 会放弃，视口留在原处）。
				if (rank <= 1) {
					// 贴底/锚定会把 scrollTop 拉回：先解除跟随态，再置顶。
					setTimeout(timelineTop, 900);
					setTimeout(timelineTop, 1800);
					return;
				}
				if (target) {
					let tries = 0;
					const tick = () => {
						tries += 1;
						if (document.querySelector(`[data-message-id="${CSS.escape(target)}"]`) || tries > 20) {
							sessionTimeline.jumpToMessage(target);
							// 目标在最前面时（名次很小），视口应落到顶部：翻页后容器位置未必跟着走，
							// 直接置顶最稳（页首就是会话开头，不存在再往上补的可能）。
							if (rank <= 1) timelineTop();
							return;
						}
						setTimeout(tick, 150);
					};
					setTimeout(tick, 150);
				}
				return;
			}
			if (target) sessionTimeline.jumpToMessage(target);
		},
		[sessionTimeline],
	);
	const mutationKind = useAtomValue(sessionHistoryMutationOverlayBySessionIdAtomFamily(sessionId));
	// 热重载（扩展/技能）不重启进程、也不改会话文件，但它会重建扩展运行时；
	// 只转小按钮时用户看不出会话侧有任何变化，所以同样落一层「正在重载」遮罩。
	const liveOverlayVisible = isRestarting || isReloading || Boolean(mutationKind);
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
			<ConversationOutline className="session-outline-pane" timelineRef={sessionTimeline.timelineRef} onTimelineWheel={sessionTimeline.scrollTimelineBy} items={railItems} onJump={pendingRailJump} />
			<SessionMessageTimeline sessionId={sessionId} controller={sessionTimeline} outlineDirectory={outlineDirectory} {...timelineProps} />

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
							className="pointer-events-auto absolute left-1/2 size-8 -translate-x-1/2 border border-border-strong bg-bg-panel text-text-secondary shadow-md backdrop-blur-sm transition-[background-color,color,border-color,box-shadow] hover:border-accent hover:bg-bg-hover hover:text-foreground"
							onClick={sessionTimeline.scrollToBottom}
							title={t("app.scrollToBottom")}
							aria-label={t("app.scrollToBottom")}
						>
							<CircleArrowDown size={18} className="size-4.5" />
						</Button>
					</div>
				</div>
			)}
			{/* 重启 / 历史改写遮罩：opacity 过渡 + loader 旋转走合成器，始终挂载以便淡出。
			   旋转类只在可见时挂上——隐藏态 opacity:0 不能代表动画停下，一直在转的
			   loader 仍会每帧参与合成（issue #510：DOM 里那个透明 overlay 的 spinner）。 */}
			<div className={`absolute inset-0 z-30 flex flex-col items-center justify-center gap-2.5 bg-bg-panel/70 transition-opacity duration-base ${overlayVisible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`} role={overlayVisible ? "status" : undefined} aria-hidden={!overlayVisible}>
				<div className={`loader${overlayVisible ? " animate-pideck-spin" : ""}`} />
				<span className="text-body text-text-secondary">{overlayLabel}</span>
			</div>
		</div>
	);
}
