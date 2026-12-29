import { Component, type ReactNode, type RefObject } from "react";
import { Activity, Bell, Bot, Brain, Brush, ChartColumnBig, Clapperboard, Cloud, DatabaseBackup, Eye, FileCode2, GitBranch, ImageIcon, Keyboard, Loader2, MessageSquare, Network, PawPrint, Plug, Puzzle, Settings2, Smartphone, Sparkles, TerminalSquare, Trash2, Wrench, X } from "lucide-react";
import type { SettingsPaneId, SettingsTabId } from "../../../atoms";
import { t, type TranslationKey } from "../../../i18n";
import type { AppInfo, AppSettings, PiCliUpdateResult, PiInstallation, PiInstallStatus, PiUpdateCheckResult, Project } from "../../../../../shared/types";
import { Button } from "../../ui-shadcn/button";
import { RETIRED_SETTINGS_TAB_ALIASES, SETTINGS_TAB_IDS, SETTINGS_TAB_LABEL_KEYS } from "./settingsTabLayout";

/** localStorage 键：设置页上次打开的 tab（重开弹窗时恢复位置，跨应用重启保留）。 */
export const SETTINGS_LAST_TAB_KEY = "pideck-settings-last-tab";

/** localStorage 键：设置窗口上次打开的顶层分区（系统设置/配置管理，重开时恢复位置）。 */
export const SETTINGS_LAST_PANE_KEY = "pideck-settings-last-pane";

/** 旧 settings.json 缺 hiddenModules 时的稳定空值：避免每次渲染新建数组让侧栏过滤 effect 空转。 */
export const NO_HIDDEN_MODULES: readonly string[] = [];

/** 读取上次打开的设置 tab；失效值回退 "common"。 */
export function loadLastSettingsTab(): SettingsTabId {
	try {
		const raw = localStorage.getItem(SETTINGS_LAST_TAB_KEY);
		const retired = raw ? RETIRED_SETTINGS_TAB_ALIASES[raw] : undefined;
		if (retired) return retired;
		if (raw && (SETTINGS_TAB_IDS as readonly string[]).includes(raw)) return raw as SettingsTabId;
	} catch {
		/* localStorage 不可用（隐私模式等）时静默失败 */
	}
	return "common";
}

/** 读取上次打开的顶层分区；无记录或值已失效时回退 "settings"。 */
export function loadLastSettingsPane(): SettingsPaneId {
	try {
		const raw = localStorage.getItem(SETTINGS_LAST_PANE_KEY);
		if (raw === "config") return "config";
	} catch {
		/* localStorage 不可用（隐私模式等）时静默失败 */
	}
	return "settings";
}

export type SettingsModalProps = {
	settings: AppSettings;
	piStatus: PiInstallStatus | null;
	piChecking: boolean;
	piInstallations: PiInstallation[];
	onChoosePiInstallation: (path: string) => void;
	onShellProbePiInstallations: () => void;
	shellProbingPiInstallations: boolean;
	/** 正在校验的安装路径（列表行内 loading）；由 hook 自持，不用 customPiPath 反推 */
	applyingPiInstallationPath: string | null;
	/** 进入 dev tab 时拉一次安装列表 */
	onRequestPiInstallations: () => void;
	/** 系统文件选择器挑 pi 可执行文件（稀有/自定义安装） */
	onBrowsePiPath: () => void;
	browsingPiPath: boolean;
	piProxyChecking: boolean;
	piProxyNotice: string;
	piProxyNoticeTone: "info" | "success" | "error";
	webServiceChanging: boolean;
	onRestartWebService: () => void;
	appInfo: AppInfo;
	/** 添加/编辑/移除用户自加的候选路径（列表内联表单驱动） */
	onAddPiCustomPath: (path: string) => Promise<void> | void;
	onUpdatePiCustomPath: (previousPath: string, nextPath: string) => Promise<void> | void;
	onRemovePiCustomPath: (path: string) => Promise<void> | void;
	updateChecking: boolean;
	piUpdating: boolean;
	piUpdateChecking: boolean;
	piUpdateCheck: PiUpdateCheckResult | null;
	piUpdateResult: PiCliUpdateResult | null;
	onCheckPi: () => void;
	onTestPiProxy: () => void;
	onCheckUpdate: () => void;
	/** 未自动下载时的手动下载（electron-updater downloadUpdate）。 */
	onDownloadUpdate: () => void;
	/** 重启并安装已下载的更新（electron-updater quitAndInstall）。 */
	onInstallUpdate: () => void;
	onCheckPiUpdate: () => void;
	onUpdatePi: () => void;
	onToggleDevTools: () => void;
	onRestartApp: () => void;
	onClearCheckFlag?: () => void;
	onOpenWebService: (url: string) => void;
	onClose: () => void;
	onChange: (patch: Partial<AppSettings>) => Promise<boolean>;
	/** 当前项目身份：项目资源操作只使用主进程登记的 id。 */
	projectId?: string;
	projects?: Project[];
	onSetProjectSkillSedimentAuto?: (project: Project, value: boolean | null) => Promise<void>;
	/** Chat workspace has no project resource scope. */
	projectKind?: Project["kind"];
	/** 当前项目名称：作用域选择器显示用。 */
	projectName?: string;
	/** 页面是否正在呈现（会话列页面 Tab 激活）：只由当前页面响应 Esc，失活时不抢键盘。 */
	active: boolean;
	/** 把「带未保存确认的关闭」交给 Tab 栏：关闭叉不能直接关 Tab（页面内有内存草稿）。 */
	closeRequestRef?: RefObject<(() => void) | null>;
};

