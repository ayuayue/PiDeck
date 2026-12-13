import { ChevronDown, ChevronUp, Ellipsis, Link2 } from "lucide-react";
import { useAtomValue } from "jotai";
import { sessionRecordToSummary } from "../../atoms/session-selectors";
import { sessionRuntimeUiByIdAtom } from "../../atoms/session-atoms";
import { linkedSessionParentByChildIdAtom } from "../../atoms/linked-session-atoms";
import { hasPendingAskForSession } from "../../utils/askUi";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import type { SidebarController } from "../../hooks/useSidebarController";
import type { SidebarActions } from "./SidebarContent";
import { Button } from "../ui-shadcn/button";
import { RemovalList, RemovalRow } from "../removal/RemovalList";
import { PendingAskBadge } from "./PendingAskBadge";
import { AcpBackendMark, AcpImportedCopyMark, SessionBackendMark, SessionChannelMark, SessionSourceBadge, SideTaskMark } from "../session/SessionSourceBadge";
import { SessionActivityIndicator } from "../session/SessionActivityIndicator";
import { SidebarStatusDot } from "./SidebarStatusDot";
import { SessionHoverCard } from "./SessionHoverCard";
import { TitleScrollText } from "./TitleScrollText";
import { SESSION_ROW_CLASS, SESSION_ROW_SELECTED_CLASS, ROW_MORE_ACTIONS_CLASS } from "./sidebarRowStyles";
import { SESSION_TAB_DRAG_MIME } from "../../utils/sessionSplitEdge";
import { formatRelativeTime } from "../../utils/relativeTime";
import { useSessionActivityAt } from "../../hooks/sidebar/useSessionActivityClock";
import { LINKED_NEST_MAX_DEPTH, nestLinkedSessionRows } from "./activitySessionsModel";
import type { RecentSessionRow } from "./activitySessionsModel";

/**
 * 活动页下半部分：「最近会话」区。
 *
 * 为什么需要它：上半部分的活动行只覆盖 runtime 绑定的 Agent，应用重启后（或 Agent
 * 结束/会话关闭后）活动区会变空，用户刚才用过的会话就找不到入口了。这里取用户实际
 * 启动过的会话（recent-session-atoms 的访问记录）补位，默认只放 10 条，再手动
 * 「加载更多」——一次性渲染几百行历史会让侧栏卡顿（用户明确要求注意性能）。
 *
 * 行观感与 chats 分段的历史会话行（`SessionTree` 的 history-session-row）严格一致：
 * 同一段列表里两种样式会让用户以为「最近」是另一类数据。
 */

/** 行样式基座来自 sidebarRowStyles（Wave 3 收敛，与 SessionTree 同源）；本地别名保持引用面不变。 */
const recentRowClass = SESSION_ROW_CLASS;

const selectedRowClass = SESSION_ROW_SELECTED_CLASS;

const rowMoreActionsClass = ROW_MORE_ACTIONS_CLASS;

/**
 * 分页行基座：与项目页「查看更多 / 收起」（SessionTree 的 session-more-btn 组合）
 * 逐字一致，保证两处同一个功能的行高、内边距、字号完全相同（`tests/sidebarActivityRecent.test.mjs`
 * 有逐字一致性断言：改这里必须同步 SessionTree）。
 * 另带 `session-more-row`：legacy 层负责 margin/字色/背景，utility 负责高度与布局。
 */
const moreRowClass = "session-more-btn session-more-row h-auto min-w-0 w-auto flex-1 justify-start px-2 text-micro opacity-80 transition-opacity hover:opacity-100";

/** 与项目页同款的「收起」按钮：`shrink-0`（不参与 1fr 分配，与左侧按钮并排）。 */
const collapseRowClass = "session-more-row h-auto shrink-0 w-auto justify-start px-2 text-micro opacity-80 transition-opacity hover:opacity-100";

/**
 * 最近会话区：分界线 + 段落标题（总数贴近标题、右上只给展示进度）+ 行 + 手动「加载更多」/「收起」。
 *
 * 全量条数与可见条数由外部传入：段落只负责渲染，条数状态归活动页 owner（ActiveSessionsTree），
 * 避免同一份「显示多少条」在两处各存一份。
 */
