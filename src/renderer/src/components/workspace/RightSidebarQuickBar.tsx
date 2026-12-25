import { useAtomValue, useSetAtom } from "jotai";
import { Activity, FolderOpen, GitBranch, Globe, History, LayoutDashboard, ListTree, MoreHorizontal, Pencil, Rocket } from "lucide-react";
import type { ReactNode } from "react";
import { rightSidebarQuickBarPrefsAtom, setQuickBarVisibleAtom, toggleQuickBarPanelAtom } from "../../atoms/right-sidebar-atoms";
import { t } from "../../i18n";
import { QUICK_BAR_PANEL_ORDER, type QuickBarPanelId } from "../../utils/rightSidebarQuickBar";
import type { WorkspaceDrawerPanel } from "../../utils/rightSidebarTabs";
import { Button } from "../ui-shadcn/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";

function quickBarMeta(panel: QuickBarPanelId): { label: string; icon: ReactNode } {
	switch (panel) {
		case "files":
			return { label: t("app.files"), icon: <FolderOpen size={14} aria-hidden="true" /> };
		case "git":
			return { label: t("drawer.sourceControl"), icon: <GitBranch size={14} aria-hidden="true" /> };
		case "browser":
			return { label: t("app.browser"), icon: <Globe size={14} aria-hidden="true" /> };
		case "sideTask":
			return { label: t("sideTask.title"), icon: <Rocket size={14} aria-hidden="true" /> };
		case "scratchPad":
			return { label: t("scratchPad.title"), icon: <Pencil size={14} aria-hidden="true" /> };
		case "overview":
			return { label: t("drawer.overview"), icon: <LayoutDashboard size={14} aria-hidden="true" /> };
		case "trajectory":
			return { label: t("session.view.trajectory"), icon: <Activity size={14} aria-hidden="true" /> };
		case "branchTree":
			return { label: t("session.branchTree.title"), icon: <ListTree size={14} aria-hidden="true" /> };
		case "rewind":
			return { label: t("rewind.title"), icon: <History size={14} aria-hidden="true" /> };
	}
}

export type RightSidebarQuickBarProps = {
	drawer: WorkspaceDrawerPanel | null;
	drawerCollapsed: boolean;
	enableGit: boolean;
	activeProjectId?: string;
	rewindSupported: boolean;
	onTogglePanel: (panel: QuickBarPanelId) => void;
};

/**
 * Alma-inspired customizable quick-launch toolbar at the top right of the session tab bar.
 * Renders user-pinned icon buttons plus a subtle `⋯` menu to show/hide the bar or pick panels.
 */
export function RightSidebarQuickBar(props: RightSidebarQuickBarProps) {
	const prefs = useAtomValue(rightSidebarQuickBarPrefsAtom);
	const togglePanel = useSetAtom(toggleQuickBarPanelAtom);
	const setVisible = useSetAtom(setQuickBarVisibleAtom);

	const availablePanels = QUICK_BAR_PANEL_ORDER.filter((panel) => {
		if (panel === "git") return props.enableGit && Boolean(props.activeProjectId);
		if (panel === "branchTree" || panel === "rewind") return props.rewindSupported;
		return true;
	});
	const visiblePinned = prefs.visible ? prefs.panels.filter((panel) => availablePanels.includes(panel)) : [];

	return (
		<div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]" data-testid="right-sidebar-quick-bar">
			{visiblePinned.map((panel) => {
				const meta = quickBarMeta(panel);
				const active = props.drawer === panel && !props.drawerCollapsed;
				const disabled = panel === "sideTask" && !props.activeProjectId;
				return (
					<Button
						key={panel}
						type="button"
						variant={active ? "secondary" : "ghost"}
						size="icon-sm"
						disabled={disabled}
						data-testid={`quick-bar-${panel}`}
						aria-pressed={active}
						className="size-7 text-text-secondary [-webkit-app-region:no-drag] hover:text-text-primary"
						title={meta.label}
						aria-label={meta.label}
						onClick={() => props.onTogglePanel(panel)}
					>
						{meta.icon}
					</Button>
				);
			})}
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button type="button" variant="ghost" size="icon-sm" data-testid="quick-bar-customize" className="size-7 text-text-secondary [-webkit-app-region:no-drag] hover:text-text-primary" title={t("drawer.quickBarCustomize")} aria-label={t("drawer.quickBarCustomize")}>
						<MoreHorizontal className="size-3.5" aria-hidden="true" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" sideOffset={4} className="min-w-44">
					<DropdownMenuCheckboxItem checked={prefs.visible} onSelect={(event) => event.preventDefault()} onCheckedChange={(checked) => setVisible(Boolean(checked))}>
						{t("drawer.quickBarShow")}
					</DropdownMenuCheckboxItem>
					<DropdownMenuSeparator />
					<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t("drawer.quickBarPanels")}</DropdownMenuLabel>
					{availablePanels.map((panel) => {
						const meta = quickBarMeta(panel);
						return (
							<DropdownMenuCheckboxItem key={panel} checked={prefs.panels.includes(panel)} onSelect={(event) => event.preventDefault()} onCheckedChange={() => togglePanel(panel)}>
								{meta.icon}
								{meta.label}
							</DropdownMenuCheckboxItem>
						);
					})}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}
