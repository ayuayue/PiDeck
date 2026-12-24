import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { FolderGit2, Plus, Server } from "lucide-react";
import { useSessionPaneServices } from "./SessionPaneServices";
import { ComposerArea } from "./ComposerArea";
import { QueuedPromptPanel } from "./ComposerPanels";
import { SessionAcpRestoreStrip } from "./SessionAcpRestoreStrip";
import { SessionRespondingIndicator } from "./SessionRespondingIndicator";
import { SessionGoalStrip } from "./SessionGoalStrip";
import { SessionSubagentsStrip } from "./SessionSubagentsStrip";
import { SessionTodoStrip } from "./SessionTodoStrip";
import { LogoMark } from "./SurfaceParts";
import { Button } from "../ui-shadcn/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "../ui-shadcn/dropdown-menu";
import { t } from "../../i18n";
import { sessionRecordByIdAtomFamily } from "../../atoms/session-selectors";
import { sessionStatusOverviewOnlyAtom } from "../../atoms/right-sidebar-atoms";
import { usePaneGitInfo } from "../../hooks/usePaneGitInfo";
import { projectByIdAtomFamily } from "../../atoms/project-atoms";
import { isChatProject } from "../../rendererUtils";
import { GUIDE_BOOTSTRAP_SESSION_ID } from "../../utils/chatSessionBootstrap";
import type { SessionTimelineController } from "../../hooks/useSessionTimelineController";

/**
 * 新会话起始页（DeepSeek 式居中输入框）：匿名/新会话还没有消息时，
 * 页面中央直接挂完整的 ComposerArea——模型/思考级别/模式/发送/附件/
 * 安全级别等一切能力都是现成的（services 经 context 注入，零透传），
 * 不再为起始页维护第二套输入框实现。
 *
 * 底部 composer 面板在无消息时不渲染（SessionView 按 messages.length 判断），
 * 避免同屏出现两个输入框；发送后消息出现，居中页自动退出。
 *
 * 同一个组件也承担「还没有项目」的起始页（mode="no-project"）：两屏共用
 * StartSurfaceShell 的 Logo、列宽、垂直重心与间距，只在正文位置换成与输入框
 * 同宽、同圆角、同浮起阴影的引导卡。之前无项目页是单独的一套居中按钮，
 * 与输入页的排版节奏不一致，改一处视觉要改两遍。
 */

type SessionStartProps = {
	/** 真实/虚拟会话 id；无项目引导页不需要。 */
	sessionId: string;
	/** 可选项目切换器：引导页（无会话空态）传入，标明并可切换下一次发送将会话创建到哪个项目 */
	projectSwitcher?: ReactNode;
	/** 添加菜单里的远端文件入口；本机引导页不传。 */
	secondaryAction?: ReactNode;
	/** 引导页虚拟会话没有 SessionRecord，用选中项目兑底加载 @ 引用文件树。 */
	bootstrapProjectId?: string;
	/** 真实空会话响应状态；无项目的虚拟引导页没有 timeline，不渲染。 */
	sessionTimeline?: SessionTimelineController;
	mode?: "session";
};

type NoProjectStartProps = {
	mode: "no-project";
	onAddProject: () => void;
	/** 远端（SSH）登记入口：通道门禁关闭时调用方不传，按钮整条不渲染。 */
	onOpenRemote?: () => void;
};

export type SessionStartSurfaceProps = SessionStartProps | NoProjectStartProps;

/**
 * 两屏共用内容列。高度按起始页可用区分区，紧凑窗口或输入增高时由滚动容器接管。
 */
function StartSurfaceShell(props: { children: ReactNode }) {
	const surfaceRef = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const surface = surfaceRef.current;
		let host = surface?.parentElement ?? null;
		while (host !== null && (host.clientHeight === 0 || getComputedStyle(host).overflowY === "visible")) host = host.parentElement;
		if (!surface || !host) return;
		const observer = new ResizeObserver(([entry]) => {
			const height = entry?.contentRect.height;
			if (height !== undefined && height > 0) surface.style.setProperty("--start-surface-height", `${height}px`);
		});
		observer.observe(host);
		return () => observer.disconnect();
	}, []);
	// scroll-ok: transient — this fixed welcome/empty-session composer disappears when a message is sent; compact windows need this viewport.
	return (
		// session-start-surface 保留类名供壁纸模式契约（bg-transparent 透出下层壁纸）；
		// [--font-size-input] 在容器作用域放大输入框字号（14→15.5px），
		// 只影响本页，不改全局 token（会话页输入框保持原尺寸）。
		// scroll-ok: transient 起始页一次性表单（标题 + 输入卡），小视口才需要兜底滚动；不是行列表
		<div
			ref={surfaceRef}
			className="session-start-surface h-full min-h-full w-full overflow-x-hidden overflow-y-auto bg-transparent px-4 sm:px-6 [container-type:size] [--font-size-input:15.5px] [--line-height-input:25px] animate-pideck-surface-in"
			style={{ height: "var(--start-surface-height, 100%)", minHeight: "var(--start-surface-height, 100%)" }}
		>
			<div className="mx-auto flex min-h-full w-full max-w-[860px] flex-col justify-center gap-[clamp(24px,23cqh_-_96px,112px)] pb-3">
				<header className="flex flex-col items-center gap-3 text-center">
					<LogoMark size={72} />
					<h1 lang="en" className="px-2 text-[clamp(24px,5cqw,34px)] font-normal italic leading-[1.18] tracking-[-0.01em] text-foreground [font-family:Georgia,'Times_New_Roman',serif]">
						<span className="block">{t("session.start.headline")}</span>
						<span className="block">
							{t("session.start.subtitle")} <span className="text-[#4d91b1] dark:text-[#80bad4]">{t("session.start.yours")}</span>
						</span>
					</h1>
				</header>
				{props.children}
			</div>
		</div>
	);
}

