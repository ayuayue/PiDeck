/**
 * Pure preferences model for the top-right customizable quick-launch toolbar.
 *
 * Zero React/DOM dependencies so node unit tests load it directly.
 */
export const RIGHT_SIDEBAR_QUICK_BAR_STORAGE_KEY = "pid:right-sidebar-quick-bar-v1";

export type QuickBarPanelId = "files" | "git" | "browser" | "sideTask" | "scratchPad" | "overview" | "trajectory" | "branchTree" | "rewind";

export const QUICK_BAR_PANEL_ORDER: readonly QuickBarPanelId[] = ["files", "git", "browser", "sideTask", "scratchPad", "overview", "trajectory", "branchTree", "rewind"];

export const DEFAULT_QUICK_BAR_PANELS: readonly QuickBarPanelId[] = ["files", "git", "browser"];

const QUICK_BAR_PANEL_SET: ReadonlySet<string> = new Set(QUICK_BAR_PANEL_ORDER);

export type RightSidebarQuickBarPrefs = {
	visible: boolean;
	panels: QuickBarPanelId[];
};

export function isQuickBarPanelId(value: unknown): value is QuickBarPanelId {
	return typeof value === "string" && QUICK_BAR_PANEL_SET.has(value);
}

export function defaultQuickBarPrefs(): RightSidebarQuickBarPrefs {
	return { visible: true, panels: [...DEFAULT_QUICK_BAR_PANELS] };
}

export function parseQuickBarPrefs(raw: string | null | undefined): RightSidebarQuickBarPrefs {
	if (!raw) return defaultQuickBarPrefs();
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaultQuickBarPrefs();
		const record = parsed as { visible?: unknown; panels?: unknown };
		const visible = record.visible !== false;
		if (!Array.isArray(record.panels)) return { visible, panels: [...DEFAULT_QUICK_BAR_PANELS] };
		const panels: QuickBarPanelId[] = [];
		for (const item of record.panels) {
			if (isQuickBarPanelId(item) && !panels.includes(item)) panels.push(item);
		}
		return { visible, panels };
	} catch {
		return defaultQuickBarPrefs();
	}
}

export function serializeQuickBarPrefs(prefs: RightSidebarQuickBarPrefs): string {
	const panels: QuickBarPanelId[] = [];
	for (const item of prefs.panels) {
		if (isQuickBarPanelId(item) && !panels.includes(item)) panels.push(item);
	}
	return JSON.stringify({ visible: prefs.visible !== false, panels });
}

/**
 * Toggle a panel's pin state on the top-right quick toolbar.
 * Pinning an item when the bar is hidden turns `visible` back on so the new pin shows immediately.
 */
export function toggleQuickBarPanel(prefs: RightSidebarQuickBarPrefs, panel: QuickBarPanelId): RightSidebarQuickBarPrefs {
	if (prefs.panels.includes(panel)) {
		return { visible: prefs.visible, panels: prefs.panels.filter((item) => item !== panel) };
	}
	const nextSet = new Set<QuickBarPanelId>([...prefs.panels, panel]);
	return {
		visible: true,
		panels: QUICK_BAR_PANEL_ORDER.filter((item) => nextSet.has(item)),
	};
}

export function setQuickBarVisible(prefs: RightSidebarQuickBarPrefs, visible: boolean): RightSidebarQuickBarPrefs {
	return { visible, panels: [...prefs.panels] };
}
