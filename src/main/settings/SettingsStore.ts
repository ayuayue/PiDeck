import { app, BrowserWindow, Menu } from "electron";
import { readFileSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { ipcChannels } from "../../shared/ipc";
import { DEFAULT_LOGO_STYLE } from "../../shared/types/settings";
import { migrateBrandLogo, sanitizeBrandingPatch } from "./brandingSettings";
import { DEFAULT_IMAGE_GEN_OUTPUT_FORMAT, DEFAULT_IMAGE_GEN_SIZE, DEFAULT_IMAGE_GEN_WATERMARK, parseImageGenOutputFormat, parseImageGenSize, parseImageGenWatermark } from "../../shared/imageGenParams";
import { DEFAULT_RECENT_PAGE_SIZE, DEFAULT_SESSION_PAGE_SIZE, normalizeSidebarPageSize } from "../../shared/sidebarPaging";
import { normalizeFileIconSize, normalizeFileIconTheme } from "../../shared/types/fileIconTheme";
import {
	createDefaultExternalEditorSettings,
	createDefaultSkillSedimentSettings,
	createDefaultSoundAlertSettings,
	DEFAULT_PET_SCALE,
	DEFAULT_TOAST_DURATION_MS,
	TOAST_DURATION_STICKY_MS,
	normalizeSoundAlertSettings,
	type AppSettings,
	type TerminalConfirmCloseMode,
	type TerminalCursorStyle,
	type TerminalThemeId,
} from "../../shared/types";
import { applySessionAutoArchiveSettingsFromDisk, createDefaultSessionAutoArchiveSettings, sanitizeSessionAutoArchivePatch } from "../../shared/types/sessionAutoArchive";
import { normalizePinnedSessionIds } from "../../shared/pinnedSessions";
import { normalizeSessionSortMode } from "../../shared/sessionSort";
import { normalizeProjectSortMode } from "../../shared/projectSort";
import { normalizeHiddenModules } from "../../shared/hiddenModules";
import { normalizeHiddenComposerFeatures } from "../../shared/composerFeatures";
import { normalizeHiddenComposerMetrics } from "../../shared/composerMetrics";
import { parseBusySendDelivery } from "../../shared/busySendDelivery";
import { parseSessionStatusPlacement } from "../../shared/sessionStatusPlacement";
import { normalizeTpsDisplayMode } from "../../shared/tps";
import { sanitizeShortcutOverrides } from "../../shared/shortcuts";
import { normalizeThemeSchedule } from "../../shared/themeSchedule";
import { normalizeEnhanceModel } from "../../shared/enhanceModelPreference";
import { applyEnhanceSystemPromptPatch, sanitizeEnhanceSystemPrompt } from "../../shared/enhanceSystemPrompt";
import { normalizeQuickMessages } from "../../shared/quickMessages";
import { sanitizePiCustomPaths } from "../pi/piCustomPaths";
import { normalizeProxyList, sanitizeOptionalPositiveIntMs, sanitizeOptionalRetryCount } from "./settingsSanitizers";
import { applyWebRemoteSettingsFromDisk, sanitizeWebRemoteSettingsPatch } from "./webRemoteSettingsSanitize";
import { applySkillSedimentSettingsFromDisk, sanitizeSkillSedimentSettingsPatch } from "./skillSedimentSettingsSanitize";
import { sanitizeCustomThemeSnapshot } from "../../shared/customThemes";
import { normalizeThemeAppearance } from "../../shared/themeSkinMigration";
import { sanitizeAcpToolConfigDefaults, sanitizeAcpTools } from "../acp/acpToolConfig";
import { normalizeFontSizeMode, normalizeOptionalFontSizeMode } from "../../shared/fontSize";
import { normalizeChatLineHeightMode } from "../../shared/chatLineHeight";
import { clampSessionTabMaxWidth, SESSION_TAB_MAX_WIDTH_DEFAULT } from "../../shared/sessionTabWidth";
import { applyLiteMode, filterLiteModeOverriddenPatch, normalizeLiteMode } from "../../shared/liteMode";
import { getAppLogger } from "../logging/sharedLogger";
import { normalizeRemoteProjectTrustRecords } from "../remote/RemoteProjectTrust";
import { setConfiguredGitPath } from "../git/gitExecutable";
import { renameWithRetry } from "../utils/fsRetry";
import { resolveLocalPiAgentDir } from "../config/localPiAgentDir";
/** 桌面端 settings.json（userData），与 pi agent settings 分离 */
function desktopSettingsPath() {
	return join(app.getPath("userData"), "settings.json");
}
/** 本机 pi agent 的 settings.json 路径。 */
function piAgentSettingsPath() {
	return join(resolveLocalPiAgentDir(app.getPath("home")), "settings.json");
}
/** 同步读取桌面 settings.json（app.ready 前可用）。文件缺失时返回空对象。 */
function readDesktopSettingsSync(): Partial<AppSettings> {
	try {
		const raw = readFileSync(desktopSettingsPath(), "utf8");
		return JSON.parse(raw) as Partial<AppSettings>;
	} catch {
		return {};
	}
}
/**
 * 在 app.ready 之前同步读取 Chromium 沙箱偏好。
 * `no-sandbox` 必须在 ready 前 append，否则本进程已无法改 Chromium 启动参数。
 * 缺省 false：保持历史兼容（Windows 安全软件/旧驱动）。
 * 可传入共享快照（readBootPreferences）：避免启动阶段重复读盘。
 */
export function readElectronChromiumSandboxPreference(settings: Partial<AppSettings> = readDesktopSettingsSync()): boolean {
	return settings.electronChromiumSandbox === true;
}
/**
 * 在 app.ready 之前同步读取单实例偏好。
 * 版本级单实例锁必须在 ready 前申请（见 main/singleInstance.ts）。
 * 缺省 true：同一版本再次打开时复用窗口；不同版本始终可并行。
 * 可传入共享快照（readBootPreferences）：避免启动阶段重复读盘。
 */
export function readSingleInstancePreference(settings: Partial<AppSettings> = readDesktopSettingsSync()): boolean {
	const value = settings.singleInstance;
	// 未配置时默认开启单实例；只有显式 false 才允许同版本多开。
	return value !== false;
}
/**
 * 在 app.ready 之前同步读取桌面宠物开关（启动时快照）。
 * Linux 的 XWayland 兼容层（见 main/linuxDisplayBackend.ts，#108）必须在 ready 前
 * 决定是否强制 ozone-platform=x11，而宠物是该兼容层的唯一受益者，故以此为准。
 * 缺省 false：未启用宠物的 Linux 用户走原生显示后端，主窗口不受兼容层影响。
 * 可传入共享快照（readBootPreferences）：避免启动阶段重复读盘。
 */
export function readPetEnabledPreference(settings: Partial<AppSettings> = readDesktopSettingsSync()): boolean {
	return settings.petEnabled === true;
}

/**
 * ready 前启动偏好的合并读取（index.ts 模块顶层）：一次文件读取返回三个启动快照值，
 * 替代三个 helper 各自 readFileSync+JSON.parse 的重复 IO（2026-10 启动审计）。
 * 启动后调用方（PetWindow/EnvironmentDoctor）继续走各 helper 的独立读取，语义不变。
 */
export function readBootPreferences() {
	const settings = readDesktopSettingsSync();
	return {
		electronChromiumSandbox: readElectronChromiumSandboxPreference(settings),
		singleInstance: readSingleInstancePreference(settings),
		petEnabled: readPetEnabledPreference(settings),
	};
}

/**
 * 读取 pi agent 的 settings.json 并从中提取 showThinking（取 hideThinkingBlock 的反值）。
 * pi CLI 的 hideThinkingBlock 语义：true=隐藏思考，false=显示思考。
 * 桌面端 showThinking 语义：true=显示，false=隐藏。
 * 映射：showThinking = !hideThinkingBlock
 * 若 pi agent 文件不存在或 hideThinkingBlock 未设置，返回 undefined。
 */
/**
 * (size, mtime) 结果缓存（2027-02 性能审计）：settingsStore.get() 全仓 200+ 调用点
 * （每次 RPC 取 rpcTimeout、settings:get IPC、update 收尾……），原先每次都同步
 * readFileSync + JSON.parse ~/.pi/agent/settings.json——Windows+杀软下每跳 0.1-0.5ms，
 * 消息发送/spawn 密集期累积微卡顿。文件未变时结果必然一致，stat 判据复用。
 */
const piAgentShowThinkingCache = new Map<string, { size: number; mtimeMs: number; value: boolean | undefined }>();

function readPiAgentShowThinking(): boolean | undefined {
	try {
		const path = piAgentSettingsPath();
		const info = statSync(path);
		const cached = piAgentShowThinkingCache.get(path);
		if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
			return cached.value;
		}
		const agentRaw = readFileSync(path, "utf8");
		const agentSettings = JSON.parse(agentRaw) as Record<string, unknown>;
		const value = typeof agentSettings.hideThinkingBlock === "boolean" ? !agentSettings.hideThinkingBlock : undefined;
		piAgentShowThinkingCache.set(path, { size: info.size, mtimeMs: info.mtimeMs, value });
		return value;
	} catch {
		// 文件不存在或解析失败，静默忽略
	}
	return undefined;
}

