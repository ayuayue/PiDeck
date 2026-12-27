import { t, type TranslationKey } from "../../../i18n";

/**
 * 设置关闭确认里要指出「哪个 tab 的哪一项」，且**列出全部**变更项（不再是只点第一条）。
 * 字段按设置页从左到右、从上到下排列，而不是 dirty Set 的插入顺序——
 * 用户可能先改外观再改语言，但「常用设置」里的项更容易对上导航。
 */

export type SettingsUnsavedTabId = "common" | "phone" | "shortcuts" | "appearance" | "fileIcons" | "terminal" | "skillsediment" | "proxy" | "editors" | "git" | "dev" | "im" | "pet" | "notification" | "storage" | "usage" | "process" | "vision" | "imagegen" | "videogen" | "acp";

/** 单条变更项：tab 名 + 字段名（均为 i18n key，渲染时再翻译）。 */
export type SettingsUnsavedItem = {
	tabKey: TranslationKey;
	itemKey: TranslationKey;
};

export type SettingsUnsavedSummary = {
	/** 完整去重后的变更项列表（按设置页 tab/字段目录顺序）。 */
	items: SettingsUnsavedItem[];
	/** 变更项总数（恒等于 items.length）。 */
	totalCount: number;
};

type FieldCatalogEntry = {
	field: string;
	tab: SettingsUnsavedTabId;
	itemKey: TranslationKey;
};

const TAB_LABEL_KEYS: Record<SettingsUnsavedTabId, TranslationKey> = {
	common: "settings.tabs.common",
	shortcuts: "settings.tabs.shortcuts",
	appearance: "settings.tabs.appearance",
	fileIcons: "settings.tabs.fileIcons",
	terminal: "settings.tabs.terminal",
	skillsediment: "settings.tabs.skillsediment",
	proxy: "settings.tabs.proxy",
	phone: "settings.tabs.phone",
	editors: "settings.tabs.editors",
	git: "settings.tabs.git",
	dev: "settings.tabs.dev",
	im: "settings.tabs.im",
	pet: "settings.tabs.pet",
	notification: "settings.tabs.notification",
	storage: "settings.tabs.storage",
	usage: "settings.tabs.usage",
	process: "settings.tabs.process",
	vision: "settings.tabs.vision",
	imagegen: "settings.tabs.imagegen",
	videogen: "settings.tabs.videogen",
	acp: "settings.tabs.acp",
};

/**
 * 同一控件会同时改多个 AppSettings key 时合成一项，避免「Git 摘要模型」显示成两项。
 */
