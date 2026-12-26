import { Activity, FolderOpen, GitBranch, Globe, History, LayoutDashboard, ListTree, MessageSquarePlus, Pencil, Rocket, ScrollText } from "lucide-react";
import { AnimatedBadge } from "../motion/animated-badge";
import { cn } from "../../lib/utils";
import { t } from "../../i18n";
import type { SideChatController } from "../../hooks/useSideChat";
import type { SideTaskController } from "../../hooks/useSideTasks";
import type { WorkspaceDrawerPanel, WorkspacePanelTabId } from "../../utils/rightSidebarTabs";
import type { QuickBarPanelId } from "../../utils/rightSidebarQuickBar";
import type { RightSidebarLauncherItem } from "./RightSidebarLauncher";
import type { WorkspaceDrawerTabItem } from "./WorkspaceDrawerRail";
import { useSideChatTabMeta } from "./SideChatSplitPane";

function SideChatTabLabel(props: { sessionId: string }) {
	const { label, badge } = useSideChatTabMeta(props.sessionId);
	return (
		<span className="flex min-w-0 items-center gap-1">
			{badge ? <AnimatedBadge status={badge.status} size="sm" bare pulse={false} className={cn("[&_svg]:h-2.5 [&_svg]:w-2.5", badge.colorClass)} aria-hidden="true" /> : null}
			<span className="truncate">{label}</span>
		</span>
	);
}

export type BuildRightSidebarUiInput = {
	drawer: WorkspaceDrawerPanel | null;
	openPanels: readonly WorkspacePanelTabId[];
	enableGit: boolean;
	activeProjectId?: string;
	rewindSupported: boolean;
	rpcLogTabTargetAgentId?: string;
	sideChat: SideChatController;
	sideTasks: SideTaskController;
	scratchPadOpen: boolean;
	onActivatePanel: (panel: WorkspaceDrawerPanel) => void;
	onClosePanelTab: (panel: WorkspacePanelTabId) => void;
	onOpenRpcLog: (agentId: string) => void;
	onCloseRpcLog: () => void;
	onOpenFiles: () => void;
	onCreateSideTask: () => void;
	pinnedQuickPanels?: readonly QuickBarPanelId[];
	onToggleQuickPanel?: (panel: QuickBarPanelId) => void;
};

/** Compute the set of workspace panel tabs available under current project/backend gates. */
export function getAvailableRightSidebarPanels(input: { enableGit: boolean; activeProjectId?: string; rewindSupported: boolean; rpcLogTabTargetAgentId?: string; hasSideTasks: boolean; drawer: WorkspaceDrawerPanel | null }): Set<WorkspacePanelTabId> {
	const available = new Set<WorkspacePanelTabId>(["overview", "files", "browser", "trajectory", "scratchPad", "sideTask"]);
	if (input.enableGit && input.activeProjectId) available.add("git");
	if (input.rewindSupported) {
		available.add("branchTree");
		available.add("rewind");
	}
	if (input.rpcLogTabTargetAgentId) available.add("rpcLog");
	return available;
}

function panelMeta(panel: WorkspacePanelTabId) {
	switch (panel) {
		case "overview":
			return { label: t("drawer.overview"), shortLabel: t("drawer.overview"), icon: <LayoutDashboard size={14} /> };
		case "files":
			return { label: t("app.files"), shortLabel: t("app.files"), icon: <FolderOpen size={14} /> };
		case "git":
			return { label: t("drawer.sourceControl"), shortLabel: t("drawer.tabShort.git"), icon: <GitBranch size={14} /> };
		case "browser":
			return { label: t("app.browser"), shortLabel: t("drawer.tabShort.browser"), icon: <Globe size={14} /> };
		case "scratchPad":
			return { label: t("scratchPad.title"), shortLabel: t("drawer.tabShort.scratchPad"), icon: <Pencil size={14} /> };
		case "trajectory":
			return { label: t("session.view.trajectory"), shortLabel: t("session.view.trajectory"), icon: <Activity size={14} /> };
		case "branchTree":
			return { label: t("session.branchTree.title"), shortLabel: t("drawer.tabShort.branchTree"), icon: <ListTree size={14} /> };
		case "rewind":
			return { label: t("rewind.title"), shortLabel: t("rewind.title"), icon: <History size={14} /> };
		case "sideTask":
			return { label: t("sideTask.title"), shortLabel: t("drawer.tabShort.sideTask"), icon: <Rocket size={14} /> };
		case "rpcLog":
			return { label: t("drawer.rpcLog"), shortLabel: t("drawer.tabShort.rpcLog"), icon: <ScrollText size={14} /> };
		case "sessions":
			return { label: t("drawer.historyTitle"), shortLabel: t("drawer.historyTitle"), icon: <History size={14} /> };
	}
}