export function RecentSessionsSection(props: {
	controller: SidebarController;
	actions: SidebarActions;
	currentSessionId?: string;
	rows: readonly RecentSessionRow[];
	totalCount: number;
	visibleCount: number;
	/** 当前「加载更多」步长（settings.sidebarRecentPageSize），「收起」提示里的条数用它。 */
	recentPageSize: number;
	/** 是否给「收起」入口：由 owner 按步长判定（步长 0 = 全展开时收起无意义）。 */
	canCollapse: boolean;
	onLoadMore: () => void;
	onCollapse: () => void;
}) {
	// 待确认标记按本行 sessionId 判定（与活动行同一策略，不订阅项目级聚合值）。
	const sessionRuntimeUiById = useAtomValue(sessionRuntimeUiByIdAtom);
	// 关联子会话挂到父会话行下面（父会话也在本区时）；不在本区的子会话原位不动、只标 ↳。
	const linkedParentByChildId = useAtomValue(linkedSessionParentByChildIdAtom);
	// 没有历史会话时整段消失：标题与分界线一起收起，活动页保持现状（不为空列表留一条悬空分界线）。
	if (props.rows.length === 0) return null;
	// 剩余未展示条数：按钮标题用「再加载 N 个会话」，条数内联在动词后用括号展示。
	const shownCount = Math.min(props.visibleCount, props.totalCount);
	const remainingCount = Math.max(0, props.totalCount - props.visibleCount);
	const allShown = shownCount >= props.totalCount;
	// 收起：只有展开过（超过首屏条数）才出现，与项目页「查看更多 / 收起」并列的语义一致。
	const canCollapse = props.canCollapse;
	const projectNamesById = new Map(props.controller.catalog.projects.map((project) => [project.id, project.name]));
	const nestedRows = nestLinkedSessionRows(
		props.rows,
		(row) => row.session.id,
		(id) => linkedParentByChildId.get(id),
	);
	return (
		<section aria-label={t("app.sidebarRecentSessions")} className="mt-1 flex flex-col gap-0">
			{/* 分界线：上方活动行、下方最近会话，用户要求两段之间有明确界限。
			    sticky：下半区自己滚时标题不离场（粘在半个面板顶部），底部给半透明底避免行从字下穿过。 */}
			<div className="sticky top-0 z-10 flex items-center gap-2 border-t border-border/40 bg-sidebar px-1 pt-1 pb-0.5">
				{/* 加粗：与项目页分组标题（ProjectTree 的「项目 / 聊天」）同一档，一眼看出这是分段而不是一行会话。 */}
				<span className="flex min-w-0 items-center gap-1.5 text-caption font-semibold text-muted-foreground">
					<span className="truncate">{t("app.sidebarRecentSessions")}</span>
					{/* 总数贴标题并带量词，不再放右上角与时间列同列：旧版裸 `3/15` 与「3月15日」的
					    时间戳同字号、同灰色、同一条竖线，被读成日期归档（#491）。 */}
					<span className="shrink-0 text-micro font-normal tabular-nums">{t("app.sidebarRecentTotal", { count: props.totalCount })}</span>
				</span>
				{/* 右上只留「展示进度」的自然语言：位置仍与时间列同列，但不是数字，不会被当成时间戳。 */}
				<span className="ml-auto min-w-0 truncate text-micro text-muted-foreground/80">{allShown ? t("app.sidebarRecentShownAll") : t("app.sidebarRecentShownPartial", { shown: shownCount })}</span>
			</div>
			{/* 删除会话/收起分页时行淡出 + 下方行滑位（与 SessionTree 同一原语）；「最近」按
			    访问时间排序，顺序变化不是用户动作，不开 orderSensitive。收起分页一次移除多行
			    也是用户动作，批量淡出 + 滑位正是想要的反馈。 */}
			<RemovalList remainingIds={nestedRows.map(({ row }) => row.session.id)}>
				{nestedRows.map(({ row, depth }) => (
					<RemovalRow key={row.session.id} itemId={row.session.id}>
						<RecentSessionRowItem row={row} depth={depth} linkedChild={linkedParentByChildId.has(row.session.id)} projectName={projectNamesById.get(row.projectId)} controller={props.controller} actions={props.actions} currentSessionId={props.currentSessionId} sessionRuntimeUiById={sessionRuntimeUiById} />
					</RemovalRow>
				))}
			</RemovalList>
			{/* 分页条：常驻在本区下缘（不跟随列表滚到底，用户要求「挂在下侧」）。
			    sticky bottom-0：仍在内容流里（保留自身行位，最后一行不会被盖住），
			    内容高过本区时自动粘在下缘。观感与项目页「查看更多 / 收起」完全一致——
			    不加卡片框/描边/阴影，只垫一层侧栏底色避免行文字从按钮下方穿过。 */}
			{(remainingCount > 0 || canCollapse) && (
				<div className="sticky bottom-0 z-20 flex min-w-0 items-center gap-1 bg-sidebar">
					{remainingCount > 0 && (
						<Button type="button" variant="ghost" size="sm" className={moreRowClass} aria-label={t("app.sidebarRecentLoadMore")} title={t("app.sidebarRecentLoadMoreHint", { count: remainingCount })} onClick={props.onLoadMore}>
							<ChevronDown size={12} aria-hidden="true" />
							<span className="truncate">{t("app.sidebarRecentLoadMore")}</span>
							{/* 条数内联在动词后（「加载更多 (5)」）：旧版用 ml-auto 推到按钮最右，在 ghost
							    无边框状态下紧贴「收起」被读成「收起 5 项」，也容易被当成时间戳（#491）。 */}
							<span className="shrink-0 tabular-nums">({remainingCount})</span>
						</Button>
					)}
					{canCollapse && (
						<Button type="button" variant="ghost" size="sm" className={collapseRowClass} aria-label={t("app.sidebarRecentCollapse")} title={t("app.sidebarRecentCollapseHint", { count: props.recentPageSize })} onClick={props.onCollapse}>
							<ChevronUp size={12} aria-hidden="true" />
							<span>{t("app.sidebarRecentCollapse")}</span>
						</Button>
					)}
				</div>
			)}
		</section>
	);
}

