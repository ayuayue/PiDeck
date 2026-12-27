import type { SettingsTabId } from "../../../atoms";
import type { TranslationKey } from "../../../i18n";

/**
 * 设置页侧栏展示布局：tab 顺序 + 分组标题。仅影响导航呈现，不改变
 * SettingsTabId：深链、记忆位置与脏标记仍按 tab id 工作。
 */
export type SettingsTabLayoutEntry = {
	id: SettingsTabId;
	/** 簇首项的标题；隐藏该项时由可见性过滤顺延给下一项。 */
	groupLabel?: TranslationKey;
	/** 簇首项之前的分隔线；窄窗口横排导航也用它分组。 */
	dividerBefore?: boolean;
};

export const SETTINGS_TAB_LAYOUT: readonly SettingsTabLayoutEntry[] = [
	{ id: "common", groupLabel: "settings.group.basic" },
	{ id: "shortcuts" },
	{ id: "notification" },
	{ id: "appearance" },
	{ id: "fileIcons" },
	{ id: "terminal" },
	{ id: "memory" },
	{ id: "skillsediment" },
	{ id: "proxy" },
	{ id: "connections" },
	{ id: "im", dividerBefore: true, groupLabel: "settings.group.integrations" },
	{ id: "pet" },
	{ id: "vision" },
	{ id: "imagegen" },
	{ id: "videogen" },
	{ id: "acp" },
	{ id: "hostplugins" },
	{ id: "editors", dividerBefore: true, groupLabel: "settings.group.developer" },
	{ id: "git" },
	{ id: "dev", dividerBefore: true, groupLabel: "settings.group.maintenance" },
	{ id: "usage" },
	{ id: "process" },
	{ id: "storage" },
	{ id: "backup" },
];

/** 全部合法 tab id（顺序即展示顺序）：校验 localStorage 记忆值、防止旧版本残留值导致无高亮。 */
export const SETTINGS_TAB_IDS: readonly SettingsTabId[] = SETTINGS_TAB_LAYOUT.map((entry) => entry.id);

/**
 * 已下架的 tab：云同步功能尚未验证，先不暴露侧栏 / 命令面板 / 功能模块开关。
 * 代码、i18n 与深链类型保留，验证通过后把 id 放回 SETTINGS_TAB_LAYOUT 与
 * HIDEABLE_SETTINGS_TAB_IDS 即可；标题映射因此允许比布局多出这些 id。
 */
export const HIDDEN_SETTINGS_TAB_IDS: readonly SettingsTabId[] = ["cloudsync"];

/** 旧版把 Web 服务和手机配对记成独立 tab。读到这些值时统一落到「连接」。 */
export const RETIRED_SETTINGS_TAB_ALIASES: Readonly<Record<string, SettingsTabId>> = { web: "connections", phone: "connections" };

/**
 * 各 tab 的标题 i18n key。
 *
 * 与 SETTINGS_TAB_LAYOUT 放在同一份文件是刻意的：命令面板（Ctrl+P 搜设置项）
 * 与设置页侧栏必须展示同一套标题，两处各维护一份字符串迟早漂移成
 * 「命令面板搜到的名字和侧栏对不上」。SettingsModal 的 TAB_META 只保留图标，
 * 标题一律从这里取。
 */
export const SETTINGS_TAB_LABEL_KEYS: Record<SettingsTabId, TranslationKey> = {
	common: "settings.tabs.common",
	phone: "settings.tabs.phone",
	shortcuts: "settings.tabs.shortcuts",
	appearance: "settings.tabs.appearance",
	fileIcons: "settings.tabs.fileIcons",
	terminal: "settings.tabs.terminal",
	proxy: "settings.tabs.proxy",
	connections: "settings.tabs.connections",
	editors: "settings.tabs.editors",
	git: "settings.tabs.git",
	dev: "settings.tabs.dev",
	im: "settings.tabs.im",
	pet: "settings.tabs.pet",
	notification: "settings.tabs.notification",
	storage: "settings.tabs.storage",
	backup: "settings.tabs.backup",
	usage: "settings.tabs.usage",
	process: "settings.tabs.process",
	vision: "settings.tabs.vision",
	imagegen: "settings.tabs.imagegen",
	cloudsync: "settings.tabs.cloudsync",
	videogen: "settings.tabs.videogen",
	acp: "settings.tabs.acp",
	hostplugins: "settings.tabs.hostplugins",
	memory: "settings.tabs.memory",
	skillsediment: "settings.tabs.skillsediment",
};

/**
 * 各 tab 的搜索别名（中英同义、用户常用俗称），供命令面板模糊匹配命中。
 * 例如用户搜「代理」要能出「代理」tab，搜 "mcp"/"模型" 要能出配置管理对应页。
 */
export const SETTINGS_TAB_KEYWORDS: Record<SettingsTabId, readonly string[]> = {
	common: ["常用", "基础", "通用", "general", "基本设置"],
	phone: ["手机", "移动端", "扫码", "配对", "tailscale", "mobile", "android", "phone", "pair", "局域网", "web 服务", "浏览器", "lan", "webserver"],
	shortcuts: ["快捷键", "按键", "热键", "keybind", "hotkey", "shortcut"],
	appearance: ["外观", "主题", "深色", "浅色", "字体", "theme", "appearance", "dark"],
	fileIcons: ["图标", "文件图标", "文件logo", "logo", "图标主题", "icon", "icons", "file icon", "导入图标"],
	terminal: ["终端", "配色", "字体", "光标", "terminal", "console", "font", "shell"],
	proxy: ["代理", "网络", "proxy", "http proxy", "网络代理"],
	connections: ["连接", "手机", "移动端", "扫码", "配对", "电脑", "远程", "ssh", "远程连接", "主机", "connections", "remote", "host", "wsl", "mobile", "phone", "pair"],
	editors: ["外部编辑器", "vscode", "编辑器", "editor", "ide"],
	git: ["git", "版本控制", "提交", "commit", "分支", "branch"],
	dev: ["开发者", "调试", "dev", "developer", "debug"],
	im: ["外部连接", "飞书", "微信", "机器人", "im", "feishu", "lark", "wechat", "消息"],
	pet: ["桌面宠物", "宠物", "pet", "桌宠"],
	notification: ["通知", "提醒", "消息提示", "notification", "toast"],
	storage: ["缓存", "日志", "存储", "清理", "cache", "log", "storage"],
	backup: ["备份", "恢复", "配置备份", "backup", "restore", "导入导出"],
	usage: ["用量", "统计", "token", "花费", "usage", "statistics"],
	process: ["进程", "监控", "内存", "process", "monitor"],
	vision: ["视觉", "图片识别", "视觉桥", "vision", "multimodal"],
	imagegen: ["生图", "画图", "图片生成", "imagegen", "image"],
	cloudsync: ["云同步", "同步", "云盘", "备份", "网盘", "webdav", "s3", "github", "onedrive", "google drive", "cloud sync"],
	videogen: ["生视频", "视频生成", "videogen", "video"],
	acp: ["acp", "agent", "cli", "工具", "外部 agent", "gemini", "kimi", "claude code", "opencode"],
	hostplugins: ["插件", "宿主插件", "工作台插件", "plugin", "host plugin", "扩展安装", "pideck 插件"],
	memory: ["记忆", "长期记忆", "memory", "agent memory", "记忆条目", "记忆导出", "记忆导入", "session_search", "学习"],
	skillsediment: ["技能沉淀", "沉淀", "提案", "skill", "skills", "sediment", "skill sediment", "auto skill", "提案收件箱", "提炼技能"],
};