export function buildRightSidebarTabs(input: BuildRightSidebarUiInput): WorkspaceDrawerTabItem[] {
	const tabs: WorkspaceDrawerTabItem[] = [];
	const available = getAvailableRightSidebarPanels({
		enableGit: input.enableGit,
		activeProjectId: input.activeProjectId,
		rewindSupported: input.rewindSupported,
		rpcLogTabTargetAgentId: input.rpcLogTabTargetAgentId,
		hasSideTasks: input.sideTasks.ids.length > 0,
		drawer: input.drawer,
	});

	// 1. Session-bound side-chat tabs (always scoped to active main session).
	for (const sessionId of input.sideChat.ids) {
		const isActive = input.drawer === "sideChat" && input.sideChat.activeId === sessionId;
		tabs.push({
			id: `sideChat:${sessionId}`,
			testId: `side-chat-tab-${sessionId}`,
			closeTestId: `side-chat-close-${sessionId}`,
			label: <SideChatTabLabel sessionId={sessionId} />,
			fullLabel: <SideChatTabLabel sessionId={sessionId} />,
			ariaLabel: t("sideChat.askSelection"),
			icon: <MessageSquarePlus size={13} className="shrink-0 opacity-80" />,
			active: isActive,
			canClose: true,
			onClick: () => {
				input.sideChat.select(sessionId);
				input.onActivatePanel("sideChat");
			},
			onClose: () => {
				void input.sideChat.close(sessionId);
			},
		});
	}

	// 2. Open workspace panel tabs (every tab can be closed).
	for (const panel of input.openPanels) {
		if (!available.has(panel)) continue;
		const meta = panelMeta(panel);
		tabs.push({
			id: panel,
			testId: `drawer-rail-${panel}`,
			closeTestId: `drawer-rail-close-${panel}`,
			label: meta.shortLabel,
			fullLabel: meta.label,
			ariaLabel: meta.label,
			icon: meta.icon,
			active: panel === "scratchPad" ? input.scratchPadOpen || input.drawer === "scratchPad" : input.drawer === panel,
			canClose: true,
			onClick: () => {
				if (panel === "files") input.onOpenFiles();
				else input.onActivatePanel(panel);
			},
			onClose: () => input.onClosePanelTab(panel),
		});
	}

	// 3. Transient sideTask tab only when actively open and not yet tracked in openPanels,
	// so clicking × cleanly closes the tab even when historical side tasks exist.
	if (input.drawer === "sideTask" && !input.openPanels.includes("sideTask")) {
		const meta = panelMeta("sideTask");
		tabs.push({
			id: "sideTask",
			testId: "drawer-rail-sideTask",
			closeTestId: "drawer-rail-close-sideTask",
			label: meta.shortLabel,
			fullLabel: meta.label,
			ariaLabel: meta.label,
			icon: meta.icon,
			active: true,
			canClose: true,
			onClick: () => input.onActivatePanel("sideTask"),
			onClose: () => input.onClosePanelTab("sideTask"),
		});
	}

	// 4. Transient RPC log tab when active.
	if (input.drawer === "rpcLog" && input.rpcLogTabTargetAgentId) {
		const meta = panelMeta("rpcLog");
		tabs.push({
			id: "rpcLog",
			testId: "drawer-rail-rpcLog",
			closeTestId: "drawer-rail-close-rpcLog",
			label: meta.shortLabel,
			fullLabel: meta.label,
			ariaLabel: meta.label,
			icon: meta.icon,
			active: true,
			canClose: true,
			onClick: () => input.onOpenRpcLog(input.rpcLogTabTargetAgentId!),
			onClose: input.onCloseRpcLog,
		});
	}

	return tabs;
}

