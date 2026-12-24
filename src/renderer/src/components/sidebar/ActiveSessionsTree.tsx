import { recentSessionActivityAtom } from "../../atoms/recent-session-atoms";
import { Ellipsis, Inbox, Link2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { projectInventoryByIdAtom, sessionRecordToSummary, sideChatHiddenIdSetAtom } from "../../atoms";
import { computerScopeAtom } from "../../atoms/computer-scope-atom";
import { sessionRuntimeUiByIdAtom } from "../../atoms/session-atoms";
import { linkedSessionParentByChildIdAtom } from "../../atoms/linked-session-atoms";
import { hasPendingAskForSession } from "../../utils/askUi";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import type { SidebarController } from "../../hooks/useSidebarController";
import type { SidebarActions } from "./SidebarContent";
import { Button } from "../ui-shadcn/button";
import { PendingAskBadge } from "./PendingAskBadge";
import { AcpBackendMark, AcpImportedCopyMark, SessionBackendMark, SideTaskMark } from "../session/SessionSourceBadge";
import { SessionHoverCard } from "./SessionHoverCard";
import { TitleScrollText } from "./TitleScrollText";
import { SESSION_TAB_DRAG_MIME } from "../../utils/sessionSplitEdge";
import { formatRelativeTime } from "../../utils/relativeTime";
import { useSessionActivityAt } from "../../hooks/sidebar/useSessionActivityClock";
import { LINKED_NEST_MAX_DEPTH, collectActiveSessionRows, collectRecentActivityRows, nestLinkedSessionRows } from "./activitySessionsModel";
import { projectIdsInComputerScope } from "./computerScope";
import { canCollapseVisible, growVisibleCount, resolveVisibleCount } from "../../../../shared/sidebarPaging";
import { RecentSessionsSection } from "./RecentSessionsSection";
import { SidebarStatusDot } from "./SidebarStatusDot";
import { SESSION_ROW_CLASS, SESSION_ROW_SELECTED_CLASS, ROW_MORE_ACTIONS_CLASS } from "./sidebarRowStyles";
import { RemovalList, RemovalRow } from "../removal/RemovalList";
import { GtdInboxView } from "./GtdInboxView";
import { readGtdMode, writeGtdMode } from "./gtdInboxModel";

/** 活动页行样式：与 SessionTree 会话行同尺寸同圆角，但选中底不需要（活动页行不持久）。 */
const activeRowClass = SESSION_ROW_CLASS;

/** 右侧「更多操作」按钮：与 SessionTree 同一套 absolute 浮层虚化模式，
 *  行 hover 出现，菜单打开期间保持点亮。 */
const rowMoreActionsClass = ROW_MORE_ACTIONS_CLASS;

/**
 * 活动 Agent 会话页：跨项目收集所有已绑定 runtime 的 Agent（live + 终态），按会话更新时间排序。
 * 活动行身份与 SessionTree 的 agent 行一致（状态点 + 标题 + 后端标记 + 相对时间），
 * 点击打开绑定会话（单击 preview / 双击 permanent），右键打开 Agent 菜单，支持拖拽分屏。
 * 这是「runtime 会话」的实时入口：live 状态（starting/idle/running）是进程仍在，
 * error/closed 是运行失败或已停止但 Tab 未关——保留它们才能从活动页直接重启/重载失败会话，
 * 而不是让失败会话在活动页消失、只能去 chats 历史页翻。
 *
 * 布局：上下两个独立滚动区（上半活动行 / 下半「最近会话」）——用户要求最近会话固定
 * 在侧栏面板下半部分。活动行可能很多，若共用一个滚动容器，要一路滚到底才能看到
 * 最近会话；反过来「加载更多」也会把活动行顶出视野。两半各占 1fr、各自滚动。
 */
export function ActiveSessionsTree(props: { controller: SidebarController; actions: SidebarActions; currentSessionId?: string; recentOnly?: boolean }) {
	const { controller } = props;
	// 活动页以会话为粒度，待确认标记直接按本行 sessionId 判定，
	// 避免订阅项目级聚合值导致一个会话的 ask 点亮整页。
	const sessionRuntimeUiById = useAtomValue(sessionRuntimeUiByIdAtom);
	// 相对时间基准：live 计时点（本轮开始/上一轮结束）优先，否则用行的排序时间。
	const activityAt = useSessionActivityAt();
	// 活动行：跨项目收集所有已绑定 runtime 的 Agent（live + 终态）。
	// catalog 只含 runtime 绑定（detached 已被 agentInventoryAtom 排除），
	// 因此不再按 isLiveRuntimeStatus 过滤——否则 error/closed 的失败会话会从活动页消失。
	// 收集与排序规则在 activitySessionsModel（纯函数可单测），catalog 引用稳定时 memo 复用结果。
	const sideChatIdSet = useAtomValue(sideChatHiddenIdSetAtom);
	// 活动页是跨项目的，但不跨电脑：选中某台远程电脑时，别的电脑上正在跑的会话不该混进来。
	const computerScope = useAtomValue(computerScopeAtom);
	const projectsById = useAtomValue(projectInventoryByIdAtom);
	const projectsForScope = useMemo(() => {
		const byId = new Map(controller.catalog.projects.map((project) => [project.id, project]));
		for (const [projectId, project] of Object.entries(projectsById)) byId.set(projectId, project);
		return byId;
	}, [projectsById, controller.catalog.projects]);
	const scopeIds = useCallback((projectIds: readonly string[]) => new Set(projectIdsInComputerScope(projectIds, projectsForScope, computerScope)), [projectsForScope, computerScope]);
	const liveRows = useMemo(() => {
		const rows = collectActiveSessionRows(controller.catalog).filter((row) => !(row.record?.id && sideChatIdSet.has(row.record.id)));
		const allowed = scopeIds(rows.map((row) => row.projectId));
		return rows.filter((row) => allowed.has(row.projectId));
	}, [controller.catalog, sideChatIdSet, scopeIds]);
	// 关联子会话挂到父会话行下面（父会话也在活动区时）；不在同一区的子会话原位不动、只标 ↳。
	const linkedParentByChildId = useAtomValue(linkedSessionParentByChildIdAtom);
	const nestedLiveRows = useMemo(
		() =>
			nestLinkedSessionRows(
				liveRows,
				(row) => row.record?.id,
				(id) => linkedParentByChildId.get(id),
			),
		[liveRows, linkedParentByChildId],
	);
	// 「最近会话」可见条数：首屏 = 步长（settings.sidebarRecentPageSize），默认 10 条；
	// 「加载更多」每次 +步长，「收起」回到首屏大小。step = 0 时首屏就是全部，分页条整体不出现。
	// 行数受控是性能要求——侧栏一次性渲染几百行历史会明显卡顿（用户反馈），所以只是可调而非直接全开。
	const recentPageSize = props.controller.recentPageSize;
	// 覆盖值只记「用户点过加载更多之后」的条数；步长被改小或改成 0（全部）时跟着设置走，不会被旧值钉住。
	const [recentVisibleOverride, setRecentVisibleOverride] = useState<number | undefined>(undefined);
	const recentVisibleCount = resolveVisibleCount(recentVisibleOverride, recentPageSize);
	const recentCanCollapse = canCollapseVisible(recentPageSize, recentVisibleCount);
	/** GTD 分诊视图开关（#546）：localStorage 偏好，默认传统视图，只影响侧栏排序方式。 */
	const [gtdMode, setGtdMode] = useState(readGtdMode);
	const recentActivity = useAtomValue(recentSessionActivityAtom);
	// 两种模式共用同一份「最近会话」收集逻辑：数据源是用户实际启动过的会话访问记录。
	// 差异只在去重——本页渲染活动行时排除其中已出现的会话；简洁模式（recentOnly）不渲染
	// 活动行，传空数组，否则正在运行的会话会在侧栏彻底消失。
	const recentScopeIds = useMemo(() => scopeIds(recentActivity.map((entry) => entry.projectId)), [recentActivity, scopeIds]);
	const recent = useMemo(
		() =>
			collectRecentActivityRows({
				catalog: controller.catalog,
				activity: recentActivity.filter((entry) => !sideChatIdSet.has(entry.sessionId) && recentScopeIds.has(entry.projectId)),
				activeRows: props.recentOnly ? [] : liveRows,
				visibleCount: recentVisibleCount,
			}),
		[controller.catalog, liveRows, recentVisibleCount, recentActivity, props.recentOnly, sideChatIdSet, recentScopeIds],
	);
	// 只预热本页真正要渲染的行所属项目，不再扫描全部历史来填满「最近」（旧实现的后遗症）。
	// 活动行要用各自项目的会话记录补标题，故非 recentOnly 时并上活动行所属项目。
	const prewarmProjectIds = useMemo(() => {
		const wanted = scopeIds(recentActivity.map((entry) => entry.projectId));
		if (!props.recentOnly) for (const row of liveRows) wanted.add(row.projectId);
		return [...wanted].filter((id) => controller.catalog.projects.some((project) => project.id === id));
	}, [recentActivity, liveRows, props.recentOnly, controller.catalog.projects, scopeIds]);
	const ensureCatalogsLoaded = props.actions.sessions.ensureCatalogsLoaded;
	// 每个项目只请求一次：动作引用可能随 App 每次渲染变化，若不记住已请求的项目，
	// 失败/空结果项目会被反复重试，形成扫描请求风暴。重试交给项目刷新入口或重进活动页。
	const requestedProjectIdsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		const pending = prewarmProjectIds.filter((projectId) => !requestedProjectIdsRef.current.has(projectId));
		if (pending.length === 0) return;
		for (const projectId of pending) requestedProjectIdsRef.current.add(projectId);
		ensureCatalogsLoaded(pending);
	}, [ensureCatalogsLoaded, prewarmProjectIds]);

	const hasRecent = recent.rows.length > 0;
	if (props.recentOnly)
		return (
			<div className="recent-sessions-pane flex flex-col">
				<RecentSessionsSection
					controller={controller}
					actions={props.actions}
					currentSessionId={props.currentSessionId}
					rows={recent.rows}
					totalCount={recent.totalCount}
					visibleCount={recentVisibleCount}
					recentPageSize={recentPageSize}
					canCollapse={recentCanCollapse}
					onLoadMore={() => setRecentVisibleOverride(growVisibleCount(recentVisibleCount, recentPageSize, recent.totalCount))}
					onCollapse={() => setRecentVisibleOverride(undefined)}
				/>
			</div>
		);

	// GTD 分诊视图（#546 阶段 2）：同一批活动行按「是否需要人介入」重新分组，
	// 传统视图零改动——不经过这里就没有任何行为差异。
	if (gtdMode) {
		return (
			<GtdInboxView
				controller={controller}
				actions={props.actions}
				currentSessionId={props.currentSessionId}
				rows={nestedLiveRows.map(({ row }) => row)}
				onExit={() => {
					writeGtdMode(false);
					setGtdMode(false);
				}}
			/>
		);
	}
	// 两段都空才是真正的空态；只有活动区空时用一行提示顶替，
	// 不能让 h-full 空态占满高度把下方「最近」挤出视野。
	if (liveRows.length === 0 && !hasRecent) {
		return (
			<div className="active-sessions-empty flex h-full min-h-0 flex-col items-center justify-center gap-2 px-4 py-8 text-center">
				<div className="text-caption text-muted-foreground">{t("app.sidebarActiveEmpty")}</div>
			</div>
		);
	}

	return (
		/* h-full：两半必须在侧栏可视高度内分配，否则下半个滚动区会被内容顶出屏幕。 */
		<div className="active-sessions-pane flex h-full min-h-0 flex-col">
			{/* 上半：活动行。行数多时只滚这里，「最近会话」不会被挤下去。 */}
			{/* scroll-ok: flip —— 行是 RemovalRow，退场走 AnimatePresence 的 FLIP 淡出：行被卸载就没有锚点可淡出。
			    要虚拟化必须先给退场动画设计「离场占位行」，属于独立改动，不是接一个 VirtualStack 就完。 */}
			<div className="active-sessions-list flex min-h-0 flex-1 flex-col gap-0 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]">
				<div className="flex shrink-0 items-center justify-end px-2 pt-1">
					<Button
						variant="ghost"
						size="icon-xs"
						title={t("gtd.switchToInbox")}
						aria-label={t("gtd.switchToInbox")}
						onClick={() => {
							writeGtdMode(true);
							setGtdMode(true);
						}}
					>
						<Inbox size={14} aria-hidden="true" />
					</Button>
				</div>
				{liveRows.length === 0 ? <div className="px-2 py-1 text-caption text-muted-foreground">{t("app.sidebarActiveEmpty")}</div> : null}
				{/* 关闭/删除会话时行淡出 + 下方行滑位（与 SessionTree 同一原语）；活动行按
				    最近活动排序，顺序随消息实时变化不是用户动作，不开顺序敏感测量——
				    否则每次流式刷新都会让整列重新测量。remainingIds 只圈活动行：会话关闭
				    离开活动区也算一次移除，淡出后自然出现在下方「最近会话」。 */}
				<RemovalList remainingIds={nestedLiveRows.map(({ row }) => row.agent.id)}>
					{nestedLiveRows.map(({ row: { agent, projectId, record, sortAt }, depth }) => {
						const sessionId = record?.id;
						const selected = sessionId === props.currentSessionId;
						const summary = record ? sessionRecordToSummary(record) : undefined;
						const displayTitle = summary?.name || agent.title || t("common.untitled");
						const project = controller.catalog.projects.find((p) => p.id === projectId);
						const pendingAsk = hasPendingAskForSession(sessionId, sessionRuntimeUiById);
						const linkedChild = Boolean(sessionId && linkedParentByChildId.has(sessionId));
						// 单击默认 preview；双击显式常驻（与 SessionTree 同一入口语义）。
						const openSession = (tabMode?: "preview" | "permanent") => {
							if (sessionId) void props.actions.sessions.open(projectId, sessionId, tabMode);
						};
						return (
							<RemovalRow
								key={agent.id}
								itemId={agent.id}
								className={cn("group/row relative mt-1 flex min-h-8 items-center", linkedChild && "linked-session-sidebar-row")}
								style={depth > 0 ? { marginLeft: `${Math.min(depth, LINKED_NEST_MAX_DEPTH) * 0.75}rem` } : undefined}
								data-linked-depth={linkedChild ? depth : undefined}
								onContextMenu={(event) => {
									event.preventDefault();
									void controller.openMenu({ kind: "agent", agentId: agent.id, x: event.clientX, y: event.clientY });
								}}
							>
								<SessionHoverCard session={record ?? summary} title={displayTitle} projectName={project?.name} status={agent.status} disabled={Boolean(controller.menu)}>
									<button
										type="button"
										className={cn(activeRowClass, selected && SESSION_ROW_SELECTED_CLASS)}
										onClick={() => openSession()}
										onDoubleClick={props.actions.sessions.simpleNavigation ? undefined : () => openSession("permanent")}
										draggable={Boolean(sessionId)}
										onDragStart={(event) => {
											if (!sessionId) return;
											event.dataTransfer.effectAllowed = "move";
											event.dataTransfer.setData(SESSION_TAB_DRAG_MIME, sessionId);
											event.dataTransfer.setData("text/plain", sessionId);
											props.actions.sessions.beginDrag?.(sessionId);
										}}
										onDragEnd={() => props.actions.sessions.endDrag?.()}
									>
										{linkedChild && <Link2 className="size-3 shrink-0 text-muted-foreground" aria-label={t("linkedSessions.childBadge")} />}
										{/* 终态（closed/detached/未知）不留空色点占位，见 SidebarStatusDot。 */}
										<SidebarStatusDot status={agent.status} />
										<div className="conversation-body min-w-0 flex-1 transition-[padding-right] group-hover/row:pr-7 group-focus-within/row:pr-7">
											<div className="conversation-title flex min-w-0 items-center gap-1">
												{/* 后端身份标放标题左侧（与顶部 Tab 一致，用户反馈原先在标题右侧）。 */}
												{agent.backend === "acp" ? <AcpBackendMark acpToolId={record?.acpToolId} /> : <SessionBackendMark backend={agent.backend} />}
												{/* 选中背景仍保留，聚焦行也允许 hover 查看完整标题 */}
												<TitleScrollText text={displayTitle} className="font-medium" />
												<AcpImportedCopyMark session={record ?? summary} />
												{/* 待确认标记：该会话正在等用户回答 ask，与项目行徽章共用同一组件 */}
												{pendingAsk && <PendingAskBadge count={1} />}
												{record?.sideTask && <SideTaskMark />}
												{/* 相对时间常显：hover 时被右侧「⋯」浮层盖住（与历史会话行同一策略）。
											   基准是计时点（用户输入 / turn 结束），不是每次写入都刷新的文件时间。 */}
												<span className="shrink-0 text-micro tabular-nums text-muted-foreground group-hover/row:hidden">{formatRelativeTime(activityAt(sessionId, sortAt))}</span>
											</div>
										</div>
									</button>
								</SessionHoverCard>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									className={cn(rowMoreActionsClass, controller.menu?.kind === "agent" && controller.menu.agentId === agent.id && "pointer-events-auto opacity-100")}
									aria-label={t("sidebar.moreActions")}
									title={t("sidebar.moreActions")}
									onClick={(event) => {
										event.stopPropagation();
										const rect = event.currentTarget.getBoundingClientRect();
										void controller.openMenu({ kind: "agent", agentId: agent.id, x: rect.right, y: rect.bottom });
									}}
								>
									<Ellipsis size={14} aria-hidden="true" />
								</Button>
							</RemovalRow>
						);
					})}
				</RemovalList>
			</div>
			{/* scroll-ok: bounded —— 最近会话是受控分页（默认 10 条、+10 加载），行数本来有硬上限。 */}
			{/* 下半：最近会话常驻面板下半部分，自带滚动（与上半各自独立）。 */}
			{hasRecent && (
				<div className="recent-sessions-pane flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]">
					<RecentSessionsSection
						controller={controller}
						actions={props.actions}
						currentSessionId={props.currentSessionId}
						rows={recent.rows}
						totalCount={recent.totalCount}
						visibleCount={recentVisibleCount}
						recentPageSize={recentPageSize}
						canCollapse={recentCanCollapse}
						onLoadMore={() => setRecentVisibleOverride(growVisibleCount(recentVisibleCount, recentPageSize, recent.totalCount))}
						onCollapse={() => setRecentVisibleOverride(undefined)}
					/>
				</div>
			)}
		</div>
	);
}
