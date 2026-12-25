import { atom } from "jotai";
import { RIGHT_SIDEBAR_QUICK_BAR_STORAGE_KEY, parseQuickBarPrefs, serializeQuickBarPrefs, setQuickBarVisible, toggleQuickBarPanel, type QuickBarPanelId, type RightSidebarQuickBarPrefs } from "../utils/rightSidebarQuickBar";

/**
 * 待办 / 子代理是否仅在右侧抽屉「概要」中显示。
 *
 * 由 App 按设置 sessionStatusPlacement 写入（"overview-only" 为 true，默认 false）。
 * SessionView / SessionStartSurface 据此隐藏输入框上方的待办 / 子代理折叠条：
 * 开启后只留概要页一份，关闭时输入框上方与概要页同时显示。
 */
export const sessionStatusOverviewOnlyAtom = atom(false);

function readInitialQuickBarPrefs(): RightSidebarQuickBarPrefs {
	try {
		if (typeof window === "undefined") return parseQuickBarPrefs(null);
		return parseQuickBarPrefs(window.localStorage.getItem(RIGHT_SIDEBAR_QUICK_BAR_STORAGE_KEY));
	} catch {
		return parseQuickBarPrefs(null);
	}
}

function persistQuickBarPrefs(prefs: RightSidebarQuickBarPrefs): void {
	try {
		if (typeof window === "undefined") return;
		window.localStorage.setItem(RIGHT_SIDEBAR_QUICK_BAR_STORAGE_KEY, serializeQuickBarPrefs(prefs));
	} catch {
		// Storage unavailable (private mode / quota): keep in-memory state working.
	}
}

/** Top-right customizable quick-launch toolbar preferences (pinned icons + master visibility). */
export const rightSidebarQuickBarPrefsAtom = atom<RightSidebarQuickBarPrefs>(readInitialQuickBarPrefs());

export const toggleQuickBarPanelAtom = atom(null, (get, set, panel: QuickBarPanelId) => {
	const next = toggleQuickBarPanel(get(rightSidebarQuickBarPrefsAtom), panel);
	persistQuickBarPrefs(next);
	set(rightSidebarQuickBarPrefsAtom, next);
});

export const setQuickBarVisibleAtom = atom(null, (get, set, visible: boolean) => {
	const next = setQuickBarVisible(get(rightSidebarQuickBarPrefsAtom), visible);
	persistQuickBarPrefs(next);
	set(rightSidebarQuickBarPrefsAtom, next);
});
