import { ChevronRight, ChevronsDownUp, Ellipsis, Filter, Folder, FolderOpen, FolderPlus, MessageSquarePlus, Pin, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useMemo, useState, type DragEvent } from "react";
import { BatchRemoveProjectsDialog } from "./BatchRemoveProjectsDialog";
import { SidebarRemovalList, SidebarRemovalRow } from "./SidebarRemovalRow";
import { CollapseMotion } from "../motion/collapse-motion";
import { useAtomValue } from "jotai";
import type { Project, WorktreeEntry } from "../../../../shared/types";
import type { SidebarController } from "../../hooks/useSidebarController";
import { t } from "../../i18n";
import type { SidebarActions } from "./SidebarContent";
import { isRemoteProject } from "../../../../shared/projectLocation";
import { desktopApi } from "../../desktopApi";
import { collectRegisteredRemoteSessionIds } from "../session/remoteSessionListState";
import { AddProjectMenu } from "./AddProjectMenu";
import { RemoteProjectStatusTag } from "./RemoteProjectStatusTag";
import { RemoteProjectFolderIcon } from "./RemoteProjectFolderIcon";
import { RemoteProjectHostTag } from "./RemoteProjectHostTag";
import { useRemoteHostIdentityIndex } from "./useRemoteHostIdentityIndex";
import { RemoteSessionsSection } from "./RemoteSessionsSection";
import { useRemoteProjectRootStatuses } from "./useRemoteProjectRootStatuses";
import { ActiveSessionsTree } from "./ActiveSessionsTree";
import { SessionGroupsSection } from "./SessionGroupsSection";
import { SessionTree } from "./SessionTree";
import { WorktreeTree } from "./WorktreeTree";
import { SessionActivityIndicator } from "../session/SessionActivityIndicator";
import { sessionDisplayName } from "../../utils/sessionDisplayName";
import { displayProjectDirectoryName, isChatProject } from "../../rendererUtils";
import { sessionRecordsAtom, sessionRuntimeUiByIdAtom } from "../../atoms/session-atoms";
import { projectInventoryByIdAtom } from "../../atoms/project-atoms";
import { useSessionGroups } from "../../hooks/sidebar/useSessionGroups";
import { buildSessionGroupNodes, collectGroupedSessionIds } from "./sessionGroupsModel";
import { countPendingAsksForSessions, findFirstPendingAskSessionId, hasPendingAskForSession } from "../../utils/askUi";
import type { AskRequestEntry } from "../../utils/askUi";
import { PendingAskBadge } from "./PendingAskBadge";
import { Button } from "../ui-shadcn/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import { cn } from "../../lib/utils";
import { SIDEBAR_ICON_ACTION_CLASS } from "./sidebarRowStyles";
import { ProjectSortMenu } from "./ProjectSortMenu";
import { sortSidebarProjects } from "../../projectSortModes";
import { sessionActivityAnchorByIdAtom } from "../../atoms/sessionActivityAtoms";
import { useCachedProjectActivity } from "../../hooks/sidebar/useCachedProjectActivity";
import { showNotice } from "../../utils/notice";
/** 项目行只做容器：hover 浅灰，永不挂选中底。
 * 选中态只给叶子会话（对标 dsh-web：.sessionRow.selected = hover 灰，项目行无 selected）。 */
// 根项目行保留折叠层级，但收窄左右留白，给窄侧栏中的目录名多留出可用宽度。
const treeRowClass = "group conversation relative flex min-h-8 w-full items-center gap-1 rounded-lg border border-transparent px-1 py-0 text-body text-foreground shadow-none transition-[background-color,border-color,box-shadow] duration-base hover:border-border-subtle hover:bg-bg-hover hover:text-foreground";

/** 项目行右侧操作按钮的虚化模式：absolute 浮层，不参与布局（不挤压项目名文字），
 * 默认隐藏（pointer-events 一并关闭防误触），行 hover / 行内聚焦时显现。
 * 按钮浮层会盖住项目名：conversation-body 上 group-hover:pr-* 在 hover 时压出
 * 右侧留白——容器 right-1(4px) + pr-1(4px) + 三个 size-6 按钮(76px) + 8px 余量 = 92px，
 * 取 88px 让文本截断让位但保持可见（筛选 / + / ⋯ 共 3 个按钮常驻浮层）。
 * 与 SessionTree/WorktreeTree 同一策略：所有宽度统一让位，不能只依赖窄侧栏断点
 * （中等宽度下长项目名同样会延伸到按钮下方，表现为 + / ⋯ 叠在项目名文字上）。
 * 2027-01 用户反馈：整行淡出到透明会导致标题不可读，必须点击激活才能看到文字；
 * 压缩+截断只损失尾部文字，不影响辨认。 */
const dimmedActionsClass = "pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-1 opacity-0 transition-opacity duration-fast group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100";