/**
 * 设置弹框错误边界：渲染异常时保留可关闭的错误面板，避免整页白屏无法退出。
 * 面板留在页面内部（不用 Radix Dialog：页面失活时 hidden，而 Dialog 走 portal，
 * 隐藏容器里的 portal 仍会浮在全应用上）。
 */
export class SettingsModalErrorBoundary extends Component<{ onClose: () => void; children: ReactNode }, { error: Error | null }> {
	override state = { error: null as Error | null };

	static getDerivedStateFromError(error: Error) {
		return { error };
	}

	/** 重试：清掉错误重新渲染子树。懒加载 chunk 的失败结果被 React 缓存在模块级，重试无效时需走「刷新应用」。 */
	private readonly handleRetry = () => {
		this.setState({ error: null });
	};

	/** 刷新应用：懒加载 chunk 拉取失败只有整页刷新能可靠恢复（更新后旧 chunk 已被替换）。 */
	private readonly handleReload = () => {
		window.location.reload();
	};

	override render() {
		if (!this.state.error) return this.props.children;
		// 三大浏览器懒加载 chunk 拉取失败的报错文案（常见于应用更新 / dev 热更新后），给出针对性提示。
		const isChunkLoadError = /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i.test(this.state.error.message);
		// #115：错误兜底留在页面壳（与正常内容同构），关闭按钮直推送 onClose
		return (
			<div className="settings-modal flex min-h-0 flex-1 flex-col">
				<header className="flex shrink-0 flex-row items-center justify-between border-b border-border/40 px-4 py-3">
					<h2 className="text-base font-semibold leading-none">{t("settings.loadFailed")}</h2>
					<Button variant="ghost" size="icon" aria-label={t("common.close")} title={t("common.close")} onClick={this.props.onClose}>
						<X size={18} aria-hidden="true" />
					</Button>
				</header>
				{/* 不能套 .settings-layout：那是 196px 侧栏 + 内容的双列栅格，唯一子项会被挤进侧栏列（布局错位的根因） */}
				{/* scroll-ok: transient —— 设置面板：内容随交互生命周期结束，不是随数据增长的列表。 */}
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5" role="alert">
					<div className="config-diagnostic-card">
						<div>
							<strong>{t("settings.renderCrashed")}</strong>
							<span>{this.state.error.message}</span>
							<small>{isChunkLoadError ? t("settings.renderCrashedChunkHint") : t("settings.renderCrashedHelp")}</small>
						</div>
						<pre>{this.state.error.stack ?? this.state.error.message}</pre>
					</div>
					<div className="flex items-center justify-end gap-2">
						<Button type="button" variant="outline" onClick={this.handleRetry}>
							{t("app.renderErrorRetry")}
						</Button>
						<Button type="button" variant="default" onClick={this.handleReload}>
							{t("app.renderErrorReload")}
						</Button>
					</div>
				</div>
			</div>
		);
	}
}

