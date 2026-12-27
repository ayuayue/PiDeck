import React from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { resolvePaneTerminal, terminalOwnerKey, shouldMountPaneTerminalDock } from "../../terminalDockState";
import { settingsOpenAtom } from "../../atoms";
import { claimSessionRuntimeUiResponseAtom, rollbackSessionRuntimeUiResponseAtom, setSessionHistoryMutationOverlayAtom } from "../../atoms/session-atoms";
import { recordAskEchoAtom } from "../../atoms/ask-echo-atoms";
import { sessionIsRemoteAtomFamily, sessionRecordByIdAtomFamily, sessionRuntimeBySessionIdAtomFamily, sessionRuntimeUiBySessionIdAtomFamily } from "../../atoms/session-selectors";
import { setSessionAttachmentsAtom, setSessionDraftAtom, setSessionQuotesAtom } from "../../atoms/composer-atoms";
import { projectByIdAtomFamily } from "../../atoms/project-atoms";
import { isRemoteProject } from "../../../../shared/projectLocation";
import { useSessionRuntimeController } from "../../hooks/useSessionRuntimeController";
import { createSessionRuntimeUiResponder, SessionRuntimeUiOverlay } from "../overlays/SessionRuntimeUiOverlay";
import type { QueuedPrompt } from "../../hooks/useQueuedPrompt";
import type { SessionTimelineController } from "../../hooks/useSessionTimelineController";
import { QueuedPromptPanel } from "./ComposerPanels";
import { FileLinkBaseProvider } from "./FileLinkBase";
import { SessionView } from "./SessionView";
import { useSessionPaneServices } from "./SessionPaneServices";
import { usePaneGitInfo } from "../../hooks/usePaneGitInfo";
import { useSessionCommandNames } from "../../hooks/useSessionCommandNames";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { isLiveRuntimeStatus, requireSessionCommand, resolveSessionReloadMode, sessionCommandFailureToast, toSessionRuntimeTarget } from "../../utils/sessionCommands";
import { runForkAfterAssistant } from "../../utils/assistantTurnFork";
import { runUserTurnUndo } from "../../utils/userTurnUndo";
import { pickCheckpointForMessage } from "./rewindCheckpointPick";
import { UserTurnUndoDialog } from "./UserTurnUndoDialog";
import { ConfirmDialog } from "../ui-shadcn/ConfirmDialog";
import { extractQuoteTokens, pruneUnreferencedQuotes, rehydrateDraftFromMessage } from "./composer/quoteChip";
import type { SessionMenuModel, SessionMenuRunControl } from "./SessionActionsMenu";
import { resolveActiveAskRequest } from "../../utils/askUi";
import type { ChatMessage, ImageContent } from "../../../../shared/types";

export type SessionRuntimeInjectorProps = {
	currentSessionId: string;
	sessionTitle: string;
	sessionTimeline: SessionTimelineController;
	/** 分屏栏加聚焦边框；单栏 Tab 已外置，同样只渲染本栏 Header */
	splitPane?: boolean;
	focused?: boolean;
	onFocusPane?: () => void;
	chatHeaderRef: React.RefObject<HTMLDivElement | null>;
	composerRef: React.RefObject<HTMLElement | null>;
	composerOffsetHeight: number;
	terminalRowHeight: number;
	activeQueuedPrompts: QueuedPrompt[];
	queuedTrackRef: React.MutableRefObject<HTMLElement | null>;
	compact?: boolean;
	pinBottomComposer?: boolean;
	emptyStateOverride?: React.ReactNode;
};

/**
 * 绑定本栏 runtime 订阅与 UI overlay，再交给 SessionView。
 * 共享服务从 SessionPaneServices 读取，避免 App 大 props 袋。
 */