const FIELD_CATALOG: readonly FieldCatalogEntry[] = [
	{ field: "language", tab: "common", itemKey: "settings.language" },
	{ field: "shortcuts", tab: "shortcuts", itemKey: "settings.tabs.shortcuts" },
	{ field: "sessionTabOpenMode", tab: "common", itemKey: "settings.sessionTabOpenMode" },
	{ field: "scratchPadScope", tab: "common", itemKey: "settings.scratchPadScope" },
	{ field: "autoSessionTitle", tab: "common", itemKey: "settings.autoSessionTitle" },
	{ field: "tpsDisplayMode", tab: "common", itemKey: "settings.tpsDisplayMode" },
	{ field: "sendShortcut", tab: "common", itemKey: "settings.inputShortcut" },
	{ field: "defaultAgentBackend", tab: "common", itemKey: "settings.defaultAgentBackend" },
	{ field: "busySendDelivery", tab: "common", itemKey: "settings.busySendDelivery" },
	{ field: "linkOpenMode", tab: "common", itemKey: "settings.linkOpenMode" },
	{ field: "workspaceContentOpenMode", tab: "common", itemKey: "settings.workspaceContentOpenMode" },
	{ field: "expandInterimDuringStream", tab: "common", itemKey: "settings.expandInterimDuringStream" },
	{ field: "expandLatestProcessGroup", tab: "common", itemKey: "settings.expandLatestProcessGroup" },
	// 快捷消息不在这里：它存在独立配置文件、改完即时落盘，不属于本弹框的草案（见 QuickMessagesSetting）
	{ field: "idleAgentAutoRelease", tab: "common", itemKey: "settings.idleAgentAutoRelease" },
	{ field: "idleAgentKeepCount", tab: "common", itemKey: "settings.idleAgentKeepCount" },
	{ field: "idleAgentTimeoutMin", tab: "common", itemKey: "settings.idleAgentTimeoutMin" },
	{ field: "sessionAutoArchiveEnabled", tab: "common", itemKey: "settings.sessionAutoArchiveEnabled" },
	{ field: "sessionAutoArchiveOlderThanDays", tab: "common", itemKey: "settings.sessionAutoArchiveOlderThanDays" },
	{ field: "sessionAutoArchiveExcludePinned", tab: "common", itemKey: "settings.sessionAutoArchiveExcludePinned" },
	{ field: "terminalTheme", tab: "terminal", itemKey: "settings.terminal.theme" },
	{ field: "terminalFontSize", tab: "terminal", itemKey: "settings.terminal.fontSize" },
	{ field: "terminalFontFamily", tab: "terminal", itemKey: "settings.terminal.font" },
	{ field: "terminalPaddingY", tab: "terminal", itemKey: "settings.terminal.paddingY" },
	{ field: "terminalScrollback", tab: "terminal", itemKey: "settings.terminal.scrollback" },
	{ field: "terminalCursorStyle", tab: "terminal", itemKey: "settings.terminal.cursorStyle" },
	{ field: "terminalCursorBlink", tab: "terminal", itemKey: "settings.terminal.cursorBlink" },
	{ field: "terminalCopyOnSelect", tab: "terminal", itemKey: "settings.terminal.copyOnSelect" },
	{ field: "terminalConfirmClose", tab: "terminal", itemKey: "settings.terminal.confirmClose" },
	{ field: "terminalStartupCommand", tab: "terminal", itemKey: "settings.terminal.startupCommand" },
	{ field: "skillSediment", tab: "skillsediment", itemKey: "settings.tabs.skillsediment" },
	{ field: "enableNotifications", tab: "notification", itemKey: "settings.enableNotifications" },
	{ field: "askNotificationEnabled", tab: "notification", itemKey: "settings.askNotification" },
	{ field: "alertOnlyWhenUnfocused", tab: "notification", itemKey: "settings.alertOnlyWhenUnfocused" },
	{ field: "agentCountReminderEnabled", tab: "notification", itemKey: "settings.agentCountReminder" },
	{ field: "announcementNotificationEnabled", tab: "notification", itemKey: "settings.announcementNotification" },
	{ field: "toastDurationMs", tab: "notification", itemKey: "settings.toastDuration" },
	{ field: "startupWindowMode", tab: "common", itemKey: "settings.startupWindowMode" },
	{ field: "closeToTray", tab: "common", itemKey: "settings.closeToTray" },
	{ field: "singleInstance", tab: "common", itemKey: "settings.singleInstance" },

	{ field: "theme", tab: "appearance", itemKey: "settings.theme" },
	{ field: "themeScheduleLightStart", tab: "appearance", itemKey: "settings.themeScheduleRange" },
	{ field: "themeScheduleDarkStart", tab: "appearance", itemKey: "settings.themeScheduleRange" },
	{ field: "accent", tab: "appearance", itemKey: "settings.appearancePalette" },
	// 外观样式选择器只改形状（themeStyle），配色选择器改 themePalette + accent（配色自带主色）：
	// 颜色两项归并到同一摘要，形状单独一条
	{ field: "themeStyle", tab: "appearance", itemKey: "settings.appearanceStyle" },
	{ field: "themePalette", tab: "appearance", itemKey: "settings.appearancePalette" },
	{ field: "fileIconTheme", tab: "fileIcons", itemKey: "settings.fileIconTheme" },
	{ field: "fileIconSize", tab: "fileIcons", itemKey: "settings.fileIconSize" },
	// 自定义主题包快照与 themePalette 联动（应用即切 custom + 写快照），归并到同一摘要
	{ field: "customTheme", tab: "appearance", itemKey: "settings.sectionCustomThemes" },
	{ field: "backgroundImage", tab: "appearance", itemKey: "settings.backgroundImage" },
	{ field: "backgroundImageOpacity", tab: "appearance", itemKey: "settings.backgroundImage" },
	// 品牌自定义三项：都紧跟「主题与背景」里的 Logo 行（自定义图与风格联动，但不合并——图与风格各自可单独改）
	{ field: "logoStyle", tab: "appearance", itemKey: "settings.logoStyle" },
	{ field: "logoCustomImage", tab: "appearance", itemKey: "settings.logoCustomImage" },
	{ field: "appDisplayName", tab: "appearance", itemKey: "settings.appDisplayName" },
	{ field: "zoomFactor", tab: "appearance", itemKey: "settings.zoomFactor" },
	{ field: "fontSize", tab: "appearance", itemKey: "settings.fontSize" },
	{ field: "uiFontSize", tab: "appearance", itemKey: "settings.uiFontSize" },
	{ field: "tabBarFontSize", tab: "appearance", itemKey: "settings.tabBarFontSize" },
	{ field: "chatFontSize", tab: "appearance", itemKey: "settings.chatFontSize" },
	{ field: "chatLineHeight", tab: "appearance", itemKey: "settings.chatLineHeight" },
	{ field: "inputFontSize", tab: "appearance", itemKey: "settings.inputFontSize" },
	{ field: "fontFamilyBase", tab: "appearance", itemKey: "settings.fontFamilyBase" },
	{ field: "fontFamilyBaseCustom", tab: "appearance", itemKey: "settings.fontFamilyBaseCustomField" },
	{ field: "fontFamilyMono", tab: "appearance", itemKey: "settings.fontFamilyMono" },
	{ field: "fontFamilyMonoCustom", tab: "appearance", itemKey: "settings.fontFamilyMonoCustomField" },
	{ field: "chatContentWidthPct", tab: "appearance", itemKey: "settings.contentWidthPct" },
	{ field: "sessionStatusPlacement", tab: "appearance", itemKey: "settings.sessionStatusPlacement" },
	{ field: "scrollToLatestOnSend", tab: "appearance", itemKey: "settings.scrollToLatestOnSend" },
	{ field: "sidebarStickyGroupHeaders", tab: "appearance", itemKey: "settings.sidebarStickyGroupHeaders" },
	{ field: "sidebarShowScrollbar", tab: "appearance", itemKey: "settings.sidebarShowScrollbar" },
	{ field: "chatPerSessionWorkspace", tab: "appearance", itemKey: "settings.chatPerSessionWorkspace" },
	{ field: "sidebarSessionPageSize", tab: "appearance", itemKey: "settings.sidebarSessionPageSize" },
	{ field: "sidebarRecentPageSize", tab: "appearance", itemKey: "settings.sidebarRecentPageSize" },
	{ field: "newProjectPosition", tab: "appearance", itemKey: "settings.newProjectPosition" },
	{ field: "codeBlockWordWrap", tab: "appearance", itemKey: "settings.codeBlockWordWrap" },
	{ field: "reduceMotion", tab: "appearance", itemKey: "settings.reduceMotion" },
	{ field: "contentMaxWidth", tab: "appearance", itemKey: "settings.contentWidthPct" },
	{ field: "navigationMode", tab: "appearance", itemKey: "settings.navigationMode" },
	{ field: "sessionTabMaxWidth", tab: "appearance", itemKey: "settings.sessionTabMaxWidth" },
	{ field: "useNativeTitleBar", tab: "appearance", itemKey: "settings.nativeTitleBar" },
	{ field: "showNativeMenu", tab: "appearance", itemKey: "settings.nativeMenu" },
	// 功能模块开关组共用一个数组字段，关闭确认里合成一项
	{ field: "hiddenModules", tab: "appearance", itemKey: "settings.modules.title" },
	{ field: "liteMode", tab: "appearance", itemKey: "settings.liteMode.title" },
	// 输入框功能显示同理共用 hiddenComposerFeatures，合成一项
	{ field: "hiddenComposerFeatures", tab: "appearance", itemKey: "settings.composer.title" },

	{ field: "piProxyEnabled", tab: "proxy", itemKey: "settings.enablePiProxy" },
	{ field: "piProxyUrl", tab: "proxy", itemKey: "settings.proxyUrl" },
	{ field: "piProxyBypass", tab: "proxy", itemKey: "settings.proxyBypass" },
	{ field: "piProxyModels", tab: "proxy", itemKey: "settings.piProxyModels" },
	{ field: "desktopProxyEnabled", tab: "proxy", itemKey: "settings.enableDesktopProxy" },
	{ field: "desktopProxyUrl", tab: "proxy", itemKey: "settings.proxyUrl" },
	{ field: "desktopProxyBypass", tab: "proxy", itemKey: "settings.proxyBypass" },

	// 宠物字段块在新侧栏顺序中位于「扩展集成」簇（dev 置底之前），
	// 目录顺序需与 settingsTabLayout 的展示顺序保持一致，
	// 关闭确认才能正确点名用户在页面上最先看到的那一项。
	{ field: "petEnabled", tab: "pet", itemKey: "settings.pet.enable" },
	{ field: "petAlwaysOnTop", tab: "pet", itemKey: "settings.pet.alwaysOnTop" },
	{ field: "petPatrolEnabled", tab: "pet", itemKey: "settings.pet.patrol" },
	{ field: "petPatrolPauseMin", tab: "pet", itemKey: "settings.pet.patrolPause" },
	{ field: "petScale", tab: "pet", itemKey: "settings.pet.scale" },
	{ field: "petId", tab: "pet", itemKey: "settings.pet.choose" },

	// 通知设置 tab：系统通知三开关 + 声音提醒整块 soundAlert（目录顺序与 settingsTabLayout 一致）
	{ field: "soundAlert", tab: "notification", itemKey: "settings.sound.title" },

	{ field: "wslEnabled", tab: "dev", itemKey: "settings.piSource.label" },
	{ field: "wslDistro", tab: "dev", itemKey: "settings.wsl.distro" },
	{ field: "wslUser", tab: "dev", itemKey: "settings.wsl.user" },
	{ field: "customPiPath", tab: "dev", itemKey: "settings.customPiPath" },
	{ field: "dshRunnerNodePath", tab: "dev", itemKey: "settings.dshRunnerNode" },
	{ field: "autoDownloadUpdates", tab: "dev", itemKey: "settings.autoDownloadUpdates" },
	{ field: "catalogAutoUpdate", tab: "dev", itemKey: "settings.catalogAutoUpdate" },
	{ field: "rpcTimeout", tab: "dev", itemKey: "settings.rpcTimeout" },
	{ field: "maxEditorFileSizeMB", tab: "dev", itemKey: "settings.maxEditorFileSize" },
	{ field: "electronChromiumSandbox", tab: "dev", itemKey: "settings.electronSandbox" },
	{ field: "piRpcOffline", tab: "dev", itemKey: "settings.piRpcOffline" },
	{ field: "piRpcNoExtensions", tab: "dev", itemKey: "settings.piRpcNoExtensions" },
	{ field: "piRpcNoSkills", tab: "dev", itemKey: "settings.piRpcNoSkills" },
	{ field: "standbyRuntimeEnabled", tab: "dev", itemKey: "settings.standbyRuntimeEnabled" },
	{ field: "webServiceEnabled", tab: "phone", itemKey: "settings.enableWebService" },
	{ field: "webServiceHost", tab: "phone", itemKey: "settings.webServiceHost" },
	{ field: "webServicePort", tab: "phone", itemKey: "settings.webServicePort" },
	{ field: "webServiceRequiresAuth", tab: "phone", itemKey: "settings.webUseTokenAuth" },
	{ field: "externalEditors", tab: "editors", itemKey: "settings.sectionEditors" },
	// Git 区块原在常用设置，随独立 tab 挪到「开发者」簇（web/editors 之后、dev 之前）
	{ field: "enableGitManagement", tab: "git", itemKey: "settings.gitManagement" },
	{ field: "gitCommitMessageProvider", tab: "git", itemKey: "settings.gitCommitMessageModel" },
	{ field: "gitCommitMessageModel", tab: "git", itemKey: "settings.gitCommitMessageModel" },
	{ field: "favoriteModels", tab: "git", itemKey: "settings.gitCommitMessageModel" },
	{ field: "gitCommitMessagePrompt", tab: "git", itemKey: "settings.gitCommitMessagePrompt" },
	{ field: "developerDiagnostics", tab: "dev", itemKey: "settings.developerDiagnostics" },
	{ field: "telemetryEnabled", tab: "dev", itemKey: "settings.telemetry" },
];

