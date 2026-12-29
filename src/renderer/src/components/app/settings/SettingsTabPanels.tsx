import { lazy, Suspense, type RefObject, type UIEvent } from "react";
import type { SettingsSectionId, SettingsTabId } from "../../../atoms";
import type { AppSettings, AvailableModel } from "../../../../../shared/types";
import { TabsContent } from "../../ui-shadcn/tabs";
import type { SettingsModalProps } from "./SettingsModalShellParts";
import { SettingsTabLoading } from "./SettingsModalShellParts";
import { SettingsSearchBox } from "./SettingsSearchBox";
import type { SettingsSearchEntry } from "./settingsSearch";
import { SETTINGS_TAB_IDS } from "./settingsTabLayout";
import type { useVisionBridgeDraft } from "./visionDraft";
import type { useGitModels } from "./gitModels";

// 各 tab 内容 lazy 加载：首开只下载壳 + 当前 tab 的 chunk。
const CommonTab = lazy(() => import("./CommonTab").then((m) => ({ default: m.CommonTab })));
const AgentMemoryTab = lazy(() => import("./AgentMemoryTab").then((m) => ({ default: m.AgentMemoryTab })));
const SkillSedimentTab = lazy(() => import("./SkillSedimentTab").then((m) => ({ default: m.SkillSedimentTab })));
const ShortcutsTab = lazy(() => import("./ShortcutsTab").then((m) => ({ default: m.ShortcutsTab })));
const AppearanceTab = lazy(() => import("./AppearanceTab").then((m) => ({ default: m.AppearanceTab })));
const ProxyTab = lazy(() => import("./ProxyTab").then((m) => ({ default: m.ProxyTab })));
const ConnectionsTab = lazy(() => import("./ConnectionsTab").then((m) => ({ default: m.ConnectionsTab })));
const EditorsTab = lazy(() => import("./EditorsTab").then((m) => ({ default: m.EditorsTab })));
const GitTab = lazy(() => import("./GitTab").then((m) => ({ default: m.GitTab })));
const DevTab = lazy(() => import("./DevTab").then((m) => ({ default: m.DevTab })));
const PetTab = lazy(() => import("./PetTab").then((m) => ({ default: m.PetTab })));
const NotificationTab = lazy(() => import("./NotificationTab").then((m) => ({ default: m.NotificationTab })));
const ImTab = lazy(() => import("./ImTab").then((m) => ({ default: m.ImTab })));
const StorageTab = lazy(() => import("./SettingsStorageTab").then((m) => ({ default: m.StorageTab })));
const BackupTab = lazy(() => import("./SettingsBackupTab").then((m) => ({ default: m.BackupTab })));
const ProcessMetricsTab = lazy(() => import("./ProcessMetricsTab").then((m) => ({ default: m.ProcessMetricsTab })));
const UsageStatsTab = lazy(() => import("./UsageStatsTab").then((m) => ({ default: m.UsageStatsTab })));
const VisionBridgeSettingsTab = lazy(() => import("./VisionBridgeSettingsTab").then((m) => ({ default: m.VisionBridgeSettingsTab })));
const ImageGenSettingsTab = lazy(() => import("./ImageGenSettingsTab").then((m) => ({ default: m.ImageGenSettingsTab })));
const VideoGenSettingsTab = lazy(() => import("./VideoGenSettingsTab").then((m) => ({ default: m.VideoGenSettingsTab })));
const CloudSyncSettingsTab = lazy(() => import("./CloudSyncSettingsTab").then((m) => ({ default: m.CloudSyncSettingsTab })));
const AcpToolsTab = lazy(() => import("./AcpToolsTab").then((m) => ({ default: m.AcpToolsTab })));
const HostPluginsTab = lazy(() => import("../../../config/HostPluginsTab").then((m) => ({ default: m.HostPluginsTab })));
const TerminalTab = lazy(() => import("./TerminalTab").then((m) => ({ default: m.TerminalTab })));

type GitModelsState = ReturnType<typeof useGitModels>;
type VisionDraftState = ReturnType<typeof useVisionBridgeDraft>;

export type SettingsTabPanelsProps = {
	modalProps: SettingsModalProps;
	activeTab: SettingsTabId;
	draftSettings: AppSettings;
	updateDraft: (patch: Partial<AppSettings>) => void;
	isDirty: (field: keyof AppSettings) => boolean;
	settingsSearchEntries: SettingsSearchEntry<SettingsTabId, SettingsSectionId>[];
	settingsSearchQuery: string;
	onSettingsSearchQueryChange: (query: string) => void;
	onSettingsSearchPick: (entry: SettingsSearchEntry<SettingsTabId, SettingsSectionId>) => void;
	contentColumnRef: RefObject<HTMLDivElement | null>;
	onScrollCapture: (event: UIEvent<HTMLDivElement>) => void;
	remoteAvailable: boolean | undefined;
	perAreaFontSize: boolean;
	setPerAreaFontSize: (value: boolean) => void;
	visionDraft: VisionDraftState;
	gitModelsState: GitModelsState;
	onPickGitModel: (model: AvailableModel) => void;
	onToggleModelFavorite: (provider: string, modelId: string) => void;
	onShortcutsInvalidChange: (invalid: boolean) => void;
	commitWslDraftFields: (extra?: Partial<AppSettings>) => Promise<boolean>;
	devTabResetKey: number;
	webTabResetKey: number;
	petTabResetKey: number;
	handleInstallUpdate: () => void;
	imageGenRef: RefObject<{ save: () => Promise<boolean> } | null>;
	onImageGenDirtyChange: (dirty: boolean) => void;
	videoGenRef: RefObject<{ save: () => Promise<boolean> } | null>;
	onVideoGenDirtyChange: (dirty: boolean) => void;
	acpToolsRef: RefObject<{ save: () => Promise<boolean> } | null>;
	onAcpDirtyChange: (dirty: boolean) => void;
	acpVisited: boolean;
};

