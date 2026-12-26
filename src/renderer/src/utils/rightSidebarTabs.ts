/**
 * Unified right-sidebar multi-tab model and pure state transitions.
 *
 * Zero React/DOM dependencies so node unit tests load it directly.
 */

/** All panels that can render in the unified right sidebar. */
export type WorkspaceDrawerPanel = "launcher" | "overview" | "files" | "sessions" | "browser" | "git" | "trajectory" | "branchTree" | "rewind" | "scratchPad" | "rpcLog" | "sideTask" | "sideChat";

/** Workspace panels that occupy a tab slot in the right sidebar (excludes launcher and session-bound sideChat). */
export type WorkspacePanelTabId = Exclude<WorkspaceDrawerPanel, "launcher" | "sideChat">;

/** Workspace panels persisted per project (excludes transient rpcLog which is bound to a live agentId). */
export type PersistableDrawerPanel = Exclude<WorkspacePanelTabId, "rpcLog">;

export const PERSISTABLE_DRAWER_PANELS: readonly PersistableDrawerPanel[] = ["overview", "files", "sessions", "browser", "git", "trajectory", "branchTree", "rewind", "scratchPad", "sideTask"];

const PERSISTABLE_PANEL_SET: ReadonlySet<string> = new Set(PERSISTABLE_DRAWER_PANELS);

const SIDE_CHAT_TAB_PREFIX = "sideChat:";

export type StoredDrawerState = {
	openPanels: PersistableDrawerPanel[];
	activePanel: PersistableDrawerPanel | null;
	drawerPinned: boolean;
};

export type StoredDrawerStateV2 = StoredDrawerState & {
	v: 2;
};

export function isPersistableDrawerPanel(value: unknown): value is PersistableDrawerPanel {
	return typeof value === "string" && PERSISTABLE_PANEL_SET.has(value);
}

export function sideChatTabId(sessionId: string): string {
	return `${SIDE_CHAT_TAB_PREFIX}${sessionId}`;
}

export function parseSideChatTabId(id: string): string | null {
	if (!id.startsWith(SIDE_CHAT_TAB_PREFIX)) return null;
	const sessionId = id.slice(SIDE_CHAT_TAB_PREFIX.length);
	return sessionId.length > 0 ? sessionId : null;
}

/** Add a panel tab without duplicating it (preserves existing order). */
export function addOpenPanel(openPanels: readonly PersistableDrawerPanel[], panel: PersistableDrawerPanel): PersistableDrawerPanel[] {
	if (openPanels.includes(panel)) return [...openPanels];
	return [...openPanels, panel];
}

/** Remove a panel tab while preserving order of the remaining tabs. */
export function removeOpenPanel(openPanels: readonly PersistableDrawerPanel[], panel: PersistableDrawerPanel): PersistableDrawerPanel[] {
	if (!openPanels.includes(panel)) return [...openPanels];
	return openPanels.filter((item) => item !== panel);
}

function isAvailable(panel: PersistableDrawerPanel, availablePanels?: ReadonlySet<WorkspacePanelTabId>): boolean {
	return availablePanels ? availablePanels.has(panel) : true;
}

function lastAvailableOpenPanel(openPanels: readonly PersistableDrawerPanel[], availablePanels?: ReadonlySet<WorkspacePanelTabId>): PersistableDrawerPanel | null {
	for (let i = openPanels.length - 1; i >= 0; i -= 1) {
		const panel = openPanels[i];
		if (isAvailable(panel, availablePanels)) return panel;
	}
	return null;
}

function firstAvailableOpenPanel(openPanels: readonly PersistableDrawerPanel[], availablePanels?: ReadonlySet<WorkspacePanelTabId>): PersistableDrawerPanel | null {
	for (const panel of openPanels) {
		if (isAvailable(panel, availablePanels)) return panel;
	}
	return null;
}

/**
 * Compute remaining tabs and next active drawer panel after closing a workspace tab.
 *
 * - If the closed tab was not active, keeps the current active panel.
 * - If it was active, picks the neighbor at the same index (clamped to end) among
 *   remaining available workspace tabs, then falls back to `"sideChat"` if the active
 *   main session has visible side-chats, else `null` (closes the right sidebar).
 */
