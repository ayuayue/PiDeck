import { Fragment, lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getDefaultStore, useAtom, useAtomValue } from "jotai";
import { MonitorCog, SlidersHorizontal } from "lucide-react";
import type { AppSettings, AvailableModel } from "../../../../shared/types";
import { settingsFocusAtom, type SettingsPaneId, type SettingsSectionId, type SettingsTabId } from "../../atoms";
import { hasPendingUpdateAtom, updateStatusAtom } from "../../atoms/update-atoms";
import { withConfigSaveToastsSuppressed } from "../../config/configSaveToastGate";
import type { ConfigPaneHandle, ConfigPaneState } from "../../ConfigModal";
import { applyRemoteGateToSettingsLayout, isRemoteEntryVisible } from "../../hooks/remoteFeatureVisibility";
import { useSettingsCloseRisk } from "../../hooks/settings/useSettingsCloseRisk";
import { useRemoteFeatureAvailable } from "../../hooks/useRemoteFeatureAvailable";
import { t } from "../../i18n";
import { deepClone } from "../../utils/deepEqual";
import { showNotice } from "../../utils/notice";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui-shadcn/tabs";
import { useGitModels } from "./settings/gitModels.ts";
import { computeDirtyFields } from "./settings/settingsDirtyFields.ts";
import { pickGitCommitModel, toggleFavoriteModel } from "./settings/settingsModelActions.ts";
import { SettingsModalHeader } from "./settings/SettingsModalHeader";
import { loadLastSettingsPane, loadLastSettingsTab, NO_HIDDEN_MODULES, SETTINGS_LAST_PANE_KEY, SETTINGS_LAST_TAB_KEY, SettingsModalErrorBoundary, SettingsTabLoading, TAB_META, type SettingsModalProps } from "./settings/SettingsModalShellParts";
import type { SettingsSearchEntry } from "./settings/settingsSearch";
import { buildSettingsSearchEntries } from "./settings/settingsSearchEntries";
import { SettingsTabPanels } from "./settings/SettingsTabPanels";
import { SETTINGS_TAB_LABEL_KEYS, SETTINGS_TAB_LAYOUT } from "./settings/settingsTabLayout";
import { isSettingsTabHidden, resolveInitialSettingsTab, resolveVisibleSettingsTabs } from "./settings/settingsTabVisibility";
import { SettingsUnsavedCloseDialog } from "./settings/SettingsUnsavedCloseDialog";
import { dirtySettingsTabIds, formatSettingsUnsavedMessage, summarizeSettingsUnsavedChanges, type SettingsUnsavedTabId } from "./settings/unsavedChangesSummary.ts";
import { UpdateInstallUnsavedDialog } from "./settings/UpdateInstallUnsavedDialog.tsx";
import { useLiteModeDraft } from "./settings/useLiteModeDraft";
import { useSettingsAppearancePreview } from "./settings/useSettingsAppearancePreview";
import { useSettingsFocus } from "./settings/useSettingsFocus.ts";
import { useSettingsTabMemory } from "./settings/useSettingsTabMemory";
import { useVisionBridgeDraft } from "./settings/visionDraft.ts";

export type { SettingsModalProps };

// 配置管理分区（pi 配置文件管理）作为独立 chunk 懒加载：首开设置窗口不加载 ConfigModal 数组。
const ConfigPane = lazy(() => import("../../ConfigModal").then((m) => ({ default: m.ConfigPane })));

// DSH 配置（HOME / 审批 / 外部会话）只放配置管理，避免设置页再开一个重复 tab
// SettingsTabId 定义在 atoms，深链与侧栏共用同一套合法 tab；
// 展示顺序与分组分割线统一收敛在 settings/settingsTabLayout.ts。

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
 * 设置弹框壳：只持有跨 tab 共享状态（草稿/脏标记/视觉桥/重置信号）与 Tabs 导航，
 * 各 tab 内容拆为独立 memo 组件（settings/*Tab.tsx），切换 tab 只挂载目标 tab。
 */