const defaultSettings: AppSettings = {
	useNativeTitleBar: false,
	showNativeMenu: false,
	sendShortcut: "enter-send",
	// 全局快捷键覆盖：空对象 = 全部走平台默认（见 shared/shortcuts.ts SHORTCUT_DEFS）
	shortcuts: {},
	theme: "system",
	themeScheduleLightStart: "07:00",
	themeScheduleDarkStart: "19:00",
	accent: "default",
	themeStyle: "classic",
	themePalette: "classic-green",
	fileIconTheme: "material",
	fileIconSize: 20,
	logoStyle: DEFAULT_LOGO_STYLE,
	logoStylePdMigrated: true,
	// 自定义 logo 图（data URL）与显示名称：默认空 = 未启用，旧 settings.json 缺这两个键也走这里
	logoCustomImage: "",
	appDisplayName: "",
	customThemeOverrides: {},
	backgroundImage: "",
	backgroundImageOpacity: 0.8,
	weWorkshopDir: "",
	weWallpaperId: "",
	language: "system",
	// 默认最大化：与历史 createWindow 在 ready-to-show 后 maximize() 的行为一致
	// （1480×960 只是最大化前的兜底尺寸，不是最终展示态）
	startupWindowMode: "last",
	piEnvironmentChecked: false,
	sessionTabOpenMode: "preview",
	// 草稿本按项目隔离：切项目时右栏草稿随之切换；「全局」为所有项目共用一份
	scratchPadScope: "project",
	// 侧栏分组标题栏冻结默认关闭：保持历史行为（标题随列表滚走），用户可在设置里开启
	sidebarStickyGroupHeaders: false,
	// 侧栏滚动条默认显示：长列表需要能拖动；关掉等于恢复旧观感（只有滚轮）
	sidebarShowScrollbar: true,
	// 会话列表展开步长默认 5：侧栏没有虚拟列表，一次渲染几百行会卡；0 = 全部
	sidebarSessionPageSize: DEFAULT_SESSION_PAGE_SIZE,
	// 活动页「最近会话」步长默认 10（与旧行为一致）；0 = 全部
	sidebarRecentPageSize: DEFAULT_RECENT_PAGE_SIZE,
	// 新项目默认追加到末尾：历史行为，改成 top 时新添加的项目插到列表最前
	newProjectPosition: "bottom",
	// 默认开启：标题由当前 pi 模型异步生成，侧栏不再全是「新会话」；
	// 会额外消耗一次模型调用和少量 token，设置说明已写明，用户可随时关闭。
	autoSessionTitle: true,
	// 忙碌时发送默认「插入当前回合」（对齐 pi 历史行为）；dsh 会话此前默认排队，
	// 统一后由本设置项决定，用户可在常用设置→会话中改回。
	busySendDelivery: "steer",
	tpsDisplayMode: "streaming",
	// 快捷消息：**遗留字段**。新版本清单存在 userData/quick-messages.json（QuickMessageStore），
	// 出厂值在随包资源 quick-messages.default.json，不再硬编码。这里保留空数组作为默认值，
	// 旧数据（升级前用户改过的条目）仍会在读取时原样保留，供首次迁移作种子。
	quickMessages: [],
	enableGitManagement: true,
	gitCommitMessagePrompt: `请根据以下 git diff 生成一条中文 git commit message。

变更描述：
{diff}

Gitmoji 对应关系：
✨ feat - 新功能
🐛 fix - Bug 修复
📚 docs - 文档更新
💎 style - 代码格式
♻️ refactor - 重构
🧪 test - 测试
🔧 chore - 构建/工具

要求：
1. 使用对应的 Gitmoji 开头
2. 第一行简要说明修改的模块和做了什么
3. 后续用 - 列出具体变更点
4. 直接输出 commit 消息，不要解释`,
	// 默认不指定模型，避免升级后在用户尚未配置 provider 时隐式调用错误模型。
	gitCommitMessageProvider: "",
	gitCommitMessageModel: "",
	// 空串 = 自动解析（PATH 中的 git → 各平台已知安装位置）；用户可在 Git 设置页显式指定。
	gitExecutablePath: "",
	dshRunnerNodePath: "",
	closeToTray: true,
	// 默认单实例：托盘隐藏后再次点击快捷方式会唤起原窗口，而不是再开一个进程
	singleInstance: true,
	enableNotifications: true,
	// 声音提醒默认开启（完成/异常），等待输入默认关闭（避免提问刷屏）
	soundAlert: createDefaultSoundAlertSettings(),
	// Ask 提问系统通知默认关闭：与通用通知解耦，避免非聚焦会话每次提问都打扰
	askNotificationEnabled: false,
	// 仅失焦提醒默认关闭：窗口在前台时照常提醒（用户抱怨「明明一直在看还一直响铃」时可自行打开）
	alertOnlyWhenUnfocused: false,
	// 人文关怀提醒默认开启：用户可在设置中随时关闭
	agentCountReminderEnabled: true,
	// 公告通知默认开启：新公告弹 toast 提醒（弹出时机另有忙碌延迟控制）
	announcementNotificationEnabled: true,
	// toast 展示时长：全局统一时长（见 AppSettings.toastDurationMs）
	toastDurationMs: DEFAULT_TOAST_DURATION_MS,
	showThinking: readPiAgentShowThinking() ?? true,
	// 流式对话设置：默认自动展开中间过程（思考/工具详情随最新轮流式展开）。
	expandInterimDuringStream: true,
	// 最新过程组默认不自动展开：组头已报「正在…」与实时详情，说明里可一键改为自动跟进。
	expandLatestProcessGroup: false,
	showDevTools: false,
	developerDiagnostics: false,
	// 默认关闭 Chromium 沙箱：与历史 Windows no-sandbox 兼容策略一致
	electronChromiumSandbox: false,
	piProxyEnabled: false,
	piProxyUrl: "http://127.0.0.1:7890",
	piProxyBypass: "localhost,127.0.0.1,::1",
	piProxyProviders: [],
	piProxyModels: [],
	acpProxyEnabled: false,
	acpProxyUrl: "http://127.0.0.1:7890",
	acpProxyBypass: "localhost,127.0.0.1,::1",
	desktopProxyEnabled: false,
	desktopProxyUrl: "http://127.0.0.1:7890",
	desktopProxyBypass: "localhost,127.0.0.1,::1",
	customPiPath: "",
	piCustomPaths: [],
	wslEnabled: false,
	wslDistro: "Ubuntu",
	wslUser: "root",
	telemetryEnabled: true,
	webServiceEnabled: false,
	webServiceHost: "0.0.0.0",
	webServicePort: 8765,
	webServiceRequiresAuth: true,
	webLiteCompatEnabled: false,
	rpcTimeout: 600_000,
	linkOpenMode: "external",
	workspaceContentOpenMode: "split",
	contentMaxWidth: 1800,
	// 内容区宽度默认 80%：轻微留白兼顾阅读舒适（1826px 面板 → 内容 1461px）；
	// 分屏窄栏时由容器查询自动收敛，详见 foundation.css --chat-content-pct。
	chatContentWidthPct: 80,
	// 会话状态默认显示在输入框上方折叠条（另一选项：右侧边栏下半区）
	sessionStatusPlacement: "composer",
	// 发送后自动滚动到最新：默认开启（与历史行为一致），显式 false 才关闭
	scrollToLatestOnSend: true,
	// 会话 Tab 最大宽度默认 104px：与旧硬编码 max-w-[104px] 一致，迁移零回归。
	navigationMode: "tabs",
	sessionTabMaxWidth: SESSION_TAB_MAX_WIDTH_DEFAULT,
	maxEditorFileSizeMB: 5,
	externalEditors: createDefaultExternalEditorSettings(),

	// 桌面宠物默认关闭：关闭后应用与现状完全一致，零回归风险
	petEnabled: false,
	petId: "clawd",
	petAlwaysOnTop: true,
	petScale: DEFAULT_PET_SCALE,
	// 巡游默认开启：宠物 idle 时自动沿屏幕底部左右走动，业务态出现即让位
	petPatrolEnabled: true,
	// 巡游碰边后 idle 停顿默认 5 分钟
	petPatrolPauseMin: 5,

	// ── 悬浮球（floater）：默认关闭；开启后主窗口可隐藏为常驻小圆点 ──
	floatingBallEnabled: false,
	floatingBallExpandTarget: "mini",
	floatingBallAlwaysOnTop: true,
	floatingBallShowRunningBadge: true,
	floatingBallSnapToEdge: true,

	// ── 闲置 agent 内存优化：自动释放长时间闲置的 agent 进程 ──
	// 默认开启；保留最近闲置的 1 个；连续闲置 5 分钟才可释放
	idleAgentAutoRelease: true,
	idleAgentKeepCount: 1,
	idleAgentTimeoutMin: 5,
	...createDefaultSessionAutoArchiveSettings(),
	// 极简模式默认关。开启后的覆盖不写回这些字段，关掉开关即恢复用户原值。
	liteMode: false,

	// 默认按需启动，避免静置时常驻备用进程；可在设置开启预热
	standbyRuntimeEnabled: false,

	// session-store 默认开；置 false 可回退纯 TS 解析。
	sessionStoreEnabled: true,
	// CUA / 记忆 / 浏览器 Agent 均默认关闭（关闭时不改动 pi 的 mcp.json 或监听端点）。
	cuaEnabled: false,
	cuaAutoApprove: true,
	agentMemoryEnabled: false,
	agentMemoryAutoLearnEnabled: false,
	skillSediment: createDefaultSkillSedimentSettings(),

	// 浏览器 Agent 默认关闭：不注册 browser_* 工具，端点是否监听取决于 CUA 是否已开启。
	// 开启后写动作默认免审批（与 CUA 一致）；关闭自动审批后逐次确认。
	browserAgentEnabled: false,
	browserAgentAutoApprove: true,

	favoriteModels: [],
	// 提供商与模型显示开关默认全显示：隐藏列表为空 = 不隐藏任何提供商/模型
	hiddenProviders: [],
	hiddenModels: [],
	hiddenAuthProviders: [],
	// 功能模块默认全显示：隐藏列表为空 = 不隐藏任何模块（对现有用户零行为变化）
	hiddenModules: [],
	// 输入框功能入口默认全显示（清单见 shared/composerFeatures.ts）
	hiddenComposerFeatures: [],
	hiddenComposerMetrics: [],
	// 供应商卡片自定义顺序：空数组 = 未自定义，按配置原序展示
	providerOrder: [],
	dshProviderOrder: [],
	acpEnabled: false,
	acpShowDiscoveredSessions: false,
	acpTools: [],
	// 工具级配置记忆默认空：未记忆时新建会话保持 CLI 自己的默认值。
	acpToolConfigDefaults: {},

	// ── 扩展管理 ──
	/** 用户手动移除的内置扩展，启动时跳过自动部署 */
	removedBuiltInExtensions: [],
	/** 用户禁用的扩展（scope+source）；非空时 RPC 启动走白名单模式 */
	disabledExtensions: [],
	/** 白名单总开关：true 时不走 -e 注入，默认加载全部扩展（防御启动失败） */

	// ── 技能管理 ──
	/** 旧版技能禁用记录（小写 name）；现代版本写 pi 原生过滤规则，此字段仅由启动迁移读取并清理 */
	disabledSkills: [],

	// ── 提示词模板管理 ──
	/** 旧版提示词禁用记录（小写 name）；现代版本写 pi 原生过滤规则，此字段仅由启动迁移读取并清理 */
	disabledPrompts: [],

	// 生图参数：记在 composer 底栏，跨会话复用；缺省不指定分辨率、不带水印
	imageGenSize: DEFAULT_IMAGE_GEN_SIZE,
	imageGenWatermark: DEFAULT_IMAGE_GEN_WATERMARK,
	imageGenOutputFormat: DEFAULT_IMAGE_GEN_OUTPUT_FORMAT,

	// 提示词增强模型：null = 跟随会话模型；设置页可指定固定模型
	enhanceModel: null,
	enhanceIncludeContext: false,
	// 输入预测：默认开启；关掉后渲染层不发请求、不展示建议
	promptSuggestionEnabled: true,
	// 输入预测模型：null = 跟随会话模型（与 enhanceModel 各自独立，互不影响）
	promptSuggestionModel: null,

	// ── 更新检测：检查永远自动；自动下载默认开启（v0.7.4 起取代 disableUpdateCheck）──
	autoDownloadUpdates: true,
	// pi-ai 模型目录自动更新：后台检查（与应用更新同一轮，2h 一次）发现新版本即自动拉取覆盖层，
	// 默认开；与设置页手动「更新到最新」同一链路（manifest 校验 + 上一版备份，可还原）。
	catalogAutoUpdate: true,
	// 更新源：默认国内 AtomGit 源（第一首选）；用户可切 GitHub 官方源（见 updateSources.ts）
	updateSource: "atomgit",
	// 自定义镜像前缀（保留向下兼容字段），空串 = 未填
	customUpdateSourceUrl: "",

	// ── Agent 后端：默认 pi（经典后端），用户可在设置中切换为 dsh ──
	// defaultAgentBackendManual=false 时由 resolveAutoAgentBackend 按安装情况自动选择：
	// 只装了 DSH runtime 而没有 pi → dsh，其余（只有 pi / 两者都有 / 都没有）→ pi。
	defaultAgentBackend: "pi",
	defaultAgentBackendManual: false,

	// ── DSH 外部会话：默认启动时只读扫磁盘入侧栏（不 boot host）──
	dshAutoImportSessions: true,

	// ── DSH host 手动停止：默认 false（按需自动启动）；用户在配置页停止后持久化，
	// 跨重启不再自动 fork（不想用 DSH 的用户不用反复停）──
	dshManualStopped: false,

	// ── DSH agent-team 实验预设：默认关（组合层完全不注入）；开启需重启 host 生效 ──
	dshAgentTeamPreset: false,

	// ── DSH runtime 迁移提示闩：默认 false（还没提示过）；展示后置位，跨重启不重弹 ──
	dshRuntimeMigrationNoticeShown: false,

	// ── Agent 启动诊断/加速：offline 默认关（保证 pi 启动时模型目录走网络刷新，
	// 用户新增/更新的模型能实时出现在模型列表）；扩展/技能默认加载 ──
	piRpcOffline: false,
	piRpcNoExtensions: false,
	piRpcNoSkills: false,

	// ── 远端项目 trust（P4.4b）：决策表存在这里，随配置备份一起走 ──
	// 缺省空表 = 未决策任何远端项目 ⇒ 远端 spawn 不传任何 trust flag（与历史行为逐字一致）。
	remoteProjectTrust: [],

	// 字体配置：默认使用系统字体；用户可通过自定义字体设置修改。
	// 出厂默认取 "default" 档：与 CSS token 基线（:root 无覆盖时）一致，
	// 避免「默认」档位名与实际出厂外观错位（旧默认 medium 比 default 大一档）。
	fontSize: "medium",
	uiFontSize: null,
	tabBarFontSize: null,
	chatFontSize: null,
	inputFontSize: null,
	chatLineHeight: "default", // 会话正文行距（#547）：基线档 = 当前出厂观感，升级不改变既有排版
	zoomFactor: 1,
	fontFamilyBase: "system",
	fontFamilyBaseCustom: "",
	fontFamilyMono: "system-mono",
	fontFamilyMonoCustom: "",
	// 会话内 Markdown 代码块默认横向滚动（历史观感）
	codeBlockWordWrap: false,
	// 聊天会话默认共用 chat-workspace：保持历史行为，开启后新会话才用独立子目录
	chatPerSessionWorkspace: false,
	// 减弱动效默认关闭（保留历史观感）
	reduceMotion: false,

	// 终端外观/行为默认值：主题 inherit 保持现有 pi-soft 跟随明暗行为，
	// scrollback 与 TerminalDock 原硬编码 5000 一致（升级后行为不变）。
	terminalTheme: "inherit",
	terminalFontSize: null,
	terminalFontFamily: "",
	terminalScrollback: 5000,
	terminalCursorStyle: "block",
	terminalCursorBlink: true,
	terminalCopyOnSelect: false,
	terminalPaddingY: 8,
	terminalConfirmClose: "running",
	terminalStartupCommand: "",
};

