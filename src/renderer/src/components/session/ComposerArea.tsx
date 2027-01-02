import { forwardRef, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { ComposerBottomBar, ImagePreviewModal, PromptSuggestions } from "./ComposerParts";
import { TipTapComposer } from "./composer";
import { SessionReferenceModal } from "../app/SessionReferenceModal";
import { ConfirmDialog } from "../app/AppParts";
import { t } from "../../i18n";
import { useSessionComposerController } from "../../hooks/useSessionComposerController";
import { useAcpSessionConfig } from "../../hooks/useAcpSessionConfig";
import { ComposerAttachmentBar, ComposerSendControls, SessionDeliveryNotice } from "./ComposerPanels";
import { ComposerPickerHost } from "./ComposerPickerHost";
import { SecurityControl } from "./SecurityControl";
import { QuickMessageMenu } from "./QuickMessageMenu";
import { modelPendingByIdAtom } from "../../atoms/composer-atoms";
import { acpToolsAtom, activeBrowserAnnotationsAtom, browserAnnotationCommandAtom, clearActiveBrowserAnnotationsAtom, createBrowserAnnotationCommand, currentSessionIdAtom, removeBrowserAnnotationAtom, removeBrowserAnnotationScreenshotAtom, replaceSessionRuntimesAtom, sessionRecordsAtom } from "../../atoms";
import { ComposerRuntimeIntegrations } from "./ComposerRuntimeIntegrations";
import { useSessionPaneServices } from "./SessionPaneServices";
import { desktopApi } from "../../desktopApi";
import { COMPOSER_TEXT_MAX_HEIGHT } from "../../rendererUtils";
import { GUIDE_BOOTSTRAP_SESSION_ID, type NewSessionBackendTarget } from "../../utils/chatSessionBootstrap";
import { chatContentWidthStyle } from "./chatContentWidth";
import { ComposerStatsLine, resolveComposerUsageProvider } from "./ComposerStatsLine";
import { ComposerWidgetLayoutProvider, type ComposerWidgetCollapsedByKey, useComposerWidgetLayoutValue } from "./ComposerWidgetLayout";
import { SessionAgentPromptBar } from "./SessionAgentPromptBar";
import type { ChatMessage, GitBranchInfo } from "../../../../shared/types";
import type { ReplyActionRule } from "../../../../shared/types/replyActions";
import type { EnqueuePromptSnapshot } from "../../hooks/useSessionSend";
import { VoiceTranscriptionControls } from "./VoiceTranscriptionControls";
import { SessionReplyActions } from "./SessionReplyActions";
import { SessionContextMeter } from "./SessionContextMeter";
import { flattenAcpConfigOptions, resolveAcpConfigSelect } from "./acpConfigSelect";
import { findAcpTool, supportsAcpToolUsage } from "../../../../shared/acpToolPresets";
import { isComposerFeatureHidden, type HideableComposerFeatureId } from "../../../../shared/composerFeatures";

/** 无规则时的稳定空数组（避免每渲染新引用让下游 memo 失效）。 */
const EMPTY_REPLY_RULES: readonly ReplyActionRule[] = [];

export type ComposerAreaProps = {
	sessionId: string;
	gitInfo?: GitBranchInfo;
	/** 本栏项目 Git 拉取失败（非仓库/磁盘不可读）：底栏显示「Git 不可用」chip 而非静默消失。 */
	gitUnavailable?: boolean;
	/** 底栏分支下拉的切换回调（owner 为 App 级 switchBranch，保持 Git 面板同步） */
	onSwitchBranch?: (branch: string) => void;
	/** 输入框上方独立卡（todo / goal）；放在 widgets 槽位。 */
	widgets?: ReactNode;
	/** 回复尾部动作仍复用本栏发送 owner；只把 UI 投到时间线内的落点。 */
	replyActionMessages?: readonly ChatMessage[];
	/** 声明式规则（userData/reply-actions.json 快照），由 SessionView 注入以保持单点加载。 */
	replyActionRules?: readonly ReplyActionRule[];
	/**
	 * 时间线内落点。**只传 ref，不要传节点**：节点一旦进 props，就会被本栏某次 render 的闭包
	 * 上下文（draft flush → send → options → props）长期钉住，切换会话后整棵旧视图泄漏。
	 */
	replyActionsTargetRef?: RefObject<HTMLDivElement | null>;
	replyActionsBlocked?: boolean;
	/** 排队消息独立卡（与 todo/goal 同列同宽，不贴输入框、不右浮）。 */
	queuePanel?: ReactNode;
	enqueue?: (sessionId: string, snapshot: EnqueuePromptSnapshot) => boolean;
	ensureSessionId?: (sessionId: string, target?: NewSessionBackendTarget) => Promise<string>;
	/** 当前会话中用户发起的轮次，用于 pi 统计栏；DSH 自带 sessionStats 时不重复显示。 */
	turnCount?: number;
	/** 引导页虚拟会话没有 SessionRecord，用它兑底确定文件树/模型目录所属项目。 */
	bootstrapProjectId?: string;
	/** 起始页必要业务入口收进现有添加菜单，普通会话不传。 */
	additionalMenuItems?: ReactNode;
	/** 起始页项目上下文，用于区分起始页布局；不在外部状态行渲染。 */
	contextBar?: ReactNode;
	/** 紧凑模式（侧边对话抽屉）：隐藏外置底栏状态行，专注输入体验。 */
	compact?: boolean;
};

/** footer 同时带标准 CSS 与自定义封顶变量；交叉类型避免 `as` 强转。 */
function composerFooterStyle(): CSSProperties & {
	"--composer-text-max-height": string;
} {
	return {
		...chatContentWidthStyle,
		"--composer-text-max-height": `${COMPOSER_TEXT_MAX_HEIGHT}px`,
	};
}

type ComposerExtrasProps = {
	widgets: ReactNode;
	queuePanel?: ReactNode;
	deliveryNotice: ReactNode;
	attachmentBar: ReactNode;
	/** 绑定智能体的会话：角色设定卡（与 todo/goal 同列，随其余 composer widget 滚动）。 */
	agentBar: ReactNode;
	composerBox: ReactNode;
};

/**
 * 输入栏固有高度：独立卡按内容撑开，列被 max-height 卡住时才内部滚动。
 * 折叠状态放在这里，是为了一次重渲染就让 footer 跟着内容变高/变矮。
 */
function ComposerMeasuredExtras(props: ComposerExtrasProps) {
	const [collapsedByWidgetKey, setCollapsedByWidgetKey] = useState<ComposerWidgetCollapsedByKey>({});
	const widgetLayoutValue = useComposerWidgetLayoutValue(collapsedByWidgetKey, setCollapsedByWidgetKey);
	const hasAttachmentBar = props.attachmentBar != null;

	return (
		<ComposerWidgetLayoutProvider value={widgetLayoutValue}>
			<>
				{/* 卡片列不预留 scrollbar 槽位：这层是「窗口不够高时兜底滚动」的容器，
				    卡片宽度必须与下方输入框/消息列同宽（100% 同源，见 chatContentWidth）。
				    曾加过 [scrollbar-gutter:stable] 试图治待办条滚动条闪烁，但真正闪的是
				    待办条自己的 ul（旋转图标 AABB 撑高 scrollHeight，见 SessionTodoStrip
				    ProgressGlyph 注释），gutter 治不了，还会把卡片压窄 10px。
				    滚轮责任唯一在本层（overscroll-contain 只放这里）：条内限高列表即使内容
				    不足其 max-height 也仍是滚动容器，若它自己带 overscroll-contain，滚轮会被
				    它吞掉、本层一像素不动 —— 观感就是「展开后只看到前几条且滚不动」
				    （2026-10 子代理条事故，契约见 tests/composerStripWheelChain.test.mjs）。 */}
				{/* scroll-ok: bounded —— 行数有硬上限（受控分页 / 上限常量 / 固定枚举），不随数据无限增长。 */}
				<div className="flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto overscroll-contain pb-px empty:hidden">
					{props.widgets}
					{props.agentBar}
					{props.queuePanel}
					{props.deliveryNotice}
				</div>
				{hasAttachmentBar ? <div className="shrink-0">{props.attachmentBar}</div> : null}
				<div className="flex w-full min-w-0 shrink-0 flex-col">{props.composerBox}</div>
			</>
		</ComposerWidgetLayoutProvider>
	);
}

export const ComposerArea = forwardRef<HTMLElement, ComposerAreaProps>(function ComposerArea(props, footerRef) {
	const paneServices = useSessionPaneServices();
	const composer = useSessionComposerController({
		sessionId: props.sessionId,
		enqueue: props.enqueue,
		ensureSessionId: props.ensureSessionId,
		// 引导页虚拟会话（GUIDE_BOOTSTRAP_SESSION_ID）无 record：用选中项目加载
		// @ 引用文件树；真实会话忽略该字段（record.projectId 优先）。
		bootstrapProjectId: props.bootstrapProjectId,
		// 预览 Tab 里发消息 → 自动晋升常驻（由 App 装配的 SessionPaneServices 提供）
		onPromoteSession: paneServices.promoteSessionToPermanent,
		onCreateSession: paneServices.runCreateSessionDraft,
		// 输入框 `/login`：桌面接管后打开登录供应商弹框（pi 的登录只在它的 CLI 层）
		onProviderLogin: paneServices.openProviderLogin,
		// `/reload`：桌面拦截后热重载 pi 资源，不写用户气泡
		onReloadResources: (target) => paneServices.runSessionControl(target.sessionId, "reloadResources"),
		// 「停止响应」后暂停排队消息自动投递（App 注入 queue.suppressSessionQueueAutoDrain）
		suppressQueuedDrain: paneServices.queueSuppressAutoDrain,
	});
	// ACP 会话配置(configOptions):枚举由 agent 回传,选择经 session/set_config_option 下发。
	// agentId 未就绪/后端不符时 hook 内部自挂空,无额外成本。
	const acpConfig = useAcpSessionConfig(composer.runtime?.agentId, composer.backend);

	const modelPendingMap = useAtomValue(modelPendingByIdAtom);
	const sessionRecords = useAtomValue(sessionRecordsAtom);
	const acpTools = useAtomValue(acpToolsAtom);
	const activeBrowserAnnotations = useAtomValue(activeBrowserAnnotationsAtom);
	const currentActiveSessionId = useAtomValue(currentSessionIdAtom);
	const removeBrowserAnnotation = useSetAtom(removeBrowserAnnotationAtom);
	const removeBrowserAnnotationScreenshot = useSetAtom(removeBrowserAnnotationScreenshotAtom);
	const clearActiveBrowserAnnotations = useSetAtom(clearActiveBrowserAnnotationsAtom);
	const setBrowserAnnotationCommand = useSetAtom(browserAnnotationCommandAtom);
	const browserAnnotationsForSession = !currentActiveSessionId || currentActiveSessionId === props.sessionId ? activeBrowserAnnotations.items : [];
	const acpUsageToolId = useMemo(() => {
		if (composer.backend !== "acp" || !composer.acpTool?.toolId) return undefined;
		const tool = findAcpTool(acpTools, composer.acpTool.toolId);
		return supportsAcpToolUsage(tool) ? tool?.id : undefined;
	}, [acpTools, composer.acpTool?.toolId, composer.backend]);
	const usageBackend = composer.backend === "acp" ? "acp" : composer.backend === "dsh" ? "dsh" : "pi";
	const activeAcpModelHint = useMemo(() => {
		if (!acpUsageToolId || !acpConfig.options?.length) return undefined;
		const entries = flattenAcpConfigOptions(acpConfig.options);
		const modelEntry = entries.find((entry) => entry.option.category === "model" || entry.option.id === "model");
		if (!modelEntry) return undefined;
		const resolved = resolveAcpConfigSelect(modelEntry.option, modelEntry.values);
		return { value: resolved.value, label: resolved.label };
	}, [acpConfig.options, acpUsageToolId]);
	// 输入框功能显示开关（外观设置）：只隐藏底栏入口，不停功能与快捷键（shared/composerFeatures.ts）
	const hiddenComposerFeatures = paneServices.hiddenComposerFeatures;
	const composerFeatureVisible = (feature: HideableComposerFeatureId): boolean => !isComposerFeatureHidden(hiddenComposerFeatures, feature);

	// 写入 runtime 快照走 useSetAtom（稳定 setter），避免依赖 useStore——
	// dev 的 ComposerArea 渲染 harness 只 stub 了 atom hooks，没有 useStore。
	const replaceSessionRuntimes = useSetAtom(replaceSessionRuntimesAtom);
	const prewarmStartedForSessionRef = useRef<string | undefined>(undefined);
	useEffect(() => {
		if (!props.sessionId || !window.piDesktop) return;
		// Browsing a scheduled transcript must not claim a runtime (including ACP).
		if (sessionRecords[props.sessionId]?.automationRun) return;
		// 引导页虚拟会话（GUIDE_BOOTSTRAP_SESSION_ID）没有 catalog 记录，activateRuntime
		// 必然报「会话不存在」：预热只能跳过——真正的 standby 预热由首次发送时的
		// createDraft IPC 触发（sessionIpc createDraft → ensureStandbyAgent）。
		if (props.sessionId === GUIDE_BOOTSTRAP_SESSION_ID) return;
		// ACP 没有 standby 池：模型/模式等 configOptions 枚举要 runtime 握手
		// （session/new/load 响应）才有。选中会话（含应用启动时恢复焦点的会话）
		// 即后台激活，让用户在首条消息发送前就能看到/修改模型与模式，首发直接
		// 命中热 runtime。键含工具 id：换工具（changeBackend 链会停旧 runtime）
		// 与「切走再切回」都能重新预热。load 失败回退 session/new 的抹屏风险由
		// 主进程快照播种兑住（AcpAgentManager handshake 回退分支）。
		// 生图/生视频只有独立生成队列，没有 pi ACP 会话或可在输入时预热的 Agent。
		if (composer.backend === "imagegen" || composer.backend === "videogen") return;
		if (composer.backend === "acp") {
			const acpPrewarmToolId = composer.acpTool?.toolId;
			if (!acpPrewarmToolId) return;
			const acpPrewarmKey = `acp:${props.sessionId}:${acpPrewarmToolId}`;
			if (prewarmStartedForSessionRef.current === acpPrewarmKey) return;
			prewarmStartedForSessionRef.current = acpPrewarmKey;
			void desktopApi.sessions.activateRuntime(props.sessionId).catch(() => undefined);
			return;
		}
		if (prewarmStartedForSessionRef.current?.startsWith("acp:")) {
			// 切离 acp 后清掉 ACP 预热键：changeBackend 已把 runtime 停掉，
			// 切回来（即使同一工具）要能重新预热，否则 configControls 到首发前都是空的。
			// 到达这里时 backend 必非 acp（ACP 分支已全部早退），startsWith 判定即充分。
			prewarmStartedForSessionRef.current = undefined;
		}
		// 空白草稿（status=draft，从未发送）不做激活预热：standby 池进程已由 createDraft
		// 预热握手完毕，输入时 activateRuntime 只会把池进程认领给一个可能永不发送的草稿、
		// 并立刻补一个替补进程——悬浮窗「反复新建→输入→放弃」会堆积一串空闲进程
		// （2026-10-06 事故）。首条消息发送时 coordinator.activate 的懒认领路径同样
		// 从池里拿热进程（毫秒级），无感启动不受损；激活预热只保留给恢复历史会话等
		// --session 慢路径。
		if (sessionRecords[props.sessionId]?.status === "draft") return;
		if (!composer.draft.trim() && composer.attachments.length === 0 && composer.pasteFiles.files.length === 0) return;
		if (prewarmStartedForSessionRef.current === props.sessionId) return;
		prewarmStartedForSessionRef.current = props.sessionId;

		// 输入是比“打开会话”更可靠的发送意图信号；只在首次输入后预热一次，
		// 避免用户仅浏览历史时创建进程，也避免每个按键重复触发 IPC。
		//
		// 预热成功后**回拉一次 runtime 快照**：`emitSessionRuntimeEvent` 在「协调器还没绑定」时会把整个
		// `agents:state`（含 tab 快照）丢掉，此后若本会话没有新的状态变化，那些只存在于早期快照里的状态就
		// 再也到不了渲染层——远端会话的 trust 标记只搭 tab 快照（`agents:runtime-state` 不带它），真机
		// 实测：「输入首键预热后静置」提示永不显示，而后续发过 prompt 的会话就能显示。回拉是幂等的。
		const prewarm = desktopApi.sessions.activateRuntime(props.sessionId);
		void prewarm
			.then(async () => {
				const runtimes = await desktopApi.sessions.listRuntimes().catch(() => null);
				if (runtimes) replaceSessionRuntimes(runtimes);
			})
			.catch(() => undefined);
	}, [composer.acpTool?.toolId, composer.attachments.length, composer.backend, composer.draft, composer.pasteFiles.files.length, props.sessionId, sessionRecords]);

	// 外部状态行仅保留后端、工作区分支与靠右的指标摘要。
	const contextMode = props.contextBar !== undefined;
	const securityControl = composerFeatureVisible("security") ? <SecurityControl sessionId={props.sessionId} backend={composer.backend} disabled={composer.isStarting} /> : undefined;

	// The status bar is a sibling of the input card, never part of its visual/focus boundary.
	const renderComposerLayout = ({ toolbar, statusBar }: { toolbar: ReactNode; statusBar: ReactNode }) => (
		<>
			<div
				// Legacy .composer-box owns border/bg/shadow, including mode and focus states.
				className={[
					"composer-box relative flex w-full min-w-0 shrink-0 flex-col overflow-visible rounded-xl text-card-foreground transition-[border-color,box-shadow,background-color]",
					composer.bangMode === "bang-bang" ? "shell-silent-mode" : composer.bangMode === "bang" ? "shell-mode" : composer.mode === "plan" ? "plan-mode" : composer.mode === "goal" ? "goal-mode" : "",
				]
					.filter(Boolean)
					.join(" ")}
				aria-busy={composer.isAcpInitializing || undefined}
			>
				<TipTapComposer
					ref={composer.editor.ref}
					value={composer.draft}
					className={composer.bangMode === "bang-bang" ? "bang-bang" : composer.bangMode === "bang" ? "bang" : ""}
					disabled={composer.isStarting}
					validCommandNames={composer.editor.validCommandNames}
					validFilePaths={composer.editor.validFilePaths}
					validSessionRefs={composer.editor.validSessionRefs}
					validQuotes={composer.editor.validQuotes}
					caretRef={composer.editor.caretRef}
					placeholder={
						composer.suggestion?.visible
							? ""
							: composer.isStarting
								? t("app.agentStartingPlaceholder")
								: composer.bangMode === "bang-bang"
									? t("app.composerSilentPlaceholder")
									: composer.bangMode === "bang"
										? t("app.composerShellPlaceholder")
										: composer.mode === "plan"
											? t("app.composerPlanPlaceholder")
											: composer.mode === "goal"
												? t("app.composerGoalPlaceholder")
												: composer.acpToolName
													? t("app.composerAcpPlaceholder", {
															tool: composer.acpToolName,
														})
													: t("app.composerEnterPlaceholder")
					}
					onFocus={composer.editor.onFocus}
					onChange={composer.editor.onChange}
					onCursorChange={composer.editor.onCursorChange}
					onKeyDown={composer.editor.onKeyDown}
					onPaste={composer.editor.onPaste}
					onPasteClipboard={composer.editor.onPasteClipboard}
					onDrop={composer.editor.onDrop}
					onDragOver={composer.editor.onDragOver}
					onBlur={composer.editor.onBlur}
					onChipClick={composer.editor.onChipClick}
					suggestion={composer.suggestion?.visible ? composer.suggestion?.text : undefined}
				/>
				{composer.suggestions.open && !composer.isStarting ? (
					<PromptSuggestions
						prompt={composer.draft}
						items={composer.suggestions.items}
						selectedIndex={composer.suggestions.selectedIndex}
						anchorStyle={composer.suggestions.anchorStyle}
						onSelectedIndexChange={composer.suggestions.setSelectedIndex}
						onClose={composer.suggestions.close}
						onPick={composer.suggestions.pick}
					/>
				) : null}
				{toolbar}
			</div>
			{props.compact ? null : statusBar}
		</>
	);

	return (
		<ComposerPickerHost
			sessionId={props.sessionId}
			backend={composer.backend}
			// 引导页/草稿没有 record：目录按选中项目路由，远端项目才拿到服务器上的模型列表。
			fallbackProjectId={composer.catalogProjectId}
			picker={composer.picker}
			templates={composer.templates}
			onClose={composer.pickers.close}
			onOpenThinking={() => composer.pickers.open("thinking")}
			thinkingDisabled={composer.isStarting}
			onInsertTemplate={composer.pickers.insertTemplate}
			onInsertTemplateContent={composer.pickers.insertTemplateContent}
			onInsertSkill={composer.pickers.insertSkillInvocation}
			onInsertSkillContent={composer.pickers.insertSkillContent}
			defaultModel={composer.dshDefaultModel ?? composer.bootstrapDefaultModel}
			defaultThinkingLevel={composer.dshDefaultThinkingLevel ?? composer.bootstrapDefaultThinkingLevel}
			modelThinkingLevels={composer.bootstrapModelThinkingLevels}
		>
			{(thinkingControl) => (
				<ComposerRuntimeIntegrations sessionId={props.sessionId}>
					{({ feishuIndicator }) => (
						<>
							{props.replyActionMessages && (
								<SessionReplyActions
									sessionId={props.sessionId}
									messages={props.replyActionMessages}
									rules={props.replyActionRules ?? EMPTY_REPLY_RULES}
									target={props.replyActionsTargetRef?.current ?? null}
									hidden={Boolean(props.replyActionsBlocked || composer.isBusy || composer.isStarting || composer.sendState.status === "sending" || composer.sendState.status === "unknown" || composer.sendState.status === "error" || composer.mode === "imagegen" || composer.backend === "imagegen")}
									sendDisabled={!composer.delivery.canSendQuickMessage}
									onSend={composer.delivery.sendQuickMessage}
								/>
							)}
							{/* 固有高度：内容撑开 footer；父列 max-height 卡住时独立卡内部滚动，
              输入卡 shrink-0 始终完整可见。 */}
							<footer ref={footerRef} className="composer flex max-h-full min-h-0 min-w-0 flex-col gap-2 overflow-hidden bg-transparent px-0 pb-2" style={composerFooterStyle()} data-session-id={props.sessionId}>
								<ComposerMeasuredExtras
									widgets={props.widgets ?? null}
									queuePanel={props.queuePanel}
									agentBar={<SessionAgentPromptBar sessionId={props.sessionId} />}
									deliveryNotice={<SessionDeliveryNotice status={composer.sendState.status} {...composer.sendState.unknownSnapshot} error={composer.sendState.error} turnInterrupted={composer.sendState.turnInterrupted} onAcknowledge={composer.delivery.acknowledgeUnknown} />}
									attachmentBar={
										composer.attachments.length > 0 || composer.pasteFiles.files.length > 0 || browserAnnotationsForSession.length > 0 ? (
											<ComposerAttachmentBar
												images={composer.attachments}
												onPreview={composer.images.preview}
												onRemove={composer.images.remove}
												onClear={composer.images.clear}
												pasteFiles={composer.pasteFiles.files}
												onRemovePasteFile={composer.pasteFiles.remove}
												onClearPasteFiles={composer.pasteFiles.clear}
												browserAnnotations={browserAnnotationsForSession}
												onRevealBrowserAnnotation={(id) => setBrowserAnnotationCommand(createBrowserAnnotationCommand("reveal", id))}
												onEditBrowserAnnotation={(id) => setBrowserAnnotationCommand(createBrowserAnnotationCommand("edit", id))}
												onRemoveBrowserAnnotation={removeBrowserAnnotation}
												onRemoveBrowserAnnotationScreenshot={removeBrowserAnnotationScreenshot}
												onClearBrowserAnnotations={clearActiveBrowserAnnotations}
											/>
										) : null
									}
									composerBox={
										<ComposerBottomBar
											renderLayout={renderComposerLayout}
											additionalMenuItems={props.additionalMenuItems}
											sessionId={props.sessionId}
											catalogProjectId={composer.catalogProjectId}
											state={composer.runtime?.state}
											disabled={composer.isStarting}
											branchDisabled={composer.isBusy || composer.isStarting}
											statsLine={
												<ComposerStatsLine
													state={composer.runtime?.state}
													turnCount={props.turnCount}
													provider={resolveComposerUsageProvider(composer.backend, composer.runtime?.state, composer.dshDefaultModel?.provider, composer.bootstrapDefaultModel?.provider, acpUsageToolId)}
													usageBackend={usageBackend}
													activeModelHint={activeAcpModelHint}
													compact
													contextMeter={
														composer.mode === "imagegen" ? null : (
															<SessionContextMeter
																state={composer.runtime?.state}
																onCompact={composer.backend === "acp" ? undefined : composer.delivery.compact}
																overflowRecoveryTarget={composer.backend === "acp" ? undefined : composer.delivery.overflowRecoveryTarget}
																onOverflowRecovery={composer.backend === "acp" ? undefined : composer.delivery.onOverflowRecovery}
																backend={usageBackend}
																fallbackProvider={composer.backend === "acp" ? acpUsageToolId : (composer.dshDefaultModel?.provider ?? composer.bootstrapDefaultModel?.provider)}
															/>
														)
													}
												/>
											}
											thinkingControl={thinkingControl}
											modelDisabled={composer.isStarting}
											modelPending={modelPendingMap[props.sessionId]}
											composerAgentMode={composer.mode}
											gitInfo={composerFeatureVisible("gitBranch") ? props.gitInfo : undefined}
											gitUnavailable={composerFeatureVisible("gitBranch") ? props.gitUnavailable : undefined}
											onSwitchBranch={props.onSwitchBranch}
											record={composer.record}
											defaultModel={composer.dshDefaultModel ?? composer.bootstrapDefaultModel}
											backend={composer.backend}
											backendFixedToPi={composer.backendFixedToPi}
											enhance={composerFeatureVisible("enhance") ? composer.enhance : undefined}
											onChangeBackend={composer.changeBackend}
											acpTool={composer.acpTool}
											acpConfig={
												composer.backend === "acp" && acpConfig.options
													? {
															options: acpConfig.options,
															onSet: (optionId, value) => void acpConfig.setOption(optionId, value),
														}
													: undefined
											}
											acpInitializing={composer.isAcpInitializing}
											feishuIndicator={feishuIndicator}
											securityControl={securityControl}
											startSurface={contextMode}
											quickMessagesControl={
												/* 快捷消息：点条目插入草稿，条目右侧按钮直发（正文不进草稿，见 useSessionSend 的 overrideText 契约）；
											   sessionId 供全局快捷键（Ctrl/Cmd+Shift+M）按聚焦栏去重时使用。 */
												composerFeatureVisible("quickMessages") ? <QuickMessageMenu sessionId={props.sessionId} disabled={composer.isStarting} sendDisabled={!composer.delivery.canSendQuickMessage} onInsert={composer.pickers.insertQuickMessage} onSend={composer.delivery.sendQuickMessage} /> : undefined
											}
											onPickModel={() => composer.pickers.open("model")}
											onPickPromptTemplate={() => composer.pickers.open("template")}
											onPickSkill={() => composer.pickers.open("skill")}
											onCompact={composer.delivery.compact}
											overflowRecoveryTarget={composer.delivery.overflowRecoveryTarget}
											onOverflowRecovery={composer.delivery.onOverflowRecovery}
											onChangeMode={composer.pickers.setMode}
											imageGenLocked={composer.delivery.imageGenModeLocked}
											onCancelPlan={() => composer.pickers.setMode("normal")}
											onAttachFile={composer.editor.attachFile}
											onAttachReferenceImage={composer.editor.attachReferenceImages}
											imageGenOptions={
												composer.mode === "imagegen"
													? {
															config: composer.delivery.imageGenConfig,
															providerId: composer.delivery.imageGenProviderId,
															modelId: composer.delivery.imageGenModelId,
															size: composer.delivery.imageGenSize,
															outputFormat: composer.delivery.imageGenOutputFormat,
															watermark: composer.delivery.imageGenWatermark,
															onSelectionChange: composer.delivery.setImageGenSelection,
															onSizeChange: composer.delivery.setImageGenSize,
															onOutputFormatChange: composer.delivery.setImageGenOutputFormat,
															onWatermarkChange: composer.delivery.setImageGenWatermark,
														}
													: undefined
											}
											videoGenOptions={
												composer.mode === "videogen"
													? {
															config: composer.delivery.videoGenConfig,
															providerId: composer.delivery.videoGenConfig.activeProviderId,
															modelId: composer.delivery.videoGenConfig.activeModel,
															resolution: composer.delivery.videoGenConfig.activeParams?.resolution,
															duration: composer.delivery.videoGenConfig.activeParams?.duration,
															ratio: composer.delivery.videoGenConfig.activeParams?.ratio,
															onSelectionChange: composer.delivery.setVideoGenSelection,
															onParamChange: composer.delivery.setVideoGenParam,
														}
													: undefined
											}
											voiceControls={
												// 总开关开启即显示录音入口；引擎未就绪时点击才提示去设置补全（见 useVoiceTranscription.start）；外观设置可隐藏入口
												composerFeatureVisible("voice") && composer.voice.configured ? (
													<VoiceTranscriptionControls state={composer.voice.state} busy={composer.voice.transcribingBusy} readLevel={composer.voice.readLevel} disabled={composer.isStarting} onStart={() => void composer.voice.start()} onStop={composer.voice.stop} onCancel={composer.voice.cancel} />
												) : undefined
											}
											sendControls={
												<ComposerSendControls
													isAgentBusy={composer.isBusy}
													isAgentStarting={composer.isStarting}
													hasContent={composer.hasContent}
													canSend={composer.delivery.canSend}
													isGeneratingImage={composer.delivery.generatingImage}
													onSend={composer.delivery.send}
													onStop={composer.delivery.abort}
													onSendSteer={composer.delivery.sendSteer}
													onSendFollowUp={composer.delivery.sendFollowUp}
												/>
											}
										/>
									}
								/>
							</footer>
							{composer.previewImage ? <ImagePreviewModal image={composer.previewImage} onClose={composer.modals.closePreview} /> : null}
							{composer.delivery.videoConfirmPending ? (
								<ConfirmDialog
									title={t("videogen.confirm.title")}
									message={t("videogen.confirm.body", {
										model: composer.delivery.videoGenConfig.activeModel,
									})}
									confirmLabel={t("videogen.confirm.ok")}
									onConfirm={() => composer.delivery.confirmVideoGen()}
									onCancel={() => composer.delivery.cancelVideoGen()}
								/>
							) : null}
							{composer.sessionReference ? (
								<SessionReferenceModal
									session={composer.sessionReference}
									initialSelected={composer.sessionReferenceSelection ? new Set(composer.sessionReferenceSelection.selectedIndices) : undefined}
									onClose={composer.modals.closeSessionReference}
									onConfirm={(result, selectedIndices) => {
										composer.modals.confirmSessionReference(result.sessionName, result.messages, selectedIndices);
									}}
									loadMessages={(sessionId) => desktopApi.sessions.readReferenceMessages(sessionId)}
								/>
							) : null}
						</>
					)}
				</ComposerRuntimeIntegrations>
			)}
		</ComposerPickerHost>
	);
});