/** 分组标题栏冻结（settings.sidebarStickyGroupHeaders）：列表滚动时标题粘在滚动区顶部
 * （滚动容器是 SidebarContent 的 .conversation-list）。行从标题下方穿过时用 bg-sidebar
 * 遮底 + z-10 抬层，pt-1 给粘住后的顶边留呼吸感；关闭时保持历史行为随列表滚走。 */
const stickyGroupHeaderClass = "sticky top-0 z-10 bg-sidebar pt-1";

function matchesProject(project: Project, search: string, controller: SidebarController) {
	if (!search) return true;
	const query = search.toLowerCase();
	// 搜索项目时把直属 worktree 视为同一工作区树，否则用户搜到 worktree 分支/会话
	// 后根项目会被过滤掉，导致结果实际存在却无法展开查看。
	const relatedProjects = controller.catalog.projects.filter((candidate) => candidate.id === project.id || candidate.worktreeParentId === project.id);
	return relatedProjects.some((related) => {
		if (`${related.name}${related.path}`.toLowerCase().includes(query)) return true;
		if (controller.catalog.agents.some((agent) => agent.projectId === related.id && `${agent.title}${agent.cwd}${agent.sessionId ?? ""}`.toLowerCase().includes(query))) return true;
		return (controller.catalog.sessionsByProject[related.id] ?? []).some((session) => `${sessionDisplayName(session.title, session.forked) ?? session.title}${session.preview}${session.filePath ?? ""}`.toLowerCase().includes(query));
	});
}

/**
 * 统计某个项目（含其直属 worktree）下所有会话中待确认的 Ask 数量。
 *
 * 会话集合只能来自 catalog.sessionsByProject（懒加载，未加载的会话不参与统计），
 * 所以项目行与 Chat 标题栏共用这一处汇总逻辑，避免两处各写一份导致口径漂移。
 */
function collectProjectSessionIds(projectId: string, controller: SidebarController): string[] {
	const relatedProjectIds = [projectId, ...controller.catalog.projects.filter((candidate) => candidate.worktreeParentId === projectId).map((candidate) => candidate.id)];
	return relatedProjectIds.flatMap((pid) => (controller.catalog.sessionsByProject[pid] ?? []).map((session) => session.id));
}

function countProjectPendingAsks(projectId: string, controller: SidebarController, sessionRuntimeUiById: Readonly<Record<string, { requests?: Record<string, AskRequestEntry> }>>): number {
	return countPendingAsksForSessions(collectProjectSessionIds(projectId, controller), sessionRuntimeUiById);
}