/**
 * updateSource 一次性迁移（v0.7.5 默认源 github → atomgit）：
 *
 * 背景：v0.7.5 把更新源默认值从 "github" 改为 "atomgit"（国内加速源第一首选），
 * 但设置对象是整体持久化的——旧用户 settings.json 里已写死 "github"，
 * spread 合并后仍会盖掉新默认值，永远享受不到 AtomGit 镜像。
 *
 * 规则（一次性，尊重用户后续选择）：
 * - 已迁移过（标记位 true）→ 不再改动，用户显式保存的 "github" 永远生效；
 * - 从未持久化过更新源（旧字段缺省，新装用户）→ 直接用新默认 atomgit，无需迁移；
 * - 持久化过 "github" 且未迁移 → 补迁移为 "atomgit" 并写标记，此后用户改回 github 不再干预。
 *
 * 纯函数直接改传入对象并返回是否发生了迁移：SettingsStore 依赖 electron，
 * node --test 无法直接 import 该模块，抽成纯函数才能做行为级单测。
 */
export function migrateUpdateSourceToAtomgit(settings: { updateSource?: unknown; updateSourceAtomgitMigrated?: unknown }): boolean {
	if (settings.updateSourceAtomgitMigrated === true) return false;
	if (settings.updateSource !== "github") return false;
	settings.updateSource = "atomgit";
	settings.updateSourceAtomgitMigrated = true;
	return true;
}

/** 供应商卡片自定义顺序的落盘上限：只防脏数组无限膨胀，正常配置远低于此值 */
const MAX_PROVIDER_ORDER_ENTRIES = 200;

const TERMINAL_THEME_IDS: readonly string[] = ["inherit", "solarized-light", "solarized-dark", "one-dark", "monokai"];
const TERMINAL_CURSOR_STYLES: readonly string[] = ["block", "bar", "underline"];
const TERMINAL_CONFIRM_CLOSE_MODES: readonly string[] = ["never", "running", "always"];

/** 数值设置回落：非有限数用 fallback，否则 clamp 到 [min,max] 并取整。 */
export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.round(value)));
}

/** 终端主题 id 白名单回落：脏数据（旧 JSON 任意字符串）一律回 inherit。 */
export function parseTerminalTheme(value: unknown): TerminalThemeId {
	return TERMINAL_THEME_IDS.includes(value as string) ? (value as TerminalThemeId) : defaultSettings.terminalTheme;
}

/** 终端光标形状白名单回落。 */
export function parseTerminalCursorStyle(value: unknown): TerminalCursorStyle {
	return TERMINAL_CURSOR_STYLES.includes(value as string) ? (value as TerminalCursorStyle) : defaultSettings.terminalCursorStyle;
}

/** 关闭确认策略白名单回落。 */
export function parseTerminalConfirmClose(value: unknown): TerminalConfirmCloseMode {
	return TERMINAL_CONFIRM_CLOSE_MODES.includes(value as string) ? (value as TerminalConfirmCloseMode) : defaultSettings.terminalConfirmClose;
}

/**
 * toast 展示时长的读取钳制：-1（常驻哨兵，见 TOAST_DURATION_STICKY_MS）与 [1000, 60000]
 * 的有限正数放行，其余（脏数据/越界/负数）回落默认值。
 * 磁盘 JSON 无类型，手工改坏不能让 toast 永不再消失；Infinity 不进这里（JSON 存不了）。
 */
function clampToastDurationMs(value: unknown): number {
	if (value === TOAST_DURATION_STICKY_MS) return TOAST_DURATION_STICKY_MS;
	if (typeof value !== "number" || !Number.isFinite(value) || value < 1000 || value > 60000) return DEFAULT_TOAST_DURATION_MS;
	return value;
}

/**
 * ACP 超时口径清洗：只接受正整数毫秒（上限 24h）；其余（脏数据/越界/负数/浮点）返回
 * undefined 回落代码内默认（stall 90s / turn 10min），不落盘脏值去骗看门狗。
 */
/**
 * 外部合并基准（#433/#501）：内存里有有效值、且磁盘原文里有这个键 → 用磁盘原文值；
 * 其余一律不进基准（手工键不在内存里；归一化成 undefined 的键也不算「内存状态」）。
 */
function buildMergeBaseline(settings: AppSettings, diskParsed: Partial<AppSettings>): Record<string, unknown> {
	const baseline: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(stripShowThinking(settings))) {
		if (value === undefined) continue;
		if (key in diskParsed) baseline[key] = (diskParsed as Record<string, unknown>)[key];
	}
	return baseline;
}

/** 去掉不持久化的 showThinking，得到真正会写进 settings.json 的内存视图。 */
function stripShowThinking(settings: AppSettings): Omit<AppSettings, "showThinking"> {
	const { showThinking: _unused, ...persistable } = settings;
	return persistable;
}

type SettingsPatch = Partial<AppSettings>;
type SettingsChange = (current: Readonly<AppSettings>) => SettingsPatch | undefined;
export type SettingsCommit = { previous: AppSettings; settings: AppSettings };

export class SettingsStore {
	private readonly filePath = desktopSettingsPath();
	private settings: AppSettings = { ...defaultSettings };

	/** 保存串行链：迁移钩子与 IPC 快速连续 update 不得交叉写同一文件（撕裂/乱序）。 */
	private saveChain: Promise<SettingsCommit | void> = Promise.resolve();

