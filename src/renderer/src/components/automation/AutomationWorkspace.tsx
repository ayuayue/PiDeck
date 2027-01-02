import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { Clock, Inbox, ListFilter, PlayCircle, Plus, Sliders, X } from "lucide-react";
import type { AutomationDraftProposal, AutomationTask } from "../../../../shared/types";
import { automationActiveRunsAtom, automationTasksAtom, automationUnreadRunsAtom } from "../../atoms/automation-atoms";
import { projectInventoryAtom } from "../../atoms/project-atoms";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import type { AutomationWorkspaceRoute } from "../../utils/workspaceSurface";
import { PageHeader } from "../common/PageHeader";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui-shadcn/tabs";
import { AutomationAiCreator } from "./AutomationAiCreator";
import { AutomationHistoryList } from "./AutomationHistoryList";
import { AutomationSettingsTab } from "./AutomationSettingsTab";
import { AutomationTaskEditor } from "./AutomationTaskEditor";
import { AutomationTaskList } from "./AutomationTaskList";

interface AutomationWorkspaceProps {
	/** 当前页面 Tab 是否处于可见激活态；隐藏保活时不得抢占其他页面的键盘事件。 */
	active?: boolean;
	route: AutomationWorkspaceRoute;
	/** Omit for the cross-project overview; project menus pass an explicit owner id. */
	projectId?: string;
	onRouteChange: (route: AutomationWorkspaceRoute) => void;
	/** 点击执行记录关联会话时，由宿主切换项目并打开常驻会话 Tab。 */
	onViewSession: (projectId: string, sessionId: string) => void;
}

const OPEN_RADIX_OVERLAY_SELECTOR = ['[data-slot="dialog-content"][data-state="open"]', '[data-slot="alert-dialog-content"][data-state="open"]', '[data-slot="select-content"][data-state="open"]', '[data-slot="popover-content"][data-state="open"]'].join(", ");

/**
 * 自动任务管理工作区：
 * - 顶部：AI 一句话创建浮卡（含快捷示例与生成草稿预览确认卡）
 * - 主视图：收件箱（待审阅结果 + 摘要）/ 任务列表（紧凑卡片 + 模板）/ 偏好设置
 * - 编辑器：右侧滑出抽屉（渐进披露，不再向主 Tab 栏插入临时第 4 个编辑 Tab）
 */
