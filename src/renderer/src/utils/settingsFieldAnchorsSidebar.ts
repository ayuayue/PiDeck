import type { SettingsFieldAnchor } from "./settingsFieldAnchors";

/**
 * 侧栏相关设置项的锚点（滚动条 / 展开步长 / 新建项目位置 / 分组标题栏冻结）。
 *
 * 单独成文件是因为 `settingsFieldAnchors.ts` 已到 600 行的硬线：这些项都是「外观 → 聊天排版」
 * 里同一组的侧栏行为，搬出来不改变检索语义（`SETTINGS_FIELD_ANCHORS` 仍是同一条清单）。
 */
export const SIDEBAR_FIELD_ANCHORS = [
	{
		tab: "appearance",
		slug: "appearance-sidebar-sticky-group-headers",
		labelKey: "settings.sidebarStickyGroupHeaders",
		keywords: ["侧栏", "分组标题", "冻结", "置顶", "吸附", "标题栏", "sticky", "freeze", "pin"],
	},
	{
		tab: "appearance",
		slug: "appearance-chat-per-session-workspace",
		labelKey: "settings.chatPerSessionWorkspace",
		keywords: ["聊天", "工作目录", "工作区", "隔离", "会话目录", "chat", "workspace", "session folder", "isolate"],
	},
	{
		tab: "appearance",
		slug: "appearance-sidebar-scrollbar",
		labelKey: "settings.sidebarShowScrollbar",
		keywords: ["侧栏", "滚动条", "拖动", "滚轮", "scrollbar", "scroll", "sidebar", "drag"],
	},
	{
		tab: "appearance",
		slug: "appearance-sidebar-session-page-size",
		labelKey: "settings.sidebarSessionPageSize",
		keywords: ["侧栏", "查看更多", "展开", "步长", "会话列表", "分页", "加载更多", "page size", "show more", "load more", "sidebar"],
	},
	{
		tab: "appearance",
		slug: "appearance-sidebar-recent-page-size",
		labelKey: "settings.sidebarRecentPageSize",
		keywords: ["侧栏", "活动页", "最近会话", "加载更多", "展开", "步长", "分页", "page size", "load more", "recent"],
	},
	{
		tab: "appearance",
		slug: "appearance-new-project-position",
		labelKey: "settings.newProjectPosition",
		keywords: ["侧栏", "项目列表", "新建项目", "添加项目", "置顶", "顶部", "底部", "顺序", "project order", "new project", "top", "bottom"],
	},
] as const satisfies readonly SettingsFieldAnchor[];