const UNKNOWN_ITEM: FieldCatalogEntry = {
	field: "*",
	tab: "common",
	itemKey: "settings.unsavedUnknownItem",
};

function itemIdentity(tab: SettingsUnsavedTabId, itemKey: TranslationKey): string {
	return `${tab}\0${itemKey}`;
}

/**
 * 把 dirty 字段收成关闭确认要用的一条摘要。
 * visionDirty 不是 AppSettings 字段（写 pi-deck-vision.json），单独挂到视觉桥 tab。
 */
export function summarizeSettingsUnsavedChanges(input: { dirtyFields: Iterable<string>; visionDirty?: boolean; imageGenDirty?: boolean; videoGenDirty?: boolean; acpDirty?: boolean }): SettingsUnsavedSummary | null {
	const dirty = new Set(input.dirtyFields);
	const seen = new Set<string>();
	const items: Array<{ tab: SettingsUnsavedTabId; itemKey: TranslationKey }> = [];

	const push = (tab: SettingsUnsavedTabId, itemKey: TranslationKey) => {
		const id = itemIdentity(tab, itemKey);
		if (seen.has(id)) return;
		seen.add(id);
		items.push({ tab, itemKey });
	};

	for (const entry of FIELD_CATALOG) {
		if (!dirty.has(entry.field)) continue;
		dirty.delete(entry.field);
		push(entry.tab, entry.itemKey);
	}

	// 未建目录的内部字段（侧栏展开态等）不值得逐条点名，合成「其他选项」一项。
	if (dirty.size > 0) {
		push(UNKNOWN_ITEM.tab, UNKNOWN_ITEM.itemKey);
	}

	if (input.visionDirty) {
		push("vision", "settings.vision.section");
	}

	if (input.imageGenDirty) {
		push("imagegen", "settings.tabs.imagegen");
	}

	if (input.videoGenDirty) {
		push("videogen", "settings.tabs.videogen");
	}

	if (input.acpDirty) {
		push("acp", "settings.tabs.acp");
	}

	if (items.length === 0) return null;
	return {
		items: items.map((item) => ({
			tabKey: TAB_LABEL_KEYS[item.tab],
			itemKey: item.itemKey,
		})),
		totalCount: items.length,
	};
}