	async load() {
		// 主文件解析失败（撕裂写/外部改坏）时回退上一次原子保存留下的 .bak：
		// 直接重置默认值会静默丢掉用户的全部设置（代理/编辑器/快捷键/置顶等）。
		// .bak 也不可用（全新安装/首次保存前）才用默认值。
		const parsed = await this.readPersistedSettings();
		if (parsed === null) {
			this.settings = { ...defaultSettings };
		} else {
			this.settings = {
				...defaultSettings,
				...parsed,
				externalEditors: {
					...createDefaultExternalEditorSettings(),
					...(parsed.externalEditors ?? {}),
				},
			};
			// 兼容迁移：单维 themeSkin（样式与配色合一的旧模型）→ themeStyle + themePalette。
			// 逐字段校验，旧 id 映射与已下线皮肤（glass/liquid-glass）的回落在 shared/themeSkinMigration.ts；
			// 迁移后丢弃内存里的旧字段，下次保存即以两维新字段为准（磁盘旧值在迁移前仍可被旧版读取）。
			const appearance = normalizeThemeAppearance(this.settings);
			this.settings.themeStyle = appearance.themeStyle;
			this.settings.themePalette = appearance.themePalette;
			this.settings.fileIconTheme = normalizeFileIconTheme(this.settings.fileIconTheme);
			this.settings.fileIconSize = normalizeFileIconSize(this.settings.fileIconSize);
			delete this.settings.themeSkin;
			// 兼容清理：过程组已转正为唯一展示方式（平铺渲染下线），旧 settings.json 里的
			// processGroupDisplay 开关字段直接丢弃，不再回读、也不会被后续保存写回。
			delete (this.settings as AppSettings & { processGroupDisplay?: unknown }).processGroupDisplay;
			// 最新过程组自动展开开关：旧配置缺字段/脏值回落 false（默认全部折叠）。
			if (typeof this.settings.expandLatestProcessGroup !== "boolean") {
				this.settings.expandLatestProcessGroup = defaultSettings.expandLatestProcessGroup;
			}
			// 新增布尔开关按旧 settings.json 的缺省/脏数据回落，避免字符串值让 UI 或 pi env 误判。
			if (typeof this.settings.autoSessionTitle !== "boolean") {
				this.settings.autoSessionTitle = defaultSettings.autoSessionTitle;
			}
			// 侧栏分组标题栏冻结开关同理：旧配置缺字段/脏值回落 false（默认关闭 = 历史行为）。
			if (typeof this.settings.sidebarStickyGroupHeaders !== "boolean") {
				this.settings.sidebarStickyGroupHeaders = defaultSettings.sidebarStickyGroupHeaders;
			}
			// 侧栏滚动条开关同理：旧配置缺字段/脏值回落 true（显示 = 可拖动，避免长列表只能滚轮）。
			if (typeof this.settings.sidebarShowScrollbar !== "boolean") {
				this.settings.sidebarShowScrollbar = defaultSettings.sidebarShowScrollbar;
			}
			// 会话列表展开步长：非数字/越界夹回可用区间，0 保留（= 一次展开全部）。
			this.settings.sidebarSessionPageSize = normalizeSidebarPageSize(this.settings.sidebarSessionPageSize, DEFAULT_SESSION_PAGE_SIZE);
			// 活动页「最近会话」步长同理。
			this.settings.sidebarRecentPageSize = normalizeSidebarPageSize(this.settings.sidebarRecentPageSize, DEFAULT_RECENT_PAGE_SIZE);
			// 新项目插入位置只认两个枚举；缺字段/脏值回落 bottom（历史行为）。
			if (this.settings.newProjectPosition !== "top" && this.settings.newProjectPosition !== "bottom") {
				this.settings.newProjectPosition = defaultSettings.newProjectPosition;
			}
			// 代码块换行开关同理：旧配置缺字段/脏值回落 false（默认横滚 = 历史行为）。
			if (typeof this.settings.codeBlockWordWrap !== "boolean") {
				this.settings.codeBlockWordWrap = defaultSettings.codeBlockWordWrap;
			}
			// 每会话独立聊天工作区：缺字段/脏值回落 false（= 所有聊天共用一个目录）。
			if (typeof this.settings.chatPerSessionWorkspace !== "boolean") {
				this.settings.chatPerSessionWorkspace = defaultSettings.chatPerSessionWorkspace;
			}
			// 减弱动效开关同理：旧配置缺字段/脏值回落 false（默认不降级 = 历史观感）。
			if (typeof this.settings.reduceMotion !== "boolean") {
				this.settings.reduceMotion = defaultSettings.reduceMotion;
			}
			// 公告通知开关同理：旧配置缺字段回落 true（默认开启），脏数据（字符串等）也回落。
			if (typeof this.settings.announcementNotificationEnabled !== "boolean") {
				this.settings.announcementNotificationEnabled = defaultSettings.announcementNotificationEnabled;
			}
			// 极简模式同理：旧配置缺字段/脏值回落 false，避免字符串被当成已开启。
			if (typeof this.settings.liteMode !== "boolean") {
				this.settings.liteMode = defaultSettings.liteMode;
			}
			// 仅失焦提醒开关同理：旧配置缺字段回落 false（默认照常提醒），脏数据也回落，避免真值误静音全程。
			if (typeof this.settings.alertOnlyWhenUnfocused !== "boolean") {
				this.settings.alertOnlyWhenUnfocused = defaultSettings.alertOnlyWhenUnfocused;
			}
			// toast 展示时长：旧 settings.json 缺字段或脏值（0/负数/超大/字符串）钳回默认，
			// 避免升级后 toast 永不再消失或瞬间消失。
			this.settings.toastDurationMs = clampToastDurationMs(this.settings.toastDurationMs);
			this.settings.tpsDisplayMode = normalizeTpsDisplayMode(this.settings.tpsDisplayMode);
			// 终端设置：旧 JSON 缺字段由 spread 默认值兕底；磁盘无类型，枚举/数值/字符串字段
			// 逐一回落或钳制，避免 xterm 拿到非法 scrollback/fontSize 直接抛错。
			this.settings.terminalTheme = parseTerminalTheme(this.settings.terminalTheme);
			this.settings.terminalCursorStyle = parseTerminalCursorStyle(this.settings.terminalCursorStyle);
			this.settings.terminalConfirmClose = parseTerminalConfirmClose(this.settings.terminalConfirmClose);
			this.settings.terminalScrollback = clampNumber(this.settings.terminalScrollback, 0, 200_000, defaultSettings.terminalScrollback);
			this.settings.terminalPaddingY = clampNumber(this.settings.terminalPaddingY, 0, 32, defaultSettings.terminalPaddingY);
			// terminalFontSize 为 null 表示「跟随 UI 字号」，放行 null；数值时钳到 [6,32]
			if (this.settings.terminalFontSize !== null && typeof this.settings.terminalFontSize !== "number") {
				this.settings.terminalFontSize = defaultSettings.terminalFontSize;
			} else if (typeof this.settings.terminalFontSize === "number") {
				this.settings.terminalFontSize = Math.min(32, Math.max(6, Math.round(this.settings.terminalFontSize)));
			}
			if (typeof this.settings.terminalFontFamily !== "string") this.settings.terminalFontFamily = "";
			if (typeof this.settings.terminalStartupCommand !== "string") this.settings.terminalStartupCommand = "";
			if (typeof this.settings.terminalCursorBlink !== "boolean") this.settings.terminalCursorBlink = defaultSettings.terminalCursorBlink;
			if (typeof this.settings.terminalCopyOnSelect !== "boolean") this.settings.terminalCopyOnSelect = defaultSettings.terminalCopyOnSelect;
			// 兼容迁移：内置 CommitMono 字体已移除（打包瘦身），旧设置里的 "commit-mono"
			// 不再存在于 AppFontMonoMode 枚举，统一回退到系统等宽字体，避免类型漂移。
			// 注意：磁盘 JSON 是无类型的，旧值可能是已删除的枚举项，先拓宽为 string 再比较。
			const persistedMonoFont: string = this.settings.fontFamilyMono;
			if (persistedMonoFont === "commit-mono") {
				this.settings.fontFamilyMono = "system-mono";
			}
			// 兼容迁移：更新源默认 github → atomgit（一次性，写标记后尊重用户显式选择）。
			if (migrateUpdateSourceToAtomgit(this.settings)) {
				// 迁移后立即落盘：防止后续任一次保存把未迁移状态写回（与宽度迁移同策略）
				void this.save().catch(() => undefined);
			}
			// 忙碌时投递行为来自旧 JSON 时可能是任意值；回落默认，避免发送链路带着坏语义。
			this.settings.busySendDelivery = parseBusySendDelivery(this.settings.busySendDelivery);
			// 会话状态显示位置同理：旧 JSON 缺字段或坏值回落默认。
			this.settings.sessionStatusPlacement = parseSessionStatusPlacement(this.settings.sessionStatusPlacement);
			// 兼容迁移：旧版 contentMaxWidth(px) → chatContentWidthPct(%)。
			// 语义从「最大宽度 px」变为「占面板百分比」，无法精确换算（面板宽度可变），
			// 用线性映射保留旧值感觉：800→60%、1400→84%、1800(不限)→100%。
			this.migrateContentWidth();
			// 会话 Tab 最大宽度：磁盘 JSON 无类型，手工改坏（非数字/超界）时钳回合法区间。
			this.settings.navigationMode = this.settings.navigationMode === "simple" ? "simple" : "tabs";
			// 草稿本作用域：手改/旧 JSON 的未知值回落「项目」，避免 IPC 带着坏作用域。
			this.settings.scratchPadScope = this.settings.scratchPadScope === "global" ? "global" : "project";
			this.settings.sessionTabMaxWidth = clampSessionTabMaxWidth(this.settings.sessionTabMaxWidth);
			// 兼容迁移：全局用量自动查询开关已删除（改为每个 provider 徽章/弹窗里的开关）。
			this.migrateRemovedUsageAutoQuerySwitch();
			// 兼容迁移：「新一轮开始时收起上一轮」开关已删除，改为恒定行为（见 useTurnExecution）。
			this.migrateRemovedCollapsePrevRunsSwitch();
			// 兼容迁移：按供应商/模型过滤的代理白名单，旧数据缺省为 []（不按名单过滤，保持全局行为）。
			this.normalizePiProxyProviders();
			this.normalizePiProxyModels();
			// 生图尺寸/水印来自旧 JSON 时可能非法；回落默认，避免底栏和下一次请求带着坏值。
			this.settings.imageGenSize = parseImageGenSize(this.settings.imageGenSize) ?? DEFAULT_IMAGE_GEN_SIZE;
			this.settings.imageGenWatermark = parseImageGenWatermark(this.settings.imageGenWatermark, DEFAULT_IMAGE_GEN_WATERMARK);
			this.settings.imageGenOutputFormat = parseImageGenOutputFormat(this.settings.imageGenOutputFormat) ?? DEFAULT_IMAGE_GEN_OUTPUT_FORMAT;
			this.settings.theme = this.normalizeThemeMode(this.settings.theme);
			const schedule = normalizeThemeSchedule({
				lightStart: this.settings.themeScheduleLightStart,
				darkStart: this.settings.themeScheduleDarkStart,
			});
			this.settings.themeScheduleLightStart = schedule.lightStart;
			this.settings.themeScheduleDarkStart = schedule.darkStart;
			// 置顶状态只接受稳定、非空的 SessionRecord id；旧设置缺省时自然回落为空。
			this.settings.pinnedSessionIds = normalizePinnedSessionIds(parsed.pinnedSessionIds);
			applySessionAutoArchiveSettingsFromDisk(this.settings, parsed);
			this.settings.sessionSortMode = normalizeSessionSortMode(parsed.sessionSortMode);
			this.settings.projectSortMode = normalizeProjectSortMode(parsed.projectSortMode);
			this.settings.acpEnabled = parsed.acpEnabled === true;
			this.settings.acpShowDiscoveredSessions = parsed.acpShowDiscoveredSessions === true;
			// ACP 工具登记表：手改 settings.json 的脏条目在加载边界归一，不等到首次 update。
			this.settings.acpTools = sanitizeAcpTools(parsed.acpTools);
			// ACP 工具级配置记忆：手改 settings.json 的脏工具/脏选项在加载边界归一。
			this.settings.acpToolConfigDefaults = sanitizeAcpToolConfigDefaults(parsed.acpToolConfigDefaults);
			// ACP 超时口径：正整数毫秒；脏值丢弃回落代码内默认（stall 默认关闭 / turn 15min）。
			this.settings.acpPromptStallTimeoutMs = sanitizeOptionalPositiveIntMs(parsed.acpPromptStallTimeoutMs);
			this.settings.acpPromptTurnTimeoutMs = sanitizeOptionalPositiveIntMs(parsed.acpPromptTurnTimeoutMs);
			// ACP 自动重试：开关只认真布尔（缺省 undefined = 默认开启），次数/退避为整数，脏值丢弃回落默认。
			this.settings.acpTurnRetryEnabled = typeof parsed.acpTurnRetryEnabled === "boolean" ? parsed.acpTurnRetryEnabled : undefined;
			this.settings.acpTurnRetryMaxRetries = sanitizeOptionalRetryCount(parsed.acpTurnRetryMaxRetries);
			this.settings.acpTurnRetryBaseDelayMs = sanitizeOptionalPositiveIntMs(parsed.acpTurnRetryBaseDelayMs);
			// 字号档位：旧版本有 5 档（多一个已删除的 "default"），现在是 4 档（紧凑/中/大/特大）。
			// 刻意不做迁移框架——任何不在档位表里的历史值一律落到「中」，旧用户升级后自动等于中；
			// 同时避免 UI 下拉读到未知值时变成空白。null（跟随全局）必须保持 null。
			this.settings.fontSize = normalizeFontSizeMode(this.settings.fontSize);
			this.settings.uiFontSize = normalizeOptionalFontSizeMode(this.settings.uiFontSize);
			this.settings.tabBarFontSize = normalizeOptionalFontSizeMode(this.settings.tabBarFontSize);
			this.settings.chatFontSize = normalizeOptionalFontSizeMode(this.settings.chatFontSize);
			this.settings.inputFontSize = normalizeOptionalFontSizeMode(this.settings.inputFontSize);
			// 会话正文行距（#547）：旧 JSON 没有该字段/存了已删除的档位，都回落基线档。
			this.settings.chatLineHeight = normalizeChatLineHeightMode(this.settings.chatLineHeight);
			// 声音提醒来自旧 JSON 时可能缺字段/非法；统一归一化（旧数据自动获得默认配置）。
			this.settings.soundAlert = normalizeSoundAlertSettings(parsed.soundAlert);
			// git 可执行文件路径来自旧 JSON 时可能是脏值（非字符串）；回落空串（自动解析），
			// 避免 spawn 拿到非字符串路径把整个 Git 面板打挂。
			this.settings.gitExecutablePath = typeof parsed.gitExecutablePath === "string" ? parsed.gitExecutablePath.trim() : "";
			this.settings.dshRunnerNodePath = typeof parsed.dshRunnerNodePath === "string" ? parsed.dshRunnerNodePath.trim() : "";
			// DSH 手动停止标记来自旧 JSON 时可能是脏值（字符串等）；非布尔一律回落 false，
			// 否则一个 "true" 字符串会让 host 永远起不来，且 UI 开关状态不可信。
			if (typeof this.settings.dshManualStopped !== "boolean") {
				this.settings.dshManualStopped = false;
			}
			// agent-team 实验预设开关同理：非布尔一律回落 false（默认关，脏值不得误开实验域）。
			if (typeof this.settings.dshAgentTeamPreset !== "boolean") {
				this.settings.dshAgentTeamPreset = false;
			}
			// 迁移提示闩同理：非布尔回落 false（旧 JSON 缺字段 = 还没提示过，首次启动照常提示一次）。
			if (typeof this.settings.dshRuntimeMigrationNoticeShown !== "boolean") {
				this.settings.dshRuntimeMigrationNoticeShown = false;
			}
			// 快捷键覆盖来自旧 settings.json 时可能是脏值（未知 id / 非法 accelerator）；
			// 统一清洗，坏条目回落平台默认，避免主进程匹配读到无效键。
			this.settings.shortcuts = sanitizeShortcutOverrides(parsed.shortcuts, process.platform);
			// 快捷消息来自旧 JSON 时可能是脏值（非数组/含空白与重复项/超长）：统一清洗，
			// 避免把脏值当成迁移种子写进配置文件；缺字段回落空数组（“没有旧数据”），
			// 不要在这里注入出厂清单——出厂清单改由随包资源文件提供。
			this.settings.quickMessages = normalizeQuickMessages(parsed.quickMessages);
			applyWebRemoteSettingsFromDisk(this.settings, parsed, defaultSettings);
			applySkillSedimentSettingsFromDisk(this.settings, parsed, defaultSettings);
			// 旧设置或脏值不能隐式打开向增强模型发送会话正文的开关。
			this.settings.enhanceIncludeContext = parsed.enhanceIncludeContext === true;
			// 自定义增强模板：空白/超长/非字符串一律视为未自定义，回落内置模板。
			this.settings.enhanceSystemPrompt = sanitizeEnhanceSystemPrompt(parsed.enhanceSystemPrompt) ?? null;
			// 输入预测只有显式 false 才关闭：老设置缺字段按默认开启处理。
			this.settings.promptSuggestionEnabled = parsed.promptSuggestionEnabled !== false;
			// 发送后回底同规则：老 settings.json 缺字段 = 开启（保持现有行为，零迁移）。
			this.settings.scrollToLatestOnSend = parsed.scrollToLatestOnSend !== false;
			// 预测模型与增强模型同形态：脏值（缺字段/非字符串）一律回落 null = 跟随会话模型。
			this.settings.promptSuggestionModel = normalizeEnhanceModel(this.settings.promptSuggestionModel);
			// 隐藏模块来自旧 JSON 时可能是脏值（非数组/含空串与重复项）；统一清洗，缺字段回落空数组（全显示）。
			this.settings.hiddenModules = normalizeHiddenModules(parsed.hiddenModules);
			// 输入框功能入口同规则清洗（与 hiddenModules 共用实现）。
			this.settings.hiddenComposerFeatures = normalizeHiddenComposerFeatures(parsed.hiddenComposerFeatures);
			this.settings.hiddenComposerMetrics = normalizeHiddenComposerMetrics(parsed.hiddenComposerMetrics);
			// 合并基准（#433/#501）：只取「磁盘原文里、内存当前有有效值」的键——归一化把某个键
			// 判成 undefined 时它不进基准，磁盘上的手工值就不会被当成「用户清空」而删掉；
			// 内存里新增的默认键也不进基准，于是首个写盘仍会把它们补进文件。后面的迁移
			// （composerModes 等）在基准之后执行，差异照常落盘。
			this.lastPersistedMemoryJson = JSON.stringify(buildMergeBaseline(this.settings, parsed), null, 2);
			if (migrateBrandLogo(this.settings, parsed)) void this.save().catch(() => undefined);
			// 兼容迁移：模式选择器开关原在「功能模块」（hiddenModules）里，现归「输入框功能显示」。
			this.migrateRemovedComposerModesToggle();
			// 远端 trust 决策表来自旧 JSON 时可能是脏值（非数组 / 字段畸形 / key 与零件不自洽）：
			// 逐条严格解码后丢弃脏条目。缺这一段 = 空表（未决策过），不做任何迁移。
			this.settings.remoteProjectTrust = normalizeRemoteProjectTrustRecords(parsed.remoteProjectTrust);
		}
		// showThinking 不再作为可持久化的独立配置项，完全跟随 pi agent 的 hideThinkingBlock。
		// 启动时重新读取以确保每次启动都使用最新值，而非缓存的 defaultSettings。
		const computedShowThinking = readPiAgentShowThinking();
		if (computedShowThinking !== undefined) {
			this.settings.showThinking = computedShowThinking;
		}
		// git 可执行文件：每次 load 都把持久化值灌进子进程解析器，
		// 覆盖冷启动、备份恢复等所有 reload 路径（保存路径由 settings:update 同步）。
		setConfiguredGitPath(this.settings.gitExecutablePath);
		// 每次启动都校准安装类型：Windows 便携版由 electron-builder 注入运行时环境变量,
		// 该信号比旧 settings 更可信,可修正用户从安装版/旧版本迁移后残留的 installed 记录。
		await this.detectAndSaveInstallationType().catch(() => undefined);
		this.applyMenu();
		return this.get();
	}