/** 单条最近会话行：点击打开（preview/permanent）、右键会话菜单、可拖拽分屏。 */
function RecentSessionRowItem(props: { row: RecentSessionRow; depth: number; linkedChild: boolean; projectName?: string; controller: SidebarController; actions: SidebarActions; currentSessionId?: string; sessionRuntimeUiById: Parameters<typeof hasPendingAskForSession>[1] }) {
	const { row, controller } = props;
	// 相对时间基准：live 计时点（本轮开始/上一轮结束）优先，否则回落最近访问时间。
	const activityAt = useSessionActivityAt();
	// 模型已按「可显示」判据过滤，这里只做类型收窄：无摘要身份的记录渲染出来会是空标题行。
	const summary = sessionRecordToSummary(row.session);
	const sessionId = row.session.id;
	const runtime = controller.catalog.runtimeBySessionId[sessionId];
	if (!summary && !runtime) return null;
	const pendingAsk = hasPendingAskForSession(sessionId, props.sessionRuntimeUiById);
	const selected = sessionId === props.currentSessionId;
	const displayTitle = summary?.name || row.session.title || t("common.untitled");
	// 单击默认 preview、双击显式常驻：与活动行/历史行同一入口语义。
	const openSession = (tabMode?: "preview" | "permanent") => {
		void props.actions.sessions.open(row.projectId, sessionId, tabMode);
	};
	const openMenu = (x: number, y: number) => {
		void controller.openMenu(runtime?.agentId ? { kind: "agent", agentId: runtime.agentId, x, y } : { kind: "session", projectId: row.projectId, sessionId, pinnable: true, x, y });
	};
	return (
		<div
			className={cn("group/row relative mt-0.5 flex min-h-8 items-center", props.linkedChild && "linked-session-sidebar-row")}
			style={props.depth > 0 ? { marginLeft: `${Math.min(props.depth, LINKED_NEST_MAX_DEPTH) * 0.75}rem` } : undefined}
			data-linked-depth={props.linkedChild ? props.depth : undefined}
			onContextMenu={(event) => {
				event.preventDefault();
				openMenu(event.clientX, event.clientY);
			}}
		>
			<SessionHoverCard session={row.session} title={displayTitle} projectName={props.projectName} status={runtime?.status} disabled={Boolean(controller.menu)}>
				<button
					type="button"
					className={cn(recentRowClass, "session-row history-session-row mx-0 min-h-8 pl-2 pr-2 py-0", selected && selectedRowClass)}
					onClick={() => openSession()}
					onDoubleClick={props.actions.sessions.simpleNavigation ? undefined : () => openSession("permanent")}
					draggable
					onDragStart={(event) => {
						event.dataTransfer.effectAllowed = "move";
						event.dataTransfer.setData(SESSION_TAB_DRAG_MIME, sessionId);
						// 部分浏览器要求有 text/plain 才能跨区域 drop
						event.dataTransfer.setData("text/plain", sessionId);
						props.actions.sessions.beginDrag?.(sessionId);
					}}
					onDragEnd={() => props.actions.sessions.endDrag?.()}
				>
					<div className="conversation-body min-w-0 flex-1 transition-[padding-right] group-hover/row:pr-7 group-focus-within/row:pr-7">
						<div className="conversation-title flex min-w-0 items-center gap-1.5">
							{/* 关闭/解绑后 runtime 仍在位（closed/detached）：不能只判 runtime，否则空色点 + gap-1.5
							    会在标题左侧留下一截空白（#390「状态小点占位没释放」）。无状态时整格不渲染。 */}
							{props.linkedChild && <Link2 className="size-3 shrink-0 text-muted-foreground" aria-label={t("linkedSessions.childBadge")} />}
							{props.actions.sessions.simpleNavigation ? <SessionActivityIndicator status={runtime?.status} sessionId={sessionId} /> : <SidebarStatusDot status={runtime?.status} />}
							{/* 后端/来源身份标放标题左侧（与顶部 Tab 一致，用户反馈原先在标题右侧）。 */}
							{row.session.backend === "acp" ? <AcpBackendMark acpToolId={row.session.acpToolId} /> : (row.session.backend === "dsh" || row.session.backend === "imagegen") && <SessionBackendMark backend={row.session.backend} />}
							{row.session.source && row.session.source !== "pi" && <SessionSourceBadge source={row.session.source} />}
							<TitleScrollText text={displayTitle} className={runtime ? "font-medium" : "font-normal text-muted-foreground/90"} />
							<AcpImportedCopyMark session={row.session} />
							{pendingAsk && <PendingAskBadge count={1} />}
							{row.session.channel && <SessionChannelMark channel={row.session.channel} />}
							{row.session.sideTask && <SideTaskMark />}
							{/* 相对时间常显，hover 行时让位给右侧「⋯」按钮（与上方活动行一致）。
							   基准是计时点（用户输入 / turn 结束），不是每次写入都刷新的文件时间。 */}
							<span className="shrink-0 text-micro tabular-nums text-muted-foreground group-hover/row:hidden group-focus-within/row:hidden" title={formatRelativeTime(activityAt(sessionId, row.sortAt))}>
								{formatRelativeTime(activityAt(sessionId, row.sortAt))}
							</span>
						</div>
					</div>
				</button>
			</SessionHoverCard>
			<Button
				type="button"
				variant="ghost"
				size="icon-xs"
				className={cn(rowMoreActionsClass, controller.menu?.kind === "session" && controller.menu.sessionId === sessionId && "pointer-events-auto opacity-100")}
				aria-label={t("sidebar.moreActions")}
				title={t("sidebar.moreActions")}
				onClick={(event) => {
					event.stopPropagation();
					const rect = event.currentTarget.getBoundingClientRect();
					openMenu(rect.right, rect.bottom);
				}}
			>
				<Ellipsis size={14} aria-hidden="true" />
			</Button>
		</div>
	);
}
