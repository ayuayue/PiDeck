import { loadTsCommonJs } from "./loadTsCommonJs.mjs";

// Exercise the same tab and launcher builders used by WorkbenchShell. Only leaf UI and translation are inert.
const { buildRightSidebarTabs, buildRightSidebarLauncherItems } = loadTsCommonJs("src/renderer/src/components/workspace/rightSidebarTabAssembly.tsx", {
	stubs: {
		"../motion/animated-badge": { AnimatedBadge: () => null },
		"../../lib/utils": { cn: () => "" },
		"../../i18n": { t: (key) => key },
		"./SideChatSplitPane": { useSideChatTabMeta: () => ({}) },
	},
});

export function sidebarModel(options = {}) {
	const input = { drawer: null, openPanels: [], sideChat: { ids: [] }, sideTasks: { ids: [] }, ...options };
	return { tabs: Array.from(buildRightSidebarTabs(input)), launcher: Array.from(buildRightSidebarLauncherItems(input)) };
}
