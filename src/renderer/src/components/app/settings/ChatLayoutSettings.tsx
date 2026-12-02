import type { AppSettings } from "../../../../../shared/types";
import { t } from "../../../i18n";
import { SettingsSection } from "./SettingsStorageTab";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui-shadcn/select";
import { DirtyMarker, SettingRow, SettingSwitchRow } from "./SettingRows";
import { SidebarListSettings } from "./SidebarListSettings";

/**
 * 外观设置 → 「聊天排版」分段（聊天内容宽度、会话状态位置、发送后回底、侧栏行为、代码块换行、减弱动效）。
 *
 * 从 AppearanceTab 就地搬出：AppearanceTab 是存量巨文件（只准降不准升），这一段又是纯粹
 * 「读草稿 → 写草稿」的展示逻辑，独立后改侧栏/排版设置不必再碰主题与字体代码。
 */
export function ChatLayoutSettings(props: { draft: AppSettings; updateDraft: (patch: Partial<AppSettings>) => void; isDirty: (field: keyof AppSettings) => boolean }) {
	const { draft, updateDraft, isDirty } = props;
	return (
		<SettingsSection id="settings-section-appearance-chat-layout" title={t("settings.sectionChatLayout")}>
			<SettingRow anchor="appearance-content-width" title={<span>{t("settings.contentWidthPct")}</span>} description={t("settings.contentWidthPctDesc")}>
				<div className="flex w-full items-center gap-2">
					<input type="range" min="60" max="100" step="1" value={draft.chatContentWidthPct} onChange={(event) => updateDraft({ chatContentWidthPct: parseInt(event.target.value) })} className="min-w-0 flex-1 accent-[var(--color-accent)]" aria-label={t("settings.contentWidthPct")} />
					<span className="min-w-8 shrink-0 text-right font-brand text-sm text-muted-foreground tabular-nums">{draft.chatContentWidthPct}%</span>
				</div>
			</SettingRow>
			{/* 会话状态（待办/修改文件/子代理）显示位置：右侧边栏下半区 / 输入框上方，二选一 */}
			<SettingRow
				anchor="appearance-session-status-placement"
				title={
					<>
						<span>{t("settings.sessionStatusPlacement")}</span>
						<DirtyMarker dirty={isDirty("sessionStatusPlacement")} label={t("settings.sessionStatusPlacement")} />
					</>
				}
				description={t("settings.sessionStatusPlacementDesc")}
			>
				<Select value={draft.sessionStatusPlacement} onValueChange={(value) => updateDraft({ sessionStatusPlacement: value as AppSettings["sessionStatusPlacement"] })}>
					<SelectTrigger className="w-40">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="sidebar">{t("settings.sessionStatusPlacementSidebar")}</SelectItem>
						<SelectItem value="composer">{t("settings.sessionStatusPlacementComposer")}</SelectItem>
					</SelectContent>
				</Select>
			</SettingRow>
			{/* 发送后回底：默认开启（历史行为），关掉后上翻读历史时发送不会被拽回底部 */}
			<SettingSwitchRow
				anchor="appearance-scroll-on-send"
				title={t("settings.scrollToLatestOnSend")}
				description={t("settings.scrollToLatestOnSendDesc")}
				checked={draft.scrollToLatestOnSend !== false}
				dirty={isDirty("scrollToLatestOnSend")}
				dirtyLabel={t("settings.scrollToLatestOnSend")}
				onChange={(checked) => updateDraft({ scrollToLatestOnSend: checked })}
			/>
			{/* 侧栏列表行为：分组标题栏冻结 / 滚动条 / 展开步长 / 新建项目位置（独立组件，避免本文件继续变长） */}
			<SidebarListSettings draft={draft} updateDraft={updateDraft} isDirty={isDirty} />
			{/* 会话内代码块换行：默认关闭 = 长行横滚（历史观感）；开启后长行在块内折行 */}
			<SettingSwitchRow
				anchor="appearance-code-block-wrap"
				title={t("settings.codeBlockWordWrap")}
				description={t("settings.codeBlockWordWrapDesc")}
				checked={draft.codeBlockWordWrap === true}
				dirty={isDirty("codeBlockWordWrap")}
				dirtyLabel={t("settings.codeBlockWordWrap")}
				onChange={(checked) => updateDraft({ codeBlockWordWrap: checked })}
			/>
			{/* 减弱动效：应用内开关，不依赖系统偏好上报（Electron 在部分平台不会把 macOS「减弱动态效果」传给 renderer） */}
			<SettingSwitchRow anchor="appearance-reduce-motion" title={t("settings.reduceMotion")} description={t("settings.reduceMotionDesc")} checked={draft.reduceMotion === true} dirty={isDirty("reduceMotion")} dirtyLabel={t("settings.reduceMotion")} onChange={(checked) => updateDraft({ reduceMotion: checked })} />
		</SettingsSection>
	);
}