/** tab chunk 加载占位：轻量居中提示，避免首次切到某 tab 时空白闪烁 */
export function SettingsTabLoading() {
	return (
		<div className="settings-panel grid min-w-0 min-h-40 place-items-center text-caption text-text-tertiary">
			<span className="flex items-center gap-2">
				<Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" />
				{t("common.loading")}
			</span>
		</div>
	);
}

/** 各 tab 图标元数据：label 渲染时经 t() 取值，标题 key 统一源自 settingsTabLayout.ts。 */
export const TAB_META: Record<SettingsTabId, { labelKey: TranslationKey; icon: ReactNode }> = {
	common: { labelKey: SETTINGS_TAB_LABEL_KEYS.common, icon: <Settings2 size={16} /> },
	shortcuts: { labelKey: SETTINGS_TAB_LABEL_KEYS.shortcuts, icon: <Keyboard size={16} /> },
	appearance: { labelKey: SETTINGS_TAB_LABEL_KEYS.appearance, icon: <Brush size={16} /> },
	terminal: { labelKey: SETTINGS_TAB_LABEL_KEYS.terminal, icon: <TerminalSquare size={16} /> },
	proxy: { labelKey: SETTINGS_TAB_LABEL_KEYS.proxy, icon: <Network size={16} /> },
	connections: { labelKey: SETTINGS_TAB_LABEL_KEYS.connections, icon: <Plug size={16} /> },
	phone: { labelKey: SETTINGS_TAB_LABEL_KEYS.phone, icon: <Smartphone size={16} /> },
	editors: { labelKey: SETTINGS_TAB_LABEL_KEYS.editors, icon: <FileCode2 size={16} /> },
	git: { labelKey: SETTINGS_TAB_LABEL_KEYS.git, icon: <GitBranch size={16} /> },
	dev: { labelKey: SETTINGS_TAB_LABEL_KEYS.dev, icon: <Wrench size={16} /> },
	im: { labelKey: SETTINGS_TAB_LABEL_KEYS.im, icon: <MessageSquare size={16} /> },
	pet: { labelKey: SETTINGS_TAB_LABEL_KEYS.pet, icon: <PawPrint size={16} /> },
	notification: { labelKey: SETTINGS_TAB_LABEL_KEYS.notification, icon: <Bell size={16} /> },
	storage: { labelKey: SETTINGS_TAB_LABEL_KEYS.storage, icon: <Trash2 size={16} /> },
	backup: { labelKey: SETTINGS_TAB_LABEL_KEYS.backup, icon: <DatabaseBackup size={16} /> },
	usage: { labelKey: SETTINGS_TAB_LABEL_KEYS.usage, icon: <ChartColumnBig size={16} /> },
	process: { labelKey: SETTINGS_TAB_LABEL_KEYS.process, icon: <Activity size={16} /> },
	vision: { labelKey: SETTINGS_TAB_LABEL_KEYS.vision, icon: <Eye size={16} /> },
	imagegen: { labelKey: SETTINGS_TAB_LABEL_KEYS.imagegen, icon: <ImageIcon size={16} /> },
	videogen: { labelKey: SETTINGS_TAB_LABEL_KEYS.videogen, icon: <Clapperboard size={16} /> },
	acp: { labelKey: SETTINGS_TAB_LABEL_KEYS.acp, icon: <Bot size={16} /> },
	hostplugins: { labelKey: SETTINGS_TAB_LABEL_KEYS.hostplugins, icon: <Puzzle size={16} /> },
	memory: { labelKey: SETTINGS_TAB_LABEL_KEYS.memory, icon: <Brain size={16} /> },
	skillsediment: { labelKey: SETTINGS_TAB_LABEL_KEYS.skillsediment, icon: <Sparkles size={16} /> },
	cloudsync: { labelKey: SETTINGS_TAB_LABEL_KEYS.cloudsync, icon: <Cloud size={16} /> },
};
