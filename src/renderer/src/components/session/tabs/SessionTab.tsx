import { useAtomValue, useStore } from "jotai";
import { CircleStop, CircleX, Copy, FileDown, FileText, Link2, ListChecks, ListRestart, PanelRight, Pencil, Pin, PinOff, Play, RefreshCcw, RotateCw, Sparkles, Star, StarOff, Target, X } from "lucide-react";
import { useEffect } from "react";
import { hydrateSessionDraftAtom, projectByIdAtomFamily, sessionDraftBySessionIdAtomFamily, sessionRecordByIdAtomFamily, sessionRuntimeBySessionIdAtomFamily } from "../../../atoms";
import { useFavorites } from "../../../hooks/useFavorites";
import { t } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { displayProjectDirectoryName } from "../../../rendererUtils";
import { canRunSessionAction, type SessionRunControlView } from "../../../utils/sessionCommands";
import { sessionDisplayName } from "../../../utils/sessionDisplayName";
import { sessionStatusBadge } from "../../../utils/sessionStatusBadge";
import { handleTabActivationKeys, isTabCloseActivationKey } from "../../../utils/tabActivationKeys";
import { TAB_CLOSE_BUTTON_CLASS } from "../../../utils/tabCloseButton";
import { AnimatedBadge } from "../../motion/animated-badge";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../../ui-shadcn/context-menu";
import { SessionActivityIndicator } from "../SessionActivityIndicator";
import { AcpBackendMark, SessionBackendBadge, SessionChannelMark, SideTaskMark } from "../SessionSourceBadge";
import { TAB_CLOSE_KEYBOARD_CLASS, TAB_KEYBOARD_FOCUS_CLASS } from "./WorkbenchAuxTabs";
import type { SessionTabActions } from "./sessionTabsBarTypes";

