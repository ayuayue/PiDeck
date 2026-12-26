import { useEffect, useRef } from "react";
import { formatAccelerator, toAriaKeyShortcuts } from "../../../shared/shortcuts";
import { desktopApi } from "../desktopApi";
import { t } from "../i18n";
import { useShortcutBindings } from "./useShortcutBindings";

/**
 * 订阅主进程广播的 toggleSidebar 全局快捷键。
 * onToggle 走 ref，避免父层回调引用变化导致反复退订/重订。
 */
export function useSidebarToggleShortcut(options: { enabled: boolean; onToggle: () => void }): void {
	const onToggleRef = useRef(options.onToggle);
	onToggleRef.current = options.onToggle;

	useEffect(() => {
		if (!options.enabled) return;
		return desktopApi.app.onShortcutTriggered((id) => {
			if (id !== "toggleSidebar") return;
			onToggleRef.current();
		});
	}, [options.enabled]);
}

/**
 * 左侧边栏折叠/展开按钮的快捷键提示：跟随用户在设置页修改后的生效键位。
 */
export function useSidebarShortcutHint(): { kbd: string | undefined; aria: string | undefined } {
	const { bindings, platform } = useShortcutBindings();
	const toggleSidebar = bindings?.toggleSidebar;
	if (!toggleSidebar) return { kbd: undefined, aria: undefined };
	return {
		kbd: formatAccelerator(toggleSidebar, platform),
		aria: toAriaKeyShortcuts(toggleSidebar, platform),
	};
}

/** 折叠/展开按钮 tooltip 文案，附加当前生效快捷键（若有）。 */
export function sidebarToggleTitle(collapsed: boolean, kbd: string | undefined): string {
	const label = collapsed ? t("app.expandList") : t("app.collapseList");
	return kbd ? `${label} (${kbd})` : label;
}
