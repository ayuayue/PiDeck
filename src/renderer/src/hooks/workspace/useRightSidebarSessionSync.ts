import { useCallback, useEffect, useMemo, useRef } from "react";
import { useStore } from "jotai";
import { setSideChatPreferredOpenAtom, sideChatIdsAtom, sideChatOriginByIdAtom, sideChatPreferredOpenByOriginAtom } from "../../atoms";
import { getAvailableRightSidebarPanels } from "../../components/workspace/rightSidebarTabAssembly";
import { resolveAfterSideChatEmptied, resolveSessionSwitchRightSidebar } from "../../utils/rightSidebarTabs";
import type { QuickBarPanelId } from "../../utils/rightSidebarQuickBar";
import type { useWorkspacePanels } from "../useWorkspacePanels";
import type { SideTaskController } from "../useSideTasks";

type RightSidebarWorkspaceSlice = Pick<ReturnType<typeof useWorkspacePanels>, "drawer" | "drawerCollapsed" | "openPanels" | "syncDrawerForSessionSwitch" | "openRightSidebar" | "activateDrawerPanel" | "closeDrawer">;

export type UseRightSidebarSessionSyncOptions = {
	currentSessionId?: string;
	workspace: RightSidebarWorkspaceSlice;
	sideTasks: Pick<SideTaskController, "ids" | "create">;
	enableGit: boolean;
	activeProjectId?: string;
	rewindSupported: boolean;
	rpcLogTabTargetAgentId?: string;
	onOpenFiles?: () => void;
};

/**
 * Synchronize the unified right sidebar with main-session switches (A -> B)
 * and own the derived `availablePanels` + `toggleRightDrawer` + quick-bar actions.
 */
export function useRightSidebarSessionSync(options: UseRightSidebarSessionSyncOptions) {
	const store = useStore();
	const { workspace, sideTasks } = options;
	const hasSideTasks = sideTasks.ids.length > 0;
	const prevSessionIdRef = useRef<string | undefined>(options.currentSessionId);
	const availablePanels = useMemo(
		() =>
			getAvailableRightSidebarPanels({
				enableGit: options.enableGit,
				activeProjectId: options.activeProjectId,
				rewindSupported: options.rewindSupported,
				rpcLogTabTargetAgentId: options.rpcLogTabTargetAgentId,
				hasSideTasks,
				drawer: workspace.drawer,
			}),
		[options.enableGit, options.activeProjectId, options.rewindSupported, options.rpcLogTabTargetAgentId, hasSideTasks, workspace.drawer],
	);
	const stateRef = useRef({ ...options, hasSideTasks, availablePanels });
	stateRef.current = { ...options, hasSideTasks, availablePanels };

	useEffect(() => {
		const prevSessionId = prevSessionIdRef.current;
		const nextSessionId = options.currentSessionId;
		prevSessionIdRef.current = nextSessionId;
		if (!nextSessionId || prevSessionId === nextSessionId) return;

		const current = stateRef.current;
		const allSideChatIds = store.get(sideChatIdsAtom);
		const originById = store.get(sideChatOriginByIdAtom);
		const preferredByOrigin = store.get(sideChatPreferredOpenByOriginAtom);
		const nextVisibleSideChatIds = allSideChatIds.filter((id) => originById[id] === nextSessionId);

		const decision = resolveSessionSwitchRightSidebar({
			prevSessionId,
			nextSessionId,
			currentDrawer: current.workspace.drawer,
			drawerCollapsed: current.workspace.drawerCollapsed,
			openPanels: current.workspace.openPanels,
			availablePanels: current.availablePanels,
			nextVisibleSideChatIds,
			preferredSideChatOpenByOrigin: preferredByOrigin,
		});

		if (decision.markPrevOriginPreferred && prevSessionId) {
			store.set(setSideChatPreferredOpenAtom, { originSessionId: prevSessionId, open: true });
		}
		if (decision.nextDrawer !== current.workspace.drawer || (decision.clearCollapsed && current.workspace.drawerCollapsed)) {
			current.workspace.syncDrawerForSessionSwitch(decision.nextDrawer);
		}
	}, [options.currentSessionId, store]);

	const handleSideChatOriginEmptied = useCallback(() => {
		const current = stateRef.current;
		current.workspace.syncDrawerForSessionSwitch(
			resolveAfterSideChatEmptied({
				currentDrawer: current.workspace.drawer,
				openPanels: current.workspace.openPanels,
				availablePanels: current.availablePanels,
			}),
		);
	}, []);

	const toggleRightDrawer = useCallback(() => {
		const current = stateRef.current;
		if (current.workspace.drawer && !current.workspace.drawerCollapsed) {
			if (current.currentSessionId) {
				store.set(setSideChatPreferredOpenAtom, { originSessionId: current.currentSessionId, open: false });
			}
			current.workspace.closeDrawer();
			return;
		}
		const allSideChatIds = store.get(sideChatIdsAtom);
		const originById = store.get(sideChatOriginByIdAtom);
		const visibleSideChatIds = current.currentSessionId ? allSideChatIds.filter((id) => originById[id] === current.currentSessionId) : [];
		current.workspace.openRightSidebar(visibleSideChatIds, current.availablePanels);
	}, [store]);

	const handleQuickBarToggle = useCallback(
		(panel: QuickBarPanelId) => {
			const current = stateRef.current;
			if (current.workspace.drawer === panel && !current.workspace.drawerCollapsed) {
				if (current.currentSessionId) {
					store.set(setSideChatPreferredOpenAtom, { originSessionId: current.currentSessionId, open: false });
				}
				current.workspace.closeDrawer();
				return;
			}
			if (panel === "files" && current.onOpenFiles) {
				current.onOpenFiles();
				return;
			}
			if (panel === "sideTask" && !current.hasSideTasks && current.activeProjectId) {
				void current.sideTasks.create({ projectId: current.activeProjectId });
				return;
			}
			current.workspace.activateDrawerPanel(panel);
		},
		[store],
	);

	return { handleSideChatOriginEmptied, toggleRightDrawer, handleQuickBarToggle };
}