export const SessionRuntimeInjector = React.memo(function SessionRuntimeInjector(props: SessionRuntimeInjectorProps) {
	const { currentSessionId, sessionTitle, sessionTimeline, splitPane = false, focused = true, onFocusPane, chatHeaderRef, composerRef, composerOffsetHeight, terminalRowHeight, activeQueuedPrompts, queuedTrackRef, compact = false, pinBottomComposer = false, emptyStateOverride } = props;

	const services = useSessionPaneServices();
	const settingsOpen = useAtomValue(settingsOpenAtom);
	const sessionRecord = useAtomValue(sessionRecordByIdAtomFamily(currentSessionId));
	const isRemoteSession = useAtomValue(sessionIsRemoteAtomFamily(currentSessionId));
	const setSessionDraft = useSetAtom(setSessionDraftAtom);
	const setSessionAttachments = useSetAtom(setSessionAttachmentsAtom);
	const setSessionQuotes = useSetAtom(setSessionQuotesAtom);
	// 按指定 sessionId 精准写草稿/附件/引用 chip atom（不写全局 composer、不串其他分屏栏）。
	const fillDraftForSession = React.useCallback(
		(sessionId: string, text: string, images?: ImageContent[]) => {
			const { draft, quotes } = rehydrateDraftFromMessage(text);
			setSessionAttachments({ sessionId, value: [...(images ?? [])] });
			if (quotes.length > 0) {
				const referencedIds = new Set(extractQuoteTokens(draft).map((occurrence) => occurrence.id));
				setSessionQuotes({
					sessionId,
					value: (current) => ({ ...pruneUnreferencedQuotes(current, referencedIds), ...Object.fromEntries(quotes.map((snippet) => [snippet.id, snippet])) }),
				});
			}
			setSessionDraft({ sessionId, value: draft });
		},
		[setSessionAttachments, setSessionDraft, setSessionQuotes],
	);
	const currentSessionRuntime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(currentSessionId));
	const currentSessionRuntimeUi = useAtomValue(sessionRuntimeUiBySessionIdAtomFamily(currentSessionId));
	const claimSessionUiResponse = useSetAtom(claimSessionRuntimeUiResponseAtom);
	const rollbackSessionUiResponse = useSetAtom(rollbackSessionRuntimeUiResponseAtom);
	const setHistoryMutationOverlay = useSetAtom(setSessionHistoryMutationOverlayAtom);
	const setRecordAskEcho = useSetAtom(recordAskEchoAtom);
	const runtimeRef = React.useRef(currentSessionRuntime);
	runtimeRef.current = currentSessionRuntime;

	// 本栏终端归属：从本会话自身的 runtime/record 解析（分屏各栏独立，不再跟随 App 聚焦态）；
	// owner 解析失败或目标不可落地时该栏不挂 dock。
	const paneProjectId = currentSessionRuntime?.projectId ?? sessionRecord?.projectId ?? "";
	const paneProject = useAtomValue(projectByIdAtomFamily(paneProjectId));
	// 远端项目没有本机路径：项目根只能取 `locator.remotePath`（远端主机上的目录）。
	const paneRemoteRoot = paneProject !== undefined && isRemoteProject(paneProject) ? paneProject.locator.remotePath : undefined;
	const paneFileContext = React.useMemo(
		() => ({
			// runtime cwd 是该会话真正执行工具的目录；未启动时回退 catalog 项目根（本机 path / 远端 remotePath）。
			baseDir: currentSessionRuntime?.cwd ?? paneRemoteRoot ?? paneProject?.path,
			projectId: paneProjectId || undefined,
			projectRoot: paneProject?.path,
			// 项目外路径的安全等级判定按本栏会话走，分屏两栏各自的安全等级互不干扰。
			sessionId: currentSessionId,
		}),
		[currentSessionId, currentSessionRuntime?.cwd, paneProject?.path, paneProjectId, paneRemoteRoot],
	);
	const openPaneFile = React.useCallback((path: string, line?: number) => services.onOpenFile(path, line, paneFileContext), [paneFileContext, services.onOpenFile]);
	const paneTerminal = React.useMemo(
		() =>
			resolvePaneTerminal({
				sessionId: currentSessionId,
				runtime: currentSessionRuntime,
				projectId: paneProjectId || undefined,
				project: paneProject,
			}),
		[currentSessionId, currentSessionRuntime, paneProjectId, paneProject],
	);
	const paneOwnerKey = paneTerminal ? terminalOwnerKey(paneTerminal.owner) : undefined;
	const paneTerminalState = paneOwnerKey ? services.terminalStatesByOwner[paneOwnerKey] : undefined;
	const paneTerminalOpen = Boolean(paneTerminalState?.open) && Boolean(paneTerminal);
	const paneTerminalCollapsed = Boolean(paneTerminalState?.collapsed);
	const paneTerminalDockVisible = shouldMountPaneTerminalDock({
		ownerKey: paneOwnerKey,
		activeOwnerKey: services.activeTerminalOwnerKey,
		focused,
		open: paneTerminalOpen,
	});
	// 本栏 dock 的开关回调绑定本栏自己的 owner key：非聚焦栏也能关自己的终端，
	// 不会写到当前聚焦会话的桶里（分屏双栏状态互不串台）。
	const setPaneTerminalOpen = React.useCallback(
		(open: boolean) => {
			if (paneOwnerKey) services.setTerminalOpenByOwnerKey(paneOwnerKey, open);
		},
		[paneOwnerKey, services.setTerminalOpenByOwnerKey],
	);
	const setPaneTerminalCollapsed = React.useCallback(
		(collapsed: boolean) => {
			if (paneOwnerKey) services.setTerminalCollapsedByOwnerKey(paneOwnerKey, collapsed);
		},
		[paneOwnerKey, services.setTerminalCollapsedByOwnerKey],
	);

	// 本栏命令白名单：历史消息 /命令 chip 按本会话的 runtime 命令表渲染。
	// 历史缺陷：白名单挂在 App 全局 state（跟随聚焦会话），分屏时另一栏的命令 chip 会
	// 拿错白名单；改为栏级 hook 后各栏独立加载自己会话的命令表。
	const paneValidCommandNames = useSessionCommandNames(currentSessionId);

	// 本栏 Git 分支状态：按本会话项目（paneProjectId，即所属 worktree）加载/轮询/切换。
	// 历史缺陷：分屏双栏共用 App 聚焦项目的 services.gitInfo——点击任一栏，所有栏的
	// 分支 chip 和切换目标会一起切到该栏项目；改为栏级 usePaneGitInfo 后各栏独立。
	// onChanged 回写给 App（仅当本栏项目恰为聚焦项目时才被采纳，见 App 的 handleProjectGitChanged），
	// 保证右侧 Git 抽屉与刚切换的栏尽快同步；切换失败 toast 走 services.showToast。
	const paneGit = usePaneGitInfo(paneProjectId, {
		onChanged: services.onProjectGitChanged,
		onSwitchError: (error) =>
			services.showToast(
				t("app.branchSwitchFailed", {
					error: error instanceof Error ? error.message : String(error),
				}),
			),
	});

	const runtimeUiResponder = React.useMemo(() => {
		if (!currentSessionRuntime?.agentId) return undefined;
		const binding = {
			sessionId: currentSessionId,
			agentId: currentSessionRuntime.agentId,
			runtimeGeneration: currentSessionRuntime.runtimeGeneration,
		};

		return createSessionRuntimeUiResponder({
			binding,
			readBinding: () => {
				const latest = runtimeRef.current;
				return latest?.agentId
					? {
							sessionId: currentSessionId,
							agentId: latest.agentId,
							runtimeGeneration: latest.runtimeGeneration,
						}
					: undefined;
			},
			claim: claimSessionUiResponse,
			rollback: rollbackSessionUiResponse,
			send: services.api.sessions.sendUiResponse,
			// 用户继续编辑提问卡时续期兜底超时（只续期，不结算请求）。
			touch: services.api.sessions.touchUiRequest,
			// 应答成功后捕获回显（recordAskEchoAtom 内部按 backend 门控：pi 的回显由 _askCard 工具卡承担）
			onAccepted: (request, response) => setRecordAskEcho({ sessionId: currentSessionId, request, response }),
			onError: (error) => services.showToast(error instanceof Error ? error.message : String(error), 4000),
		});
	}, [claimSessionUiResponse, currentSessionId, currentSessionRuntime?.agentId, currentSessionRuntime?.runtimeGeneration, rollbackSessionUiResponse, setRecordAskEcho, services.api.sessions.sendUiResponse, services.showToast]);

	const runtime = useSessionRuntimeController({
		sessionId: currentSessionId,
		agents: services.agents,
		queueFlushBySessionRef: services.queueFlushBySessionRef,
		activeQueuedPrompts,
		restartingAgentId: services.restartingAgentId,
		sessionDurationByAgent: services.sessionDurationByAgent,
		activeProjectId: services.activeProjectId,
		showNotice: services.showNotice,
	});

	// 底栏 ask 是否占位：必须与 SessionRuntimeUiOverlay 用同一份同代判据（askUi.resolveActiveAskRequest），
	// 否则 stale runtime 的残留 pending 请求会让 composer 白让一块高度。
	const askPanelVisible = React.useMemo(() => Boolean(resolveActiveAskRequest(currentSessionRuntime, currentSessionRuntimeUi)), [currentSessionRuntime, currentSessionRuntimeUi]);

	const activeAgent = runtime.activeAgentId ? services.agents.find((a) => a.id === runtime.activeAgentId) : undefined;
	const canMutateActiveMessages = runtime.canMutateActiveMessages;
	// 未启动时 activeAgent 为空，必须看 catalog backend，不能只看 live tab。
	// 两排分工后的能力门：
	// - AI 栏「分叉」（含本条回复 fork/clone 新会话）与「撤销」对话回退（fork 到该 user 之前 + 原文回填输入框）：
	//   pi（含远端 SSH runtime）与 DSH 支持 fork，冷会话内部先 activateRuntime；ACP 无 fork/clone，一律隐藏。
	// - 用户栏「重发」：仅非 DSH / 非 ACP（与旧口径一致）。
	// - AI 栏「删除」：仅非 DSH / 非 ACP（context_edit 连带清理过程节点）。
	// - 用户栏「撤销」：仅【本机 pi】（非 DSH / 非 ACP / 非远端 SSH）开放，走 pi 原生 navigateTree 在当前会话内原地回退；
	//   确认框可勾选「同时回滚代码文件」（默认不勾）；不再复用会新建分支文件的 forkFromUserMessage。
	const isDshBackend = sessionRecord?.backend === "dsh" || activeAgent?.backend === "dsh";
	const isAcpBackend = sessionRecord?.backend === "acp" || activeAgent?.backend === "acp";
	const canEditOrDeleteMessages = !isDshBackend && !isAcpBackend;
	const canResend = !isDshBackend && !isAcpBackend;

	// 本栏运行控制快照：会话头部快捷钮按本会话 runtime 能力渲染，分屏两栏各算各的。
	// 重载只有 pi 有（DSH/ACP reloadMode=none，头部不显示运行快捷钮）；LAN Web 无对应链路。
	const paneRunCapabilities = services.getSessionRunCapabilities(currentSessionId);
	const paneAgentId = currentSessionRuntime?.agentId;
	const paneRunControl: SessionMenuRunControl | undefined = paneRunCapabilities
		? {
				capabilities: paneRunCapabilities,
				isStopping: Boolean(services.stoppingAgentId && services.stoppingAgentId === paneAgentId),
				isRestarting: runtime.isRestartingThisAgent || services.activatingSessionId === currentSessionId,
				isReloading: services.reloadingSessionId === currentSessionId,
				reloadMode: services.isLanWeb ? "none" : resolveSessionReloadMode(sessionRecord?.backend),
				agentId: paneAgentId,
				onCloseAgent: paneAgentId && services.requestCloseAgentForSession ? () => services.requestCloseAgentForSession?.(currentSessionId) : undefined,
				onAction: (action) => void services.runSessionControl(currentSessionId, action),
			}
		: undefined;
	// 会话操作菜单（原 Tab 栏「⋯」）：会话操作 / 代理 / 工具开关，按本栏会话现算。
	const paneMenu: SessionMenuModel | undefined = services.getSessionMenu?.(currentSessionId);

	// AI 回复左下角「分叉」：包含本条回复分叉到新会话（非末轮 fork 下一条 user 的父节点，末轮 clone），输入框留空。
	const assistantForkingRef = React.useRef(false);
	const handleForkAfterAssistant = React.useCallback(
		(nextUserMessage: ChatMessage | undefined) => {
			if (assistantForkingRef.current) return;
			const projectId = sessionRecord?.projectId ?? services.activeProjectId;
			if (!projectId) {
				services.showToast(t("app.forkFailed", { error: t("rewind.unavailable") }), 4000);
				return;
			}
			assistantForkingRef.current = true;
			void runForkAfterAssistant(
				{
					sessionId: currentSessionId,
					projectId,
					forkIndependent: async (args) => requireSessionCommand(await desktopApi.sessions.forkIndependentRuntimeSession(args)),
					fillComposerForSession: fillDraftForSession,
					openSession: async (pid, targetSessionId) => {
						if (services.openReplacedRuntimeSession) await services.openReplacedRuntimeSession(pid, targetSessionId);
						else await services.openSidebarSessionById?.(pid, targetSessionId);
					},
					showToast: (msg, dur, kind) => {
						services.showNotice(msg, dur, kind);
					},
					setOverlayKind: (kind) => setHistoryMutationOverlay({ sessionId: currentSessionId, kind }),
				},
				nextUserMessage,
			).finally(() => {
				assistantForkingRef.current = false;
			});
		},
		[currentSessionId, fillDraftForSession, sessionRecord?.projectId, services, setHistoryMutationOverlay],
	);

	// ── 用户栏「撤销」（方案 A+）：当前会话原地回退 + 确认框可选回滚代码文件 ──
	const canLocalTreeUndo = !isDshBackend && !isAcpBackend && !isRemoteSession;
	const [undoTargetMessage, setUndoTargetMessage] = React.useState<ChatMessage | null>(null);
	const [undoStopCurrent, setUndoStopCurrent] = React.useState(false);
	const [resendConfirmMsg, setResendConfirmMsg] = React.useState<ChatMessage | null>(null);
	const handleRequestResend = React.useCallback(
		(message: ChatMessage) => {
			const st = runtimeRef.current?.status;
			if (st && st !== "idle" && st !== "error" && st !== "closed") setResendConfirmMsg(message);
			else services.resendUserMessage?.(message);
		},
		[services.resendUserMessage],
	);
	const [undoRunning, setUndoRunning] = React.useState(false);
	const undoInFlightRef = React.useRef(false);
	const handleRequestUndo = React.useCallback((message: ChatMessage) => {
		if (!undoInFlightRef.current) {
			setUndoStopCurrent(runtimeRef.current?.status !== "idle");
			setUndoTargetMessage(message);
		}
	}, []);
	const handleConfirmUndo = React.useCallback(
		(revertFiles: boolean) => {
			const targetMessage = undoTargetMessage;
			if (!targetMessage || undoInFlightRef.current) return;
			undoInFlightRef.current = true;
			setUndoRunning(true);
			setUndoTargetMessage(null);
			void runUserTurnUndo(
				{
					sessionId: currentSessionId,
					isLive: () => isLiveRuntimeStatus(runtimeRef.current?.status),
					getLiveTarget: () => toSessionRuntimeTarget(currentSessionId, runtimeRef.current),
					activateRuntime: async (sessionId) => {
						const activated = requireSessionCommand(await desktopApi.sessions.activateRuntime(sessionId));
						return { sessionId, agentId: activated.agentId, runtimeGeneration: activated.runtimeGeneration };
					},
					listCheckpoints: async (target) => requireSessionCommand(await desktopApi.sessions.listRewindCheckpoints(target)).value.items,
					pickFileCheckpoint: (list, timestamp) => pickCheckpointForMessage(list, timestamp),
					restoreFiles: async (target, checkpointId) => {
						requireSessionCommand(await desktopApi.sessions.restoreRewindCheckpoint(target, checkpointId, "files"));
					},
					treeRewind: async (target, entryId) => requireSessionCommand(await desktopApi.sessions.treeRewindRuntimeSession(target, entryId, { stopIfRunning: true })),
					getForkMessages: async (target) => {
						const wrapped = requireSessionCommand(await desktopApi.sessions.getRuntimeForkMessages(target));
						return Array.isArray(wrapped) ? wrapped : wrapped.value;
					},
					fillComposer: (text: string, images?: ImageContent[]) => {
						fillDraftForSession(currentSessionId, text, images);
						requestAnimationFrame(() => {
							props.composerRef.current?.querySelector<HTMLElement>(".rich-input, textarea")?.focus();
						});
					},
					showToast: (msg, dur, kind) => {
						services.showNotice(msg, dur, kind);
					},
					setOverlay: (kind) => setHistoryMutationOverlay({ sessionId: currentSessionId, kind }),
					formatError: (error) => sessionCommandFailureToast(error, (raw) => raw),
				},
				{ message: targetMessage, revertFiles },
			).finally(() => {
				undoInFlightRef.current = false;
				setUndoRunning(false);
			});
		},
		[currentSessionId, fillDraftForSession, props.composerRef, services, setHistoryMutationOverlay, undoTargetMessage],
	);

	return (
		<FileLinkBaseProvider baseDir={paneFileContext.baseDir} projectId={paneFileContext.projectId} projectRoot={paneFileContext.projectRoot} remoteRoot={paneRemoteRoot} sessionId={currentSessionId}>
			<>
				<SessionView
					sessionId={currentSessionId}
					sessionTitle={sessionTitle}
					sessionTimeline={sessionTimeline}
					splitPane={splitPane}
					focused={focused}
					onFocusPane={onFocusPane}
					activeAgentId={runtime.activeAgentId ?? undefined}
					activeAgent={activeAgent}
					hasActiveConversation={runtime.hasActiveConversation}
					hasProject={runtime.sessionHasProject}
					chatHeaderRef={chatHeaderRef}
					composerRef={composerRef}
					composerOffsetHeight={composerOffsetHeight}
					terminalRowHeight={terminalRowHeight}
					isAgentStarting={runtime.isAgentStarting}
					isRestarting={runtime.isRestartingThisAgent}
					runControl={paneRunControl}
					menu={paneMenu}
					sessionDuration={runtime.sessionDuration}
					showThinking={services.showThinking}
					validCommandNames={paneValidCommandNames}
					validFilePaths={services.validFilePaths}
					onPreviewImage={services.onPreviewImage}
					onOpenFile={openPaneFile}
					onDiffFile={services.onDiffFile}
					onResendUserMessage={canResend ? handleRequestResend : undefined}
					onDeleteMessage={canEditOrDeleteMessages ? services.deleteMessage : undefined}
					onRemoveMessageImage={!services.isLanWeb && (!sessionRecord?.backend || sessionRecord.backend === "pi") && sessionRecord?.filePath && services.removeMessageImage ? (message, index) => services.removeMessageImage?.(currentSessionId, message, index) : undefined}
					onUndoUserMessage={canLocalTreeUndo ? handleRequestUndo : undefined}
					onForkAssistantTurn={canLocalTreeUndo ? handleForkAfterAssistant : undefined}
					pendingHistoryMutation={services.pendingHistoryMutation}
					onToast={(message: string) => services.showToast(message)}
					onQuickPrompt={(message) => services.insertQuickPrompt(currentSessionId, message)}
					canMutateActiveMessages={canMutateActiveMessages}
					onOpenBranchSession={
						services.activeProjectId && services.openSidebarSessionById
							? (sessionId: string) => {
									void services.openSidebarSessionById?.(services.activeProjectId!, sessionId);
								}
							: undefined
					}
					enqueueSessionPrompt={services.enqueueSessionPrompt}
					gitInfo={paneGit.gitInfo}
					gitUnavailable={paneGit.gitUnavailable}
					onSwitchBranch={paneGit.switchBranch}
					ensureSessionId={services.ensureSessionId}
					// Ask 现由 SessionView 钉在时间线列底部（与输入框同级），不再进时间线滚动内容。
					// askPanelVisible 决定底栏是否占位 + composer 高度预留；overlay 自己也用同一份判据。
					askPanelVisible={askPanelVisible}
					runtimeUi={runtimeUiResponder ? <SessionRuntimeUiOverlay sessionId={currentSessionId} runtime={currentSessionRuntime} ui={currentSessionRuntimeUi} responder={runtimeUiResponder} onExpandedChange={() => undefined} /> : null}
					queuePanel={
						currentSessionId ? (
							<QueuedPromptPanel trackRef={queuedTrackRef} sessionId={currentSessionId} prompts={activeQueuedPrompts} onRetract={services.queueRetract} onDiscard={services.queueDiscard} onChangeBehavior={services.queueChangeBehavior} onSendNow={services.queueSendNow} onStopTurn={services.queueStopTurn} />
						) : undefined
					}
					terminalDockVisible={paneTerminalDockVisible}
					terminalOpen={paneTerminalOpen}
					// 本栏 dock 卸载不播关闭动画（面板随 open 立即卸载，closing 只在 App 级空态路径有意义）
					terminalDockClosing={false}
					terminalCollapsed={paneTerminalCollapsed}
					availableTerminalHeight={services.availableTerminalHeight ?? 120}
					terminalOwnerKey={paneOwnerKey}
					terminalTarget={paneTerminal?.target}
					terminalTargetProject={paneProject}
					setTerminalOpenForOwner={setPaneTerminalOpen}
					setTerminalCollapsedForOwner={setPaneTerminalCollapsed}
					setTerminalHeight={services.setTerminalHeight}
					terminalSettings={services.terminalSettings}
					onTerminalThemeChange={services.onTerminalThemeChange}
					settingsOpen={settingsOpen}
					environmentDialog={services.environmentDialog}
					runCreateSessionDraft={services.runCreateSessionDraft}
					abortAgent={services.abortAgent}
					compact={compact}
					pinBottomComposer={pinBottomComposer}
					emptyStateOverride={emptyStateOverride}
				/>
				{undoTargetMessage && <UserTurnUndoDialog messagePreview={undoTargetMessage.text} busy={undoRunning} stopCurrentFirst={undoStopCurrent} onConfirm={handleConfirmUndo} onCancel={() => setUndoTargetMessage(null)} />}
				{resendConfirmMsg && (
					<ConfirmDialog
						title={t("app.treeResendStopTitle")}
						message={t("app.treeResendStopBody")}
						confirmLabel={t("app.treeResendStopConfirm")}
						onConfirm={() => {
							const pending = resendConfirmMsg;
							setResendConfirmMsg(null);
							if (pending) services.resendUserMessage?.(pending);
						}}
						onCancel={() => setResendConfirmMsg(null)}
					/>
				)}
			</>
		</FileLinkBaseProvider>
	);
});
