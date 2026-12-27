import { useEffect, useState, type ReactNode } from "react";
import { SidebarRemovalList, SidebarRemovalRow } from "./SidebarRemovalRow";
import { ChevronDown, ChevronUp, Ellipsis, HatGlasses, Image as ImageIcon, Pin, Trash2 } from "lucide-react";
import { useAtomValue } from "jotai";
import type { AgentTab, Project, SessionRecord, SessionSummary } from "../../../../shared/types";
import { collectDisplayedSessionIds, filterAgentsForSidebarDisplay, filterLinkedChildAgents, getProjectAgentSessionDisplay, type ProjectChildItem } from "../../agentListDisplay";
import { compareSessionsForSortMode } from "../../sessionSortModes";
import { sessionRecordToSummary, sideChatHiddenIdSetAtom } from "../../atoms";
import { sessionRuntimeUiByIdAtom } from "../../atoms/session-atoms";
import { linkedSessionLinkByChildIdAtom } from "../../atoms/linked-session-atoms";
import { t } from "../../i18n";
import { hasPendingAskForSession } from "../../utils/askUi";
import { filterSidebarSessions, getBoundSidebarRuntimeAgent, type SidebarController } from "../../hooks/useSidebarController";
import { Button } from "../ui-shadcn/button";
import type { SidebarActions } from "./SidebarContent";
import { PendingAskBadge } from "./PendingAskBadge";
import { SessionRuntimeStatusDot } from "./SidebarStatusDot";
import { AcpBackendMark, AcpImportedCopyMark, SessionBackendMark, SessionChannelMark, SessionSourceBadge, SideTaskMark } from "../session/SessionSourceBadge";
import { SessionActivityIndicator } from "../session/SessionActivityIndicator";
import { SessionHoverCard } from "./SessionHoverCard";
import { SidebarRowTime } from "./SidebarRowTime";
import { TitleScrollText } from "./TitleScrollText";
import { SESSION_ROW_CLASS, SESSION_ROW_SELECTED_CLASS, ROW_MORE_ACTIONS_CLASS, ROW_CONTAINER_CLASS } from "./sidebarRowStyles";
import { groupLinkedChildren, resolveBoundSession } from "./activitySessionsModel";
import { ChildGroupToggle, SessionChildBranch, type SessionChildRowContext } from "./SessionChildRows";
import { shouldHideGroupedSession } from "./sessionGroupsModel";
import { openSessionRowMenu } from "./sessionRowMenu";
import { cn } from "../../lib/utils";
import { SESSION_TAB_DRAG_MIME } from "../../utils/sessionSplitEdge";
import { useSessionActivityAt } from "../../hooks/sidebar/useSessionActivityClock";

/** 行样式基座收敛到 sidebarRowStyles（Wave 3）：本地别名保持引用面不变。 */
const sessionRowClass = SESSION_ROW_CLASS;

const selectedRowClass = SESSION_ROW_SELECTED_CLASS;

/** 行右侧「更多操作（三个点）」按钮：absolute 浮层，不参与布局（不挤压标题文字），
 * 默认隐藏（pointer-events 一并关闭防误触），行 hover / 行内聚焦时显现——
 * 与 WorktreeTree 的 workspace-tree-actions 同一套虚化模式。
 * 按钮浮层会盖住标题：conversation-body 上 group-hover/row:pr-7 在 hover 时压出
 * 28px 留白（一个按钮宽），标题截断让位但保持可见——所有宽度统一让位
 * （淡出到透明会让标题不可读，须点击激活才能看到，已弃用）。 */
const rowMoreActionsClass = ROW_MORE_ACTIONS_CLASS;

// 操作按钮是 absolute 浮层，出现时所有宽度的标题都必须让出一个按钮位，
// 不能只依赖窄侧栏断点，否则中等宽度下 DSH 等尾部标记仍会被按钮覆盖。

/** 菜单打开期间保持点亮：菜单弹出后行 hover 会丢失（鼠标移向菜单），
 * 若不加此态按钮会瞬间熄灭，用户会误以为菜单与按钮无关。 */
