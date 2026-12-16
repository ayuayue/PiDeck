/**
 * 手机全屏抽屉。不是把桌面侧栏拉宽：标题、主按钮和会话行按拇指操作排，
 * 项目只做分组标题，不再用折叠树和悬停才出现的图标。
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, CirclePlus, Copy, Download, FolderPlus, MoreHorizontal, Pencil, Search, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui-shadcn/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui-shadcn/alert-dialog";
import { Input } from "@/components/ui-shadcn/input";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { isActiveSessionStatus, sessionStatusDotClass } from "@/agentListDisplay";
import { WebBackendMark } from "./WebBackendMark";
import { WebBottomSheet } from "./WebBottomSheet";
import { displayProjectName } from "./webProjectLabel";
import { WEB_SIDEBAR_INITIAL_VISIBLE, growSidebarWindow, resolveSidebarWindow } from "./webSidebarPaging";
import { groupWebSessionsByParent } from "./webSidebarSessions";
import type { WebAcpTool, WebProject, WebRuntime, WebSession, WebState } from "./webTypes";
import type { WebSessionRowAction } from "./WebSidebar";

const sheetRowClass = "flex h-12 w-full items-center gap-3 px-4 text-left text-chat text-foreground active:bg-muted";

export function WebMobileDrawer(props: {
	state: WebState;
	activeSessionId: string;
	creatingProjectId: string;
	connected: boolean;
	mobileOpen: boolean;
	onCloseMobile: () => void;
	onSelectSession: (sessionId: string) => void;
	onSessionAction?: (action: WebSessionRowAction, sessionId: string) => void;
	onCreateSession: (projectId: string) => void;
	onOpenDraft?: () => void;
	onCreateProject: (path: string) => Promise<WebProject>;
	onDeleteProject: (projectId: string) => Promise<void>;
	mobileAccessory?: ReactNode;
}) {
	const { state, activeSessionId, creatingProjectId, connected, mobileOpen } = props;
	const [search, setSearch] = useState("");
	const [addingProject, setAddingProject] = useState(false);
	const [projectPath, setProjectPath] = useState("");
	const [projectBusy, setProjectBusy] = useState(false);
	const [projectMenu, setProjectMenu] = useState<WebProject | null>(null);
	const [pendingDeleteProject, setPendingDeleteProject] = useState<WebProject | null>(null);
	const searching = search.trim().length > 0;
	const sortedProjects = useMemo(() => [...state.projects].sort((a, b) => Number(b.kind === "chat") - Number(a.kind === "chat") || (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0)), [state.projects]);
	const sortedSessions = useMemo(() => [...state.sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)), [state.sessions]);
	const projectIds = useMemo(() => new Set(state.projects.map((project) => project.id)), [state.projects]);
	const searchedSessions = useMemo(() => (searching ? sortedSessions.filter((session) => (session.title || session.id).toLowerCase().includes(search.trim().toLowerCase())) : sortedSessions), [sortedSessions, searching, search]);
	const ungroupedSessions = useMemo(() => searchedSessions.filter((session) => !projectIds.has(session.projectId)), [searchedSessions, projectIds]);
	const newSessionProject = state.projects.find((project) => project.kind === "chat") ?? state.projects[0];
	const runtimeFor = (sessionId: string) => state.runtimes.find((runtime) => runtime.sessionId === sessionId);

	const submitProject = async () => {
		const path = projectPath.trim();
		if (!path || projectBusy) return;
		setProjectBusy(true);
		try {
			await props.onCreateProject(path);
			setProjectPath("");
			setAddingProject(false);
		} catch {
			// 父级展示错误。这里只解锁表单。
		} finally {
			setProjectBusy(false);
		}
	};

	return (
		<>
			<button type="button" className={cn("mobile-sidebar-backdrop", mobileOpen && "is-open")} onClick={props.onCloseMobile} aria-label={t("web.closeProjects")} />
			<aside className={cn("chat-list-pane flex h-full min-w-0 flex-col overflow-hidden bg-bg-panel text-foreground", mobileOpen && "mobile-open")} aria-label={t("web.mobileDrawerTitle")}>
				<header className="shrink-0 px-4 pt-[max(0.75rem,env(safe-area-inset-top))]">
					<div className="flex h-12 items-center justify-between">
						<h2 className="text-heading font-semibold tracking-tight">{t("web.mobileDrawerTitle")}</h2>
						<Button type="button" variant="ghost" size="icon" className="mobile-sidebar-close size-11 rounded-full bg-muted/70 text-foreground hover:bg-muted" onClick={props.onCloseMobile} aria-label={t("web.closeProjects")}>
							<X className="size-5" aria-hidden="true" />
						</Button>
					</div>
					{newSessionProject ? (
						<button
							type="button"
							className="mt-1 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-primary text-chat font-medium text-primary-foreground active:opacity-90 disabled:opacity-60"
							disabled={Boolean(creatingProjectId)}
							onClick={() => (props.onOpenDraft ? props.onOpenDraft() : props.onCreateSession(newSessionProject.id))}
						>
							{creatingProjectId === newSessionProject.id ? <span className="size-4 animate-pideck-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" /> : <CirclePlus className="size-5" aria-hidden="true" />}
							{t("app.newSession")}
						</button>
					) : null}
					<div className="mt-3 flex h-11 items-center gap-2 rounded-full bg-muted/70 px-3">
						<Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<Input
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							placeholder={t("app.search")}
							aria-label={t("app.search")}
							type="text"
							inputMode="search"
							enterKeyHint="search"
							autoComplete="off"
							spellCheck={false}
							className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-chat shadow-none focus-visible:ring-0"
						/>
						{search ? (
							<button type="button" className="flex size-8 items-center justify-center rounded-full text-muted-foreground" onClick={() => setSearch("")} aria-label={t("common.clear")}>
								<X className="size-4" aria-hidden="true" />
							</button>
						) : null}
					</div>
				</header>
				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-2 pb-6 touch-pan-y">
					{sortedProjects.map((project) => {
						const projectSessions = searchedSessions.filter((session) => session.projectId === project.id);
						if (searching && projectSessions.length === 0) return null;
						return (
							<section key={project.id} className="mt-5" data-project-row-id={project.id}>
								<div className="flex h-8 items-end justify-between px-2 pb-1">
									<h3 className="min-w-0 truncate text-caption font-medium text-muted-foreground">{displayProjectName(project)}</h3>
									<button type="button" className="flex size-8 items-center justify-center rounded-full text-muted-foreground active:bg-muted" aria-label={t("web.sessionMenu")} onClick={() => setProjectMenu(project)}>
										<MoreHorizontal className="size-4" aria-hidden="true" />
									</button>
								</div>
								<MobileSessionList sessions={projectSessions} runtimeFor={runtimeFor} activeSessionId={activeSessionId} searching={searching} acpTools={state.acpTools} onSelect={props.onSelectSession} onSessionAction={props.onSessionAction} />
								{projectSessions.length === 0 ? <p className="px-3 py-3 text-sm text-muted-foreground">{t("web.noSessions")}</p> : null}
							</section>
						);
					})}
					{ungroupedSessions.length > 0 ? (
						<section className="mt-5">
							<h3 className="px-2 pb-1 text-caption font-medium text-muted-foreground">{t("web.ungrouped")}</h3>
							<MobileSessionList sessions={ungroupedSessions} runtimeFor={runtimeFor} activeSessionId={activeSessionId} searching={searching} acpTools={state.acpTools} onSelect={props.onSelectSession} onSessionAction={props.onSessionAction} />
						</section>
					) : null}
					{searching && searchedSessions.length === 0 ? <p className="px-3 py-10 text-center text-sm text-muted-foreground">{t("app.searchNoResults")}</p> : null}
					{!searching && state.projects.length === 0 && ungroupedSessions.length === 0 ? <p className="px-3 py-10 text-center text-sm text-muted-foreground">{t("app.emptyNoProject")}</p> : null}
					<button type="button" className="mt-6 flex h-12 w-full items-center gap-2 rounded-2xl px-3 text-left text-chat text-muted-foreground active:bg-muted" onClick={() => setAddingProject((value) => !value)}>
						<FolderPlus className="size-5" aria-hidden="true" />
						{t("web.newProject")}
					</button>
					{addingProject ? (
						<form
							className="mt-2 flex h-12 items-center gap-1 rounded-2xl bg-muted/70 px-3"
							onSubmit={(event) => {
								event.preventDefault();
								void submitProject();
							}}
						>
							<Input
								value={projectPath}
								onChange={(event) => setProjectPath(event.target.value)}
								placeholder={t("web.projectPathPlaceholder")}
								aria-label={t("web.projectPathPlaceholder")}
								className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-chat shadow-none focus-visible:ring-0"
								autoFocus
								disabled={projectBusy}
							/>
							<Button type="submit" variant="ghost" size="icon" className="size-10" disabled={projectBusy || !projectPath.trim()} aria-label={t("web.createProject")}>
								<Check className="size-5" aria-hidden="true" />
							</Button>
						</form>
					) : null}
				</div>
				<footer className="shrink-0 px-4 pt-2 pb-[max(env(safe-area-inset-bottom),0.75rem)]">
					<div className="flex min-h-8 items-center gap-2 text-sm text-muted-foreground">
						<span className={cn("size-2 shrink-0 rounded-full", connected ? "bg-success" : "bg-warning")} aria-hidden="true" />
						<span className="truncate">{connected ? t("web.connected") : t("web.connecting")}</span>
						{state.version ? <span className="ml-auto shrink-0 font-mono text-xs">v{state.version}</span> : null}
					</div>
					{props.mobileAccessory ? <div className="mt-2">{props.mobileAccessory}</div> : null}
				</footer>
			</aside>
			<WebBottomSheet open={projectMenu != null} onOpenChange={(open) => !open && setProjectMenu(null)} title={projectMenu ? displayProjectName(projectMenu) : t("web.newProject")}>
				<ul className="pb-[max(env(safe-area-inset-bottom),0.5rem)]">
					{projectMenu ? (
						<li>
							<button
								type="button"
								className={sheetRowClass}
								onClick={() => {
									const project = projectMenu;
									setProjectMenu(null);
									props.onCreateSession(project.id);
								}}
							>
								<CirclePlus className="size-5 text-muted-foreground" aria-hidden="true" />
								{t("app.newSession")}
							</button>
						</li>
					) : null}
					{projectMenu && projectMenu.kind !== "chat" ? (
						<li className="mt-1 border-t border-border pt-1">
							<button
								type="button"
								className={cn(sheetRowClass, "text-danger")}
								onClick={() => {
									setPendingDeleteProject(projectMenu);
									setProjectMenu(null);
								}}
							>
								<Trash2 className="size-5" aria-hidden="true" />
								{t("web.deleteProject")}
							</button>
						</li>
					) : null}
				</ul>
			</WebBottomSheet>
			<AlertDialog open={pendingDeleteProject != null} onOpenChange={(open) => !open && setPendingDeleteProject(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t("web.deleteProjectConfirmTitle")}</AlertDialogTitle>
						<AlertDialogDescription>{t("web.deleteProjectConfirm")}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
						<AlertDialogAction
							className="bg-danger text-danger-foreground hover:bg-danger/90"
							onClick={() => {
								const project = pendingDeleteProject;
								setPendingDeleteProject(null);
								if (project) void props.onDeleteProject(project.id);
							}}
						>
							{t("web.deleteProject")}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

function MobileSessionList(props: { sessions: WebSession[]; runtimeFor: (sessionId: string) => WebRuntime | undefined; activeSessionId: string; searching: boolean; acpTools?: WebAcpTool[]; onSelect: (sessionId: string) => void; onSessionAction?: (action: WebSessionRowAction, sessionId: string) => void }) {
	const { sessions, runtimeFor, activeSessionId, searching, acpTools, onSelect, onSessionAction } = props;
	const [requested, setRequested] = useState(WEB_SIDEBAR_INITIAL_VISIBLE);
	const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
	const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
	useEffect(() => setRequested(WEB_SIDEBAR_INITIAL_VISIBLE), [searching]);
	const tree = useMemo(() => groupWebSessionsByParent(sessions), [sessions]);
	const window_ = resolveSidebarWindow({ total: tree.roots.length, requested, searching });
	const visible = tree.roots.slice(0, window_.visibleCount);
	const activeRootId = tree.rootByChildId.get(activeSessionId);
	useEffect(() => {
		if (!activeRootId) return;
		setExpandedGroups((current) => (current.has(activeRootId) ? current : new Set(current).add(activeRootId)));
	}, [activeRootId]);
	const menuSession = menuSessionId ? sessions.find((session) => session.id === menuSessionId) : undefined;
	const runAction = (action: WebSessionRowAction) => {
		if (menuSessionId) onSessionAction?.(action, menuSessionId);
		setMenuSessionId(null);
	};
	const renderRow = (session: WebSession, subagentCount: number, expanded: boolean, nested: boolean) => {
		const runtime = runtimeFor(session.id);
		const selected = session.id === activeSessionId;
		const dotClass = sessionStatusDotClass(runtime?.status);
		return (
			<div key={session.id} className={cn("flex min-h-14 items-center gap-1 rounded-2xl pr-1 pl-3", selected && "bg-primary/10", nested && "ml-3")}>
				<button type="button" className="flex min-h-14 min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => onSelect(session.id)}>
					{dotClass ? <span className={cn("size-2 shrink-0 rounded-full", dotClass, isActiveSessionStatus(runtime?.status) && "animate-pulse")} aria-hidden="true" /> : <span className="size-2 shrink-0" aria-hidden="true" />}
					<span className={cn("min-w-0 flex-1 truncate text-chat", selected ? "font-medium text-primary" : "text-foreground")}>{session.title || t("common.untitled")}</span>
					<WebBackendMark backend={session.backend} acpToolId={session.acpToolId} acpTools={acpTools} className="size-4 shrink-0" />
				</button>
				{subagentCount > 0 ? (
					<button
						type="button"
						className="flex h-8 items-center gap-0.5 rounded-full px-2 text-caption text-muted-foreground"
						aria-expanded={expanded}
						aria-label={t("app.piSubagentCount", { count: subagentCount })}
						onClick={() =>
							setExpandedGroups((current) => {
								const next = new Set(current);
								if (next.has(session.id)) next.delete(session.id);
								else next.add(session.id);
								return next;
							})
						}
					>
						<ChevronDown className={cn("size-3.5", expanded && "rotate-180")} aria-hidden="true" />
						{subagentCount}
					</button>
				) : null}
				{onSessionAction ? (
					<button type="button" className="flex size-11 items-center justify-center rounded-full text-muted-foreground active:bg-muted" aria-label={t("web.sessionMenu")} onClick={() => setMenuSessionId(session.id)}>
						<MoreHorizontal className="size-5" aria-hidden="true" />
					</button>
				) : null}
			</div>
		);
	};
	return (
		<>
			{visible.map((session) => {
				const children = tree.childrenByParentId.get(session.id) ?? [];
				const expanded = children.length > 0 && (searching || expandedGroups.has(session.id));
				return (
					<Fragment key={session.id}>
						{renderRow(session, children.length, expanded, false)}
						{expanded ? children.map((child) => renderRow(child, 0, false, true)) : null}
					</Fragment>
				);
			})}
			{window_.remaining > 0 ? (
				<button type="button" className="flex h-11 w-full items-center px-3 text-sm font-medium text-primary" onClick={() => setRequested(growSidebarWindow(window_.visibleCount))}>
					{t("web.moreSessions", { count: window_.remaining })}
				</button>
			) : null}
			<WebBottomSheet open={Boolean(menuSession)} onOpenChange={(open) => !open && setMenuSessionId(null)} title={menuSession?.title || t("web.sessionMenu")}>
				<ul className="pb-[max(env(safe-area-inset-bottom),0.5rem)]">
					<li>
						<button type="button" className={sheetRowClass} onClick={() => runAction("rename")}>
							<Pencil className="size-5 text-muted-foreground" aria-hidden="true" />
							{t("web.rename")}
						</button>
					</li>
					<li>
						<button type="button" className={sheetRowClass} onClick={() => runAction("duplicate")}>
							<Copy className="size-5 text-muted-foreground" aria-hidden="true" />
							{t("web.duplicate")}
						</button>
					</li>
					<li>
						<button type="button" className={sheetRowClass} onClick={() => runAction("export")}>
							<Download className="size-5 text-muted-foreground" aria-hidden="true" />
							{t("web.exportHtml")}
						</button>
					</li>
					<li className="mt-1 border-t border-border pt-1">
						<button type="button" className={cn(sheetRowClass, "text-danger")} onClick={() => runAction("delete")}>
							<Trash2 className="size-5" aria-hidden="true" />
							{t("web.deleteSession")}
						</button>
					</li>
				</ul>
			</WebBottomSheet>
		</>
	);
}
