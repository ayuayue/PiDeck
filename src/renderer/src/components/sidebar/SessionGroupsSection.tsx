/**
 * 侧栏「分组」区：会话分组的两层列表（分组 → 会话），支持：
 * - 拖入：项目列表/最近会话/活动页的会话行拖到分组上加入该组（会话 id 引用，不动项目归属）；
 * - 分组内「+」：选择所属项目后新建一个会话并直接加入本组；
 * - 分组标题右侧的悬停「+」：新建分组（色标自动取下一个）。
 *
 * 数据在宿主 session-groups.json，读写统一走 desktopApi.sessionGroups（写入前 list 取最新
 * 快照，见 sessionGroupClient）；订阅与刷新由 useSessionGroups 提供，装配成节点放在 ProjectTree
 * （同一份数据还要用于「项目列表里隐藏已入组会话」），本组件只负责渲染与交互。
 * 点击会话走侧栏同一条打开链路（选中 + 按设置登记 Tab）；右键复用项目树的会话菜单
 * （Agent 菜单 / 会话菜单同一判定，见 openSessionRowMenu）。
 */
import { ChevronRight, Ellipsis, Plus } from "lucide-react";
import { useAtomValue } from "jotai";
import { useState, type DragEvent } from "react";
import type { Project, SessionGroupColor } from "../../../../shared/types";
import { sessionRecordsAtom } from "../../atoms/session-atoms";
import type { SidebarController } from "../../hooks/useSidebarController";
import { useSessionActivityAt } from "../../hooks/sidebar/useSessionActivityClock";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { showNotice } from "../../utils/notice";
import { SESSION_TAB_DRAG_MIME } from "../../utils/sessionSplitEdge";
import { CollapseMotion } from "../motion/collapse-motion";
import { Button } from "../ui-shadcn/button";
import type { SidebarActions } from "./SidebarContent";
import { SessionGroupCreateDialog } from "./SessionGroupCreateDialog";
import { SessionGroupNewSessionDialog } from "./SessionGroupNewSessionDialog";
import { addSessionToGroup } from "./sessionGroupClient";
import { projectDirectoryLabel, type SessionGroupNode, type SessionGroupScope } from "./sessionGroupsModel";
import { openSessionRowMenu } from "./sessionRowMenu";
import { SidebarRowTime } from "./SidebarRowTime";
import { SessionRuntimeStatusDot } from "./SidebarStatusDot";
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
									const projectLabel = projectDirectoryLabel(props.projectsById[session.projectId], session.projectId);
									const menuOpen = props.controller.menu?.kind === "session" && props.controller.menu.sessionId === session.id;
									return (
										<div key={session.id} className={ROW_CONTAINER_CLASS} onContextMenu={(event) => openSessionRowMenu(props.controller, event, session.projectId, session.id)}>
											<button
												type="button"
												className={cn(SESSION_ROW_CLASS, "pl-2", session.id === props.currentSessionId && SESSION_ROW_SELECTED_CLASS)}
												// 多项目分组才标项目名：单项目组里重复同一个名字只是噪音（tooltip 始终给完整路径）。
												title={projectCount > 1 ? `${session.title}\n${[projectLabel.name, projectLabel.path].filter(Boolean).join(" · ")}` : session.title}
												onClick={() => void props.actions.sessions.open(session.projectId, session.id)}
												onDoubleClick={props.actions.sessions.simpleNavigation ? undefined : () => void props.actions.sessions.open(session.projectId, session.id, "permanent")}
											>
												<div className="conversation-body min-w-0 flex-1 transition-[padding-right] group-hover/row:pr-7 group-focus-within/row:pr-7">
													<div className="conversation-title flex min-w-0 items-center gap-1">
														{/* 运行状态：入组后项目列表的 agent 行会被隐藏，这里是该会话唯一的运行态入口（与项目树同一套色点/脉动）。 */}
														<SessionRuntimeStatusDot status={props.controller.catalog.runtimeBySessionId[session.id]?.status} />
														<span className="min-w-0 flex-1 truncate">{session.title}</span>
														{projectCount > 1 && <span className="max-w-24 shrink-0 truncate text-micro text-muted-foreground/70">{projectLabel.name}</span>}
														{/* 时间 hover 时让位给「⋯」：与项目树会话行同一策略（收拢细节见 SidebarRowTime）。 */}
														<SidebarRowTime at={activityAt(session.id, session.updatedAt)} />
													</div>
												</div>
											</button>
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