/**
 * 无项目引导：与输入框同宽的「起始条」——左侧说明、右侧主从动作。
 * 视觉复用输入框的 20px 圆角、1px 墨线、card 底与 lifted 阴影，
 * 让「还没有项目」和「还没有消息」看起来是同一张工作台的不同阶段。
 */
function NoProjectStart(props: { onAddProject: () => void; onOpenRemote?: () => void }) {
	return (
		<div className="mx-auto w-[calc(100%_-_48px)] rounded-[20px] border border-border bg-card shadow-[var(--shadow-composer-lifted)]" aria-labelledby="session-start-no-project">
			<div className="flex min-h-36 flex-col justify-center gap-5 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
				<div className="flex min-w-0 items-center gap-3">
					<span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-text-secondary" aria-hidden="true">
						<FolderGit2 size={18} />
					</span>
					<div className="min-w-0">
						<h2 id="session-start-no-project" className="text-title font-semibold text-foreground">
							{t("app.emptyNoProjectTitle")}
						</h2>
						<p className="mt-1 text-pretty text-body text-muted-foreground">{t("app.emptyNoProject")}</p>
					</div>
				</div>
				{/* 主从顺序与输入框底栏一致：低频动作用 ghost，主操作用实心，落在右侧。 */}
				<div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
					{props.onOpenRemote === undefined ? null : (
						<Button variant="ghost" size="sm" onClick={props.onOpenRemote}>
							<Server className="size-4" aria-hidden="true" />
							{t("project.remote.title")}
						</Button>
					)}
					<Button size="sm" onClick={props.onAddProject}>
						<Plus className="size-4" aria-hidden="true" />
						{t("app.addProject")}
					</Button>
				</div>
			</div>
		</div>
	);
}

export function SessionStartSurface(props: SessionStartSurfaceProps) {
	if (props.mode === "no-project")
		return (
			<StartSurfaceShell>
				<NoProjectStart onAddProject={props.onAddProject} onOpenRemote={props.onOpenRemote} />
			</StartSurfaceShell>
		);
	return <SessionStartBody sessionId={props.sessionId} projectSwitcher={props.projectSwitcher} bootstrapProjectId={props.bootstrapProjectId} secondaryAction={props.secondaryAction} />;
}

