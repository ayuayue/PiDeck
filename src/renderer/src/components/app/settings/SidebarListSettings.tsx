import type { AppSettings } from "../../../../../shared/types";
import { DEFAULT_RECENT_PAGE_SIZE, DEFAULT_SESSION_PAGE_SIZE, MAX_SIDEBAR_PAGE_SIZE } from "../../../../../shared/sidebarPaging";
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
			{/* 聊天工作区隔离：默认关闭（所有聊天共用一个目录）；开启后新会话各用 chat-workspace/<sessionId>/ */}
			<SettingSwitchRow
				anchor="appearance-chat-per-session-workspace"
				title={t("settings.chatPerSessionWorkspace")}
				description={t("settings.chatPerSessionWorkspaceDesc")}
				checked={draft.chatPerSessionWorkspace === true}
				dirty={isDirty("chatPerSessionWorkspace")}
				dirtyLabel={t("settings.chatPerSessionWorkspace")}
				onChange={(checked) => updateDraft({ chatPerSessionWorkspace: checked })}
			/>
			{/* 会话列表「查看更多」步长：0 = 一次展开全部（侧栏无虚拟列表，步长过大时会长列表变慢） */}
			<SettingRow
				anchor="appearance-sidebar-session-page-size"
				title={
					<span className="inline-flex items-center gap-1.5">
						<DirtyMarker dirty={isDirty("sidebarSessionPageSize")} label={t("settings.sidebarSessionPageSize")} />
						{t("settings.sidebarSessionPageSize")}
					</span>
				}
				description={t("settings.sidebarSessionPageSizeDesc")}
			>
				<div className="flex items-center gap-2">
					<Input
						type="number"
						min={0}
						max={MAX_SIDEBAR_PAGE_SIZE}
						step={1}
						className="w-24"
						value={String(draft.sidebarSessionPageSize ?? DEFAULT_SESSION_PAGE_SIZE)}
						onChange={(event) => {
							const n = parseInt(event.target.value, 10);
							updateDraft({ sidebarSessionPageSize: Number.isFinite(n) ? Math.min(MAX_SIDEBAR_PAGE_SIZE, Math.max(0, n)) : DEFAULT_SESSION_PAGE_SIZE });
						}}
						aria-label={t("settings.sidebarSessionPageSize")}
					/>
					<span className="shrink-0 text-sm text-muted-foreground">{t("settings.sidebarPageSizeUnit")}</span>
				</div>
			</SettingRow>
			{/* 活动页「最近会话」「加载更多」步长：0 = 一次展开全部 */}
			<SettingRow
				anchor="appearance-sidebar-recent-page-size"
				title={
					<span className="inline-flex items-center gap-1.5">
						<DirtyMarker dirty={isDirty("sidebarRecentPageSize")} label={t("settings.sidebarRecentPageSize")} />
						{t("settings.sidebarRecentPageSize")}
					</span>
				}
				description={t("settings.sidebarRecentPageSizeDesc")}
			>
				<div className="flex items-center gap-2">
					<Input
						type="number"
						min={0}
						max={MAX_SIDEBAR_PAGE_SIZE}
						step={1}
						className="w-24"
						value={String(draft.sidebarRecentPageSize ?? DEFAULT_RECENT_PAGE_SIZE)}
						onChange={(event) => {
							const n = parseInt(event.target.value, 10);
							updateDraft({ sidebarRecentPageSize: Number.isFinite(n) ? Math.min(MAX_SIDEBAR_PAGE_SIZE, Math.max(0, n)) : DEFAULT_RECENT_PAGE_SIZE });
						}}
						aria-label={t("settings.sidebarRecentPageSize")}
					/>
					<span className="shrink-0 text-sm text-muted-foreground">{t("settings.sidebarPageSizeUnit")}</span>
				</div>
			</SettingRow>
			{/* 新建项目位置：默认底部（历史行为）；改成顶部后新添加的项目直接出现在列表最前 */}
			<SettingRow
				anchor="appearance-new-project-position"
				title={
					<>
						<span>{t("settings.newProjectPosition")}</span>
						<DirtyMarker dirty={isDirty("newProjectPosition")} label={t("settings.newProjectPosition")} />
					</>
				}
				description={t("settings.newProjectPositionDesc")}
			>
				<Select value={draft.newProjectPosition ?? "bottom"} onValueChange={(value) => updateDraft({ newProjectPosition: value as AppSettings["newProjectPosition"] })}>
					<SelectTrigger className="w-40">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="bottom">{t("settings.newProjectPositionBottom")}</SelectItem>
						<SelectItem value="top">{t("settings.newProjectPositionTop")}</SelectItem>
					</SelectContent>
				</Select>
			</SettingRow>
		</>
	);
}
