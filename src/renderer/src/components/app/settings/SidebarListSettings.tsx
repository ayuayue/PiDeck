import type { AppSettings } from "../../../../../shared/types";
import { t } from "../../../i18n";
import { Input } from "../../ui-shadcn/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui-shadcn/select";
import { DirtyMarker, SettingRow, SettingSwitchRow } from "./SettingRows";

/**
 * 侧栏列表设置（外观设置 → 聊天排版段尾）：分组标题栏冻结、滚动条、会话列表展开步长、
 * 活动页展开步长、新建项目位置。
 *
 * 为什么单独成文件：AppearanceTab 是存量巨文件（只准降不准升），这五项又都是纯侧栏行为，
 * 放在一起比继续往外观 tab 里塞更好找；改这里不会牵连外观/主题相关代码。
 */
export function SidebarListSettings(props: { draft: AppSettings; updateDraft: (patch: Partial<AppSettings>) => void; isDirty: (field: keyof AppSettings) => boolean }) {
	const { draft, updateDraft, isDirty } = props;
	return (
		<>
			{/* 侧栏分组标题栏冻结：开启后「聊天」「项目」标题在列表滚动时粘在顶部；默认关闭 = 历史行为 */}
			<SettingSwitchRow
				anchor="appearance-sidebar-sticky-group-headers"
				title={t("settings.sidebarStickyGroupHeaders")}
				description={t("settings.sidebarStickyGroupHeadersDesc")}
				checked={draft.sidebarStickyGroupHeaders === true}
				dirty={isDirty("sidebarStickyGroupHeaders")}
				dirtyLabel={t("settings.sidebarStickyGroupHeaders")}
				onChange={(checked) => updateDraft({ sidebarStickyGroupHeaders: checked })}
			/>
			{/* 侧栏滚动条：默认显示（长列表可拖动），关闭回到旧观感（只能滚轮） */}
			<SettingSwitchRow
				anchor="appearance-sidebar-scrollbar"
				title={t("settings.sidebarShowScrollbar")}
				description={t("settings.sidebarShowScrollbarDesc")}
				checked={draft.sidebarShowScrollbar !== false}
				dirty={isDirty("sidebarShowScrollbar")}
				dirtyLabel={t("settings.sidebarShowScrollbar")}
				onChange={(checked) => updateDraft({ sidebarShowScrollbar: checked })}
			/>
		</>
	);
}