function SessionStartBody(props: SessionStartProps) {
	const services = useSessionPaneServices();
	// 起始页展示的分支属于“下一个会话将落地”的项目：引导页（虚拟会话）用选中项目，
	// 真实匿名会话用其 record 自身项目。分屏下两个 worktree 各开空会话时，
	// 各自起始页显示各自 worktree 的分支，不跟随 App 聚焦项目（栏级 usePaneGitInfo）。
	const sessionRecord = useAtomValue(sessionRecordByIdAtomFamily(props.sessionId));
	const startProjectId = props.bootstrapProjectId ?? sessionRecord?.projectId;
	const { gitInfo, gitUnavailable, switchBranch } = usePaneGitInfo(startProjectId, {
		onChanged: services.onProjectGitChanged,
		onSwitchError: (error) => services.showToast(t("app.branchSwitchFailed", { error: error instanceof Error ? error.message : String(error) })),
	});
	// 固定项目的会话没有切换器，但上下文条要和引导页一致：显示当前项目（只读）。
	// 项目找不到（例如记录尚未加载）时整条不渲染，分支也随之不显示。
	const project = useAtomValue(projectByIdAtomFamily(startProjectId ?? ""));
	const fixedProjectLabel = project === undefined ? undefined : isChatProject(project) ? t("app.chatProject") : project.name;
	// 只有无会话引导页允许换项目；真实会话（包括空的历史会话）始终只读，忽略误传的切换器。
	// 项目记录缺失（Wave 4 §5）：真实会话的 startProjectId 指向尚未加载/已移除的项目时
	// 不再整条静默消失——显式显示「项目不可用」；引导页瞬态（无 startProjectId）仍隐藏。
	const projectMissing = props.sessionId !== GUIDE_BOOTSTRAP_SESSION_ID && startProjectId !== undefined && fixedProjectLabel === undefined;
	const contextBar =
		(props.sessionId === GUIDE_BOOTSTRAP_SESSION_ID ? props.projectSwitcher : undefined) ??
		(projectMissing ? (
			<span className="inline-flex h-6 min-w-0 max-w-56 items-center gap-1 rounded-md px-1 text-caption font-normal text-muted-foreground/70" title={t("app.projectUnavailable")}>
				<FolderGit2 size={14} strokeWidth={1.8} className="shrink-0 text-muted-foreground/60" aria-hidden="true" />
				<span className="min-w-0 truncate">{t("app.projectUnavailable")}</span>
			</span>
		) : fixedProjectLabel !== undefined ? (
			<span className="inline-flex h-6 min-w-0 max-w-56 items-center gap-1 rounded-md px-1 text-caption font-normal text-text-secondary">
				<FolderGit2 size={14} strokeWidth={1.8} className="shrink-0 text-text-tertiary" aria-hidden="true" />
				<span className="min-w-0 truncate" title={fixedProjectLabel}>
					{fixedProjectLabel}
				</span>
			</span>
		) : undefined);
	const queuedTrackRef = useRef<HTMLElement | null>(null);
	const activeQueuedPrompts = services.queuedPromptsBySession[props.sessionId] ?? [];
	// 设置里选了「右侧边栏」就始终让位：面板收起时信息由 tab 栏计数兜底，横栏不再回插
	const statusOverviewOnly = useAtomValue(sessionStatusOverviewOnlyAtom);

	return (
		<StartSurfaceShell>
			{/* 复用会话页底部输入框组件：高度随内容撑开，底部栏（模型/思考/模式/安全级别/git）与发送按钮全保留。
				[--chat-content-pct-set:100%] 只在本页生效，抵消内容宽度设置（默认 80%）在引导页的二次收窄——
				引导页没有消息列要对其，输入框直接用满容器（composer 实际宽 = 容器 - 48px 两侧安全空隙）。 */}
			{/* 只缩小框外元信息，保留点击区与 portal 菜单原尺寸；不缩放整条 footer，也不影响普通聊天页。 */}
			<div className="w-full [--chat-content-pct-set:100%] [&_[data-testid=composer-footer-row]]:text-micro [&_[data-testid=composer-footer-row]_span]:text-micro [&_[data-testid=composer-footer-row]_button]:text-micro [&_[data-testid=composer-footer-row]_.composer-bar-btn]:font-normal [&_[data-testid=composer-stats-line]]:text-micro [&_[data-testid=composer-footer-row]_svg]:size-3 [&_[data-testid=composer-footer-row]_img]:size-3 [&_[data-testid=composer-footer-row]_.backend]:text-text-tertiary [&_[data-testid=composer-footer-row]_.branch]:text-text-tertiary">
				<ComposerArea
					sessionId={props.sessionId}
					contextBar={contextBar}
					gitInfo={gitInfo}
					gitUnavailable={gitUnavailable}
					onSwitchBranch={switchBranch}
					enqueue={services.enqueueSessionPrompt}
					ensureSessionId={services.ensureSessionId}
					bootstrapProjectId={props.bootstrapProjectId}
					additionalMenuItems={
						contextBar !== undefined || props.secondaryAction !== undefined ? (
							<>
								<DropdownMenuSeparator />
								{contextBar !== undefined ? (
									<div className="px-1 py-1" data-testid="start-project-context">
										{contextBar}
									</div>
								) : null}
								{props.secondaryAction !== undefined ? <DropdownMenuItem asChild>{props.secondaryAction}</DropdownMenuItem> : null}
							</>
						) : undefined
					}
					widgets={
						<>
							{props.sessionTimeline ? <SessionRespondingIndicator sessionId={props.sessionId} controller={props.sessionTimeline} /> : null}
							{/* 未激活 ACP 会话：历史存 agent CLI 侧，时间线暂空（非新会话）。 */ <SessionAcpRestoreStrip sessionId={props.sessionId} />}
							{!statusOverviewOnly && <SessionTodoStrip sessionId={props.sessionId} />}
							{/* 「修改的文件」已改为每轮末尾的 chip 行（TurnFileChanges）；
							    引导页没有轮次，因此这里不再挂文件条。 */}
							{!statusOverviewOnly && <SessionSubagentsStrip sessionId={props.sessionId} />}
							<SessionGoalStrip sessionId={props.sessionId} />
						</>
					}
					queuePanel={<QueuedPromptPanel trackRef={queuedTrackRef} sessionId={props.sessionId} prompts={activeQueuedPrompts} onRetract={services.queueRetract} onDiscard={services.queueDiscard} onChangeBehavior={services.queueChangeBehavior} onSendNow={services.queueSendNow} onStopTurn={services.queueStopTurn} />}
				/>
			</div>
		</StartSurfaceShell>
	);
}
