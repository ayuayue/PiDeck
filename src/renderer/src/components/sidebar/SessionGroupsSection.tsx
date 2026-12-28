/**
 * 侧栏「分组」区：会话分组树（分组 → 父会话行 → 可选展开的子会话/子代理），支持：
 * - 拖入：项目列表/最近会话/活动页/其他分组的会话行拖到分组上加入该组（会话 id 引用，不动项目归属）；
 * - 分组内「+」：选择所属项目后新建一个会话并直接加入本组；
 * - 分组标题右侧的悬停「+」：新建分组（色标自动取下一个）。
 *
 * 数据在宿主 session-groups.json，读写统一走 desktopApi.sessionGroups（写入前 list 取最新
 * 快照，见 sessionGroupClient）；订阅与刷新由 useSessionGroups 提供，装配成节点放在 ProjectTree
 * （同一份数据还要用于「项目列表里隐藏已入组会话」），本组件只负责渲染与交互。
 * 点击会话走侧栏同一条打开链路（选中 + 按设置登记 Tab）；右键/「⋯」复用项目树的菜单判定
 * （Agent 菜单 / 草稿菜单 / 会话菜单统一走 openSessionRowMenu）；草稿行与项目草稿行一样
 * 在行尾提供悬停删除按钮（deleteDraft），刚分组新建不想用的 Agent 可直接在组内删掉。
 * 会话行的身份徽标、子项计数胶囊与 SessionChildBranch 子项树与项目树 SessionTree 同源，
 * 子项父子关系来自 buildSessionChildIndex（不依赖项目顶层列表是否含父行），父会话入组后子项随行进组。
 */
import { ChevronRight, Ellipsis, Pin, Plus, Trash2 } from "lucide-react";
import { useAtomValue } from "jotai";
import { useMemo, useState, type DragEvent } from "react";
import type { Project, SessionGroupColor } from "../../../../shared/types";
import { linkedSessionLinkByChildIdAtom } from "../../atoms/linked-session-atoms";
import { sessionRecordsAtom, sessionRuntimeUiByIdAtom } from "../../atoms/session-atoms";
import { getBoundSidebarRuntimeAgent, type SidebarController } from "../../hooks/useSidebarController";
import { useSessionActivityAt } from "../../hooks/sidebar/useSessionActivityClock";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { hasPendingAskForSession } from "../../utils/askUi";
import { showNotice } from "../../utils/notice";
import { SESSION_TAB_DRAG_MIME } from "../../utils/sessionSplitEdge";
import { CollapseMotion } from "../motion/collapse-motion";
import { SessionActivityIndicator } from "../session/SessionActivityIndicator";
import { AcpBackendMark, AcpImportedCopyMark, SessionBackendMark, SessionChannelMark, SessionSourceBadge, SideTaskMark } from "../session/SessionSourceBadge";
import { Button } from "../ui-shadcn/button";
import { PendingAskBadge } from "./PendingAskBadge";
import type { SidebarActions } from "./SidebarContent";
import { SessionGroupCreateDialog } from "./SessionGroupCreateDialog";
import { SessionGroupNewSessionDialog } from "./SessionGroupNewSessionDialog";
import { addSessionToGroup } from "./sessionGroupClient";
import { collectGroupedSessionIds, projectDirectoryLabel, type SessionGroupNode, type SessionGroupScope, shouldHideGroupedSession } from "./sessionGroupsModel";
import { buildSessionChildIndex } from "./sessionChildIndex";
import { ChildGroupToggle, SessionChildBranch, type SessionChildRowContext } from "./SessionChildRows";
import { SessionHoverCard } from "./SessionHoverCard";
import { openSessionRowMenu, shouldShowInlineDraftDelete } from "./sessionRowMenu";
import { SidebarRowTime } from "./SidebarRowTime";
import { SessionRuntimeStatusDot } from "./SidebarStatusDot";
import { TitleScrollText } from "./TitleScrollText";
import { ROW_CONTAINER_CLASS, ROW_MORE_ACTIONS_CLASS, SESSION_ROW_CLASS, SESSION_ROW_SELECTED_CLASS } from "./sidebarRowStyles";

/** 分组身份色（与插件页色点同值；内联样式避免 Tailwind 按名字 purge）。 */
const GROUP_COLOR_HEX: Record<SessionGroupColor, string> = {
	blue: "#3b82f6",
	green: "#16a34a",
	orange: "#ea580c",
	purple: "#7c3aed",
	red: "#dc2626",
	cyan: "#0891b2",
};