export function SessionTab(props: {
	simple?: boolean;
	sessionId: string;
	active: boolean;
	/** 固定 Tab：前置、窄宽度、无关闭按钮 */
	pinned: boolean;
	/** VS Code 预览：斜体，双击后常驻 */
	preview: boolean;
	dragging: boolean;
	/** 拖拽插入指示：before=左缘竖线，after=右缘竖线 */
	indicator?: "before" | "after" | null;
	/** 运行操作反馈（仅当前会话 Tab 传入）：Tab 徽章显示 停止中/重启中/重载中 转动。
	 *  运行控制同时出现在右上角 ⋯ 菜单与本 Tab 的右键菜单（后台 Tab 也可操作）。 */
	isStopping?: boolean;
	isRestarting?: boolean;
	isReloading?: boolean;
	onSelect: (sessionId: string) => void;
	onPromotePreview?: (sessionId: string) => void;
	onClose: (sessionId: string) => void;
	onCloseOthers: (sessionId: string) => void;
	onCloseAll: () => void;
	onTogglePin: (sessionId: string) => void;
	onDragStart: (event: React.DragEvent) => void;
	/** 落点由 Tab 栏容器统一处理（缝隙/末尾空白同样是可放置区域，见 utils/sessionTabDrag） */
	onDragEnd: () => void;
	/** 右键菜单的「会话操作」组（App 按 sessionId 参数化装配）；undefined = 整组不渲染 */
	sessionActions?: SessionTabActions;
	/** 右键菜单的运行控制组（App 按 sessionId 现算能力）；undefined = 整组不渲染 */
	runControl?: SessionRunControlView;
}) {
	const { sessionId, active, pinned, preview, dragging } = props;
	const store = useStore();
	// 跨重启草稿：每个打开的 Tab 挂载时就水合本会话草稿，后台 Tab 的草稿点不必等输入框挂载。
	useEffect(() => {
		store.set(hydrateSessionDraftAtom, sessionId);
	}, [sessionId, store]);
	const record = useAtomValue(sessionRecordByIdAtomFamily(sessionId));
	const runtime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(sessionId));
	// 收藏态与收藏页共用同一 atom；每个 Tab 只读一个 Set，写入走同一条 toggle 链路。
	const favorites = useFavorites();
	const sessionFavorited = Boolean(record && favorites.favoritedSessionIds.has(sessionId));
	// 读屏仍能按工作区区分同名会话。
	const tabProject = useAtomValue(projectByIdAtomFamily(record?.projectId ?? ""));
	const workspaceName = tabProject ? displayProjectDirectoryName(tabProject) : undefined;
	const status = runtime?.status;
	// 状态徽章语义与侧栏 SessionTree 状态点一致（idle=蓝、running/starting=黄、error=红）；
	// 重启/停止/重载进行中时统一显示 loading（旋转）；未启动（无 runtime）且无操作不显示徽章，
	// 避免把“未运行”误读成某种状态。
	const badge = sessionStatusBadge(status, {
		isRestarting: props.isRestarting,
		isStopping: props.isStopping,
		isReloading: props.isReloading,
	});
	const title = sessionDisplayName(record?.title, record?.forked) || t("common.untitled");
	// 未发送草稿标记：订阅本会话草稿切片，只在本 Tab 有草稿时显示一个小圆点。
	const draft = useAtomValue(sessionDraftBySessionIdAtomFamily(sessionId));
	const hasDraft = draft.trim().length > 0;
	const ariaLabel = `${workspaceName ? `${title} — ${workspaceName}` : title}${hasDraft ? ` · ${t("tabs.hasDraft")}` : ""}`;
	// DSH/生图徽标与计划/目标模式 chip 都是不可压缩的固定宽度内容。
	// 上限收窄史：峰值 208/256 → 176/224（用户反馈「Tab 变长了」）→ 116/148（再收 1/3）
	// → 104/132px（视觉上再小一档）。固定开销约 54px（px-2 16 + 状态点 10 + 关闭按钮 16 +
	// 两处 gap-1 12），104px 下标题只剩约 50px ≈ 4-5 个汉字，已在可读性下限附近：
	// 若还嫌宽，应先改「状态点/关闭按钮只在激活或 hover 时占位」的取舍，而不是继续压宽度。
	const hasLeadingBadges = Boolean(record?.backend === "dsh" || record?.backend === "imagegen" || record?.backend === "acp" || runtime?.state?.planModeActive || (runtime?.state?.goal && runtime.state.goal.phase !== "complete"));
	// Tab 级操作（固定/关闭等）改为右键菜单（ContextMenu，光标处弹出）；Tab 本体点击仍是切换，
	// 拖拽排序与中键关闭与菜单互不干扰（drag/auxclick 不触发 click）。
	// 运行控制（停止/重启/重新加载）只作用于当前会话，已上收右上角 ⋯ 更多操作菜单。

	const select = () => props.onSelect(sessionId);
	const close = () => props.onClose(sessionId);

	if (props.simple)
		return (
			<div className="simple-session-title flex min-w-0 flex-1 items-center gap-1 px-2 text-sm font-medium text-foreground" aria-label={ariaLabel}>
				<SessionActivityIndicator status={status} sessionId={sessionId} busy={props.isRestarting || props.isStopping || props.isReloading} />
				{pinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
				<span className="min-w-0 flex-1 truncate font-semibold">{title}</span>
				{hasDraft && <span aria-hidden="true" title={t("tabs.hasDraft")} className="size-1.5 shrink-0 rounded-full bg-warning" />}
				{record?.backend === "acp" ? (
					// ACP 会话用工具品牌图标（Claude/Codex/CodeBuddy…），与消息区作者标同源；
					// 通用「Agent CLI」文字徽标认不出具体 CLI（用户反馈 tab logo 不对）。
					<AcpBackendMark acpToolId={record.acpToolId} className="size-3.5 shrink-0" />
				) : (
					(record?.backend === "dsh" || record?.backend === "imagegen") && <SessionBackendBadge backend={record.backend} className="h-4 shrink-0" />
				)}
				{/* 模式标记与输入框底栏 chip 同源：短名 + 图标（清单/靶心），全名留在 title/aria-label。 */}
				{runtime?.state?.planModeActive && (
					<span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={t("app.composerModePlan")} aria-label={t("app.composerModePlan")}>
						<ListChecks className="size-3" aria-hidden="true" />
						{t("app.composerModePlanShort")}
					</span>
				)}
				{runtime?.state?.goal && runtime.state.goal.phase !== "complete" && (
					<span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={t("app.composerModeGoal")} aria-label={t("app.composerModeGoal")}>
						<Target className="size-3" aria-hidden="true" />
						{t("app.composerModeGoalShort")}
					</span>
				)}
			</div>
		);

	return (
		<ContextMenu>
			<ContextMenuTrigger asChild>
				<div
					role="tab"
					data-close-scope="session"
					data-close-id={sessionId}
					aria-selected={active}
					data-session-id={sessionId}
					aria-label={ariaLabel}
					draggable
					onDragStart={props.onDragStart}
					onDragEnd={props.onDragEnd}
					onClick={select}
					onDoubleClick={() => {
						if (preview) props.onPromotePreview?.(sessionId);
					}}
					onAuxClick={(event) => {
						// 中键关闭（固定 Tab 忽略，需先取消固定），与浏览器 Tab 行为一致
						if (event.button === 1 && !pinned) close();
					}}
					onKeyDown={(event) => handleTabActivationKeys(event, { canClose: !pinned, onSelect: select, onClose: close })}
					tabIndex={0}
					className={cn(
						// 与文件 Tab 一样标明字号类型，防 cn 将字号当颜色删掉；仍消费设置 token。
						"session-tab group relative flex h-7 shrink-0 cursor-pointer select-none items-center rounded-md border px-2 text-[length:var(--font-size-tab)] leading-(--line-height-tab) transition-[color,background-color,border-color,box-shadow,transform] duration-base",
						TAB_KEYBOARD_FOCUS_CLASS,
						// 固定 Tab 与普通 Tab 同宽策略（按内容收缩）：固定 Tab 无关闭按钮，
						// hover 不会因按钮出现而跳动，无需 w-20 占位；固定宽度反而让 Pin 图标挤占标题空间。
						// 有 DSH/生图徽标或模式 chip 时放宽上限：基础上限 + 徽标预留 28px
						// （SESSION_TAB_BADGE_EXTRA_WIDTH，旧 132/104 差值）。
						hasLeadingBadges ? "w-fit max-w-(--session-tab-max-w-badged)" : "w-fit max-w-(--session-tab-max-w)",
						dragging && "opacity-50",
						// 选中态：灰色柔和实底（bg-accent = --color-bg-active，与左侧 SessionTree 选中行一致），
						// 背景由下方 span 画在激活 Tab 自身，切换瞬时出现；不做黑色实底/阴影/底部条。
						// 文字用 text-foreground（灰底上直接可读，无需反色）。
						active ? "border-transparent font-medium text-foreground" : "border-transparent text-muted-foreground",
						preview && "italic font-normal text-muted-foreground",
					)}
				>
					{/* 内容包装：relative z-10 抬到灰色背景面板之上（背景面板是 absolute，按层序会在内容下）。 */}
					<span className="relative z-10 flex min-w-0 flex-1 items-center gap-1">
						{badge && (
							// beui AnimatedBadge bare 模式：去掉胶囊边框/背景，仅保留图标滚动/旋转动画；
							// 图标经 [&_svg] 稳定选择器缩到 10px；运行中通过 colorClass 覆盖成黄色旋转。
							<AnimatedBadge status={badge.status} size="sm" bare pulse={false} className={cn("[&_svg]:h-2.5 [&_svg]:w-2.5", badge.colorClass)} aria-hidden="true" />
						)}
						{pinned && <Pin className="size-3 shrink-0 text-muted-foreground/70" aria-hidden="true" />}
						{/* DSH/生图是文字标记，保留自然宽度；固定 size-4 会让文字溢出到右侧操作按钮区域。 */}
						{record?.backend === "acp" ? (
							// 同上：ACP 品牌图标；DSH/生图保留文字标记（自然宽度，固定 size-4 会溢出到右侧按钮区）。
							<AcpBackendMark acpToolId={record?.acpToolId} className="size-3.5 shrink-0" />
						) : (
							(record?.backend === "dsh" || record?.backend === "imagegen") && <SessionBackendBadge backend={record?.backend} className="h-4 shrink-0" />
						)}
						{/* 外部连接渠道（微信/飞书）：tab 上带渠道标志，与侧栏同一套徽标 */}
						{record?.channel && <SessionChannelMark channel={record.channel} className="size-3.5 shrink-0" />}
						{record?.sideTask && <SideTaskMark className="size-3.5 shrink-0" />}
						{/* G12：DSH plan 模式 / danger 权限预设全局可见（数据来自 runtime state，tab 级常显）。
								    文案与图标和输入框底栏 chip 统一：短名（计划/目标）+ 模式图标，全名留在 title/aria-label；
								    Tab 很窄，旧全名「计划模式」会把标题再挤掉两个字。 */}
						{runtime?.state?.planModeActive && (
							<span className="inline-flex shrink-0 items-center gap-1 rounded bg-primary/15 px-1 text-micro font-medium leading-4 text-primary" title={t("app.composerModePlan")} aria-label={t("app.composerModePlan")}>
								<ListChecks className="size-2.5" aria-hidden="true" />
								{t("app.composerModePlanShort")}
							</span>
						)}
						{runtime?.state?.goal && runtime.state.goal.phase !== "complete" && (
							<span
								// 底色与 plan chip 同用 bg-primary/15：不能用 bg-accent/15——激活 tab 的
								// 滑动背景就是实底 bg-accent，accent/15 叠上去完全不可见，chip 会退化成裸文字
								//（浅色主题下尤其明显）。淡蓝底在明暗主题的激活/非激活 tab 上均可读。
								className="inline-flex shrink-0 items-center gap-1 rounded bg-primary/15 px-1 text-micro font-medium leading-4 text-primary"
								title={t("app.composerModeGoal")}
								aria-label={t("app.composerModeGoal")}
							>
								<Target className="size-2.5" aria-hidden="true" />
								{t("app.composerModeGoalShort")}
							</span>
						)}
						<span className={cn("min-w-0 flex-1 truncate", active ? "font-medium" : "font-normal", preview && "italic")}>{title}</span>
						{hasDraft && <span aria-hidden="true" title={t("tabs.hasDraft")} className="size-1.5 shrink-0 rounded-full bg-warning" />}
						{!pinned && (
							<button
								type="button"
								role="tab-close"
								aria-label={`${t("tabs.close")} ${title}`}
								title={t("tabs.close")}
								className={cn(TAB_CLOSE_BUTTON_CLASS, TAB_CLOSE_KEYBOARD_CLASS, active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-70 group-focus-within:opacity-70")}
								onKeyDown={(event) => {
									if (isTabCloseActivationKey(event.key)) event.stopPropagation();
								}}
								onClick={(event) => {
									event.stopPropagation();
									close();
								}}
							>
								<X className="size-3" />
							</button>
						)}
					</span>
					{/* 拖拽插入指示线：2px 主题色竖线，贴在目标 Tab 左/右缘 */}
					{props.indicator && <span aria-hidden="true" className={cn("pointer-events-none absolute top-1 bottom-1 w-0.5 rounded-full bg-primary", props.indicator === "before" ? "-left-0.5" : "-right-0.5")} />}
					{/* 灰色选中背景：只属于激活 Tab 自身，切换时瞬时出现；拖拽插入线（props.indicator）
            是竖线且仅拖拽期存在，二者位置不重叠。旧实现用全栏共享 layoutId 把底色从旧 Tab 滑到新 Tab，
            用户明确不要这个移动动画，已改为普通 span（不做浮起/阴影/底部条）。
            背景色用 inline 变量（var(--color-bg-active)）而非 bg-accent 类：类依赖 Tailwind
            扫描生成，曾出现在部分环境下类未输出导致「激活 Tab 无背景」的回归。inline 变量
            随主题实时切换，与 SessionTree 选中态同色。 */}
					{active && <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-md bg-accent" />}
				</div>
			</ContextMenuTrigger>
			<ContextMenuContent className="min-w-40">
				{/* 运行控制（停止/重启/热重载/磁盘重载）：放在 Tab 级操作之前，右键就能直接操作 */}
				{props.runControl ? (
					<>
						<RunControlContextItems control={props.runControl} />
						<ContextMenuSeparator />
					</>
				) : null}
				{/* 固定/关闭等 Tab 级操作 */}
				<ContextMenuItem onSelect={() => props.onTogglePin(sessionId)}>
					<span className="inline-flex items-center gap-2">
						{pinned ? <PinOff className="size-3.5" aria-hidden="true" /> : <Pin className="size-3.5" aria-hidden="true" />}
						{pinned ? t("tabs.unpin") : t("tabs.pin")}
					</span>
				</ContextMenuItem>
				{record && record.status !== "draft" && (
					<ContextMenuItem onSelect={() => void favorites.toggleSessionFavorite({ kind: "session", text: "", sessionId, sessionTitle: record.title, projectId: record.projectId })}>
						<span className="inline-flex items-center gap-2">
							{sessionFavorited ? <StarOff className="size-3.5" aria-hidden="true" /> : <Star className="size-3.5" aria-hidden="true" />}
							{t(sessionFavorited ? "favorites.unsaveSession" : "favorites.saveSession")}
						</span>
					</ContextMenuItem>
				)}
				{!pinned && (
					<ContextMenuItem onSelect={close}>
						<span className="inline-flex items-center gap-2">
							<X className="size-3.5" aria-hidden="true" />
							{t("tabs.close")}
						</span>
					</ContextMenuItem>
				)}
				<ContextMenuSeparator />
				{/* 批量关闭属于危险操作，采用 destructive 危险变体以红色警示 */}
				<ContextMenuItem variant="destructive" onSelect={() => props.onCloseOthers(sessionId)}>
					<span className="inline-flex items-center gap-2">
						<CircleX className="size-3.5" aria-hidden="true" />
						{t("tabs.closeOthers")}
					</span>
				</ContextMenuItem>
				<ContextMenuItem variant="destructive" onSelect={props.onCloseAll}>
					<span className="inline-flex items-center gap-2">
						<X className="size-3.5" aria-hidden="true" />
						{t("tabs.closeAll")}
					</span>
				</ContextMenuItem>
				{/* 会话操作组：与右上角 ⋯ 菜单「当前会话操作」同一工厂装配，作用目标是被右键的 Tab；
				    能力闸门（草稿/DSH/无文件路径）在装配层算好，这里只按 flags 与回调存在性出项。 */}
				{props.sessionActions && (
					<>
						<ContextMenuSeparator />
						{/* 侧边任务入口与 ⋯ 菜单同源：作用目标是被右键 Tab 的会话（装配层按 sessionId 算好）。 */}
						{props.sessionActions.onCreateSideTask && (
							<ContextMenuItem onSelect={props.sessionActions.onCreateSideTask}>
								<span className="inline-flex items-center gap-2">
									<PanelRight className="size-3.5" aria-hidden="true" />
									{t("menu.createSideTask")}
								</span>
							</ContextMenuItem>
						)}
						{props.sessionActions.onRename && (
							<ContextMenuItem onSelect={props.sessionActions.onRename}>
								<span className="inline-flex items-center gap-2">
									<Pencil className="size-3.5" aria-hidden="true" />
									{t("common.rename")}
								</span>
							</ContextMenuItem>
						)}
						{props.sessionActions.canCopySession && (
							<ContextMenuItem onSelect={props.sessionActions.onCopySession}>
								<span className="inline-flex items-center gap-2">
									<Copy className="size-3.5" aria-hidden="true" />
									{t("menu.copySession")}
								</span>
							</ContextMenuItem>
						)}
						{props.sessionActions.canExportHtml && props.sessionActions.onExportSessionHtml && (
							<ContextMenuItem onSelect={props.sessionActions.onExportSessionHtml}>
								<span className="inline-flex items-center gap-2">
									<FileDown className="size-3.5" aria-hidden="true" />
									{t("menu.exportHtml")}
								</span>
							</ContextMenuItem>
						)}
						{props.sessionActions.onSedimentSkill && (
							<ContextMenuItem onSelect={props.sessionActions.onSedimentSkill}>
								<span className="inline-flex items-center gap-2">
									<Sparkles className="size-3.5" aria-hidden="true" />
									{t("menu.sedimentSkill")}
								</span>
							</ContextMenuItem>
						)}
						{props.sessionActions.hasFilePath && (
							<>
								<ContextMenuItem onSelect={props.sessionActions.onCopySessionFilePath}>
									<span className="inline-flex items-center gap-2">
										<Link2 className="size-3.5" aria-hidden="true" />
										{t("menu.copySessionFilePath")}
									</span>
								</ContextMenuItem>
								{props.sessionActions.onOpenSessionFile && (
									<ContextMenuItem onSelect={props.sessionActions.onOpenSessionFile}>
										<span className="inline-flex items-center gap-2">
											<FileText className="size-3.5" aria-hidden="true" />
											{t("menu.openSessionFile")}
										</span>
									</ContextMenuItem>
								)}
							</>
						)}
					</>
				)}
			</ContextMenuContent>
		</ContextMenu>
	);
}

/**
 * Tab 右键菜单的运行控制组：与 ⋯ 菜单同一套策略结论，只是渲染成 ContextMenuItem。
 * 作用目标是被右键的 Tab（后台 Tab 也能直接停止/重启/热重载）。
 */
function RunControlContextItems(props: { control: SessionRunControlView }) {
	const { control } = props;
	const capabilities = control.capabilities;
	const startOrRestartDisabled = !canRunSessionAction(capabilities, "start") || Boolean(control.isRestarting);
	const abortDisabled = !canRunSessionAction(capabilities, "abort");
	const reloadMode = control.reloadMode ?? "none";
	const reloadEntryDisabled = !canRunSessionAction(capabilities, "reloadResources") || Boolean(control.isReloading);
	const reloadDisabled = !canRunSessionAction(capabilities, "reload") || Boolean(control.isReloading);
	const primaryLabel = control.isRestarting ? t("app.restarting") : capabilities.primaryAction === "start" ? t("tabs.startAgent") : t("app.restart");

	return (
		<>
			<ContextMenuItem disabled={startOrRestartDisabled} style={startOrRestartDisabled ? { opacity: 0.4 } : undefined} onSelect={() => control.onAction(capabilities.primaryAction)}>
				<span className="inline-flex items-center gap-2">
					{capabilities.primaryAction === "start" ? <Play className={cn("size-3.5", control.isRestarting && "animate-pulse")} aria-hidden="true" /> : <RotateCw className={cn("size-3.5", control.isRestarting && "animate-pideck-spin")} aria-hidden="true" />}
					{primaryLabel}
				</span>
			</ContextMenuItem>
			<ContextMenuItem disabled={abortDisabled} style={abortDisabled ? { opacity: 0.4 } : undefined} title={t("tabs.stopAnswerHint")} onSelect={() => control.onAction("abort")}>
				<span className="inline-flex items-center gap-2">
					<CircleStop className="size-3.5" aria-hidden="true" />
					{t("menu.stopAnswer")}
				</span>
			</ContextMenuItem>
			{reloadMode === "resources" ? (
				<ContextMenuItem disabled={reloadEntryDisabled} style={reloadEntryDisabled ? { opacity: 0.4 } : undefined} title={t("menu.reloadResourcesHint")} onSelect={() => control.onAction("reloadResources")}>
					<span className="inline-flex items-center gap-2">
						<RefreshCcw className={cn("size-3.5", control.isReloading && "animate-pideck-spin")} aria-hidden="true" />
						{control.isReloading ? t("app.reloading") : t("menu.reloadResources")}
					</span>
				</ContextMenuItem>
			) : null}
			<ContextMenuItem disabled={reloadDisabled} style={reloadDisabled ? { opacity: 0.4 } : undefined} title={t("menu.reloadMessagesHint")} onSelect={() => control.onAction("reload")}>
				<span className="inline-flex items-center gap-2">
					<ListRestart className={cn("size-3.5", control.isReloading && "animate-pulse")} aria-hidden="true" />
					{control.isReloading ? t("app.reloading") : t("menu.reloadMessages")}
				</span>
			</ContextMenuItem>
			{control.onCloseAgent ? (
				<>
					<ContextMenuSeparator />
					{/* 强制停止：abort 只停当前回合；进程僵死时 abort 可能永远不回包，这里直接杀进程。 */}
					<ContextMenuItem variant="destructive" title={t("menu.closeAgentHint")} onSelect={control.onCloseAgent}>
						<span className="inline-flex items-center gap-2">
							<CircleX className={cn("size-3.5", control.isStopping && "animate-pulse")} aria-hidden="true" />
							{control.isStopping ? t("app.closing") : t("menu.closeAgent")}
						</span>
					</ContextMenuItem>
				</>
			) : null}
		</>
	);
}
