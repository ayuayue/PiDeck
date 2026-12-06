import { Component, Fragment, lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { getDefaultStore, useAtom, useAtomValue } from "jotai";
import { useSettingsCloseRisk } from "../../hooks/settings/useSettingsCloseRisk";
import { settingsFocusAtom, type SettingsPaneId, type SettingsSectionId, type SettingsTabId } from "../../atoms";
import { hasPendingUpdateAtom, updateStatusAtom } from "../../atoms/update-atoms";
import { useSettingsFocus } from "./settings/useSettingsFocus.ts";
import { Settings2, Network, Plug, Wrench, PawPrint, Bell, Trash2, Brush, Eye, ChartColumnBig, Activity, MessageSquare, ImageIcon, DatabaseBackup, Globe, FileCode2, GitBranch, Loader2, SlidersHorizontal, MonitorCog, Keyboard, TerminalSquare, X, Bot, Puzzle, Clapperboard, Cloud, Brain } from "lucide-react";
import { t, type TranslationKey } from "../../i18n";
import { applyAppearanceAttributes, type AppearanceSettings } from "../../themeAppearance";
import { applyCustomThemeTokens, applyFontSizeAttributes } from "../../hooks/appearance/useAppAppearance";
import { useRemoteFeatureAvailable } from "../../hooks/useRemoteFeatureAvailable";
import { applyRemoteGateToSettingsLayout, isRemoteEntryVisible } from "../../hooks/remoteFeatureVisibility";
import { Button } from "../ui-shadcn/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui-shadcn/tabs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui-shadcn/alert-dialog";
import { deepClone } from "../../utils/deepEqual";
import { buttonVariants } from "../ui-shadcn/button";
import { useVisionBridgeDraft } from "./settings/visionDraft.ts";
import { dirtySettingsTabIds, type SettingsUnsavedTabId } from "./settings/unsavedChangesSummary";
/** 空脏集合：draft 与基准是同一棵树时唯一可能的结果。复用同一实例，避免下游 memo 每次失效。 */
const NO_DIRTY_FIELDS: Set<string> = new Set<string>();
import { computeDirtyFields } from "./settings/settingsDirtyFields.ts";
import { SETTINGS_TAB_IDS, SETTINGS_TAB_LABEL_KEYS, SETTINGS_TAB_LAYOUT } from "./settings/settingsTabLayout";
import { SettingsSearchBox } from "./settings/SettingsSearchBox";
import { buildSettingsSearchEntries } from "./settings/settingsSearchEntries";
import type { SettingsSearchEntry } from "./settings/settingsSearch";
import { isSettingsTabHidden, resolveInitialSettingsTab, resolveVisibleSettingsTabs } from "./settings/settingsTabVisibility";
import { showNotice } from "../../utils/notice";
import { useGitModels } from "./settings/gitModels.ts";
import { formatSettingsUnsavedMessage, summarizeSettingsUnsavedChanges } from "./settings/unsavedChangesSummary.ts";
import { UpdateInstallUnsavedDialog } from "./settings/UpdateInstallUnsavedDialog.tsx";
import type { AppSettings, AppInfo, AvailableModel, PiInstallation, PiInstallStatus, PiUpdateCheckResult, PiCliUpdateResult, Project } from "../../../../shared/types";

// ── 各 tab 内容 lazy 加载：首开只下载壳 + 当前 tab 的 chunk（qrcode/表格/日志查看器等
//    重依赖随各自 tab 拆包），切换到某 tab 时才加载其 chunk（本地文件，秒级以内）。──
const CommonTab = lazy(() => import("./settings/CommonTab").then((m) => ({ default: m.CommonTab })));
const AgentMemoryTab = lazy(() => import("./settings/AgentMemoryTab").then((m) => ({ default: m.AgentMemoryTab })));
const ShortcutsTab = lazy(() => import("./settings/ShortcutsTab").then((m) => ({ default: m.ShortcutsTab })));
const AppearanceTab = lazy(() => import("./settings/AppearanceTab").then((m) => ({ default: m.AppearanceTab })));
const ProxyTab = lazy(() => import("./settings/ProxyTab").then((m) => ({ default: m.ProxyTab })));
const ConnectionsTab = lazy(() => import("./settings/ConnectionsTab").then((m) => ({ default: m.ConnectionsTab })));
const WebTab = lazy(() => import("./settings/WebTab").then((m) => ({ default: m.WebTab })));
const EditorsTab = lazy(() => import("./settings/EditorsTab").then((m) => ({ default: m.EditorsTab })));
const GitTab = lazy(() => import("./settings/GitTab").then((m) => ({ default: m.GitTab })));
const DevTab = lazy(() => import("./settings/DevTab").then((m) => ({ default: m.DevTab })));
const PetTab = lazy(() => import("./settings/PetTab").then((m) => ({ default: m.PetTab })));
const NotificationTab = lazy(() => import("./settings/NotificationTab").then((m) => ({ default: m.NotificationTab })));
const ImTab = lazy(() => import("./settings/ImTab").then((m) => ({ default: m.ImTab })));
const StorageTab = lazy(() => import("./settings/SettingsStorageTab").then((m) => ({ default: m.StorageTab })));
const BackupTab = lazy(() => import("./settings/SettingsBackupTab").then((m) => ({ default: m.BackupTab })));
const ProcessMetricsTab = lazy(() => import("./settings/ProcessMetricsTab").then((m) => ({ default: m.ProcessMetricsTab })));
const UsageStatsTab = lazy(() => import("./settings/UsageStatsTab").then((m) => ({ default: m.UsageStatsTab })));
const VisionBridgeSettingsTab = lazy(() => import("./settings/VisionBridgeSettingsTab").then((m) => ({ default: m.VisionBridgeSettingsTab })));
const ImageGenSettingsTab = lazy(() => import("./settings/ImageGenSettingsTab").then((m) => ({ default: m.ImageGenSettingsTab })));
const VideoGenSettingsTab = lazy(() => import("./settings/VideoGenSettingsTab").then((m) => ({ default: m.VideoGenSettingsTab })));
const CloudSyncSettingsTab = lazy(() => import("./settings/CloudSyncSettingsTab").then((m) => ({ default: m.CloudSyncSettingsTab })));
const AcpToolsTab = lazy(() => import("./settings/AcpToolsTab").then((m) => ({ default: m.AcpToolsTab })));
const HostPluginsTab = lazy(() => import("../../config/HostPluginsTab").then((m) => ({ default: m.HostPluginsTab })));
const TerminalTab = lazy(() => import("./settings/TerminalTab").then((m) => ({ default: m.TerminalTab })));

// 配置管理分区（pi 配置文件管理）作为独立 chunk 懒加载：首开设置窗口不加载 ConfigModal 数组。
const ConfigPane = lazy(() => import("../../ConfigModal").then((m) => ({ default: m.ConfigPane })));
import type { ConfigPaneHandle, ConfigPaneState } from "../../ConfigModal";

// DSH 配置（HOME / 审批 / 外部会话）只放配置管理，避免设置页再开一个重复 tab
// SettingsTabId 定义在 atoms，深链与侧栏共用同一套合法 tab；
// 展示顺序与分组分割线统一收敛在 settings/settingsTabLayout.ts。

/** localStorage 键：设置页上次打开的 tab（重开弹窗时恢复位置，跨应用重启保留）。 */
const SETTINGS_LAST_TAB_KEY = "pideck-settings-last-tab";

/** localStorage 键：设置窗口上次打开的顶层分区（系统设置/配置管理，重开时恢复位置）。 */
const SETTINGS_LAST_PANE_KEY = "pideck-settings-last-pane";

/** 旧 settings.json 缺 hiddenModules 时的稳定空值：避免每次渲染新建数组让侧栏过滤 effect 空转。 */
const NO_HIDDEN_MODULES: readonly string[] = [];

/**
 * 读取上次打开的设置 tab；localStorage 不可用、无记录或值已失效时回退默认值 "common"。
 * Radix Dialog 关闭会卸载内容，state 在每次打开时重建，因此需要从外部存储恢复。
 */
function loadLastSettingsTab(): SettingsTabId {
	try {
		const raw = localStorage.getItem(SETTINGS_LAST_TAB_KEY);
		if (raw && (SETTINGS_TAB_IDS as readonly string[]).includes(raw)) return raw as SettingsTabId;
	} catch {
		/* localStorage 不可用（隐私模式等）时静默失败 */
	}
	return "common";
}

/** 读取上次打开的顶层分区；无记录或值已失效时回退 "settings"。 */
function loadLastSettingsPane(): SettingsPaneId {
	try {
		const raw = localStorage.getItem(SETTINGS_LAST_PANE_KEY);
		if (raw === "config") return "config";
	} catch {
		/* localStorage 不可用（隐私模式等）时静默失败 */
	}
	return "settings";
}

type SettingsModalProps = {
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
	/** PiDeck 当前加载的全部项目（作用域下拉展示；Chat 项目除外）。 */
	projects?: Array<{ id: string; name: string; kind?: Project["kind"] }>;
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
class SettingsModalErrorBoundary extends Component<{ onClose: () => void; children: ReactNode }, { error: Error | null }> {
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
						<X size={18} strokeWidth={2.2} aria-hidden="true" />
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
function SettingsTabLoading() {
	return (
		<div className="settings-panel grid min-w-0 min-h-40 place-items-center text-caption text-text-tertiary">
			<span className="flex items-center gap-2">
				<Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" />
				{t("common.loading")}
			</span>
		</div>
	);
}

/**
 * 设置弹框。memo + SettingsFeatureRoot 内稳定 props：
 * App 根组件重渲染（如 agent 流式输出）不会连带重渲染整个设置页。
 */
export const SettingsModal = memo(function SettingsModal(props: SettingsModalProps) {
	return (
		<SettingsModalErrorBoundary onClose={props.onClose}>
			<SettingsModalContent {...props} />
		</SettingsModalErrorBoundary>
	);
});

/**
 * 各 tab 的图标元数据：label 渲染时经 t() 取当前语言文案（不能模块级求值，
 * 否则语言切换后不生效）；展示顺序与分割线由 SETTINGS_TAB_LAYOUT 决定，
 * 标题 i18n key 由 SETTINGS_TAB_LABEL_KEYS 提供（命令面板 Ctrl+P 搜设置项时
 * 复用同一份 key，见 settingsTabLayout.ts）。
 */
const TAB_META: Record<SettingsTabId, { labelKey: TranslationKey; icon: ReactNode }> = {
	common: { labelKey: SETTINGS_TAB_LABEL_KEYS.common, icon: <Settings2 size={16} /> },
	shortcuts: { labelKey: SETTINGS_TAB_LABEL_KEYS.shortcuts, icon: <Keyboard size={16} /> },
	appearance: { labelKey: SETTINGS_TAB_LABEL_KEYS.appearance, icon: <Brush size={16} /> },
	terminal: { labelKey: SETTINGS_TAB_LABEL_KEYS.terminal, icon: <TerminalSquare size={16} /> },
	proxy: { labelKey: SETTINGS_TAB_LABEL_KEYS.proxy, icon: <Network size={16} /> },
	connections: { labelKey: SETTINGS_TAB_LABEL_KEYS.connections, icon: <Plug size={16} /> },
	web: { labelKey: SETTINGS_TAB_LABEL_KEYS.web, icon: <Globe size={16} /> },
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
	cloudsync: { labelKey: SETTINGS_TAB_LABEL_KEYS.cloudsync, icon: <Cloud size={16} /> },
};

/**
 * 设置弹框壳：只持有跨 tab 共享状态（草稿/脏标记/视觉桥/重置信号）与 Tabs 导航，
 * 各 tab 内容拆为独立 memo 组件（settings/*Tab.tsx），切换 tab 只挂载目标 tab。
 */
function SettingsModalContent(props: SettingsModalProps) {
	// 首开设置页耗时归属：本函数首次执行 → effect 提交。e2e 读 window.__settingsMountMs。
	const mountStarted = useRef(performance.now());
	const mountReported = useRef(false);
	useEffect(() => {
		if (mountReported.current) return;
		mountReported.current = true;
		(window as unknown as Record<string, unknown>).__settingsMountMs = Math.round(performance.now() - mountStarted.current);
	}, []);
	// 弹窗每次打开都会重新挂载（Radix Dialog 关闭即卸载内容）。
	// 深链（如 Git「去设置」）优先于上次记住的 tab，否则会停在外观/开发等其它页。
	const hasPendingUpdate = useAtomValue(hasPendingUpdateAtom);
	const updateStatus = useAtomValue(updateStatusAtom);
	const isManualUpdateDelivery = updateStatus?.deliveryMode === "manual";
	// 开弹窗时的隐藏模块快照只用于算初始 tab；侧栏过滤读草稿（下方 draftSettings.hiddenModules），开关一切即预览。
	const [activeTab, setActiveTab] = useState<SettingsTabId>(() => resolveInitialSettingsTab(getDefaultStore().get(settingsFocusAtom)?.tab, loadLastSettingsTab(), props.settings.hiddenModules ?? NO_HIDDEN_MODULES));
	/**
	 * 本次弹窗内临时显示的已隐藏 tab：深链（Git「去设置」、命令面板「已隐藏，点击显示」）
	 * 指向隐藏 tab 时不阻断也不改持久化，只让它在侧栏临时出现；弹窗关闭即失效。
	 */
	const [revealedTabs, setRevealedTabs] = useState<ReadonlySet<SettingsTabId>>(() => new Set());
	const persistTab = useCallback((tab: SettingsTabId) => {
		try {
			localStorage.setItem(SETTINGS_LAST_TAB_KEY, tab);
		} catch {
			/* localStorage 不可用时只影响本次记忆 */
		}
	}, []);
	const persistPane = useCallback((value: SettingsPaneId) => {
		try {
			localStorage.setItem(SETTINGS_LAST_PANE_KEY, value);
		} catch {
			/* localStorage 不可用时只影响本次记忆 */
		}
	}, []);
	// 顶层分区（系统设置 / 配置管理）：重开时恢复上次位置；深链（侧栏「配置管理」）优先
	const [pane, setPane] = useState<SettingsPaneId>(() => {
		const target = getDefaultStore().get(settingsFocusAtom);
		return target?.pane === "config" ? "config" : loadLastSettingsPane();
	});
	// 深链：窗口已在打开状态时点侧栏「配置管理」→ 切到配置管理分区。
	// 本 effect 定义在 useSettingsFocus 之前（其 effect 会消费并清空 focus），保证先读到带 pane 的焦点。
	const [focusPaneTarget] = useAtom(settingsFocusAtom);
	// 深链的配置分页/供应商定位：快照进本地 state（focus atom 随后会被 useSettingsFocus 清空，
	// 配置分区深链「圆球 → 去配置用量」需要在整个设置会话期间保持可投递给 ConfigPane）。
	const [configFocus, setConfigFocus] = useState<{ configTab?: "models" | "auth" | "settings" | "trust" | "mcp" | "raw"; provider?: string; backendPane?: "dsh" | "pi" } | null>(() => {
		const target = getDefaultStore().get(settingsFocusAtom);
		return target?.pane === "config" ? { configTab: target.configTab, provider: target.provider, backendPane: target.backendPane } : null;
	});
	useEffect(() => {
		if (focusPaneTarget?.pane === "config") {
			setPane("config");
			setConfigFocus({ configTab: focusPaneTarget.configTab, provider: focusPaneTarget.provider, backendPane: focusPaneTarget.backendPane });
		}
	}, [focusPaneTarget]);
	useSettingsFocus(activeTab, setActiveTab, persistTab);
	// ── 全局设置草稿：进入弹框时快照 props.settings，所有修改在 draft 上操作，保存时统一提交 ──
	// 打开设置即快照：**只克隆一次**，draft 与初始基准共享同一棵刚克隆的树。
	// 为什么安全：draft 的所有写入都走 updateDraft 的不可变展开，app/settings/* 里没有
	// `draft.x.y = ...` 的原地赋值（grep 可复核），所以基准不会被后续编辑污染；
	// saveAll 会推进基准，reset 会重新克隆。
	// 为什么值得：props.settings 有几十个键，deepClone 是深度遍历；旧实现同一棵树克隆两次，
	// 首次打开设置页的同步工作里有一半是重复的。
	const initialSnapshotRef = useRef<AppSettings | null>(null);
	if (initialSnapshotRef.current === null) initialSnapshotRef.current = deepClone(props.settings);
	const [draftSettings, setDraftSettings] = useState<AppSettings>(() => initialSnapshotRef.current as AppSettings);
	/** 打开弹框时的原始设置快照（磁盘基准），用于取消回退与脏检测对比。 */
	const baseSnapshotRef = useRef<AppSettings>(initialSnapshotRef.current as AppSettings);
	// baseSnapshotRef 是 ref（lint 规范不入 useMemo 依赖），saveAll 推进基准后 draftSettings
	// 引用不变，dirtyFields useMemo 会返回缓存的旧非空集合 → 保存后关闭仍误报"有未保存"。
	// baselineToken 在基准被推进时 bump，让 useMemo 重算为空集。
	const [baselineToken, setBaselineToken] = useState(0);
	/**
	 * 脏字段 = 草稿与基准快照的真实差异（deepEqual），不再用「touched 集合」记录。
	 * 好处：改回原值即自动摘掉脏标记，关闭确认 / 左侧黄点 / 保存按钮只反映真实未保存改动。
	 * 遍历键并集（computeDirtyFields）而非仅草稿键，避免漏掉「字段被删除」的差异。
	 */
	const dirtyFields = useMemo(
		() =>
			// 打开设置的那一刻 draft 与基准是同一棵树（见上方 initialSnapshotRef），不可能有脏字段。
			// 直接短路，省掉一次对所有设置字段的深比较——这是首次打开设置页最大的一块同步工作之一。
			// 保存推进基准后两者仍是同一棵树（baseSnapshotRef = draft），同样成立。
			draftSettings === baseSnapshotRef.current
				? NO_DIRTY_FIELDS
				: computeDirtyFields(draftSettings as Record<string, unknown>, baseSnapshotRef.current as Record<string, unknown>),
		[draftSettings, baselineToken],
	);
	// ── 视觉桥草稿：独立于全局设置（写 pi-deck-vision.json，走独立 IPC），脏标记/保存/取消由弹框统一管理 ──
	const visionDraft = useVisionBridgeDraft();
	// ── 生图草稿：独立文件 userData/imagegen.json，不属于 pi/dsh，放在设置页统一管理 ──
	const imageGenRef = useRef<{ save: () => Promise<boolean> } | null>(null);
	const [imageGenDirty, setImageGenDirty] = useState(false);
	const handleImageGenDirtyChange = useCallback((dirty: boolean) => setImageGenDirty(dirty), []);
	// ── 生视频草稿：独立文件 userData/videogen.json，保存链与生图一致（ref.save + 脏标记） ──
	const videoGenRef = useRef<{ save: () => Promise<boolean> } | null>(null);
	const [videoGenDirty, setVideoGenDirty] = useState(false);
	const handleVideoGenDirtyChange = useCallback((dirty: boolean) => setVideoGenDirty(dirty), []);
	const acpToolsRef = useRef<{ save: () => Promise<boolean> } | null>(null);
	const [acpDirty, setAcpDirty] = useState(false);
	const handleAcpDirtyChange = useCallback((dirty: boolean) => setAcpDirty(dirty), []);
	// 首次访问后保挂载：hidden 本身无法阻止 Radix 卸载草稿与保存 ref。
	const [acpVisited, setAcpVisited] = useState(activeTab === "acp");
	useEffect(() => {
		if (activeTab === "acp") setAcpVisited(true);
	}, [activeTab]);
	// 快捷键存在冲突等非法状态时禁用保存（ShortcutsTab 上报，见 saveAll 按钮）
	const [shortcutsInvalid, setShortcutsInvalid] = useState(false);
	const handleShortcutsInvalidChange = useCallback((invalid: boolean) => setShortcutsInvalid(invalid), []);
	const [settingsSaving, setSettingsSaving] = useState(false);
	// 左侧导航黄点来源：与关闭确认同一套字段目录，避免两处口径不一致
	const dirtyTabIds = useMemo(() => dirtySettingsTabIds({ dirtyFields, visionDirty: visionDraft.dirty, imageGenDirty, videoGenDirty, acpDirty }), [dirtyFields, visionDraft.dirty, imageGenDirty, videoGenDirty, acpDirty]);
	/** 各 tab 的局部编辑态（WSL 输入/Web 端口/宠物预览模式）在取消时通过递增信号重置 */
	const [devTabResetKey, setDevTabResetKey] = useState(0);
	const [webTabResetKey, setWebTabResetKey] = useState(0);
	const [petTabResetKey, setPetTabResetKey] = useState(0);

	/** 更新草稿；脏字段由 useMemo 按真实差异推导，无需手动登记（改回原值自动变干净）。 */
	const updateDraft = useCallback((patch: Partial<AppSettings>) => {
		setDraftSettings((prev) => ({ ...prev, ...patch }));
	}, []);

	/**
	 * 把 WSL 相关字段的草稿差异先落盘（检测环境前必须调用）。
	 * 主进程 piCheck 读的是持久化设置；用户刚在草稿里切了 WSL 来源/发行版/用户名还没点
	 * 「保存」时，主进程会拿旧配置执行——wslEnabled=false 时 Linux 路径被当 Windows 文件
	 * 启动必然 ENOENT，表现为「校验失败：无法运行 pi CLI」。
	 * 只提交这几个字段并推进对应基准，其余草稿字段的脏标记保持原样。
	 */
	const commitWslDraftFields = useCallback(
		async (extra?: Partial<AppSettings>): Promise<boolean> => {
			const wslKeys = ["wslEnabled", "wslDistro", "wslUser"] as const;
			// extra：调用方刚 setState、本渲染闭包还读不到的立即值（如刚验证完的 wslUser），优先级高于草稿。
			const patch: Partial<AppSettings> = { ...extra };
			for (const key of wslKeys) {
				if (dirtyFields.has(key)) {
					(patch as Record<string, unknown>)[key] = draftSettings[key];
				}
			}
			if (Object.keys(patch).length === 0) return true;
			const ok = await props.onChange(patch).catch(() => false);
			if (ok) {
				baseSnapshotRef.current = { ...baseSnapshotRef.current, ...deepClone(patch) };
				setBaselineToken((v) => v + 1);
			}
			return ok;
		},
		[draftSettings, dirtyFields, props.onChange],
	);

	// 外观实时预览：草稿中明暗/外观主题/主色变化时立即写入 <html> 的 data-* 属性，
	// 与 App.tsx 的持久化应用共用 applyAppearanceAttributes（见 themeAppearance.ts）。
	// 保存后由 App 的 settings effect 接管；取消时在 cancelAll 里回滚回 baseSnapshot。
	useEffect(() => {
		const media = window.matchMedia?.("(prefers-color-scheme: dark)");
		const root = document.documentElement;
		applyAppearanceAttributes(root, draftSettings as AppearanceSettings, Boolean(media?.matches));
		// 自定义主题包快照同样实时预览：与 App 的 useAppAppearance 共用注入实现
		// （data-theme 先由 applyAppearanceAttributes 写好，再按当前亮暗选档注入）。
		applyCustomThemeTokens(root, draftSettings, root.dataset.theme === "dark");
	}, [draftSettings.theme, draftSettings.themeScheduleLightStart, draftSettings.themeScheduleDarkStart, draftSettings.themeStyle, draftSettings.themePalette, draftSettings.accent, draftSettings.customTheme, draftSettings.customThemeOverrides]);

	// 字号档位实时预览：与上方主题色预览同理，草稿变化立即写入 <html> dataset（含 Tab 栏字号）。
	// 此前字号不预览，弹窗内选档位界面毫无反应，用户以为设置无效（v0.7.8 发布前用户反馈）；
	// 保存后由 App 的 useAppAppearance 接管（两处共用 applyFontSizeAttributes，回落链一致）；
	// 取消/放弃时在 restoreAppearanceFromSnapshot 里回滚回快照。
	useEffect(() => {
		applyFontSizeAttributes(document.documentElement, draftSettings);
	}, [draftSettings.fontSize, draftSettings.uiFontSize, draftSettings.tabBarFontSize, draftSettings.chatFontSize, draftSettings.inputFontSize]);

	/** 检查指定字段在草稿中是否已被修改（与基准快照真实差异比较）。 */
	const isDirty = useCallback(
		(field: keyof AppSettings): boolean => {
			return dirtyFields.has(String(field));
		},
		[dirtyFields],
	);

	/** 把 <html> 的 data-* 外观属性还原为打开弹窗时的快照（App 的 settings effect
	 *  只在 settings 实际变化时重跑，取消/放弃不触发，必须在这里显式恢复预览）。 */
	const restoreAppearanceFromSnapshot = useCallback(() => {
		const media = window.matchMedia?.("(prefers-color-scheme: dark)");
		const root = document.documentElement;
		applyAppearanceAttributes(root, baseSnapshotRef.current as AppearanceSettings, Boolean(media?.matches));
		// 字号档位同样回滚：字号预览直接写 dataset，不恢复会残留草稿档位
		applyFontSizeAttributes(root, baseSnapshotRef.current);
		// 自定义主题 token 同步回滚到快照（否则草稿预览的 inline 变量残留）
		applyCustomThemeTokens(root, baseSnapshotRef.current, root.dataset.theme === "dark");
	}, []);

	/** 保存全局差异及独立草稿；空 patch 仍提交以反馈保存结果。 */
	const saveAllDrafts = async (): Promise<boolean> => {
		let ok = true;
		const patch: Partial<AppSettings> = {};
		for (const key of dirtyFields) {
			(patch as Record<string, unknown>)[key] = (draftSettings as Record<string, unknown>)[key];
		}
		// 需要等持久化结果再推进基准；更新安装会马上退出，不能让异步写入被进程终止。
		const settingsOk = await props.onChange(patch).catch(() => false);
		ok = ok && settingsOk;
		if (settingsOk) {
			baseSnapshotRef.current = deepClone(draftSettings);
			// 推进 ref 基准后显式使脏字段缓存失效，避免保存后关闭误报未保存。
			setBaselineToken((v) => v + 1);
		}
		if (visionDraft.dirty) {
			// 视觉桥保存失败（如 API Key 缺失/接口不可达）时保留脏标记，头部按钮可重试
			const visionOk = await visionDraft.save();
			ok = ok && visionOk;
		}
		if (imageGenDirty) {
			const imageGenOk = (await imageGenRef.current?.save()) ?? false;
			ok = ok && imageGenOk;
		}
		if (videoGenDirty) {
			// 校验失败（必填缺失）时子组件返回 false，保留脏标记供用户修正后重试
			const videoGenOk = (await videoGenRef.current?.save()) ?? false;
			ok = ok && videoGenOk;
		}
		if (acpDirty) {
			const acpOk = (await acpToolsRef.current?.save()) ?? false;
			ok = ok && acpOk;
		}
		return ok;
	};

	// 保存尚未结算时保持明确的忙碌态，避免重复提交和「点保存后立即关闭」误报未保存。
	const saveAll = async (): Promise<boolean> => {
		if (settingsSaving) return false;
		setSettingsSaving(true);
		try {
			return await saveAllDrafts();
		} finally {
			setSettingsSaving(false);
		}
	};

	/** 取消全部修改：将草稿回退到初始快照，丢弃所有未保存变更（含视觉桥/生图草稿与各 tab 局部编辑态） */
	const cancelAll = () => {
		setDraftSettings(deepClone(baseSnapshotRef.current));
		restoreAppearanceFromSnapshot();
		visionDraft.reset();
		setPerAreaFontSize(baseSnapshotRef.current.uiFontSize !== null || baseSnapshotRef.current.tabBarFontSize !== null || baseSnapshotRef.current.chatFontSize !== null || baseSnapshotRef.current.inputFontSize !== null);
		// tab 局部编辑态（WSL 输入、Web 端口、宠物预览）由各自 tab 监听信号重置
		setDevTabResetKey((k) => k + 1);
		setWebTabResetKey((k) => k + 1);
		setPetTabResetKey((k) => k + 1);
	};

	// ── 配置管理分区（ConfigPane）标题栏状态：保存禁用 / 黄点 / 确认清单由嵌入分区上报 ──
	const configPaneRef = useRef<ConfigPaneHandle>(null);
	const [configPaneState, setConfigPaneState] = useState<ConfigPaneState>({
		saving: false,
		hasDirty: false,
		exportImportAllowed: true,
		unsaved: { totalCount: 0, items: [] },
	});
	const handleConfigPaneStateChange = useCallback((state: ConfigPaneState) => setConfigPaneState(state), []);
	/** 当前顶层分区是否为「配置管理」（标题栏按钮/关闭确认都按此切换）。 */
	const isConfigPane = pane === "config";

	// 生图 tab 的取消：脏标记由子组件内部管理，取消时不主动重置（下次打开重新加载）；
	// 若需强制重置可在子组件暴露 reset 方法，这里仅确保关闭流程不遗漏生图脏检查

	// ConfigPane 与独立设置草稿共用关闭/安装保护，后台页面也需汇总。
	const hasIndependentDraftsDirty = visionDraft.dirty || imageGenDirty || videoGenDirty || acpDirty;
	const hasUnsavedChanges = dirtyFields.size > 0 || hasIndependentDraftsDirty || configPaneState.hasDirty;
	useSettingsCloseRisk(hasUnsavedChanges || settingsSaving || configPaneState.saving);
	const handleClose = () => {
		if (settingsSaving || configPaneState.saving) return;
		if (hasUnsavedChanges) {
			setCloseConfirmOpen(true);
		} else {
			props.onClose();
		}
	};

	/** 保存关闭/安装前的全部脏来源；任一来源失败时保留弹窗和草稿供用户重试。 */
	const savePendingChanges = async (): Promise<boolean> => {
		const settingsDirty = dirtyFields.size > 0 || hasIndependentDraftsDirty;
		const settingsOk = settingsDirty ? await saveAll() : true;
		const configOk = configPaneState.hasDirty ? ((await configPaneRef.current?.saveAllDirty()) ?? false) : true;
		return settingsOk && configOk;
	};

	/** 关闭确认弹框时选择保存并关闭：系统设置与配置管理的脏来源都保存成功才关闭。 */
	const handleSaveAndClose = async () => {
		setCloseConfirmOpen(false);
		if (await savePendingChanges()) props.onClose();
	};

	/** 放弃修改时，外观实时预览已写入 <html>，需显式回滚为快照值。 */
	const discardPendingChanges = () => {
		restoreAppearanceFromSnapshot();
	};

	/** 关闭确认弹框时选择放弃更改。 */
	const handleDiscardAndClose = () => {
		setCloseConfirmOpen(false);
		discardPendingChanges();
		props.onClose();
	};

	const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
	const [installConfirmOpen, setInstallConfirmOpen] = useState(false);

	/** 页面根节点：从侧栏点进来时把焦点交给它，否则 Tab 键仍在侧栏里走，进不了刚打开的设置页。 */
	const pageRef = useRef<HTMLDivElement>(null);
	const wasActiveRef = useRef(false);
	useEffect(() => {
		// 弹框时代焦点由 Radix 的 focus trap 接管；页面化后需自己补上。
		if (props.active && !wasActiveRef.current) pageRef.current?.focus();
		wasActiveRef.current = props.active;
	}, [props.active]);

	// Tab 栏的关闭叉不能直接关 Tab：页面里可能有未保存草稿，先交给这里跑确认流程。
	const closeRequestRef = props.closeRequestRef;
	useEffect(() => {
		if (!closeRequestRef) return;
		closeRequestRef.current = handleClose;
		return () => {
			closeRequestRef.current = null;
		};
	}, [closeRequestRef, handleClose]);

	/** 安装会终止进程；任何内存草稿都必须先由用户保存或明确放弃。manual 只是打开安装包，不退出应用。 */
	const handleInstallUpdate = () => {
		if (isManualUpdateDelivery) {
			props.onInstallUpdate();
			return;
		}
		if (hasUnsavedChanges) {
			setInstallConfirmOpen(true);
			return;
		}
		props.onInstallUpdate();
	};

	const handleSaveAndInstall = async () => {
		setInstallConfirmOpen(false);
		if (!(await savePendingChanges())) return;
		props.onClose();
		props.onInstallUpdate();
	};

	const handleDiscardAndInstall = () => {
		setInstallConfirmOpen(false);
		discardPendingChanges();
		props.onClose();
		props.onInstallUpdate();
	};

	const [perAreaFontSize, setPerAreaFontSize] = useState(draftSettings.uiFontSize !== null || draftSettings.tabBarFontSize !== null || draftSettings.chatFontSize !== null || draftSettings.inputFontSize !== null);

	// Git 摘要模型列表与会话 Command 选择器共用 pi --list-models 数据源。
	const { gitModels, report: gitModelsReport, refreshing: gitModelsRefreshing, reload: reloadGitModels, gitModelPickerOpen, openPicker: openGitModelPicker, closePicker: closeGitModelPicker } = useGitModels();

	/** 选择提交信息模型：写入草稿并关闭选择器 */
	const handlePickGitModel = useCallback(
		(model: AvailableModel) => {
			updateDraft({
				gitCommitMessageProvider: model.provider,
				gitCommitMessageModel: model.id,
			});
			closeGitModelPicker();
		},
		[updateDraft, closeGitModelPicker],
	);

	/** 收藏/取消收藏提交信息模型 */
	const handleToggleGitModelFavorite = useCallback(
		(provider: string, modelId: string) => {
			const key = `${provider}/${modelId}`;
			const favorites = draftSettings.favoriteModels ?? [];
			updateDraft({
				favoriteModels: favorites.includes(key) ? favorites.filter((item) => item !== key) : [...favorites, key],
			});
		},
		[draftSettings.favoriteModels, updateDraft],
	);

	// 侧栏条目 = 布局模块定义的顺序/分组边界，经隐藏模块过滤（按草稿，开关即预览），再拼上面的图标文案元数据。
	// 「连接」tab 装的是远端（SSH）主机，受通道门禁约束：正式包（stable）不提供远端能力，
	// 这个 tab 直接从布局里拿掉——不给入口比给了再报「未启用」更符合「正式包不提这个」。
	const remoteAvailable = useRemoteFeatureAvailable();
	const settingsLayout = useMemo(() => applyRemoteGateToSettingsLayout(SETTINGS_TAB_LAYOUT, remoteAvailable), [remoteAvailable]);
	const hiddenModules = draftSettings.hiddenModules ?? NO_HIDDEN_MODULES;
	const tabs = resolveVisibleSettingsTabs(hiddenModules, revealedTabs, settingsLayout).map((entry) => ({
		id: entry.id,
		dividerBefore: entry.dividerBefore ?? false,
		groupLabel: entry.groupLabel ? t(entry.groupLabel) : undefined,
		label: t(TAB_META[entry.id].labelKey),
		icon: TAB_META[entry.id].icon,
	}));
	// tab 被通道拿掉（如从 dev 通道构建切到正式包后 localStorage 里还记着 connections）时回「常用」：
	// 侧栏已无该项，停在那里只会是一片空白。
	useEffect(() => {
		if (!isRemoteEntryVisible(remoteAvailable) && activeTab === "connections") setActiveTab("common");
	}, [remoteAvailable, activeTab]);
	// 当前 tab 被隐藏（深链 / 命令面板直达）时临时显示并提示一次，避免用户看到内容却在侧栏里找不到高亮项。
	useEffect(() => {
		if (!isSettingsTabHidden(hiddenModules, activeTab) || revealedTabs.has(activeTab)) return;
		setRevealedTabs((prev) => new Set(prev).add(activeTab));
		showNotice(t("settings.modules.revealedNotice", { tab: t(SETTINGS_TAB_LABEL_KEYS[activeTab]) }), undefined, "info");
	}, [activeTab, hiddenModules, revealedTabs]);

	// 设置搜索能搜到全部 tab 与设置项（含已隐藏模块的 tab）：条目现算不记忆——131 条、每条两次 t() 查表，
	// 相比给 useMemo 挂语言依赖的出错风险（locale 可能在渲染后才加载完）不如直接重建。
	// 通道拿掉的「连接」tab 同样不进搜索结果：否则搜「ssh」会命中一个打不开的页。
	const settingsSearchEntries = buildSettingsSearchEntries(t).filter((entry) => entry.tab !== "connections" || isRemoteEntryVisible(remoteAvailable));
	// 搜索词提升到页面壳持有（而不是搜索组件内部）：Esc 要先清搜索、再按一次才关页面——
	// 结果替换内容区时直接关闭会误触未保存确认流。
	const [settingsSearchQuery, setSettingsSearchQuery] = useState("");
	// 页面里没有 DialogContent 接手 Esc，改由窗口监听：搜索中先清搜索词，再按一次才走关闭（带未保存确认）。
	// 只由当前呈现的页面响应；Radix 弹层（选择器/下拉/确认框）在 document 捕获阶段已 preventDefault，这里跳过。
	useEffect(() => {
		if (!props.active) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (pane === "settings" && settingsSearchQuery.trim().length > 0) {
				event.preventDefault();
				setSettingsSearchQuery("");
				return;
			}
			handleClose();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [handleClose, pane, props.active, settingsSearchQuery]);
	// 选中搜索结果：切到设置分区（可能在配置管理分区里搜的）→ 切 tab → 交 settingsFocusAtom 滚到锚点。
	// 显式 setActiveTab 是必要的：仅靠 atom 时 useSettingsFocus 会走「tab 不一致→只切不滚」分支，
	// 我们先把 tab 对上，让它的下一次 effect 直接去定位锚点。
	const handleSettingsSearchPick = useCallback(
		(entry: SettingsSearchEntry<SettingsTabId, SettingsSectionId>) => {
			if (pane !== "settings") {
				setPane("settings");
				persistPane("settings");
			}
			setActiveTab(entry.tab);
			persistTab(entry.tab);
			getDefaultStore().set(settingsFocusAtom, { tab: entry.tab, section: entry.section });
		},
		[pane, persistPane, persistTab],
	);

	// 侧栏 tab 项：抽成变量而不是内联 map —— 它现在嵌在「搜索框 → TabsList」两层容器里，内联会形成 7 层缩进。
	const settingsSidebarTabs = tabs.map((tab) => (
		<Fragment key={tab.id}>
			{/* 竖排用标题标注分组；≤820px 横排时只保留窄分隔线，避免标题占用一整屏。 */}
			{tab.dividerBefore ? <div aria-hidden="true" className="my-1.5 h-px w-auto shrink-0 bg-border-subtle max-[820px]:mx-1 max-[820px]:my-0 max-[820px]:h-auto max-[820px]:w-px" /> : null}
			{tab.groupLabel ? <span className="px-2 pt-1 text-micro font-semibold text-muted-foreground max-[820px]:hidden">{tab.groupLabel}</span> : null}
			<TabsTrigger value={tab.id} className="config-nav-btn h-8 justify-start gap-1.5 px-2.5 text-control font-medium">
				<span className="settings-tab-icon">{tab.icon}</span>
				<strong>{tab.label}</strong>
				{/* 右侧状态点：更新亮点（仅 dev tab，app/pi/模型目录任一有更新）+ 未保存黄点。
			两者可并存；均为装饰（aria-hidden），语义由 tab 内卡片文案承担。 */}
				<div className="ml-auto flex items-center gap-1">
					{tab.id === "dev" && hasPendingUpdate ? <span className="size-1.5 rounded-full bg-[var(--color-accent)]" aria-hidden="true" /> : null}
					{dirtyTabIds.has(tab.id as SettingsUnsavedTabId) ? <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" /> : null}
				</div>
			</TabsTrigger>
		</Fragment>
	));

	const hasDirtyChanges = dirtyFields.size > 0;
	// 视觉桥/生图草稿有未保存改动时，头部保存/取消按钮同样点亮（与全局设置脏标记合并判定）
	const hasAnyDirtyChanges = hasDirtyChanges || visionDraft.dirty || imageGenDirty || videoGenDirty || acpDirty;
	// 关闭确认：列出全部变更项（不再只点第一条），多项按设置页 tab/字段顺序逐条展示。
	const unsavedSummary = useMemo(
		() =>
			summarizeSettingsUnsavedChanges({
				dirtyFields,
				visionDirty: visionDraft.dirty,
				imageGenDirty,
				videoGenDirty,
				acpDirty,
			}),
		[dirtyFields, visionDraft.dirty, imageGenDirty, videoGenDirty, acpDirty],
	);
	const unsavedCloseMessage = useMemo(() => formatSettingsUnsavedMessage(unsavedSummary, t), [unsavedSummary]);
	// 关闭确认清单 = 系统设置 + 配置管理两区未保存项合并（配置项由 ConfigPane 上报）
	const mergedUnsavedItems = useMemo(() => [...(unsavedSummary?.items ?? []), ...configPaneState.unsaved.items], [unsavedSummary, configPaneState.unsaved]);
	const mergedUnsavedCount = (unsavedSummary?.totalCount ?? 0) + configPaneState.unsaved.totalCount;

	return (
		/* 页面壳（占会话列整列，不再浮动在 80vw×80vh 的弹框里）：失活只 hidden 保挂载，
		   所以草稿与滚动位置不随切 Tab 丢失；关闭 Tab 才卸载，由 closeRequestRef 走未保存确认 */
		<div ref={pageRef} tabIndex={-1} className="settings-modal flex min-h-0 flex-1 flex-col outline-none">
			<header className="flex shrink-0 flex-row items-center justify-between border-b border-border/40 px-4 py-3">
				<h2 className="text-base font-semibold leading-none">{t("settings.title")}</h2>
				<div className="flex items-center gap-2">
					{isConfigPane ? (
						/* 配置管理分区：按钮与独立 ConfigModal 标题栏同源（ConfigPane ref 委托同一个 handler），
						   黄点/禁用态由配置页内部脏集合与保存状态上报 */
						<>
							<Button variant="default" size="sm" onClick={() => void configPaneRef.current?.saveCurrent()} disabled={configPaneState.saving} title={configPaneState.hasDirty ? t("config.dirtyTooltip") : undefined}>
								{configPaneState.hasDirty && <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />}
								{configPaneState.saving ? t("common.saving") : t("common.save")}
							</Button>
							<Button variant="outline" size="sm" onClick={() => configPaneRef.current?.exportConfig()} disabled={!configPaneState.exportImportAllowed} title={configPaneState.exportImportAllowed ? undefined : t("config.target.exportLocalOnly")}>
								{t("common.export")}
							</Button>
							{/* 导入与导出统一 outline 白底描边（与独立 ConfigModal 同款），避免一描边一填充的不一致 */}
							<Button variant="outline" size="sm" onClick={() => configPaneRef.current?.importConfig()} disabled={!configPaneState.exportImportAllowed} title={configPaneState.exportImportAllowed ? undefined : t("config.target.exportLocalOnly")}>
								{t("common.import")}
							</Button>
						</>
					) : (
						/* 应用设置分区：保存常驻且不因「无修改」禁用（无修改也允许再次保存）；
						   视觉桥保存中禁用防重复提交；有未保存变更时显示「放弃更改」 */
						<>
							<Button
								variant="default"
								size="sm"
								onClick={saveAll}
								disabled={settingsSaving || visionDraft.saving || (visionDraft.dirty && visionDraft.modelMissing) || shortcutsInvalid}
								aria-busy={settingsSaving}
								// 视觉桥开启但未选模型时禁用保存：悬停说明原因（对应 visionDraft 的 modelRequired 提示）
								title={shortcutsInvalid ? t("settings.shortcuts.saveBlocked") : visionDraft.dirty && visionDraft.modelMissing ? t("settings.vision.modelRequired") : undefined}
							>
								{settingsSaving ? t("common.saving") : t("common.save")}
							</Button>
							{hasAnyDirtyChanges ? (
								/* 放弃更改用 outline（白底描边）而非灰底 secondary：与黑色主按钮形成
								   清晰的主次层级（shadcn dialog 的 confirm/cancel 惯例），避免一对按钮
									   都是灰色填充分不出哪个是提交。 */
								<Button variant="outline" size="sm" onClick={cancelAll} disabled={settingsSaving || configPaneState.saving}>
									{t("common.cancel")}
								</Button>
							) : undefined}
						</>
					)}
					<Button variant="ghost" size="icon" aria-label={t("common.close")} title={settingsSaving || configPaneState.saving ? t("common.saving") : t("common.close")} disabled={settingsSaving || configPaneState.saving} onClick={handleClose}>
						<X size={18} strokeWidth={2.2} aria-hidden="true" />
					</Button>
				</div>
			</header>
			{/* 顶层分区：系统设置 / 配置管理。样式对齐配置页 Pi/DSH 分页（config-backend-switch），
			    黄点 = 对应分区的未保存草稿；两个分区都保持挂载（forceMount + hidden）不丢草稿 */}
			<Tabs
				value={pane}
				onValueChange={(v) => {
					const next: SettingsPaneId = v === "config" ? "config" : "settings";
					setPane(next);
					persistPane(next);
				}}
				className="flex min-h-0 min-w-0 flex-1 flex-col"
			>
				{/* 顶层分区 tab：直接用 shadcn Tabs 默认观感（bg-muted p-1 圆角条），与全局组件统一；
				    不再套自定义 tab 条样式，只做外边距/自定宽定位。 */}
				<TabsList className="mx-3 mt-2.5 w-auto justify-start gap-0.5 self-start" aria-label={t("settings.title")}>
					<TabsTrigger value="settings" className="h-8 gap-1.5 px-3 text-control">
						<MonitorCog className="size-4" aria-hidden="true" />
						{t("settings.panes.system")}
						{/* 系统设置分区黄点：全局设置/视觉桥/生图草稿任一有未保存 */}
						{hasAnyDirtyChanges ? <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" /> : null}
					</TabsTrigger>
					<TabsTrigger value="config" className="h-8 gap-1.5 px-3 text-control">
						<SlidersHorizontal className="size-4" aria-hidden="true" />
						{t("settings.panes.config")}
						{/* 配置管理分区黄点：由 ConfigPane 内部脏集合上报 */}
						{configPaneState.hasDirty ? <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" /> : null}
					</TabsTrigger>
				</TabsList>
				<TabsContent value="config" forceMount hidden={pane !== "config"} className="flex min-h-0 min-w-0 flex-1 flex-col">
					<Suspense fallback={<SettingsTabLoading />}>
						<ConfigPane
							ref={configPaneRef}
							onClose={props.onClose}
							projectId={props.projectId}
							projectKind={props.projectKind}
							projectName={props.projectName}
							projects={props.projects}
							focusConfigTab={configFocus?.configTab}
							focusProvider={configFocus?.provider}
							focusBackendPane={configFocus?.backendPane}
							// 分区可见性：主机清单与连接结论要在切走再切回时重读（新增主机 / 连接失败后不关窗就能看到）
							active={pane === "config"}
							onStateChange={handleConfigPaneStateChange}
							// 嵌套弹层（用量查询「让 AI 帮我查」）整窗关闭走统一关闭确认，
							// 不直连 onClose 裸关闭——系统设置/配置管理草稿都不能被静默丢弃。
							onRequestClose={handleClose}
						/>
					</Suspense>
				</TabsContent>
				<TabsContent value="settings" forceMount hidden={pane !== "settings"} className="flex min-h-0 min-w-0 flex-1 flex-col">
					<Tabs
						orientation="vertical"
						value={activeTab}
						onValueChange={(v) => {
							const match = tabs.find((t) => t.id === v);
							if (!match) return;
							setActiveTab(match.id);
							persistTab(match.id);
							// 点侧栏 tab = 明确要离开搜索直达那个 tab，顺手清掉搜索词让内容区回来
							setSettingsSearchQuery("");
						}}
						className="settings-layout flex min-h-0 flex-1 flex-row gap-0 bg-transparent"
					>
						{/* 侧栏 = 纯 tab 列表（搜索框在内容列顶部，别再塞回这 196px 窄列——提示文案与
							    结果行在窄列里必然换行截断）；边框统一交给这层容器，.settings-tabs 自己的边框用 border-0 收掉。 */}
						<div className="flex min-h-0 w-[196px] shrink-0 flex-col border-r border-border-subtle max-[820px]:w-full max-[820px]:border-r-0 max-[820px]:border-b">
							{/* scroll-ok: transient —— 一次性弹窗 / 设置面板：内容随交互生命周期结束，不是随数据增长的列表。 */}
							<TabsList className="settings-tabs flex min-h-0 flex-1 flex-col items-stretch gap-2.5 overflow-auto border-0 rounded-none bg-transparent p-2.5" aria-label={t("settings.title")}>
								{settingsSidebarTabs}
							</TabsList>
						</div>
						{/* 内容列 = 搜索工具条 +（搜索结果 | 当前 tab 内容）：tab 内容作为 children 传入，
							    搜索中整块被结果列表替换，侧栏导航保持可见（见 SettingsSearchBox）。 */}
						<SettingsSearchBox entries={settingsSearchEntries} tabOrder={SETTINGS_TAB_IDS} query={settingsSearchQuery} onQueryChange={setSettingsSearchQuery} onPick={handleSettingsSearchPick}>
							{/* ── 常用设置 tab ── */}
							{activeTab === "common" && (
								<TabsContent value="common" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<CommonTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 记忆 tab（跨 pi / DSH / ACP 的长期记忆，见 docs/agent-memory.md） ── */}
							{activeTab === "memory" && (
								<TabsContent value="memory" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<AgentMemoryTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 快捷键管理 tab（全局快捷键自定义，见 shared/shortcuts.ts 注册表） ── */}
							{activeTab === "shortcuts" && (
								<TabsContent value="shortcuts" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<ShortcutsTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} platform={props.appInfo.platform} onInvalidChange={handleShortcutsInvalidChange} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 外观设置 tab ── */}
							{activeTab === "appearance" && (
								<TabsContent value="appearance" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<AppearanceTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} perAreaFontSize={perAreaFontSize} setPerAreaFontSize={setPerAreaFontSize} visionEnabled={visionDraft.draft?.enabled} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 终端设置 tab ── */}
							{activeTab === "terminal" && (
								<TabsContent value="terminal" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<TerminalTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 代理设置 tab ── */}
							{activeTab === "proxy" && (
								<TabsContent value="proxy" className="settings-panel min-w-0 [overflow-anchor:none]">
									<Suspense fallback={<SettingsTabLoading />}>
										<ProxyTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} piProxyChecking={props.piProxyChecking} piProxyNotice={props.piProxyNotice} piProxyNoticeTone={props.piProxyNoticeTone} onTestPiProxy={props.onTestPiProxy} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 连接 tab（远端 SSH 主机；WSL 将来并列于此）。通道门禁关掉时不渲染 ── */}
							{activeTab === "connections" && isRemoteEntryVisible(remoteAvailable) && (
								<TabsContent value="connections" className="settings-panel min-w-0 [overflow-anchor:none]">
									<Suspense fallback={<SettingsTabLoading />}>
										<ConnectionsTab />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 局域网 Web 服务 tab（原为开发设置内区块） ── */}
							{activeTab === "web" && (
								<TabsContent value="web" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<WebTab draft={draftSettings} updateDraft={updateDraft} webServiceChanging={props.webServiceChanging} onOpenWebService={props.onOpenWebService} onRestartWebService={props.onRestartWebService} resetKey={webTabResetKey} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 外部编辑器 tab（由 Pi 管理界面迁入，原为开发设置内区块） ── */}
							{activeTab === "editors" && (
								<TabsContent value="editors" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<EditorsTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── Git 设置 tab（原为常用设置内区块，由 Git 面板深链直达） ── */}
							{activeTab === "git" && (
								<TabsContent value="git" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<GitTab
											draft={draftSettings}
											updateDraft={updateDraft}
											isDirty={isDirty}
											gitModels={gitModels}
											gitModelsReport={gitModelsReport}
											gitModelsRefreshing={gitModelsRefreshing}
											onRefreshGitModels={() => reloadGitModels(true)}
											gitModelPickerOpen={gitModelPickerOpen}
											onOpenGitModelPicker={openGitModelPicker}
											onCloseGitModelPicker={closeGitModelPicker}
											onPickGitModel={handlePickGitModel}
											onToggleGitModelFavorite={handleToggleGitModelFavorite}
										/>
									</Suspense>
								</TabsContent>
							)}

							{/* ── 开发设置 tab（环境/版本/运行/调试；Web 与外部编辑器已拆独立 tab） ── */}
							{activeTab === "dev" && (
								<TabsContent value="dev" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<DevTab
											draft={draftSettings}
											updateDraft={updateDraft}
											isDirty={isDirty}
											onEnsureWslSettingsSaved={commitWslDraftFields}
											resetKey={devTabResetKey}
											appInfo={props.appInfo}
											piStatus={props.piStatus}
											piChecking={props.piChecking}
											piInstallations={props.piInstallations}
											onChoosePiInstallation={props.onChoosePiInstallation}
											onShellProbePiInstallations={props.onShellProbePiInstallations}
											shellProbingPiInstallations={props.shellProbingPiInstallations}
											applyingPiInstallationPath={props.applyingPiInstallationPath}
											onRequestPiInstallations={props.onRequestPiInstallations}
											onBrowsePiPath={props.onBrowsePiPath}
											browsingPiPath={props.browsingPiPath}
											onCheckPi={props.onCheckPi}
											onAddPiCustomPath={props.onAddPiCustomPath}
											onUpdatePiCustomPath={props.onUpdatePiCustomPath}
											onRemovePiCustomPath={props.onRemovePiCustomPath}
											onClearCheckFlag={props.onClearCheckFlag}
											piUpdateChecking={props.piUpdateChecking}
											onCheckPiUpdate={props.onCheckPiUpdate}
											piUpdating={props.piUpdating}
											onUpdatePi={props.onUpdatePi}
											piUpdateCheck={props.piUpdateCheck}
											piUpdateResult={props.piUpdateResult}
											updateChecking={props.updateChecking}
											onCheckUpdate={props.onCheckUpdate}
											onDownloadUpdate={props.onDownloadUpdate}
											onInstallUpdate={handleInstallUpdate}
											onToggleDevTools={props.onToggleDevTools}
											onRestartApp={props.onRestartApp}
										/>
									</Suspense>
								</TabsContent>
							)}

							{/* ── 外部连接 tab（飞书 / 微信，由 Pi 管理界面迁入） ── */}
							{activeTab === "im" && (
								<TabsContent value="im" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<ImTab />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 桌面宠物 tab ── */}
							{activeTab === "pet" && (
								<TabsContent value="pet" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<PetTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} resetKey={petTabResetKey} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 通知设置 tab（系统通知 + 声音提醒） ── */}
							{activeTab === "notification" && (
								<TabsContent value="notification" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<NotificationTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} />
									</Suspense>
								</TabsContent>
							)}

							{/* ── 进程监控 tab（由 Pi 管理界面迁入） ── */}
							{activeTab === "process" && (
								<TabsContent value="process" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<ProcessMetricsTab />
									</Suspense>
								</TabsContent>
							)}
							{/* ── 存储与日志 tab ── */}
							{activeTab === "storage" && (
								<TabsContent value="storage" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<StorageTab settings={draftSettings} onChange={updateDraft} />
									</Suspense>
								</TabsContent>
							)}
							{/* ── 配置备份 tab ── */}
							{activeTab === "backup" && (
								<TabsContent value="backup" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<BackupTab />
									</Suspense>
								</TabsContent>
							)}
							{/* ── 用量统计 tab ── */}
							{activeTab === "usage" && (
								<TabsContent value="usage" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<UsageStatsTab />
									</Suspense>
								</TabsContent>
							)}
							{/* ── 视觉桥 tab：草稿/脏标记/保存由弹框统一管理，本组件只呈现表单 */}
							{activeTab === "vision" && (
								<TabsContent value="vision" className="settings-panel min-w-0">
									<Suspense fallback={<SettingsTabLoading />}>
										<VisionBridgeSettingsTab draft={visionDraft.draft} saving={visionDraft.saving} configDir={visionDraft.configDir} notice={visionDraft.notice} onChange={visionDraft.updateDraft} />
									</Suspense>
								</TabsContent>
							)}
							{/* ── 生图 tab：独立 imagegen.json，不属于 pi/dsh，放在设置页统一管理。
					    草稿保存在 ImageGenSection 内部，切换 tab 时保持挂载（hidden 而非卸载）以免丢失未保存修改。 */}
							<TabsContent value="imagegen" className="settings-panel min-w-0" hidden={activeTab !== "imagegen"}>
								<Suspense fallback={<SettingsTabLoading />}>
									<ImageGenSettingsTab ref={imageGenRef} onDirtyChange={handleImageGenDirtyChange} />
								</Suspense>
							</TabsContent>
							{/* ── 云同步 tab：主密码/Provider/选择树由 CloudSyncSettingsTab 自管理 ── */}
							<TabsContent value="cloudsync" className="settings-panel min-w-0" hidden={activeTab !== "cloudsync"}>
								<Suspense fallback={<SettingsTabLoading />}>
									<CloudSyncSettingsTab />
								</Suspense>
							</TabsContent>
							{/* ── 生视频 tab：独立 videogen.json，草稿/脏标记/保存链与生图同构（hidden 保挂载）。 ── */}
							<TabsContent value="videogen" className="settings-panel min-w-0" hidden={activeTab !== "videogen"}>
								<Suspense fallback={<SettingsTabLoading />}>
									<VideoGenSettingsTab ref={videoGenRef} onDirtyChange={handleVideoGenDirtyChange} />
								</Suspense>
							</TabsContent>
							{/* ACP 草稿保挂载，并禁用重新显示时的整页淡入，避免切换/保存看起来像刷新。 */}
							<TabsContent value="acp" forceMount={acpVisited || undefined} className="settings-panel min-w-0 animate-none" hidden={activeTab !== "acp"}>
								<Suspense fallback={<SettingsTabLoading />}>
									<AcpToolsTab ref={acpToolsRef} onDirtyChange={handleAcpDirtyChange} />
								</Suspense>
							</TabsContent>
							{/* ── PiDeck 插件 tab：宿主插件管理（安装/授权/启停）。独立于 pi 配置弹窗，
							    归属应用设置；无草稿语义，切 tab 即卸载（动作型 IPC 即时生效）。 ── */}
							<TabsContent value="hostplugins" className="settings-panel min-w-0" hidden={activeTab !== "hostplugins"}>
								<Suspense fallback={<SettingsTabLoading />}>
									<HostPluginsTab />
								</Suspense>
							</TabsContent>
						</SettingsSearchBox>
					</Tabs>
				</TabsContent>
			</Tabs>
			{/* 未保存变更确认对话框 */}
			{closeConfirmOpen && (
				<AlertDialog
					open
					onOpenChange={(open) => {
						if (!open) setCloseConfirmOpen(false);
					}}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{t("settings.unsavedTitle")}</AlertDialogTitle>
							<AlertDialogDescription asChild>
								{/* scroll-ok: transient —— 一次性弹窗 / 设置面板：内容随交互生命周期结束，不是随数据增长的列表。 */}
								<div className="grid max-h-56 gap-1.5 overflow-auto text-left">
									{unsavedSummary && unsavedSummary.totalCount === 1 && !configPaneState.hasDirty ? (
										/* 单项且仅设置区：沿用带「是否在关闭前保存？」的单行提示，不需要列表 */
										<p>{unsavedCloseMessage}</p>
									) : (
										<>
											{/* 多项或跨分区：先给总数，再逐条列出两区变更项（footer 按钮承担保存/放弃语义） */}
											<p>{t("settings.unsavedListIntro", { count: mergedUnsavedCount })}</p>
											<ul className="grid gap-0.5 pl-4 list-disc">
												{mergedUnsavedItems.map((item) => (
													<li key={`${item.tabKey}\u0000${item.itemKey}`}>
														{t(item.tabKey)} · {t(item.itemKey)}
													</li>
												))}
											</ul>
										</>
									)}
								</div>
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
							<AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={handleDiscardAndClose}>
								{t("settings.discardChanges")}
							</AlertDialogAction>
							<AlertDialogAction onClick={handleSaveAndClose}>{t("settings.saveAndClose")}</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}
			<UpdateInstallUnsavedDialog open={installConfirmOpen} items={mergedUnsavedItems} count={mergedUnsavedCount} onCancel={() => setInstallConfirmOpen(false)} onDiscardAndInstall={handleDiscardAndInstall} onSaveAndInstall={handleSaveAndInstall} />
		</div>
	);
}