function SettingsModalContent(props: SettingsModalProps) {
	// 弹窗每次打开都会重新挂载（Radix Dialog 关闭即卸载内容）。
	// 深链（如 Git「去设置」）优先于上次记住的 tab，否则会停在外观/开发等其它页。
	const hasPendingUpdate = useAtomValue(hasPendingUpdateAtom);
	const updateStatus = useAtomValue(updateStatusAtom);
	const isManualUpdateDelivery = updateStatus?.deliveryMode === "manual";
	// 开弹窗时的隐藏模块快照只用于算初始 tab；侧栏过滤读草稿（下方 draftSettings.hiddenModules），开关一切即预览。
	const [activeTab, setActiveTab] = useState<SettingsTabId>(() => resolveInitialSettingsTab(getDefaultStore().get(settingsFocusAtom)?.tab, loadLastSettingsTab(), props.settings.hiddenModules ?? NO_HIDDEN_MODULES));
	// 搜索词提升到页面壳持有（Esc 要先清搜索、再按一次才关页面）：在页签切换 hook 之前声明，供滚动恢复判断。
	const [settingsSearchQuery, setSettingsSearchQuery] = useState("");
	/** 设置页内临时显示的隐藏 tab（深链或搜索找回）；关闭弹窗后失效。 */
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
	const { transitionToTab, contentColumnRef, onScrollCapture } = useSettingsTabMemory({ activeTab, searchQuery: settingsSearchQuery, setActiveTab });
	useSettingsFocus(activeTab, transitionToTab, persistTab);
	// ── 全局设置草稿：进入弹框时快照 props.settings，所有修改在 draft 上操作，保存时统一提交 ──
	const [draftSettings, setDraftSettings] = useState<AppSettings>(() => deepClone(props.settings));
	/** 与 draftSettings 同步的 ref：updateDraft 里同步计算极简开关切换后的草稿，避免闭包读到旧值。 */
	const draftRef = useRef(draftSettings);
	const { applyDraft, resetDraft, resolveLiteToggle } = useLiteModeDraft(draftRef, setDraftSettings, props.settings.liteMode === true);
	/** 打开弹框时的原始设置快照（磁盘基准），用于取消回退与脏检测对比。 */
	const baseSnapshotRef = useRef<AppSettings>(deepClone(props.settings));
	// baseSnapshotRef 是 ref（lint 规范不入 useMemo 依赖），saveAll 推进基准后 draftSettings
	// 引用不变，dirtyFields useMemo 会返回缓存的旧非空集合 → 保存后关闭仍误报"有未保存"。
	// baselineToken 在基准被推进时 bump，让 useMemo 重算为空集。
	const [baselineToken, setBaselineToken] = useState(0);
	/**
	 * 脏字段 = 草稿与基准快照的真实差异（deepEqual），不再用「touched 集合」记录。
	 * 好处：改回原值即自动摘掉脏标记，关闭确认 / 左侧黄点 / 保存按钮只反映真实未保存改动。
	 * 遍历键并集（computeDirtyFields）而非仅草稿键，避免漏掉「字段被删除」的差异。
	 */
	const dirtyFields = useMemo(() => computeDirtyFields(draftSettings as Record<string, unknown>, baseSnapshotRef.current as Record<string, unknown>), [draftSettings, baselineToken]);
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
	const updateDraft = useCallback(
		(patch: Partial<AppSettings>) => {
			const prev = draftRef.current;
			const next = { ...prev, ...patch };
			applyDraft(resolveLiteToggle(prev, next, patch) ?? next);
		},
		[applyDraft, resolveLiteToggle],
	);

	/** 仅提交并推进 WSL 相关脏字段基准，供环境检测前同步持久化。 */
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

	const bumpBaseline = useCallback(() => setBaselineToken((v) => v + 1), []);
	const { restoreAppearanceFromSnapshot } = useSettingsAppearancePreview({
		active: props.active,
		settingsTheme: props.settings.theme,
		draftSettings,
		draftRef,
		baseSnapshotRef,
		applyDraft,
		onBaselineBump: bumpBaseline,
	});

	/** 检查指定字段在草稿中是否已被修改（与基准快照真实差异比较）。 */
	const isDirty = useCallback((field: keyof AppSettings): boolean => dirtyFields.has(String(field)), [dirtyFields]);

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
		const independentSources = [visionDraft.dirty, imageGenDirty, videoGenDirty, acpDirty].filter(Boolean).length;
		const settingsSources = dirtyFields.size > 0 ? 1 : 0;
		// 一次点保存同时保存多个来源（全局设置 + 多个独立草稿）时，各子页成功 toast 合并成
		// 一条；只有单一来源时保留它原本的具体成功提示（如生图/生视频的专属文案）。
		const coalesceToasts = settingsSources + independentSources > 1;
		const saveIndependent = async () => {
			let allOk = true;
			if (visionDraft.dirty) {
				// 视觉桥保存失败（如 API Key 缺失/接口不可达）时保留脏标记，头部按钮可重试
				const visionOk = await visionDraft.save();
				allOk = allOk && visionOk;
			}
			if (imageGenDirty) {
				const imageGenOk = (await imageGenRef.current?.save()) ?? false;
				allOk = allOk && imageGenOk;
			}
			if (videoGenDirty) {
				// 校验失败（必填缺失）时子组件返回 false，保留脏标记供用户修正后重试
				const videoGenOk = (await videoGenRef.current?.save()) ?? false;
				allOk = allOk && videoGenOk;
			}
			if (acpDirty) {
				const acpOk = (await acpToolsRef.current?.save()) ?? false;
				allOk = allOk && acpOk;
			}
			return allOk;
		};
		const independentOk = coalesceToasts ? await withConfigSaveToastsSuppressed(saveIndependent) : await saveIndependent();
		ok = ok && independentOk;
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
		resetDraft(deepClone(baseSnapshotRef.current));
		restoreAppearanceFromSnapshot();
		visionDraft.reset();
		setPerAreaFontSize(baseSnapshotRef.current.uiFontSize !== null || baseSnapshotRef.current.tabBarFontSize !== null || baseSnapshotRef.current.chatFontSize !== null || baseSnapshotRef.current.inputFontSize !== null);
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
	const isConfigPane = pane === "config";

	// ConfigPane 与独立设置草稿共用关闭/安装保护，后台页面也需汇总。
	const hasIndependentDraftsDirty = visionDraft.dirty || imageGenDirty || videoGenDirty || acpDirty;
	const hasUnsavedChanges = dirtyFields.size > 0 || hasIndependentDraftsDirty || configPaneState.hasDirty;
	useSettingsCloseRisk(hasUnsavedChanges || settingsSaving || configPaneState.saving);
	const handleClose = () => {
		if (settingsSaving || configPaneState.saving) return;
		if (hasUnsavedChanges) setCloseConfirmOpen(true);
		else props.onClose();
	};

	/** 保存关闭/安装前的全部脏来源；任一来源失败时保留弹窗和草稿供用户重试。 */
	const savePendingChanges = async (): Promise<boolean> => {
		const settingsDirty = dirtyFields.size > 0 || hasIndependentDraftsDirty;
		const settingsOk = settingsDirty ? await saveAll() : true;
		const configOk = configPaneState.hasDirty ? ((await configPaneRef.current?.saveAllDirty()) ?? false) : true;
		return settingsOk && configOk;
	};

	const handleSaveAndClose = async () => {
		setCloseConfirmOpen(false);
		if (await savePendingChanges()) props.onClose();
	};

	/** 放弃修改时，外观实时预览已写入 <html>，需显式回滚为快照值。 */
	const discardPendingChanges = () => {
		restoreAppearanceFromSnapshot();
	};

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
	const gitModelsState = useGitModels();
	const { closePicker: closeGitModelPicker } = gitModelsState;

	/** 选择提交信息模型：写入草稿并关闭选择器 */
	const handlePickGitModel = useCallback((model: AvailableModel) => pickGitCommitModel(model, updateDraft, closeGitModelPicker), [updateDraft, closeGitModelPicker]);

	/** 收藏/取消收藏设置页模型（Git 摘要、技能沉淀共用，落盘到 settings.favoriteModels） */
	const handleToggleModelFavorite = useCallback((provider: string, modelId: string) => toggleFavoriteModel(provider, modelId, draftSettings.favoriteModels, updateDraft), [draftSettings.favoriteModels, updateDraft]);

	// 侧栏条目经隐藏模块过滤后拼上元数据；远端不可用时仍保留「连接」供手机配对。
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
	useEffect(() => {
		if (!isRemoteEntryVisible(remoteAvailable) && activeTab === "connections") return;
	}, [remoteAvailable, activeTab]);
	// 当前 tab 被隐藏（深链 / 命令面板直达）时临时显示并提示一次，避免用户看到内容却在侧栏里找不到高亮项。
	useEffect(() => {
		if (!isSettingsTabHidden(hiddenModules, activeTab) || revealedTabs.has(activeTab)) return;
		setRevealedTabs((prev) => new Set(prev).add(activeTab));
		showNotice(t("settings.modules.revealedNotice", { tab: t(SETTINGS_TAB_LABEL_KEYS[activeTab]) }), undefined, "info");
	}, [activeTab, hiddenModules, revealedTabs]);

	// 设置搜索条目按最新 locale 现算（包含已隐藏 tab）。
	const settingsSearchEntries = buildSettingsSearchEntries(t);
	// Esc 先清搜索词，再按一次触发关闭确认；只由当前呈现的页面响应。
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
	// 选中搜索结果：先切分区与 tab，再交 settingsFocusAtom 滚动高亮锚点。
	const handleSettingsSearchPick = useCallback(
		(entry: SettingsSearchEntry<SettingsTabId, SettingsSectionId>) => {
			if (pane !== "settings") {
				setPane("settings");
				persistPane("settings");
			}
			transitionToTab(entry.tab);
			persistTab(entry.tab);
			getDefaultStore().set(settingsFocusAtom, { tab: entry.tab, section: entry.section });
		},
		[pane, persistPane, persistTab, transitionToTab],
	);

	// 侧栏 tab 项：抽成变量而不是内联 map —— 它现在嵌在「搜索框 → TabsList」两层容器里，内联会形成 7 层缩进。
	const settingsSidebarTabs = tabs.map((tab) => (
		<Fragment key={tab.id}>
			{/* 竖排用标题标注分组；≤820px 横排时只保留窄分隔线，避免标题占用一整屏。 */}
			{tab.dividerBefore ? <div aria-hidden="true" className="my-1 h-px w-auto shrink-0 bg-border-subtle max-[820px]:mx-1 max-[820px]:my-0 max-[820px]:h-4 max-[820px]:w-px max-[820px]:self-center" /> : null}
			{tab.groupLabel ? <span className="px-2 pt-1 text-micro font-semibold text-muted-foreground max-[820px]:hidden">{tab.groupLabel}</span> : null}
			<TabsTrigger value={tab.id} title={tab.label} className="config-nav-btn h-8 justify-start gap-2 px-2 text-control font-medium max-[820px]:shrink-0">
				<span className="settings-tab-icon">{tab.icon}</span>
				<strong className="min-w-0 truncate max-[820px]:whitespace-nowrap">{tab.label}</strong>
				{/* 更新亮点与未保存黄点（装饰） */}
				<div className="ml-auto flex items-center gap-1">
					{tab.id === "dev" && hasPendingUpdate ? <span className="size-2 rounded-full border-[1.5px] border-[var(--color-accent)] bg-transparent" aria-hidden="true" /> : null}
					{dirtyTabIds.has(tab.id as SettingsUnsavedTabId) ? <span className="size-1.5 rounded-[2px] bg-warning" aria-hidden="true" /> : null}
				</div>
			</TabsTrigger>
		</Fragment>
	));

	const hasDirtyChanges = dirtyFields.size > 0;
	// 视觉桥/生图草稿有未保存改动时，头部保存/取消按钮同样点亮（与全局设置脏标记合并判定）
	const hasAnyDirtyChanges = hasDirtyChanges || visionDraft.dirty || imageGenDirty || videoGenDirty || acpDirty;
	const unsavedSummary = useMemo(() => summarizeSettingsUnsavedChanges({ dirtyFields, visionDirty: visionDraft.dirty, imageGenDirty, videoGenDirty, acpDirty }), [dirtyFields, visionDraft.dirty, imageGenDirty, videoGenDirty, acpDirty]);
	const unsavedCloseMessage = useMemo(() => formatSettingsUnsavedMessage(unsavedSummary, t), [unsavedSummary]);
	// 关闭确认清单 = 系统设置 + 配置管理两区未保存项合并（配置项由 ConfigPane 上报）
	const mergedUnsavedItems = useMemo(() => [...(unsavedSummary?.items ?? []), ...configPaneState.unsaved.items], [unsavedSummary, configPaneState.unsaved]);
	const mergedUnsavedCount = (unsavedSummary?.totalCount ?? 0) + configPaneState.unsaved.totalCount;

	return (
		/* 页面壳：失活只 hidden 保挂载，关闭 Tab 经 closeRequestRef 走未保存确认。 */
		<div ref={pageRef} tabIndex={-1} className="settings-modal flex min-h-0 flex-1 flex-col outline-none">
			<SettingsModalHeader
				isConfigPane={isConfigPane}
				configPaneState={configPaneState}
				settingsSaving={settingsSaving}
				visionDraft={visionDraft}
				shortcutsInvalid={shortcutsInvalid}
				hasAnyDirtyChanges={hasAnyDirtyChanges}
				onSaveConfig={() => void configPaneRef.current?.saveCurrent()}
				onExportConfig={() => configPaneRef.current?.exportConfig()}
				onImportConfig={() => configPaneRef.current?.importConfig()}
				onSaveAll={saveAll}
				onCancelAll={cancelAll}
				onClose={handleClose}
			/>
			{/* 顶层分区：系统设置 / 配置管理。黄点 = 对应分区的未保存草稿；两个分区都保持挂载（forceMount + hidden）不丢草稿 */}
			<Tabs
				value={pane}
				onValueChange={(v) => {
					const next: SettingsPaneId = v === "config" ? "config" : "settings";
					setPane(next);
					persistPane(next);
				}}
				className="flex min-h-0 min-w-0 flex-1 flex-col"
			>
				<TabsList className="mx-3 mt-2 w-auto justify-start gap-1 self-start" aria-label={t("settings.title")}>
					<TabsTrigger value="settings" className="h-8 gap-1 px-3 text-control">
						<MonitorCog className="size-4" aria-hidden="true" />
						{t("settings.panes.system")}
						{hasAnyDirtyChanges ? <span className="size-1.5 rounded-[2px] bg-warning" aria-hidden="true" /> : null}
					</TabsTrigger>
					<TabsTrigger value="config" className="h-8 gap-1 px-3 text-control">
						<SlidersHorizontal className="size-4" aria-hidden="true" />
						{t("settings.panes.config")}
						{configPaneState.hasDirty ? <span className="size-1.5 rounded-[2px] bg-warning" aria-hidden="true" /> : null}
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
							transitionToTab(match.id);
							persistTab(match.id);
							// 点侧栏 tab = 明确要离开搜索直达那个 tab，顺手清掉搜索词让内容区回来
							setSettingsSearchQuery("");
						}}
						className="settings-layout flex min-h-0 flex-1 flex-row gap-0 bg-transparent max-[820px]:flex-col"
					>
						{/* 侧栏 = 纯 tab 列表（搜索框在内容列顶部）；边框统一交给这层容器，.settings-tabs 自己的边框用 border-0 收掉。 */}
						<div className="flex min-h-0 w-[196px] shrink-0 flex-col border-r border-border-subtle max-[820px]:w-full max-[820px]:border-r-0 max-[820px]:border-b">
							{/* scroll-ok: transient —— 设置导航由固定菜单项组成，随页面关闭卸载。 */}
							<TabsList
								className="settings-tabs flex min-h-0 flex-1 flex-col items-stretch overflow-auto border-0 rounded-none bg-transparent max-[820px]:flex-none max-[820px]:flex-row max-[820px]:items-center max-[820px]:gap-1 max-[820px]:overflow-x-auto max-[820px]:overflow-y-hidden max-[820px]:px-3 max-[820px]:py-2"
								aria-label={t("settings.title")}
							>
								{settingsSidebarTabs}
							</TabsList>
						</div>
						<SettingsTabPanels
							modalProps={props}
							activeTab={activeTab}
							draftSettings={draftSettings}
							updateDraft={updateDraft}
							isDirty={isDirty}
							settingsSearchEntries={settingsSearchEntries}
							settingsSearchQuery={settingsSearchQuery}
							onSettingsSearchQueryChange={setSettingsSearchQuery}
							onSettingsSearchPick={handleSettingsSearchPick}
							contentColumnRef={contentColumnRef}
							onScrollCapture={onScrollCapture}
							remoteAvailable={remoteAvailable}
							perAreaFontSize={perAreaFontSize}
							setPerAreaFontSize={setPerAreaFontSize}
							visionDraft={visionDraft}
							gitModelsState={gitModelsState}
							onPickGitModel={handlePickGitModel}
							onToggleModelFavorite={handleToggleModelFavorite}
							onShortcutsInvalidChange={handleShortcutsInvalidChange}
							commitWslDraftFields={commitWslDraftFields}
							devTabResetKey={devTabResetKey}
							webTabResetKey={webTabResetKey}
							petTabResetKey={petTabResetKey}
							handleInstallUpdate={handleInstallUpdate}
							imageGenRef={imageGenRef}
							onImageGenDirtyChange={handleImageGenDirtyChange}
							videoGenRef={videoGenRef}
							onVideoGenDirtyChange={handleVideoGenDirtyChange}
							acpToolsRef={acpToolsRef}
							onAcpDirtyChange={handleAcpDirtyChange}
							acpVisited={acpVisited}
						/>
					</Tabs>
				</TabsContent>
			</Tabs>
			{closeConfirmOpen && (
				<SettingsUnsavedCloseDialog
					onClose={() => setCloseConfirmOpen(false)}
					unsavedSummary={unsavedSummary}
					configPaneHasDirty={configPaneState.hasDirty}
					unsavedCloseMessage={unsavedCloseMessage}
					mergedUnsavedCount={mergedUnsavedCount}
					mergedUnsavedItems={mergedUnsavedItems}
					onDiscardAndClose={handleDiscardAndClose}
					onSaveAndClose={handleSaveAndClose}
				/>
			)}
			<UpdateInstallUnsavedDialog open={installConfirmOpen} items={mergedUnsavedItems} count={mergedUnsavedCount} onCancel={() => setInstallConfirmOpen(false)} onDiscardAndInstall={handleDiscardAndInstall} onSaveAndInstall={handleSaveAndInstall} />
		</div>
	);
}
