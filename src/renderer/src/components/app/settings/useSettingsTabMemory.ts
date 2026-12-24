import { useCallback, useLayoutEffect, useRef, type UIEvent } from "react";
import type { SettingsTabId } from "../../../atoms";
import { runViewTransition } from "../../../lib/viewTransition";

type SettingsTabStateUpdate = SettingsTabId | ((current: SettingsTabId) => SettingsTabId);

/**
 * 设置页签切换的局部过渡 + 各 tab 滚动位置记忆。
 *
 * - 切 tab 走局部 View Transition（只过渡当前设置面板）；
 * - 面板卸载重建后恢复上次 scrollTop；懒加载内容稍晚撑开高度时短轮询补齐，
 *   一旦发现位置被搜索/深链锚点等其它逻辑改写立即停手，避免抢滚动。
 */
export function useSettingsTabMemory(input: { activeTab: SettingsTabId; searchQuery: string; setActiveTab: (update: SettingsTabStateUpdate) => void }) {
	const contentColumnRef = useRef<HTMLDivElement | null>(null);
	const scrollMemoryRef = useRef(new Map<SettingsTabId, number>());
	const activeTabRef = useRef(input.activeTab);
	activeTabRef.current = input.activeTab;

	const transitionToTab = useCallback(
		(tab: SettingsTabId) => {
			runViewTransition(() => input.setActiveTab(tab), "local");
		},
		[input.setActiveTab],
	);

	const onScrollCapture = useCallback((event: UIEvent<HTMLDivElement>) => {
		const target = event.target;
		if (!(target instanceof HTMLElement) || !target.classList.contains("settings-panel")) return;
		scrollMemoryRef.current.set(activeTabRef.current, target.scrollTop);
	}, []);

	useLayoutEffect(() => {
		if (input.searchQuery.trim()) return;
		const saved = scrollMemoryRef.current.get(input.activeTab);
		if (!saved) return;
		const panel = contentColumnRef.current?.querySelector<HTMLElement>('.settings-panel[data-slot="tabs-content"]:not([hidden])');
		if (!panel) return;
		let cancelled = false;
		let attempts = 0;
		let lastSet = Number.NaN;
		const apply = () => {
			if (cancelled) return;
			if (Number.isFinite(lastSet) && Math.abs(panel.scrollTop - lastSet) > 1) return;
			panel.scrollTop = saved;
			lastSet = panel.scrollTop;
			if (Math.abs(panel.scrollTop - saved) <= 1 || ++attempts >= 12) return;
			requestAnimationFrame(apply);
		};
		apply();
		return () => {
			cancelled = true;
		};
	}, [input.activeTab, input.searchQuery]);

	return { contentColumnRef, onScrollCapture, transitionToTab };
}