export function resolveNextPanelAfterClose(input: { openPanels: readonly PersistableDrawerPanel[]; closingPanel: PersistableDrawerPanel; activePanel: WorkspaceDrawerPanel | null; visibleSideChatIds: readonly string[]; availablePanels?: ReadonlySet<WorkspacePanelTabId> }): {
	openPanels: PersistableDrawerPanel[];
	nextDrawer: WorkspaceDrawerPanel | null;
} {
	const closingIndex = input.openPanels.indexOf(input.closingPanel);
	const nextOpenPanels = removeOpenPanel(input.openPanels, input.closingPanel);
	if (input.activePanel !== input.closingPanel) {
		return { openPanels: nextOpenPanels, nextDrawer: input.activePanel };
	}
	const availableRemaining = nextOpenPanels.filter((panel) => isAvailable(panel, input.availablePanels));
	if (availableRemaining.length > 0) {
		// Map the closed slot to the nearest remaining available tab.
		let nextAvailableIndex = 0;
		if (closingIndex >= 0) {
			let priorAvailable = 0;
			for (let i = 0; i < closingIndex; i += 1) {
				if (isAvailable(input.openPanels[i], input.availablePanels)) priorAvailable += 1;
			}
			nextAvailableIndex = Math.min(priorAvailable, availableRemaining.length - 1);
		}
		return { openPanels: nextOpenPanels, nextDrawer: availableRemaining[nextAvailableIndex] };
	}
	if (input.visibleSideChatIds.length > 0) {
		return { openPanels: nextOpenPanels, nextDrawer: "sideChat" };
	}
	return { openPanels: nextOpenPanels, nextDrawer: null };
}

/**
 * Decide which panel to display when the user explicitly opens the right sidebar.
 *
 * Priority: valid `lastActivePanel` -> `"sideChat"` (if current session has side-chats)
 * -> first open & available workspace tab -> `"launcher"`.
 */
export function resolveDrawerOpenTarget(input: { lastActivePanel: WorkspaceDrawerPanel | null; openPanels: readonly PersistableDrawerPanel[]; visibleSideChatIds: readonly string[]; availablePanels: ReadonlySet<WorkspacePanelTabId> }): WorkspaceDrawerPanel {
	const { lastActivePanel, openPanels, visibleSideChatIds, availablePanels } = input;
	if (lastActivePanel === "sideChat" && visibleSideChatIds.length > 0) {
		return "sideChat";
	}
	if (isPersistableDrawerPanel(lastActivePanel) && openPanels.includes(lastActivePanel) && availablePanels.has(lastActivePanel)) {
		return lastActivePanel;
	}
	if (visibleSideChatIds.length > 0) {
		return "sideChat";
	}
	return firstAvailableOpenPanel(openPanels, availablePanels) ?? "launcher";
}

/**
 * Decide how the right sidebar reacts when the active main session switches from A -> B.
 *
 * - Same session or no target session: no change.
 * - Open on `"sideChat"`: remember A preferred side-chat open. If B has side-chats,
 *   stay on `"sideChat"` (which automatically displays B's chats). Otherwise fall back
 *   to the last open available workspace tab, or auto-collapse (`null`).
 * - Closed / collapsed: if B previously preferred its side-chat open and still has
 *   side-chats, auto-restore to `"sideChat"`.
 * - Open on a workspace tab or launcher: keep it untouched.
 */
export function resolveSessionSwitchRightSidebar(input: {
	prevSessionId?: string;
	nextSessionId?: string;
	currentDrawer: WorkspaceDrawerPanel | null;
	drawerCollapsed: boolean;
	openPanels: readonly PersistableDrawerPanel[];
	availablePanels: ReadonlySet<WorkspacePanelTabId>;
	nextVisibleSideChatIds: readonly string[];
	preferredSideChatOpenByOrigin: Readonly<Record<string, boolean>>;
}): { nextDrawer: WorkspaceDrawerPanel | null; clearCollapsed: boolean; markPrevOriginPreferred: boolean } {
	const { prevSessionId, nextSessionId, currentDrawer, drawerCollapsed, openPanels, availablePanels, nextVisibleSideChatIds, preferredSideChatOpenByOrigin } = input;
	if (!nextSessionId || prevSessionId === nextSessionId) {
		return { nextDrawer: currentDrawer, clearCollapsed: false, markPrevOriginPreferred: false };
	}
	const isOpen = Boolean(currentDrawer && !drawerCollapsed);
	if (isOpen && currentDrawer === "sideChat") {
		const markPrevOriginPreferred = Boolean(prevSessionId);
		if (nextVisibleSideChatIds.length > 0) {
			return { nextDrawer: "sideChat", clearCollapsed: false, markPrevOriginPreferred };
		}
		return {
			nextDrawer: lastAvailableOpenPanel(openPanels, availablePanels),
			clearCollapsed: false,
			markPrevOriginPreferred,
		};
	}
	if (!isOpen) {
		if (preferredSideChatOpenByOrigin[nextSessionId] === true && nextVisibleSideChatIds.length > 0) {
			return { nextDrawer: "sideChat", clearCollapsed: true, markPrevOriginPreferred: false };
		}
		return { nextDrawer: currentDrawer, clearCollapsed: false, markPrevOriginPreferred: false };
	}
	return { nextDrawer: currentDrawer, clearCollapsed: false, markPrevOriginPreferred: false };
}