const SECTION_COLLAPSED_KEY = "sidebar.sessionGroups.sectionCollapsed";
const GROUP_COLLAPSED_KEY = "sidebar.sessionGroups.groupCollapsed";

function readIdSet(key: string): Set<string> {
	try {
		const raw = localStorage.getItem(key);
		const parsed = raw ? (JSON.parse(raw) as unknown) : [];
		return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === "string")) : new Set();
	} catch {
		return new Set();
	}
}

function writeIdSet(key: string, ids: Set<string>): void {
	try {
		localStorage.setItem(key, JSON.stringify([...ids]));
	} catch {
		/* localStorage 不可用时折叠态退化为内存态，不影响功能。 */
	}
}

/** 分组标题行：低密度，右侧留出悬停「+ 新建会话」按钮的位置。 */
const groupRowClass = "relative flex min-h-7 w-full cursor-pointer select-none items-center gap-1 rounded-lg border border-transparent py-0 pr-7 pl-2 text-left text-caption font-medium text-foreground transition-[background-color,border-color] duration-base hover:border-border-subtle hover:bg-bg-hover";

function isSessionDrag(dataTransfer: DataTransfer | null): boolean {
	if (!dataTransfer) return false;
	return Array.from(dataTransfer.types).includes(SESSION_TAB_DRAG_MIME);
}