/** 左侧导航要打黄点的 tab：按字段目录归并，视觉桥草稿单独算 vision。 */
export function dirtySettingsTabIds(input: { dirtyFields: Iterable<string>; visionDirty?: boolean; imageGenDirty?: boolean; videoGenDirty?: boolean; acpDirty?: boolean }): Set<SettingsUnsavedTabId> {
	const dirty = new Set(input.dirtyFields);
	const tabs = new Set<SettingsUnsavedTabId>();
	for (const entry of FIELD_CATALOG) {
		if (dirty.has(entry.field)) tabs.add(entry.tab);
	}
	if (input.visionDirty) tabs.add("vision");
	if (input.imageGenDirty) tabs.add("imagegen");
	if (input.videoGenDirty) tabs.add("videogen");
	if (input.acpDirty) tabs.add("acp");
	return tabs;
}

export function formatSettingsUnsavedMessage(summary: SettingsUnsavedSummary | null, translate: typeof t = t): string {
	if (!summary || summary.items.length === 0) return translate("settings.unsavedMessage");
	const first = summary.items[0];
	const tab = translate(first.tabKey);
	const item = translate(first.itemKey);
	if (summary.totalCount <= 1) {
		return translate("settings.unsavedMessageDetail", { tab, item });
	}
	return translate("settings.unsavedMessageMore", {
		tab,
		item,
		count: summary.totalCount,
	});
}