/**
 * Decide what the right sidebar shows when the active main session's last side-chat
 * tab is closed or promoted.
 */
export function resolveAfterSideChatEmptied(input: { currentDrawer: WorkspaceDrawerPanel | null; openPanels: readonly PersistableDrawerPanel[]; availablePanels: ReadonlySet<WorkspacePanelTabId> }): WorkspaceDrawerPanel | null {
	if (input.currentDrawer !== "sideChat") return input.currentDrawer;
	return lastAvailableOpenPanel(input.openPanels, input.availablePanels);
}

function normalizePanel(value: unknown): PersistableDrawerPanel | null {
	const mapped = value === "editor" ? "files" : value;
	return isPersistableDrawerPanel(mapped) ? mapped : null;
}

/**
 * Parse stored right-sidebar state with v1 -> v2 migration.
 *
 * Legacy v1 `{ panel, pinnedPanels, drawerPinned }`:
 * - If `panel` is a valid persistable panel: `openPanels = [panel]`, `activePanel = panel`.
 * - If `panel === null`: `openPanels = []`, `activePanel = null` (do not re-force old files/git tabs).
 * - `drawerPinned` is ONLY true when explicitly stored as `true` (never inferred).
 */
export function parseStoredDrawerState(raw: string | null | undefined): StoredDrawerState | null {
	if (!raw) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const value = parsed as { v?: unknown; openPanels?: unknown; activePanel?: unknown; panel?: unknown; drawerPinned?: unknown };
		const drawerPinned = value.drawerPinned === true;
		if (value.v === 2 && Array.isArray(value.openPanels)) {
			const openPanels: PersistableDrawerPanel[] = [];
			for (const item of value.openPanels) {
				const panel = normalizePanel(item);
				if (panel && !openPanels.includes(panel)) openPanels.push(panel);
			}
			const active = normalizePanel(value.activePanel);
			const activePanel = active && openPanels.includes(active) ? active : null;
			return { openPanels, activePanel, drawerPinned };
		}
		// Legacy v1 format migration.
		if (!("panel" in value)) return null;
		const panel = value.panel === null ? null : normalizePanel(value.panel);
		if (value.panel !== null && panel === null) return null;
		return {
			openPanels: panel ? [panel] : [],
			activePanel: panel,
			drawerPinned,
		};
	} catch {
		return null;
	}
}

export function serializeStoredDrawerState(state: { openPanels: readonly PersistableDrawerPanel[]; activePanel: WorkspaceDrawerPanel | null; drawerPinned: boolean }): string {
	const openPanels: PersistableDrawerPanel[] = [];
	for (const item of state.openPanels) {
		if (isPersistableDrawerPanel(item) && !openPanels.includes(item)) openPanels.push(item);
	}
	const activePanel = isPersistableDrawerPanel(state.activePanel) && openPanels.includes(state.activePanel) ? state.activePanel : null;
	const payload: StoredDrawerStateV2 = {
		v: 2,
		openPanels,
		activePanel,
		drawerPinned: state.drawerPinned === true,
	};
	if (!payload.drawerPinned) {
		const compact: Omit<StoredDrawerStateV2, "drawerPinned"> = { v: 2, openPanels: payload.openPanels, activePanel: payload.activePanel };
		return JSON.stringify(compact);
	}
	return JSON.stringify(payload);
}

/**
 * Width threshold (px) measured on the right-sidebar tab rail container itself
 * (excluding window controls) at which inactive tabs expand from icon-only to
 * labeled pills. Windows custom titlebars subtract 144px before this container,
 * so a ~460px sidebar gives ~280px of rail width.
 */
export const DRAWER_TAB_STRIP_WIDE_PX = 280;

export function isWideDrawerTabStrip(widthPx: number): boolean {
	return Number.isFinite(widthPx) && widthPx >= DRAWER_TAB_STRIP_WIDE_PX;
}
