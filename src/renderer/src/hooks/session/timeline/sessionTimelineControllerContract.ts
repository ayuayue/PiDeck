import type { RefObject } from "react";
import type { ChatMessage } from "../../../../../shared/types";
import type { SessionTimelineViewportHandle } from "../../../components/session/timeline/SessionTimelineViewport";

export type PageFailure = { direction: "older" | "newer" | "latest"; reason: string };
/**
 * 时间线控制器对外契约（2026-12 从 useSessionTimelineController 提出）。
 *
 * 只有类型、没有实现：会话面板（SessionMessageTimeline / SessionView
 * 等）按这份形状接线，宿主 hook 与按域拆出的子 hook 共同填满它。搬出来是为了让
 * 「面板能用什么」与「hook 怎么实现」分开读，实现文件不再被 100 行类型挡在前面。
 */
export type SessionTimelineController = {
	timelineRef: RefObject<HTMLElement | null>;
	messages: ChatMessage[];
	visibleMessages: ChatMessage[];
	totalMessageCount: number;
	hasMoreMessages: boolean;
	/** 下一次「加载更多」触发 disk 轮次分页（渲染窗口已耗尽且窗口前还有历史） */
	nextLoadIsHistory: boolean;
	isLoadingMoreMessages: boolean;
	/** 记录失败方向，重试必须读取当前窗口同一端，而不是刷新整个会话。 */
	loadMoreError: PageFailure | null;
	/** 补页后保持当前视口（新历史只出现在上方）。所有入口统一，不再有「新页直接出现」的跳动。 */
	loadMoreMessages: (source?: "scroll" | "button" | "backfill") => void;
	/** 有界窗口的更新方向续页状态；仅在文件仍有更新行时为真。 */
	hasNewerMessages: boolean;
	loadNewerMessages: () => void;
	/** 标记一次程序化滚动（turn 窗口展开补偿等组件内补偿用），抑制历史意图消费。
	 *  durationMs > 0 时按时间窗口抑制（连续 smooth scroll 会派发多个 scroll 事件）。 */
	markProgrammaticScroll: (durationMs?: number) => void;
	/**
	 * 顶部插入（扩窗/翻页）后钉住当前视口：走引擎 restoreAt（定位 + 解锁 + ignoreScrollToTop）。
	 * 引擎未挂上时回退原生 scrollTop。
	 */
	pinViewportAfterPrepend: (nextTop: number) => void;
	/**
	 * 浏览态：按钉住的那一轮相对视口顶的漂移补 scrollTop。
	 * 扩窗 / 翻页 / Markdown 后排版共用；跟随时无操作。人手滚动不会走这条。
	 */
	pinBrowseRow: () => void;
	jumpToMessage: (messageId: string) => void;
	loadTimelineEntryPage: (entryId: string, signal: AbortSignal) => Promise<"applied" | "unavailable" | "superseded">;
	loadTimelinePilotPage: (direction: "older" | "newer", readVisibleMessageIds: () => readonly string[], onApplied?: () => void) => void;
	loadLatestTimelinePilotPage: () => void;
	notePilotScrollDirection: (direction?: "older" | "newer") => void;
	isPagePending: () => boolean;
	/** 保存会话共享视口的阅读锚点。 */
	handleTimelineScroll: () => void;
	autoScroll: boolean;
	showScrollToBottom: boolean;
	/** 接收共享视口的实时跟随状态。 */
	setAutoScrollFromScroller: (following: boolean) => void;
	/**
	 * 引擎上报的用户滚动意图（wheel/触摸/滚动条真实输入）：
	 * 近顶部自动扩窗/预取只消费该意图，布局 resize/clamp 不算用户上滑。
	 * 真实输入可终止在途定位动画，引擎确认回到尾部时还会结束历史浏览。
	 */
	setUserScrollIntent: (intent: "up" | "down" | "relock", source?: "scroll" | "input") => void;
	flatTimelineRef: RefObject<SessionTimelineViewportHandle | null>;
	/** 上滚查看历史时的渲染窗口轮数（贴底时渲染层用 TIMELINE_MOUNTED_TURN_LIMIT，忽略此值）。
	 *  2026-08 黑屏治理：历史不再全量放开挂载，窗口随「显示更早」逐步扩大。 */
	scrolledWindowTurns: number;
	/** 扩大上滚渲染窗口（每次最多 +3 轮）；数据翻页与本地 DOM 扩展使用同一 cohort。 */
	expandWindow: () => void;
	/**
	 * 上滚渲染窗口是否仍可扩展（由渲染层同步 turnWindowActive：已加载数据未被全部挂载）。
	 * 滚动监听读它决定「先扩窗口」还是「翻数据页」（方案 C 渐进扩展，2026-12）。
	 */
	windowExpandableRef: RefObject<boolean>;
	/**
	 * 磁盘消息尚未就绪（含挂载首帧 loadStatus 未写入）。
	 * SessionView 用它在历史会话加载期仍挂底部 composer，避免 1 面板 Group 吃到 2 值布局缓存。
	 */
	isSurfaceLoading: boolean;
	/** 当前浏览锚；无钉行时为 null。读 ref，不触发渲染。 */
	readPinnedMessageId: () => string | null;
	/** 同一分页提交内仍可能存活的其他锚。 */
	readPinnedMessageIds: () => readonly string[];
	settleFrozenRow: () => void;
	isReadingRowFrozen: () => boolean;
	/** 跳转锚点（state）：窗口依它切到目标轮，ref 变化不会触发渲染。 */
	jumpAnchorMessageId: string | null;
	/** 跳转在途：贴底跟随的窗口压缩要让位，否则流式期间目标轮挂不上。 */
	jumpPending: boolean;
	/** 本栏粘住的空会话：预热写 filePath/dshSessionId 后仍不闪历史骨架。 */
	knownEmpty: boolean;
	/**
	 * 强制从磁盘重载本会话时间线（编辑/删除/重发改 JSONL 后）。
	 * 绕过「已加载 + 有缓存就跳过」和 runtime 缓存守卫。
	 */
	reloadFromDisk: () => Promise<void>;
	/**
	 * DSH host 被手动停止时的恢复入口：先显式启动 host（唯一能解开手动停止标记的
	 * 路径），再重载本会话历史。返回是否启动成功；false 时调用方给用户提示。
	 */
	startDshHostAndReload: () => Promise<boolean>;
};