/** 设置页内容列：搜索工具条 +（搜索结果 | 当前激活的设置 Tab 面板）。 */
export function SettingsTabPanels({
	modalProps: props,
	activeTab,
	draftSettings,
	updateDraft,
	isDirty,
	settingsSearchEntries,
	settingsSearchQuery,
	onSettingsSearchQueryChange,
	onSettingsSearchPick,
	contentColumnRef,
	onScrollCapture,
	remoteAvailable,
	perAreaFontSize,
	setPerAreaFontSize,
	visionDraft,
	gitModelsState,
	onPickGitModel,
	onToggleModelFavorite,
	onShortcutsInvalidChange,
	commitWslDraftFields,
	devTabResetKey,
	webTabResetKey,
	petTabResetKey,
	handleInstallUpdate,
	imageGenRef,
	onImageGenDirtyChange,
	videoGenRef,
	onVideoGenDirtyChange,
	acpToolsRef,
	onAcpDirtyChange,
	acpVisited,
}: SettingsTabPanelsProps) {
	const { gitModels, report: gitModelsReport, refreshing: gitModelsRefreshing, reload: reloadGitModels, gitModelPickerOpen, openPicker: openGitModelPicker, closePicker: closeGitModelPicker } = gitModelsState;

	return (
		/* 内容列 = 搜索工具条 +（搜索结果 | 当前 tab 内容）：tab 内容作为 children 传入，
		    搜索中整块被结果列表替换，侧栏导航保持可见（见 SettingsSearchBox）。 */
		<SettingsSearchBox entries={settingsSearchEntries} tabOrder={SETTINGS_TAB_IDS} query={settingsSearchQuery} onQueryChange={onSettingsSearchQueryChange} onPick={onSettingsSearchPick} containerRef={contentColumnRef} onScrollCapture={onScrollCapture}>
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
			{activeTab === "skillsediment" && (
				<TabsContent value="skillsediment" className="settings-panel min-w-0">
					<Suspense fallback={<SettingsTabLoading />}>
						<SkillSedimentTab
							draft={draftSettings}
							updateDraft={updateDraft}
							isDirty={isDirty}
							models={gitModels}
							modelsReport={gitModelsReport}
							modelsRefreshing={gitModelsRefreshing}
							onRefreshModels={() => reloadGitModels(true)}
							onToggleModelFavorite={onToggleModelFavorite}
							{...{ projects: props.projects, onSetProjectSkillSedimentAuto: props.onSetProjectSkillSedimentAuto, savedGlobalDefault: props.settings.skillSediment?.autoProposeEnabled === true }}
						/>
					</Suspense>
				</TabsContent>
			)}

			{/* ── 快捷键管理 tab（全局快捷键自定义，见 shared/shortcuts.ts 注册表） ── */}
			{activeTab === "shortcuts" && (
				<TabsContent value="shortcuts" className="settings-panel min-w-0">
					<Suspense fallback={<SettingsTabLoading />}>
						<ShortcutsTab draft={draftSettings} updateDraft={updateDraft} isDirty={isDirty} platform={props.appInfo.platform} onInvalidChange={onShortcutsInvalidChange} />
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

			{/* ── 连接 tab：手机配对与远端电脑统一管理 ── */}
			{activeTab === "connections" && (
				<TabsContent value="connections" className="settings-panel min-w-0 [overflow-anchor:none]">
					<Suspense fallback={<SettingsTabLoading />}>
						<ConnectionsTab remoteAvailable={remoteAvailable} phone={{ draft: draftSettings, updateDraft, webServiceChanging: props.webServiceChanging, onOpenWebService: props.onOpenWebService, onRestartWebService: props.onRestartWebService, resetKey: webTabResetKey }} />
					</Suspense>
				</TabsContent>
			)}

			{activeTab === "editors" && (
				<TabsContent key={activeTab} value={activeTab} className="settings-panel min-w-0">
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
							onPickGitModel={onPickGitModel}
							onToggleGitModelFavorite={onToggleModelFavorite}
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
					<ImageGenSettingsTab ref={imageGenRef} onDirtyChange={onImageGenDirtyChange} />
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
					<VideoGenSettingsTab ref={videoGenRef} onDirtyChange={onVideoGenDirtyChange} />
				</Suspense>
			</TabsContent>
			{/* ACP 草稿保挂载，并禁用重新显示时的整页淡入，避免切换/保存看起来像刷新。 */}
			<TabsContent value="acp" forceMount={acpVisited || undefined} className="settings-panel min-w-0 animate-none" hidden={activeTab !== "acp"}>
				<Suspense fallback={<SettingsTabLoading />}>
					<AcpToolsTab ref={acpToolsRef} onDirtyChange={onAcpDirtyChange} />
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
	);
}