export function ProjectTree(props: {
	simple?: boolean;
	controller: SidebarController;
	actions: SidebarActions;
	currentProjectId?: string;
	currentSessionId?: string;
	worktreesByProject: Readonly<Record<string, readonly WorktreeEntry[]>>;
	branchByProject?: Readonly<Record<string, string | null | undefined>>;
	/** Child projects being removed; keyed by project ID（远端工作区必需，dev 的纯 path 版本不适用）。 */
	removingWorktreeProjectIds?: ReadonlySet<string>;
	/** 「聊天」「项目」分组标题栏在列表滚动时冻结（sticky）在滚动区顶部（settings.sidebarStickyGroupHeaders）。 */
	stickyGroupHeaders?: boolean;
}) {
	const sessionRuntimeUiById = useAtomValue(sessionRuntimeUiByIdAtom);
	// 分组数据在这里取一次：分组树要渲染它，「项目列表隐藏已入组会话」也要用同一份节点解析结果。
	// 只用解析后的节点做隐藏（见 collectGroupedSessionIds），未加载项目的会话不会两边都消失。
	const projectsById = useAtomValue(projectInventoryByIdAtom);
	const sessionRecords = useAtomValue(sessionRecordsAtom);
	const sessionGroups = useSessionGroups();
	// 分组按栏目拆两份：聊天栏目只列 Chat 项目的会话，项目栏目只列工作区项目的会话。
	// 活动栏目不挂分组——活动/最近会话本就是跨项目的实时视图，再叠一份分组只是重复。
	// 隐藏判定用两份合并（= 全量会话集）：一个会话只会出现在它所属栏目的分组里。
	const chatSessionGroupNodes = useMemo(() => buildSessionGroupNodes(sessionGroups, sessionRecords, projectsById, "chat"), [sessionGroups, sessionRecords, projectsById]);
	const projectSessionGroupNodes = useMemo(() => buildSessionGroupNodes(sessionGroups, sessionRecords, projectsById, "project"), [sessionGroups, sessionRecords, projectsById]);
	const groupedSessionIds = useMemo(() => collectGroupedSessionIds([...chatSessionGroupNodes, ...projectSessionGroupNodes]), [chatSessionGroupNodes, projectSessionGroupNodes]);
	// 冻结标题只在常规模式生效：simple 壳侧栏背景是 --simple-shell-surface，
	// 遮底用的 bg-sidebar 会在该模式下露出色差，直接不启用。
	const stickyHeader = !props.simple && props.stickyGroupHeaders === true;
	// 批量删除项目记录：低频维护动作，弹窗由本组件本地挂载（清单就是这里的 workspaceProjects）。
	const [batchRemoveOpen, setBatchRemoveOpen] = useState(false);
	// 远端项目的 root 复核状态：项目级只读查询，随清单刷新的整批结果按代次落地（不在这里渲染）。
	// 侧栏只读 atom（RemoteProjectStatusTag），所以查询集中一处、不随行重复发。
	useRemoteProjectRootStatuses(desktopApi, props.controller.catalog.projects);
	// 主机名与连接状态：目录一次只读拉取 + main 推送，行内只读 atom（见 useRemoteHostIdentityIndex）。
	useRemoteHostIdentityIndex(desktopApi, props.controller.catalog.projects);
	const activityAnchors = useAtomValue(sessionActivityAnchorByIdAtom);
	const { projects, sessionsByProject } = props.controller.catalog;
	const cachedActivity = useCachedProjectActivity(projects, props.controller.projectSortMode === "updatedAt", desktopApi.sessions.listCatalog, (error) => showNotice(t("app.projectActivityLoadFailed", { error: error instanceof Error ? error.message : String(error) }), undefined, "error"));
	const sortedProjects = useMemo(() => sortSidebarProjects(projects, sessionsByProject, props.controller.projectSortMode, activityAnchors, cachedActivity), [projects, sessionsByProject, props.controller.projectSortMode, activityAnchors, cachedActivity]);
	const rootProjects = sortedProjects.filter((project) => matchesProject(project, props.controller.search.trim(), props.controller));
	const canDragProjects = props.controller.projectSortMode === "manual" && !props.controller.search.trim();
	// 项目拖拽不再要求静止长按：原生 HTML5 拖拽自带 ~4px 启动阈值，天然区分点按与拖动
	//（2027-03 用户反馈「拖动行为不好用」：旧逻辑要先静止长按 350ms 才变 draggable，
	// 按下即移动会取消 arming，自然拖动手势永远拖不起来）。
	const dragStart = (event: DragEvent<HTMLButtonElement>, projectId: string) => {
		if (!canDragProjects) {
			event.preventDefault();
			return;
		}
		event.dataTransfer.effectAllowed = "move";
		event.dataTransfer.setData("text/plain", projectId);
		props.controller.startProjectDrag(projectId);
	};
	// 落点判定（用户反馈「拖动判定不好用」）：按指针在目标行的上/下半区决定插到目标前/后，
	// 与插入线指示一致；旧实现按新旧索引猜插入点，下拖与上拖感受不一致。
	const dropPositionFor = (event: DragEvent<HTMLElement>): "before" | "after" => {
		const rect = event.currentTarget.getBoundingClientRect();
		return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
	};
	const drop = (event: DragEvent<HTMLButtonElement>, projectId: string, position: "before" | "after") => {
		event.preventDefault();
		const source = event.dataTransfer.getData("text/plain") || props.controller.drag.sourceProjectId;
		props.controller.finishProjectDrag();
		if (!canDragProjects) return;
		if (source && source !== projectId) void props.actions.projects.reorder(source, projectId, position);
	};
	const renderProject = (project: Project) => {
		const menuOpen = props.controller.menu?.kind === "project" && props.controller.menu.projectId === project.id;
		const collapsed = props.controller.isProjectCollapsed(project.id);
		const projectDirectoryName = displayProjectDirectoryName(project);
		const sourceFilter = props.controller.sourceFilterFor(project.id);
		const dragging = props.controller.drag.sourceProjectId === project.id;
		const dragOver = props.controller.drag.overProjectId === project.id;
		const dragPosition = dragOver ? props.controller.drag.overPosition : undefined;
		const rootProjectSessions = props.controller.catalog.sessionsByProject[project.id] ?? [];
		const relatedProjectIds = new Set([project.id, ...props.controller.catalog.projects.filter((candidate) => candidate.worktreeParentId === project.id).map((candidate) => candidate.id)]);
		// 项目级「运行中」判定口径：会话 runtime 为 starting/running（且无待确认 ask）才算，
		// 与子行/Tab 栏状态点语义一致（黄=在跑、蓝=空闲）。旧口径「Agent 进程存活
		// （含 idle）」在会话跑完/停止但进程未退出时仍亮黄点，误导为还在跑（用户反馈）。
		const hasRunningAgent = [...relatedProjectIds].some((projectId) =>
			(props.controller.catalog.sessionsByProject[projectId] ?? []).some((session) => {
				const status = props.controller.catalog.runtimeBySessionId[session.id]?.status;
				return (status === "starting" || status === "running") && !hasPendingAskForSession(session.id, sessionRuntimeUiById);
			}),
		);
		const pendingAskCount = countProjectPendingAsks(project.id, props.controller, sessionRuntimeUiById);
		return (
			<SidebarRemovalRow key={project.id} itemId={project.id} className={cn("project-group mb-3", project.worktreeEnabled && "worktree-enabled")}>
				{/* data-project-row-id：揭示项目行时的定位锚点（SidebarContent.revealProjectRow：搜索选中 / 新建项目后定位）。 */}
				<div
					data-project-row-id={project.id}
					className={cn(
						treeRowClass,
						dragging && "dragging opacity-60",
						dragOver && "drag-over",
						// 插入线指示：落在目标行上/下缘的 2px 高亮线，直观展示松手后项目会插到哪一侧
						dragPosition === "before" && "before:pointer-events-none before:absolute before:inset-x-1 before:-top-px before:h-0.5 before:rounded-full before:bg-primary before:content-['']",
						dragPosition === "after" && "before:pointer-events-none before:absolute before:inset-x-1 before:-bottom-px before:h-0.5 before:rounded-full before:bg-primary before:content-['']",
					)}
					onContextMenu={(event) => {
						event.preventDefault();
						void props.controller.openMenu({ kind: "project", projectId: project.id, x: event.clientX, y: event.clientY });
					}}
				>
					<button
						type="button"
						className={cn("project-fold grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-bg-hover hover:text-foreground", collapsed && "folded")}
						title={collapsed ? t("app.projectExpand") : t("app.projectCollapse")}
						aria-label={collapsed ? t("app.projectExpand") : t("app.projectCollapse")}
						onClick={() => props.controller.toggleProject(project.id)}
					>
						<ChevronRight size={14} className={cn("transition-transform duration-base ease-out-quint", !collapsed && "rotate-90")} />
					</button>
					<button
						type="button"
						className={cn("flex min-w-0 flex-1 select-none items-center gap-1 py-0 pr-1 text-left", canDragProjects && "cursor-grab active:cursor-grabbing")}
						draggable={canDragProjects}
						onDragStart={(event) => dragStart(event, project.id)}
						onDragOver={(event) => {
							if (canDragProjects && props.controller.drag.sourceProjectId && props.controller.drag.sourceProjectId !== project.id) {
								event.preventDefault();
								props.controller.setProjectDropTarget(project.id, dropPositionFor(event));
							}
						}}
						onDragLeave={(event) => {
							// 移入行内子元素也会触发 dragleave：只有真正离开整行才清空指示，避免插入线闪烁
							if (!event.currentTarget.contains(event.relatedTarget as Node | null)) props.controller.setProjectDropTarget(undefined);
						}}
						onDrop={(event) => drop(event, project.id, dropPositionFor(event))}
						onDragEnd={() => {
							props.controller.finishProjectDrag();
						}}
						onClick={() => {
							// 项目主行同时承担选择和手风琴切换，让项目卡片本身保持唯一且明确的导航入口。
							props.controller.toggleProject(project.id);
							props.actions.projects.select(project.id);
						}}
					>
						{isRemoteProject(project) ? (
							<RemoteProjectFolderIcon collapsed={collapsed} />
						) : (
							<span className="grid size-5 shrink-0 place-items-center text-muted-foreground transition-transform duration-fast ease-out-quint group-hover:scale-105" aria-hidden="true">
								{collapsed ? <Folder size={14} /> : <FolderOpen size={14} />}
							</span>
						)}
						<div className={cn("conversation-body min-w-0 flex-1 pr-7 transition-[padding-right] group-hover:pr-[88px] group-focus-within:pr-[88px]", menuOpen && "pr-[88px]")}>
							{/* 筛选 / ⋯ 共 2 个按钮 hover 浮层；「+ 新建会话」拆到下面常显。
                  twMerge 语义见 tests/sidebarNarrowRowActions.test.mjs 契约测试。 */}
							<div className="conversation-title flex min-w-0 items-center">
								{/* 项目名 + 运行态点合成一个截断单元：点紧跟文本而不是被 space-between
                    推到最右——旧布局下点在行尾，鼠标移入时会被右侧浮层按钮盖住。 */}
								<div className="flex min-w-0 flex-1 items-center gap-1">
									<strong className={`min-w-0 truncate font-medium${project.missing ? " text-muted-foreground" : ""}`}>{projectDirectoryName}</strong>
									{/* 置顶标记：与 SessionTree 的 Pin 图标同规格；Chat 恒置顶不重复展示 */}
									{project.kind !== "chat" && project.pinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
									{/* WSL 标记：本地目录与 WSL 发行版目录在侧栏里长得很像，加一个类型标记才能一眼区分。 */}
									{!isRemoteProject(project) && project.environment === "wsl" ? (
										<span title={t("sidebar.projectWslTagHint")} className="shrink-0 rounded border border-border-subtle px-1 text-micro leading-4 text-muted-foreground">
											{t("sidebar.projectWslTag")}
										</span>
									) : null}
									{/* 待确认徽章：当项目下有会话等待用户输入/确认时醒目展示 */}
									<PendingAskBadge count={pendingAskCount} />
									{/* 简洁模式汇总实际计算中状态（含worktree）；空闲进程不转。 */}
									{props.simple ? <SessionActivityIndicator status={hasRunningAgent ? "running" : undefined} /> : collapsed && hasRunningAgent && <span role="img" aria-label={t("app.projectRunningHint")} className="size-1.5 shrink-0 rounded-full bg-warning" title={t("app.projectRunningHint")} />}
								</div>
								{/* 目录已被删除/移动/未挂载：保留记录并标记，用户可右键移除或恢复目录 */}
								{project.missing && (
									<span className="shrink-0 rounded bg-destructive/10 px-1 text-micro font-medium leading-4 text-destructive" title={t("app.projectMissingHint")}>
										{t("app.projectMissing")}
									</span>
								)}
								{/* 远端项目 root 复核需要用户处理时给「需处理」提示：项目级、不影响同主机其他项目 */}
								{isRemoteProject(project) ? <RemoteProjectStatusTag projectId={project.id} /> : null}
								{/* 服务器名 + 主机连接状态点：与「需处理」并列在行尾，不抢项目名的截断空间。 */}
								{isRemoteProject(project) ? <RemoteProjectHostTag hostId={project.locator.hostId} /> : null}
							</div>
							{/* 项目名称只承担导航信息；详细会话状态由下方的 Agent/历史会话行承担。 */}
						</div>
					</button>
					{/* 新建会话「+」常显：它与上方分组栏的「+ 添加项目」同在右缘，只在 hover 出现
                会让用户在选加号时误点到添加项目（打开目录选择框），所以单独拎出常驻。 */}
					<div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center">
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label={t("app.newNormalSession")}
							title={t("app.newNormalSession")}
							onClick={(event) => {
								event.stopPropagation();
								// 新建即揭示：折叠分组里建会话后列表仍收起 = 用户以为「没建上」（#387 同类现场）。
								props.controller.revealProject(project.id);
								void props.actions.sessions.createDraft(project.id);
							}}
						>
							<Plus className="size-3.5" aria-hidden="true" />
						</Button>
					</div>
					<div className={cn(dimmedActionsClass, "right-8 pr-1", menuOpen && "pointer-events-auto opacity-100")}>
						{/* 过滤历史记录入口：hover 常驻（右键菜单同款功能），筛选生效时高亮提示 */}
						<button
							type="button"
							className={cn("grid size-6 place-items-center rounded-md transition-[color,background-color,transform] duration-fast ease-out-quint hover:bg-background/80 active:scale-90", sourceFilter !== null ? "text-primary" : "text-muted-foreground hover:text-foreground")}
							title={t("menu.filterSessions")}
							aria-label={t("menu.filterSessions")}
							onClick={(event) => props.controller.openSourceFilter(project.id, event.clientX, event.clientY)}
						>
							<Filter size={12} />
						</button>
						{/* 三个点：把项目右键菜单变成可见入口，让用户知道项目行还有更多操作 */}
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label={t("sidebar.moreActions")}
							title={t("sidebar.moreActions")}
							onClick={(event) => {
								event.stopPropagation();
								const rect = event.currentTarget.getBoundingClientRect();
								void props.controller.openMenu({ kind: "project", projectId: project.id, x: rect.right, y: rect.bottom });
							}}
						>
							<Ellipsis size={14} aria-hidden="true" />
						</Button>
					</div>
				</div>
				<CollapseMotion open={!collapsed} overflowVisibleWhenOpen contentClassName="relative ml-3 mt-1 mr-1 space-y-1 pl-2 pb-1">
					{/* 展开内容不依赖当前选中项，项目切换只改变高亮，避免两棵会话树同时伸缩造成布局抖动。 */}
					{project.worktreeEnabled ? (
						<WorktreeTree
							project={project}
							controller={props.controller}
							actions={props.actions}
							currentSessionId={props.currentSessionId}
							sessions={rootProjectSessions}
							agents={props.controller.catalog.agents}
							entries={props.worktreesByProject[project.id] ?? []}
							branch={props.branchByProject?.[project.id]}
							removingWorktreeProjectIds={props.removingWorktreeProjectIds}
						/>
					) : isRemoteProject(project) ? (
						<>
							{/* 已导入本地的远端会话仍在 SessionTree 里；下面这块是远端侧的「发现」列表（只读扫描 + 导入）。 */}
							<SessionTree project={project} sessions={rootProjectSessions} groupedSessionIds={groupedSessionIds} agents={props.controller.catalog.agents} currentSessionId={props.currentSessionId} controller={props.controller} actions={props.actions} />
							<RemoteSessionsSection hostId={project.locator.hostId} projectId={project.id} importedRemoteSessionIds={collectRegisteredRemoteSessionIds(rootProjectSessions, project.locator.hostId)} onImported={(result) => props.actions.sessions.importRemoteSession(project.id, result.sessionId)} />
						</>
					) : (
						<SessionTree project={project} sessions={rootProjectSessions} groupedSessionIds={groupedSessionIds} agents={props.controller.catalog.agents} currentSessionId={props.currentSessionId} controller={props.controller} actions={props.actions} />
					)}
				</CollapseMotion>
			</SidebarRemovalRow>
		);
	};

	const chatProjects = rootProjects.filter(isChatProject);
	const workspaceProjects = rootProjects.filter((project) => !isChatProject(project));
	// 任一工作区项目展开即视为“展开态”，供标题栏批量折叠按钮切换文案与 aria-expanded。
	// 基于完整 catalog（非搜索过滤后视图）计算，避免搜索时按钮状态与目录全局状态不一致。
	const anyWorkspaceExpanded = props.controller.catalog.projects.some((project) => !project.worktreeParentId && !isChatProject(project) && !props.controller.isProjectCollapsed(project.id));

	// 聊天/项目分段：chats 只显示内置 Chat 的会话；projects 显示所有工作区项目及其嵌套会话。
	// Tab 已承担「聊天/项目」文案，下面不再重复标题父块；两个区只保留各自必需的操作入口。
	const chatSection = chatProjects.map((project) => {
		const collapsed = props.controller.isProjectCollapsed(project.id);
		const sourceFilter = props.controller.sourceFilterFor(project.id);
		const sessions = props.controller.catalog.sessionsByProject[project.id] ?? [];
		// 空态只在 catalog 已就绪（ready）时给：加载中/尚未加载时展示「还没有聊天记录」会闪错误信息，
		// 这两态仍由 SessionTree 的 loading 行/占位承接（#387）。
		const chatCatalogReady = props.controller.catalog.catalogLoadStateByProject[project.id]?.status === "ready";
		// Chat 无独立的项目行，标题栏就是该项目的唯一身份入口。
		// 折叠态下列表整体收起，标题栏徽章是分组内待确认的唯一可见提示，因此必须挂在这里；
		// 展开态下会话行已各自挂会话级徽章，标题栏不再重复同一枚闪烁徽章（#485：两处同时
		// 闪烁被误读成「渲染重复」的数据 Bug）。
		const chatSessionIds = collectProjectSessionIds(project.id, props.controller);
		// 折叠态点徽章直达第一个等待确认的会话：旧实现是纯静态 Badge，点了没反应，
		// 用户很容易当成「通知卡死 / 按钮失效」（#485）。顺序取会话列表序（更新时间倒序）。
		const pendingAskSessionId = collapsed ? findFirstPendingAskSessionId(chatSessionIds, sessionRuntimeUiById) : undefined;
		const pendingAskCount = pendingAskSessionId ? countPendingAsksForSessions(chatSessionIds, sessionRuntimeUiById) : 0;
		return (
			<section key={project.id} className="mb-4" aria-label={t("app.chatProject")} role="treeitem" aria-expanded={!collapsed}>
				{/* 聊天标题栏：左侧「聊天」标题，右侧 = 「过滤历史记录」+「+ 新建会话」+ 折叠（高频操作外露）
            + 「⋯ 更多操作」（完整项目菜单，新建/定位/会话管理/目录设置）。
            新建与折叠都是最常用入口，直接外露；其余操作收进完整菜单。 */}
				<div
					data-project-row-id={project.id}
					className={cn("flex items-center justify-between px-1 pb-1", stickyHeader && stickyGroupHeaderClass)}
					// 右键与「⋯」同款完整项目菜单：让 Chat 项目行获得与工作区项目一致的操作入口
					onContextMenu={(event) => {
						event.preventDefault();
						void props.controller.openMenu({ kind: "project", projectId: project.id, x: event.clientX, y: event.clientY });
					}}
				>
					<span className="flex min-w-0 items-center gap-1">
						<span className="text-caption font-medium text-muted-foreground">{t("app.sidebarChats")}</span>
						{pendingAskSessionId && (
							<button
								type="button"
								className="cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
								title={t("sidebar.pendingConfirmationHint", { count: String(pendingAskCount) })}
								aria-label={t("sidebar.pendingConfirmationHint", { count: String(pendingAskCount) })}
								onClick={(event) => {
									event.stopPropagation();
									props.controller.revealProject(project.id);
									void props.actions.sessions.open(project.id, pendingAskSessionId);
								}}
							>
								<PendingAskBadge count={pendingAskCount} />
							</button>
						)}
					</span>
					<div className="flex items-center gap-1">
						{/* 过滤历史记录：与工作区项目行 hover 按钮同款功能，聊天区标题栏常驻（用户反馈补齐） */}
						<button
							type="button"
							className={cn("grid size-6 place-items-center rounded-md transition-[color,background-color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-90", sourceFilter !== null ? "text-primary" : "text-muted-foreground hover:text-foreground")}
							title={t("menu.filterSessions")}
							aria-label={t("menu.filterSessions")}
							onClick={(event) => props.controller.openSourceFilter(project.id, event.clientX, event.clientY)}
						>
							<Filter size={14} />
						</button>
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							className={SIDEBAR_ICON_ACTION_CLASS}
							aria-label={t("app.newNormalSession")}
							title={t("app.newNormalSession")}
							onClick={() => {
								// 新建即揭示：折叠态下建会话后列表仍收起 = 用户以为「新会话没记录」（#387）。
								props.controller.revealProject(project.id);
								void props.actions.sessions.createDraft(project.id);
							}}
						>
							<Plus className="size-3.5" aria-hidden="true" />
						</Button>
						{/* Chat 无父项目行，折叠入口必须外露，否则展开后无法从标题栏恢复。 */}
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							className={SIDEBAR_ICON_ACTION_CLASS}
							title={collapsed ? t("app.projectExpand") : t("app.projectCollapse")}
							aria-label={collapsed ? t("app.projectExpand") : t("app.projectCollapse")}
							aria-expanded={!collapsed}
							onClick={() => props.controller.toggleProject(project.id)}
						>
							{/* 箭头必须随折叠态改变方向（#387）：旧实现展开/折叠共用静态图标，用户分不清「列表为空」还是「分组被收起」。 */}
							<ChevronRight size={14} className={cn("transition-transform", !collapsed && "rotate-90")} aria-hidden="true" />
						</Button>
						{/* 三个点：与项目行同款完整菜单，不再单独维护精简版下拉；
                 Chat 项目无意义的操作（重命名/资源管理/工作区/导入/移除）
                 由 ProjectContextMenu 内 kind === 'chat' 分支统一过滤 */}
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							className={SIDEBAR_ICON_ACTION_CLASS}
							aria-label={t("sidebar.moreActions")}
							title={t("sidebar.moreActions")}
							onClick={(event) => {
								event.stopPropagation();
								const rect = event.currentTarget.getBoundingClientRect();
								void props.controller.openMenu({ kind: "project", projectId: project.id, x: rect.right, y: rect.bottom });
							}}
						>
							<Ellipsis size={14} aria-hidden="true" />
						</Button>
					</div>
				</div>
				<CollapseMotion open={!collapsed} overflowVisibleWhenOpen contentClassName="relative ml-3 space-y-1 pl-2">
					<SessionTree
						project={project}
						sessions={sessions}
						groupedSessionIds={groupedSessionIds}
						agents={props.controller.catalog.agents}
						currentSessionId={props.currentSessionId}
						controller={props.controller}
						actions={props.actions}
						// 展开且为空时给明确空态（#387）：什么都不渲染会让用户把「空列表」当成「列表坏了」。
						emptyState={
							chatCatalogReady ? (
								<div className="mx-1 rounded-lg border border-dashed border-border-subtle bg-muted/20 px-3 py-4 text-center" data-testid="chat-empty-sessions">
									<MessageSquarePlus className="mx-auto mb-2 size-5 text-muted-foreground" aria-hidden="true" />
									<p className="text-balance text-caption leading-5 text-muted-foreground">{t("app.chatEmptySessions")}</p>
								</div>
							) : undefined
						}
					/>
				</CollapseMotion>
			</section>
		);
	});

	// 聊天栏目的分组区：只列内置 Chat 项目的会话（项目栏目的分组在 projectsSection 内）。
	const chatGroupsSection = <SessionGroupsSection nodes={chatSessionGroupNodes} projectsById={projectsById} controller={props.controller} actions={props.actions} currentSessionId={props.currentSessionId} />;

	const projectsSection = (
		<section aria-label={t("app.sidebarProjects")} role="tree">
			{/* 会话分组树（只读浏览，数据在宿主 store，写入方是分组插件页）：只列工作区项目的会话；
			   聊天栏目的分组在 chatSection 上方单独渲染。置于普通项目之上 */}
			<SessionGroupsSection nodes={projectSessionGroupNodes} projectsById={projectsById} controller={props.controller} actions={props.actions} currentSessionId={props.currentSessionId} />
			{/* 分组标题栏：左侧「项目」标题，右侧 = 「+ 添加项目」+ 全部折叠/展开（高频操作外露）
            + 「⋯ 更多操作」。目录存在性重扫属于低频维护动作，收进菜单避免挤占窄侧栏。
            开启冻结时给这层纯逻辑包裹加 display:contents：它不生成盒子，里面的标题栏
            就直接成为 section 的子元素，sticky 的包含块从「只有标题栏高度的包裹 div」变成
            「跨越全部内容的 section」。否则包含块在滚动一开始就到头，sticky 永远不生效
            （项目区标题不冻结、聊天区标题正常，就是这个原因）。 */}
			{workspaceProjects.length > 0 && (
				<div className={cn(stickyHeader && "contents")}>
					<div className={cn("flex items-center justify-between px-1 pb-1", stickyHeader && stickyGroupHeaderClass)}>
						<span className="text-caption font-medium text-muted-foreground">{t("app.sidebarProjects")}</span>
						<div className="flex items-center gap-1">
							{/* 添加项目是最常用入口，外露为显式「+」菜单：本地目录行为不变，另加远端（SSH）登记入口。 */}
							<AddProjectMenu onAddLocal={() => void props.actions.projects.add()} />
							{/* 全部折叠/展开：批量收起所有工作区项目，批量展开/折叠入口外露（与聊天折叠同策略） */}
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								className={SIDEBAR_ICON_ACTION_CLASS}
								title={anyWorkspaceExpanded ? t("app.projectCollapseAll") : t("app.projectExpandAll")}
								aria-label={anyWorkspaceExpanded ? t("app.projectCollapseAll") : t("app.projectExpandAll")}
								onClick={() => props.controller.toggleCollapseAllProjects()}
							>
								<ChevronsDownUp size={14} aria-hidden="true" />
							</Button>
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button type="button" variant="ghost" size="icon-xs" className={SIDEBAR_ICON_ACTION_CLASS} aria-label={t("sidebar.moreActions")} title={t("sidebar.moreActions")}>
										<Ellipsis size={14} aria-hidden="true" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" sideOffset={4} className="min-w-36">
									<ProjectSortMenu mode={props.controller.projectSortMode} onChange={props.controller.setProjectSortMode} />
									<DropdownMenuItem onSelect={() => void props.actions.projects.refreshAll()}>
										<RefreshCw className="size-3.5" aria-hidden="true" />
										{t("app.projectRefreshAll")}
									</DropdownMenuItem>
									{/* 批量删除项目记录：低频维护入口，放分割线下方，与刷新分开避免误点。 */}
									<DropdownMenuSeparator />
									<DropdownMenuItem variant="destructive" onSelect={() => setBatchRemoveOpen(true)}>
										<Trash2 className="size-3.5" aria-hidden="true" />
										{t("app.projectsBatchRemove")}
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					</div>
				</div>
			)}
			{/* 手动重排播放位移动画，实时活动排序直接更新位置。 */}
			<SidebarRemovalList orderSensitive={props.controller.projectSortMode === "manual"} remainingIds={props.controller.catalog.projects.map((project) => project.id)}>
				{workspaceProjects.map(renderProject)}
			</SidebarRemovalList>
			{/* 无任何工作区项目（新用户只有内置 Chat）：显式渲染空态引导。
          此前该分组整体不渲染，用户不知道可以添加项目目录，误以为只能聊天（issue #149）。 */}
			{workspaceProjects.length === 0 && (
				<div className="mt-1">
					<div className="flex items-center justify-between px-1 pb-1">
						<span className="text-caption font-medium text-muted-foreground">{t("app.sidebarProjects")}</span>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button type="button" variant="ghost" size="icon-xs" className={SIDEBAR_ICON_ACTION_CLASS} aria-label={t("sidebar.moreActions")} title={t("sidebar.moreActions")}>
									<Ellipsis size={14} aria-hidden="true" />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" sideOffset={4} className="min-w-36">
								<DropdownMenuItem onSelect={() => void props.actions.projects.refreshAll()}>
									<RefreshCw className="size-3.5" aria-hidden="true" />
									{t("app.projectRefreshAll")}
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
					<div className="mx-1 rounded-lg border border-dashed border-border-subtle bg-muted/20 px-3 py-4 text-center">
						<FolderPlus className="mx-auto mb-2 size-5 text-muted-foreground" aria-hidden="true" />
						<div className="text-body font-medium text-foreground">{t("sidebar.emptyProjectsTitle")}</div>
						<p className="mt-1 text-caption text-muted-foreground">{t("sidebar.emptyProjectsDesc")}</p>
						<AddProjectMenu onAddLocal={() => void props.actions.projects.add()} labeled />
					</div>
				</div>
			)}
			{batchRemoveOpen ? <BatchRemoveProjectsDialog projects={workspaceProjects} onRemove={props.actions.projects.removeMany} onClose={() => setBatchRemoveOpen(false)} /> : null}
		</section>
	);

	if (props.simple)
		return (
			<>
				{projectsSection}
				{/* 简洁壳侧栏不分区切换：项目区的分组挂在项目上方，聊天分组挂在 Chat 区上方，各自只列本范围会话。 */}
				{chatGroupsSection}
				{chatSection}
				<ActiveSessionsTree controller={props.controller} actions={props.actions} currentSessionId={props.currentSessionId} recentOnly />
			</>
		);
	return (
		<>
			{props.controller.navTab === "active" ? (
				<ActiveSessionsTree controller={props.controller} actions={props.actions} currentSessionId={props.currentSessionId} />
			) : props.controller.navTab === "chats" ? (
				<>
					{chatGroupsSection}
					{chatSection}
				</>
			) : (
				projectsSection
			)}
		</>
	);
}
