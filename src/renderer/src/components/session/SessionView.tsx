import { getI18nLocale } from "../../i18n";
import { useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type RefObject, type ReactNode } from "react";
import { type GroupImperativeHandle, type PanelImperativeHandle } from "react-resizable-panels";
import { ResizablePanel, ResizablePanelGroup } from "../ui-shadcn/resizable";
import type { ChatMessage, GitBranchInfo, ImageContent, Project, TerminalTarget, TerminalThemeId } from "../../../../shared/types";
import type { SessionTimelineController } from "../../hooks/useSessionTimelineController";
import { isLanWeb, desktopApi as api } from "../../desktopApi";
import { SessionHeader } from "./SessionHeader";
import { SessionBranchBar } from "./SessionBranchBar";
import { RemoteSessionConnectionNotice } from "./RemoteSessionConnectionNotice";
import { CodexWaitBanner } from "./CodexWaitBanner";
import { RemoteSessionTrustNotice } from "./RemoteSessionTrustNotice";
import { SessionGoalStrip } from "./SessionGoalStrip";
import { SessionSkillSedimentStrip } from "./SessionSkillSedimentStrip";
import { SessionSubagentsStrip } from "./SessionSubagentsStrip";
import { SessionTodoStrip } from "./SessionTodoStrip";
import { SessionTeamStrip } from "./SessionTeamStrip";
import { SessionAcpRestoreStrip } from "./SessionAcpRestoreStrip";
import { SessionQueuedMessagesStrip } from "./SessionQueuedMessagesStrip";
import { SessionRespondingIndicator } from "./SessionRespondingIndicator";
import { SessionSurfaceStage, outlineDirectoryForRail } from "./SessionSurfaceStage";
import { ComposerArea } from "./ComposerArea";
import { FloatingAskLayer } from "./FloatingAskLayer";
import type { SessionMenuModel, SessionMenuRunControl } from "./SessionActionsMenu";
import { useReplyActions } from "../../hooks/useReplyActions";
import { useAnimationWindow } from "../../hooks/useAnimationWindow";
import { TerminalDockPanel, TERMINAL_PANEL_COLLAPSED_SIZE, TERMINAL_PANEL_MIN_SIZE } from "../terminal/TerminalDockPanel";
import type { TerminalDockSettings } from "../terminal/TerminalDock";
import { useSessionPaneServices } from "./SessionPaneServices";
import { COMPOSER_MAX_HEIGHT, COMPOSER_MIN_HEIGHT, TIMELINE_MIN_HEIGHT, displayProjectDirectoryName, redistributeTerminalAgainstTimeline, shouldMountBottomComposer, sessionResizableGroupKey, sessionGroupDefaultLayout } from "../../rendererUtils";
import { outlineItemsBySessionIdAtomFamily, projectByIdAtomFamily, sessionRecordByIdAtomFamily, sessionStatusOverviewOnlyAtom, type PendingHistoryMutation } from "../../atoms";
import type { EnqueuePromptSnapshot } from "../../hooks/useSessionSend";
import { countUserTurns } from "./timeline/timelineTurnCount";
import { sessionTurnCountOf } from "./timeline/outlineRailTicks";
import { areOutlineRailItemsEqual } from "./timeline/outlineRailActive";
import { useSessionOutlineDirectory } from "../../hooks/useSessionOutlineDirectory";
import { useAcpHistoryRestorePending } from "../../hooks/useAcpRestoreHint";

// terminal 程序化布局保护窗口（ms）：setLayout 后该窗口内的 terminal
// onResize 一律视为程序化结果，不写 collapsed 状态。
const TERMINAL_PROGRAMMATIC_PROTECT_MS = 250;