	/**
	 * 读主 settings.json；解析失败（撕裂写/外部改坏）时回退 .bak，两者都不可用返回 null。
	 * 只负责读与解析，不做任何规范化——normalize 逻辑保持在 load() 单一位置。
	 */
	private async readPersistedSettings(): Promise<Partial<AppSettings> | null> {
		for (const path of [this.filePath, `${this.filePath}.bak`]) {
			try {
				const text = await readFile(path, "utf8");
				return JSON.parse(text) as Partial<AppSettings>;
			} catch {
				// 主文件缺失/损坏 → 试 .bak（与既有兜底顺序一致），两份都不可用才返回 null
			}
		}
		return null;
	}

	/**
	 * 旧版 contentMaxWidth(px) → chatContentWidthPct(%) 迁移：
	 * - 新字段已存在（已迁移/用户已设置）→ 不动作；
	 * - 否则按旧 px 线性映射到 60–100%（1800=不限→100%，800→60%），写回持久化。
	 */
	private migrateContentWidth() {
		const pct = this.settings.chatContentWidthPct;
		if (typeof pct === "number" && Number.isFinite(pct)) return;
		const legacyPx = this.settings.contentMaxWidth;
		let mapped = 100;
		if (typeof legacyPx === "number" && legacyPx > 0 && legacyPx < 1800) {
			// 线性映射：px∈[800,1800) → pct∈[60,100)，其余（≤0 或 ≥1800=不限）→ 100
			mapped = Math.min(100, Math.max(60, Math.round(((legacyPx - 800) / 1000) * 40 + 60)));
		}
		this.settings.chatContentWidthPct = mapped;
		void this.save().catch(() => undefined);
	}

	/**
	 * 兼容迁移：输入框「模式」显示开关已删除（2026-10 用户反馈不需要这一行）。
	 *
	 * 旧数据可能把 id 存在两处——最早在 hiddenModules，后来搬到 hiddenComposerFeatures。
	 * 开关没了，两处残留都要清掉并落盘：否则设置对象会永久携带一个没有 UI 的隐藏项，
	 * 旧 id 也会一直滞留在文件里。迁移幂等：两处都不含该 id 时直接返回。
	 */
	private migrateRemovedComposerModesToggle() {
		const legacyHiddenModules = this.settings.hiddenModules ?? [];
		const hiddenFeatures = this.settings.hiddenComposerFeatures ?? [];
		const hasLegacy = legacyHiddenModules.includes("composerModes");
		const hasCurrent = hiddenFeatures.includes("composerModes");
		if (!hasLegacy && !hasCurrent) return;
		if (hasLegacy) this.settings.hiddenModules = legacyHiddenModules.filter((id) => id !== "composerModes");
		if (hasCurrent) this.settings.hiddenComposerFeatures = hiddenFeatures.filter((id) => id !== "composerModes");
		void this.save().catch(() => undefined);
	}

	/**
	 * 兼容迁移：全局「自动查询供应商用量」开关已删除。
	 *
	 * 为什么必须删：设置对象是整体持久化的——旧字段留在内存里，下一次任意保存都会把它
	 * 写回磁盘，用户永远看不到它被清掉；而它已不再被任何代码读取。删除后立即落盘一次。
	 * 磁盘 JSON 无类型，旧值先按 unknown 收窄再删。
	 */
	private migrateRemovedUsageAutoQuerySwitch() {
		const legacy = this.settings as unknown as Record<string, unknown>;
		if (!("providerUsageAutoQueryEnabled" in legacy)) return;
		delete legacy.providerUsageAutoQueryEnabled;
		void this.save().catch(() => undefined);
	}

	/**
	 * 兼容迁移：「新一轮开始时收起上一轮」开关已删除，行为恒定开启。
	 *
	 * 与用量开关同因：设置对象整体持久化，旧字段留在内存里会被下一次任意保存写回磁盘，
	 * 而它已不再被任何代码读取。删除后立即落盘一次；磁盘 JSON 无类型，先按 unknown 收窄再删。
	 */
	private migrateRemovedCollapsePrevRunsSwitch() {
		const legacy = this.settings as unknown as Record<string, unknown>;
		if (!("collapsePrevRunsOnNewTurn" in legacy)) return;
		delete legacy.collapsePrevRunsOnNewTurn;
		void this.save().catch(() => undefined);
	}

	/** 磁盘原值（不叠加极简模式覆盖）：设置草稿恢复用户原值用。 */
	getRaw() {
		const computed = readPiAgentShowThinking();
		return computed !== undefined ? { ...this.settings, showThinking: computed } : { ...this.settings };
	}
	get() {
		// showThinking 由 pi agent 的 hideThinkingBlock 动态决定，每次 get() 都重新读取。
		// 极简模式同在读取边界叠加：磁盘仍是用户原值，关掉开关后下一轮 get() 不再覆盖。
		return applyLiteMode(this.getRaw());
	}

	async update(patch: SettingsPatch | SettingsChange) {
		return (await this.updateWithPrevious(patch)).settings;
	}

	/** 同一窗口共享提交结果，供 IPC 针对实际提交前后的快照执行副作用。 */
	updateWithPrevious(patch: SettingsPatch | SettingsChange): Promise<SettingsCommit> {
		return this.save((current) => {
			const change = typeof patch === "function" ? patch(current) : patch;
			return change && this.normalizePatch(current, change);
		});
	}