function rowMoreMenuActiveClass(menuOpen: boolean) {
	return cn(rowMoreActionsClass, menuOpen && "pointer-events-auto opacity-100");
}

/** 会话/Agent 行容器：内容行占满 + 三个点按钮浮层（button 不能嵌 button，
 * 且浮层不占位——窄侧栏时标题文字不会被按钮挤窄）。
 * mt-1：行间距 2px，参考 dsh-web 会话列表的紧凑行距。 */
const rowContainerClass = ROW_CONTAINER_CLASS;

function matchesSearch(value: string, search: string) {
	return !search || value.toLowerCase().includes(search.toLowerCase());
}

export function SessionTree(props: {
	project: Project;
	sessions: readonly SessionRecord[];
	agents: readonly AgentTab[];
	currentSessionId?: string;
	controller: SidebarController;
	actions: SidebarActions;
	nested?: boolean;
	visibleChildCount?: number;
	onShowMore?: () => void;
	/** 无行可渲染时的空态（仅聊天分组传入）：空列表必须有可见反馈，不能静默 return null。 */
	emptyState?: ReactNode;
	/** 已进入会话分组的会话 id：这些行已在上方分组区出现，项目列表不再重复显示（搜索时不隐藏）。 */
	groupedSessionIds?: ReadonlySet<string>;
}) {
	const filter = props.controller.sourceFilterFor(props.project.id);
	const search = props.controller.search.trim();
	// 待确认 ask 以**会话**为粒度展示：同一项目下可能多个会话各自在等回答，
	// 只挂项目/标题栏徽章会分不清是哪一个会话（用户反馈）。
	const sessionRuntimeUiById = useAtomValue(sessionRuntimeUiByIdAtom);
	// 相对时间的基准：live 计时点（本轮开始/上一轮结束）优先，历史会话回落会话更新时间。
	const activityAt = useSessionActivityAt();
	const sideChatIdSet = useAtomValue(sideChatHiddenIdSetAtom);
	const linkByChildId = useAtomValue(linkedSessionLinkByChildIdAtom);
	// 关联子会话（子对话）：父会话在本项目里时从主列表拿掉、挂到父会话行下面；父会话不在（被删 / 跨项目）就按普通会话显示。
	// 可多层（A > B > C）：孙会话挂在子会话行下面，由 renderLinkedChild 递归。
	const visibleProjectSessions = sideChatIdSet.size > 0 ? props.sessions.filter((session) => !sideChatIdSet.has(session.id)) : props.sessions;
	const { childrenByParent: linkedChildrenByParent, childIds: linkedChildIds } = linkByChildId.size > 0 ? groupLinkedChildren(visibleProjectSessions, (id) => linkByChildId.get(id)) : { childrenByParent: new Map<string, SessionRecord[]>(), childIds: new Set<string>() };
	const allSummaries = visibleProjectSessions.flatMap((session) => {
		const summary = sessionRecordToSummary(session);
		return summary ? [summary] : [];
	});
	const summaries = filterSidebarSessions(allSummaries, filter)
		.filter((session) => !linkedChildIds.has(session.id))
		.filter((session) => matchesSearch(`${session.name ?? ""}${session.preview}${session.filePath}`, search));
	// 已加入分组的会话不在项目列表重复出现（分组区已经在上面展示了它）。
	// 搜索是「按名字找回会话」的入口，命中时两边都给，否则越搜越找不到。
	const groupedHiddenSummaries = summaries.filter((session) => shouldHideGroupedSession(session.id, props.groupedSessionIds, search));
	const visibleSummaries = summaries.filter((session) => !shouldHideGroupedSession(session.id, props.groupedSessionIds, search));
	// 子项自身已入组时归分组顶层行展示，不再挂在未入组父会话下面重复出现；计数与展开列表同步过滤。
	const isGroupedHidden = (sessionId: string) => shouldHideGroupedSession(sessionId, props.groupedSessionIds, search);
	const projectAgents = props.agents
		.filter((agent) => agent.projectId === props.project.id)
		.filter((agent) => !(agent.deckSessionId && sideChatIdSet.has(agent.deckSessionId)))
		// 已入组的会话连运行时 agent 行一起隐藏：历史行已被 shouldHideGroupedSession 收走，
		// agent 行若不跟着收，任务跑起来后项目列表会再冒出一条同名行，看起来像分组没生效。
		// 运行状态改由分组行展示（SessionGroupsSection 的 SessionRuntimeStatusDot）。
		.filter((agent) => !shouldHideGroupedSession(agent.deckSessionId, props.groupedSessionIds, search));
	const displayAgents = filterAgentsForSidebarDisplay({
		// 子会话自己的运行时行也要一起收走（缺 deckSessionId 时按 runtime 绑定兜底），否则顶层会多出一条同名行。
		agents: filterLinkedChildAgents(projectAgents, linkedChildIds, props.controller.catalog.runtimeBySessionId),
		allSessions: allSummaries,
		visibleSessions: visibleSummaries,
		sources: filter,
	});
	const display = getProjectAgentSessionDisplay({
		agents: displayAgents,
		sessions: visibleSummaries,
		visibleChildCount: props.visibleChildCount ?? (props.nested ? Number.MAX_SAFE_INTEGER : props.controller.visibleChildCountFor(props.project.id)),
		pinnedSessionIds: props.controller.pinnedSessionIds,
		sortMode: props.controller.sessionSortMode,
	});
	const displayedSessionIds = collectDisplayedSessionIds(display.visibleChildren, (agent) => {
		const linked = resolveBoundSession(agent, visibleProjectSessions, props.controller.catalog.runtimeBySessionId) ?? (agent.sessionPath ? visibleSummaries.find((session) => session.filePath === agent.sessionPath) : undefined);
		return linked?.id;
	});
	const draftSessions = visibleProjectSessions
		.filter((session) => session.status === "draft")
		.filter((session) => !displayedSessionIds.has(session.id))
		.filter((session) => !linkedChildIds.has(session.id))
		.filter((session) => matchesSearch(session.title, search))
		.filter((session) => filterSidebarSessions([session], filter).length > 0)
		// 草稿不参与分组隐藏：草稿行的删除入口只在项目列表的草稿行/草稿菜单里，
		// 分组行只会弹普通会话菜单（没有「删除草稿」）。
		.sort((left, right) => compareSessionsForSortMode(left, right, props.controller.sessionSortMode));
	const catalogLoading = props.controller.catalog.catalogLoadStateByProject[props.project.id]?.status === "loading";
	const canCollapseChildren = props.controller.hasExpandedChildren(props.project.id);
	/** 完整文案（含数字），用于 aria-label / title 的无障碍与悬停提示。 */
	const showMoreLabel = props.nested ? t("app.worktreeShowMoreSessions", { count: display.hiddenChildCount }) : t("app.projectShowMoreChildren", { count: display.hiddenChildCount });
	/** 按钮内可见文字：非嵌套用无计数的动词文案，条数在 JSX 里紧跟其后内联成「查看更多 (12)」——
	 *  旧版把数字用 ml-auto 推到按钮最右（与上方时间列同列），在 ghost 无边框状态下紧贴「收起」，
	 *  会被读成「收起 12 项」或一个时间戳（#491）。嵌套文案数字在句中（还有 12 个会话…），不拆。 */
	const showMoreText = props.nested ? showMoreLabel : t("common.showMore");
	const collapseLabel = t("app.projectCollapseChildren");
	const hasRows = catalogLoading || draftSessions.length > 0 || display.visibleChildren.length > 0 || display.hiddenChildCount > 0;
	const [retainingExit, setRetainingExit] = useState(hasRows);
	useEffect(() => {
		if (hasRows) setRetainingExit(true);
	}, [hasRows]);
	// 最后一条也必须留到退场结束；空树在调用方未提供空态时仍不占 session-card 的空间。
	// 聊天分组提供 emptyState：展开且为空时显示「还没有聊天记录」，与「分组被折叠」区分开（#387）。
	// 全被分组收走时先给一句提示（不等退场结束）：否则用户看到的是空壳或「还没有聊天记录」，
	// 会以为会话丢了；搜索词非空时不隐藏，所以这里也不必考虑搜索结果。
	const onlyInGroups = groupedHiddenSummaries.length > 0;
	if (!hasRows) {
		if (onlyInGroups)
			return (
				<div className="px-2 py-1 text-caption text-muted-foreground/70" data-testid="sessions-in-groups-only">
					{t("sidebar.sessionsOnlyInGroups")}
				</div>
			);
		if (!retainingExit) return props.emptyState ? <>{props.emptyState}</> : null;
	}

	/** 单击走设置默认模式（App 层读 sessionTabOpenMode）；双击显式常驻。
	 *  不设本地默认值：undefined 透传后由 App 的 sessions.open 用设置值兜底 */
	const openSession = (sessionId: string, tabMode?: "preview" | "permanent") => {
		void props.actions.sessions.open(props.project.id, sessionId, tabMode);
	};

	const sessionDragProps = (sessionId: string) => ({
		draggable: true,
		onDragStart: (event: React.DragEvent) => {
			event.dataTransfer.effectAllowed = "move";
			event.dataTransfer.setData(SESSION_TAB_DRAG_MIME, sessionId);
			// 部分浏览器要求有 text/plain 才能跨区域 drop
			event.dataTransfer.setData("text/plain", sessionId);
			props.actions.sessions.beginDrag?.(sessionId);
		},
		onDragEnd: () => {
			props.actions.sessions.endDrag?.();
		},
	});

	const openContext = (event: React.MouseEvent, session: SessionSummary, pinnable = true) => {
		// 菜单判定收敛到 openSessionRowMenu：分组树的行也用同一入口，避免同一会话在两处弹不同菜单。
		openSessionRowMenu(props.controller, event, props.project.id, session.id, pinnable);
	};
	const openDraftContext = (event: React.MouseEvent, session: SessionRecord) => {
		event.preventDefault();
		const runtimeAgent = getBoundSidebarRuntimeAgent(props.controller.catalog, session.id);
		if (runtimeAgent) {
			// 运行中也给删除：主进程会先停后删，不必先关 Agent。
			void props.controller.openMenu({
				kind: "agent",
				agentId: runtimeAgent.id,
				pinnable: false,
				x: event.clientX,
				y: event.clientY,
			});
			return;
		}
		void props.controller.openMenu({
			kind: "draft",
			projectId: props.project.id,
			sessionId: session.id,
			x: event.clientX,
			y: event.clientY,
		});
	};
	const childCtx: SessionChildRowContext = {
		project: props.project,
		currentSessionId: props.currentSessionId,
		controller: props.controller,
		actions: props.actions,
		activityAt,
		dragProps: sessionDragProps,
		openSession,
		openContext,
		sessionRuntimeUiById,
	};

	// main 语义：项目下直接展示统一列表（drafts + 会话/Agent 按时间混排），不分组标题；
	// Tab 栏同款状态点跟随具体 Agent/历史会话行；没有 runtime 的纯历史记录保持无点。
	const renderChild = (child: ProjectChildItem) => {
		const groupKey = `${props.project.id}:${child.key}`;
		const childCount = child.codexSubagents.length + child.piSubagents.length;
		if (child.type === "agent") {
			const agentSession = resolveBoundSession(child.agent, props.sessions, props.controller.catalog.runtimeBySessionId) ?? (child.agent.sessionPath ? summaries.find((session) => session.filePath === child.agent.sessionPath) : undefined);
			// Catalog owns the display title. AgentTab.title may reflect a transient pi/TUI
			// session_info event, so only use it for an unbound runtime with no record.
			const displayTitle = (agentSession ? ("title" in agentSession ? agentSession.title : agentSession.name || child.agent.title) : child.agent.title) || t("common.untitled");
			// 父行只做汇总：关联子会话 + 子智能体各一个计数，具体内容交给子项分组标题。
			const linkedChildren = agentSession ? linkedChildrenByParent.get(agentSession.id)?.filter((record) => !isGroupedHidden(record.id)) : undefined;
			const linkedCount = linkedChildren?.length ?? 0;
			const linkedExpanded = props.controller.childGroupExpanded(groupKey, "linked", linkedCount);
			const agentsExpanded = props.controller.childGroupExpanded(groupKey, "agents", childCount);
			return (
				<SidebarRemovalRow key={child.key} itemId={agentSession?.id ?? child.agent.id}>
					{/* 运行中 Agent 行：标题常被 truncate（如 "JZSSC40..."），悬浮展示完整标题 */}
					<div
						className={cn(rowContainerClass, childCount + linkedCount > 0 && "session-toggle-row")}
						onContextMenu={(event) => {
							event.preventDefault();
							void props.controller.openMenu({ kind: "agent", agentId: child.agent.id, x: event.clientX, y: event.clientY });
						}}
					>
						<SessionHoverCard session={agentSession} title={displayTitle} projectName={props.project.name} status={child.agent.status} disabled={Boolean(props.controller.menu)}>
							<button
								type="button"
								className={cn(sessionRowClass, agentSession?.id === props.currentSessionId && selectedRowClass)}
								onClick={() => {
									if (agentSession) openSession(agentSession.id);
								}}
								onDoubleClick={
									props.actions.sessions.simpleNavigation
										? undefined
										: () => {
												if (agentSession) openSession(agentSession.id, "permanent");
											}
								}
								{...(agentSession ? sessionDragProps(agentSession.id) : {})}
							>
								{props.actions.sessions.simpleNavigation ? <SessionActivityIndicator status={child.agent.status} sessionId={agentSession?.id} /> : <SessionRuntimeStatusDot status={child.agent.status} />}
								<div className="conversation-body min-w-0 flex-1 transition-[padding-right] group-hover/row:pr-7 group-focus-within/row:pr-7">
									<div className="conversation-title flex min-w-0 items-center gap-1">
										{/* 后端身份标放标题左侧（与顶部 Tab 一致）。 */}
										{child.agent.backend === "acp" ? <AcpBackendMark acpToolId={agentSession?.acpToolId} /> : <SessionBackendMark backend={child.agent.backend} />}
										{/* 运行中 Agent 行：标题常被 truncate（如 "JZSSC40..."），悬浮展示完整标题；
                    选中背景仍保留，聚焦行也允许 hover 查看完整标题。 */}
										<TitleScrollText text={displayTitle} className="font-medium" />
										<AcpImportedCopyMark session={agentSession} />
										{/* 待确认 ask：运行中 Agent 行同样按会话粒度标记，避免多会话同时等待时分不清。 */}
										{hasPendingAskForSession(agentSession?.id, sessionRuntimeUiById) && <PendingAskBadge count={1} />}
										{agentSession?.sideTask && <SideTaskMark />}
										{child.agent.noSession && (
											<span className="anonymous-indicator" title={t("app.anonymousChat")}>
												<HatGlasses size={11} aria-hidden="true" />
											</span>
										)}
										<ChildGroupToggle kind="linked" slot groupKey={groupKey} count={linkedCount} expanded={linkedExpanded} onToggle={props.controller.toggleChildGroup} />
										<ChildGroupToggle kind="agents" slot groupKey={groupKey} count={childCount} expanded={agentsExpanded} onToggle={props.controller.toggleChildGroup} />
									</div>
								</div>
							</button>
						</SessionHoverCard>
						<ChildGroupToggle kind="linked" groupKey={groupKey} count={linkedCount} expanded={linkedExpanded} onToggle={props.controller.toggleChildGroup} />
						<ChildGroupToggle kind="agents" groupKey={groupKey} count={childCount} expanded={agentsExpanded} onToggle={props.controller.toggleChildGroup} />
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							className={rowMoreMenuActiveClass(props.controller.menu?.kind === "agent" && props.controller.menu.agentId === child.agent.id)}
							aria-label={t("sidebar.moreActions")}
							title={t("sidebar.moreActions")}
							onClick={(event) => {
								event.stopPropagation();
								const rect = event.currentTarget.getBoundingClientRect();
								void props.controller.openMenu({ kind: "agent", agentId: child.agent.id, x: rect.right, y: rect.bottom });
							}}
						>
							<Ellipsis size={14} aria-hidden="true" />
						</Button>
					</div>
					<SessionChildBranch
						ctx={childCtx}
						childrenByParent={linkedChildrenByParent}
						linkByChildId={linkByChildId}
						linkedExpanded={linkedExpanded}
						agentsExpanded={agentsExpanded}
						onToggle={props.controller.toggleChildGroup}
						groupKey={groupKey}
						linkedChildren={linkedChildren}
						codexSubagents={child.codexSubagents}
						piSubagents={child.piSubagents}
						isSessionHidden={isGroupedHidden}
					/>
				</SidebarRemovalRow>
			);
		}
		const runtime = getBoundSidebarRuntimeAgent(props.controller.catalog, child.session.id);
		const runtimeSnapshot = props.controller.catalog.runtimeBySessionId[child.session.id];
		const pinned = props.controller.isSessionPinned(child.session.id);
		const linkedChildren = linkedChildrenByParent.get(child.session.id)?.filter((record) => !isGroupedHidden(record.id));
		const linkedCount = linkedChildren?.length ?? 0;
		const linkedExpanded = props.controller.childGroupExpanded(groupKey, "linked", linkedCount);
		const agentsExpanded = props.controller.childGroupExpanded(groupKey, "agents", childCount);
		return (
			<SidebarRemovalRow key={child.session.id} itemId={child.session.id}>
				<div className={cn(rowContainerClass, childCount + linkedCount > 0 && "session-toggle-row")} onContextMenu={(event) => openContext(event, child.session)}>
					<SessionHoverCard session={child.session} title={child.session.name} projectName={props.project.name} status={runtimeSnapshot?.status} disabled={Boolean(props.controller.menu)}>
						<button
							type="button"
							className={cn(
								sessionRowClass,
								// 历史会话不是运行中的 Agent：只给这一类内容增加层级缩进，避免项目标题与历史记录贴在同一列。
								// 历史会话需要比运行中 Agent 更松的点击区域和行间距，避免连续记录挤成一块。
								"session-row history-session-row mx-0 min-h-8 pl-2 pr-2 py-0",
								child.session.id === props.currentSessionId && selectedRowClass,
							)}
							onClick={() => openSession(child.session.id)}
							onDoubleClick={props.actions.sessions.simpleNavigation ? undefined : () => openSession(child.session.id, "permanent")}
							{...sessionDragProps(child.session.id)}
						>
							{props.actions.sessions.simpleNavigation ? <SessionActivityIndicator status={runtimeSnapshot?.status} sessionId={child.session.id} /> : <SessionRuntimeStatusDot status={runtimeSnapshot?.status} />}
							{pinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
							<div className="conversation-body min-w-0 flex-1 transition-[padding-right] group-hover/row:pr-7 group-focus-within/row:pr-7">
								<div className="conversation-title flex min-w-0 items-center gap-1">
									{/* 后端/来源身份标放标题左侧（与顶部 Tab 一致，用户反馈原先在标题右侧）：
                      ACP 用工具品牌图标、DSH/生图用后端标、其余来源用来源徽标。 */}
									{child.session.backend === "acp" ? <AcpBackendMark acpToolId={child.session.acpToolId} /> : (child.session.backend === "dsh" || child.session.backend === "imagegen") && <SessionBackendMark backend={child.session.backend} />}
									{child.session.source && child.session.source !== "pi" && <SessionSourceBadge source={child.session.source} />}
									{/* 历史会话（无运行态）文字降一级，与活跃 Agent/运行中会话形成层级差；
                  标题被截断时 hover 滚动展示全文（TitleScrollText，未溢出则静止）；
                  选中背景仍保留，聚焦行也允许 hover 查看完整标题。 */}
									<TitleScrollText text={child.session.name || t("common.untitled")} className={cn(runtime ? "font-medium" : "font-normal text-muted-foreground/90")} />
									<AcpImportedCopyMark session={child.session} />
									{/* 待确认 ask：挂在会话行本身，用户一眼看出是哪个会话在等回答
                  （项目/标题栏徽章只给汇总数，多会话同时等待时分不清）。
                  与 ActiveSessionsTree、项目行共用 PendingAskBadge，语义与视觉一致。 */}
									{hasPendingAskForSession(child.session.id, sessionRuntimeUiById) && <PendingAskBadge count={1} />}
									{/* 生图角标：imagegen 后端会话的徽标已含生图标识，此处仅对遗留 pi 后端含生图消息的会话补图标 */}
									{child.session.backend !== "imagegen" && child.session.hasImageGen && <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
									{child.session.channel && <SessionChannelMark channel={child.session.channel} />}
									{child.session.sideTask && <SideTaskMark />}
									<ChildGroupToggle kind="linked" slot groupKey={groupKey} count={linkedCount} expanded={linkedExpanded} onToggle={props.controller.toggleChildGroup} />
									<ChildGroupToggle kind="agents" slot groupKey={groupKey} count={childCount} expanded={agentsExpanded} onToggle={props.controller.toggleChildGroup} />
									{/* 相对时间常显：多久前用过一目了然；hover 行时让位给右侧「⋯」按钮。
                  基准是「计时点」而不是文件 mtime（见 hooks/sidebar/useSessionActivityClock）：
                  本轮开始（用户输入）与 turn 结束各算一次，流式期间不会一直被重置成「刚刚」。
                  收拢细节（为何不用 display:none）见 SidebarRowTime。 */}
									<SidebarRowTime at={activityAt(child.session.id, child.session.updatedAt)} />
								</div>
							</div>
						</button>
					</SessionHoverCard>
					<ChildGroupToggle kind="linked" groupKey={groupKey} count={linkedCount} expanded={linkedExpanded} onToggle={props.controller.toggleChildGroup} />
					<ChildGroupToggle kind="agents" groupKey={groupKey} count={childCount} expanded={agentsExpanded} onToggle={props.controller.toggleChildGroup} />
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						className={rowMoreMenuActiveClass(props.controller.menu?.kind === "session" && props.controller.menu.sessionId === child.session.id)}
						aria-label={t("sidebar.moreActions")}
						title={t("sidebar.moreActions")}
						onClick={(event) => {
							event.stopPropagation();
							openContext(event, child.session);
						}}
					>
						<Ellipsis size={14} aria-hidden="true" />
					</Button>
				</div>
				<SessionChildBranch
					ctx={childCtx}
					childrenByParent={linkedChildrenByParent}
					linkByChildId={linkByChildId}
					linkedExpanded={linkedExpanded}
					agentsExpanded={agentsExpanded}
					onToggle={props.controller.toggleChildGroup}
					groupKey={groupKey}
					linkedChildren={linkedChildren}
					codexSubagents={child.codexSubagents}
					piSubagents={child.piSubagents}
					isSessionHidden={isGroupedHidden}
				/>
			</SidebarRemovalRow>
		);
	};

	return (
		<div className={cn(props.nested ? "worktree-children m-0 border-0 bg-transparent p-0" : "session-card", "flex flex-col gap-0")}>
			<SidebarRemovalList
				remainingIds={[...props.sessions.map((session) => session.id), ...projectAgents.map((agent) => agent.id)]}
				onExitComplete={() => {
					if (!hasRows) setRetainingExit(false);
				}}
			>
				{draftSessions.map((session) => {
					const runtime = props.controller.catalog.runtimeBySessionId[session.id];
					return (
						<SidebarRemovalRow key={`draft:${session.id}`} itemId={session.id}>
							<div className={cn("draft-session-row group/draft grid items-center gap-1", "grid-cols-[minmax(0,1fr)_2rem]")} onContextMenu={(event) => openDraftContext(event, session)}>
								<SessionHoverCard session={session} title={session.title} projectName={props.project.name} status={runtime?.status} disabled={Boolean(props.controller.menu)}>
									<button
										type="button"
										className={cn(sessionRowClass, "session-row draft-session-trigger", session.id === props.currentSessionId && selectedRowClass)}
										onClick={() => openSession(session.id)}
										onDoubleClick={props.actions.sessions.simpleNavigation ? undefined : () => openSession(session.id, "permanent")}
										{...sessionDragProps(session.id)}
									>
										<div className="conversation-body min-w-0 flex-1 transition-[padding-right] group-hover/row:pr-7 group-focus-within/row:pr-7">
											<div className="conversation-title flex min-w-0 items-center gap-1">
												{props.actions.sessions.simpleNavigation ? <SessionActivityIndicator status={runtime?.status} sessionId={session.id} /> : <SessionRuntimeStatusDot status={runtime?.status} />}
												{/* 后端身份标放标题左侧（与顶部 Tab 一致）。 */}
												{session.backend === "acp" ? <AcpBackendMark acpToolId={session.acpToolId} /> : <SessionBackendMark backend={session.backend} />}
												{/* 草稿会话：选中背景仍保留，聚焦行也允许 hover 查看完整标题 */}
												<TitleScrollText text={session.title || t("common.untitled")} className="font-medium" />
												{/* 草稿会话同样按会话粒度标记待确认 ask。 */}
												{hasPendingAskForSession(session.id, sessionRuntimeUiById) && <PendingAskBadge count={1} />}
												{/* 侧边任务的草稿期也要认得出来：面板与左栏是同一会话，标记缺失会让人以为建了两条 */}
												{session.sideTask && <SideTaskMark />}
											</div>
										</div>
									</button>
								</SessionHoverCard>
								<Button variant="ghost" size="icon" className="draft-session-delete" aria-label={t("common.delete")} title={t("common.delete")} onClick={() => void props.actions.sessions.deleteDraft(session)}>
									<Trash2 size={14} aria-hidden="true" />
								</Button>
							</div>
						</SidebarRemovalRow>
					);
				})}
				{catalogLoading && (
					<div key="catalog-loading" className="project-session-loading">
						<div className="loader animate-pideck-spin" />
						<span>{t("app.projectSessionsLoading")}</span>
					</div>
				)}
				{display.visibleChildren.map(renderChild)}
			</SidebarRemovalList>

			{(display.hiddenChildCount > 0 || canCollapseChildren) && (
				<div className="flex min-w-0 items-center gap-1">
					{display.hiddenChildCount > 0 && (
						<Button
							variant="ghost"
							size="sm"
							className={`session-more-btn h-auto min-w-0 w-auto flex-1 justify-start px-2 text-micro opacity-80 transition-opacity hover:opacity-100 ${props.nested ? "worktree-sessions-more" : "session-more-row"}`}
							aria-label={showMoreLabel}
							title={showMoreLabel}
							onClick={props.onShowMore ?? (() => props.controller.showMoreChildren(props.project.id))}
						>
							<ChevronDown size={12} aria-hidden="true" />
							<span className="truncate">{showMoreText}</span>
							{/* 条数紧跟动词内联（与活动页「加载更多」同款），不再右对齐到时间列。 */}
							{!props.nested && <span className="shrink-0 tabular-nums">({display.hiddenChildCount})</span>}
						</Button>
					)}
					{canCollapseChildren && (
						/* 只要用户展开过，就和「查看更多」并列保留收起入口；不用等所有子项都加载完。 */
						<Button
							variant="ghost"
							size="sm"
							className={`h-auto shrink-0 w-auto justify-start px-2 text-micro opacity-80 transition-opacity hover:opacity-100 ${props.nested ? "worktree-sessions-more" : "session-more-row"}`}
							aria-label={collapseLabel}
							title={collapseLabel}
							onClick={() => props.controller.collapseChildren(props.project.id)}
						>
							<ChevronUp size={12} aria-hidden="true" />
							<span>{collapseLabel}</span>
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