export type SessionViewProps = {
	// ── Session identity ──
	sessionId: string;
	sessionTitle: string;
	sessionTimeline: SessionTimelineController;
	/** 分屏栏：加边框与点击聚焦；单栏 Tab 已外置，同样只渲染 Header */
	splitPane?: boolean;
	focused?: boolean;
	onFocusPane?: () => void;
	activeAgentId?: string;
	activeAgent?: {
		noSession?: boolean;
		status?: string;
	} | null;
	hasActiveConversation: boolean;
	hasProject: boolean;

	// ── Layout refs ──
	chatHeaderRef: RefObject<HTMLDivElement | null>;
	composerRef: RefObject<HTMLElement | null>;
	composerOffsetHeight: number;
	terminalRowHeight: number;

	// ── Header 状态 ──
	isAgentStarting: boolean;
	isRestarting: boolean;
	/** 本栏运行控制快照：会话头部快捷钮用；分屏两栏各算各的。 */
	runControl?: SessionMenuRunControl;
	/** 会话头部「⋯」菜单（原 Tab 栏菜单）：会话操作 / 代理 / 工具开关。 */
	menu?: SessionMenuModel;
	sessionDuration?: number;

	// ── Timeline interaction ──
	showThinking: boolean;
	validCommandNames: Set<string>;
	validFilePaths: Set<string>;
	onPreviewImage: (image: ImageContent) => void;
	onOpenFile?: (path: string) => void;
	onDiffFile?: (path: string) => void;
	onResendUserMessage?: (message: ChatMessage) => void;
	onDeleteMessage?: (messageId: string, entryId?: string) => void;
	onRemoveMessageImage?: (message: ChatMessage, index: number) => void;
	/** 用户栏「撤销」：回到这条消息之前重来（fork 新分支并回填原文到输入框）。 */
	onUndoUserMessage?: (message: ChatMessage) => void;
	/** AI 回复栏「分叉」：包含本条回复分叉（参数为紧随其后的用户消息，undefined = 最后一轮走 clone）。 */
	onForkAssistantTurn?: (nextUserMessage: ChatMessage | undefined) => void;
	pendingHistoryMutation?: PendingHistoryMutation | null;
	onToast: (message: string) => void;
	onQuickPrompt?: (prompt: string) => void;
	canMutateActiveMessages: boolean;
	/** 分支导航条：打开兄弟/父/子分支会话（SessionRuntimeInjector 装配 openSidebarSessionById） */
	onOpenBranchSession?: (sessionId: string) => void;

	// ── Composer ──
	enqueueSessionPrompt: (sessionId: string, snapshot: EnqueuePromptSnapshot) => boolean;
	gitInfo?: GitBranchInfo;
	/** 本栏项目 Git 拉取失败：底栏显示「Git 不可用」chip（Wave 4 §5）。 */
	gitUnavailable?: boolean;
	/** 底栏分支下拉的切换回调（透传给 ComposerArea，owner 为 App 级 switchBranch） */
	onSwitchBranch?: (branch: string) => void;
	ensureSessionId?: (sessionId: string) => Promise<string>;
	queuePanel?: ReactNode;
	/** 当前是否有待回答的阻塞式 Ask（与 SessionRuntimeUiOverlay 同代判据）。 */
	askPanelVisible?: boolean;
	runtimeUi?: ReactNode;
	compact?: boolean;
	pinBottomComposer?: boolean;
	emptyStateOverride?: ReactNode;

	// ── Terminal dock ──
	terminalDockVisible: boolean;
	terminalOpen: boolean;
	terminalDockClosing: boolean;
	terminalCollapsed: boolean;
	availableTerminalHeight: number;
	/** 终端归属键（agent:<id> / project:<id>）：状态回写与 dock 实例隔离都按它 */
	terminalOwnerKey?: string;
	/** agent 或 project 终端目标；undefined 时不渲染 dock */
	terminalTarget?: TerminalTarget;
	/** 可选的 target 项目记录：project 终端用它判定远端外观（SSH tab 建立前） */
	terminalTargetProject?: Project;
	setTerminalOpenForOwner: (open: boolean) => void;
	setTerminalCollapsedForOwner: (collapsed: boolean) => void;
	/** 回写终端分屏高度（全局单份，hook 内部持久化） */
	setTerminalHeight: (height: number) => void;
	/** 终端外观设置（App 级单份，随 AppSettings 持久化） */
	terminalSettings: TerminalDockSettings;
	/** dock 内主题菜单写回设置 */
	onTerminalThemeChange: (themeId: TerminalThemeId) => void;

	// ── Other visibility ──
	settingsOpen: boolean;
	environmentDialog: boolean;

	// ── Session actions ──
	runCreateSessionDraft: () => void;
	abortAgent: () => void;
};