export function SessionGroupsSection(props: {
	nodes: readonly SessionGroupNode[];
	projectsById: Readonly<Record<string, Project>>;
	controller: SidebarController;
	actions: SidebarActions;
	currentSessionId?: string;
	currentProjectId?: string;
	scope: SessionGroupScope;
	/** 插件已启用但没有任何分组时，仍渲染标题行（带新建分组「+」入口）。 */
	showEmptyHeader?: boolean;
}) {
	const [sectionCollapsed, setSectionCollapsed] = useState(() => readIdSet(SECTION_COLLAPSED_KEY).has("section"));
	const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => readIdSet(GROUP_COLLAPSED_KEY));
	const [createOpen, setCreateOpen] = useState(false);
	const [newSessionGroupId, setNewSessionGroupId] = useState<string | null>(null);
	const [dropGroupId, setDropGroupId] = useState<string | null>(null);
	const activityAt = useSessionActivityAt();
	const sessionRecords = useAtomValue(sessionRecordsAtom);
	const linkByChildId = useAtomValue(linkedSessionLinkByChildIdAtom);
	const sessionRuntimeUiById = useAtomValue(sessionRuntimeUiByIdAtom);
	const childIndex = useMemo(() => buildSessionChildIndex(Object.values(sessionRecords), linkByChildId), [sessionRecords, linkByChildId]);
	// 子项索引只在本项目内挂靠，因此子项若已入组必属于本栏目 props.nodes；无需再从 ProjectTree 透传全量 groupedSessionIds。
	const groupedSessionIds = useMemo(() => collectGroupedSessionIds(props.nodes), [props.nodes]);
	const isSessionHidden = (sessionId: string) => shouldHideGroupedSession(sessionId, groupedSessionIds, props.controller.search);
	const newSessionNode = newSessionGroupId ? props.nodes.find((node) => node.group.id === newSessionGroupId) : undefined;
	if (props.nodes.length === 0 && !props.showEmptyHeader) return null;

	const toggleGroup = (groupId: string) => {
		setCollapsedGroups((current) => {
			const next = new Set(current);
			if (next.has(groupId)) next.delete(groupId);
			else next.add(groupId);
			writeIdSet(GROUP_COLLAPSED_KEY, next);
			return next;
		});
	};

	const expandGroup = (groupId: string) => {
		setCollapsedGroups((current) => {
			if (!current.has(groupId)) return current;
			const next = new Set(current);
			next.delete(groupId);
			writeIdSet(GROUP_COLLAPSED_KEY, next);
			return next;
		});
	};

	const onGroupDragOver = (event: DragEvent<HTMLDivElement>, groupId: string) => {
		if (!isSessionDrag(event.dataTransfer)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = "move";
		if (dropGroupId !== groupId) setDropGroupId(groupId);
	};

	const sessionRowDragProps = (sessionId: string) => ({
		draggable: true,
		onDragStart: (event: DragEvent<HTMLButtonElement>) => {
			event.dataTransfer.effectAllowed = "move";
			event.dataTransfer.setData(SESSION_TAB_DRAG_MIME, sessionId);
			// 部分浏览器要求有 text/plain 才能跨区域 drop（与 SessionTree 同一兜底）。
			event.dataTransfer.setData("text/plain", sessionId);
			props.actions.sessions.beginDrag?.(sessionId);
		},
		onDragEnd: () => {
			props.actions.sessions.endDrag?.();
		},
	});

	const onGroupDragLeave = (event: DragEvent<HTMLDivElement>, groupId: string) => {
		if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
		setDropGroupId((current) => (current === groupId ? null : current));
	};

	const onGroupDrop = (event: DragEvent<HTMLDivElement>, groupId: string, groupName: string) => {
		if (!isSessionDrag(event.dataTransfer)) return;
		event.preventDefault();
		event.stopPropagation();
		setDropGroupId(null);
		const sessionId = event.dataTransfer.getData(SESSION_TAB_DRAG_MIME) || event.dataTransfer.getData("text/plain");
		if (!sessionId) return;
		expandGroup(groupId);
		const session = sessionRecords[sessionId];
		const project = session ? props.projectsById[session.projectId] : undefined;
		void addSessionToGroup(groupId, sessionId, session, project)
			.then((result) => {
				if (result.changed) showNotice(t("sidebar.sessionGroupSessionAdded", { name: result.groupName ?? groupName }), 2500);
			})
			.catch((error: unknown) => showNotice(t("sidebar.sessionGroupSaveFailed", { error: error instanceof Error ? error.message : String(error) }), 5000, "error"));
	};

	return (
		<section aria-label={t("sidebar.sessionGroups")} className="group/section mb-4">
			<div className="flex items-center justify-between px-1 pb-1">
				<button type="button" className="flex min-w-0 items-center gap-1 text-caption font-medium text-muted-foreground" aria-expanded={!sectionCollapsed} onClick={() => setSectionCollapsed((value) => !value)}>
					<ChevronRight size={12} className={cn("shrink-0 transition-transform duration-base ease-out-quint", !sectionCollapsed && "rotate-90")} aria-hidden="true" />
					<span className="truncate">{t("sidebar.sessionGroups")}</span>
				</button>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="pointer-events-none grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-fast group-hover/section:pointer-events-auto group-hover/section:opacity-100 group-focus-within/section:pointer-events-auto group-focus-within/section:opacity-100 focus-visible:opacity-100"
					aria-label={t("sidebar.newSessionGroup")}
					title={t("sidebar.newSessionGroup")}
					onClick={() => {
						setSectionCollapsed(false);
						setCreateOpen(true);
					}}
				>
					<Plus size={14} aria-hidden="true" />
				</Button>
			</div>
			<CollapseMotion open={!sectionCollapsed} overflowVisibleWhenOpen contentClassName="space-y-1">
				{props.nodes.map(({ group, projectCount, sessions }) => {
					const collapsed = collapsedGroups.has(group.id);
					const dropActive = dropGroupId === group.id;
					return (
						<div
							key={group.id}
							// 负外边距 + 等量内边距把拖拽热区/高亮框扩到侧栏左右留白，拖到分组左侧边缘也能命中。
							className={cn("-mx-3 rounded-lg px-3 transition-colors", dropActive && "bg-bg-hover/70 ring-1 ring-primary/30")}
							onDragOver={(event) => onGroupDragOver(event, group.id)}
							onDragLeave={(event) => onGroupDragLeave(event, group.id)}
							onDrop={(event) => onGroupDrop(event, group.id, group.name)}
						>
							<div className={ROW_CONTAINER_CLASS}>
								<button type="button" className={groupRowClass} aria-expanded={!collapsed} onClick={() => toggleGroup(group.id)}>
									<ChevronRight size={12} className={cn("shrink-0 text-muted-foreground transition-transform duration-base ease-out-quint", !collapsed && "rotate-90")} aria-hidden="true" />
									<span className="size-2 shrink-0 rounded-full" style={{ background: GROUP_COLOR_HEX[group.color] }} aria-hidden="true" />
									<span className="min-w-0 flex-1 truncate">{group.name}</span>
								</button>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									className={ROW_MORE_ACTIONS_CLASS}
									aria-label={t("sidebar.sessionGroupNewSession")}
									title={t("sidebar.sessionGroupNewSession")}
									onClick={(event) => {
										event.stopPropagation();
										expandGroup(group.id);
										setNewSessionGroupId(group.id);
									}}
								>
									<Plus size={14} aria-hidden="true" />
								</Button>
							</div>
							{/* 组内会话行距必须小于组与组的 space-y-1；行本身 min-h-8 撑点击区。 */}
							<CollapseMotion open={!collapsed} overflowVisibleWhenOpen contentClassName="ml-3 space-y-0 border-l border-border-subtle pl-2 transition-colors duration-fast hover:border-border-strong">
								{sessions.length === 0 && <div className="px-2 py-1 text-caption text-muted-foreground/70">{t("sidebar.sessionGroupsEmpty")}</div>}
								{sessions.map((session) => {
									const project = props.projectsById[session.projectId];
									if (!project) return null;
									const projectLabel = projectDirectoryLabel(project, session.projectId);
									const runtimeSnapshot = props.controller.catalog.runtimeBySessionId[session.id];
									const runtimeAgent = getBoundSidebarRuntimeAgent(props.controller.catalog, session.id);
									const showInlineDelete = shouldShowInlineDraftDelete(session, props.controller.catalog);
									const menuOpen =
										(props.controller.menu?.kind === "session" && props.controller.menu.sessionId === session.id) ||
										(props.controller.menu?.kind === "draft" && props.controller.menu.sessionId === session.id) ||
										(runtimeAgent !== undefined && props.controller.menu?.kind === "agent" && props.controller.menu.agentId === runtimeAgent.id);
									const pinned = props.controller.isSessionPinned(session.id);
									const pendingAsk = hasPendingAskForSession(session.id, sessionRuntimeUiById);
									// groupKey 按分组实例隔离：同一会话放进两个分组时，两边的子项展开态互不打架；
									// 锚点 CSS 变量由各行 .session-toggle-row 的 anchor-scope 隔离，不会跨行串位。
									const groupKey = `session-group:${group.id}:${session.id}`;
									const linkedChildren = (childIndex.linkedChildrenByParent.get(session.id) ?? []).filter((record) => !isSessionHidden(record.id));
									const codexSubagents = (childIndex.codexSubagentsByParentId.get(session.id) ?? []).filter((item) => !isSessionHidden(item.id));
									const piSubagents = (childIndex.piSubagentsByParentId.get(session.id) ?? []).filter((item) => !isSessionHidden(item.id));
									const linkedCount = linkedChildren.length;
									const childCount = codexSubagents.length + piSubagents.length;
									const linkedExpanded = props.controller.childGroupExpanded(groupKey, "linked", linkedCount);
									const agentsExpanded = props.controller.childGroupExpanded(groupKey, "agents", childCount);
									const childCtx: SessionChildRowContext = {
										project,
										currentSessionId: props.currentSessionId,
										controller: props.controller,
										actions: props.actions,
										activityAt,
										dragProps: (sessionId) => sessionRowDragProps(sessionId),
										// 子会话/子代理按自身记录归属 projectId 打开与弹菜单（分组可跨项目混放，子会话也可能跨项目关联）。
										openSession: (sessionId, tabMode) => {
											const targetProjectId = sessionRecords[sessionId]?.projectId ?? project.id;
											void props.actions.sessions.open(targetProjectId, sessionId, tabMode);
										},
										openContext: (event, summary, pinnable = true) => openSessionRowMenu(props.controller, event, summary.projectId ?? sessionRecords[summary.id]?.projectId ?? project.id, summary.id, pinnable),
										sessionRuntimeUiById,
										projectNameOf: (projectId) => (projectId ? props.projectsById[projectId]?.name : undefined),
									};
									return (
										<div key={session.id} data-group-session-id={session.id}>
											{/* group/row 只包当前这一行，SessionChildBranch 作兄弟节点：避免 hover 子行同时点亮父行的 ⋯/让位 padding。 */}
											<div className={cn(ROW_CONTAINER_CLASS, childCount + linkedCount > 0 && "session-toggle-row")} onContextMenu={(event) => openSessionRowMenu(props.controller, event, session.projectId, session.id)}>
												<SessionHoverCard session={session} title={session.title} projectName={projectLabel.name} status={runtimeSnapshot?.status} disabled={Boolean(props.controller.menu)}>
													<button
														type="button"
														data-group-session-trigger={session.id}
														className={cn(SESSION_ROW_CLASS, "pl-2", session.id === props.currentSessionId && SESSION_ROW_SELECTED_CLASS)}
														onClick={() => void props.actions.sessions.open(session.projectId, session.id)}
														onDoubleClick={props.actions.sessions.simpleNavigation ? undefined : () => void props.actions.sessions.open(session.projectId, session.id, "permanent")}
														{...sessionRowDragProps(session.id)}
													>
														{props.actions.sessions.simpleNavigation ? <SessionActivityIndicator status={runtimeSnapshot?.status} sessionId={session.id} /> : <SessionRuntimeStatusDot status={runtimeSnapshot?.status} />}
														{pinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
														<div className="conversation-body min-w-0 flex-1 transition-[padding-right] group-hover/row:pr-7 group-focus-within/row:pr-7">
															<div className="conversation-title flex min-w-0 items-center gap-1">
																{/* 后端/来源身份标放标题左侧（与顶部 Tab 和项目树一致）。 */}
																{session.backend === "acp" ? <AcpBackendMark acpToolId={session.acpToolId} /> : (session.backend === "dsh" || session.backend === "imagegen") && <SessionBackendMark backend={session.backend} />}
																{session.source && session.source !== "pi" && <SessionSourceBadge source={session.source} />}
																<TitleScrollText text={session.title || t("common.untitled")} className={cn(runtimeSnapshot ? "font-medium" : "font-normal text-muted-foreground/90")} />
																<AcpImportedCopyMark session={session} />
																{pendingAsk && <PendingAskBadge count={1} />}
																{session.channel && <SessionChannelMark channel={session.channel} />}
																{session.sideTask && <SideTaskMark />}
																{projectCount > 1 && <span className="max-w-24 shrink-0 truncate text-micro text-muted-foreground/70">{projectLabel.name}</span>}
																{/* 子项计数占位：真实按钮锚定在行容器浮层上（父行本身是 button，不能嵌套 button）。 */}
																<ChildGroupToggle kind="linked" slot groupKey={groupKey} count={linkedCount} expanded={linkedExpanded} onToggle={props.controller.toggleChildGroup} />
																<ChildGroupToggle kind="agents" slot groupKey={groupKey} count={childCount} expanded={agentsExpanded} onToggle={props.controller.toggleChildGroup} />
																{/* 时间 hover 时收拢宽度让位给「⋯」：与项目树会话行同一策略（收拢细节见 SidebarRowTime）。 */}
																<SidebarRowTime at={activityAt(session.id, session.updatedAt)} />
															</div>
														</div>
													</button>
												</SessionHoverCard>
												<ChildGroupToggle kind="linked" groupKey={groupKey} count={linkedCount} expanded={linkedExpanded} onToggle={props.controller.toggleChildGroup} />
												<ChildGroupToggle kind="agents" groupKey={groupKey} count={childCount} expanded={agentsExpanded} onToggle={props.controller.toggleChildGroup} />
												{showInlineDelete ? (
													<Button
														type="button"
														variant="ghost"
														size="icon-xs"
														className={cn(ROW_MORE_ACTIONS_CLASS, "hover:bg-danger-soft hover:text-danger dark:hover:bg-danger-soft dark:hover:text-danger", menuOpen && "pointer-events-auto opacity-100")}
														aria-label={t("common.delete")}
														title={t("common.delete")}
														data-group-session-delete={session.id}
														onClick={(event) => {
															event.stopPropagation();
															void props.actions.sessions.deleteDraft(session);
														}}
													>
														<Trash2 size={14} aria-hidden="true" />
													</Button>
												) : (
													<Button
														type="button"
														variant="ghost"
														size="icon-xs"
														className={cn(ROW_MORE_ACTIONS_CLASS, menuOpen && "pointer-events-auto opacity-100")}
														aria-label={t("sidebar.moreActions")}
														title={t("sidebar.moreActions")}
														onClick={(event) => {
															event.stopPropagation();
															openSessionRowMenu(props.controller, event, session.projectId, session.id);
														}}
													>
														<Ellipsis size={14} aria-hidden="true" />
													</Button>
												)}
											</div>
											<SessionChildBranch
												ctx={childCtx}
												childrenByParent={childIndex.linkedChildrenByParent}
												linkByChildId={childIndex.linkByChildId}
												linkedExpanded={linkedExpanded}
												agentsExpanded={agentsExpanded}
												onToggle={props.controller.toggleChildGroup}
												groupKey={groupKey}
												linkedChildren={linkedChildren}
												codexSubagents={codexSubagents}
												piSubagents={piSubagents}
												isSessionHidden={isSessionHidden}
											/>
										</div>
									);
								})}
							</CollapseMotion>
						</div>
					);
				})}
			</CollapseMotion>
			{createOpen ? <SessionGroupCreateDialog scope={props.scope} onClose={() => setCreateOpen(false)} /> : null}
			{newSessionNode ? <SessionGroupNewSessionDialog group={newSessionNode.group} scope={props.scope} projectsById={props.projectsById} activeProjectId={props.currentProjectId} createDraft={props.actions.sessions.createDraft} onClose={() => setNewSessionGroupId(null)} /> : null}
		</section>
	);
}