export function buildRightSidebarLauncherItems(input: BuildRightSidebarUiInput): RightSidebarLauncherItem[] {
	const pinProps = (panel: QuickBarPanelId) =>
		input.onToggleQuickPanel
			? {
					pinned: input.pinnedQuickPanels?.includes(panel) ?? false,
					onTogglePin: () => input.onToggleQuickPanel?.(panel),
				}
			: {};
	const items: RightSidebarLauncherItem[] = [
		{
			id: "sideTask",
			group: "core",
			label: t("sideTask.title"),
			description: t("drawer.launcherDesc.sideTask"),
			icon: <Rocket size={16} />,
			opened: input.openPanels.includes("sideTask") || input.drawer === "sideTask",
			...pinProps("sideTask"),
			disabled: !input.activeProjectId,
			onSelect: () => {
				if (input.sideTasks.ids.length > 0 || input.drawer === "sideTask") input.onActivatePanel("sideTask");
				else input.onCreateSideTask();
			},
		},
		{
			id: "browser",
			group: "core",
			label: t("app.browser"),
			description: t("drawer.launcherDesc.browser"),
			icon: <Globe size={16} />,
			opened: input.openPanels.includes("browser"),
			...pinProps("browser"),
			onSelect: () => input.onActivatePanel("browser"),
		},
		{
			id: "scratchPad",
			group: "core",
			label: t("scratchPad.title"),
			description: t("drawer.launcherDesc.scratchPad"),
			icon: <Pencil size={16} />,
			opened: input.openPanels.includes("scratchPad"),
			...pinProps("scratchPad"),
			onSelect: () => input.onActivatePanel("scratchPad"),
		},
		{
			id: "overview",
			group: "core",
			label: t("drawer.overview"),
			description: t("drawer.launcherDesc.overview"),
			icon: <LayoutDashboard size={16} />,
			opened: input.openPanels.includes("overview"),
			...pinProps("overview"),
			onSelect: () => input.onActivatePanel("overview"),
		},
		{
			id: "files",
			group: "workspace",
			label: t("app.files"),
			description: t("drawer.launcherDesc.files"),
			icon: <FolderOpen size={16} />,
			opened: input.openPanels.includes("files"),
			...pinProps("files"),
			onSelect: input.onOpenFiles,
		},
	];

	if (input.enableGit && input.activeProjectId) {
		items.push({
			id: "git",
			group: "workspace",
			label: t("drawer.sourceControl"),
			description: t("drawer.launcherDesc.git"),
			icon: <GitBranch size={16} />,
			opened: input.openPanels.includes("git"),
			...pinProps("git"),
			onSelect: () => input.onActivatePanel("git"),
		});
	}

	items.push({
		id: "trajectory",
		group: "more",
		label: t("session.view.trajectory"),
		description: t("drawer.launcherDesc.trajectory"),
		icon: <Activity size={14} />,
		opened: input.openPanels.includes("trajectory"),
		...pinProps("trajectory"),
		onSelect: () => input.onActivatePanel("trajectory"),
	});

	if (input.rewindSupported) {
		items.push(
			{
				id: "branchTree",
				group: "more",
				label: t("session.branchTree.title"),
				description: t("drawer.launcherDesc.branchTree"),
				icon: <ListTree size={14} />,
				opened: input.openPanels.includes("branchTree"),
				...pinProps("branchTree"),
				onSelect: () => input.onActivatePanel("branchTree"),
			},
			{
				id: "rewind",
				group: "more",
				label: t("rewind.title"),
				description: t("drawer.launcherDesc.rewind"),
				icon: <History size={14} />,
				opened: input.openPanels.includes("rewind"),
				...pinProps("rewind"),
				onSelect: () => input.onActivatePanel("rewind"),
			},
		);
	}

	if (input.rpcLogTabTargetAgentId) {
		items.push({
			id: "rpcLog",
			group: "more",
			label: t("drawer.rpcLog"),
			description: t("drawer.launcherDesc.rpcLog"),
			icon: <ScrollText size={14} />,
			opened: input.drawer === "rpcLog",
			onSelect: () => input.onOpenRpcLog(input.rpcLogTabTargetAgentId!),
		});
	}

	return items;
}