export function AutomationWorkspace(props: AutomationWorkspaceProps) {
	const isActive = props.active !== false;
	const activeRuns = useAtomValue(automationActiveRunsAtom);
	const tasks = useAtomValue(automationTasksAtom);
	const unreadRuns = useAtomValue(automationUnreadRunsAtom);
	const projects = useAtomValue(projectInventoryAtom);

	const scopedActiveRuns = props.projectId ? activeRuns.filter((run) => run.projectId === props.projectId) : activeRuns;
	const scopedTasks = props.projectId ? tasks.filter((task) => task.projectId === props.projectId) : tasks;
	const scopedUnreadCount = props.projectId ? unreadRuns.filter((run) => run.projectId === props.projectId).length : unreadRuns.length;

	const route = props.route;
	const scopedProject = props.projectId ? projects.find((project) => project.id === props.projectId) : undefined;
	const scopeTitle = props.projectId ? t("automation.projectTitle", { project: scopedProject?.name ?? props.projectId }) : t("automation.allProjectsTitle");

	const [draft, setDraft] = useState<AutomationDraftProposal | null>(null);
	const [drawerDraft, setDrawerDraft] = useState<{ seq: number; value: AutomationDraftProposal } | null>(null);
	const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
	const [lastNonEditorTab, setLastNonEditorTab] = useState<"tasks" | "history" | "settings">(route.kind === "editor" ? "tasks" : route.kind);

	const isEditorOpen = route.kind === "editor";
	const editingTaskId = route.kind === "editor" ? route.taskId : undefined;
	const editingTask = editingTaskId ? (tasks.find((task) => task.id === editingTaskId) ?? null) : null;

	// 切换项目范围时复位页面局部状态，防止跨项目草稿/选中项残留。
	useEffect(() => {
		setDraft(null);
		setDrawerDraft(null);
		setSelectedRunId(null);
		if (props.projectId && lastNonEditorTab === "settings") {
			setLastNonEditorTab("tasks");
		}
	}, [props.projectId]);

	useEffect(() => {
		if (route.kind !== "editor") {
			setLastNonEditorTab(route.kind);
			setDrawerDraft(null);
		}
	}, [route.kind]);

	// A deleted task must not leave the editor pointing at a stale task id.
	useEffect(() => {
		if (route.kind === "editor" && route.taskId && !editingTask) {
			props.onRouteChange({ kind: "tasks" });
		}
	}, [editingTask, editingTaskId, props.onRouteChange, route.kind]);

	// 抽屉打开时按 Esc 优先关抽屉，但绝不抢占内部 Radix Select/ModelPicker/AlertDialog 的 Esc，
	// 且仅在本页可见激活时响应（document 冒泡早于 AutomationPage 的 window 冒泡，preventDefault 仍可保住页面 Tab）。
	useEffect(() => {
		if (!isActive || !isEditorOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (typeof document !== "undefined" && document.querySelector(OPEN_RADIX_OVERLAY_SELECTOR)) return;
			event.preventDefault();
			setDrawerDraft(null);
			props.onRouteChange({ kind: lastNonEditorTab });
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [isActive, isEditorOpen, lastNonEditorTab, props.onRouteChange]);

	const activeTab = isEditorOpen ? lastNonEditorTab : route.kind;
	const handleTabChange = (value: string) => {
		if (value === "tasks" || value === "history" || (!props.projectId && value === "settings")) {
			props.onRouteChange({ kind: value });
		}
	};

	const openCreate = () => {
		setDrawerDraft(null);
		props.onRouteChange({ kind: "editor" });
	};
	const openEdit = (task: AutomationTask) => {
		setDrawerDraft(null);
		props.onRouteChange({ kind: "editor", taskId: task.id });
	};
	const openCustomizeDraft = (proposal: AutomationDraftProposal) => {
		setDrawerDraft((prev) => ({ seq: (prev?.seq ?? 0) + 1, value: proposal }));
		props.onRouteChange({ kind: "editor" });
	};
	const closeDrawer = (nextTab?: "tasks" | "history" | "settings") => {
		setDrawerDraft(null);
		props.onRouteChange({ kind: nextTab ?? lastNonEditorTab });
	};
	const inspectRun = (runId: string) => {
		setSelectedRunId(runId);
		props.onRouteChange({ kind: "history" });
	};

	const drawerTitle = editingTask ? t("automation.editTask") : t("automation.createTask");

	return (
		<section className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
			<PageHeader
				icon={Clock}
				title={scopeTitle}
				subtitle={props.projectId ? t("automation.projectSubtitle") : t("automation.inboxSubtitle")}
				titleSuffix={
					scopedActiveRuns.length > 0 ? (
						<Badge variant="info" size="sm" className="gap-1 animate-pulse">
							<PlayCircle className="size-3" aria-hidden="true" />
							{t("automation.running")} ({scopedActiveRuns.length})
						</Badge>
					) : null
				}
				actions={
					<Button size="sm" className="gap-1" onClick={openCreate}>
						<Plus className="size-3.5" aria-hidden="true" />
						{t("automation.createTask")}
					</Button>
				}
			/>

			<div className="flex min-h-0 flex-1 flex-col gap-3 px-5 pb-5 pt-3">
				<AutomationAiCreator
					page={isActive ? route.kind : "inactive"}
					projectId={props.projectId}
					draft={draft}
					onDraftChange={setDraft}
					onCustomizeDraft={openCustomizeDraft}
					onCreated={(_task, runNow) => {
						props.onRouteChange({ kind: runNow ? "history" : "tasks" });
					}}
				/>

				<Tabs value={activeTab} onValueChange={handleTabChange} className="flex min-h-0 flex-1 flex-col gap-3">
					<TabsList className="w-auto self-start">
						<TabsTrigger value="history" className="gap-2">
							<Inbox className="size-3.5" aria-hidden="true" />
							<span>{t("automation.inboxTab")}</span>
							{scopedUnreadCount > 0 && <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-micro font-semibold tabular-nums text-primary-foreground">{scopedUnreadCount}</span>}
						</TabsTrigger>
						<TabsTrigger value="tasks" className="gap-2">
							<ListFilter className="size-3.5" aria-hidden="true" />
							<span>{t("automation.tasksTab")}</span>
							<span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-ink px-1 text-micro font-medium tabular-nums text-text-secondary">{scopedTasks.length}</span>
						</TabsTrigger>
						{!props.projectId && (
							<TabsTrigger value="settings" className="gap-2">
								<Sliders className="size-3.5" aria-hidden="true" />
								<span>{t("automation.settingsTab")}</span>
							</TabsTrigger>
						)}
					</TabsList>

					{/* scroll-ok: nested —— 这个滚动窗里挂的是三个互斥 TabsContent（收件箱 / 任务列表 / 偏好设置），行由各自子组件渲染，本文件没有可交给 VirtualStack 的数组。 */}
					<div className="min-h-0 flex-1 overflow-y-auto pr-1">
						<TabsContent value="history" className="m-0 animate-pideck-surface-in focus-visible:outline-none">
							<AutomationHistoryList projectId={props.projectId} selectedRunId={selectedRunId} onSelectRun={setSelectedRunId} onSelectTemplateDraft={setDraft} onViewSession={props.onViewSession} />
						</TabsContent>
						<TabsContent value="tasks" className="m-0 animate-pideck-surface-in focus-visible:outline-none">
							<AutomationTaskList projectId={props.projectId} onEditTask={openEdit} onCreateTask={openCreate} onSelectTemplateDraft={setDraft} onInspectRun={inspectRun} />
						</TabsContent>
						{!props.projectId && (
							<TabsContent value="settings" className="m-0 animate-pideck-surface-in focus-visible:outline-none">
								<AutomationSettingsTab />
							</TabsContent>
						)}
					</div>
				</Tabs>
			</div>

			{isEditorOpen && (
				<div
					className="absolute inset-0 z-40 flex justify-end bg-[var(--overlay-backdrop)] animate-pideck-surface-in"
					onClick={(event) => {
						if (event.target === event.currentTarget) closeDrawer();
					}}
				>
					<div role="dialog" aria-modal="true" aria-label={drawerTitle} className={cn("flex h-full w-full max-w-[520px] flex-col border-l border-border-default bg-bg-panel shadow-(--shadow-drawer)")}>
						<div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-5 py-3">
							<h2 className="truncate text-body font-semibold text-foreground">{drawerTitle}</h2>
							<Button type="button" variant="ghost" size="icon-sm" className="size-8" aria-label={t("automation.cancel")} onClick={() => closeDrawer()}>
								<X className="size-4" aria-hidden="true" />
							</Button>
						</div>
						{/* scroll-ok: transient —— 一次性任务创建/编辑抽屉表单，控件数固定不随数据增长。 */}
						<div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
							<AutomationTaskEditor
								key={editingTask?.id ?? (drawerDraft ? `draft:${drawerDraft.seq}` : "new")}
								task={editingTask}
								initialDraft={editingTask ? null : (drawerDraft?.value ?? null)}
								defaultProjectId={props.projectId}
								lockProject={Boolean(props.projectId)}
								onSave={() => {
									setDraft(null);
									closeDrawer("tasks");
								}}
								onSaveAndRun={() => {
									setDraft(null);
									closeDrawer("history");
								}}
								onCancel={() => closeDrawer()}
							/>
						</div>
					</div>
				</div>
			)}
		</section>
	);
}