export function SessionView({
	sessionId,
	sessionTitle,
	sessionTimeline,
	splitPane = false,
	focused = true,
	onFocusPane,
	activeAgentId,
	activeAgent,
	hasActiveConversation,
	hasProject,
	chatHeaderRef,
	composerRef,
	composerOffsetHeight: _composerOffsetHeight,
	terminalRowHeight,
	isAgentStarting,
	isRestarting,
	runControl,
	menu,
	sessionDuration,
	showThinking,
	validCommandNames,
	validFilePaths,
	onPreviewImage,
	onOpenFile,
	onDiffFile,
	onResendUserMessage,
	onDeleteMessage,
	onRemoveMessageImage,
	onUndoUserMessage,
	onForkAssistantTurn,
	pendingHistoryMutation,
	onToast,
	onQuickPrompt,
	canMutateActiveMessages: _canMutateActiveMessages,
	onOpenBranchSession,
	enqueueSessionPrompt,
	gitInfo,
	gitUnavailable,
	onSwitchBranch,
	ensureSessionId,
	queuePanel,
	askPanelVisible = false,
	runtimeUi,
	terminalDockVisible,
	terminalOpen,
	terminalDockClosing,
	terminalCollapsed,
	availableTerminalHeight,
	terminalOwnerKey,
	terminalTarget,
	terminalTargetProject,
	setTerminalOpenForOwner,
	setTerminalCollapsedForOwner,
	setTerminalHeight,
	terminalSettings,
	onTerminalThemeChange,
	settingsOpen,
	environmentDialog,
	runCreateSessionDraft,
	abortAgent: _abortAgent,
	compact = false,
	pinBottomComposer = false,
	emptyStateOverride,
}: SessionViewProps) {
	// 轮次徽章要统计整个会话，不是当前已加载窗口：加载窗口只有尾部若干轮，
	// 单看 sessionTimeline.messages 会把 62 轮的会话显示成 9 轮（真机反馈 2026-10-31）。
	// 目录是主进程的索引投影，覆盖全部用户检查点；已加载消息可能比目录更多（live 轮次还没落盘），取两者较大值。
	const outlineDirectory = useSessionOutlineDirectory(sessionId, sessionTimeline.totalMessageCount);
	// 状态栏「N 轮」与导轨「共 N 条」必须同源：读同一份已加载大纲、调同一个 merge。
	// 原先用 Math.max(countUserTurns(messages), directory.length)：
	//   countUserTurns 对连续两条 user 只算 1 轮（连发时少 1 —— 真机 78 vs 79 就是它）；
	//   max 又数不到「目录里没有的已加载项」（merge 会把那条追加到尾部），再少 1。
	// 判据：tests/outlineTurnCountParity.test.mjs。
	const outlineItemsAtom = useMemo(() => selectAtom(outlineItemsBySessionIdAtomFamily(sessionId), (items) => items, areOutlineRailItemsEqual), [sessionId]);
	const outlineItemsForCount = useAtomValue(outlineItemsAtom);
	const sessionTurnCount = useMemo(() => sessionTurnCountOf(outlineItemsForCount, outlineDirectoryForRail(outlineDirectory)), [outlineItemsForCount, outlineDirectory, getI18nLocale()]);
	const paneServices = useSessionPaneServices();
	// 落点随本栏时间线挂载/卸载更新；发送控制器仍只有 ComposerArea 内的一份。
	//
	// 落点只存 ref，不进 state/props：DOM 节点一旦成为 props 字段，就会被 ComposerArea 某次
	// render 的闭包上下文长期钉住（实测链：flushDraft → send → options → props → 已卸载的落点），
	// 切走后整棵历史会话视图都回收不了（5 轮切换 detached 节点 +5.2 万）。ref 对象的生命周期
	// 与本栏实例一致，切走/卸载后 current 即为 null，陈旧引用只能钉住一个空壳对象。
	const replyActionsTargetRef = useRef<HTMLDivElement | null>(null);
	const [, bumpReplyActionsTarget] = useReducer((n: number) => n + 1, 0);
	const setReplyActionsTarget = useCallback((node: HTMLDivElement | null) => {
		if (replyActionsTargetRef.current === node) return;
		replyActionsTargetRef.current = node;
		bumpReplyActionsTarget();
	}, []);
	// 回复快捷操作规则：全局一份快照（主进程读 userData/reply-actions.json），
	// SessionReplyActions 只读；保存入口在设置页，保存后整份替换 atom。
	// 只取 items（规则数组），避免整个 hook 返回值每渲染变引用拖累下游 memo。
	const { items: replyActionRuleItems } = useReplyActions();
	// 会话身份面包屑的项目名：多 Tab/分屏时提醒当前会话属于哪个项目。
	// 从会话记录解析 projectId → 项目目录名；无记录（匿名会话等）时省略。
	const sessionRecord = useAtomValue(sessionRecordByIdAtomFamily(sessionId));
	const project = useAtomValue(projectByIdAtomFamily(sessionRecord?.projectId ?? ""));
	const projectName = project ? displayProjectDirectoryName(project) : undefined;
	// 垂直轴只分两段：时间线列（对话 + 固有高度输入栏）| 终端。
	// 输入栏不再占 Group 百分比——窗口缩放时时间线吸收全部余量，待办/改文件
	// 条随内容撑开，放大后由 CSS max-height 自动恢复，不依赖 hug/setLayout。
	const terminalPanelRef = useRef<PanelImperativeHandle | null>(null);
	const sessionGroupRef = useRef<GroupImperativeHandle | null>(null);
	const terminalProgrammaticExpireRef = useRef(0);
	// 折叠/展开动画窗口：terminalCollapsed 翻转后短暂给面板挂 flex-grow 过渡，
	// 让程序化 setLayout 有 160ms 高度渐变；拖拽时属性不在，直接操作不橡皮筋。
	const terminalCollapseAnimating = useAnimationWindow(terminalCollapsed, 200);

	const terminalPanelVisible = !isLanWeb && !settingsOpen && !environmentDialog && terminalDockVisible && terminalOpen;
	// 空会话磁盘就绪后卸底部栏，改由 timeline 内 SessionStartSurface 居中输入。
	// ACP 激活重放窗口期：输入框必须一开始就钉在底部，否则历史落地时换宿主会丢焦点
	const acpRestorePending = useAcpHistoryRestorePending(sessionId);
	const bottomComposerVisible =
		pinBottomComposer ||
		shouldMountBottomComposer({
			hasActiveConversation,
			messageCount: sessionTimeline.visibleMessages.length,
			isConversationLoading: sessionTimeline.isSurfaceLoading,
			isHistoryRestorePending: acpRestorePending,
		});
	// 设置开启「仅在概览中显示」时，输入框上方的待办/子代理折叠条让位给右侧抽屉概要页。
	const statusOverviewOnly = useAtomValue(sessionStatusOverviewOnlyAtom);
	const sessionPanels = { terminal: terminalPanelVisible };
	const timelineColumnMinSize = bottomComposerVisible ? TIMELINE_MIN_HEIGHT + COMPOSER_MIN_HEIGHT : TIMELINE_MIN_HEIGHT;
	const timelineColumnStyle = {
		// Ask 浮层拖动时只允许消息视口滚动，避免外层面板跟着上移。
		...(askPanelVisible ? { overflow: "clip" } : {}),
		"--session-timeline-min": `${TIMELINE_MIN_HEIGHT}px`,
	} as CSSProperties;
	// Ask 浮层期间 composer 让位（issue #230 定案沿用）：通过 max-height:0 + overflow-hidden 坍缩到零高，
	// 把整列高度留给时间线，而不是卸载——粘贴转文件的 chip 删盘动作在 composer 的卸载路径上
	// 会丢失（orphan 临时文件），草稿/附件虽在 atom 里，仍以「不卸载」为更强约束。
	const composerMaxHeight = askPanelVisible ? "0px" : `min(${COMPOSER_MAX_HEIGHT}px, calc(100% - var(--session-timeline-min, ${TIMELINE_MIN_HEIGHT}px)))`;

	// 时间线 props 稳定化（2027-02 性能审计）：这里原先每渲染新建对象 + 内联
	// onOpenExternal 箭头，打穿 SessionMessageTimeline → TurnRow → MarkdownStream
	// 的整条 memo 链——SessionView 任何无关重渲染（agent 状态、待办条、header 等）
	// 都会让全部已挂载轮次的 settled 文本全量重解析（streamdown 只缓存 processor、
	// 不缓存解析结果，重渲染 = 重新 parse + sanitize + 重建元素树）。
	// 回调 useCallback、props 对象 useMemo 之后，链上 memo 才真正生效。
	const handleOpenExternal = useCallback((url: string, forceSystem?: boolean) => api.app.openExternal(url, forceSystem), []);
	const timelineInteractionProps = useMemo(
		() => ({
			instantSessionSwitch: paneServices.simpleNavigation,
			hasProject,
			onCreateSession: runCreateSessionDraft,
			showThinking,
			validCommandNames,
			validFilePaths,
			onPreviewImage,
			onOpenExternal: handleOpenExternal,
			onOpenFile,
			onDiffFile,
			onResendUserMessage,
			onDeleteMessage,
			onRemoveMessageImage,
			onUndoUserMessage,
			onForkAssistantTurn,
			pendingHistoryMutation,
			onToast,
			onQuickPrompt,
			emptyStateOverride,
			replyActionsRef: setReplyActionsTarget,
		}),
		[
			paneServices.simpleNavigation,
			hasProject,
			runCreateSessionDraft,
			showThinking,
			validCommandNames,
			validFilePaths,
			onPreviewImage,
			handleOpenExternal,
			onOpenFile,
			onDiffFile,
			onResendUserMessage,
			onDeleteMessage,
			onRemoveMessageImage,
			onUndoUserMessage,
			onForkAssistantTurn,
			pendingHistoryMutation,
			onToast,
			onQuickPrompt,
			emptyStateOverride,
		],
	);

	// 终端 Panel 随 terminalOpen 动态挂载，约束注册有一帧延迟。
	// 折叠/展开用稳态读数 + setLayout：差额全部给 timeline，输入栏不在 Group 里。
	useEffect(() => {
		const panel = terminalPanelRef.current;
		if (!panel) return;
		const frame = requestAnimationFrame(() => {
			try {
				terminalProgrammaticExpireRef.current = Date.now() + TERMINAL_PROGRAMMATIC_PROTECT_MS;
				const terminalSize = terminalPanelRef.current?.getSize();
				if (!terminalSize || terminalSize.inPixels <= 0 || terminalSize.asPercentage <= 0) return;
				const groupPx = (terminalSize.inPixels / terminalSize.asPercentage) * 100;
				const terminalTargetPx = terminalCollapsed ? TERMINAL_PANEL_COLLAPSED_SIZE : Math.max(TERMINAL_PANEL_MIN_SIZE, Math.min(terminalRowHeight, availableTerminalHeight));
				const terminalPct = Math.min(100, (terminalTargetPx / groupPx) * 100);
				const layout = sessionGroupRef.current?.getLayout();
				if (!layout || layout.timeline === undefined || layout.terminal === undefined) return;
				const next = redistributeTerminalAgainstTimeline(layout, terminalPct, (timelineColumnMinSize / groupPx) * 100);
				if (next) sessionGroupRef.current?.setLayout(next);
			} catch {
				/* 约束未就绪，下轮状态再同步 */
			}
		});
		return () => cancelAnimationFrame(frame);
	}, [availableTerminalHeight, terminalCollapsed, terminalDockVisible, terminalOpen, terminalRowHeight, timelineColumnMinSize]);

	return (
		<div data-close-scope="session" data-close-id={sessionId} className={splitPane ? `session-split-pane flex h-full min-h-0 flex-col${focused ? " session-split-pane-focused" : ""}` : "contents"} onMouseDown={splitPane ? () => onFocusPane?.() : undefined}>
			{/* Tab 栏已统一外置；本栏头部显示会话状态徽章、分屏身份标题与运行控制工具条。 */}
			{!compact && (!paneServices.simpleNavigation || splitPane) && (
				<SessionHeader
					headerRef={chatHeaderRef}
					statusSessionId={sessionId}
					title={sessionTitle}
					projectName={projectName}
					paneTitle={splitPane ? sessionTitle : undefined}
					onExitSplit={splitPane ? () => paneServices.exitSessionSplit(sessionId) : undefined}
					isAnonymous={activeAgent?.noSession}
					duration={sessionDuration}
					isStarting={isAgentStarting}
					runControl={runControl}
					menu={menu}
				/>
			)}
			{/* 分支导航条：仅当当前会话存在 fork 分支关系（父/兄弟/子分支）时显示 */}
			<SessionBranchBar sessionId={sessionId} onOpenSession={onOpenBranchSession} />
			{/* 远端会话的 trust 现状提示（P4.2）：标记存在时常驻在会话头下方；
			  本地/WSL 会话与旧 main（无标记）不渲染任何东西。 */}
			<RemoteSessionTrustNotice sessionId={sessionId} />
			{/* 主机掉线时会话页也要有入口：trust 条只回答资源加载，不回答连接。 */}
			<RemoteSessionConnectionNotice sessionId={sessionId} />
			<ResizablePanelGroup
				// 面板数只随终端挂载变化：输入栏在时间线列内，不再改变 Group 面板数。
				key={`${sessionId}:${sessionResizableGroupKey(sessionPanels)}`}
				orientation="vertical"
				className="session-v-group"
				data-terminal-collapse-anim={terminalCollapseAnimating || undefined}
				groupRef={sessionGroupRef}
				defaultLayout={sessionGroupDefaultLayout(sessionPanels, terminalCollapsed ? TERMINAL_PANEL_COLLAPSED_SIZE : terminalRowHeight, Math.max(1, window.innerHeight - 120))}
				resizeTargetMinimumSize={{ fine: 20, coarse: 24 }}
			>
				<ResizablePanel id="timeline" minSize={timelineColumnMinSize} className="session-v-timeline relative flex min-h-0 flex-col" style={timelineColumnStyle}>
					<div className="session-v-timeline-stage min-h-[var(--session-timeline-min,160px)] flex-1 overflow-hidden">
						<SessionSurfaceStage sessionId={sessionId} sessionTimeline={sessionTimeline} isRestarting={isRestarting} isReloading={Boolean(runControl?.isReloading)} outlineDirectory={outlineDirectory} timelineProps={timelineInteractionProps} />
					</div>
					{/* 阻塞式 Ask 浮层：浮在时间线之上而不是钉在列底占高，时间线保持整列高度，
					    用户能先读完回复再作答（可折叠、可拖动，见 FloatingAskLayer）。
					    必须用 askPanelVisible 而不是仅 runtimeUi 门控：overlay 无 pending 时返回 null，
					    只看 runtimeUi 会留下一个空浮层。 */}
					{runtimeUi && askPanelVisible ? <FloatingAskLayer>{runtimeUi}</FloatingAskLayer> : null}
					{!askPanelVisible && <CodexWaitBanner sessionId={sessionId} sessionTitle={sessionTitle} />}
					{/* 有消息或仍在加载：列底固有高度输入栏。空会话就绪后卸掉，改由起始页居中输入。
              max-height 相对本列：窗口放大后上限抬起，待办/改文件条随内容恢复，不锁死像素。 */}
					{bottomComposerVisible && (
						<div
							className="session-v-composer flex min-h-0 shrink-0 flex-col overflow-hidden [scrollbar-gutter:stable]"
							style={{
								maxHeight: composerMaxHeight,
							}}
							// 坍缩到 0px 时必须同时 inert + aria-hidden：否则看不见的编辑器仍可被 Tab/点击命中，
							// 用户会往一个不可见的输入框里打字（React 19 支持 inert 属性）。
							inert={askPanelVisible}
							aria-hidden={askPanelVisible || undefined}
						>
							<ComposerArea
								ref={composerRef}
								sessionId={sessionId}
								turnCount={sessionTurnCount}
								gitInfo={gitInfo}
								gitUnavailable={gitUnavailable}
								onSwitchBranch={onSwitchBranch}
								enqueue={enqueueSessionPrompt}
								ensureSessionId={ensureSessionId}
								queuePanel={queuePanel}
								compact={compact}
								widgets={
									<>
										<SessionRespondingIndicator sessionId={sessionId} controller={sessionTimeline} />
										{/* ACP 激活重放期间输入框已经在底部：恢复提示条跟着搬到这一侧，位置不变 */}
										<SessionAcpRestoreStrip sessionId={sessionId} />
										<SessionQueuedMessagesStrip sessionId={sessionId} />
										{!statusOverviewOnly && <SessionTodoStrip sessionId={sessionId} />}
										<SessionTeamStrip sessionId={sessionId} />
										{/* 「修改的文件」已改为每轮末尾的 chip 行（TurnFileChanges），
										    不再作为 composer 上方的常驻卡片：它属于本轮结论，而不是下一轮的输入。
										    右侧状态面板的「文件」tab 也已移除，那条链路（含会话级 IPC）整体下线。 */}
										{!statusOverviewOnly && <SessionSubagentsStrip sessionId={sessionId} onOpenChildSession={onOpenBranchSession} />}
										<SessionGoalStrip sessionId={sessionId} />
										<SessionSkillSedimentStrip sessionId={sessionId} />
									</>
								}
								replyActionMessages={sessionTimeline.messages}
								replyActionRules={replyActionRuleItems}
								replyActionsTargetRef={replyActionsTargetRef}
								replyActionsBlocked={askPanelVisible || isRestarting || isAgentStarting || sessionTimeline.isSurfaceLoading}
							/>
						</div>
					)}
				</ResizablePanel>

				{terminalPanelVisible && (
					<TerminalDockPanel
						target={terminalTarget}
						targetProject={terminalTargetProject}
						panelRef={terminalPanelRef}
						open={terminalOpen}
						closing={terminalDockClosing}
						collapsed={terminalCollapsed}
						height={terminalRowHeight}
						maxHeight={availableTerminalHeight}
						terminal={api.terminal}
						terminalSettings={terminalSettings}
						onThemeChange={onTerminalThemeChange}
						ownerKey={terminalOwnerKey}
						isProgrammaticResize={() => Date.now() < terminalProgrammaticExpireRef.current}
						onOpenChange={setTerminalOpenForOwner}
						onCollapsedChange={setTerminalCollapsedForOwner}
						onHeightChange={setTerminalHeight}
					/>
				)}
			</ResizablePanelGroup>
		</div>
	);
}