	private normalizePatch(current: Readonly<AppSettings>, patch: SettingsPatch): SettingsPatch | undefined {
		// showThinking 完全由 pi agent 的 hideThinkingBlock 控制，不允许通过桌面设置修改
		// remoteProjectTrust 同属「不能让通用设置补丁碰」的一段：它决定远端项目 `.pi` 资源是否执行，
		// 写入必须走远端 trust 域（它持有 pin 事实与 key 计算），见 replaceRemoteProjectTrust。
		const { showThinking: _, remoteProjectTrust: __, ...safePatch } = patch;
		if ("fileIconTheme" in safePatch) safePatch.fileIconTheme = normalizeFileIconTheme(safePatch.fileIconTheme);
		if ("fileIconSize" in safePatch) safePatch.fileIconSize = normalizeFileIconSize(safePatch.fileIconSize);
		// 按供应商/模型代理白名单变更时做规范化（去重去空白），避免非法值写入磁盘。
		if ("piProxyProviders" in safePatch) {
			safePatch.piProxyProviders = normalizeProxyList(safePatch.piProxyProviders);
		}
		if ("piProxyModels" in safePatch) {
			safePatch.piProxyModels = normalizeProxyList(safePatch.piProxyModels);
		}
		// 用户自加的 pi 候选路径来自渲染层，入参不可信：只保留绝对路径/wsl 标记、去重、限额。
		if ("piCustomPaths" in safePatch) {
			safePatch.piCustomPaths = sanitizePiCustomPaths(safePatch.piCustomPaths).paths;
		}
		// 自定义主题快照入参不可信：逐键过滤非法 token/颜色，整体非法则丢弃字段（保持原设置）。
		// undefined 是合法值（切回内置皮肤时清除快照），不能当成脏值丢弃。
		if ("customTheme" in safePatch) {
			const snapshot = sanitizeCustomThemeSnapshot(safePatch.customTheme);
			if (snapshot || safePatch.customTheme === undefined) {
				safePatch.customTheme = snapshot;
			} else {
				delete safePatch.customTheme;
			}
		}
		// IPC 入参不可信：自动标题开关只接受布尔值，非法值保持原有设置。
		if ("autoSessionTitle" in safePatch && typeof safePatch.autoSessionTitle !== "boolean") {
			delete safePatch.autoSessionTitle;
		}
		// 代码块换行开关：只接受布尔值，脏值不落盘（渲染层按 dataset 读，字符串会误判为开）。
		if ("codeBlockWordWrap" in safePatch && typeof safePatch.codeBlockWordWrap !== "boolean") {
			delete safePatch.codeBlockWordWrap;
		}
		// 减弱动效开关：只接受布尔值，脏值不落盘（dataset 读 "true"/"false" 会误判为开）。
		if ("reduceMotion" in safePatch && typeof safePatch.reduceMotion !== "boolean") {
			delete safePatch.reduceMotion;
		}
		// 最新过程组自动展开开关：只接受布尔值，脏值不落盘（否则组体会被真值字符串撑开）。
		if ("expandLatestProcessGroup" in safePatch && typeof safePatch.expandLatestProcessGroup !== "boolean") {
			delete safePatch.expandLatestProcessGroup;
		}
		// 侧栏分组标题栏冻结开关同理：只接受布尔值，脏值不落盘。
		if ("sidebarStickyGroupHeaders" in safePatch && typeof safePatch.sidebarStickyGroupHeaders !== "boolean") {
			delete safePatch.sidebarStickyGroupHeaders;
		}
		// 侧栏滚动条开关同理：只接受布尔值，脏值不落盘（“false”字符串会被误判为开）。
		if ("sidebarShowScrollbar" in safePatch && typeof safePatch.sidebarShowScrollbar !== "boolean") {
			delete safePatch.sidebarShowScrollbar;
		}
		// 每会话独立聊天工作区：只接受布尔值。
		if ("chatPerSessionWorkspace" in safePatch && typeof safePatch.chatPerSessionWorkspace !== "boolean") {
			delete safePatch.chatPerSessionWorkspace;
		}
		// 会话列表展开步长：只接受有限数字并夹到 0…500（0 = 全部）；其余脏值不落盘。
		if ("sidebarSessionPageSize" in safePatch) {
			const size = safePatch.sidebarSessionPageSize;
			if (typeof size !== "number" || !Number.isFinite(size)) delete safePatch.sidebarSessionPageSize;
			else safePatch.sidebarSessionPageSize = normalizeSidebarPageSize(size, DEFAULT_SESSION_PAGE_SIZE);
		}
		// 活动页「最近会话」步长：同样只接受有限数字并夹到 0…500（0 = 全部）。
		if ("sidebarRecentPageSize" in safePatch) {
			const size = safePatch.sidebarRecentPageSize;
			if (typeof size !== "number" || !Number.isFinite(size)) delete safePatch.sidebarRecentPageSize;
			else safePatch.sidebarRecentPageSize = normalizeSidebarPageSize(size, DEFAULT_RECENT_PAGE_SIZE);
		}
		// 新项目插入位置：只接受两个已知枚举，非法 IPC 入参保留原设置。
		if ("newProjectPosition" in safePatch && safePatch.newProjectPosition !== "top" && safePatch.newProjectPosition !== "bottom") {
			delete safePatch.newProjectPosition;
		}
		// 「用户是否手动选过后端」是安全阀：非布尔值不能写进去，否则自动选择可能被意外锁死或反复改写。
		// （后端枚举本身沿用既有写法不做白名单，避免与 AgentBackend 未来扩展不一致。）
		if ("defaultAgentBackendManual" in safePatch && typeof safePatch.defaultAgentBackendManual !== "boolean") {
			delete safePatch.defaultAgentBackendManual;
		}
		// TPS 模式只接受两个已知枚举；非法 IPC 入参保留原设置。
		if ("tpsDisplayMode" in safePatch && safePatch.tpsDisplayMode !== "streaming" && safePatch.tpsDisplayMode !== "endToEnd") {
			delete safePatch.tpsDisplayMode;
		}
		// CUA 开关来自渲染层，入参不可信：只接受布尔值，非法值保持原有设置。
		if ("cuaEnabled" in safePatch && typeof safePatch.cuaEnabled !== "boolean") {
			delete safePatch.cuaEnabled;
		}
		// 免审批开关同理：只接受布尔值（安全相关设置，非法值一律回退原值）。
		if ("cuaAutoApprove" in safePatch && typeof safePatch.cuaAutoApprove !== "boolean") {
			delete safePatch.cuaAutoApprove;
		}
		// 浏览器 Agent 开关与自动审批同样来自渲染层，安全相关：只接受布尔值。
		if ("browserAgentEnabled" in safePatch && typeof safePatch.browserAgentEnabled !== "boolean") {
			delete safePatch.browserAgentEnabled;
		}
		if ("browserAgentAutoApprove" in safePatch && typeof safePatch.browserAgentAutoApprove !== "boolean") {
			delete safePatch.browserAgentAutoApprove;
		}
		// 智能体记忆开关来自渲染层，入参不可信：只接受布尔值，非法值保持原设置。
		if ("agentMemoryEnabled" in safePatch && typeof safePatch.agentMemoryEnabled !== "boolean") {
			delete safePatch.agentMemoryEnabled;
		}
		if ("agentMemoryAutoLearnEnabled" in safePatch && typeof safePatch.agentMemoryAutoLearnEnabled !== "boolean") {
			delete safePatch.agentMemoryAutoLearnEnabled;
		}
		if ("navigationMode" in safePatch && safePatch.navigationMode !== "tabs" && safePatch.navigationMode !== "simple") {
			delete safePatch.navigationMode;
		}
		// 草稿本作用域只接受两个已知枚举，非法 IPC 入参丢掉、保持原设置。
		if ("scratchPadScope" in safePatch && safePatch.scratchPadScope !== "project" && safePatch.scratchPadScope !== "global") {
			delete safePatch.scratchPadScope;
		}
		// 会话状态显示位置只接受已知枚举，非法值丢掉、保持原设置（不重置用户选择）。
		if ("sessionStatusPlacement" in safePatch && parseSessionStatusPlacement(safePatch.sessionStatusPlacement) !== safePatch.sessionStatusPlacement) {
			delete safePatch.sessionStatusPlacement;
		}
		sanitizeBrandingPatch(safePatch);
		// 会话 Tab 最大宽度：非有限数值直接丢弃（保持原设置），合法值钳到 80–400。
		if ("sessionTabMaxWidth" in safePatch) {
			if (typeof safePatch.sessionTabMaxWidth === "number" && Number.isFinite(safePatch.sessionTabMaxWidth)) {
				safePatch.sessionTabMaxWidth = clampSessionTabMaxWidth(safePatch.sessionTabMaxWidth);
			} else {
				delete safePatch.sessionTabMaxWidth;
			}
		}
		// 全局快捷键覆盖来自渲染层，入参不可信：只保留已知 id + 合法 accelerator 的条目。
		if ("shortcuts" in safePatch) {
			safePatch.shortcuts = sanitizeShortcutOverrides(safePatch.shortcuts, process.platform);
		}
		// 快捷消息清单已是遗留字段（渲染层不再发送，清单改走 quickMessages:* IPC + 独立配置文件）：
		// 仍然保留清洗，避免历史渲染层或手工改 settings.json 时把脏值写回去。
		if ("quickMessages" in safePatch) {
			safePatch.quickMessages = normalizeQuickMessages(safePatch.quickMessages);
		}
		// ACP 工具登记表来自渲染层，入参不可信：逐条过滤（字符串字段去空白/限长、
		// args 只收字符串数组），非法条目丢弃而不是拒绝整表（单条脏数据不阻断保存）。
		if ("acpEnabled" in safePatch) {
			safePatch.acpEnabled = safePatch.acpEnabled === true;
		}
		if ("acpShowDiscoveredSessions" in safePatch) safePatch.acpShowDiscoveredSessions = safePatch.acpShowDiscoveredSessions === true;
		if ("acpTools" in safePatch) {
			safePatch.acpTools = sanitizeAcpTools(safePatch.acpTools);
		}
		// 工具级配置记忆来自主进程回调/渲染层，入参不可信：超长/脏值丢弃，不拒绝整表。
		if ("acpToolConfigDefaults" in safePatch) {
			safePatch.acpToolConfigDefaults = sanitizeAcpToolConfigDefaults(safePatch.acpToolConfigDefaults);
		}
		// ACP 超时口径来自渲染层/手改，非法值删键保留原值，合法值取整；acpPromptStallTimeoutMs 传 undefined/null 表示关闭短静默判定。
		if ("acpPromptStallTimeoutMs" in safePatch) {
			const raw = safePatch.acpPromptStallTimeoutMs;
			const stallMs = raw == null ? undefined : sanitizeOptionalPositiveIntMs(raw);
			if (stallMs === undefined && raw != null) delete safePatch.acpPromptStallTimeoutMs;
			else safePatch.acpPromptStallTimeoutMs = stallMs;
		}
		if ("acpPromptTurnTimeoutMs" in safePatch) {
			const turnMs = sanitizeOptionalPositiveIntMs(safePatch.acpPromptTurnTimeoutMs);
			if (turnMs === undefined) delete safePatch.acpPromptTurnTimeoutMs;
			else safePatch.acpPromptTurnTimeoutMs = turnMs;
		}
		// ACP 自动重试：开关只收布尔；次数与退避是正整数毫秒，脏值删键（保留既有合法值/回落默认）。
		if ("acpTurnRetryEnabled" in safePatch && typeof safePatch.acpTurnRetryEnabled !== "boolean") {
			delete safePatch.acpTurnRetryEnabled;
		}
		if ("acpTurnRetryMaxRetries" in safePatch) {
			const retries = sanitizeOptionalRetryCount(safePatch.acpTurnRetryMaxRetries);
			if (retries === undefined) delete safePatch.acpTurnRetryMaxRetries;
			else safePatch.acpTurnRetryMaxRetries = retries;
		}
		if ("acpTurnRetryBaseDelayMs" in safePatch) {
			const baseDelayMs = sanitizeOptionalPositiveIntMs(safePatch.acpTurnRetryBaseDelayMs);
			if (baseDelayMs === undefined) delete safePatch.acpTurnRetryBaseDelayMs;
			else safePatch.acpTurnRetryBaseDelayMs = baseDelayMs;
		}
		// 更新源 id 归一化（只允许已知枚举：atomgit 第一首选，github 官方；其余历史值回退 atomgit）。
		if ("updateSource" in safePatch) {
			const candidate = safePatch.updateSource;
			const known = typeof candidate === "string" && (candidate === "atomgit" || candidate === "github");
			if (known) safePatch.updateSource = candidate;
			else delete safePatch.updateSource;
		}
		if ("customUpdateSourceUrl" in safePatch && typeof safePatch.customUpdateSourceUrl !== "string") {
			delete safePatch.customUpdateSourceUrl;
		}
		// lastUsedModel 只接受 { provider, modelId } 双字符串（渲染层发送时才写，入参不可信）。
		// 值相同（含非法被丢弃后无变更）直接早退：发送每条消息都会调用，避免高频无效写盘与审计刷屏。
		if ("lastUsedModel" in safePatch) {
			const candidate = safePatch.lastUsedModel;
			if (candidate && typeof candidate === "object" && typeof candidate.provider === "string" && candidate.provider.length > 0 && typeof candidate.modelId === "string" && candidate.modelId.length > 0) {
				safePatch.lastUsedModel = { provider: candidate.provider, modelId: candidate.modelId };
			} else {
				delete safePatch.lastUsedModel;
			}
			const prev = current.lastUsedModel;
			const next = safePatch.lastUsedModel;
			if (!next || (prev && prev.provider === next.provider && prev.modelId === next.modelId)) {
				// 值相同（含非法被丢弃）则从本次 patch 中剔除，避免无意义写盘与审计刷屏；
				// 不能直接 return：同一次 update 可能还携带 recentProviders 等需要落盘的字段。
				delete safePatch.lastUsedModel;
			}
		}
		// recentProviders 只接受字符串数组（最新在前）：去重、去空、截断到 8 个。
		// 与 lastUsedModel 一样在 sendPrompt 接受时写入，入参不可信；旧数据缺省为 []（不排序）。
		// 内容无变化（含非法被清空后为空）从 patch 中剔除：发送每条消息都会调用，避免高频写盘。
		if ("recentProviders" in safePatch) {
			const candidate = safePatch.recentProviders;
			const cleaned: string[] = [];
			const seen = new Set<string>();
			if (Array.isArray(candidate)) {
				for (const item of candidate) {
					if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
						seen.add(item);
						cleaned.push(item);
						if (cleaned.length >= 8) break;
					}
				}
			}
			const prev = current.recentProviders ?? [];
			const unchanged = cleaned.length === prev.length && cleaned.every((item, index) => item === prev[index]);
			if (unchanged) delete safePatch.recentProviders;
			else safePatch.recentProviders = cleaned;
		}
		// 供应商卡片顺序来自渲染层拖拽/上移下移结果，入参不可信：只接受字符串数组，
		// 去重、去空、按上限截断。内容无变化时从 patch 中剔除——拖拽落在原位置、
		// 或上移下移撞到列表边界时都会产生「和当前顺序一致的数组」，没必要写盘与刷审计。
		for (const orderKey of ["providerOrder", "dshProviderOrder"] as const) {
			if (!(orderKey in safePatch)) continue;
			const candidate = safePatch[orderKey];
			const cleaned: string[] = [];
			const seen = new Set<string>();
			if (Array.isArray(candidate)) {
				for (const item of candidate) {
					if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
						seen.add(item);
						cleaned.push(item);
						if (cleaned.length >= MAX_PROVIDER_ORDER_ENTRIES) break;
					}
				}
			}
			const prev = current[orderKey] ?? [];
			const unchanged = cleaned.length === prev.length && cleaned.every((item, index) => item === prev[index]);
			if (unchanged) delete safePatch[orderKey];
			else safePatch[orderKey] = cleaned;
		}
		// 忙碌时投递行为来自渲染层，非法值丢掉，避免发送链路带着坏语义。
		if ("busySendDelivery" in safePatch) {
			safePatch.busySendDelivery = parseBusySendDelivery(safePatch.busySendDelivery);
		}
		if ("pinnedSessionIds" in safePatch) {
			safePatch.pinnedSessionIds = normalizePinnedSessionIds(safePatch.pinnedSessionIds);
		}
		// 排序模式在设置边界归一，非法值各自回落默认。
		if ("sessionSortMode" in safePatch) safePatch.sessionSortMode = normalizeSessionSortMode(safePatch.sessionSortMode);
		if ("projectSortMode" in safePatch) safePatch.projectSortMode = normalizeProjectSortMode(safePatch.projectSortMode);
		// 隐藏模块清单来自渲染层开关，入参不可信：只收字符串、去重去空。
		if ("hiddenModules" in safePatch) {
			safePatch.hiddenModules = normalizeHiddenModules(safePatch.hiddenModules);
		}
		// 输入框功能入口清单同规则消毒（与 hiddenModules 共用实现）。
		if ("hiddenComposerFeatures" in safePatch) {
			safePatch.hiddenComposerFeatures = normalizeHiddenComposerFeatures(safePatch.hiddenComposerFeatures);
		}
		if ("hiddenComposerMetrics" in safePatch) {
			safePatch.hiddenComposerMetrics = normalizeHiddenComposerMetrics(safePatch.hiddenComposerMetrics);
		}
		// 声音提醒来自渲染层，入参不可信：缺字段/非法引用/越界音量一律回落默认。
		if ("soundAlert" in safePatch) {
			safePatch.soundAlert = normalizeSoundAlertSettings(safePatch.soundAlert);
		}
		// toast 展示时长来自渲染层，入参不可信：非法值钳回默认（-1=常驻哨兵放行）。
		if ("toastDurationMs" in safePatch) {
			safePatch.toastDurationMs = clampToastDurationMs(safePatch.toastDurationMs);
		}
		// 终端设置来自渲染层，入参不可信：枚举白名单回落、数值钳制、类型不符丢弃，
		// 与 load() 归一化同一套规则（避免脏值经 patch 绕过读取校验直接落盘）。
		if ("terminalTheme" in safePatch) {
			safePatch.terminalTheme = parseTerminalTheme(safePatch.terminalTheme);
		}
		if ("terminalCursorStyle" in safePatch) {
			safePatch.terminalCursorStyle = parseTerminalCursorStyle(safePatch.terminalCursorStyle);
		}
		if ("terminalConfirmClose" in safePatch) {
			safePatch.terminalConfirmClose = parseTerminalConfirmClose(safePatch.terminalConfirmClose);
		}
		if ("terminalScrollback" in safePatch) {
			safePatch.terminalScrollback = clampNumber(safePatch.terminalScrollback, 0, 200_000, defaultSettings.terminalScrollback);
		}
		if ("terminalPaddingY" in safePatch) {
			safePatch.terminalPaddingY = clampNumber(safePatch.terminalPaddingY, 0, 32, defaultSettings.terminalPaddingY);
		}
		if ("terminalFontSize" in safePatch && safePatch.terminalFontSize !== null) {
			safePatch.terminalFontSize = clampNumber(safePatch.terminalFontSize, 6, 32, defaultSettings.terminalFontSize ?? 13);
		}
		if ("terminalFontFamily" in safePatch && typeof safePatch.terminalFontFamily !== "string") {
			delete safePatch.terminalFontFamily;
		}
		if ("terminalStartupCommand" in safePatch && typeof safePatch.terminalStartupCommand !== "string") {
			delete safePatch.terminalStartupCommand;
		}
		if ("terminalCursorBlink" in safePatch && typeof safePatch.terminalCursorBlink !== "boolean") {
			delete safePatch.terminalCursorBlink;
		}
		if ("terminalCopyOnSelect" in safePatch && typeof safePatch.terminalCopyOnSelect !== "boolean") {
			delete safePatch.terminalCopyOnSelect;
		}
		// 极简模式只接受布尔；脏值不落盘，避免字符串把开关误开。
		if ("liteMode" in safePatch) {
			if (typeof safePatch.liteMode !== "boolean") delete safePatch.liteMode;
		}
		// 闲置 agent 释放参数来自渲染层，钳制到合理范围避免非法值（0/负数/超大）写入磁盘
		if ("idleAgentKeepCount" in safePatch) {
			const n = Math.floor(Number(safePatch.idleAgentKeepCount));
			// 下限 0：极简模式要求一个不留。正在看的会话仍由释放器豁免，0 不会杀正在用的那个。
			safePatch.idleAgentKeepCount = Number.isFinite(n) ? Math.min(20, Math.max(0, n)) : 1;
		}
		if ("idleAgentTimeoutMin" in safePatch) {
			const n = Math.floor(Number(safePatch.idleAgentTimeoutMin));
			safePatch.idleAgentTimeoutMin = Number.isFinite(n) ? Math.min(24 * 60, Math.max(1, n)) : 5;
		}
		sanitizeSessionAutoArchivePatch(safePatch);
		// DSH 手动停止标记来自渲染层，入参不可信：只接受布尔值，非法值不落盘，
		// 避免脏值把 host 永久锁死在「已停止」态。
		if ("dshManualStopped" in safePatch && typeof safePatch.dshManualStopped !== "boolean") {
			delete safePatch.dshManualStopped;
		}
		// agent-team 实验预设开关来自渲染层，入参不可信：只接受布尔，非法值不落盘。
		if ("dshAgentTeamPreset" in safePatch && typeof safePatch.dshAgentTeamPreset !== "boolean") {
			delete safePatch.dshAgentTeamPreset;
		}
		// 迁移提示闩同理：只接受布尔，非法值不落盘（脏 true 会永久静音提示，脏 false 会重弹）。
		if ("dshRuntimeMigrationNoticeShown" in safePatch && typeof safePatch.dshRuntimeMigrationNoticeShown !== "boolean") {
			delete safePatch.dshRuntimeMigrationNoticeShown;
		}
		// 输入预测开关：脏值先摘掉再做通用合并，否则字符串 "false" 会原样落进 settings。
		if ("promptSuggestionEnabled" in safePatch && typeof safePatch.promptSuggestionEnabled !== "boolean") {
			delete safePatch.promptSuggestionEnabled;
		}
		// 发送后回底开关同规则：只认布尔，脏值不落盘（缺失 = 保持当前值）。
		if ("scrollToLatestOnSend" in safePatch && typeof safePatch.scrollToLatestOnSend !== "boolean") {
			delete safePatch.scrollToLatestOnSend;
		}
		// 外网访问族（Lite 开关 / EasyTier / 自定义公网地址）的门禁规则见 webRemoteSettingsSanitize。
		sanitizeWebRemoteSettingsPatch(safePatch);
		sanitizeSkillSedimentSettingsPatch(safePatch, this.settings);
		// 自定义增强模板来自渲染层，入参不可信；归一规则与读盘同源（shared/enhanceSystemPrompt）。
		applyEnhanceSystemPromptPatch(safePatch);
		// 生图字段来自渲染层，非法值丢掉，避免下次请求带坏 size/watermark。
		if ("imageGenSize" in safePatch) {
			safePatch.imageGenSize = parseImageGenSize(safePatch.imageGenSize) ?? DEFAULT_IMAGE_GEN_SIZE;
		}
		if ("imageGenWatermark" in safePatch) {
			safePatch.imageGenWatermark = parseImageGenWatermark(safePatch.imageGenWatermark, DEFAULT_IMAGE_GEN_WATERMARK);
		}
		if ("imageGenOutputFormat" in safePatch) {
			safePatch.imageGenOutputFormat = parseImageGenOutputFormat(safePatch.imageGenOutputFormat) ?? DEFAULT_IMAGE_GEN_OUTPUT_FORMAT;
		}
		// 增强模型来自渲染层，入参不可信：非合法形态一律归一为 null（跟随会话模型）。
		if ("enhanceModel" in safePatch) {
			safePatch.enhanceModel = normalizeEnhanceModel(safePatch.enhanceModel);
		}
		// 上下文会发送给所选供应商：脏值不能隐式打开。
		if ("enhanceIncludeContext" in safePatch) {
			safePatch.enhanceIncludeContext = safePatch.enhanceIncludeContext === true;
		}
		// 预测模型同增强模型：入参不可信，非法形态一律归一为 null（跟随会话模型）。
		if ("promptSuggestionModel" in safePatch) {
			safePatch.promptSuggestionModel = normalizeEnhanceModel(safePatch.promptSuggestionModel);
		}
		if ("theme" in safePatch) {
			safePatch.theme = this.normalizeThemeMode(safePatch.theme ?? "system");
		}
		if ("theme" in safePatch || "themeScheduleLightStart" in safePatch || "themeScheduleDarkStart" in safePatch) {
			const schedule = normalizeThemeSchedule({
				lightStart: "themeScheduleLightStart" in safePatch ? safePatch.themeScheduleLightStart : current.themeScheduleLightStart,
				darkStart: "themeScheduleDarkStart" in safePatch ? safePatch.themeScheduleDarkStart : current.themeScheduleDarkStart,
			});
			safePatch.themeScheduleLightStart = schedule.lightStart;
			safePatch.themeScheduleDarkStart = schedule.darkStart;
		}
		// 极简模式生效时草稿覆盖值不落盘；所有字段被剔除后整批为空则跳过写盘。
		const normalized = filterLiteModeOverriddenPatch(safePatch, current);
		return Object.keys(normalized).length ? normalized : undefined;
	}

	/**
	 * 整体替换远端项目 trust 决策表（P4.4b）。
	 *
	 * 为什么单开一个入口、而不是让通用 `update()` 接这一段：trust 记录决定「远端项目的 `.pi` 资源是否执行」，
	 * 其写入必须由持有 pin 事实的一方（`RemoteProjectTrustService`）按 trust key 生产；把这一段暴露给通用
	 * `settings:update` 通道，等于把「用一条渲染层构造的记录换掉整张表」变成可能。这里仍做严格解码归一化
	 * （只信形状，不信来源），并立即落盘（决策要跨重启、撤销要马上生效）。
	 */
	async replaceRemoteProjectTrust(records: unknown): Promise<void> {
		const remoteProjectTrust = normalizeRemoteProjectTrustRecords(records);
		await this.save(() => ({ remoteProjectTrust }));
	}

	/** 规范化按供应商代理白名单：去重、去空白、过滤非字符串。 */
	private normalizePiProxyProviders() {
		this.settings.piProxyProviders = normalizeProxyList(this.settings.piProxyProviders);
	}

	/** 规范化按模型代理白名单：去重、去空白、过滤非字符串（旧数据缺省为 []）。 */
	private normalizePiProxyModels() {
		this.settings.piProxyModels = normalizeProxyList(this.settings.piProxyModels);
	}

	/** 旧磁盘可能没有 schedule；非法值回落到 system，避免 data-theme 写成未知值。 */
	private normalizeThemeMode(theme: AppSettings["theme"]): AppSettings["theme"] {
		if (theme === "light" || theme === "dark" || theme === "system" || theme === "schedule") {
			return theme;
		}
		return "system";
	}

	applyMenu() {
		// 菜单属于 Electron 外壳设置，不影响 pi agent；默认隐藏以获得更接近独立工具的观感。
		Menu.setApplicationMenu(null);
	}

	createWindowOptions() {
		const useNative = this.settings.useNativeTitleBar;
		const isMac = process.platform === "darwin";
		return {
			frame: useNative,
			titleBarStyle: useNative ? ("default" as const) : isMac ? ("hiddenInset" as const) : ("hidden" as const),
			// 系统标题栏模式下红绿灯由 macOS 控制，不设置避免与侧栏 logo 重叠。
			...(!useNative && isMac ? { trafficLightPosition: { x: 14, y: 14 } as const } : {}),
		};
	}

	notifyTitleBarChange(window: BrowserWindow | null) {
		if (!window || window.isDestroyed()) return;
		// Electron 的 frame 不能运行时无刷新切换；设置页保存后提示用户重启生效。
		// 通道必须走 ipcChannels 常量（与 preload 订阅同名，防重命名漂移）——守卫见 tests/ipcThreeWaySync.test.mjs。
		window.webContents.send(ipcChannels.settingsApplyWindow, this.get());
	}

	/**
	 * 检查 rpcTimeout 是否小于 600 秒（600000ms），若是则自动提升至 600 秒。
	 * 在应用启动后异步执行，避免用户配置的过小超时导致 RPC 调用频繁超时。
	 */
	async ensureRpcTimeoutMinimum() {
		if (this.settings.rpcTimeout < 600_000) {
			await this.update({ rpcTimeout: 600_000 });
		}
	}

	/** 同一 150ms 窗口共享一次原子写与一个结果；flush 可立即关闭窗口。 */
	private static readonly SAVE_DEBOUNCE_MS = 150;
	private pendingSave: { changes: SettingsChange[]; start: () => void; timer: NodeJS.Timeout; result: Promise<SettingsCommit> } | null = null;
	private retryCommittedOnFlush = false;

	private firePendingSave(): void {
		const batch = this.pendingSave;
		if (!batch) return;
		this.pendingSave = null;
		clearTimeout(batch.timer);
		batch.start();
	}

	/** 队列只保存变更。前一批写失败时，下一批仍从最后成功的设置合并。空补丁用于持久化启动迁移。 */
	private save(change: SettingsChange = () => ({})): Promise<SettingsCommit> {
		if (!this.pendingSave) {
			const changes: SettingsChange[] = [];
			let start!: () => void;
			const ready = new Promise<void>((resolve) => {
				start = resolve;
			});
			const result = Promise.all([ready, this.saveChain.catch(() => undefined)]).then(() => this.commitChanges(changes));
			this.saveChain = result;
			this.retryCommittedOnFlush = false;
			void result.catch((error) => {
				if (this.saveChain === result) this.retryCommittedOnFlush = true;
				void getAppLogger()?.warn("settings", "Settings write failed", { error: String(error) });
			});
			const timer = setTimeout(() => this.firePendingSave(), SettingsStore.SAVE_DEBOUNCE_MS);
			timer.unref?.();
			this.pendingSave = { changes, start, timer, result };
		}
		this.pendingSave.changes.push(change);
		return this.pendingSave.result;
	}

	private async commitChanges(changes: SettingsChange[]): Promise<SettingsCommit> {
		const previous = this.get();
		let next = this.settings;
		const safePatch: SettingsPatch = Object.create(null);
		for (const change of changes) {
			const patch = change(next);
			if (!patch) continue;
			Object.assign(safePatch, patch);
			next = { ...next, ...patch };
		}
		if (next !== this.settings) {
			await this.writeAtomic(next);
			this.settings = next;
			this.applyMenu();
			// 审计只记已提交的键，代理 URL 等值不进日志。
			void getAppLogger()?.info("settings", "Settings updated", { keys: Object.keys(safePatch) });
		}
		return { previous, settings: this.get() };
	}

	/** 失败补丁已退回调用方；单独 flush 只重写已提交快照，避免绕过 IPC 的运行时副作用。 */
	flushPendingSave(): Promise<void> {
		if (this.retryCommittedOnFlush) this.save();
		this.firePendingSave();
		return this.saveChain.then(() => undefined);
	}

	/** 上次成功落盘的序列化内容：.bak 只在内容真正变化时复制（去重高频写）。 */
	private lastPersistedJson: string | null = null;

	/**
	 * 外部合并（#433）的对比基准：**内存快照**在上次落盘时的序列化结果。
	 *
	 * 不能用落盘原文当基准——落盘原文里混着磁盘侧的手工键（#501），拿它当基准会让
	 * 下一轮把这些键误判成「程序里已删除」而静默抹掉。基准只描述「内存当时是什么」。
	 */
	private lastPersistedMemoryJson: string | null = null;

	private async writeAtomic(snapshot: AppSettings): Promise<void> {
		await mkdir(app.getPath("userData"), { recursive: true });
		// showThinking 由 pi agent 的 hideThinkingBlock 决定，不持久化到桌面 settings.json
		const persistable = stripShowThinking(snapshot);
		const tmpPath = `${this.filePath}.tmp`;
		const json = await this.resolveJsonToPersist(persistable);
		await writeFile(tmpPath, json, "utf8");
		// .bak 降频（2027-02 性能审计）：备份的语义是「上一次不同的好版本」——内容与上次
		// 落盘一致时复制是纯浪费（原先每次 update 都 copyFile，3×写放大的三分之一）。
		if (this.lastPersistedJson !== json) {
			await copyFile(this.filePath, `${this.filePath}.bak`).catch(() => undefined);
		}
		await renameWithRetry(tmpPath, this.filePath);
		this.lastPersistedJson = json;
		this.lastPersistedMemoryJson = JSON.stringify(persistable, null, 2);
	}

	/**
	 * 计算本次应落盘的 JSON（#433 外部合并）：deck 运行期间用户可能手改 settings.json
	 * （如按 release notes 加 acpPromptTurnTimeoutMs），而任何一次内部 update（版本通知、
	 * 面板宽度等）都会触发全量写盘，把外部修改整体抹掉且无任何提示。
	 * 磁盘内容与基准（上次自写 / 本次启动读取）一致 → 原样全量写（快路径）；
	 * 不一致 → 以磁盘为基底做顶层键级合并：只把程序真正变更过的键盖回去（活跃编辑者优先），
	 * 程序删除的键随删，外部新增/修改且程序未碰的键原样保留。
	 * 外部文件损坏时退回内存覆盖（load 已有 .bak 兜底，坏文件没有合并价值）。
	 */
	private async resolveJsonToPersist(persistable: Omit<AppSettings, "showThinking">): Promise<string> {
		const baseline = this.lastPersistedMemoryJson;
		if (baseline === null) return JSON.stringify(persistable, null, 2);
		const diskText = await readFile(this.filePath, "utf8").catch(() => null);
		if (diskText === null) return JSON.stringify(persistable, null, 2);
		try {
			const disk = JSON.parse(diskText) as Record<string, unknown>;
			const fromBaseline = JSON.parse(baseline) as Record<string, unknown>;
			const memory = persistable as unknown as Record<string, unknown>;
			const merged: Record<string, unknown> = { ...disk };
			const dropped: string[] = [];
			for (const [key, value] of Object.entries(memory)) {
				// 可选键的 sanitizer 会把缺省/脏值归一成 undefined（acpPromptStallTimeoutMs 等），
				// 内存里「没有有效值」不等于用户清空：磁盘上的手工值必须原样留着（#501）。
				// 只有基准里确实有值、现在变 undefined，才是用户/程序真的清掉了它。
				if (value === undefined) {
					if (fromBaseline[key] !== undefined) {
						delete merged[key];
						dropped.push(key);
					}
					continue;
				}
				if (JSON.stringify(value) !== JSON.stringify(fromBaseline[key])) merged[key] = value;
			}
			// 只删「基准里有、内存里没了」的键（程序侧删除）。磁盘独有的手工键不在基准里，
			// 绝不能因为内存不认识就被当成删除对象——这正是 #501 的静默丢失路径。
			for (const key of Object.keys(fromBaseline)) {
				if (!(key in memory)) {
					if (key in merged) dropped.push(key);
					delete merged[key];
				}
			}
			delete merged.showThinking;
			if (dropped.length > 0) {
				// 手工编辑被程序侧覆盖/删除时留痕，不再静默（#501 反馈：丢失毫无提示）。
				getAppLogger()?.info("settings", "settings write dropped keys", { keys: dropped });
			}
			return JSON.stringify(merged, null, 2);
		} catch {
			return JSON.stringify(persistable, null, 2);
		}
	}

	/**
	 * 检测并保存安装类型。
	 *
	 * Windows:
	 *   - PORTABLE_EXECUTABLE_DIR 存在 → portable（便携版 .exe）
	 *   - 否则 → installed（NSIS 安装版或其他）
	 *
	 * macOS/Linux:
	 *   - 由于 electron-builder 不为 dmg/AppImage 等设置特殊环境变量，
	 *     且解压后的应用无法判断原始分发格式，统一标记为 installed。
	 *   - 用户从 ZIP 手动解压的情况无法区分，视为已安装。
	 *
	 * Windows 便携版的环境变量是运行时事实,必须允许覆盖旧的持久化值；
	 * 否则用户曾经被记录为 installed 后,便携版会一直推荐安装版更新包。
	 */
	private async detectAndSaveInstallationType() {
		let installationType: "portable" | "installed";

		// Windows: electron-builder portable 目标会在运行时注入 PORTABLE_EXECUTABLE_DIR。
		if (process.platform === "win32") {
			const isPortable = process.env.PORTABLE_EXECUTABLE_DIR !== undefined;
			installationType = isPortable ? "portable" : "installed";
		} else {
			// macOS 和 Linux: electron-builder 不提供统一环境变量区分原始分发格式。
			installationType = "installed";
		}

		if (this.settings.installationType === installationType) return;

		await this.save(() => ({ installationType }));
	}
}
