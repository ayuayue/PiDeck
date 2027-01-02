import { Clipboard, computed, openUrl, platform, signal, type Signal } from "nsh";
import { applyLanguage, tr } from "./i18n";
import manifest from "../nsh.json";
import { createNotifications, type Destination, type NotificationCenter } from "./notifications";
import { createChatDrafts, type QueuedMessage } from "./chatDrafts";
import { isExternalWebUrl, isImageFilePath, parseFileLinkTarget } from "./fileLinks";
import { createEditorPaneState } from "./editorPaneState";
import type { GitViewMode } from "./gitTree";
import {
  defaultNativeUpdaterDriver,
  checkNativeRelease,
  type NativeUpdaterDriver,
} from "./nativeUpdater";
import { selectedUpdateSource, sameUpdateTarget, tryUpdateFeeds, updateFeed, updateFeeds, type UpdateFeed, type UpdateSourcePrefs } from "./updateSources";
import type { ThemeId } from "./theme";
import { createAcpCatalog, acpDefaultModel } from "./acpCatalog";
import { createPluginHost } from "./plugins/host";
import { TABS_PLUGIN, type PluginPrefs } from "./plugins/registry";
import { clampLevel, PI_LEVELS, supportedLevels } from "./modelThinking";
import {
  buildSessionTabEntries,
  draftTabId,
  draftTabProject,
  closeOtherSessionTabs as closeOtherTabsState,
  closeSessionTabs as closeTabsState,
  cycleSessionTab as cycleSessionTabId,
  flattenSessionTabEntries,
  openSessionTab as openTabState,
  pickFallbackTabAfterClose,
  reorderSessionTabsByDisplayOrder,
  togglePinSessionTab as togglePinTabState,
  type SessionTabEntry,
} from "./sessionTabs";
import {
  computeMetricsSnapshot,
  mergeSessionStats,
  type SessionMetricsSnapshot,
} from "./sessionMetrics";
import {
  addGoalStep as addGoalStepState,
  buildGoalPrompt,
  createSessionGoal,
  extractLastAssistantText,
  hydrateLoadedGoal,
  parseGoalSlashCommand,
  removeGoalStep as removeGoalStepState,
  toggleGoalStep as toggleGoalStepState,
  transitionGoalComplete,
  transitionGoalOnTurnComplete,
  transitionGoalPause,
  transitionGoalRestart,
  transitionGoalResume,
  updateSessionGoalConfig,
  type GoalSlashCommand,
  type GoalStartInput,
  type GoalStep,
  type GoalUpdatePatch,
  type SessionGoal,
} from "./goalMode";
import {
  coreApi,
  type AcpConfigOption,
  type AcpToolInfo,
  type AppDirectoryKind,
  type AppInfo,
  type ChatCloseTarget,
  type ChatCommandInfo,
  type ChatEvent,
  type ChatImage,
  type ChatOpenResponse,
  type ClickPreview,
  type ComputerCommand,
  type ComputerState,
  type ChatRetryState,
  type ChatRuntime,
  type ChatState,
  type DetectedEditor,
  type EditorOpenMode,
  type FileContent,
  type FileEntry,
  type GitBranches,
  type GitCommitDetail,
  type GitCommitSummary,
  type GitStatus,
  type HistoryItem,
  type HistoryResponse,
  type TaskDialog,
  type TaskAnswer,
  type TodoItem,
  type HistoryTurn,
  type IndexStatus,
  type LocalImageData,
  type MessageBlock,
  type SessionStats,
  type ModelCatalogResponse,
  type ModelInfo,
  type PideckApi,
  type PiDetectInput,
  type PiStatus,
  type Project,
  type ProjectGroup,
  type SearchResult,
  type Session,
  type SettingsResponse,
  type TerminalCreateResponse,
  type TerminalPollResponse,
  type TerminalShellInfo,
  type TerminalTabInfo,
  type ToolBlock,
  type UpdateStatus,
  type WorkspaceDevice,
  supportsChatAcpProtocol,
} from "./api";

export type ViewMode = "home" | "new" | "session";
export type DrawerTab = "files" | "git" | "terminal" | "context" | "computer";
export type WorkspaceScope = "activity" | "chat" | "projects";
const SETTINGS_CATEGORIES = [
  "general", "plugins", "models", "resources", "acp", "network", "memory", "remote", "imports", "data", "update", "about", "support",
] as const;
export type SettingsCategory = typeof SETTINGS_CATEGORIES[number];
/** 统一会话状态点语义：未启动无点 / 启动与运行中黄色 / 完成或已就绪蓝色 / 启动失败红色。 */
export type SessionIndicatorState = "none" | "running" | "completed" | "failed";

export interface TerminalTabState extends TerminalTabInfo {
  output: string;
  outputEnd: number;
  stream: { rendered: number };
  cursor: number;
}

export interface EditorOpenTarget {
  /** 要打开的绝对路径（目录或文件）。 */
  path: string;
  /** 原始链接路径（如 `~/` 或裸文件名），供后端宽松解析使用。 */
  rawPath?: string;
  /** 若位于当前项目内，保存以 `/` 分隔的相对路径，便于在右侧文件抽屉预览。 */
  relativePath?: string;
  line?: number;
  column?: number;
  label?: string;
  kind?: "file" | "directory";
}

export interface EditorPaneOpenTarget {
  path: string;
  rawPath?: string;
  relativePath?: string;
  label?: string;
  line?: number;
  column?: number;
  previewMode?: boolean;
}

export interface EditorPaneTab {
  kind?: never;
  id: string;
  requestPath: string;
  displayPath: string;
  absolutePath: string;
  relativePath?: string;
  name: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  writable: boolean;
  savedContent: string;
  content: string;
  loading: boolean;
  saving: boolean;
  error: string;
  imageData?: LocalImageData | null;
  targetLine?: number;
  targetColumn?: number;
  jumpSeq: number;
  previewMode: boolean;
}

export function fileManagerAction(kind: EditorOpenTarget["kind"], label?: string): string {
  const manager = platform.os === "windows" ? tr("文件资源管理器") : platform.os === "macos" ? tr("访达") : tr("文件管理器");
  if (kind === "file" && platform.os === "linux") {
    return label ? tr("在%{manager}中打开 %{label} 所在目录", { manager, label }) : tr("在%{manager}中打开所在目录", { manager });
  }
  const target = label ? ` ${label}` : "";
  return tr(kind === "file" ? "在%{manager}中显示%{target}" : "在%{manager}中打开%{target}", { manager, target });
}

export interface EditorPickerRequest {
  target: EditorOpenTarget;
  canPreviewInDrawer: boolean;
}

export interface LightboxImageItem {
  marker?: ClickPreview;
  /** 可直接喂给 `<Image src>` 的地址（data: / https: / 等），本地路径可在打开前/中解析。 */
  src: string;
  /** src 为空时，仅在打开灯箱的项目内继续解析；undefined 表示读取失败。 */
  pendingProject?: string | null;
  /** 原始路径或 URL（用于外部打开、复制或本地读取）。 */
  rawSrc?: string;
  name?: string;
  alt?: string;
  path?: string;
}

export interface SessionGroup {
  key: "today" | "yesterday" | "week" | "older";
  label: string;
  items: Session[];
}

/** 按本地自然日把会话分组，便于在长列表里快速定位最近工作。 */
export function groupSessionsByDate(list: Session[], now = Date.now()): SessionGroup[] {
  const day = 86_400_000;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayStart = startOfToday.getTime();
  const groups: SessionGroup[] = [
    { key: "today", label: tr("今天"), items: [] },
    { key: "yesterday", label: tr("昨天"), items: [] },
    { key: "week", label: tr("最近 7 天"), items: [] },
    { key: "older", label: tr("更早"), items: [] },
  ];
  for (const session of list) {
    const raw = session.updatedAt || 0;
    const ts = raw < 10_000_000_000 ? raw * 1000 : raw;
    if (!ts) groups[3].items.push(session);
    else if (ts >= todayStart) groups[0].items.push(session);
    else if (ts >= todayStart - day) groups[1].items.push(session);
    else if (ts >= todayStart - day * 6) groups[2].items.push(session);
    else groups[3].items.push(session);
  }
  return groups.filter((group) => group.items.length > 0);
}

export interface PermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

export interface PermissionRequest {
  id: string;
  title: string;
  toolName?: string;
  options: PermissionOption[];
}

export interface HistoryGap {
  start: number;
  end: number;
}

export interface UiMessage {
  historyGap?: HistoryGap;
  id: string;
  // 服务端可能到 assistant_end 才给出正式 id；保留已挂载行的展开状态。
  renderKey?: string;
  imageCount?: number;
  images?: ChatImage[];
  kind: "user" | "assistant" | "notice";
  text?: string;
  blocks?: MessageBlock[];
  streaming?: boolean;
  timestamp?: number;
  tone?: string;
  stopReason?: string | null;
  errorMessage?: string | null;
  model?: string;
}

export interface Workbench {
  api: PideckApi;
  plugins: ReturnType<typeof createPluginHost>;
  theme: () => ThemeId;
  setTheme: (theme: ThemeId) => void;
  scheme: () => "light" | "dark";
  toggleTheme: () => void;
  info: Signal<AppInfo | null>;
  status: Signal<"idle" | "loading" | "ready" | "error">;
  error: Signal<string>;
  projects: Signal<Project[]>;
  groups: Signal<ProjectGroup[]>;
  chatProjectId: Signal<string>;
  chatProject: () => Project | null;
  chatSessions: Signal<Session[]>;
  chatSessionTotal: Signal<number>;
  chatSessionsLoadingMore: Signal<boolean>;
  chatSessionsHasMore: () => boolean;
  chatSessionsCanCollapse: () => boolean;
  loadMoreChatSessions: () => Promise<void>;
  collapseChatSessions: () => void;
  pinnedSessionIds: Signal<string[]>;
  pinnedSessions: () => Session[];
  knownSessions: Signal<Record<string, Session>>;
  device: Signal<WorkspaceDevice | null>;
  scope: Signal<WorkspaceScope>;
  setScope: (scope: WorkspaceScope) => void;
  globalSessions: Signal<Session[]>;
  globalSessionTotal: Signal<number>;
  globalSessionsLoadingMore: Signal<boolean>;
  globalSessionsHasMore: () => boolean;
  globalSessionsCanCollapse: () => boolean;
  loadMoreGlobalSessions: () => Promise<void>;
  collapseGlobalSessions: () => void;
  searchQuery: Signal<string>;
  setSearchQuery: (value: string) => void;
  searchResults: Signal<SearchResult[]>;
  searchStatus: Signal<"idle" | "loading" | "ready" | "error">;
  indexState: Signal<IndexStatus>;
  refreshIndex: () => void;
  rebuildIndex: () => void;
  openSearchSession: (session: Session) => void;
  pinSession: (session: Session, pinned: boolean) => Promise<void>;
  archivedSessions: Signal<Session[]>;
  archivedSessionTotal: Signal<number>;
  archivedLoading: Signal<boolean>;
  archivedLoadingMore: Signal<boolean>;
  archivedSessionsHasMore: () => boolean;
  archivedSessionsCanCollapse: () => boolean;
  loadMoreArchivedSessions: () => Promise<void>;
  collapseArchivedSessions: () => void;
  archivedOpen: Signal<boolean>;
  toggleArchived: () => void;
  sessionDialog: Signal<{ kind: "rename" | "delete"; sessionId: string; title: string } | null>;
  openSessionDialog: (kind: "rename" | "delete", session: Session) => void;
  closeSessionDialog: () => void;
  renameSession: (session: Session, title: string) => Promise<boolean>;
  archiveSession: (session: Session, archived: boolean) => Promise<void>;
  deleteSession: (session: Session) => Promise<void>;
  sessionAction: Signal<{ sessionId: string; kind: "copy" | "export" | "markdown" | "fork" } | null>;
  chatSearchOpen: Signal<boolean>;
  copySession: (session: Session) => Promise<Session | null>;
  exportSession: (session: Session) => Promise<void>;
  exportSessionMarkdown: (session: Session) => Promise<void>;
  forkSessionAt: (session: Session, messageId: string) => Promise<Session | null>;
  copyText: (text: string, successMessage: string) => Promise<boolean>;
  runtimes: Signal<ChatRuntime[]>;
  acpRuntimes: Signal<ChatRuntime[]>;
  runtimeForSession: (sessionId: string) => ChatRuntime | null;
  sessionIndicator: (sessionId: string) => SessionIndicatorState;
  activeViewIndicator: () => SessionIndicatorState;
  hasLiveAgent: (sessionId: string) => boolean;
  canRestartAgent: (session?: Session | null) => boolean;
  stopSession: (session: Session) => Promise<void>;
  closeAgent: (session: Session) => Promise<void>;
  releaseIdleAgents: (keepActive?: boolean) => Promise<number>;
  restartAgent: (session?: Session | null) => Promise<boolean>;
  compactContext: (customInstructions?: string) => Promise<boolean>;
  addLocalProject: (path: string, name?: string) => Promise<boolean>;
  removeProjectById: (id: string) => Promise<boolean>;
  projectDialog: Signal<{ projectId: string } | null>;
  openProjectDialog: (project: Project) => void;
  closeProjectDialog: () => void;
  renameProject: (project: Project, name: string) => Promise<boolean>;
  pinProject: (project: Project, pinned: boolean) => Promise<void>;
  createGroup: (name: string, projectIds: string[]) => Promise<boolean>;
  updateGroup: (id: string, name: string, projectIds: string[]) => Promise<boolean>;
  deleteGroup: (id: string) => Promise<void>;
  toggleGroupCollapsed: (id: string, collapsed: boolean) => Promise<void>;
  startNewChat: () => Promise<boolean>;
  selectedProjectId: Signal<string | null>;
  selectedProject: () => Project | null;
  expandedProjectIds: Signal<Record<string, boolean>>;
  projectSessions: Signal<Record<string, Session[]>>;
  projectSessionTotals: Signal<Record<string, number>>;
  projectSessionsLoading: Signal<Record<string, boolean>>;
  projectSessionsLoadingMore: Signal<Record<string, boolean>>;
  projectSessionsHasMore: (projectId: string) => boolean;
  projectSessionsCanCollapse: (projectId: string) => boolean;
  projectSessionsRemaining: (projectId: string) => number;
  loadMoreProjectSessions: (projectId: string) => Promise<void>;
  collapseProjectSessions: (projectId: string) => void;
  toggleProjectExpanded: (projectId: string) => void;
  openSession: (session: Session) => void;
  startNewSessionFor: (projectId: string) => Promise<boolean>;
  sessions: Signal<Session[]>;
  sessionTotal: Signal<number>;
  sessionStatus: Signal<"idle" | "loading" | "ready" | "error">;
  sessionGroups: () => SessionGroup[];
  selectedSession: () => Session | null;
  selectedSessionId: Signal<string | null>;
  sessionById: (id: string) => Session | null;
  sessionTabIds: Signal<string[]>;
  pinnedSessionTabIds: Signal<string[]>;
  previewSessionTabId: () => string | null;
  keepSessionTab: (sessionId: string) => void;
  closableSessionTabIds: (kind: "idle" | "unstarted") => string[];
  closeSessionTabsByState: (kind: "idle" | "unstarted") => void;
  sessionTabEntries: () => SessionTabEntry[];
  sessionTabDisplayOrder: () => string[];
  hasSessionDraft: (sessionId: string) => boolean;
  activateSessionTab: (sessionId: string) => void;
  closeSessionTab: (sessionId: string) => void;
  closeOtherSessionTabs: (sessionId: string) => void;
  closeAllSessionTabs: () => void;
  closeNewSessionTab: () => void;
  togglePinSessionTab: (sessionId: string) => void;
  reorderSessionTab: (sourceId: string, targetId: string, position: "before" | "after") => void;
  cycleSessionTab: (direction: 1 | -1) => void;
  closeActiveSessionTab: () => void;
  view: () => ViewMode;
  newSessionTitle: () => string;
  canChooseBackend: () => boolean;
  defaultToolId: () => string;
  draftToolId: (projectId?: string) => string;
  chooseBackend: (acpToolId: string) => void;
  usesAcp: () => boolean;
  presentedModel: (model: ModelInfo) => ModelInfo;
  refresh: () => void;
  selectProject: (id: string) => void;
  selectSession: (id: string) => void;
  startNewSession: () => Promise<boolean>;
  goHome: () => void;

  timeline: Signal<UiMessage[]>;
  todos: Signal<TodoItem[] | null>;
  historyStatus: Signal<"idle" | "loading" | "ready" | "error">;
  historyError: Signal<string>;
  historyHasMore: Signal<boolean>;
  historyStart: Signal<number>;
  historyLoadingMore: Signal<boolean>;
  historyTurns: Signal<HistoryTurn[]>;
  loadEarlier: (offset?: number, gap?: HistoryGap) => Promise<boolean>;
  readImages: (message: UiMessage) => Promise<ChatImage[] | null>;
  draft: Signal<string>;
  images: () => ChatImage[];
  setImages: (images: ChatImage[]) => void;
  beginImageRead: ReturnType<typeof createChatDrafts>["beginImageRead"];
  imageError: () => string;
  chat: {
    status: Signal<string>;
    runtimeId: Signal<number | null>;
    streaming: Signal<boolean>;
    preparing: Signal<boolean>;
    restarting: Signal<boolean>;
    compacting: () => boolean;
    sending: Signal<boolean>;
    stopping: Signal<boolean>;
    error: Signal<string>;
    model: Signal<ModelInfo | null>;
    models: Signal<ModelInfo[]>;
    commands: Signal<ChatCommandInfo[]>;
    thinkingLevel: Signal<string>;
    configOptions: Signal<AcpConfigOption[]>;
    supportsImages: Signal<boolean | undefined>;
    retry: Signal<ChatRetryState | null>;
    sessionFile: Signal<string | null>;
    sessionId: Signal<string | null>;
    dialog: Signal<TaskDialog | null>;
    answering: Signal<boolean>;
    planning: Signal<boolean>;
    permission: Signal<PermissionRequest | null>;
    permissionSending: Signal<boolean>;
    computer: Signal<ComputerState | null>;
    computerSelection: Signal<{ id: string; windows: number[]; extended?: boolean } | null>;
    computerBusy: Signal<ComputerCommand["action"] | null>;
    lastSend: Signal<{ seq: number; key: string } | null>;
    stats: Signal<SessionStats | null>;
  };
  sessionMetrics: () => SessionMetricsSnapshot;
  busy: () => boolean;
  queued: () => QueuedMessage[];
  queuePaused: () => boolean;
  cancelQueued: (id: number) => void;
  editQueued: (id: number, text: string | undefined) => void;
  saveQueued: (id: number) => void;
  setQueueMode: (id: number, mode: NonNullable<QueuedMessage["mode"]>) => void;
  canResumeQueue: () => boolean;
  canInterruptQueue: () => boolean;
  interruptQueued: (id: number) => Promise<void>;
  resumeQueue: () => Promise<void>;
  send: (recalled?: string) => Promise<void>;
  warmupEngine: (force?: boolean) => void;
  stop: () => Promise<void>;
  answerDialog: (id: string, answer: TaskAnswer) => Promise<void>;
  respondPermission: (optionId: string) => Promise<void>;
  resetComputer: () => void;
  controlComputer: (command: ComputerCommand, inlinePreview?: (src: string) => void) => Promise<void>;
  setModel: (provider: string, modelId: string) => Promise<void>;
  setThinking: (level: string) => Promise<void>;
  setConfigOption: (configId: string, value: string | boolean) => Promise<void>;
  favoriteModels: Signal<string[]>;
  toggleFavoriteModel: (provider: string, modelId: string) => Promise<void>;
  thinkingLevels: Signal<string[]>;
  catalogSyncing: Signal<boolean>;
  catalogSyncedAt: Signal<number>;
  syncModelCatalog: (options?: { silent?: boolean }) => Promise<void>;
  aiModelOptions: Signal<ModelInfo[]>;
  applyModelCatalog: (res: ModelCatalogResponse) => void;

  goals: Signal<Record<string, SessionGoal>>;
  switchingMode: () => boolean;
  switchMode: (mode: "normal" | "plan" | "goal") => Promise<void>;
  planCommand: () => string | undefined;
  currentGoal: () => SessionGoal | null;
  goalForSession: (sessionId: string) => SessionGoal | null;
  goalDialog: Signal<{ mode: "create" | "edit" } | null>;
  openGoalDialog: (mode?: "create" | "edit") => void;
  closeGoalDialog: () => void;
  startGoal: (input: GoalStartInput) => Promise<void>;
  updateGoal: (patch: GoalUpdatePatch) => Promise<void>;
  pauseGoal: (reason?: string) => Promise<void>;
  resumeGoal: (extraTurns?: number) => Promise<void>;
  restartGoal: () => Promise<void>;
  completeGoal: (summary?: string) => Promise<void>;
  clearGoal: () => Promise<void>;
  toggleGoalStep: (stepId: string) => void;
  addGoalStep: (text: string) => void;
  removeGoalStep: (stepId: string) => void;

  drawerOpen: Signal<boolean>;
  drawerTab: Signal<DrawerTab>;
  toggleDrawer: () => void;
  setDrawerTab: (tab: DrawerTab) => void;
  files: {
    tree: Signal<Record<string, FileEntry[]>>;
    expanded: Signal<Record<string, boolean>>;
    loadingDir: Signal<string>;
    error: Signal<string>;
    preview: Signal<FileContent | null>;
    previewPath: Signal<string | null>;
    loadingFile: Signal<boolean>;
    fileError: Signal<string>;
  };
  refreshFiles: () => void;
  toggleDir: (path: string) => void;
  openFile: (path: string) => void;
  closePreview: () => void;
  git: {
    status: Signal<GitStatus | null>;
    loading: Signal<boolean>;
    error: Signal<string>;
    actionBusy: Signal<string>;
    commitMessage: Signal<string>;
    branches: Signal<GitBranches | null>;
    branchPickerOpen: Signal<boolean>;
    branchCreateName: Signal<string>;
    discardConfirm: Signal<string>;
    discardAllConfirm: Signal<boolean>;
    viewMode: Signal<GitViewMode>;
    collapsedDirs: Signal<Record<string, boolean>>;
    commits: Signal<GitCommitSummary[]>;
    commitsLoading: Signal<boolean>;
    commitsLoadingMore: Signal<boolean>;
    commitsHasMore: Signal<boolean>;
    commitsError: Signal<string>;
    hoveredCommitHash: Signal<string | null>;
    selectedCommitHash: Signal<string | null>;
    selectedCommit: Signal<GitCommitDetail | null>;
    commitDetailLoading: Signal<boolean>;
    commitDetailError: Signal<string>;
  };
  refreshGit: () => void;
  setGitViewMode: (mode: GitViewMode) => void;
  toggleGitTreeDir: (dirId: string) => void;
  loadGitLog: (reset?: boolean) => Promise<void>;
  openGitCommit: (hash: string) => Promise<void>;
  closeGitCommit: () => void;
  stageFiles: (paths: string[]) => Promise<void>;
  unstageFiles: (paths: string[]) => Promise<void>;
  commitStaged: () => Promise<void>;
  checkoutBranch: (branch: string) => Promise<void>;
  createBranch: (branch: string) => Promise<void>;
  pushBranch: () => Promise<void>;
  pullBranch: () => Promise<void>;
  discardFiles: (paths: string[]) => Promise<void>;
  discardAllChanges: () => Promise<void>;

  watch: {
    enabled: Signal<boolean>;
    lastCheckedAt: Signal<number>;
    truncated: Signal<boolean>;
  };
  terminal: {
    tabs: Signal<TerminalTabState[]>;
    activeId: Signal<string | null>;
    loading: Signal<boolean>;
    error: Signal<string>;
    shells: Signal<TerminalShellInfo[]>;
    defaultShell: Signal<string>;
    shellPickerOpen: Signal<boolean>;

  };
  terminalTabs: () => TerminalTabState[];
  activeTerminal: () => TerminalTabState | null;
  ensureTerminal: () => Promise<void>;
  newTerminal: (shell?: string) => Promise<void>;
  selectTerminal: (id: string) => void;
  sendTerminal: (tab: TerminalTabState, data: string) => Promise<void>;
  resizeTerminal: (tab: TerminalTabState, cols: number, rows: number) => Promise<void>;
  stopTerminal: (id?: string) => Promise<void>;
  restartTerminal: (id?: string) => Promise<void>;
  closeTerminal: (id: string) => Promise<void>;
  clearTerminal: (id?: string) => void;
  toggleTerminalShellPicker: () => void;

  paletteOpen: Signal<boolean>;
  picker: Signal<"project" | "model" | "thinking" | null>;
  notifications: NotificationCenter;
  openNotification: (target: Destination) => Promise<void>;
  toast: NotificationCenter["latest"];
  showToast: (text: string, tone?: "info" | "danger" | "success") => void;
  pi: Signal<PiStatus | null>;
  piDiscovery: Signal<PiStatus | null>;
  piScanStarted: Signal<number | null>;
  scanPiPaths: (draft?: PiDetectInput) => Promise<PiStatus | null>;
  filePanelOpen: () => boolean;
  settings: Signal<SettingsResponse | null>;
  settingsOpen: Signal<boolean>;
  settingsCategory: Signal<SettingsCategory>;
  openSettings: (category?: SettingsCategory) => void;
  reloadSettings: (options?: { syncCatalog?: boolean }) => Promise<void>;
  updater: {
    status: Signal<UpdateStatus | null>;
    busy: Signal<string>;
    error: Signal<string>;
    notice: Signal<string>;
  };
  checkUpdate: (options?: { silent?: boolean }) => Promise<void>;
  downloadUpdate: () => Promise<void>;
  cancelUpdateDownload: () => Promise<void>;
  installUpdate: () => Promise<void>;
  /** 运行中的会话数；重启更新会停掉它们。 */
  runningSessionCount: () => number;
  installUpdateOnQuit: () => Promise<void>;
  resetUpdate: () => Promise<void>;
  updateUpdaterPrefs: (patch: UpdateSourcePrefs & {
    channel?: "stable" | "beta";
    autoCheck?: boolean;
    autoDownload?: boolean;
    customFeedUrl?: string;
  }) => Promise<void>;

  editors: {
    list: Signal<DetectedEditor[]>;
    loading: Signal<boolean>;
    loaded: Signal<boolean>;
    error: Signal<string>;
    defaultEditorId: () => string;
    openMode: () => EditorOpenMode;
    preferredEditor: () => DetectedEditor | null;
    pickerRequest: Signal<EditorPickerRequest | null>;
  };
  refreshEditors: (options?: { silent?: boolean }) => Promise<DetectedEditor[]>;
  setDefaultEditorId: (editorId: string) => Promise<void>;
  setEditorOpenMode: (mode: EditorOpenMode) => Promise<void>;
  openTargetInEditor: (target: EditorOpenTarget, options?: { editorId?: string; forceAsk?: boolean }) => Promise<boolean>;
  openAppDir: (kind: AppDirectoryKind) => Promise<boolean>;
  openFileLink: (rawUrl: string) => Promise<void>;
  openFileInDrawer: (relativePath: string) => void;
  closeEditorPicker: () => void;

  editorPane: ReturnType<typeof createEditorPaneState>;
  openInEditorPane: (target: EditorPaneOpenTarget) => Promise<boolean>;
  selectEditorTab: (id: string) => void;
  closeEditorTab: (id: string) => void;
  closeEditorPane: () => void;
  toggleEditorPane: () => void;
  updateEditorTabContent: (id: string, content: string) => void;
  setEditorTabPreviewMode: (id: string, previewMode: boolean) => void;
  saveEditorTab: (id?: string) => Promise<boolean>;
  reloadEditorTab: (id?: string) => Promise<void>;

  lightbox: {
    images: Signal<LightboxImageItem[]>;
    index: Signal<number>;
  };
  hasLightboxHost: () => boolean;
  registerLightboxHost: () => () => void;
  openImageLightbox: (items: LightboxImageItem[], startIndex?: number) => void;
  closeImageLightbox: () => void;
  readLocalImage: (rawPath: string, projectOnly?: boolean) => Promise<LocalImageData | null>;
  openImageExternal: (item: LightboxImageItem) => Promise<void>;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function normalizeArgs(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { raw: value };
    } catch {
      return { raw: value };
    }
  }
  if (value && typeof value === "object") return value as Record<string, unknown>;
  return {};
}

export function summarizeTool(name: string, args: unknown): string {
  const obj = normalizeArgs(args);
  for (const key of ["command", "cmd", "path", "file_path", "filePath", "pattern", "query", "url", "name"]) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 96);
  }
  const parts: string[] = [];
  for (const [key, value] of Object.entries(obj).slice(0, 2)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    parts.push(`${key}=${String(text).slice(0, 40)}`);
  }
  return parts.join(" · ") || name;
}

function normalizeBlock(raw: MessageBlock): MessageBlock {
  if (raw.type !== "tool") return raw;
  const tool = raw as ToolBlock;
  return {
    ...tool,
    name: tool.name || "tool",
    summary: tool.summary || summarizeTool(tool.name || "tool", tool.args),
    done: tool.done ?? true,
    isError: tool.isError ?? false,
  };
}

function mergeAssistantBlocks(previous: MessageBlock[], incoming: MessageBlock[]): MessageBlock[] {
  const tools = new Map<string, ToolBlock>();
  for (const block of previous) {
    if (block.type === "tool") tools.set(block.id, block);
  }
  const merged = incoming.map((block) => {
    if (block.type !== "tool") return block;
    const prior = tools.get(block.id);
    if (!prior) return normalizeBlock(block);
    tools.delete(block.id);
    // pi 只回传调用参数，ACP 则可能在这里才给出完整结果。先合并再补默认值。
    const name = block.name || prior.name;
    const args = block.args ?? prior.args;
    return normalizeBlock({
      ...block,
      name,
      args,
      summary: block.summary || (block.args == null ? prior.summary : undefined) || summarizeTool(name, args),
      done: prior.done || block.done || false,
      isError: prior.isError || block.isError,
      result: block.result || prior.result,
      durationMs: block.durationMs ?? prior.durationMs,
    });
  });
  // 仅收到执行事件的工具可能不在最终消息中，尽量保留原来的位置。
  previous.forEach((block, index) => {
    if (block.type === "tool" && tools.delete(block.id)) merged.splice(index, 0, block);
  });
  return merged;
}

function toUiMessage(item: HistoryItem): UiMessage {
  if (item.kind === "assistant") {
    return {
      id: item.id,
      kind: "assistant",
      blocks: (item.blocks ?? []).map(normalizeBlock),
      timestamp: item.timestamp,
      stopReason: item.stopReason,
      errorMessage: item.errorMessage,
      model: item.model,
      streaming: !!item.streaming,
    };
  }
  return {
    id: item.id,
    kind: item.kind,
    text: item.text,
    imageCount: item.imageCount,
    timestamp: item.timestamp,
    tone: item.tone,
  };
}

function normalizeUserCompareText(text?: string): string {
  return (text ?? "")
    .replace(/\[图片\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 把后台运行中的实时快照合并到磁盘历史尾部，避免重复渲染已落盘的本轮消息。 */
export function mergeLiveTurnMessages(existing: UiMessage[], live: HistoryItem[]): UiMessage[] {
  if (live.length === 0) return existing;
  const converted = live.map((item) => ({ ...toUiMessage(item), renderKey: item.id }));
  const first = converted[0];
  let cutIndex = -1;
  const searchStart = Math.max(0, existing.length - Math.max(live.length + 4, 8));

  for (let i = existing.length - 1; i >= searchStart; i -= 1) {
    const candidate = existing[i];
    if (first.id && !first.id.startsWith("live-") && candidate.id === first.id) {
      cutIndex = i;
      break;
    }
    if (first.kind === "user" && candidate.kind === "user") {
      const sameText = normalizeUserCompareText(candidate.text) === normalizeUserCompareText(first.text);
      const candidateImages = candidate.images?.length ?? candidate.imageCount ?? 0;
      const firstImages = first.images?.length ?? first.imageCount ?? 0;
      if (sameText && candidateImages === firstImages) {
        cutIndex = i;
        break;
      }
      // 遇到更早的不同用户消息则停止回溯，不误删前几轮历史。
      break;
    }
  }

  const previous = cutIndex >= 0 ? existing[cutIndex] : undefined;
  if (previous && first.kind === "user") {
    // live-* 只标识运行时快照，按需读图必须继续使用已匹配的落盘消息 ID。
    converted[0] = {
      ...converted[0],
      id: first.id.startsWith("live-") ? previous.id : first.id,
      renderKey: previous.renderKey ?? previous.id,
      images: previous.images,
      imageCount: first.imageCount ?? previous.images?.length,
    };
  }
  const base = cutIndex >= 0 ? existing.slice(0, cutIndex) : existing.slice();
  return [...base, ...converted];
}

const HISTORY_PAGE_SIZE = 200;
const HISTORY_TURNS = 24;
const PROJECT_SESSION_INITIAL_LIMIT = 10;
const GLOBAL_SESSION_INITIAL_LIMIT = 15;
const CHAT_SESSION_INITIAL_LIMIT = 15;
const ARCHIVED_SESSION_INITIAL_LIMIT = 15;
const SESSION_LOAD_MORE_STEP = 20;
const MAX_SESSION_LIMIT = 2000;

const CATALOG_SYNC_INTERVAL_MS = 10 * 60_000;

/** 按主会话数量统计（忽略已有父会话在列表内的子代理），与后端 sessions.list 分页口径保持一致。 */
function countRootSessions(list: Session[]): number {
  const byId = new Set(list.map((item) => item.id));
  let roots = 0;
  for (const item of list) {
    const pid = item.parentSessionId?.trim() || "";
    if (!pid || pid === item.id || !byId.has(pid)) roots += 1;
  }
  return roots;
}

/** 将会话列表收起到前 `limit` 条主会话，并保留这些主会话关联的子代理会话。 */
function sliceSessionsToRootLimit(list: Session[], limit: number): Session[] {
  if (list.length <= limit) return list.slice();
  const byId = new Map<string, Session>();
  for (const item of list) byId.set(item.id, item);
  const rootOf = (item: Session): string => {
    const seen = new Set<string>([item.id]);
    let cur = item;
    while (cur.parentSessionId && byId.has(cur.parentSessionId) && !seen.has(cur.parentSessionId)) {
      seen.add(cur.parentSessionId);
      cur = byId.get(cur.parentSessionId)!;
    }
    return cur.id;
  };
  const keptRootIds = new Set<string>();
  for (const item of list) {
    const rid = rootOf(item);
    if (rid === item.id && keptRootIds.size < limit) {
      keptRootIds.add(item.id);
    }
  }
  return list.filter((item) => keptRootIds.has(rootOf(item)));
}

export function createWorkbench(
  api: PideckApi = coreApi,
  options?: { nativeUpdater?: NativeUpdaterDriver },
): Workbench {
  const nativeUpdater = options?.nativeUpdater ?? defaultNativeUpdaterDriver;
  const plugins = createPluginHost(api, (message) => showToast(message, "danger"));

  // ---------- shell data ----------
  const info = signal<AppInfo | null>(null);
  const status = signal<"idle" | "loading" | "ready" | "error">("idle");
  const error = signal("");
  const projects = signal<Project[]>([]);
  const groups = signal<ProjectGroup[]>([]);
  const chatProjectId = signal("");
  const chatSessions = signal<Session[]>([]);
  const chatSessionTotal = signal(0);
  const chatSessionsLoadingMore = signal(false);
  const chatSessionLimit = signal(CHAT_SESSION_INITIAL_LIMIT);
  const pinnedSessionIds = signal<string[]>([]);
  const archivedSessions = signal<Session[]>([]);
  const archivedSessionTotal = signal(0);
  const archivedLoading = signal(false);
  const archivedLoadingMore = signal(false);
  const archivedSessionLimit = signal(ARCHIVED_SESSION_INITIAL_LIMIT);
  const archivedOpen = signal(false);
  const sessionDialog = signal<{ kind: "rename" | "delete"; sessionId: string; title: string } | null>(null);
  const sessionAction = signal<{ sessionId: string; kind: "copy" | "export" | "markdown" | "fork" } | null>(null);
  const chatSearchOpen = signal(false);
  const projectDialog = signal<{ projectId: string } | null>(null);
  const knownSessions = signal<Record<string, Session>>({});
  const device = signal<WorkspaceDevice | null>(null);
  const scope = signal<WorkspaceScope>("projects");
  const globalSessions = signal<Session[]>([]);
  const globalSessionTotal = signal(0);
  const globalSessionsLoadingMore = signal(false);
  const globalSessionLimit = signal(GLOBAL_SESSION_INITIAL_LIMIT);
  const indexState = signal<IndexStatus>({
    ready: false,
    indexing: false,
    total: 0,
    indexed: 0,
    errors: 0,
    startedAt: 0,
    finishedAt: 0,
  });
  const searchQuery = signal("");
  const searchResults = signal<SearchResult[]>([]);
  const searchStatus = signal<"idle" | "loading" | "ready" | "error">("idle");
  const selectedProjectId = signal<string | null>(null);
  const expandedProjectIds = signal<Record<string, boolean>>({});
  const projectSessions = signal<Record<string, Session[]>>({});
  const projectSessionTotals = signal<Record<string, number>>({});
  const projectSessionFetched = signal<Record<string, number>>({});
  const projectSessionLimits = signal<Record<string, number>>({});
  const projectSessionsLoading = signal<Record<string, boolean>>({});
  const projectSessionsLoadingMore = signal<Record<string, boolean>>({});
  const sessions = signal<Session[]>([]);
  const sessionTotal = signal(0);
  const sessionStatus = signal<"idle" | "loading" | "ready" | "error">("idle");
  const selectedSessionId = signal<string | null>(null);
  const sessionTabIds = signal<string[]>([]);
  const pinnedSessionTabIds = signal<string[]>([]);
  // Changing this plugin's preference promotes an old preview rather than reviving it on re-enable.
  const previewSessionTab = signal<{ id: string; preference: PluginPrefs[string] | undefined } | null>(null);
  const newSessionMode = signal(false);
  const liveSessionId = signal<string | null>(null);
  const sessionById = (id: string): Session | null =>
    sessions().find((s) => s.id === id) ?? knownSessions()[id] ?? null;
  const selectedSession = computed(() => {
    const id = selectedSessionId();
    return id ? sessionById(id) : null;
  });

  // ---------- chat ----------
  const runtimes = signal<ChatRuntime[]>([]);
  const acpRuntimes = signal<ChatRuntime[]>([]);
  const completedSessionIds = signal<Record<string, boolean>>({});
  const failedSessionIds = signal<Record<string, boolean>>({});
  const newSessionCompleted = signal(false);
  const catalogModels = signal<ModelInfo[]>([]);
  const unavailableProviders = signal<string[]>([]);
  let ambiguousDefault = false;
  let ambiguousHistory = false;
  // pi RPC returns raw IDs. Presentation metadata always comes from the latest local catalog.
  const groupedProviders = computed(() => new Map(catalogModels().filter(m => m.groupName).map(m => [m.provider, m] as const)));
  function presentedModel(model: ModelInfo): ModelInfo {
    if (usesAcp()) return model;
    const source = groupedProviders().get(model.provider);
    if (!source && !model.groupName && !unavailableProviders().includes(model.provider)) return model;
    return { ...model, providerName: source?.providerName, groupName: source?.groupName,
      groupDisabled: unavailableProviders().includes(model.provider) };
  }
  const favoriteModels = signal<string[]>([]);
  const thinkingLevels = signal<string[]>(PI_LEVELS);
  const catalogDefaultModel = signal<ModelInfo | null>(null);
  const catalogDefaultThinking = signal<string>("high");
  const catalogSyncing = signal(false);
  const catalogSyncedAt = signal(0);
  const timeline = signal<UiMessage[]>([]);
  const todos = signal<TodoItem[] | null>(null);
  const historyStatus = signal<"idle" | "loading" | "ready" | "error">("idle");
  const historyError = signal("");
  const historyHasMore = signal(false);
  const historyStart = signal(0);
  const historyLoadingMore = signal(false);
  const historyTurns = signal<HistoryTurn[]>([]);
  const drafts = createChatDrafts(selectedProjectId, selectedSessionId);
  const { draft, queued, images, setImages } = drafts;
  const goals = signal<Record<string, SessionGoal>>({});
  const goalDialog = signal<{ mode: "create" | "edit" } | null>(null);
  let goalContinueTimer: ReturnType<typeof setTimeout> | undefined;
  let goalContinueKey: string | null = null;
  let pendingGoalSettlement = false;
  let goalTurnError = "";
  let goalsHydrated = false;
  // 队列内容属于会话，自动发送许可只属于当前挂载；切回来也必须手动继续。
  const queuePaused = signal(true);
  let turnBlocked = false;
  let sendSeq = 0;
  let cancelPreparingSend: (() => void) | null = null;
  let interrupt: { id: number; acknowledged: boolean; settled: boolean } | null = null;
  function clearInterrupt() {
    interrupt = null;
  }
  function blockQueue(reason = "") {
    clearInterrupt();
    if (reason.trim()) goalTurnError = reason.trim();
    turnBlocked = true;
    queuePaused.set(true);
  }
  const historyStats = signal<SessionStats | null>(null);
  // 手动请求从挂载前就占用输入；轮询快照还覆盖扩展触发和切回时正在进行的压缩。
  const manualCompacting = signal(false);
  const runtimeCompacting = signal(false);
  const chat = {
    status: signal("idle"),
    streaming: signal(false),
    preparing: signal(false),
    restarting: signal(false),
    compacting: () => manualCompacting() || runtimeCompacting(),
    sending: signal(false),
    stopping: signal(false),
    error: signal(""),
    engineId: signal<number | null>(null),
    runtimeId: signal<number | null>(null),
    cursor: signal(0),
    model: signal<ModelInfo | null>(null),
    models: signal<ModelInfo[]>([]),
    commands: signal<ChatCommandInfo[]>([]),
    thinkingLevel: signal("high"),
    configOptions: signal<AcpConfigOption[]>([]),
    supportsImages: signal<boolean | undefined>(undefined),
    retry: signal<ChatRetryState | null>(null),
    sessionFile: signal<string | null>(null),
    sessionId: signal<string | null>(null),
    dialog: signal<TaskDialog | null>(null),
    answering: signal(false),
    planning: signal(false),
    permission: signal<PermissionRequest | null>(null),
    permissionSending: signal(false),
    computer: signal<ComputerState | null>(null),
    computerSelection: signal<{ id: string; windows: number[]; extended?: boolean } | null>(null),
    computerBusy: signal<ComputerCommand["action"] | null>(null),
    lastSend: signal<{ seq: number; key: string } | null>(null),
    stats: signal<SessionStats | null>(null),
  };

  const sessionMetrics = computed<SessionMetricsSnapshot>(() => {
    const merged = mergeSessionStats(historyStats(), chat.stats());
    const activeModel = chat.model();
    let resolvedModel = activeModel;
    if (resolvedModel && !resolvedModel.contextWindow) {
      const fromList = chat
        .models()
        .find((m) => m.provider === resolvedModel!.provider && m.id === resolvedModel!.id);
      if (fromList?.contextWindow) resolvedModel = fromList;
    } else if (!resolvedModel) {
      const ses = selectedSession();
      if (ses?.model) {
        const candidates = chat.models().filter((m) =>
          (!ses.provider || m.provider === ses.provider) && (m.id === ses.model || m.name === ses.model));
        resolvedModel = candidates.length === 1 ? candidates[0] : null;
      }
    }
    const list = timeline();
    let tlTurns = historyTurns().length;
    let tlCalls = 0;
    for (const msg of list) {
      if (msg.kind === "user") tlTurns += 1;
      else if (msg.kind === "assistant") tlCalls += 1;
    }
    return computeMetricsSnapshot(merged, resolvedModel, { turns: tlTurns, modelCalls: tlCalls });
  });

  // ---------- panels ----------
  const drawerOpen = signal(true);
  const drawerTab = signal<DrawerTab>("context");
  const editorsList = signal<DetectedEditor[]>([]);
  const editorsLoading = signal(false);
  const editorsLoaded = signal(false);
  const editorsError = signal("");
  const defaultEditorIdSig = signal("");
  const editorOpenModeSig = signal<EditorOpenMode>("default");
  const editorPickerRequest = signal<EditorPickerRequest | null>(null);
  const lightboxImages = signal<LightboxImageItem[]>([]);
  const lightboxIndex = signal(0);
  const localImageCache = new Map<string, LocalImageData>();
  const localImageReads = new Map<string, Promise<LocalImageData>>();
  const editorPane = createEditorPaneState();
  const {
    open: editorPaneOpen,
    tabs: editorPaneTabs,
    activeId: editorPaneActiveId,
    activeTab: editorPaneActiveTab,
  } = editorPane;

  const preferredEditor = () => {
    const list = editorsList();
    if (list.length === 0) return null;
    const configured = defaultEditorIdSig().trim();
    if (configured) {
      const exact = list.find((item) => item.id === configured);
      if (exact) return exact;
    }
    return list.find((item) => !item.isSystem) ?? list[0] ?? null;
  };

  const editors = {
    list: editorsList,
    loading: editorsLoading,
    loaded: editorsLoaded,
    error: editorsError,
    defaultEditorId: () => defaultEditorIdSig(),
    openMode: () => editorOpenModeSig(),
    preferredEditor,
    pickerRequest: editorPickerRequest,
  };

  const lightbox = {
    images: lightboxImages,
    index: lightboxIndex,
  };
  const files = {
    tree: signal<Record<string, FileEntry[]>>({}),
    expanded: signal<Record<string, boolean>>({}),
    loadingDir: signal(""),
    error: signal(""),
    preview: signal<FileContent | null>(null),
    previewPath: signal<string | null>(null),
    loadingFile: signal(false),
    fileError: signal(""),
  };
  const git = {
    status: signal<GitStatus | null>(null),
    loading: signal(false),
    error: signal(""),
    actionBusy: signal(""),
    commitMessage: signal(""),
    branches: signal<GitBranches | null>(null),
    branchPickerOpen: signal(false),
    branchCreateName: signal(""),
    discardConfirm: signal(""),
    discardAllConfirm: signal(false),
    viewMode: signal<GitViewMode>("flat"),
    collapsedDirs: signal<Record<string, boolean>>({}),
    commits: signal<GitCommitSummary[]>([]),
    commitsLoading: signal(false),
    commitsLoadingMore: signal(false),
    commitsHasMore: signal(false),
    commitsError: signal(""),
    hoveredCommitHash: signal<string | null>(null),
    selectedCommitHash: signal<string | null>(null),
    selectedCommit: signal<GitCommitDetail | null>(null),
    commitDetailLoading: signal(false),
    commitDetailError: signal(""),
  };
  const paletteOpen = signal(false);
  const picker = signal<"project" | "model" | "thinking" | null>(null);
  const notifications = createNotifications();
  const { showToast } = notifications;
  const pi = signal<PiStatus | null>(null);
  const piDiscovery = signal<PiStatus | null>(null);
  const piScanStarted = signal<number | null>(null);

  // 自动发现和手动重扫共享任务，避免重开设置时重复冷启动 WSL。
  async function scanPiPaths(draft?: PiDetectInput) {
    if (piScanStarted() !== null || (!draft && piDiscovery())) return null;
    piScanStarted.set(Date.now());
    const previous = pi();
    try {
      const result = api.piDetect
        ? await api.piDetect({ ...draft, scanCandidates: true })
        : await api.piStatus();
      piDiscovery.set(result);
      // 草稿及扫描期间已被替换的配置不能覆盖工作台当前状态。
      if (!draft && pi() === previous) pi.set(result);
      return result;
    } finally {
      piScanStarted.set(null);
    }
  }
  const settings = signal<SettingsResponse | null>(null);
  const acpCatalog = createAcpCatalog(api, (id, preview) => {
    const current = settings();
    if (!current) return;
    const tool = current.acp.tools.find((item) => item.id === id);
    if (!tool || tool.sessionPreview?.revision !== preview.revision) return;
    settings.set({ ...current, acp: { ...current.acp, tools: current.acp.tools.map((item) => item.id === id ? { ...item, sessionPreview: preview } : item) } });
    if (view() !== "session" && draftToolId() === id && chat.engineId() === null) previewAcp();
  });
  const settingsOpen = signal(false);
  const settingsCategory = signal<SettingsCategory>("general");
  let categoryInitialized = false;
  let categorySave = Promise.resolve();
  function openSettings(category?: SettingsCategory) {
    if (category && (!categoryInitialized || category !== settingsCategory())) {
      categoryInitialized = true;
      settingsCategory.set(category);
      // 快速切换时串行写入，避免较早的请求最后落盘。
      categorySave = categorySave.then(async () => {
        if (category === settingsCategory()) await api.settingsUpdate({ lastSettingsCategory: category });
      }).catch(() => undefined);
    }
    settingsOpen.set(true);
  }
  const updater = {
    status: signal<UpdateStatus | null>(null),
    busy: signal(""),
    error: signal(""),
    notice: signal(""),
  };
  const watchState = {
    enabled: signal(true),
    lastCheckedAt: signal(0),
    truncated: signal(false),
  };
  const terminal = {
    tabs: signal<TerminalTabState[]>([]),
    activeId: signal<string | null>(null),
    loading: signal(false),
    error: signal(""),
    shells: signal<TerminalShellInfo[]>([]),
    defaultShell: signal(""),
    shellPickerOpen: signal(false),

  };

  let settingsRequest = 0;
  async function reloadSettings(options?: { syncCatalog?: boolean }) {
    const request = ++settingsRequest;
    try {
      const res = await api.settingsGet();
      if (request !== settingsRequest) return;
      // 弹窗挂载及修改偏好也会刷新设置，只在首次读取时恢复，不能覆盖已发生的跳转。
      if (!categoryInitialized) {
        categoryInitialized = true;
        const saved = SETTINGS_CATEGORIES.find((id) => id === res.settings?.lastSettingsCategory);
        if (saved) settingsCategory.set(saved);
      }
      applyLanguage(res.settings?.language);
      settings.set(res);
      acpCatalog.sync(res.acp);
      if (chat.engineId() === null && view() !== "session") {
        if (usesAcp()) {
          previewAcp();
        } else if (chat.models().length === 0 && catalogModels().length > 0) {
          chat.models.set(catalogModels());
          if (!chat.model()) chat.model.set(catalogDefaultModel());
          previewThinking(chat.model());
        }
      }
      favoriteModels.set(Array.isArray(res.settings?.favoriteModels) ? res.settings.favoriteModels : []);
      defaultEditorIdSig.set(typeof res.settings?.defaultEditorId === "string" ? res.settings.defaultEditorId : "");
      const rawOpenMode = res.settings?.editorOpenMode;
      editorOpenModeSig.set(
        rawOpenMode === "ask" ? "ask" : rawOpenMode === "default" ? "default" : "builtin",
      );
      plugins.load(res);
      plugins.profiles.applyStartup(drawerOpen);
      if (options?.syncCatalog) {
        void syncModelCatalog({ silent: true });
      }
    } catch {
      // 设置读取失败不阻塞主工作台。
    }
  }

  // ---------- 应用更新（打包态走 NSH 真实热更新/外壳增量更新，开发态保留模拟回退） ----------
  let nativeUpdaterActive = false;
  let nativeDownloadAbort: AbortController | null = null;
  let pendingSourcePrefs: Parameters<PideckApi["updaterUpdatePrefs"]>[0] | null = null;

  function readNativeRuntime() {
    try {
      const shell = nativeUpdater.shellInfo();
      if (!shell || shell.version === null) return null;
      const pkg = nativeUpdater.runningPackage();
      return { shell, pkg };
    } catch {
      return null;
    }
  }

  function buildNativeStatus(
    prefs: Pick<UpdateStatus, "channel" | "autoCheck" | "autoDownload" | keyof UpdateSourcePrefs>,
    prev?: UpdateStatus | null,
    resetRelease = false,
  ): UpdateStatus | null {
    const rt = readNativeRuntime();
    if (!rt) return null;
    const shellVersion = rt.shell.version ?? "0.1.0";
    const shellBuild = rt.shell.build ?? 1;
    const runningPkg = rt.pkg ? { version: rt.pkg.version, build: rt.pkg.build } : null;
    const currentVersion = runningPkg?.version ?? shellVersion;
    const build = runningPkg?.build ?? shellBuild;
    // 本地热更基座只能访问其自己的签名源，不能受公开源默认排序影响。
    if (manifest.id === "com.ayuayue.pideck-nsh.local" && !prefs.customFeedUrl?.trim()) {
      prefs = { ...prefs, updateSource: "custom", customFeedUrl: manifest.updater.url };
    }
    const customFeedUrl = (prefs.customFeedUrl ?? "").trim();
    const channel: "stable" | "beta" = prefs.channel === "beta" ? "beta" : "stable";
    return {
      simulated: false,
      mode: "native",
      feed: resetRelease ? updateFeed(selectedUpdateSource(prefs), channel, prefs).url : (prev?.feed ?? updateFeed(selectedUpdateSource(prefs), channel, prefs).url),
      customFeedUrl,
      updateSource: selectedUpdateSource(prefs),
      cnbRepo: prefs.cnbRepo ?? "",
      autoFallback: prefs.autoFallback !== false,
      currentVersion,
      actualVersion: shellVersion,
      build,
      shellVersion,
      shellBuild,
      runningPackage: runningPkg,
      nshVersion: rt.shell.nshVersion,
      packagesSupported: rt.shell.packages,
      channel,
      autoCheck: prefs.autoCheck,
      autoDownload: prefs.autoDownload,
      lastCheckAt: resetRelease ? 0 : (prev?.lastCheckAt ?? 0),
      lastCheckResult: resetRelease ? "" : (prev?.lastCheckResult ?? ""),
      latestVersion: resetRelease ? currentVersion : (prev?.latestVersion ?? currentVersion),
      downloadMs: 0,
      release: resetRelease ? null : (prev?.release ?? null),
    };
  }

  function stopUpdaterPoll() {
    if (updaterPollTimer !== undefined) {
      clearInterval(updaterPollTimer);
      updaterPollTimer = undefined;
    }
  }

  function checkUpdateFeed(status: UpdateStatus, feed: UpdateFeed, kind?: "package" | "shell") {
    const url = feed.source === "github" && status.channel === "stable" ? undefined : feed.url;
    return checkNativeRelease(nativeUpdater, url, !!status.packagesSupported, kind);
  }

  function applyUpdater(next: UpdateStatus) {
    updater.status.set(next);
    if (next.simulated && next.release?.phase === "downloading") {
      if (updaterPollTimer === undefined) {
        updaterPollTimer = setInterval(() => {
          if (updater.busy() === "install" || updater.busy() === "reset") return;
          void api.updaterStatus().then((latest) => {
            updater.status.set(latest);
            if (latest.release?.phase !== "downloading") stopUpdaterPoll();
          }).catch((e) => {
            updater.error.set(errorMessage(e));
            stopUpdaterPoll();
          });
        }, 120);
      }
    } else {
      stopUpdaterPoll();
    }
  }

  async function checkUpdate(options?: { silent?: boolean }) {
    if (updater.busy()) return;
    updater.busy.set("check");
    updater.error.set("");
    updater.notice.set("");
    try {
      if (nativeUpdaterActive) {
        const current = updater.status();
        if (!current) return;
        updater.status.set({ ...current, release: null });
        const { result: release, feed } = await tryUpdateFeeds(
          updateFeeds(current),
          (candidate) => checkUpdateFeed(current, candidate),
          (candidate) => updater.notice.set(tr("更新源不可用，正在切换至 %{source}…", { source: candidate.name })),
        );
        updater.notice.set(feed.source !== selectedUpdateSource(current)
          ? tr("已自动切换至 %{source} 更新源", { source: feed.name }) : "");

        const next: UpdateStatus = {
          ...current,
          feed: feed.url,
          lastCheckAt: Date.now(),
          lastCheckResult: release ? "available" : "up-to-date",
          latestVersion: release?.version ?? current.currentVersion,
          release,
        };
        updater.status.set(next);

        if (release && next.autoDownload && release.canInstall !== false) {
          const label = release.kind === "package" ? tr("代码热更新 v%{version} (build %{build})", { version: release.version, build: release.build ?? "" }) : tr("主程序更新 v%{version}", { version: release.version });
          if (!options?.silent) showToast(tr("发现%{release}，正在自动下载", { release: label }), "info");
          updater.busy.set("");
          await downloadUpdate();
        } else if (!options?.silent) {
          if (release) {
            const label = release.kind === "package" ? tr("代码热更新 v%{version} (build %{build})", { version: release.version, build: release.build ?? "" }) : tr("主程序更新 v%{version}", { version: release.version });
            showToast(tr("发现%{release}", { release: label }), "info");
          } else {
            showToast(tr("已是最新版本"), "success");
          }
        }
        return;
      }

      const next = await api.updaterCheck();
      applyUpdater(next);
      const version = next.release?.version ?? "";
      if (next.release && next.autoDownload && next.release.phase === "available") {
        if (!options?.silent) showToast(tr("发现模拟新版本 v%{version}，正在自动下载", { version }), "info");
        updater.busy.set("");
        await downloadUpdate();
      } else if (!options?.silent) {
        showToast(next.release ? tr("发现模拟新版本 v%{version}", { version }) : tr("已是最新版本"), next.release ? "info" : "success");
      }
    } catch (e) {
      updater.error.set(errorMessage(e));
      updater.notice.set("");
      if (!options?.silent) showToast(tr("检测更新失败：%{error}", { error: errorMessage(e) }), "danger");
    } finally {
      if (updater.busy() === "check") updater.busy.set("");
    }
  }

  async function downloadUpdate() {
    if (updater.busy()) return;
    updater.error.set("");
    updater.notice.set("");
    updater.busy.set("download");
    try {
      if (nativeUpdaterActive) {
        const current = updater.status();
        const release = current?.release;
        if (!current || !release) throw new Error(tr("请先检测更新，再下载更新"));
        if (release.phase === "ready") return;

        let lastReceived = 0;
        let lastTotal: number | null = null;
        const patchRelease = (partial: Partial<NonNullable<UpdateStatus["release"]>>) => {
          const latest = updater.status();
          if (!latest || !latest.release) return;
          updater.status.set({
            ...latest,
            release: { ...latest.release, ...partial },
          });
        };

        patchRelease({ phase: "downloading", progress: 0, receivedBytes: 0, totalBytes: null });
        const onProgress = (p: { received: number; total?: number | null }) => {
          const total = p.total ?? null;
          lastReceived = p.received;
          lastTotal = total;
          const pct = total && total > 0 ? Math.min(100, (p.received / total) * 100) : 0;
          patchRelease({
            phase: "downloading",
            progress: Math.round(pct * 10) / 10,
            receivedBytes: p.received,
            totalBytes: total,
          });
        };

        try {
          nativeDownloadAbort = new AbortController();
          const { feed: completedFeed } = await tryUpdateFeeds(updateFeeds(current, current.feed), async (feed) => {
            if (pendingSourcePrefs) nativeDownloadAbort?.abort();
            if (nativeDownloadAbort?.signal.aborted) throw new Error("AbortError");
            const candidate = await checkUpdateFeed(current, feed, release.kind);
            if (pendingSourcePrefs) nativeDownloadAbort?.abort();
            if (nativeDownloadAbort?.signal.aborted) throw new Error("AbortError");
            if (!sameUpdateTarget(release, candidate)) {
              const mismatch = new Error(tr("%{source} 尚未同步目标版本，请稍后重试", { source: feed.name }));
              Object.assign(mismatch, { code: "UPDATE_SOURCE_NOT_SYNCED" });
              throw mismatch;
            }
            if (candidate?.canInstall === false) throw new Error(tr("此更新源不支持应用内安装"));
            updater.status.set({ ...updater.status()!, feed: feed.url });
            lastReceived = 0;
            lastTotal = null;
            patchRelease({ phase: "downloading", progress: 0, receivedBytes: 0, totalBytes: null, transferredBytes: undefined });
            if (release.kind === "package") await nativeUpdater.downloadPackage(onProgress);
            else await nativeUpdater.downloadUpdate(onProgress, { signal: nativeDownloadAbort!.signal });
          }, (feed) => updater.notice.set(tr("更新源不可用，正在切换至 %{source}…", { source: feed.name })));
          updater.notice.set(completedFeed.url !== current.feed
            ? tr("已自动切换至 %{source} 更新源", { source: completedFeed.name }) : "");
          const transferred = lastTotal && lastTotal > 0 ? lastTotal : lastReceived;
          patchRelease({
            phase: "ready",
            progress: 100,
            receivedBytes: transferred,
            totalBytes: lastTotal,
            transferredBytes: transferred,
          });
          showToast(tr("v%{version} 已下载并完成签名校验，可立即重启生效", { version: release.version }), "success");
        } catch (err) {
          const aborted = nativeDownloadAbort?.signal.aborted === true;
          patchRelease({ phase: "available", progress: 0, receivedBytes: 0, totalBytes: null });
          if (aborted) {
            if (!pendingSourcePrefs) showToast(tr("已取消下载更新"), "info");
          } else {
            throw err;
          }
        } finally {
          nativeDownloadAbort = null;
        }
        return;
      }

      const next = await api.updaterDownload();
      applyUpdater(next);
    } catch (e) {
      updater.error.set(errorMessage(e));
      updater.notice.set("");
      showToast(tr("下载更新失败：%{error}", { error: errorMessage(e) }), "danger");
    } finally {
      if (updater.busy() === "download") updater.busy.set("");
      if (pendingSourcePrefs) {
        const patch = pendingSourcePrefs;
        pendingSourcePrefs = null;
        await updateUpdaterPrefs(patch);
        if (!updater.error()) {
          await checkUpdate();
          if (!updater.error() && updater.status()?.release?.phase === "available") await downloadUpdate();
        }
      }
    }
  }

  async function cancelUpdateDownload() {
    if (updater.busy() === "install" || updater.busy() === "reset") return;
    updater.error.set("");
    if (nativeUpdaterActive) {
      if (updater.status()?.release?.kind === "shell" && nativeDownloadAbort) {
        nativeDownloadAbort.abort();
      }
      return;
    }
    updater.busy.set("download");
    try {
      const next = await api.updaterCancelDownload();
      applyUpdater(next);
    } catch (e) {
      updater.error.set(errorMessage(e));
    } finally {
      if (updater.busy() === "download") updater.busy.set("");
    }
  }

  function runningSessionCount(): number {
    const ids = new Set<string>();
    for (const rt of [...runtimes(), ...acpRuntimes()]) {
      if (rt.streaming && rt.alive !== false) ids.add(rt.sessionId || `runtime:${rt.runtimeId}`);
    }
    if (sendBlocked()) {
      const selected = view() === "session" ? selectedSessionId() : "";
      ids.add(selected || "current");
    }
    return ids.size;
  }

  async function installUpdate() {
    if (updater.busy() || updater.status()?.release?.phase !== "ready") return;
    updater.busy.set("install");
    updater.error.set("");
    updater.notice.set("");
    try {
      if (nativeUpdaterActive) {
        const release = updater.status()?.release;
        if (!release) return;
        if (release.kind === "package") {
          updater.notice.set(tr("正在切换到代码热更新 v%{version} (build %{build}) 并重启…", { version: release.version, build: release.build ?? "" }));
          // NSH 正常重启会直接退出进程；权限被拒时 Promise 可能既不完成也不报错。
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              nativeUpdater.restartToPackage(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(tr("自动重启超时。更新已下载，请保存工作后手动退出并重新打开 PiDeck。"))), 10_000);
              }),
            ]);
          } finally {
            if (timer !== undefined) clearTimeout(timer);
            updater.notice.set("");
          }
        } else {
          updater.notice.set(tr("正在安装主程序更新 v%{version} 并重启…", { version: release.version }));
          await nativeUpdater.installAndRestart();
        }
        return;
      }

      // 留出“安装并重启”的可见过程，再写入模拟安装结果。
      await new Promise<void>((resolve) => setTimeout(resolve, 520));
      const next = await api.updaterInstall();
      applyUpdater(next);
      updater.notice.set(tr("模拟安装完成，已切换到 v%{version}（真实程序未改动）", { version: next.currentVersion }));
      showToast(tr("模拟安装完成：已更新到 v%{version}", { version: next.currentVersion }), "success");
    } catch (e) {
      updater.error.set(errorMessage(e));
      showToast(tr("安装更新失败：%{error}", { error: errorMessage(e) }), "danger");
    } finally {
      if (updater.busy() === "install") updater.busy.set("");
    }
  }

  async function installUpdateOnQuit() {
    if (!nativeUpdaterActive || updater.busy()) return;
    const release = updater.status()?.release;
    if (!release || release.phase !== "ready" || release.kind !== "shell") return;
    updater.busy.set("install");
    updater.error.set("");
    updater.notice.set("");
    try {
      await nativeUpdater.installOnQuit();
      updater.notice.set(tr("已安排在退出 PiDeck 时自动安装主程序更新 v%{version}", { version: release.version }));
      showToast(tr("已安排在退出时安装 v%{version}", { version: release.version }), "success");
    } catch (e) {
      updater.error.set(errorMessage(e));
      showToast(tr("安排退出安装失败：%{error}", { error: errorMessage(e) }), "danger");
    } finally {
      if (updater.busy() === "install") updater.busy.set("");
    }
  }

  async function resetUpdate() {
    if (nativeUpdaterActive) return;
    stopUpdaterPoll();
    updater.busy.set("reset");
    updater.error.set("");
    updater.notice.set("");
    try {
      const next = await api.updaterReset();
      updater.status.set(next);
      showToast(tr("已重置模拟更新状态"), "success");
    } catch (e) {
      updater.error.set(errorMessage(e));
      showToast(tr("重置模拟更新失败：%{error}", { error: errorMessage(e) }), "danger");
    } finally {
      if (updater.busy() === "reset") updater.busy.set("");
    }
  }

  async function updateUpdaterPrefs(patch: UpdateSourcePrefs & {
    channel?: "stable" | "beta";
    autoCheck?: boolean;
    autoDownload?: boolean;
    customFeedUrl?: string;
  }) {
    if (updater.busy()) {
      if (nativeUpdaterActive && updater.busy() === "download" && (patch.updateSource !== undefined || patch.customFeedUrl !== undefined || patch.cnbRepo !== undefined)) {
        pendingSourcePrefs = { ...pendingSourcePrefs, ...patch };
        updater.notice.set(tr("已请求换源，当前下载结束后将自动继续"));
        if (updater.status()?.release?.kind === "shell") nativeDownloadAbort?.abort();
      }
      return;
    }
    updater.error.set("");
    updater.notice.set("");
    updater.busy.set("prefs");
    try {
      const prev = updater.status();
      const next = await api.updaterUpdatePrefs(patch);
      if (nativeUpdaterActive) {
        const sourceChanged =
          (patch.channel !== undefined && patch.channel !== prev?.channel) ||
          (patch.updateSource !== undefined && (patch.updateSource !== selectedUpdateSource(prev ?? {}) || prev?.feed !== updateFeed(patch.updateSource, next.channel, next).url)) ||
          (patch.cnbRepo !== undefined && patch.cnbRepo !== prev?.cnbRepo) ||
          (patch.customFeedUrl !== undefined && patch.customFeedUrl.trim() !== (prev?.customFeedUrl ?? "").trim());
        const merged = buildNativeStatus(next, prev, sourceChanged);
        if (merged) {
          updater.status.set(merged);
          if (sourceChanged) {
            showToast(
              tr("已切换更新源：%{source}", { source: updateFeed(selectedUpdateSource(merged), merged.channel, merged).name }),
              "success",
            );
          }
          if (patch.autoDownload === true && merged.release?.phase === "available") {
            updater.busy.set("");
            await downloadUpdate();
          }
        }
        return;
      }
      applyUpdater(next);
      if (patch.autoDownload === true && next.release?.phase === "available") {
        updater.busy.set("");
        await downloadUpdate();
      }
    } catch (e) {
      updater.error.set(errorMessage(e));
      showToast(tr("保存更新设置失败：%{error}", { error: errorMessage(e) }), "danger");
    } finally {
      if (updater.busy() === "prefs") updater.busy.set("");
    }
  }

  async function initUpdater() {
    try {
      const persisted = await api.updaterStatus();
      const nativeStatus = buildNativeStatus(persisted, null, true);
      if (nativeStatus) {
        nativeUpdaterActive = true;
        updater.status.set(nativeStatus);
        if (!updaterAutoCheckStarted) {
          updaterAutoCheckStarted = true;
          if (nativeStatus.autoCheck) {
            void checkUpdate({ silent: true });
          }
        }
        return;
      }
      nativeUpdaterActive = false;
      applyUpdater({ ...persisted, mode: "simulated" });
      if (!updaterAutoCheckStarted) {
        updaterAutoCheckStarted = true;
        if (persisted.autoCheck && persisted.lastCheckAt === 0 && !persisted.release) {
          void checkUpdate({ silent: true });
        }
      }
    } catch {
      // 更新状态读取失败不阻塞主工作台。
    }
  }

  // ---------- internals ----------
  let refreshSeq = 0;
  let sessionSeq = 0;
  let searchSeq = 0;
  let searchTimer: number | undefined;
  let indexTimer: number | undefined;
  let historySeq = 0;
  let branchRevision: string | undefined;
  let branchModel: HistoryResponse["branchModel"];
  function resetHistory() {
    historySeq++;
    branchRevision = undefined;
    branchModel = undefined;
    timeline.set([]);
    todos.set(null);
    historyStart.set(0);
    historyHasMore.set(false);
    historyLoadingMore.set(false);
    historyTurns.set([]);
    historyStats.set(null);
    historyError.set("");
  }

  function applyHistory(res: HistoryResponse, replace = false) {
    branchRevision = res.branchRevision;
    todos.set(res.todos ?? null);
    const prev = timeline();
    const prevKeys = new Map<string, string>();
    const prevImagesById = new Map<string, ChatImage[]>();
    for (const row of prev) {
      if (row.renderKey) prevKeys.set(row.id, row.renderKey);
      if (row.kind === "user" && row.images?.length) prevImagesById.set(row.id, row.images);
    }
    const items = res.items.map((raw) => {
      const ui = toUiMessage(raw);
      const existingKey = prevKeys.get(ui.id);
      const existingImages = ui.kind === "user" && !ui.images?.length && ui.imageCount
        ? prevImagesById.get(ui.id)
        : undefined;
      if (!existingKey && !existingImages) return ui;
      return {
        ...ui,
        ...(existingKey ? { renderKey: existingKey } : {}),
        ...(existingImages ? { images: existingImages } : {}),
      };
    });
    // 后台重挂载结算后磁盘历史会用正式 id 替换 live-*/assistant-* 临时行；
    // 若尾轮属于同一条用户提问，保留首条 assistant 的 renderKey 与用户已附带的图片缩略图，
    // 避免过程卡片重挂丢失展开状态或刚发出的图片缩略图闪退消失。
    if (prev.length > 0 && items.length > 0) {
      const lastUserIndex = (rows: readonly UiMessage[]) => {
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (rows[i].kind === "user") return i;
        }
        return -1;
      };
      const prevUserIdx = lastUserIndex(prev);
      const nextUserIdx = lastUserIndex(items);
      const sameTailUser =
        prevUserIdx >= 0 &&
        nextUserIdx >= 0 &&
        (prev[prevUserIdx].id === items[nextUserIdx].id ||
          normalizeUserCompareText(prev[prevUserIdx].text) === normalizeUserCompareText(items[nextUserIdx].text));
      if (sameTailUser) {
        if (prev[prevUserIdx].images?.length && !items[nextUserIdx].images?.length && items[nextUserIdx].imageCount) {
          items[nextUserIdx] = {
            ...items[nextUserIdx],
            renderKey: items[nextUserIdx].renderKey ?? prev[prevUserIdx].renderKey ?? prev[prevUserIdx].id,
            images: prev[prevUserIdx].images,
          };
        }
        const prevFirstAssistant = prev.slice(prevUserIdx + 1).find((row) => row.kind === "assistant");
        const nextFirstAssistantIdx = items.findIndex((row, idx) => idx > nextUserIdx && row.kind === "assistant");
        if (prevFirstAssistant && nextFirstAssistantIdx >= 0 && !items[nextFirstAssistantIdx].renderKey) {
          items[nextFirstAssistantIdx] = {
            ...items[nextFirstAssistantIdx],
            renderKey: prevFirstAssistant.renderKey ?? prevFirstAssistant.id,
          };
        }
      }
    }
    // 后台结算和 ACP 重放只更新重叠的尾页，已翻过的历史与缺口仍可继续阅读。
    const overlap = items.length ? prev.findIndex((row) => row.id === items[0].id) : -1;
    if (!replace && overlap > 0 && res.start > historyStart()) {
      timeline.set([...prev.slice(0, overlap), ...items]);
    } else {
      historyTurns.set(res.earlierTurns ?? []);
      historyStart.set(res.start);
      historyHasMore.set(res.hasMore);
      timeline.set(items);
    }
    if (res.stats) {
      historyStats.set(res.stats);
    }
    const session = selectedSession();
    branchModel = res.branchModel;
    if (session?.backend === "acp" && res.acpState && chat.engineId() === null) {
      if (Array.isArray(res.acpState.models)) chat.models.set(res.acpState.models);
      if (Array.isArray(res.acpState.configOptions)) chat.configOptions.set(res.acpState.configOptions);
      if (res.acpState.model && !modelChoice) chat.model.set(res.acpState.model);
      if (res.acpState.thinkingLevel && !pendingThinkingSelection) {
        chat.thinkingLevel.set(res.acpState.thinkingLevel);
      }
    }
    if (session && !modelChoice && chat.engineId() === null) previewSessionModel(session);
    if (session && placeholder(session.title) && !manualTitles.has(session.id)) {
      // 分页首屏只有最近几轮，不能把最近的追问当成第一条消息。
      const title = res.start === 0 ? firstMessageTitle(items) : compactTitle(res.earlierTurns?.[0]?.preview ?? "");
      if (title) applySessionTitle(session.id, title);
    }
    historyStatus.set("ready");
    historyError.set("");
  }
  let openSeq = 0;
  type EngineOpening = { result?: ChatOpenResponse; committed?: boolean; error?: string };
  let engineOpening: EngineOpening | null = null;
  // 后端选择是窗口级的。已提交的首条消息写入前，下一次 open 不能替换它的后端。
  const startupSends = new Map<string, () => void>();
  let switchingFrom: Promise<boolean | void> | null = null;
  let openPromise: Promise<boolean> | null = null;
  let openKey = "";
  let attachedKey = "";
  let attachedProject = "";
  let warmupAttemptedKey = "";
  let selectedHistoryLoadedAt: number | undefined;
  // 当前挂载的显式选择和运行时快照分开保存；结算、轮询都可能带回旧模型。
  let modelChoice: ModelInfo | null = null;
  let runtimeModel: ModelInfo | null = null;
  let needsModelConfirmation = false;
  let selectionChange: Promise<boolean> | null = null;
  let selectionRevision = 0;
  let pendingThinkingSelection: string | null = null;
  const draftSelections = new Map<string, { model: ModelInfo | null; thinking: string | null }>();
  let catalogSyncPromise: Promise<void> | null = null;
  let catalogBootstrapDone = false;
  let catalogSyncDelayTimer: any = undefined;
  let catalogPeriodicTimer: any = undefined;
  let sidebarRestored = false;
  const prevRuntimeStreaming = new Map<number, boolean>();
  let pendingSend: { localId: string; owner: string; original: string; images: ChatImage[]; confirmed: boolean; item?: QueuedMessage } | null = null;
  // 发送归会话，前台挂载归视图。切走只解除后者，切回时共用同一次提交。
  interface SessionSend {
    bubble: UiMessage;
    cancel: (() => void) | null;
    done: Promise<boolean>;
  }
  const sessionSends = signal(new Map<string, SessionSend>());
  const connectedAcpSessions = signal(new Map<string, number>());
  // 仅兼容未返回实时快照的后端；新运行时重挂直接使用快照及其游标。
  let acpTurn: { sessionId: string; engineId: number; cursor: number; startedAt: number; messages: UiMessage[] } | null = null;
  let pollingSeq: number | null = null;
  let pollTimer: any = undefined;
  const activePollMs = 65;
  const streamingPollMs = 33;
  let pollDelay = activePollMs;
  let runtimePollTimer: any = undefined;
  let runtimesBusy = false;
  let reattachedStreaming = false;
  let reattachedLive = false;
  let updaterPollTimer: any = undefined;
  let updaterAutoCheckStarted = false;
  let noticeSeq = 0;
  const pendingToolNames = new Map<string, string>();
  const pendingPermissions: PermissionRequest[] = [];
  let assistantSeq = 0;
  const nextAssistantId = () => `assistant-${Date.now()}-${++assistantSeq}`;

  const selectedProject = computed(() => projects().find((p) => p.id === selectedProjectId()) ?? null);
  const goalOwnerKey = () => {
    const sid = selectedSessionId();
    if (sid) return `session:${sid}`;
    const pid = selectedProjectId();
    return pid ? `draft:${pid}` : null;
  };
  const currentGoal = computed<SessionGoal | null>(() => {
    const key = goalOwnerKey();
    return key ? (goals()[key] ?? null) : null;
  });
  function goalForSession(sessionId: string): SessionGoal | null {
    return goals()[`session:${sessionId}`] ?? null;
  }
  function clearGoalContinueTimer() {
    goalContinueKey = null;
    if (goalContinueTimer !== undefined) {
      clearTimeout(goalContinueTimer);
      goalContinueTimer = undefined;
    }
  }
  function setGoalForKey(key: string, next: SessionGoal | null, persist = true) {
    const map = { ...goals() };
    if (next) map[key] = next;
    else delete map[key];
    goals.set(map);
    if (!persist || !key.startsWith("session:")) return;
    const sid = key.slice("session:".length);
    if (!sid) return;
    if (next) void api.setSessionGoal?.(sid, next).catch(() => undefined);
    else void api.deleteSessionGoal?.(sid).catch(() => undefined);
  }
  async function loadPersistedGoals() {
    if (goalsHydrated || !api.sessionGoals) return;
    goalsHydrated = true;
    try {
      const res = await api.sessionGoals();
      const raw = res?.goals;
      if (!raw || typeof raw !== "object") return;
      const merged = { ...goals() };
      const now = Date.now();
      for (const [sid, entry] of Object.entries(raw)) {
        const key = `session:${sid}`;
        if (merged[key]) continue;
        const hydrated = hydrateLoadedGoal(entry, now);
        if (!hydrated) continue;
        merged[key] = hydrated;
        // 若持久化时仍处于 active，启动恢复后转为 paused 并同步写回，避免下次重复记日志。
        if ((entry as { status?: string } | null)?.status === "active") {
          void api.setSessionGoal?.(sid, hydrated).catch(() => undefined);
        }
      }
      goals.set(merged);
    } catch {
      // 目标状态恢复失败不阻塞工作台启动。
    }
  }
  const switchingMode = signal(false);
  const planCommand = () => chat.commands().find(cmd => cmd.description?.startsWith("进入只读规划模式"))?.name;
  let modeRevision = 0;
  async function switchMode(mode: "normal" | "plan" | "goal") {
    if (switchingMode() || (mode === "plan" && usesAcp())) return;
    const goal = currentGoal();
    if (mode === "goal" && !chat.planning()) return openGoalDialog();
    if (mode !== "goal" && (goal?.status === "active" || goal?.status === "blocked")) {
      if (chat.streaming() || chat.sending()) {
        showToast(tr("请先暂停当前目标再切换模式"), "info");
        return;
      }
      await pauseGoal();
    }
    const enabled = mode === "plan";
    if (enabled === chat.planning()) return;
    if (sendBlocked() || chat.dialog() || chat.retry() || queued().length) {
      showToast(tr("请先结束当前回复并处理排队消息"), "info");
      return;
    }
    switchingMode.set(true);
    warmupEngine(true);
    const seq = openSeq;
    try {
      if (openPromise && !await openPromise) return;
      if (seq !== openSeq) return;
      const runtime = chat.runtimeId();
      const command = planCommand();
      if (!command || runtime === null || chat.status() !== "ready" || sendBlocked()) {
        throw new Error(tr("当前 pi 未就绪或不支持只读计划，请稍后重试"));
      }
      // 只发给当前运行时注册的只读命令，不占用输入草稿，也不把切换写进聊天记录。
      const result = await api.chatSend(`/${command} ${enabled ? "on" : "off"}`, undefined, runtime, "pi");
      if (seq !== openSeq) return;
      if (!result.ok || result.disposition !== "handled") throw new Error(tr("pi 未处理模式切换"));
      const { state } = await api.chatPoll(chat.cursor(), runtime);
      if (seq !== openSeq) return;
      if (state.planning !== enabled) throw new Error(tr("pi 未确认模式切换，请重试"));
      modeRevision++;
      chat.planning.set(enabled);
      if (mode === "goal") openGoalDialog();
    } catch (error) {
      if (seq === openSeq) showToast(errorMessage(error), "danger");
    } finally {
      if (seq === openSeq) switchingMode.set(false);
    }
  }
  function openGoalDialog(mode?: "create" | "edit") {
    const resolved = mode ?? (currentGoal() ? "edit" : "create");
    goalDialog.set({ mode: resolved });
  }
  function closeGoalDialog() {
    goalDialog.set(null);
  }
  function pauseGoalWithReason(key: string, reason: string) {
    const goal = goals()[key];
    if (goal?.status !== "active") return;
    setGoalForKey(key, transitionGoalPause(goal, reason));
    if (key === goalOwnerKey()) {
      clearGoalContinueTimer();
      showToast(tr("目标已暂停：%{reason}", { reason }), "info");
    }
  }
  // 保留一次待发送的意图。暂时忙碌时不能丢掉它，也不能把上一轮的迟到结算再算一轮。
  function scheduleGoalContinue(goal: SessionGoal, mode: "start" | "continue" | "restart" = "continue") {
    clearGoalContinueTimer();
    goalContinueKey = goalOwnerKey();
    goalContinueTimer = setTimeout(() => {
      goalContinueTimer = undefined;
      goalContinueKey = null;
      const current = currentGoal();
      if (current?.id !== goal.id || current.status !== "active") return;
      void dispatchGoalPrompt(current, mode);
    }, 280);
    (goalContinueTimer as { unref?: () => void } | undefined)?.unref?.();
  }
  async function dispatchGoalPrompt(goal: SessionGoal, mode: "start" | "continue" | "restart") {
    const key = goalOwnerKey();
    if (!key || currentGoal()?.id !== goal.id || goal.status !== "active") return;
    if (chat.planning()) {
      pauseGoalWithReason(key, "只读规划中，请退出计划模式后继续目标");
      return;
    }
    if (switchingMode() || busy() || chat.retry() || (view() === "session" && historyStatus() === "loading")) {
      scheduleGoalContinue(goal, mode);
      return;
    }
    if (queued().length) {
      if (queuePaused()) pauseGoalWithReason(key, "消息队列已暂停，请先处理排队消息再继续目标");
      else await resumeQueue();
      return;
    }
    await dispatchMessage(undefined, buildGoalPrompt(goal, mode), { internalGoal: true });
  }
  async function startGoal(input: GoalStartInput) {
    const trimmed = input.goal.trim();
    if (!trimmed) {
      showToast(tr("请先输入目标描述"), "danger");
      return;
    }
    const key = goalOwnerKey();
    if (!key) {
      showToast(tr("请先选择一个项目或会话"), "danger");
      return;
    }
    clearGoalContinueTimer();
    const created = createSessionGoal({ ...input, goal: trimmed });
    setGoalForKey(key, created);
    goalDialog.set(null);
    if (created.status === "paused") {
      showToast(tr("目标已保存（已暂停），点击「继续」随时启动"), "success");
      return;
    }
    showToast(tr("目标模式已启动"), "success");
    await dispatchGoalPrompt(created, "start");
  }
  async function updateGoal(patch: GoalUpdatePatch) {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing) {
      await startGoal({
        goal: patch.goal,
        criteria: patch.criteria,
        steps: patch.steps?.map((s) => `${s.done ? "- [x] " : "- [ ] "}${s.text}`),
        maxTurns: patch.maxTurns,
      });
      return;
    }
    const updated = updateSessionGoalConfig(existing, patch);
    setGoalForKey(key, updated);
    goalDialog.set(null);
    showToast(tr("已更新目标配置"), "success");
  }
  async function pauseGoal(reason?: string) {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing || existing.status === "completed") return;
    clearGoalContinueTimer();
    const paused = transitionGoalPause(existing, reason ?? "已手动暂停，可随时继续或调整目标");
    setGoalForKey(key, paused);
    if (chat.streaming() || chat.sending()) {
      await stop(true);
    }
    showToast(tr("目标模式已暂停"), "info");
  }
  async function resumeGoal(extraTurns?: number) {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing) return;
    if (existing.status === "completed") {
      await restartGoal();
      return;
    }
    clearGoalContinueTimer();
    const resumed = transitionGoalResume(existing, extraTurns);
    setGoalForKey(key, resumed);
    showToast(
      extraTurns ? tr("已追加 %{count} 轮并继续执行目标", { count: extraTurns }) : tr("目标模式已恢复执行"),
      "success",
    );
    await dispatchGoalPrompt(resumed, resumed.turns === 0 ? "start" : "continue");
  }
  async function restartGoal() {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing) return;
    clearGoalContinueTimer();
    const wasRunning = chat.streaming() || chat.sending();
    const restarted = transitionGoalRestart(existing);
    setGoalForKey(key, restarted);
    showToast(tr("目标已重置并重新开始"), "success");
    if (wasRunning) {
      const stopping = stop(true);
      scheduleGoalContinue(restarted, "restart");
      await stopping;
      return;
    }
    await dispatchGoalPrompt(restarted, "restart");
  }
  async function completeGoal(summary?: string) {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing) return;
    clearGoalContinueTimer();
    if (chat.streaming() || chat.sending()) {
      await stop(true);
    }
    const completed = transitionGoalComplete(existing, summary ?? "已手动结束并标记目标完成");
    setGoalForKey(key, completed);
    showToast(tr("目标已标记完成并结束"), "success");
  }
  async function clearGoal() {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing) return;
    clearGoalContinueTimer();
    if (existing.status === "active" && (chat.streaming() || chat.sending())) {
      await stop(true);
    }
    setGoalForKey(key, null);
    showToast(tr("已清除当前会话的目标"), "info");
  }
  function toggleGoalStep(stepId: string) {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing) return;
    setGoalForKey(key, toggleGoalStepState(existing, stepId));
  }
  function addGoalStep(text: string) {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing) return;
    const next = addGoalStepState(existing, text);
    if (next !== existing) setGoalForKey(key, next);
  }
  function removeGoalStep(stepId: string) {
    const key = goalOwnerKey();
    const existing = key ? goals()[key] : null;
    if (!key || !existing) return;
    setGoalForKey(key, removeGoalStepState(existing, stepId));
  }
  function notifyGoal(key: string, goal: SessionGoal) {
    const sessionId = key.startsWith("session:") ? key.slice(8) : null;
    const session = sessionId ? sessionById(sessionId) : null;
    const projectId = session?.projectId ?? (sessionId ? selectedProjectId() : key.slice(6));
    if (key === goalOwnerKey()) {
      const runtime = chat.runtimeId() ?? chat.engineId();
      if (runtime !== null) notifications.goalSettled(usesAcp() ? "acp" : "pi", runtime, chat.cursor());
    }
    const target = projectId ? { projectId, sessionId } : undefined;
    if (goal.status === "completed") {
      showToast(tr("目标已完成（共 %{count} 轮）", { count: goal.turns }), "success", target, tr("目标完成"));
    } else if (goal.status === "blocked") {
      showToast(tr("目标已阻塞：%{reason}", { reason: goal.blockedReason ?? tr("需要你的介入") }), "danger", target, tr("等待处理"));
    } else {
      showToast(tr("已达到目标轮次上限（%{count} 轮），可点击「+5 轮」继续或标记完成", { count: goal.maxTurns }), "info", target, tr("等待处理"));
    }
  }
  function goalFailure(reason?: string | null) {
    switch (reason) {
      case "error": return tr("模型输出失败");
      case "aborted": case "cancelled": return tr("本轮生成被中止");
      case "refusal": return tr("模型拒绝了本轮请求");
      case "max_tokens": case "length": return tr("本轮回复达到模型输出长度上限");
      default: return "";
    }
  }
  // 只认最近一条用户消息之后的最终回复。历史回放只结算，不从后台发起新请求。
  function settleGoalTurn(key: string, messages: HistoryItem[], live = false, settled = false) {
    const goal = goals()[key];
    if (goal?.status !== "active" || (key === goalOwnerKey() && goalContinueTimer !== undefined)) return;
    if (live && goalTurnError) {
      pauseGoalWithReason(key, goalTurnError);
      return;
    }
    let reply: HistoryItem | undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      const row = messages[i];
      if (row.kind === "assistant") reply ??= row;
      if (row.kind !== "user") continue;
      const sentAt = new Date(row.timestamp ?? 0).getTime();
      if (!live && (!Number.isFinite(sentAt) || sentAt < (goal.resumedAt ?? goal.startedAt))) return;
      if (!reply || reply.streaming) break;
      const failure = reply.errorMessage || goalFailure(reply.stopReason);
      if (failure) {
        pauseGoalWithReason(key, failure);
        return;
      }
      if (!settled && !["stop", "end_turn"].includes(reply.stopReason ?? "")) return;
      const { goal: next } = transitionGoalOnTurnComplete(goal, extractLastAssistantText([reply]));
      const backgroundPause = !live && next.status === "active";
      setGoalForKey(key, backgroundPause ? transitionGoalPause(next, "本轮在后台结束，回到会话后可继续目标") : next);
      if (next.status !== "active") notifyGoal(key, next);
      else if (live) scheduleGoalContinue(next);
      return;
    }
    if (settled) pauseGoalWithReason(key, "本轮已结束，但未收到助手回复，请检查会话后继续");
  }
  async function recoverBackgroundGoal(sid: string, file: string) {
    const goal = goalForSession(sid);
    if (goal?.status !== "active" || selectedSessionId() === sid) return;
    try {
      const { items } = await api.history(file, HISTORY_PAGE_SIZE, undefined, undefined, 1);
      if (goalForSession(sid) === goal && selectedSessionId() !== sid) settleGoalTurn(`session:${sid}`, items);
    } catch {
      // 切回会话时会再次读取历史。
    }
  }

  const selectedProjectReady = () => {
    const current = selectedProject();
    return !!current && (current.exists !== false || current.kind === "chat");
  };
  const chatProject = computed(() => {
    const id = chatProjectId();
    return projects().find((p) => p.id === id) ?? projects().find((p) => p.kind === "chat") ?? null;
  });
  const tabProject = (id: string) => draftTabProject(id) ?? sessionById(id)?.projectId;
  const activeTab = () => selectedSessionId() ?? (view() === "new" ? draftTabId(selectedProjectId() ?? "") : null);
  const sessionTabEntries = computed(() =>
    buildSessionTabEntries(sessionTabIds(), pinnedSessionTabIds(), tabProject),
  );
  const sessionTabDisplayOrder = computed(() => flattenSessionTabEntries(sessionTabEntries()));
  const previewSessionTabId = computed(() => {
    const preview = previewSessionTab();
    return preview && plugins.active().tabOpenMode === "preview" &&
      preview.preference === plugins.prefs()[TABS_PLUGIN] && sessionTabIds().includes(preview.id) &&
      !pinnedSessionTabIds().includes(preview.id) && !drafts.hasDraft(preview.id) && !hasLiveAgent(preview.id)
      ? preview.id : null;
  });
  const pinnedSessions = computed(() => {
    const map = knownSessions();
    return pinnedSessionIds()
      .map((id) => map[id])
      .filter((session): session is Session => !!session);
  });
  const view = computed<ViewMode>(() =>
    selectedSessionId() ? "session" : newSessionMode() ? "new" : "home",
  );
  function compactTitle(text: string) {
    const goal = text.trim().match(/^\[目标模式 · [^\r\n]+ 轮\]\r?\n目标：([^\r\n]+)/)?.[1];
    const chars = Array.from((goal || text).trim().replace(/\s+/g, " "));
    return chars.length > 48 ? `${chars.slice(0, 48).join("")}…` : chars.join("");
  }
  function firstMessageTitle(items: UiMessage[]) {
    const first = items.find((item) => item.kind === "user" && (item.text?.trim() || item.images?.length || item.imageCount));
    return first ? compactTitle(first.text ?? "") || "[图片]" : "";
  }
  const draftName = signal("");
  const newSessionTitle = computed(() => selectedSession()?.title || draftName() || firstMessageTitle(timeline()) || tr("新会话"));
  const sendBlocked = () =>
    chat.streaming() || chat.sending() || chat.compacting() || chat.stopping() || chat.permission() !== null;
  const busy = computed(() => chat.preparing() || sendBlocked());
  // 首页和新会话共享项目草稿。未选择时跟随设置，显式空串表示本次用 pi。
  const draftTools = signal(new Map<string, string>());
  const defaultToolId = () => {
    const prefs = settings()?.settings;
    return prefs?.acpEnabled && prefs.defaultBackend === "acp" ? prefs.defaultAcpToolId : "";
  };
  const draftToolId = (projectId = selectedProjectId() ?? "") => draftTools().get(projectId) ?? defaultToolId();
  const usesAcp = () => view() === "session" ? selectedSession()?.backend === "acp" : !!draftToolId();
  const canChooseBackend = () => !!selectedProjectId() && view() !== "session" && !sendBlocked() &&
    !chat.restarting() && !timeline().some((item) => item.kind === "user");

  function clearDraftTool(projectId: string) {
    if (!draftTools().has(projectId)) return;
    const next = new Map(draftTools());
    next.delete(projectId);
    draftTools.set(next);
  }

  function chooseBackend(acpToolId: string) {
    const id = selectedProjectId();
    if (!id || !canChooseBackend() || draftToolId() === acpToolId) return;
    if (acpToolId && (!settings()?.settings.acpEnabled || !settings()?.acp.tools.some(
      (tool) => tool.id === acpToolId && tool.enabled && supportsChatAcpProtocol(tool.protocol),
    ))) return;
    if (acpToolId === defaultToolId()) clearDraftTool(id);
    else draftTools.set(new Map(draftTools()).set(id, acpToolId));
    // 文字可能已触发预热。只释放未发首轮的空闲 pi，ACP 由下一次 chat.open 替换。
    const runtimeId = chat.runtimeId();
    draftSelections.delete(drafts.key());
    detachEngine();
    restoreDraftSelection();
    if (runtimeId !== null) releaseIdleTabRuntimes([{ runtimeId, onlyIfIdle: true }]);
    if (draft().trim() && !(usesAcp() && view() !== "session" && chat.engineId() === null)) warmupEngine();
  }

  const sessionGroups = computed(() => groupSessionsByDate(sessions(), Date.now()));
  const filePanelOpen = computed(() => files.previewPath() !== null);

  // 首次发送成功到目录收录之间，项目、聊天和活动列表都可能收到较早的快照。
  const unlisted = new Set<string>();
  const placeholder = (title: string) => ["", "新会话", "新 ACP 会话", "未命名会话"].includes(title.trim());
  const manualTitles = new Map<string, string>();
  const runtimeFallbacks = new Map<string, string>();

  function resolvedTitle(row: Session) {
    const manual = manualTitles.get(row.id);
    if (manual) return manual;
    const previous = knownSessions()[row.id];
    if (previous?.projectId === row.projectId && !placeholder(previous.title) &&
        (placeholder(row.title) || row.title === runtimeFallbacks.get(row.id))) return previous.title;
    return row.title;
  }
  function reconcileSessions(list: Session[], projectId?: string, includePending = true) {
    const known = knownSessions();
    const next = list.map((row) => {
      const previous = known[row.id];
      if (!previous || previous.projectId !== row.projectId) return row;
      if (projectId === row.projectId) unlisted.delete(row.id);
      const title = resolvedTitle(row);
      // 聊天、活动列表可能先于所在项目拿到正式标题，不能只更新 knownSessions。
      if (sessionTabIds().includes(row.id) && title !== previous.title && !placeholder(title)) {
        applySessionTitle(row.id, title);
      }
      return title === row.title ? row : { ...row, title };
    });
    if (!includePending) return next;
    for (const id of unlisted) {
      const row = known[id];
      if (row && (!projectId || row.projectId === projectId) && !next.some((item) => item.id === id)) next.unshift(row);
    }
    return next;
  }

  function rememberSessions(list: Session[]) {
    if (list.length === 0) return;
    const next = { ...knownSessions() };
    for (const session of list) next[session.id] = session;
    knownSessions.set(next);
  }

  // ---------- global session search ----------
  function setSearchQuery(value: string) {
    searchQuery.set(value);
    const needle = value.trim();
    searchSeq += 1;
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
    }
    if (!needle) {
      searchResults.set([]);
      searchStatus.set("idle");
      return;
    }
    searchStatus.set("loading");
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      void runSearch(needle);
    }, 180);
  }

  async function runSearch(needle: string) {
    const seq = ++searchSeq;
    try {
      const response = await api.searchSessions(needle, 100);
      if (seq !== searchSeq || searchQuery().trim() !== needle) return;
      searchResults.set(response.results.map((row) => ({ ...row, title: resolvedTitle(row) })));
      searchStatus.set("ready");
      indexState.set({
        ...indexState(),
        indexing: response.indexing,
        indexed: response.indexed,
        total: response.totalDocs,
        ready: !response.indexing,
      });
      if (response.indexing) scheduleIndexPoll();
    } catch {
      if (seq !== searchSeq) return;
      searchResults.set([]);
      searchStatus.set("error");
    }
  }

  async function refreshIndex(rebuild = false) {
    try {
      const state = rebuild ? await api.indexRebuild() : await api.indexStatus();
      indexState.set(state);
      if (state.indexing || !state.ready) {
        scheduleIndexPoll();
      } else if (searchTimer === undefined && searchQuery().trim()) {
        void runSearch(searchQuery().trim());
      }
    } catch {
      // 索引状态不影响主流程；下次刷新再试。
    }
  }

  function scheduleIndexPoll() {
    if (indexTimer !== undefined) return;
    indexTimer = setTimeout(() => {
      indexTimer = undefined;
      void refreshIndex();
    }, 1200);
  }

  function refreshIndexStatus() {
    if (indexTimer !== undefined) clearTimeout(indexTimer);
    indexTimer = undefined;
    void refreshIndex();
  }

  // 通知可能来自已关闭的标签，或在应用启动前就被点击。只按原项目与会话身份定位。
  let navigation = 0;
  async function openNotification({ projectId, sessionId }: Destination) {
    const request = ++navigation;
    let session = sessionId ? sessionById(sessionId) : null;
    if (sessionId && !session) {
      const found = await api.sessionsByIds([sessionId]).catch(() => null);
      if (request !== navigation) return;
      session = found?.sessions.find(s => s.id === sessionId) ?? null;
    }
    if (!projects().some(project => project.id === projectId) || (sessionId && session?.projectId !== projectId)) {
      showToast(tr("未找到通知对应的会话，可能已被移除"), "danger");
      return;
    }
    paletteOpen.set(false);
    picker.set(null);
    settingsOpen.set(false);
    closeGoalDialog();
    closeProjectDialog();
    closeSessionDialog();
    closeEditorPicker();
    closeImageLightbox();
    closeEditorPane();
    if (session) openSearchSession(session);
    else if (projectId !== selectedProjectId() || view() !== "new") await startNewSessionFor(projectId);
  }

  function applyWorkspaceMeta(response: {
    projects: Project[];
    groups?: ProjectGroup[];
    chatProjectId?: string;
    pinnedSessions?: string[];
    device?: WorkspaceDevice | null;
  }) {
    projects.set(response.projects);
    groups.set(response.groups ?? []);
    chatProjectId.set(response.chatProjectId ?? "");
    pinnedSessionIds.set(response.pinnedSessions ?? []);
    device.set(response.device ?? null);
  }

  async function syncWorkspace() {
    const response = await api.projects();
    applyWorkspaceMeta(response);
    return response;
  }

  function projectLimitFor(projectId: string): number {
    return projectSessionLimits()[projectId] ?? PROJECT_SESSION_INITIAL_LIMIT;
  }

  function setProjectSessionMeta(projectId: string, fetched: number, total: number) {
    projectSessionFetched.set({ ...projectSessionFetched(), [projectId]: fetched });
    projectSessionTotals.set({ ...projectSessionTotals(), [projectId]: total });
  }

  function projectSessionsRemaining(projectId: string): number {
    const total = projectSessionTotals()[projectId] ?? 0;
    const fetched = projectSessionFetched()[projectId] ?? (projectSessions()[projectId]?.length ?? 0);
    return Math.max(0, total - fetched);
  }

  function projectSessionsHasMore(projectId: string): boolean {
    if (projectLimitFor(projectId) >= MAX_SESSION_LIMIT) return false;
    return projectSessionsRemaining(projectId) > 0;
  }

  function projectSessionsCanCollapse(projectId: string): boolean {
    if (projectLimitFor(projectId) <= PROJECT_SESSION_INITIAL_LIMIT) return false;
    const list = projectSessions()[projectId] ?? (selectedProjectId() === projectId ? sessions() : []);
    return countRootSessions(list) > PROJECT_SESSION_INITIAL_LIMIT;
  }

  const globalSessionsHasMore = () =>
    globalSessionLimit() < MAX_SESSION_LIMIT && globalSessions().length < globalSessionTotal();

  const globalSessionsCanCollapse = () =>
    globalSessionLimit() > GLOBAL_SESSION_INITIAL_LIMIT && countRootSessions(globalSessions()) > GLOBAL_SESSION_INITIAL_LIMIT;

  const chatSessionsHasMore = () =>
    chatSessionLimit() < MAX_SESSION_LIMIT && chatSessions().length < chatSessionTotal();

  const chatSessionsCanCollapse = () =>
    chatSessionLimit() > CHAT_SESSION_INITIAL_LIMIT && countRootSessions(chatSessions()) > CHAT_SESSION_INITIAL_LIMIT;

  const archivedSessionsHasMore = () =>
    archivedSessionLimit() < MAX_SESSION_LIMIT && archivedSessions().length < archivedSessionTotal();

  const archivedSessionsCanCollapse = () =>
    archivedSessionLimit() > ARCHIVED_SESSION_INITIAL_LIMIT && countRootSessions(archivedSessions()) > ARCHIVED_SESSION_INITIAL_LIMIT;

  async function loadGlobalAndPinned(loadingMore = false) {
    if (loadingMore) globalSessionsLoadingMore.set(true);
    try {
      const pinnedIds = pinnedSessionIds();
      const [global, pinned] = await Promise.all([
        api.sessions({ limit: globalSessionLimit() }),
        pinnedIds.length > 0 ? api.sessionsByIds(pinnedIds) : Promise.resolve({ total: 0, sessions: [] }),
      ]);
      const next = reconcileSessions(global.sessions);
      globalSessions.set(next);
      globalSessionTotal.set(Math.max(global.total, next.length));
      rememberSessions(next);
      if (pinned.sessions.length > 0) rememberSessions(reconcileSessions(pinned.sessions, undefined, false));
    } catch {
      // 活动/固定列表加载失败不阻塞主工作台。
    } finally {
      if (loadingMore) globalSessionsLoadingMore.set(false);
    }
  }

  async function loadMoreGlobalSessions() {
    if (globalSessionsLoadingMore() || !globalSessionsHasMore()) return;
    globalSessionLimit.set(Math.min(MAX_SESSION_LIMIT, globalSessionLimit() + SESSION_LOAD_MORE_STEP));
    await loadGlobalAndPinned(true);
  }

  function collapseGlobalSessions() {
    if (globalSessionsLoadingMore()) return;
    globalSessionLimit.set(GLOBAL_SESSION_INITIAL_LIMIT);
    globalSessions.set(sliceSessionsToRootLimit(globalSessions(), GLOBAL_SESSION_INITIAL_LIMIT));
  }

  async function loadChatSessions(loadingMore = false) {
    const id = chatProjectId() || projects().find((p) => p.kind === "chat")?.id || "";
    if (!id) {
      chatSessions.set([]);
      chatSessionTotal.set(0);
      return;
    }
    if (loadingMore) chatSessionsLoadingMore.set(true);
    try {
      const response = await api.sessions({ projectId: id, limit: chatSessionLimit() });
      const next = reconcileSessions(response.sessions, id);
      chatSessions.set(next);
      chatSessionTotal.set(Math.max(response.total, next.length));
      rememberSessions(next);
    } catch {
      // Chat 列表失败保留现有数据。
    } finally {
      if (loadingMore) chatSessionsLoadingMore.set(false);
    }
  }

  async function loadMoreChatSessions() {
    if (chatSessionsLoadingMore() || !chatSessionsHasMore()) return;
    chatSessionLimit.set(Math.min(MAX_SESSION_LIMIT, chatSessionLimit() + SESSION_LOAD_MORE_STEP));
    await loadChatSessions(true);
  }

  function collapseChatSessions() {
    if (chatSessionsLoadingMore()) return;
    chatSessionLimit.set(CHAT_SESSION_INITIAL_LIMIT);
    chatSessions.set(sliceSessionsToRootLimit(chatSessions(), CHAT_SESSION_INITIAL_LIMIT));
  }

  async function loadArchivedSessions(projectId: string, loadingMore = false) {
    if (loadingMore) archivedLoadingMore.set(true);
    else archivedLoading.set(true);
    try {
      const response = await api.sessions({ projectId, limit: archivedSessionLimit(), archived: true });
      if (selectedProjectId() !== projectId) return;
      const next = reconcileSessions(response.sessions, undefined, false);
      archivedSessions.set(next);
      archivedSessionTotal.set(response.total);
      rememberSessions(next);
    } catch {
      if (selectedProjectId() === projectId && !loadingMore) {
        archivedSessions.set([]);
        archivedSessionTotal.set(0);
      }
    } finally {
      if (selectedProjectId() === projectId) {
        if (loadingMore) archivedLoadingMore.set(false);
        else archivedLoading.set(false);
      }
    }
  }

  async function loadMoreArchivedSessions() {
    const projectId = selectedProjectId();
    if (!projectId || archivedLoadingMore() || !archivedSessionsHasMore()) return;
    archivedSessionLimit.set(Math.min(MAX_SESSION_LIMIT, archivedSessionLimit() + SESSION_LOAD_MORE_STEP));
    await loadArchivedSessions(projectId, true);
  }

  function collapseArchivedSessions() {
    if (archivedLoadingMore()) return;
    archivedSessionLimit.set(ARCHIVED_SESSION_INITIAL_LIMIT);
    archivedSessions.set(sliceSessionsToRootLimit(archivedSessions(), ARCHIVED_SESSION_INITIAL_LIMIT));
  }

  function setProjectSessionsCache(projectId: string, list: Session[]) {
    projectSessions.set({ ...projectSessions(), [projectId]: list });
  }

  function persistSidebarState() {
    const expanded = Object.keys(expandedProjectIds()).filter((id) => expandedProjectIds()[id]);
    void api.saveSidebarState?.({
      selectedProjectId: selectedProjectId(),
      expandedProjectIds: expanded,
    }).catch(() => undefined);
  }

  function ensureProjectExpanded(projectId: string, persist = false) {
    if (!projectId) return;
    if (!expandedProjectIds()[projectId]) {
      expandedProjectIds.set({ ...expandedProjectIds(), [projectId]: true });
    }
    if (persist) persistSidebarState();
  }

  // 分支选模和最近回复仅用于预览，不作为手选值下发给后端。
  function previewSessionModel(session: Session) {
    if (session.backend === "acp") {
      if (chat.model()) return true;
      if (!session.model) return false;
      const provider = session.provider || session.acpToolId || "acp";
      chat.model.set({ provider, id: session.model, name: session.model });
      return true;
    }
    const latest = branchModel?.id || timeline().findLast((row) => row.kind === "assistant" && row.model)?.model;
    const id = latest || session.model;
    if (!id) return false;
    const models = catalogModels();
    const provider = branchModel?.provider || (id === session.model ? session.provider : "") || "";
    const candidates = provider ? [] : models.filter((m) => m.id === id);
    ambiguousHistory = candidates.length > 1;
    const matched = models.find((m) => m.provider === provider && m.id === id) ??
      (!provider && !candidates.length ? models.find((m) => `${m.provider}/${m.id}` === id) : undefined) ??
      (!ambiguousHistory ? candidates[0] : undefined);
    chat.model.set(matched ?? { provider, id, name: id });
    if (!usesAcp()) previewThinking(chat.model());
    return true;
  }

  function applyCatalog(res: ModelCatalogResponse, force = false) {
    const isAcp = usesAcp();
    unavailableProviders.set(res.unavailableProviders ?? []);
    ambiguousDefault = !!res.ambiguousDefault;
    if (Array.isArray(res.models) && (force || res.models.length > 0)) {
      catalogModels.set(res.models);
      if (!isAcp && (force || chat.engineId() === null || chat.models().length === 0)) {
        chat.models.set(res.models);
      }
    }
    if (Array.isArray(res.thinkingLevels) && res.thinkingLevels.length > 0) {
      thinkingLevels.set(res.thinkingLevels);
    }
    if (res.defaultModel || force) {
      catalogDefaultModel.set(res.defaultModel ?? null);
    }
    if (!isAcp && !modelChoice && chat.engineId() === null) {
      const session = selectedSession();
      if ((!session || !previewSessionModel(session)) && (force || !chat.model()) && res.defaultModel) {
        chat.model.set(res.defaultModel);
      }
    }
    if (res.defaultThinkingLevel) {
      catalogDefaultThinking.set(res.defaultThinkingLevel);
      if (chat.engineId() === null && !isAcp) {
        const choice = modelChoice;
        const selected = choice && res.models.find((m) => sameModel(m, choice));
        if (selected) {
          modelChoice = selected;
          chat.model.set(selected);
        }
        previewThinking(chat.model());
      }
    }
    if (typeof res.syncedAt === "number" && res.syncedAt > 0) {
      catalogSyncedAt.set(res.syncedAt);
    }
  }

  function applyModelCatalog(res: ModelCatalogResponse) {
    applyCatalog(res, true);
  }

  async function loadModelCatalog() {
    if (!api.modelCatalog) return;
    try {
      const res = await api.modelCatalog();
      applyCatalog(res);
    } catch {
      // 本地模型目录不可用时静默降级，不阻塞启动。
    }
  }

  async function syncModelCatalog(options?: { silent?: boolean }) {
    if (!api.modelCatalogSync) return;
    if (catalogSyncPromise) return catalogSyncPromise;
    catalogSyncing.set(true);
    const task = (async () => {
      try {
        const res = await api.modelCatalogSync!();
        applyCatalog(res);
        if (!options?.silent) {
          showToast(tr("已同步 %{count} 个模型", { count: res.models.length }), "success");
        }
      } catch (e) {
        if (!options?.silent) {
          showToast(tr("同步模型列表失败：%{error}", { error: errorMessage(e) }), "danger");
        }
      } finally {
        catalogSyncing.set(false);
        catalogSyncPromise = null;
      }
    })();
    catalogSyncPromise = task;
    return task;
  }

  function ensureCatalogBootstrap() {
    if (catalogBootstrapDone) return;
    catalogBootstrapDone = true;
    void loadModelCatalog();
    if (!api.modelCatalogSync) return;
    catalogSyncDelayTimer = setTimeout(() => {
      catalogSyncDelayTimer = undefined;
      void syncModelCatalog({ silent: true });
    }, 400);
    (catalogSyncDelayTimer as { unref?: () => void } | undefined)?.unref?.();
    if (catalogPeriodicTimer === undefined) {
      catalogPeriodicTimer = setInterval(() => {
        void syncModelCatalog({ silent: true });
      }, CATALOG_SYNC_INTERVAL_MS);
      (catalogPeriodicTimer as { unref?: () => void } | undefined)?.unref?.();
    }
  }

  async function loadProjectSessions(projectId: string, silent = false, loadingMore = false) {
    if (!projectId) return;
    if (loadingMore) {
      projectSessionsLoadingMore.set({ ...projectSessionsLoadingMore(), [projectId]: true });
    } else if (!silent) {
      projectSessionsLoading.set({ ...projectSessionsLoading(), [projectId]: true });
    }
    try {
      const limit = projectLimitFor(projectId);
      const response = await api.sessions({ projectId, limit });
      const fetchedCount = response.sessions.length;
      const next = reconcileSessions(response.sessions, projectId);
      if (selectedProjectId() === projectId) {
        const active = selectedSession();
        if (active && !next.some((item) => item.id === active.id)) next.unshift(active);
        sessions.set(next);
        sessionTotal.set(response.total);
        sessionStatus.set("ready");
      }
      setProjectSessionsCache(projectId, next);
      setProjectSessionMeta(projectId, fetchedCount, response.total);
      rememberSessions(next);
      if (projectId === chatProjectId() || projects().find((p) => p.id === projectId)?.kind === "chat") {
        chatSessions.set(next.filter((item) => item.projectId === projectId));
        chatSessionTotal.set(response.total);
      }
      if (selectedProjectId() === projectId) {
        renderNewSessionAdopt();
      }
    } catch {
      // 保留已有缓存，不打断侧边栏浏览。
    } finally {
      if (loadingMore && projectSessionsLoadingMore()[projectId]) {
        const nextMore = { ...projectSessionsLoadingMore() };
        delete nextMore[projectId];
        projectSessionsLoadingMore.set(nextMore);
      }
      if (!loadingMore && projectSessionsLoading()[projectId]) {
        const nextLoading = { ...projectSessionsLoading() };
        delete nextLoading[projectId];
        projectSessionsLoading.set(nextLoading);
      }
    }
  }

  async function loadMoreProjectSessions(projectId: string) {
    if (!projectId || projectSessionsLoadingMore()[projectId] || !projectSessionsHasMore(projectId)) return;
    projectSessionLimits.set({
      ...projectSessionLimits(),
      [projectId]: Math.min(MAX_SESSION_LIMIT, projectLimitFor(projectId) + SESSION_LOAD_MORE_STEP),
    });
    await loadProjectSessions(projectId, true, true);
  }

  function collapseProjectSessions(projectId: string) {
    if (!projectId || projectSessionsLoadingMore()[projectId]) return;
    const nextLimits = { ...projectSessionLimits() };
    delete nextLimits[projectId];
    projectSessionLimits.set(nextLimits);
    const current = projectSessions()[projectId] ?? (selectedProjectId() === projectId ? sessions() : []);
    const base = sliceSessionsToRootLimit(current, PROJECT_SESSION_INITIAL_LIMIT);
    const next = base.slice();
    if (selectedProjectId() === projectId) {
      const active = selectedSession();
      if (active && active.projectId === projectId && !next.some((item) => item.id === active.id)) {
        next.unshift(active);
      }
      sessions.set(next);
    }
    setProjectSessionsCache(projectId, next);
    const total = projectSessionTotals()[projectId] ?? current.length;
    setProjectSessionMeta(projectId, base.length, total);
  }

  function toggleProjectExpanded(projectId: string) {
    const open = !!expandedProjectIds()[projectId];
    expandedProjectIds.set({ ...expandedProjectIds(), [projectId]: !open });
    persistSidebarState();
    if (!open) {
      void loadProjectSessions(projectId, !!projectSessions()[projectId]);
    }
  }

  // ---------- shell loading ----------
  async function loadSessionsFor(projectId: string, silent = false) {
    const seq = ++sessionSeq;
    if (!silent) sessionStatus.set("loading");
    void loadArchivedSessions(projectId);
    try {
      const limit = projectLimitFor(projectId);
      const response = await api.sessions({ projectId, limit });
      if (seq !== sessionSeq || selectedProjectId() !== projectId) return;
      // 全局搜索可能进入已加载页之外的旧会话：保留当前会话，避免列表刷新后被丢掉。
      const fetchedCount = response.sessions.length;
      const active = selectedSession();
      const next = reconcileSessions(response.sessions, projectId);
      if (active && !next.some((item) => item.id === active.id)) next.unshift(active);
      sessions.set(next);
      sessionTotal.set(response.total);
      sessionStatus.set("ready");
      setProjectSessionsCache(projectId, next);
      setProjectSessionMeta(projectId, fetchedCount, response.total);
      rememberSessions(next);
      if (projectId === chatProjectId() || projects().find((p) => p.id === projectId)?.kind === "chat") {
        chatSessions.set(next.filter((item) => item.projectId === projectId));
        chatSessionTotal.set(response.total);
      }
      renderNewSessionAdopt();
    } catch (e) {
      if (seq !== sessionSeq || selectedProjectId() !== projectId) return;
      if (!silent) {
        sessions.set([]);
        sessionTotal.set(0);
        sessionStatus.set("error");
        error.set(errorMessage(e));
      }
    }
  }

  async function refreshShell() {
    const seq = ++refreshSeq;
    status.set("loading");
    error.set("");
    try {
      // 首屏可输入前取得后端偏好，避免首条消息抢先按 pi 预热。
      const [appInfo, response] = await Promise.all([api.info(), api.projects(), reloadSettings()]);
      if (seq !== refreshSeq) return;
      info.set(appInfo);
      applyWorkspaceMeta(response);
      void loadPersistedGoals();
      if (!pi()) {
        void api.piStatus().then((value) => {
          if (seq === refreshSeq && !pi()) pi.set(value);
        }).catch(() => undefined);
      }
      const current = selectedProjectId();
      const restoredSelected =
        !sidebarRestored &&
        response.lastSelectedProjectId &&
        response.projects.some((p) => p.id === response.lastSelectedProjectId)
          ? response.lastSelectedProjectId
          : null;
      const next = response.projects.some((p) => p.id === current)
        ? current
        : (restoredSelected ??
          response.projects.find((p) => p.kind !== "chat")?.id ??
          response.projects[0]?.id ??
          null);
      const savedExpanded = !sidebarRestored && Array.isArray(response.expandedProjectIds)
        ? response.expandedProjectIds.filter((id) => response.projects.some((p) => p.id === id))
        : [];
      const firstRestore = !sidebarRestored;
      sidebarRestored = true;
      if (firstRestore && savedExpanded.length > 0) {
        const nextExpanded: Record<string, boolean> = {};
        for (const id of savedExpanded) nextExpanded[id] = true;
        expandedProjectIds.set(nextExpanded);
      }
      if (next !== current) {
        stashTerminal(current);
        resetWatchBaseline();
        selectedProjectId.set(next);
        selectedSessionId.set(null);
        newSessionMode.set(false);
        resetHistory();
        detachEngine();
        resetProjectPanels();
      }
      status.set("ready");
      startWatch();
      if (next) {
        if (!firstRestore || savedExpanded.length === 0) {
          ensureProjectExpanded(next);
        }
        await loadSessionsFor(next);
        if (firstRestore && savedExpanded.length > 0) {
          for (const pid of savedExpanded) {
            if (pid !== next) void loadProjectSessions(pid, true);
          }
        }
        if (drawerOpen()) refreshProjectPanels();
        void pollWatch();
        if (drawerOpen() && drawerTab() === "terminal") void ensureTerminal();
      } else {
        sessions.set([]);
        sessionTotal.set(0);
        sessionStatus.set("ready");
      }
      void loadGlobalAndPinned();
      void loadChatSessions();
      void refreshEditors({ silent: true });
      ensureCatalogBootstrap();
      void initUpdater();
      refreshIndexStatus();
      ensureRuntimePolling();
    } catch (e) {
      if (seq !== refreshSeq) return;
      status.set("error");
      error.set(errorMessage(e));
    }
  }

  // ---------- project panels ----------
  function resetProjectPanels() {
    files.tree.set({});
    files.expanded.set({});
    files.loadingDir.set("");
    files.error.set("");
    files.preview.set(null);
    files.previewPath.set(null);
    files.loadingFile.set(false);
    files.fileError.set("");
    gitLogSeq++;
    git.status.set(null);
    git.loading.set(false);
    git.error.set("");
    for (const tab of editorPaneTabs()) {
      if (tab.kind) closeEditorTab(tab.id);
    }
    git.branches.set(null);
    git.branchPickerOpen.set(false);
    git.branchCreateName.set("");
    git.discardConfirm.set("");
    git.discardAllConfirm.set(false);
    git.collapsedDirs.set({});
    git.commits.set([]);
    git.commitsLoading.set(false);
    git.commitsLoadingMore.set(false);
    git.commitsHasMore.set(false);
    git.commitsError.set("");
    git.hoveredCommitHash.set(null);
    git.selectedCommitHash.set(null);
    git.selectedCommit.set(null);
    git.commitDetailLoading.set(false);
    git.commitDetailError.set("");
  }

  async function loadDir(path: string) {
    const projectId = selectedProjectId();
    if (!projectId) return;
    files.loadingDir.set(path);
    files.error.set("");
    try {
      const res = await api.fileTree(projectId, path);
      if (selectedProjectId() !== projectId) return;
      files.tree.set({ ...files.tree(), [path]: res.entries });
    } catch (e) {
      files.error.set(errorMessage(e));
    } finally {
      if (files.loadingDir() === path) files.loadingDir.set("");
    }
  }

  function refreshFiles() {
    if (!selectedProjectId() || !selectedProjectReady()) return;
    files.tree.set({});
    files.expanded.set({});
    closePreview();
    files.error.set("");
    files.fileError.set("");
    void loadDir("");
  }

  function toggleDir(path: string) {
    const current = files.expanded()[path];
    files.expanded.set({ ...files.expanded(), [path]: !current });
    if (!current && !files.tree()[path]) void loadDir(path);
  }

  async function openFile(path: string) {
    const projectId = selectedProjectId();
    if (!projectId) return;
    files.previewPath.set(path);
    files.preview.set(null);
    files.loadingFile.set(true);
    files.fileError.set("");
    try {
      const res = await api.fileRead(projectId, path);
      if (selectedProjectId() !== projectId || files.previewPath() !== path) return;
      files.preview.set(res);
    } catch (e) {
      if (selectedProjectId() !== projectId || files.previewPath() !== path) return;
      files.preview.set(null);
      files.fileError.set(errorMessage(e));
    } finally {
      if (selectedProjectId() === projectId && files.previewPath() === path) files.loadingFile.set(false);
    }
  }

  function closePreview() {
    files.loadingFile.set(false);
    files.previewPath.set(null);
    files.preview.set(null);
    files.fileError.set("");
  }

  const GIT_LOG_PAGE_SIZE = 30;
  let gitLogSeq = 0;

  function setGitViewMode(mode: GitViewMode) {
    git.viewMode.set(mode);
  }

  function toggleGitTreeDir(dirId: string) {
    const current = git.collapsedDirs();
    git.collapsedDirs.set({ ...current, [dirId]: !current[dirId] });
  }

  async function loadGitLog(reset = true, silent = false) {
    const projectId = selectedProjectId();
    if (!projectId || !selectedProjectReady()) return;
    // 刷新会改变分页基准，旧页迟到时不能拼到新分支，也不能清掉新请求的忙碌状态。
    if (!reset && (git.commitsLoading() || git.commitsLoadingMore() || !git.commitsHasMore())) return;
    const seq = ++gitLogSeq;
    const skip = reset ? 0 : git.commits().length;
    git.commitsLoading.set(reset);
    git.commitsLoadingMore.set(!reset);
    git.commitsError.set("");
    try {
      const res = await api.gitLog(projectId, GIT_LOG_PAGE_SIZE, skip);
      if (selectedProjectId() !== projectId || seq !== gitLogSeq) return;
      if (!res.isRepo) {
        git.commits.set([]);
        git.commitsHasMore.set(false);
        return;
      }
      if (reset) {
        const current = git.commits();
        const keepPages = silent && res.hasMore && current.length > res.commits.length &&
          res.commits.every((commit, i) => current[i].hash === commit.hash);
        if (keepPages) {
          git.commits.set([...res.commits, ...current.slice(res.commits.length)]);
          return;
        }
        git.commits.set(res.commits);
      } else {
        const seen = new Set(git.commits().map((c) => c.hash));
        const merged = [...git.commits(), ...res.commits.filter((c) => !seen.has(c.hash))];
        git.commits.set(merged);
      }
      git.commitsHasMore.set(res.hasMore);
    } catch (e) {
      if (selectedProjectId() !== projectId || seq !== gitLogSeq) return;
      git.commitsError.set(errorMessage(e));
    } finally {
      if (seq === gitLogSeq) {
        git.commitsLoading.set(false);
        git.commitsLoadingMore.set(false);
      }
    }
  }

  async function openGitCommit(hash: string) {
    const projectId = selectedProjectId();
    if (!projectId || !hash.trim()) return;
    git.selectedCommitHash.set(hash);
    git.commitDetailLoading.set(true);
    git.commitDetailError.set("");
    if (git.selectedCommit()?.commit.hash !== hash) {
      git.selectedCommit.set(null);
    }
    try {
      const detail = await api.gitCommitDetail(projectId, hash);
      if (selectedProjectId() !== projectId || git.selectedCommitHash() !== hash) return;
      git.selectedCommit.set(detail);
    } catch (e) {
      if (selectedProjectId() !== projectId || git.selectedCommitHash() !== hash) return;
      git.selectedCommit.set(null);
      git.commitDetailError.set(errorMessage(e));
    } finally {
      if (git.selectedCommitHash() === hash) git.commitDetailLoading.set(false);
    }
  }

  function closeGitCommit() {
    git.selectedCommitHash.set(null);
    git.selectedCommit.set(null);
    git.commitDetailLoading.set(false);
    git.commitDetailError.set("");
  }

  async function refreshBranches() {
    const projectId = selectedProjectId();
    if (!projectId) return;
    try {
      const res = await api.gitBranches(projectId);
      if (selectedProjectId() !== projectId) return;
      git.branches.set(res);
    } catch {
      // 分支列表失败不阻塞 Git 状态展示。
    }
  }

  async function refreshGit(silent = false, refsChanged = true) {
    const projectId = selectedProjectId();
    if (!projectId || !selectedProjectReady() || (!silent && git.loading())) return;
    if (!silent) git.loading.set(true);
    git.error.set("");
    try {
      const res = await api.gitStatus(projectId);
      if (selectedProjectId() !== projectId) return;
      const previous = git.status();
      git.status.set(res);
      if (res.isRepo) {
        // 普通文件保存只刷新工作区，避免每轮指纹变化都重读分支和提交统计。
        if (refsChanged || !previous?.isRepo || previous.branch !== res.branch || !git.branches() || git.commitsError()) {
          void refreshBranches();
          void loadGitLog(true, silent);
        }
      } else {
        gitLogSeq++;
        git.commitsLoading.set(false);
        git.commitsLoadingMore.set(false);
        git.branches.set(null);
        git.commits.set([]);
        git.commitsHasMore.set(false);
        git.selectedCommitHash.set(null);
        git.selectedCommit.set(null);
      }
    } catch (e) {
      if (selectedProjectId() !== projectId) return;
      git.error.set(errorMessage(e));
    } finally {
      if (!silent) git.loading.set(false);
    }
  }

  async function runGitAction(key: string, action: (projectId: string) => Promise<{ status: GitStatus }>): Promise<boolean> {
    const projectId = selectedProjectId();
    if (!projectId || git.actionBusy()) return false;
    git.actionBusy.set(key);
    git.error.set("");
    git.discardConfirm.set("");
    git.discardAllConfirm.set(false);
    try {
      const res = await action(projectId);
      if (selectedProjectId() !== projectId) return false;
      git.status.set(res.status);
      void refreshFiles();
      return true;
    } catch (e) {
      const message = errorMessage(e);
      git.error.set(message);
      showToast(message, "danger");
      return false;
    } finally {
      git.actionBusy.set("");
    }
  }

  async function stageFiles(paths: string[]) {
    if (paths.length === 0) return;
    await runGitAction("stage", (projectId) => api.gitStage(projectId, paths));
  }

  async function unstageFiles(paths: string[]) {
    if (paths.length === 0) return;
    await runGitAction("unstage", (projectId) => api.gitUnstage(projectId, paths));
  }

  async function commitStaged() {
    const message = git.commitMessage().trim();
    if (!message) {
      showToast(tr("请填写提交信息"), "danger");
      return;
    }
    await runGitAction("commit", async (projectId) => {
      const res = await api.gitCommit(projectId, message);
      git.commitMessage.set("");
      showToast(res.summary || tr("已提交"), "success");
      return res;
    });
    void refreshBranches();
    void loadGitLog(true, true);
  }

  async function checkoutBranch(branch: string) {
    const projectId = selectedProjectId();
    if (!projectId || !branch.trim() || git.actionBusy()) return;
    git.actionBusy.set("checkout");
    git.error.set("");
    git.branchPickerOpen.set(false);
    try {
      const res = await api.gitCheckout(projectId, branch);
      if (selectedProjectId() !== projectId) return;
      git.status.set(res.status);
      git.selectedCommitHash.set(null);
      git.selectedCommit.set(null);
      showToast(tr("已切换到分支 %{branch}", { branch }), "success");
      void refreshBranches();
      void loadGitLog(true, true);
      void refreshFiles();
    } catch (e) {
      const message = errorMessage(e);
      git.error.set(message);
      showToast(message, "danger");
      void refreshBranches();
    } finally {
      git.actionBusy.set("");
    }
  }

  async function createBranch(branch: string) {
    const name = branch.trim();
    const projectId = selectedProjectId();
    if (!projectId || !name || git.actionBusy()) return;
    git.actionBusy.set("branchCreate");
    git.error.set("");
    try {
      const res = await api.gitCreateBranch(projectId, name);
      if (selectedProjectId() !== projectId) return;
      git.status.set(res.status);
      git.branchCreateName.set("");
      git.branchPickerOpen.set(false);
      showToast(tr("已创建并切换到分支 %{name}", { name }), "success");
      void refreshBranches();
      void loadGitLog(true, true);
      void refreshFiles();
    } catch (e) {
      const message = errorMessage(e);
      git.error.set(message);
      showToast(message, "danger");
    } finally {
      git.actionBusy.set("");
    }
  }

  async function pushBranch() {
    const projectId = selectedProjectId();
    if (!projectId || git.actionBusy()) return;
    git.actionBusy.set("push");
    git.error.set("");
    try {
      const res = await api.gitPush(projectId);
      if (selectedProjectId() !== projectId) return;
      git.status.set(res.status);
      showToast(res.published ? tr("已推送并关联远程分支 %{branch}", { branch: res.upstream ?? "" }) : tr("已推送到远程分支"), "success");
      void refreshBranches();
    } catch (e) {
      const message = errorMessage(e);
      git.error.set(message);
      showToast(message, "danger");
    } finally {
      git.actionBusy.set("");
    }
  }

  async function pullBranch() {
    const projectId = selectedProjectId();
    if (!projectId || git.actionBusy()) return;
    git.actionBusy.set("pull");
    git.error.set("");
    try {
      const res = await api.gitPull(projectId);
      if (selectedProjectId() !== projectId) return;
      git.status.set(res.status);
      showToast(tr("已拉取远程更新"), "success");
      void refreshBranches();
      void loadGitLog(true, true);
      void refreshFiles();
    } catch (e) {
      const message = errorMessage(e);
      git.error.set(message);
      showToast(message, "danger");
    } finally {
      git.actionBusy.set("");
    }
  }

  async function discardFiles(paths: string[]) {
    if (paths.length === 0) return;
    const ok = await runGitAction("discard", (projectId) => api.gitDiscard(projectId, paths));
    git.discardConfirm.set("");
    if (ok) showToast(tr("已丢弃工作区改动"), "success");
  }

  async function discardAllChanges() {
    const ok = await runGitAction("discardAll", (projectId) => api.gitDiscardAll(projectId));
    git.discardAllConfirm.set(false);
    if (ok) showToast(tr("已丢弃全部工作区改动并重置暂存区"), "success");
  }

  function refreshProjectPanels() {
    if (!selectedProjectId()) return;
    refreshFiles();
    void refreshGit();
  }

  // ---------- 工作区自动刷新 ----------
  const WATCH_INTERVAL_MS = 3000;
  let watchTimer: any = undefined;
  let watchBusy = false;
  let watchKeys = { projectId: "", filesKey: "", gitKey: "", sessionsKey: "" };

  function resetWatchBaseline() {
    watchKeys = { projectId: "", filesKey: "", gitKey: "", sessionsKey: "" };
    watchState.lastCheckedAt.set(0);
    watchState.truncated.set(false);
  }

  function startWatch() {
    if (watchTimer !== undefined) return;
    watchTimer = setInterval(() => {
      void pollWatch();
    }, WATCH_INTERVAL_MS);
  }

  function stopWatch() {
    if (watchTimer !== undefined) {
      clearInterval(watchTimer);
      watchTimer = undefined;
    }
  }

  async function softRefreshFiles(projectId: string): Promise<boolean> {
    // 用户正在手动展开/预览时让路，保留旧指纹下个周期重试。
    if (files.loadingDir() || files.loadingFile()) return false;
    const expandedPaths = Object.entries(files.expanded()).filter(([, open]) => open).map(([path]) => path);
    const nextTree: Record<string, FileEntry[]> = {};
    try {
      const rootRes = await api.fileTree(projectId, "");
      if (selectedProjectId() !== projectId) return true;
      nextTree[""] = rootRes.entries;
      for (const dir of expandedPaths) {
        try {
          const res = await api.fileTree(projectId, dir);
          if (selectedProjectId() !== projectId) return true;
          nextTree[dir] = res.entries;
        } catch {
          if (selectedProjectId() !== projectId) return true;
        }
      }
      if (selectedProjectId() !== projectId) return true;
      const nextExpanded = { ...files.expanded() };
      for (const dir of expandedPaths) {
        if (!(dir in nextTree)) delete nextExpanded[dir];
      }
      files.tree.set(nextTree);
      files.expanded.set(nextExpanded);
      files.error.set("");
      const previewPath = files.previewPath();
      if (previewPath) {
        try {
          const content = await api.fileRead(projectId, previewPath);
          if (selectedProjectId() === projectId && files.previewPath() === previewPath) {
            files.preview.set(content);
            files.fileError.set("");
          }
        } catch (e) {
          if (selectedProjectId() === projectId && files.previewPath() === previewPath) {
            files.preview.set(null);
            files.fileError.set(errorMessage(e));
          }
        }
      }
      return true;
    } catch (e) {
      if (selectedProjectId() === projectId) files.error.set(errorMessage(e));
      return true;
    }
  }

  async function pollWatch() {
    if (watchBusy || !watchState.enabled() || status() !== "ready") return;
    const projectId = selectedProjectId();
    if (!projectId) return;
    watchBusy = true;
    try {
      const sig = await api.projectWatch(projectId);
      if (selectedProjectId() !== projectId || !watchState.enabled()) return;
      watchState.lastCheckedAt.set(Date.now());
      watchState.truncated.set(!!sig.truncated);
      if (watchKeys.projectId !== projectId) {
        watchKeys = { projectId, filesKey: sig.filesKey, gitKey: sig.gitKey, sessionsKey: sig.sessionsKey };
        return;
      }
      const filesChanged = sig.filesKey !== watchKeys.filesKey;
      const gitChanged = sig.gitKey !== watchKeys.gitKey;
      const sessionsChanged = sig.sessionsKey !== watchKeys.sessionsKey;
      if (!filesChanged && !gitChanged && !sessionsChanged) return;
      watchKeys = { projectId, filesKey: sig.filesKey, gitKey: sig.gitKey, sessionsKey: sig.sessionsKey };

      if (filesChanged) {
        const refreshed = await softRefreshFiles(projectId);
        if (!refreshed) watchKeys.filesKey = "";
      }
      if (selectedProjectId() !== projectId) return;

      if (gitChanged || filesChanged) {
        const needGit = gitChanged || (filesChanged && (drawerOpen() || git.status() !== null));
        if (needGit) {
          await refreshGit(true, gitChanged);
        }
      }

      if (sessionsChanged && selectedProjectId() === projectId) {
        await loadSessionsFor(projectId, true);
        void loadGlobalAndPinned();
        void loadChatSessions();
      }
    } catch {
      // 轮询失败静默处理，下个周期重试。
    } finally {
      watchBusy = false;
    }
  }

  // ---------- 内置终端 ----------
  const TERMINAL_POLL_MS = 140;
  let terminalCache: Record<string, { tabs: TerminalTabState[]; activeId: string | null }> = {};
  let terminalTimer: any = undefined;
  let terminalOutputTimer: ReturnType<typeof setTimeout> | undefined;
  const terminalPolls = new Map<string, Promise<void>>();
  let terminalShellsPromise: Promise<void> | null = null;

  function makeTerminalTab(tab: TerminalTabInfo, cursor: number): TerminalTabState {
    return { ...tab, cursor, output: "", outputEnd: 0, stream: { rendered: 0 } };
  }

  // 保留有限的重放窗口；用绝对偏移追踪增量，裁剪历史时不重置正在显示的屏幕。
  function terminalOutput(tab: TerminalTabState, data: string, reset = false) {
    return {
      output: ((reset ? "" : tab.output) + data).slice(-360_000),
      outputEnd: (reset ? 0 : tab.outputEnd) + data.length,
      stream: reset ? { rendered: 0 } : tab.stream,
    };
  }

  function persistTerminal(projectId: string) {
    if (selectedProjectId() !== projectId) return;
    const tabs = terminal.tabs();
    if (tabs.length === 0) delete terminalCache[projectId];
    else terminalCache[projectId] = { tabs, activeId: terminal.activeId() };
  }

  function stashTerminal(projectId: string | null) {
    if (projectId && terminal.tabs().length > 0) {
      terminalCache[projectId] = { tabs: terminal.tabs(), activeId: terminal.activeId() };
    }
    terminal.tabs.set([]);
    terminal.activeId.set(null);
    terminal.error.set("");
    terminal.loading.set(false);
    terminal.shellPickerOpen.set(false);
    stopTerminalPolling();
  }

  function ensureTerminalShells(): Promise<void> {
    if (terminal.shells().length > 0) return Promise.resolve();
    if (terminalShellsPromise) return terminalShellsPromise;
    terminalShellsPromise = api
      .terminalShells()
      .then((res) => {
        terminal.shells.set(res.shells);
        terminal.defaultShell.set(res.default);
      })
      .catch((e) => {
        terminal.error.set(errorMessage(e));
      })
      .finally(() => {
        terminalShellsPromise = null;
      });
    return terminalShellsPromise;
  }

  function updateTerminalTab(projectId: string, id: string, patch: (tab: TerminalTabState) => TerminalTabState) {
    if (selectedProjectId() !== projectId) return;
    const current = terminal.tabs();
    const index = current.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const updated = patch(current[index]);
    if (updated === current[index]) return;
    const next = current.slice();
    next[index] = updated;
    terminal.tabs.set(next);
    persistTerminal(projectId);
  }

  function stopTerminalPolling() {
    clearTimeout(terminalOutputTimer);
    if (terminalTimer !== undefined) {
      clearInterval(terminalTimer);
      terminalTimer = undefined;
    }
  }

  function startTerminalPolling() {
    if (terminalTimer !== undefined) return;
    terminalTimer = setInterval(() => {
      if (selectedProjectId() && terminal.tabs().some((tab) => tab.running)) pollTerminals();
      else stopTerminalPolling();
    }, TERMINAL_POLL_MS);
  }

  function pollTerminals() {
    const projectId = selectedProjectId();
    if (!projectId) return;
    for (const tab of terminal.tabs()) {
      if (tab.running) void pollTerminalOnce(projectId, tab);
    }
    // 两次常规轮询之间仅给正在输出的前台终端补拉一次，不加快后台标签。
    clearTimeout(terminalOutputTimer);
    const visibleTab = () => drawerOpen() && drawerTab() === "terminal" ? activeTerminal() : null;
    const before = visibleTab();
    if (!before?.running) return;
    terminalOutputTimer = setTimeout(() => {
      const tab = visibleTab();
      if (tab?.running && tab.id === before.id && tab.startedAt === before.startedAt && tab.cursor !== before.cursor) {
        void pollTerminalOnce(projectId, tab);
      }
    }, TERMINAL_POLL_MS / 2);
  }

  function pollTerminalOnce(projectId: string, tab: TerminalTabState) {
    const pending = terminalPolls.get(tab.id);
    if (pending) return pending;
    const request = readTerminal(projectId, tab).finally(() => terminalPolls.delete(tab.id));
    terminalPolls.set(tab.id, request);
    return request;
  }

  async function readTerminal(projectId: string, tab: TerminalTabState) {
    const isCurrent = (current: TerminalTabState) =>
      current.startedAt === tab.startedAt && current.cursor === tab.cursor && current.running === tab.running;
    try {
      const res = await api.terminalPoll(tab.id, tab.cursor);
      updateTerminalTab(projectId, tab.id, (current) => {
        if (!isCurrent(current)) return current;
        if (!res.data && !res.dropped && res.cursor === current.cursor &&
            res.running === current.running && res.exitCode === current.exitCode) return current;
        return {
          ...current,
          ...terminalOutput(current, res.data, res.dropped),
          cursor: res.cursor,
          running: res.running,
          exitCode: res.exitCode,
        };
      });
    } catch (e) {
      updateTerminalTab(projectId, tab.id, (current) => isCurrent(current) ? {
        ...current,
        running: false,
        ...terminalOutput(current, `\r\n${tr("[连接终端失败] %{error}", { error: errorMessage(e) })}\r\n`),
      } : current);
    }
  }

  async function ensureTerminal() {
    const projectId = selectedProjectId();
    if (!projectId) {
      terminal.error.set(tr("请先选择一个项目"));
      return;
    }
    if (terminal.loading()) return;
    const cached = terminalCache[projectId];
    if (cached && cached.tabs.length > 0) {
      const active = cached.activeId && cached.tabs.some((tab) => tab.id === cached.activeId) ? cached.activeId : cached.tabs[0].id;
      terminal.tabs.set(cached.tabs);
      terminal.activeId.set(active);
      terminal.error.set("");
      persistTerminal(projectId);
      startTerminalPolling();
      pollTerminals();
      return;
    }
    terminal.loading.set(true);
    terminal.error.set("");
    try {
      await ensureTerminalShells();
      const project = selectedProject();
      if (!project) throw new Error(tr("未找到当前项目"));
      if (project.kind === "chat" || !project.path.trim()) throw new Error(tr("当前项目没有本地工作目录，无法打开终端"));
      const res = await api.terminalList(projectId);
      if (selectedProjectId() !== projectId) return;
      let tabs = res.tabs.map((tab) => makeTerminalTab(tab, 0));
      let activeId = tabs[0]?.id ?? null;
      if (tabs.length === 0) {
        const created = await api.terminalCreate(projectId);
        if (selectedProjectId() !== projectId) {
          void api.terminalClose(created.tab.id).catch(() => undefined);
          return;
        }
        tabs = [makeTerminalTab(created.tab, created.cursor)];
        activeId = tabs[0].id;
      }
      terminal.tabs.set(tabs);
      terminal.activeId.set(activeId);
      persistTerminal(projectId);
      startTerminalPolling();
      pollTerminals();
    } catch (e) {
      if (selectedProjectId() === projectId) {
        terminal.error.set(errorMessage(e));
        terminal.tabs.set([]);
        terminal.activeId.set(null);
      }
    } finally {
      terminal.loading.set(false);
    }
  }

  async function newTerminal(shell?: string) {
    const projectId = selectedProjectId();
    if (!projectId || terminal.loading()) return;
    terminal.loading.set(true);
    terminal.error.set("");
    terminal.shellPickerOpen.set(false);
    try {
      await ensureTerminalShells();
      const res = await api.terminalCreate(projectId, shell);
      if (selectedProjectId() !== projectId) {
        void api.terminalClose(res.tab.id).catch(() => undefined);
        return;
      }
      const tab = makeTerminalTab(res.tab, res.cursor);
      const next = [...terminal.tabs(), tab];
      terminal.tabs.set(next);
      terminal.activeId.set(tab.id);
      persistTerminal(projectId);
      startTerminalPolling();
    } catch (e) {
      if (selectedProjectId() === projectId) {
        terminal.error.set(errorMessage(e));
        showToast(errorMessage(e), "danger");
      }
    } finally {
      terminal.loading.set(false);
    }
  }

  function selectTerminal(id: string) {
    if (!terminal.tabs().some((tab) => tab.id === id)) return;
    terminal.activeId.set(id);
    terminal.shellPickerOpen.set(false);
    const projectId = selectedProjectId();
    if (projectId) persistTerminal(projectId);
  }

  // 原生调用可并行完成；同一 PTY 必须按键入顺序写入，回显完全交给程序。
  const terminalWrites = new Map<string, Promise<void>>();
  function queueTerminal(tab: TerminalTabState, write: () => Promise<unknown>) {
    const request = (terminalWrites.get(tab.id) ?? Promise.resolve()).then(async () => {
      const current = terminal.tabs().find((item) => item.id === tab.id);
      if (!current?.running || current.startedAt !== tab.startedAt) return;
      try {
        await write();
      } catch (e) {
        if (activeTerminal()?.id === tab.id) terminal.error.set(errorMessage(e));
      }
    }).finally(() => {
      if (terminalWrites.get(tab.id) === request) terminalWrites.delete(tab.id);
    });
    terminalWrites.set(tab.id, request);
    return request;
  }

  function sendTerminal(tab: TerminalTabState, data: string) {
    return queueTerminal(tab, async () => {
      await api.terminalInput(tab.id, data);
      const current = activeTerminal();
      if (current?.id === tab.id && current.startedAt === tab.startedAt && current.running) {
        void pollTerminalOnce(tab.projectId, current);
      }
    });
  }

  function resizeTerminal(tab: TerminalTabState, cols: number, rows: number) {
    return queueTerminal(tab, () => api.terminalResize(tab.id, cols, rows));
  }

  async function stopTerminal(id?: string) {
    const projectId = selectedProjectId();
    const tab = id ? terminal.tabs().find((item) => item.id === id) : activeTerminal();
    if (!projectId || !tab || !tab.running) return;
    terminal.error.set("");
    try {
      const res = await api.terminalStop(tab.id);
      if (selectedProjectId() !== projectId) return;
      updateTerminalTab(projectId, tab.id, (current) => ({
        ...current,
        ...res.tab,
        output: current.output,
        cursor: current.cursor,
      }));
      // 停止后再从最新游标补拉，避免和定时轮询重复追加同一段输出。
      await terminalPolls.get(tab.id);
      const stopped = terminal.tabs().find((item) => item.id === tab.id);
      if (selectedProjectId() !== projectId || !stopped || stopped.startedAt !== tab.startedAt || stopped.running) return;
      await pollTerminalOnce(projectId, stopped);
      showToast(tr("已停止终端"));
    } catch (e) {
      if (selectedProjectId() === projectId) {
        terminal.error.set(errorMessage(e));
        showToast(errorMessage(e), "danger");
      }
    }
  }

  async function restartTerminal(id?: string) {
    const projectId = selectedProjectId();
    const tab = id ? terminal.tabs().find((item) => item.id === id) : activeTerminal();
    if (!projectId || !tab) return;
    terminal.error.set("");
    try {
      const res = await api.terminalRestart(tab.id);
      if (selectedProjectId() !== projectId) return;
      updateTerminalTab(projectId, tab.id, () => makeTerminalTab(res.tab, res.cursor));
      startTerminalPolling();
      showToast(tr("已重启终端"), "success");
    } catch (e) {
      if (selectedProjectId() === projectId) {
        terminal.error.set(errorMessage(e));
        showToast(errorMessage(e), "danger");
      }
    }
  }

  async function closeTerminal(id: string) {
    const projectId = selectedProjectId();
    if (!projectId) return;
    const current = terminal.tabs();
    const index = current.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const next = current.filter((tab) => tab.id !== id);
    let active = terminal.activeId();
    if (active === id) active = next[Math.min(index, next.length - 1)]?.id ?? null;
    terminal.tabs.set(next);
    terminal.activeId.set(active);
    terminal.error.set("");
    persistTerminal(projectId);
    if (next.every((tab) => !tab.running)) stopTerminalPolling();
    try {
      await api.terminalClose(id);
    } catch (e) {
      if (selectedProjectId() === projectId) terminal.error.set(errorMessage(e));
    }
  }

  function clearTerminal(id?: string) {
    const projectId = selectedProjectId();
    const tab = id ? terminal.tabs().find((item) => item.id === id) : activeTerminal();
    if (!projectId || !tab) return;
    updateTerminalTab(projectId, tab.id, (current) => ({
      ...current,
      ...terminalOutput(current, "", true),
    }));
  }

  function toggleTerminalShellPicker() {
    const next = !terminal.shellPickerOpen();
    terminal.shellPickerOpen.set(next);
    if (next) void ensureTerminalShells();
  }

  const terminalTabs = computed(() => terminal.tabs());
  const activeTerminal = computed(() => terminal.tabs().find((tab) => tab.id === terminal.activeId()) ?? null);

  // ---------- engine ----------
  function setRetryState(next: ChatRetryState | null) {
    if (!next) {
      if (chat.retry() !== null) chat.retry.set(null);
      return;
    }
    const prev = chat.retry();
    const attempt = Number(next.attempt ?? 0);
    const maxAttempts = Number(next.maxAttempts ?? 0);
    const delayMs = Number(next.delayMs ?? 0);
    const rawErrorMessage = String(next.errorMessage ?? "").trim();
    const errorMessage = rawErrorMessage || (prev ? prev.errorMessage : "");
    const sameAttempt =
      prev !== null &&
      prev.attempt === attempt &&
      prev.maxAttempts === maxAttempts &&
      prev.delayMs === delayMs &&
      prev.errorMessage === errorMessage;
    const startedAt =
      typeof next.startedAt === "number" && next.startedAt > 0
        ? next.startedAt
        : sameAttempt && prev.startedAt
          ? prev.startedAt
          : Date.now();
    const inFlight = Boolean(next.inFlight);
    if (sameAttempt && prev.startedAt === startedAt && Boolean(prev.inFlight) === inFlight) {
      return;
    }
    chat.retry.set({
      attempt,
      maxAttempts,
      delayMs,
      errorMessage,
      startedAt,
      inFlight,
    });
  }

  function markRetryInFlight() {
    const current = chat.retry();
    if (current && !current.inFlight) {
      chat.retry.set({ ...current, inFlight: true });
    }
  }

  // 旧轮询可能在回答成功后返回，不能重新展示已答的卡片。
  let answeredId = "";
  function applyChatState(state: ChatState, revision = modeRevision, selectionAtStart = selectionRevision) {
    if (state.supportsImages !== undefined) chat.supportsImages.set(state.supportsImages);
    if (revision === modeRevision) {
      chat.planning.set(!!state.planning);
      const key = goalOwnerKey();
      if (state.planning && key) pauseGoalWithReason(key, "已进入只读计划模式");
    }
    runtimeCompacting.set(!!state.compacting);
    const dialog = state.streaming && state.dialog?.id !== answeredId ? state.dialog ?? null : null;
    if (chat.dialog()?.id !== dialog?.id) chat.dialog.set(dialog);
    if (state.todos != null) todos.set(state.todos);
    if (state.status) chat.status.set(state.status);
    chat.streaming.set(!!state.streaming);
    chat.error.set(state.error ?? "");
    const currentSelection = selectionAtStart === selectionRevision;
    if (currentSelection && state.model) {
      if (!needsModelConfirmation) runtimeModel = state.model;
      if (!modelChoice || sameModel(state.model, modelChoice)) chat.model.set(state.model);
    } else if (usesAcp() && state.model === null && !modelChoice) {
      runtimeModel = null;
      chat.model.set(null);
    }
    if (currentSelection && !pendingThinkingSelection) {
      if (state.thinkingLevel) chat.thinkingLevel.set(state.thinkingLevel);
      else if (usesAcp() && state.thinkingLevel !== undefined) chat.thinkingLevel.set("");
    }
    if (Array.isArray(state.configOptions)) {
      chat.configOptions.set(
        pendingConfigOptions.size === 0
          ? state.configOptions
          : state.configOptions.map((opt) =>
              pendingConfigOptions.has(opt.id) ? { ...opt, currentValue: pendingConfigOptions.get(opt.id)! } : opt,
            ),
      );
    }
    if (state.sessionFile !== undefined && state.sessionFile !== null) chat.sessionFile.set(state.sessionFile);
    if (state.sessionId !== undefined && state.sessionId !== null) chat.sessionId.set(state.sessionId);
    if (state.retry !== undefined) {
      setRetryState(state.retry);
    } else if (!state.streaming && state.status !== "streaming") {
      setRetryState(null);
    }
    if (state.stats) {
      chat.stats.set(state.stats);
    }
  }

  function normalizePathKey(path: string) {
    return path.replace(/\//g, "\\").toLowerCase();
  }

  /** 找到会话当前存活的后台 pi 运行时（按文件路径、会话 ID 或当前激活运行时匹配）。 */
  function runtimeForSession(sessionId: string): ChatRuntime | null {
    const session =
      sessions().find((s) => s.id === sessionId) ??
      knownSessions()[sessionId] ??
      archivedSessions().find((s) => s.id === sessionId);
    if (!session) return null;
    const list = runtimes();
    const file = session.filePath ? normalizePathKey(session.filePath) : "";
    if (file) {
      const byFile = list.find((rt) => rt.sessionFile && normalizePathKey(rt.sessionFile) === file);
      if (byFile) return byFile;
    }
    const byId = list.find((rt) => rt.sessionId === session.id);
    if (byId) return byId;
    const activeRid = chat.runtimeId();
    if (activeRid !== null && selectedSessionId() === sessionId && view() === "session") {
      return list.find((rt) => rt.runtimeId === activeRid) ?? null;
    }
    return null;
  }

  function scheduleRuntimePolling() {
    if (runtimePollTimer !== undefined) return;
    runtimePollTimer = setTimeout(() => {
      runtimePollTimer = undefined;
      void refreshRuntimes();
    }, 700);
    // Node/测试环境里避免定时器阻止进程退出；桌面 WebView 中无 unref 时按普通定时器运行。
    (runtimePollTimer as { unref?: () => void } | undefined)?.unref?.();
  }

  function markSessionCompleted(sessionId: string | null | undefined) {
    if (!sessionId) return;
    if (failedSessionIds()[sessionId]) {
      const nextFailed = { ...failedSessionIds() };
      delete nextFailed[sessionId];
      failedSessionIds.set(nextFailed);
    }
    if (!completedSessionIds()[sessionId]) {
      completedSessionIds.set({ ...completedSessionIds(), [sessionId]: true });
    }
  }

  function markSessionFailed(sessionId: string | null | undefined) {
    if (!sessionId) return;
    if (completedSessionIds()[sessionId]) {
      const nextCompleted = { ...completedSessionIds() };
      delete nextCompleted[sessionId];
      completedSessionIds.set(nextCompleted);
    }
    if (!failedSessionIds()[sessionId]) {
      failedSessionIds.set({ ...failedSessionIds(), [sessionId]: true });
    }
  }

  function clearSessionStatus(sessionId: string | null | undefined) {
    if (!sessionId) return;
    if (completedSessionIds()[sessionId]) {
      const nextCompleted = { ...completedSessionIds() };
      delete nextCompleted[sessionId];
      completedSessionIds.set(nextCompleted);
    }
    if (failedSessionIds()[sessionId]) {
      const nextFailed = { ...failedSessionIds() };
      delete nextFailed[sessionId];
      failedSessionIds.set(nextFailed);
    }
  }

  function resolveRuntimeSessionId(rt: ChatRuntime): string | null {
    if (rt.sessionId) {
      if (sessionById(rt.sessionId)) return rt.sessionId;
    }
    if (rt.sessionFile) {
      const key = normalizePathKey(rt.sessionFile);
      const found =
        sessions().find((s) => s.filePath && normalizePathKey(s.filePath) === key) ??
        Object.values(knownSessions()).find((s) => s.filePath && normalizePathKey(s.filePath) === key);
      if (found) return found.id;
    }
    return rt.sessionId || null;
  }

  function acpRuntimeForSession(sessionId: string): ChatRuntime | null {
    return acpRuntimes().find((rt) => rt.sessionId === sessionId && rt.alive !== false) ?? null;
  }

  function acpRuntimeRunning(sessionId: string): boolean {
    const acp = acpRuntimeForSession(sessionId);
    if (acp && (acp.streaming || acp.status === "starting" || acp.status === "streaming")) return true;
    return acpTurn?.sessionId === sessionId && !acp;
  }

  /** 统一会话状态点语义：未启动无状态，运行/启动中黄色，完成/就绪蓝色，启动失败红色。 */
  function sessionIndicator(sessionId: string): SessionIndicatorState {
    if (sessionSends().has(sessionId)) return "running";
    if (acpRuntimeRunning(sessionId)) return "running";
    const rt = runtimeForSession(sessionId);
    const isSelected = selectedSessionId() === sessionId && view() === "session";
    if (isSelected && busy()) {
      return "running";
    }
    if (rt && (rt.streaming || rt.status === "starting")) {
      return "running";
    }
    if (isSelected && (chat.status() === "error" || !!chat.error())) {
      return "failed";
    }
    if (rt && (rt.status === "error" || !!rt.error)) {
      return "failed";
    }
    const acp = acpRuntimeForSession(sessionId);
    if (acp && (acp.status === "error" || !!acp.error)) {
      return "failed";
    }
    if (failedSessionIds()[sessionId]) {
      return "failed";
    }
    if (completedSessionIds()[sessionId]) {
      return "completed";
    }
    if (rt && rt.alive !== false && rt.status === "ready") {
      return "completed";
    }
    if (isSelected && chat.engineId() !== null && chat.status() === "ready") {
      return "completed";
    }
    if (connectedAcpSessions().has(sessionId)) {
      return "completed";
    }
    return "none";
  }

  function activeViewIndicator(): SessionIndicatorState {
    if (view() === "session") {
      const sid = selectedSessionId();
      return sid ? sessionIndicator(sid) : "none";
    }
    if (view() === "new") {
      if (busy()) return "running";
      if (chat.status() === "error" || !!chat.error()) return "failed";
      if (newSessionCompleted() || (chat.engineId() !== null && chat.status() === "ready")) return "completed";
      return "none";
    }
    return "none";
  }

  async function refreshRuntimes() {
    if (runtimesBusy) return;
    runtimesBusy = true;
    try {
      const res = await api.chatRuntimes();
      const list = Array.isArray(res.runtimes) ? res.runtimes : [];
      runtimes.set(list);
      const acpList = Array.isArray(res.acpRuntimes) ? res.acpRuntimes : [];
      acpRuntimes.set(acpList);
      if (acpList.length > 0) {
        const next = new Map(connectedAcpSessions());
        for (const rt of acpList) {
          if (!rt.sessionId) continue;
          if (rt.alive === false) next.delete(rt.sessionId);
          else next.set(rt.sessionId, rt.runtimeId);
        }
        connectedAcpSessions.set(next);
      }
      notifications.sync([...list, ...acpList], rt => {
        const sessionId = resolveRuntimeSessionId(rt);
        const name = (sessionId && sessionById(sessionId)?.title) || projects().find(p => p.id === rt.projectId)?.name || tr("新会话");
        const goal = sessionId ? goalForSession(sessionId) : goals()[`draft:${rt.projectId}`];
        return { sessionId, name, skip: rt.attention?.kind === "completed" && goal?.status === "active" };
      });
      if (acpList.some((rt) => rt.streaming)) scheduleRuntimePolling();
      const seen = new Set<number>();
      for (const rt of list) {
        seen.add(rt.runtimeId);
        const wasStreaming = prevRuntimeStreaming.get(rt.runtimeId) ?? false;
        prevRuntimeStreaming.set(rt.runtimeId, !!rt.streaming);
        const sid = resolveRuntimeSessionId(rt);
        if (!sid) continue;
        if (rt.status === "error" || !!rt.error) {
          if (wasStreaming && selectedSessionId() !== sid) pauseGoalWithReason(`session:${sid}`, rt.error || "后台会话运行失败");
          markSessionFailed(sid);
        } else if (!rt.streaming && (wasStreaming || (rt.alive !== false && rt.status === "ready"))) {
          markSessionCompleted(sid);
          if (wasStreaming && rt.status === "ready" && rt.sessionFile) void recoverBackgroundGoal(sid, rt.sessionFile);
        }
      }
      // 切回时历史可能先于运行时列表到达。只接回当前正在生成的 pi 会话，不启动闲置标签。
      const active = selectedSession();
      if (active?.filePath && active.backend === "pi" && selectedProjectReady() &&
          historyStatus() === "ready" && chat.status() === "idle" && !busy() && chat.engineId() === null) {
        const rt = runtimeForSession(active.id);
        if (rt?.streaming && rt.alive !== false) {
          void attachEngine(active.projectId, active.filePath, null, selectedHistoryLoadedAt);
        }
      }
      for (const id of [...prevRuntimeStreaming.keys()]) {
        if (!seen.has(id)) prevRuntimeStreaming.delete(id);
      }
    } catch {
      // 后端暂不可用时保留上一次运行时快照。
    } finally {
      runtimesBusy = false;
    }
    if (runtimes().length > 0 || acpRuntimes().length > 0 || chat.engineId() !== null) scheduleRuntimePolling();
  }

  function ensureRuntimePolling() {
    void refreshRuntimes();
  }

  function detachEngine(nextIsAcp = usesAcp()) {
    if (goalContinueKey) pauseGoalWithReason(goalContinueKey, "已切换会话，返回后可继续目标");
    pendingGoalSettlement = false;
    clearGoalContinueTimer();
    clearInterrupt();
    steeringWindow = "waiting";
    queuePaused.set(true);
    turnBlocked = false;
    goalTurnError = "";
    cancelPreparingSend = null;
    openSeq++;
    resetComputer();
    draftName.set("");
    if (openPromise && !engineOpening?.committed) {
      const previous = openPromise;
      switchingFrom = previous;
      void previous.then(() => {
        if (switchingFrom === previous) switchingFrom = null;
      });
    }
    openPromise = null;
    engineOpening = null;
    openKey = "";
    attachedKey = "";
    attachedProject = "";
    warmupAttemptedKey = "";
    selectedHistoryLoadedAt = undefined;
    modelChoice = null;
    ambiguousHistory = false;
    needsModelConfirmation = false;
    runtimeModel = null;
    selectionChange = null;
    pendingThinkingSelection = null;
    pendingConfigOptions.clear();
    acpPreviewTool = "";
    reattachedStreaming = false;
    reattachedLive = false;
    newSessionCompleted.set(false);
    answeredId = "";
    chat.dialog.set(null);
    chat.answering.set(false);
    chat.planning.set(false);
    switchingMode.set(false);
    chat.engineId.set(null);
    chat.runtimeId.set(null);
    chat.cursor.set(0);
    chat.status.set("idle");
    chat.streaming.set(false);
    chat.preparing.set(false);
    manualCompacting.set(false);
    runtimeCompacting.set(false);
    chat.sending.set(false);
    chat.stopping.set(false);
    chat.error.set("");
    chat.retry.set(null);
    chat.sessionFile.set(null);
    chat.sessionId.set(null);
    chat.configOptions.set([]);
    chat.supportsImages.set(undefined);
    if (nextIsAcp) {
      chat.model.set(null);
      chat.models.set([]);
      chat.thinkingLevel.set("");
    } else {
      chat.model.set(catalogDefaultModel());
      chat.models.set(catalogModels());
      previewThinking(chat.model());
    }
    chat.commands.set([]);
    pendingPermissions.length = 0;
    chat.permission.set(null);
    chat.permissionSending.set(false);
    chat.lastSend.set(null);
    chat.stats.set(null);
    pendingSend = null;
    pendingToolNames.clear();
    clearNewSessionAdoptTimer();
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    // 仅解除前端挂载，不再关闭后端运行时：后台会话继续生成，切回时复用。
  }

  function bindEngine(res: ChatOpenResponse, useAcp: boolean) {
    chat.engineId.set(res.engineId);
    chat.runtimeId.set(useAcp ? null : (res.runtimeId ?? res.engineId ?? null));
    const resume = useAcp ? acpTurn : null;
    if (resume && !Array.isArray(res.liveMessages) && res.reused && res.engineId === resume.engineId && res.state.sessionId === resume.sessionId) {
      timeline.set(resume.messages);
      chat.cursor.set(resume.cursor);
    } else {
      if (useAcp) acpTurn = null;
      chat.cursor.set(res.cursor);
    }
    if (useAcp) {
      const toolId = view() === "session" ? selectedSession()?.acpToolId : draftToolId();
      if (toolId) acpPreviews.set(toolId, { models: res.models, configOptions: res.state.configOptions ?? [] });
      // ACP 严格使用自身工具返回的模型与预设目录，不回退也不污染 pi 模型目录。
      chat.models.set(res.models);
    } else if (res.models.length > 0) {
      chat.models.set(res.models);
      if (catalogModels().length === 0) catalogModels.set(res.models);
    } else if (catalogModels().length > 0 && chat.models().length === 0) {
      chat.models.set(catalogModels());
    }
    chat.commands.set(res.commands ?? []);
    applyChatState(res.state);
    if (useAcp) {
      if (res.state.sessionId) connectedAcpSessions.set(new Map(connectedAcpSessions()).set(res.state.sessionId, res.engineId));
      for (const event of res.events) applyEvent(event);
    }
  }

  function attachEngine(
    projectId: string,
    sessionFile: string | null,
    acpSession: Session | null = null,
    historyLoadedAt?: number,
    reuseOnly = false,
  ): Promise<boolean> {
    const acpToolId = acpSession ? acpSession.acpToolId : sessionFile ? undefined : draftToolId();
    const useAcp = !!acpSession || !!acpToolId;
    const key = acpSession
      ? `acp|${acpSession.id}`
      : useAcp
        ? `acp-new|${projectId}|${acpToolId}`
        : `${projectId}|${(sessionFile ?? "").toLowerCase()}`;
    if (openPromise && openKey === key) return openPromise;
    if (attachedKey === key && (chat.status() === "ready" || chat.status() === "streaming")) {
      return Promise.resolve(true);
    }
    const seq = ++openSeq;
    resetComputer();
    const job: EngineOpening = {};
    engineOpening = job;
    selectionChange = null;
    needsModelConfirmation = false;
    runtimeModel = null;
    const targetSessionId = acpSession?.id ?? (view() === "session" ? selectedSessionId() : null);
    if (targetSessionId) keepSessionTab(targetSessionId);
    if (targetSessionId && failedSessionIds()[targetSessionId]) {
      clearSessionStatus(targetSessionId);
    }
    chat.preparing.set(true);
    chat.error.set("");
    chat.stopping.set(false);
    const promise = (async () => {
      try {
        // Rust 的当前聊天后端是窗口级状态。先等被替换的预热结束，避免旧 open 反过来抢走新请求。
        const previous = switchingFrom;
        if (previous) {
          await previous;
          if (seq !== openSeq && !job.committed) return false;
        }
        const res = await api.chatOpen(projectId, useAcp ? undefined : sessionFile ?? undefined, useAcp
          ? {
              backend: "acp",
              ...(acpSession ? { sessionId: acpSession.id } : {}),
              ...(acpToolId ? { acpToolId } : {}),
              ...(reuseOnly ? { reuseOnly: true } : {}),
            }
          : {
              backend: "pi",
              ...(modelChoice?.provider ? { provider: modelChoice.provider } : {}),
              ...(historyLoadedAt !== undefined ? { historyLoadedAt } : {}),
            });
        job.result = res;
        if (seq !== openSeq) {
          if (!job.committed && switchingFrom && !sessionFile && !useAcp && !res.reused && res.runtimeId !== undefined) {
            releaseIdleTabRuntimes([{ runtimeId: res.runtimeId, onlyIfIdle: true }]);
          }
          return false;
        }
        bindEngine(res, useAcp);
        const changing = syncSelection();
        const modelReady = !changing || await changing;
        if (seq !== openSeq) return false;
        if (modelReady && targetSessionId) draftSelections.delete(drafts.key());
        ensurePolling();
        attachedKey = key;
        attachedProject = projectId;
        reattachedStreaming = false;
        reattachedLive = false;
        if (targetSessionId && !res.state.streaming && res.state.status === "ready") {
          markSessionCompleted(targetSessionId);
        }
        if (res.reused) {
          if (res.state.streaming) {
            if (Array.isArray(res.liveMessages)) {
              // 后端提供了本轮实时快照：直接拼接到时间线尾部，继续实时渲染后续增量。
              if (res.liveMessages.length > 0) {
                timeline.set(mergeLiveTurnMessages(timeline(), res.liveMessages));
              }
              reattachedLive = true;
            } else {
              // 兼容未提供 liveMessages 的旧实现/测试桩：等结算后补齐完整历史。
              reattachedStreaming = true;
              pushNotice(tr("该会话仍在后台运行，完成后会自动刷新完整内容。"), "info");
            }
          } else if (res.staleHistory && !chat.sending()) {
            // 历史读取后后台恰好结束：补一次刷新，拿到最终输出。
            const reload = reloadSelectedHistory();
            if (currentGoal()?.status === "active") {
              await reload;
              if (seq !== openSeq) return false;
            }
          }
        }
        void refreshRuntimes();
        return modelReady;
      } catch (e) {
        job.error = errorMessage(e);
        if (seq === openSeq) {
          if (reuseOnly && useAcp) {
            if (acpSession) {
              const next = new Map(connectedAcpSessions());
              next.delete(acpSession.id);
              connectedAcpSessions.set(next);
              if (acpTurn?.sessionId === acpSession.id) acpTurn = null;
            }
            chat.status.set("idle");
            return false;
          }
          const message = job.error;
          chat.error.set(message);
          chat.status.set("error");
          chat.preparing.set(false);
          if (targetSessionId) markSessionFailed(targetSessionId);
          showToast(tr("无法启动 %{engine}：%{error}", { engine: useAcp ? tr("ACP 工具") : "pi", error: message }), "danger", { projectId, sessionId: targetSessionId });
        }
        return false;
      } finally {
        if (engineOpening === job) {
          openPromise = null;
          engineOpening = null;
          openKey = "";
        }
        if (seq === openSeq && chat.preparing()) chat.preparing.set(false);
      }
    })();
    openPromise = promise;
    openKey = key;
    return promise;
  }

  // ---------- timeline mutation ----------
  function pushNotice(text: string, tone = "muted") {
    if (!text.trim()) return;
    noticeSeq += 1;
    const item: UiMessage = {
      id: `notice-${Date.now()}-${noticeSeq}`,
      kind: "notice",
      text,
      tone,
      timestamp: Date.now(),
    };
    timeline.set([...timeline(), item]);
  }

  function lastStreamingAssistantIndex(list: UiMessage[]): number {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].kind === "user") break;
      if (list[i].kind === "assistant" && list[i].streaming) return i;
    }
    return -1;
  }

  function appendDelta(kind: "text" | "thinking", delta: string) {
    if (!delta) return;
    const list = timeline();
    const copy = list.slice();
    const index = lastStreamingAssistantIndex(copy);
    if (index < 0) {
      copy.push({
        id: nextAssistantId(), kind: "assistant", blocks: [{ type: kind, text: delta }],
        streaming: true, timestamp: Date.now(),
      });
      timeline.set(copy);
      return;
    }
    const message = copy[index];
    const blocks = (message.blocks ?? []).slice();
    const last = blocks[blocks.length - 1];
    if (kind === "text") {
      if (last && last.type === "text") {
        blocks[blocks.length - 1] = { type: "text", text: last.text + delta };
      } else {
        blocks.push({ type: "text", text: delta });
      }
    } else {
      if (last && last.type === "thinking") {
        blocks[blocks.length - 1] = { type: "thinking", text: last.text + delta };
      } else {
        blocks.push({ type: "thinking", text: delta });
      }
    }
    copy[index] = { ...message, blocks };
    timeline.set(copy);
  }

  function upsertTool(toolId: string, patch: Partial<ToolBlock>, fallbackName = "tool") {
    if (!toolId) return;
    const list = timeline();
    // 同一轮里执行事件可能晚于 assistant_end，但不能改写上一轮的同 ID 调用。
    let index = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const message = list[i];
      if (message.kind === "user") break;
      if (message.kind !== "assistant") continue;
      if (index < 0) index = i;
      const blocks = message.blocks ?? [];
      const blockIndex = blocks.findIndex((b) => b.type === "tool" && b.id === toolId);
      if (blockIndex < 0) continue;
      const existing = blocks[blockIndex] as ToolBlock;
      const updated = blocks.slice();
      updated[blockIndex] = { ...existing, ...patch };
      const copy = list.slice();
      copy[i] = { ...message, blocks: updated };
      timeline.set(copy);
      return;
    }
    const block: ToolBlock = {
      type: "tool",
      id: toolId,
      name: fallbackName,
      summary: fallbackName,
      done: false,
      isError: false,
      result: "",
      ...patch,
    };
    const copy = list.slice();
    if (index < 0) {
      copy.push({
        id: nextAssistantId(),
        kind: "assistant",
        blocks: [block],
        streaming: true,
        timestamp: Date.now(),
      });
    } else {
      const message = copy[index];
      copy[index] = { ...message, blocks: [...(message.blocks ?? []), block] };
    }
    timeline.set(copy);
  }

  function ensureAssistantPlaceholder(id: string) {
    const list = timeline();
    if (id ? list.some((m) => m.id === id) : lastStreamingAssistantIndex(list) >= 0) return;
    timeline.set([...list, {
      id: id || nextAssistantId(), kind: "assistant", blocks: [], streaming: true, timestamp: Date.now(),
    }]);
  }

  function applyEvent(ev: ChatEvent) {
    // 有实际输出也说明本轮已被接收，不能因稍后 RPC 报错而重复恢复原文。
    if (pendingSend && ["assistant_start", "text_delta", "thinking_delta", "tool_start", "permission_request"].includes(ev.kind)) {
      pendingSend.confirmed = true;
    }
    switch (ev.kind) {
      case "agent_start": {
        chat.streaming.set(true);
        chat.sending.set(false);
        chat.stopping.set(false);
        chat.error.set("");
        markRetryInFlight();
        break;
      }
      case "user_message": {
        const text = String(ev.text ?? "");
        const evImageCount = typeof ev.imageCount === "number" && ev.imageCount > 0 ? ev.imageCount : undefined;
        const list = timeline();
        const last = list[list.length - 1];
        const pending = pendingSend;
        const index = pending ? list.findIndex((m) => m.id === pending.localId) : -1;
        // pi 在正文后逐行追加图片占位符，不能仅凭数量确认另一条图文消息；兼容部分后端不追加占位符。
        const expected = pending && [pending.original.trim(), ...pending.images.map(() => "[图片]")].join("\n").trim();
        const stripImageMarkers = (raw: string) =>
          raw
            .split(/\r?\n/)
            .filter((line) => line.trim() !== "[图片]")
            .join("\n")
            .trim();
        const textMatched =
          !!pending &&
          (expected === text.trim() ||
            (pending.images.length > 0 && stripImageMarkers(text) === pending.original.trim()));
        if (pending && index >= 0 && textMatched && pending.images.length === (ev.imageCount ?? 0)) {
          const copy = list.slice();
          const nextId = String(ev.id || copy[index].id);
          copy[index] = {
            ...copy[index],
            id: nextId,
            renderKey: copy[index].renderKey ?? copy[index].id,
            imageCount: evImageCount ?? copy[index].imageCount,
          };
          timeline.set(copy);
          pending.confirmed = true;
          pendingSend = null;
        } else if (!last || last.kind !== "user" || last.text !== text) {
          const cleanText = evImageCount ? stripImageMarkers(text) : text;
          timeline.set([
            ...list,
            {
              id: String(ev.id || `user-${Date.now()}`),
              kind: "user",
              text: cleanText,
              ...(evImageCount ? { imageCount: evImageCount } : {}),
              timestamp: Date.now(),
            },
          ]);
        }
        chat.sending.set(false);
        break;
      }
      case "assistant_start": {
        chat.streaming.set(true);
        chat.sending.set(false);
        chat.stopping.set(false);
        markRetryInFlight();
        ensureAssistantPlaceholder(String(ev.id || ""));
        break;
      }
      case "text_delta": {
        setRetryState(null);
        appendDelta("text", String(ev.delta ?? ""));
        break;
      }
      case "thinking_delta": {
        setRetryState(null);
        appendDelta("thinking", String(ev.delta ?? ""));
        break;
      }
      case "toolcall_start": {
        setRetryState(null);
        const id = String(ev.id ?? "");
        const name = String(ev.name ?? "tool");
        if (id) {
          pendingToolNames.set(id, name);
          ensureAssistantPlaceholder("");
          upsertTool(
            id,
            {
              name,
              summary: name,
              done: false,
              isError: false,
              result: "",
            },
            name,
          );
        }
        break;
      }
      case "toolcall": {
        setRetryState(null);
        const id = String(ev.id ?? "");
        const name = String(ev.name || pendingToolNames.get(id) || "tool");
        pendingToolNames.delete(id);
        if (!id) break;
        ensureAssistantPlaceholder("");
        const args = ev.args;
        upsertTool(id, {
          name,
          args,
          summary: String(ev.summary || summarizeTool(name, args)),
          done: false,
          isError: false,
          result: "",
        });
        break;
      }
      case "tool_start": {
        setRetryState(null);
        const id = String(ev.toolCallId ?? "");
        const name = String(ev.toolName ?? "tool");
        if (!id) break;
        upsertTool(id, {
          name,
          args: ev.args,
          summary: String(ev.summary || summarizeTool(name, ev.args)),
          done: false,
          isError: false,
        });
        break;
      }
      case "tool_update": {
        setRetryState(null);
        if (ev.preview) upsertTool(String(ev.toolCallId ?? ""), { result: String(ev.preview) });
        break;
      }
      case "tool_end": {
        setRetryState(null);
        const id = String(ev.toolCallId ?? "");
        upsertTool(
          id,
          {
            done: true,
            isError: !!ev.isError,
            ...(ev.preview ? { result: String(ev.preview) } : {}),
            ...(typeof ev.durationMs === "number" ? { durationMs: ev.durationMs } : {}),
          },
          String(ev.toolName ?? "tool"),
        );
        break;
      }
      case "assistant_end": {
        if (String(ev.stopReason ?? "") !== "error") setRetryState(null);
        const rawBlocks = Array.isArray(ev.blocks) ? (ev.blocks as MessageBlock[]) : [];
        const list = timeline();
        let index = ev.id ? list.findIndex((m) => m.id === String(ev.id)) : lastStreamingAssistantIndex(list);
        if (index < 0) index = lastStreamingAssistantIndex(list);
        const placeholder = index >= 0 ? list[index] : null;
        const merged = mergeAssistantBlocks(placeholder?.blocks ?? [], rawBlocks);
        const errorText =
          typeof ev.errorMessage === "string" && ev.errorMessage.trim() ? ev.errorMessage : null;
        const failure = errorText || goalFailure(String(ev.stopReason));
        const expectedStop = interrupt && (usesAcp() ? ev.stopReason === "cancelled" && !errorText : ev.stopReason === "aborted");
        if (failure && !expectedStop) blockQueue(failure);
        if (merged.length === 0) {
          if (placeholder) {
            const copy = list.slice();
            copy.splice(index, 1);
            timeline.set(copy);
          }
          if (errorText) pushNotice(errorText, "danger");
        } else if (placeholder) {
          const copy = list.slice();
          copy[index] = {
            ...placeholder,
            id: ev.id ? String(ev.id) : placeholder.id,
            renderKey: placeholder.renderKey ?? placeholder.id,
            blocks: merged,
            streaming: false,
            stopReason: typeof ev.stopReason === "string" ? ev.stopReason : null,
            errorMessage: errorText,
          };
          timeline.set(copy);
        } else {
          timeline.set([
            ...list,
            {
              id: ev.id ? String(ev.id) : nextAssistantId(),
              kind: "assistant",
              blocks: merged,
              streaming: false,
              timestamp: Date.now(),
              stopReason: typeof ev.stopReason === "string" ? ev.stopReason : null,
              errorMessage: errorText,
            },
          ]);
        }
        break;
      }
      case "stream_error": {
        if (interrupt && !usesAcp() && ev.reason === "aborted") break;
        blockQueue(String(ev.error || tr("模型输出失败")));
        pushNotice(goalTurnError, "danger");
        break;
      }
      case "notice": {
        // 开始状态只临时显示；手动命令由 RPC 结算，轮询可能晚于成功提示和历史刷新。
        if (ev.compacting === true || ev.manualCompaction === true) break;
        if (ev.tone === "danger") blockQueue(String(ev.text || tr("本轮执行出错")));
        pushNotice(String(ev.text ?? ""), String(ev.tone ?? "muted"));
        break;
      }
      case "permission_request": {
        const rawOptions = Array.isArray(ev.options) ? (ev.options as Array<Record<string, unknown>>) : [];
        const toolCall = (ev.toolCall ?? {}) as Record<string, unknown>;
        const request: PermissionRequest = {
          id: String(ev.id ?? ""),
          title: String(ev.title || toolCall.title || tr("工具调用")),
          toolName: typeof toolCall.kind === "string" ? toolCall.kind : undefined,
          options: rawOptions
            .map((opt) => ({
              optionId: String(opt.optionId ?? ""),
              name: typeof opt.name === "string" ? opt.name : undefined,
              kind: typeof opt.kind === "string" ? opt.kind : undefined,
            }))
            .filter((opt) => opt.optionId),
        };
        const index = pendingPermissions.findIndex((item) => item.id === request.id);
        if (index < 0) pendingPermissions.push(request);
        else pendingPermissions[index] = request;
        chat.permission.set(pendingPermissions[0]);
        chat.sending.set(false);
        chat.stopping.set(false);
        break;
      }
      case "permission_resolved": {
        resolvePermission(String(ev.id ?? ""));
        break;
      }
      case "retry": {
        setRetryState({
          attempt: Number(ev.attempt ?? 0),
          maxAttempts: Number(ev.maxAttempts ?? 0),
          delayMs: Number(ev.delayMs ?? 0),
          errorMessage: String(ev.errorMessage ?? ""),
          startedAt: typeof ev.startedAt === "number" ? ev.startedAt : Date.now(),
          inFlight: Boolean(ev.inFlight),
        });
        break;
      }
      case "retry_end": {
        setRetryState(null);
        if (ev.success === true) goalTurnError = "";
        if (ev.success === false) {
          const finalError = String(ev.finalError ?? "").trim();
          blockQueue(tr("重试失败：%{error}", { error: finalError || tr("未知错误") }));
          if (!chat.stopping() && finalError !== "Retry cancelled") {
            pushNotice(tr("重试失败：%{error}", { error: finalError || tr("未知错误") }), "danger");
          }
        }
        break;
      }
      case "thinking_changed": {
        const level = String(ev.level ?? "");
        if (level && !pendingThinkingSelection) chat.thinkingLevel.set(level);
        break;
      }
      case "session_renamed": {
        const name = String(ev.name ?? "").trim();
        const id = selectedSessionId();
        if (placeholder(name)) break;
        if (id) applyRuntimeTitle(id, name);
        else if (view() === "new") draftName.set(name);
        break;
      }
      case "settled": {
        if (!interrupt && (ev.aborted || chat.stopping())) blockQueue(goalTurnError || tr("本轮生成被中止"));
        steeringWindow = "waiting";
        finishTurn(false);
        if (ev.aborted) pushNotice(tr("已停止生成"), "muted");
        break;
      }
      default:
        break;
    }
  }

  /** 进程退出不一定会先发 settled；两条结束路径都要释放输入和审批状态。 */
  function finishTurn(interrupted: boolean) {
    if (chat.runtimeId() === null) acpTurn = null;
    const pending = pendingSend;
    pendingSend = null;
    if (pending && interrupted && !pending.confirmed) {
      if (pending.item) drafts.requeue(pending.owner, pending.item);
      else drafts.restore(pending.owner, pending.original, pending.images);
      if (chat.lastSend()?.key === pending.localId) chat.lastSend.set(null);
      timeline.set(timeline().filter((m) => m.id !== pending.localId));
    }
    // 结算后，先前尚未返回的发送请求不再负责回滚。
    if (pending) pending.confirmed = true;
    pendingToolNames.clear();
    chat.streaming.set(false);
    chat.stopping.set(false);
    chat.sending.set(false);
    chat.retry.set(null);
    pendingPermissions.length = 0;
    chat.permission.set(null);
    chat.permissionSending.set(false);
    chat.dialog.set(null);
    const list = timeline();
    const cleaned = list.slice();
    // 文字流结束不代表工具已返回；到整轮结算仍未收到结果的调用不能一直显示运行中。
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const message = list[i];
      if (message.kind === "user") break;
      if (message.kind !== "assistant") continue;
      if (message.streaming && !message.blocks?.length) {
        cleaned.splice(i, 1);
        continue;
      }
      if (!message.streaming && !message.blocks?.some((b) => b.type === "tool" && b.done === false)) continue;
      const blocks = message.blocks?.map((block) =>
        block.type === "tool" && block.done === false ? { ...block, done: true, isError: true } : block,
      );
      cleaned[i] = { ...message, blocks, streaming: false };
    }
    if (cleaned.length !== list.length || cleaned.some((message, i) => message !== list[i])) timeline.set(cleaned);
  }

  /** 后台运行中的会话重新挂载后，结算时用磁盘上的完整历史替换增量拼接的时间线。 */
  async function reloadSelectedHistory() {
    if (view() !== "session" || chat.streaming() || chat.sending()) return;
    const session = selectedSession();
    if (!session) return;
    const hasArchive = session.backend === "acp" && !!session.archivePath;
    if (!session.filePath && !hasArchive) return;
    const seq = historySeq;
    const engineSeq = openSeq;
    try {
      const res = await api.history(session.filePath, HISTORY_PAGE_SIZE, hasArchive ? session.archivePath : undefined, undefined, HISTORY_TURNS);
      if (seq !== historySeq || engineSeq !== openSeq || selectedSessionId() !== session.id || chat.streaming() || chat.sending()) return;
      applyHistory(res);
    } catch {
      // 刷新失败时保留当前时间线，不打断界面。
    }
  }

  function applyChatIdentity(state: ChatState) {
    if (state.sessionFile !== undefined && state.sessionFile !== null) chat.sessionFile.set(state.sessionFile);
    if (state.sessionId !== undefined && state.sessionId !== null) chat.sessionId.set(state.sessionId);
  }

  let newSessionAdoptTimer: ReturnType<typeof setTimeout> | undefined;
  function clearNewSessionAdoptTimer() {
    if (newSessionAdoptTimer !== undefined) {
      clearTimeout(newSessionAdoptTimer);
      newSessionAdoptTimer = undefined;
    }
  }

  const draftOwners = new Map<string, number>();
  function firstTurn(projectId: string) {
    draftOwners.set(projectId, openSeq);
    return {
      projectId, id: chat.sessionId(), file: chat.sessionFile(), model: chat.model(),
      title: newSessionTitle(), runtimeId: chat.runtimeId(), acpToolId: draftToolId(), seq: openSeq,
    };
  }

  // 首轮已有稳定身份时不等待磁盘扫描。仅在原挂载仍有效时迁移草稿、选中标签。
  function publishFirstTurn(turn: ReturnType<typeof firstTurn>) {
    const { id, projectId, file, title, model, seq } = turn;
    const acp = turn.runtimeId === null;
    if (!id || (!acp && !file)) return;
    const existing = knownSessions()[id];
    const row: Session = existing ?? {
      id, projectId, title, source: acp ? "acp" : "pi", backend: acp ? "acp" : "pi",
      status: "active", updatedAt: Date.now(), filePath: file ?? "", archivePath: "",
      provider: model?.provider ?? "", model: model?.id ?? "", acpResumable: acp,
      ...(acp ? { acpToolId: turn.acpToolId } : {}),
    };
    if (row.projectId !== projectId) return;
    if (!existing) unlisted.add(id);
    const first = placeholder(row.title) ? { ...row, title } : row;
    const prepend = (list: Session[]) => [first, ...list.filter((s) => s.id !== id)];
    rememberSessions([first]);
    const current = selectedProjectId() === projectId;
    const next = prepend(current ? sessions() : projectSessions()[projectId] ?? []);
    if (current) {
      sessions.set(next);
      sessionTotal.set(Math.max(sessionTotal(), next.length));
    }
    setProjectSessionsCache(projectId, next);
    if (chatProject()?.id === projectId) {
      chatSessions.set(prepend(chatSessions()));
      chatSessionTotal.set(Math.max(chatSessionTotal(), chatSessions().length));
    }
    globalSessions.set(prepend(globalSessions()));
    globalSessionTotal.set(Math.max(globalSessionTotal(), globalSessions().length));
    if (seq === openSeq) renderNewSessionAdopt();
    else if (draftOwners.get(projectId) === seq) {
      adoptDraft(id, projectId);
      replaceDraftTab(projectId, id);
    }
  }

  /** 引擎可能到首次同步时才给出会话路径。 */
  async function syncAndAdoptNewSession(turn: ReturnType<typeof firstTurn>, retry = true) {
    const { seq, projectId, runtimeId } = turn;
    if (seq !== openSeq && runtimeId === null) return;
    try {
      const res = await api.chatSync(runtimeId ?? undefined);
      if (seq !== openSeq) {
        // 只有定向到原运行时的结果才能在切走后补齐身份，不写当前会话的引擎状态。
        if (runtimeId !== null && (!turn.id || !turn.file)) {
          publishFirstTurn({ ...turn, id: res.state.sessionId ?? turn.id, file: res.state.sessionFile ?? turn.file });
        }
        return;
      }
      applyChatIdentity(res.state);
    } catch {
      // 引擎尚未就绪或已退出时忽略，由后续 watch / settled 兜底。
    }
    if (seq !== openSeq || selectedProjectId() !== projectId) return;
    if (view() === "new") publishFirstTurn(firstTurn(projectId));
    await loadSessionsFor(projectId, true);
    if (!retry || seq !== openSeq || view() !== "new" || selectedProjectId() !== projectId) return;
    clearNewSessionAdoptTimer();
    newSessionAdoptTimer = setTimeout(() => {
      newSessionAdoptTimer = undefined;
      void syncAndAdoptNewSession(turn, false);
    }, 350);
    (newSessionAdoptTimer as { unref?: () => void } | undefined)?.unref?.();
  }

  async function onSettled() {
    const seq = openSeq;
    const turn = sendSeq;
    void refreshRuntimes();
    try {
      const modeAtSync = modeRevision;
      const selectionAtSync = selectionRevision;
      const res = await api.chatSync(chat.runtimeId() ?? undefined);
      if (seq !== openSeq) return;
      if (turn === sendSeq) applyChatState(res.state, modeAtSync, selectionAtSync);
      else applyChatIdentity(res.state);
    } catch {
      // pi 可能刚好退出；保留当前界面状态。
    }
    const projectId = selectedProjectId();
    if (seq !== openSeq || !projectId) return;
    if (chat.status() === "error" || !!chat.error()) {
      markSessionFailed(selectedSessionId());
    } else {
      if (selectedSessionId()) markSessionCompleted(selectedSessionId());
      else if (view() === "new") newSessionCompleted.set(true);
    }
    await loadSessionsFor(projectId, true);
    if (seq !== openSeq) return;
    void loadGlobalAndPinned();
    void loadChatSessions();
    renderNewSessionAdopt();
    if (selectedSessionId() && chat.status() !== "error" && !chat.error()) {
      markSessionCompleted(selectedSessionId());
    }
    void refreshGit(true);
  }

  function adoptDraft(id: string, pid = selectedProjectId()) {
    if (!pid) return;
    drafts.adopt(pid, id);
    if (pendingSend?.owner === `new:${pid}`) pendingSend.owner = "session:" + id;
    const draftKey = `draft:${pid}`;
    const existing = goals()[draftKey];
    if (existing) {
      const map = { ...goals() };
      delete map[draftKey];
      if (goalContinueKey === draftKey) goalContinueKey = `session:${id}`;
      map[`session:${id}`] = existing;
      goals.set(map);
      void api.setSessionGoal?.(id, existing).catch(() => undefined);
    }
  }

  function replaceDraftTab(projectId: string, id: string) {
    clearDraftTool(projectId);
    draftOwners.delete(projectId);
    const draftId = draftTabId(projectId);
    const tabs = sessionTabIds();
    if (!tabs.includes(draftId)) return;
    sessionTabIds.set(tabs.includes(id) ? tabs.filter((tab) => tab !== draftId) : tabs.map((tab) => tab === draftId ? id : tab));
  }

  function renderNewSessionAdopt(): boolean {
    if (view() !== "new") return false;
    if (timeline().length === 0 && !chat.streaming() && !chat.sending()) return false;
    const projectId = selectedProjectId();
    if (!projectId || (attachedProject && attachedProject !== projectId)) return false;
    const sf = chat.sessionFile();
    const sid = chat.sessionId();
    if (!sf && !sid) return false;
    const normSf = sf ? normalizePathKey(sf) : "";
    const match = sessions().find(
      (s) =>
        s.projectId === projectId &&
        ((normSf && !!s.filePath && normalizePathKey(s.filePath) === normSf) ||
          (!!sid && s.id === sid)),
    );
    if (!match) return false;
    const name = draftName();
    const title = placeholder(match.title) ? firstMessageTitle(timeline()) : "";
    if (name) applyRuntimeTitle(match.id, name);
    else if (title) applySessionTitle(match.id, title);
    draftName.set("");
    clearNewSessionAdoptTimer();
    // 新会话落盘只是同一引擎改名，不能为下一条消息重新打开进程。
    attachedKey = match.backend === "acp" ? `acp|${match.id}` : `${match.projectId}|${match.filePath.toLowerCase()}`;
    adoptDraft(match.id);
    rememberSessions([sessionById(match.id) ?? match]);
    replaceDraftTab(projectId, match.id);
    liveSessionId.set(match.id);
    selectedSessionId.set(match.id);
    newSessionMode.set(false);
    return true;
  }

  // ---------- polling ----------
  async function pollOnce() {
    // 同一个后台运行时也可能被重新挂载。旧请求既不能写新时间线，也不能占住新挂载的轮询锁。
    const seq = openSeq;
    if (pollingSeq === seq || chat.preparing() || chat.engineId() === null) return;
    pollingSeq = seq;
    try {
      const targetRuntime = chat.runtimeId() ?? undefined;
      const revision = computerRevision;
      const modeAtPoll = modeRevision;
      const selectionAtPoll = selectionRevision;
      const res = targetRuntime !== undefined ? await api.chatPoll(chat.cursor(), targetRuntime) : await api.chatPoll(chat.cursor());
      if (seq !== openSeq) return;
      // 指令完成之前发出的 poll 仍可推进聊天，但不能恢复已经处理的审批。
      if (revision === computerRevision) {
        const next = targetRuntime !== undefined && !usesAcp() ? res.computer : undefined;
        if (next) {
          if (next.previewId !== computerPreview?.id) computerPreview = null;
          if (computerLightbox?.marker && (next.paused || next.pending?.clickPreview?.id !== computerLightbox.marker.id)
            && lightboxImages().includes(computerLightbox)) closeImageLightbox();
          if (!next.enabled && chat.computer()?.enabled) resetComputer();
          if (next.pending?.id !== chat.computerSelection()?.id) chat.computerSelection.set(null);
          chat.computer.set(next);
        } else if (chat.computer()) resetComputer();
      }
      if (res.cursor !== chat.cursor()) chat.cursor.set(res.cursor);
      if (usesAcp()) {
        if (Array.isArray(res.models) && (res.models.length > 0 || (res.state.configOptions?.length ?? 0) > 0)) {
          chat.models.set(res.models);
        }
        if (res.commands && res.commands.length > 0) chat.commands.set(res.commands);
      } else {
        if (res.models && res.models.length > 0 && chat.models().length === 0) chat.models.set(res.models);
        if (res.commands && res.commands.length > 0 && chat.commands().length === 0) chat.commands.set(res.commands);
      }
      const wasStreaming = chat.streaming();
      const wasCompacting = runtimeCompacting();
      let receivedText = false;
      let settledReattached = false;
      const settled = res.events.some((ev) => ev.kind === "settled");
      if (res.skipped || res.state.error) blockQueue(res.state.error || "");
      if (res.skipped && !reattachedStreaming) reattachedLive = true;
      for (let i = 0; i < res.events.length; i++) {
        const ev = res.events[i];
        if (ev.kind === "thinking_changed" && selectionAtPoll !== selectionRevision) continue;
        if (reattachedStreaming) {
          if (ev.kind === "settled") {
            reattachedStreaming = false;
            settledReattached = true;
            applyEvent(ev);
            continue;
          }
          // 只关心仍需用户处理/状态类事件；半截文本与工具输出等结算后统一从历史刷新。
          if (
            ev.kind === "permission_request" ||
            ev.kind === "permission_resolved" ||
            ev.kind === "retry" ||
            ev.kind === "retry_end" ||
            ev.kind === "stream_error" ||
            ev.kind === "notice" ||
            ev.kind === "thinking_changed" ||
            ev.kind === "session_renamed"
          ) {
            applyEvent(ev);
          }
          continue;
        }
        // 一轮轮询中只合并相邻同类增量，避免每个 token 都复制时间线，工具和消息边界仍按序处理。
        const textDelta = ev.kind === "text_delta" || ev.kind === "thinking_delta";
        if (textDelta) receivedText = true;
        if (textDelta && res.events[i + 1]?.kind === ev.kind) {
          let delta = String(ev.delta ?? "");
          while (res.events[i + 1]?.kind === ev.kind) delta += String(res.events[++i].delta ?? "");
          applyEvent({ ...ev, delta });
        } else {
          applyEvent(ev);
        }
      }
      applyChatState(res.state, modeAtPoll, selectionAtPoll);
      if (pollTimer !== undefined) {
        const idle = !res.events.length && res.state.status === "ready" && !busy() && !pendingSend && !chat.retry();
        ensurePolling(idle ? 500 : receivedText && res.state.streaming ? streamingPollMs : activePollMs);
      }
      const ended = !res.state.streaming && ["error", "stopped", "idle"].includes(res.state.status);
      if (ended) {
        if (usesAcp()) {
          const next = new Map(connectedAcpSessions());
          next.delete(res.state.sessionId || selectedSessionId() || "");
          connectedAcpSessions.set(next);
          if (acpTurn?.sessionId === res.state.sessionId) acpTurn = null;
        }
        const message = res.state.error || tr("会话连接已断开，请检查最后一条消息是否已送达");
        const reload = reattachedStreaming || reattachedLive || settledReattached;
        const activeKey = goalOwnerKey();
        const activeGoal = activeKey ? goals()[activeKey] : null;
        if (activeKey && activeGoal?.status === "active") {
          pauseGoalWithReason(activeKey, message);
        }
        finishTurn(true);
        detachEngine();
        chat.status.set("error");
        chat.error.set(message);
        if (reload) await reloadSelectedHistory();
        return;
      }
      // 事件缓冲区可能已经滚过 settled。重新挂载时以快照为准，避免永久丢弃后续增量。
      if (reattachedStreaming && !res.state.streaming && res.state.status === "ready") {
        reattachedStreaming = false;
        settledReattached = true;
        blockQueue();
        finishTurn(false);
      } else if (reattachedLive && (settled || (!res.state.streaming && res.state.status === "ready"))) {
        reattachedLive = false;
        settledReattached = true;
        if (!settled) finishTurn(false);
      }
      if (settledReattached) {
        await reloadSelectedHistory();
        if (seq !== openSeq) return;
        void refreshRuntimes();
      }
      // 切回后台压缩中的会话时，前台没有对应 RPC，也不会收到普通回复的 settled。
      if (wasCompacting && !chat.compacting() && !chat.streaming() && !settled) {
        chat.stopping.set(false);
        if (res.events.some((ev) => ev.compacted === true)) {
          void reloadSelectedHistory();
          if (!queuePaused() && queued().length) void resumeQueue();
        } else blockQueue();
      }
      // 消化整个批次后再放行一条；不能在 settled 回调中抢在退出/错误快照之前发送。
      const ready = !res.state.streaming && chat.status() === "ready" && !chat.retry();
      const key = goalOwnerKey();
      if (key && currentGoal()?.status === "active" && goalContinueTimer === undefined) {
        // 结算和就绪可能跨越多个轮询批次（例如模型正在重试）。
        if (settled || settledReattached || wasStreaming || goalTurnError || res.events.some((ev) => ev.kind === "assistant_end")) {
          pendingGoalSettlement = true;
        }
        if (pendingGoalSettlement && ready) {
          pendingGoalSettlement = false;
          settleGoalTurn(key, timeline(), true, settled);
        }
      }
      if (settled) {
        if (busy() || chat.status() !== "ready" || chat.retry()) blockQueue();
        void onSettled();
        if (interrupt) {
          interrupt.settled = true;
          sendAfterInterrupt();
        } else if (!queuePaused() && queued().length) void resumeQueue();
      } else if (!usesAcp() && chat.streaming()) {
        for (const ev of res.events) {
          if (ev.kind === "assistant_start") steeringWindow = "waiting";
          if (steeringWindow === "waiting" && (ev.kind === "toolcall_start" || ev.kind === "tool_start")) steeringWindow = "open";
        }
        if (steeringWindow === "open" && !queuePaused()) void sendSteering();
      }
    } catch {
      // 轮询失败不打断界面；下一次继续。
    } finally {
      if (pollingSeq === seq) pollingSeq = null;
    }
  }

  function ensurePolling(delay = activePollMs) {
    if (pollTimer !== undefined && pollDelay === delay) return;
    if (pollTimer !== undefined) clearInterval(pollTimer);
    pollDelay = delay;
    pollTimer = setInterval(() => { void pollOnce(); }, delay);
  }

  // ---------- workspace actions ----------
  function setScope(next: WorkspaceScope) {
    scope.set(next);
  }

  async function pinSession(session: Session, pinned: boolean) {
    const previous = pinnedSessionIds();
    const next = pinned
      ? Array.from(new Set([...previous, session.id]))
      : previous.filter((id) => id !== session.id);
    rememberSessions([session]);
    pinnedSessionIds.set(next);
    try {
      await api.pinSession(session.id, pinned);
      void loadGlobalAndPinned();
      showToast(pinned ? tr("已固定到聊天") : tr("已取消固定"), "success");
    } catch (e) {
      pinnedSessionIds.set(previous);
      showToast(errorMessage(e), "danger");
    }
  }

  function openSessionDialog(kind: "rename" | "delete", session: Session) {
    sessionDialog.set({ kind, sessionId: session.id, title: session.title });
  }

  function closeSessionDialog() {
    sessionDialog.set(null);
  }

  function toggleArchived() {
    archivedOpen.set(!archivedOpen());
  }

  function applyRuntimeTitle(id: string, name: string) {
    if (manualTitles.has(id)) return;
    // 结算触发的旧快照可能晚于改名到达；只拦截首条摘要，后续真正的新标题仍可同步。
    const fallback = historyTurns()[0]?.preview ?? (historyStart() === 0 ? firstMessageTitle(timeline()) : "");
    runtimeFallbacks.set(id, compactTitle(fallback));
    applySessionTitle(id, name);
  }

  function applySessionTitle(sessionId: string, title: string) {
    const rename = (list: Session[]) => list.map((item) => (item.id === sessionId ? { ...item, title } : item));
    sessions.set(rename(sessions()));
    archivedSessions.set(rename(archivedSessions()));
    chatSessions.set(rename(chatSessions()));
    globalSessions.set(rename(globalSessions()));
    searchResults.set(searchResults().map((item) => (item.id === sessionId ? { ...item, title } : item)));
    const nextCache: Record<string, Session[]> = {};
    for (const [pid, list] of Object.entries(projectSessions())) nextCache[pid] = rename(list);
    projectSessions.set(nextCache);
    const current = knownSessions()[sessionId];
    if (current) rememberSessions([{ ...current, title }]);
  }

  async function renameSession(session: Session, rawTitle: string): Promise<boolean> {
    const title = rawTitle.trim();
    if (!title) {
      showToast(tr("会话标题不能为空"), "danger");
      return false;
    }
    try {
      const res = await api.renameSession(session.id, title);
      manualTitles.set(session.id, res.title);
      runtimeFallbacks.delete(session.id);
      applySessionTitle(session.id, res.title);
      showToast(tr("已重命名会话"), "success");
      return true;
    } catch (e) {
      showToast(errorMessage(e), "danger");
      return false;
    }
  }

  async function archiveSession(session: Session, archived: boolean) {
    const runtime = runtimeForSession(session.id);
    if (sessionSends().has(session.id) || runtime?.streaming || (busy() && selectedSessionId() === session.id)) {
      showToast(tr("当前会话正在运行，请先停止后再归档"), "danger");
      return;
    }
    try {
      await api.archiveSession(session.id, archived);
      if (archived) {
        unlisted.delete(session.id);
        await closeSessionRuntime(session);
        removeSessionTab(session.id);
        void refreshRuntimes();
      }
      if (archived) {
        pinnedSessionIds.set(pinnedSessionIds().filter((id) => id !== session.id));
      }
      if (selectedProjectId() === session.projectId) {
        await loadSessionsFor(session.projectId, true);
      } else {
        void loadProjectSessions(session.projectId, true);
        void loadArchivedSessions(session.projectId);
      }
      void loadGlobalAndPinned();
      void loadChatSessions();
      void syncWorkspace().catch(() => undefined);
      showToast(archived ? tr("已归档会话，可在「已归档」中恢复") : tr("已恢复会话"), "success");
    } catch (e) {
      showToast(errorMessage(e), "danger");
    }
  }

  async function deleteSession(session: Session) {
    const runtime = runtimeForSession(session.id);
    if (sessionSends().has(session.id) || runtime?.streaming || (busy() && selectedSessionId() === session.id)) {
      showToast(tr("当前会话正在运行，请先停止后再删除"), "danger");
      return;
    }
    try {
      await api.deleteSession(session.id);
      manualTitles.delete(session.id);
      runtimeFallbacks.delete(session.id);
      unlisted.delete(session.id);
      // 列表移除前先关闭该会话的空闲运行时（关闭后 runtimeForSession 仍能按当前会话兜底）。
      await closeSessionRuntime(session);
      const drop = (list: Session[]) => list.filter((item) => item.id !== session.id);
      sessions.set(drop(sessions()));
      archivedSessions.set(drop(archivedSessions()));
      chatSessions.set(drop(chatSessions()));
      globalSessions.set(drop(globalSessions()));
      searchResults.set(drop(searchResults()));
      const nextCache: Record<string, Session[]> = {};
      for (const [pid, list] of Object.entries(projectSessions())) nextCache[pid] = drop(list);
      projectSessions.set(nextCache);
      if (projectSessionTotals()[session.projectId] !== undefined) {
        setProjectSessionMeta(
          session.projectId,
          Math.max(0, (projectSessionFetched()[session.projectId] ?? 0) - 1),
          Math.max(0, (projectSessionTotals()[session.projectId] ?? 0) - 1),
        );
      }
      pinnedSessionIds.set(pinnedSessionIds().filter((id) => id !== session.id));
      sessionTotal.set(Math.max(0, sessionTotal() - 1));
      globalSessionTotal.set(Math.max(0, globalSessionTotal() - 1));
      const nextKnown = { ...knownSessions() };
      delete nextKnown[session.id];
      knownSessions.set(nextKnown);
      drafts.forget(session.id);
      draftSelections.delete(`session:${session.id}`);
      setGoalForKey(`session:${session.id}`, null, false);
      removeSessionTab(session.id);
      void refreshRuntimes();
      sessionDialog.set(null);
      void syncWorkspace().catch(() => undefined);
      void loadGlobalAndPinned();
      void loadChatSessions();
      showToast(tr("已删除会话（仅写入 NSH 删除墓碑，不修改旧版会话文件）"), "success");
    } catch (e) {
      showToast(errorMessage(e), "danger");
    }
  }

  async function copySession(session: Session): Promise<Session | null> {
    if (sessionAction()) return null;
    sessionAction.set({ sessionId: session.id, kind: "copy" });
    try {
      const res = await api.copySession(session.id);
      if (selectedProjectId() === res.projectId) {
        await loadSessionsFor(res.projectId, true);
      } else {
        void loadProjectSessions(res.projectId, true);
      }
      void loadGlobalAndPinned();
      void loadChatSessions();
      showToast(tr("已复制会话：%{title}", { title: res.title }), "success");
      const copied: Session = {
        ...session,
        id: res.sessionId,
        title: res.title,
        filePath: res.filePath,
        backend: "pi",
        archivePath: "",
        updatedAt: Date.now(),
      };
      rememberSessions([copied]);
      return copied;
    } catch (e) {
      showToast(errorMessage(e), "danger");
      return null;
    } finally {
      sessionAction.set(null);
    }
  }

  async function exportSession(session: Session) {
    await runExportSession(session, "html");
  }

  async function exportSessionMarkdown(session: Session) {
    await runExportSession(session, "markdown");
  }

  async function runExportSession(session: Session, format: "html" | "markdown") {
    if (sessionAction()) return;
    const kind = format === "html" ? "export" : "markdown";
    const label = format === "html" ? "HTML" : "Markdown";
    sessionAction.set({ sessionId: session.id, kind });
    try {
      const res = format === "html" ? await api.exportSessionHtml(session.id) : await api.exportSessionMarkdown(session.id);
      try {
        await Clipboard.writeText(res.path);
        showToast(tr("已导出 %{format} 并复制路径：%{path}", { format: label, path: res.path }), "success");
      } catch {
        showToast(tr("已导出 %{format}：%{path}", { format: label, path: res.path }), "success");
      }
    } catch (e) {
      showToast(errorMessage(e), "danger");
    } finally {
      sessionAction.set(null);
    }
  }

  async function copyText(text: string, successMessage: string): Promise<boolean> {
    if (!text.trim()) {
      showToast(tr("这条消息没有可复制的文本"), "info");
      return false;
    }
    try {
      const result = await Clipboard.writeText(text);
      if (result === "failed") throw new Error(tr("系统剪贴板拒绝写入"));
      showToast(successMessage, "success");
      return true;
    } catch (e) {
      showToast(tr("复制失败：%{error}", { error: errorMessage(e) }), "danger");
      return false;
    }
  }

  async function forkSessionAt(session: Session, messageId: string): Promise<Session | null> {
    if (sessionAction()) return null;
    sessionAction.set({ sessionId: session.id, kind: "fork" });
    try {
      const res = await api.forkSession(session.id, messageId);
      if (selectedProjectId() === res.projectId) {
        await loadSessionsFor(res.projectId, true);
      }
      void loadGlobalAndPinned();
      void loadChatSessions();
      const forked: Session = {
        ...session,
        id: res.sessionId,
        title: res.title,
        filePath: res.filePath,
        backend: "pi",
        archivePath: "",
        updatedAt: Date.now(),
      };
      rememberSessions([forked]);
      showToast(tr("已从此处分叉：%{title}", { title: res.title }), "success");
      if (selectedProjectId() === res.projectId) {
        selectSession(res.sessionId);
      }
      return forked;
    } catch (e) {
      showToast(errorMessage(e), "danger");
      return null;
    } finally {
      sessionAction.set(null);
    }
  }

  async function addLocalProject(path: string, name?: string): Promise<boolean> {
    try {
      const res = await api.addProject(path, name);
      await syncWorkspace();
      if (res.id) {
        setScope("projects");
        if (selectedProjectId() === res.id) void loadSessionsFor(res.id);
        else selectProject(res.id);
      }
      showToast(res.added ? tr("已添加本地项目") : tr("该目录已在项目中"), res.added ? "success" : "info");
      return true;
    } catch (e) {
      showToast(errorMessage(e), "danger");
      return false;
    }
  }

  async function removeProjectById(id: string): Promise<boolean> {
    try {
      await api.removeProject(id);
      const response = await syncWorkspace();
      if (selectedProjectId() === id || !response.projects.some((p) => p.id === selectedProjectId())) {
        const next = response.projects[0]?.id ?? null;
        if (next) selectProject(next);
        else {
          selectedProjectId.set(null);
          goHome();
        }
      }
      if (projectDialog()?.projectId === id) projectDialog.set(null);
      showToast(tr("已从工作区移除项目"), "success");
      void loadGlobalAndPinned();
      void loadChatSessions();
      return true;
    } catch (e) {
      showToast(errorMessage(e), "danger");
      return false;
    }
  }

  function openProjectDialog(project: Project) {
    projectDialog.set({ projectId: project.id });
  }

  function closeProjectDialog() {
    projectDialog.set(null);
  }

  async function renameProject(project: Project, rawName: string): Promise<boolean> {
    const name = rawName.trim();
    if (!name) {
      showToast(tr("项目名称不能为空"), "danger");
      return false;
    }
    try {
      const res = await api.renameProject(project.id, name);
      const renamed = projects().map((item) => (item.id === project.id ? { ...item, name: res.name } : item));
      projects.set(renamed);
      showToast(tr("已重命名项目"), "success");
      return true;
    } catch (e) {
      showToast(errorMessage(e), "danger");
      return false;
    }
  }

  async function pinProject(project: Project, pinned: boolean): Promise<void> {
    const previous = projects();
    const optimistic = previous
      .map((item) => (item.id === project.id ? { ...item, pinned } : item))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.sortOrder - b.sortOrder);
    projects.set(optimistic);
    try {
      await api.pinProject(project.id, pinned);
      await syncWorkspace();
      showToast(pinned ? tr("已固定项目到顶部") : tr("已取消固定项目"), "success");
    } catch (e) {
      projects.set(previous);
      showToast(errorMessage(e), "danger");
    }
  }

  async function createGroup(name: string, projectIds: string[]): Promise<boolean> {
    try {
      await api.createProjectGroup(name, projectIds);
      await syncWorkspace();
      showToast(tr("已创建项目分组"), "success");
      return true;
    } catch (e) {
      showToast(errorMessage(e), "danger");
      return false;
    }
  }

  async function updateGroup(id: string, name: string, projectIds: string[]): Promise<boolean> {
    try {
      await api.updateProjectGroup(id, { name, projectIds });
      await syncWorkspace();
      showToast(tr("已更新项目分组"), "success");
      return true;
    } catch (e) {
      showToast(errorMessage(e), "danger");
      return false;
    }
  }

  async function deleteGroup(id: string): Promise<void> {
    try {
      await api.deleteProjectGroup(id);
      await syncWorkspace();
      showToast(tr("已删除项目分组（目录仍在）"), "success");
    } catch (e) {
      showToast(errorMessage(e), "danger");
    }
  }

  async function toggleGroupCollapsed(id: string, collapsed: boolean): Promise<void> {
    const previous = groups();
    groups.set(previous.map((group) => (group.id === id ? { ...group, collapsed } : group)));
    try {
      await api.updateProjectGroup(id, { collapsed });
    } catch (e) {
      groups.set(previous);
      showToast(errorMessage(e), "danger");
    }
  }

  async function startNewChat(): Promise<boolean> {
    const chat = chatProject();
    if (!chat) {
      showToast(tr("没有找到 PiDeck 的 Chat 项目，请先在项目中添加目录"), "danger");
      return false;
    }
    setScope("chat");
    return startNewSessionFor(chat.id);
  }

  // ---------- navigation ----------
  function selectProject(id: string) {
    plugins.extensions.close("page");
    ensureProjectExpanded(id, false);
    if (selectedProjectId() === id && view() === "home") {
      persistSidebarState();
      return;
    }
    stashTerminal(selectedProjectId());
    resetWatchBaseline();
    selectedProjectId.set(id);
    persistSidebarState();
    selectedSessionId.set(null);
    newSessionMode.set(false);
    liveSessionId.set(null);
    const cached = projectSessions()[id];
    sessions.set(cached ?? []);
    archivedSessions.set([]);
    archivedSessionTotal.set(0);
    archivedSessionLimit.set(ARCHIVED_SESSION_INITIAL_LIMIT);
    archivedOpen.set(false);
    sessionDialog.set(null);
    sessionTotal.set(projectSessionTotals()[id] ?? cached?.length ?? 0);
    sessionStatus.set(cached ? "ready" : "loading");
    setSearchQuery("");
    resetHistory();
    historyStatus.set("idle");
    detachEngine();
    restoreDraftSelection();
    resetProjectPanels();
    void loadSessionsFor(id, !!cached);
    if (drawerOpen()) refreshProjectPanels();
    void pollWatch();
    if (drawerOpen() && drawerTab() === "terminal") void ensureTerminal();
  }

  function goHome() {
    plugins.extensions.close("page");
    selectedSessionId.set(null);
    newSessionMode.set(false);
    liveSessionId.set(null);
    resetHistory();
    historyStatus.set("idle");
    detachEngine();
    restoreDraftSelection();
  }

  function startNewSession(): Promise<boolean> {
    const projectId = selectedProjectId();
    if (!projectId) {
      showToast(tr("请先选择项目"), "danger");
      return Promise.resolve(false);
    }
    return startNewSessionFor(projectId);
  }

  function startNewSessionFor(projectId: string): Promise<boolean> {
    plugins.extensions.close("page");
    const project = projects().find((item) => item.id === projectId);
    if (!project) {
      showToast(tr("所属项目已不在当前工作区，无法开始新会话"), "danger");
      return Promise.resolve(false);
    }
    if (project.exists === false && project.kind !== "chat") {
      showToast(tr("项目目录不存在，无法开始新会话"), "danger");
      return Promise.resolve(false);
    }
    ensureProjectExpanded(projectId, false);
    // 首轮可能还在生成或尚未被会话列表收录。此时仍显示「新会话」，但引擎已经有上下文。
    if (view() === "new") {
      if (timeline().length === 0 && selectedProjectId() === projectId) {
        showToast(tr("已在新会话中，可直接输入消息"));
        return Promise.resolve(true);
      }
      const id = chat.sessionId();
      if (id && timeline().length > 0) {
        adoptDraft(id);
        const previous = selectedProjectId();
        if (previous) clearDraftTool(previous);
      }
    }
    const alreadyWarmingSameProject =
      view() === "home" &&
      selectedProjectId() === projectId &&
      (chat.preparing() || chat.engineId() !== null);
    if (selectedProjectId() !== projectId) selectProject(projectId);
    else if (!alreadyWarmingSameProject) {
      detachEngine(!!draftToolId(projectId));
      resetHistory();
    } else {
      resetHistory();
    }
    if (!startupSends.has(`new:${projectId}`)) draftOwners.delete(projectId);
    ensureSessionTab(draftTabId(projectId));
    newSessionMode.set(true);
    selectedSessionId.set(null);
    chatSearchOpen.set(false);
    liveSessionId.set(null);
    historyStatus.set("ready");
    if (!alreadyWarmingSameProject) restoreDraftSelection();
    startupSends.get(drafts.key())?.();
    persistSidebarState();
    // 延迟启动：打开新会话界面时不拉起后端进程，等用户输入文本后再热加载启动。
    return Promise.resolve(true);
  }

  function ensureSessionTab(sessionId: string) {
    const current = sessionTabIds();
    const next = openTabState(current, pinnedSessionTabIds(), sessionId);
    if (next !== current) sessionTabIds.set(next);
  }

  function keepSessionTab(sessionId: string) {
    if (previewSessionTab()?.id === sessionId) previewSessionTab.set(null);
  }

  function openBrowsingSessionTab(sessionId: string) {
    if (sessionTabIds().includes(sessionId) || plugins.active().tabOpenMode !== "preview" ||
        hasLiveAgent(sessionId) || drafts.hasDraft(sessionId)) {
      ensureSessionTab(sessionId);
      return;
    }
    const previous = previewSessionTabId();
    if (previous) sessionTabIds.set(sessionTabIds().filter((id) => id !== previous));
    ensureSessionTab(sessionId);
    previewSessionTab.set({ id: sessionId, preference: plugins.prefs()[TABS_PLUGIN] });
  }

  function removeSessionTab(sessionId: string) {
    keepSessionTab(sessionId);
    const wasSelected = activeTab() === sessionId;
    const order = sessionTabDisplayOrder();
    if (sessionTabIds().includes(sessionId)) {
      const next = closeTabsState(sessionTabIds(), pinnedSessionTabIds(), [sessionId]);
      sessionTabIds.set(next.tabs);
      pinnedSessionTabIds.set(next.pinned);
    }
    if (!wasSelected) return;
    const fallback = pickFallbackTabAfterClose(order, [sessionId], sessionId);
    if (fallback) activateSessionTab(fallback);
    else goHome();
  }

  function activateSessionTab(sessionId: string) {
    if (activeTab() === sessionId) return;
    const projectId = draftTabProject(sessionId);
    if (projectId) {
      void startNewSessionFor(projectId);
      return;
    }
    const target = sessionById(sessionId);
    if (!target) {
      removeSessionTab(sessionId);
      return;
    }
    openSession(target);
  }

  function runtimeForDraft(projectId: string): ChatRuntime | null {
    const pi = runtimes().find((rt) => rt.projectId === projectId && rt.alive !== false && rt.status !== "stopped" &&
      (rt.key?.startsWith(`pi:${projectId}:__new__:`) || (!rt.sessionId && !rt.sessionFile)) &&
      (!rt.sessionId || !sessionById(rt.sessionId)));
    if (pi) return pi;
    return acpRuntimes().find((acp) => acp.projectId === projectId && acp.alive !== false && acp.status !== "stopped" &&
      (!acp.sessionId || !sessionById(acp.sessionId))) ?? null;
  }

  function collectIdleRuntimeTargets(tabIds: string[]): ChatCloseTarget[] {
    const targets: ChatCloseTarget[] = [];
    const seen = new Set<number>();
    const pushRuntime = (runtimeId: number | null) => {
      if (runtimeId === null || seen.has(runtimeId)) return;
      seen.add(runtimeId);
      targets.push({ runtimeId, onlyIfIdle: true });
    };
    for (const tabId of tabIds) {
      const draftProject = draftTabProject(tabId);
      if (draftProject) {
        clearDraftTool(draftProject);
        const runtime = runtimeForDraft(draftProject);
        if (runtime?.backend === "pi" && !runtime.streaming) pushRuntime(runtime.runtimeId);
        if (
          view() === "new" &&
          activeTab() === tabId &&
          !chat.streaming() &&
          !chat.sending() &&
          !chat.preparing()
        ) {
          pushRuntime(chat.runtimeId());
        }
        continue;
      }
      const rt = runtimeForSession(tabId);
      if (rt) {
        if (!rt.streaming) pushRuntime(rt.runtimeId);
        continue;
      }
      if (
        view() === "session" &&
        selectedSessionId() === tabId &&
        !chat.streaming() &&
        !chat.sending() &&
        !chat.preparing()
      ) {
        pushRuntime(chat.runtimeId());
      }
    }
    return targets;
  }

  function releaseIdleTabRuntimes(targets: ChatCloseTarget[]) {
    if (targets.length === 0) return;
    void Promise.all(targets.map((target) => api.chatClose(target).catch(() => undefined)))
      .then(() => refreshRuntimes());
  }

  function closeSessionTab(sessionId: string) {
    const targets = collectIdleRuntimeTargets([sessionId]);
    removeSessionTab(sessionId);
    releaseIdleTabRuntimes(targets);
  }

  function closeOtherSessionTabs(sessionId: string) {
    const prevTabs = sessionTabIds();
    const next = closeOtherTabsState(prevTabs, pinnedSessionTabIds(), sessionId);
    const removedIds = prevTabs.filter((id) => !next.tabs.includes(id));
    if (removedIds.includes(previewSessionTab()?.id ?? "")) previewSessionTab.set(null);
    const targets = collectIdleRuntimeTargets(removedIds);
    sessionTabIds.set(next.tabs);
    pinnedSessionTabIds.set(next.pinned);
    if (next.tabs.includes(sessionId)) {
      if (selectedSessionId() !== sessionId || view() !== "session") {
        activateSessionTab(sessionId);
      }
    } else if (view() !== "home") {
      goHome();
    }
    releaseIdleTabRuntimes(targets);
  }

  function tabIsRunning(id: string): boolean {
    const projectId = draftTabProject(id);
    const acp = projectId ? null : acpRuntimeForSession(id);
    const runtime = projectId ? runtimeForDraft(projectId) : runtimeForSession(id);
    const requiresAnswer = (rt: ChatRuntime | null) =>
      !!rt?.attention && ["ask", "plan", "permission"].includes(rt.attention.kind);
    const acpRunning = !!acp &&
      (acp.streaming || acp.status === "starting" || acp.status === "streaming" || requiresAnswer(acp));
    // A pre-send ready snapshot cannot disprove a locally submitted ACP turn.
    const turn = acpTurn?.sessionId === id ? acpTurn : null;
    const turnSettled = turn && acp && (acp.updatedAt ?? 0) > turn.startedAt &&
      !acp.streaming && ["ready", "error", "stopped"].includes(acp.status) && !requiresAnswer(acp);
    const draftRunning = runtime && (runtime.streaming || runtime.status === "starting" || requiresAnswer(runtime));
    return projectId
      ? startupSends.has(`new:${projectId}`) || (activeTab() === id && busy()) || !!draftRunning
      : sessionIndicator(id) === "running" || acpRunning || requiresAnswer(runtime) ||
        (!!turn && !turnSettled) || (connectedAcpSessions().has(id) && !acp);
  }

  function tabIsStarted(id: string): boolean {
    if (tabIsRunning(id)) return true;
    const projectId = draftTabProject(id);
    if (projectId) return (activeTab() === id && chat.engineId() !== null) || !!runtimeForDraft(projectId);
    const runtime = runtimeForSession(id);
    return (runtime !== null && runtime.alive !== false && runtime.status !== "stopped") ||
      connectedAcpSessions().has(id) ||
      (activeTab() === id && chat.engineId() !== null && chat.status() !== "stopped");
  }

  function closableSessionTabIds(kind: "idle" | "unstarted"): string[] {
    const pinned = new Set(pinnedSessionTabIds());
    return sessionTabIds().filter((id) => !pinned.has(id) && !tabIsRunning(id) &&
      (kind === "idle" || !tabIsStarted(id)));
  }

  function closeSessionTabsByState(kind: "idle" | "unstarted") {
    // Re-evaluate on selection: a tab may have started while its menu was open.
    const ids = closableSessionTabIds(kind);
    if (!ids.length) return;
    const active = activeTab();
    const fallback = pickFallbackTabAfterClose(sessionTabDisplayOrder(), ids, active);
    const targets = collectIdleRuntimeTargets(ids);
    const next = closeTabsState(sessionTabIds(), pinnedSessionTabIds(), ids);
    if (ids.includes(previewSessionTab()?.id ?? "")) previewSessionTab.set(null);
    sessionTabIds.set(next.tabs);
    pinnedSessionTabIds.set(next.pinned);
    if (active && ids.includes(active)) {
      if (fallback) activateSessionTab(fallback);
      else goHome();
    }
    releaseIdleTabRuntimes(targets);
  }

  function closeAllSessionTabs() {
    const ids = [...sessionTabIds()];
    const active = activeTab();
    if (active && !ids.includes(active)) ids.push(active);
    const targets = collectIdleRuntimeTargets(ids);
    previewSessionTab.set(null);
    sessionTabIds.set([]);
    pinnedSessionTabIds.set([]);
    if (view() !== "home") goHome();
    releaseIdleTabRuntimes(targets);
  }

  function closeNewSessionTab() {
    if (view() !== "new") return;
    const id = activeTab();
    if (!id) return;
    const targets = collectIdleRuntimeTargets([id]);
    removeSessionTab(id);
    releaseIdleTabRuntimes(targets);
  }

  function togglePinSessionTab(sessionId: string) {
    keepSessionTab(sessionId);
    const next = togglePinTabState(sessionTabIds(), pinnedSessionTabIds(), sessionId);
    sessionTabIds.set(next.tabs);
    pinnedSessionTabIds.set(next.pinned);
  }

  function reorderSessionTab(sourceId: string, targetId: string, position: "before" | "after") {
    const next = reorderSessionTabsByDisplayOrder(
      sessionTabIds(),
      pinnedSessionTabIds(),
      tabProject,
      sourceId,
      targetId,
      position,
    );
    if (!next) return;
    keepSessionTab(sourceId);
    sessionTabIds.set(next.tabs);
    pinnedSessionTabIds.set(next.pinned);
  }

  function cycleSessionTab(direction: 1 | -1) {
    const target = cycleSessionTabId(
      sessionTabDisplayOrder(),
      activeTab(),
      direction,
    );
    if (target) activateSessionTab(target);
  }

  function closeActiveSessionTab() {
    if (view() === "new") {
      closeNewSessionTab();
      return;
    }
    const id = selectedSessionId();
    if (view() !== "session" || !id) return;
    if (pinnedSessionTabIds().includes(id)) {
      showToast(tr("已固定的标签页请先取消固定后再关闭"), "info");
      return;
    }
    closeSessionTab(id);
  }

  function selectSession(id: string) {
    plugins.extensions.close("page");
    if (selectedSessionId() === id && liveSessionId() === id) {
      ensureSessionTab(id);
      return;
    }
    if (selectedSessionId() === id && historyStatus() === "ready") {
      ensureSessionTab(id);
      return;
    }
    const session = sessions().find((s) => s.id === id) ?? knownSessions()[id];
    if (!session) return;
    rememberSessions([session]);
    openBrowsingSessionTab(id);
    // 先解除前端旧挂载（停止旧轮询并清空旧引擎标识），但不关闭后端进程，后台可继续生成。
    detachEngine(session.backend === "acp");
    liveSessionId.set(null);
    selectedSessionId.set(id);
    chatSearchOpen.set(false);
    newSessionMode.set(false);
    resetHistory();
    const seq = historySeq;
    chat.error.set("");
    chat.stopping.set(false);
    previewSessionModel(session);
    restoreDraftSelection();

    const startup = startupSends.get(drafts.key());
    if (startup) {
      // 这轮仍持有点击发送时的历史和乐观消息，不能再用一份可能更旧的磁盘历史覆盖它。
      startup();
      historyStatus.set("ready");
      return;
    }
    const owner = projects().find((item) => item.id === session.projectId);
    const ownerReady = !!owner && (owner.exists !== false || owner.kind === "chat");
    const hasFile = !!session.filePath && (session.backend === "pi" || session.source === "pi");
    const acpResumable = session.backend === "acp" && !!session.acpResumable;
    const hasArchive = session.backend === "acp" && !!session.archivePath;
    const submitted = sessionSends().get(id);
    // 只读会话（项目缺失/目录不存在/旧版归档/DSH）不拉起任何引擎；普通历史会话也延迟到用户输入再热启动。
    let historyLoadedAt: number | undefined;

    void (async () => {
      if (!hasFile && !hasArchive && !acpResumable) {
        historyStatus.set("ready");
        const message =
          session.backend === "dsh"
            ? tr("该会话由 DSH 后端保存，当前版本暂不支持读取其历史；可在当前项目新建会话。")
            : session.backend === "acp"
              ? tr("该会话由旧版 PiDeck 的 ACP 后端保存，尚未找到本地归档；可在当前项目新建会话。")
              : tr("该会话来源为 %{source}，当前版本仅支持读取 pi 直连会话与旧版 ACP 归档；可在当前项目新建会话。", { source: session.source || tr("未知") });
        pushNotice(message, "muted");
        return;
      }
      if (hasFile || hasArchive) {
        historyStatus.set("loading");
        try {
          // 读取期间后台也可能已结算，以请求开始时间判断这份历史是否可能过期。
          historyLoadedAt = Date.now();
          selectedHistoryLoadedAt = historyLoadedAt;
          const res = await api.history(session.filePath, HISTORY_PAGE_SIZE, hasArchive ? session.archivePath : undefined, undefined, HISTORY_TURNS);
          if (seq !== historySeq || selectedSessionId() !== id) return;
          applyHistory(res);
        } catch (e) {
          if (seq !== historySeq || selectedSessionId() !== id) return;
          historyStatus.set("error");
          historyError.set(errorMessage(e));
          pushNotice(tr("无法读取会话历史：%{error}", { error: errorMessage(e) }), "danger");
          return;
        }
      } else {
        // 可恢复但尚无本地归档的外部 ACP 会话：延迟到用户输入或发送时再启动 ACP 恢复。
        historyStatus.set("ready");
        pushNotice(tr("该 ACP 会话尚未建立本地归档，输入消息后将自动启动 ACP 运行时并恢复上下文。"), "muted");
      }
      if (seq !== historySeq || selectedSessionId() !== id) return;
      // 仅重挂已连接的运行时；缺少模型快照的旧归档也不能因浏览历史而启动 Agent。
      const existingRuntime = runtimeForSession(id);
      // 切回时不要再开一个进程去抢原来的冷启动。收到发送确认后再接实时快照。
      if (submitted && ownerReady && hasFile) {
        if (sessionSends().get(id) === submitted) {
          chat.preparing.set(true);
          chat.sending.set(true);
          cancelPreparingSend = submitted.cancel;
          timeline.set([...timeline(), submitted.bubble]);
        }
        const sent = await submitted.done;
        if (seq !== historySeq || selectedSessionId() !== id) return;
        cancelPreparingSend = null;
        chat.sending.set(false);
        chat.preparing.set(false);
        timeline.set(timeline().filter((m) => m.id !== submitted.bubble.id));
        if (sent) await attachEngine(session.projectId, session.filePath, null, historyLoadedAt);
      } else if (acpResumable && ownerReady && (connectedAcpSessions().has(id) || acpTurn?.sessionId === id)) {
        await attachEngine(session.projectId, null, session, undefined, true);
        if (seq === historySeq) void pollOnce();
      } else if (existingRuntime && existingRuntime.alive !== false && existingRuntime.status !== "stopped") {
        if (hasFile && ownerReady) {
          await attachEngine(session.projectId, session.filePath, null, historyLoadedAt);
        } else if (acpResumable && ownerReady) {
          await attachEngine(session.projectId, null, session, undefined, true);
        }
      }
      if (seq === historySeq && !busy() && !chat.error() && !chat.retry()) {
        settleGoalTurn(`session:${id}`, timeline());
      }
      if (seq === historySeq && drawerOpen()) {
        refreshFiles();
        void refreshGit();
      }
    })();
  }

  // 同一消息的预览、重新编辑可共用在途读取；按消息 id 匹配，避免流式/刷新替换数组引用后丢弃结果。
  const imageReads = new Map<string, Promise<ChatImage[] | null>>();
  function readImages(message: UiMessage): Promise<ChatImage[] | null> {
    if (message.images?.length) return Promise.resolve(message.images);
    const id = selectedSessionId();
    const seq = historySeq;
    const messageId = message.id;
    const key = `${id ?? ""}:${messageId}`;
    const pending = imageReads.get(key);
    if (pending) return pending;
    const current = () => seq === historySeq && selectedSessionId() === id && timeline().some((row) => row.id === messageId);
    if (!id || !current() || !message.imageCount) return Promise.resolve(null);
    const request = api.messageImages(id, messageId).then((items) => {
      if (!current()) return null;
      if (!items.length) throw new Error(tr("未找到对应的历史图片"));
      // 写回当前 timeline 对应消息，后续直接可点预览不再重复加载。
      const rows = timeline();
      const idx = rows.findIndex((row) => row.id === messageId);
      if (idx >= 0 && !rows[idx].images?.length) {
        const copy = rows.slice();
        copy[idx] = { ...copy[idx], images: items, imageCount: items.length };
        timeline.set(copy);
      }
      return items;
    }).catch((error) => {
      if (current()) showToast(tr("读取图片失败：%{error}", { error: errorMessage(error) }), "danger");
      return null;
    }).finally(() => imageReads.delete(key));
    imageReads.set(key, request);
    return request;
  }

  function gapRow(start: number, end: number): UiMessage {
    return { id: `history-gap:${start}:${end}`, kind: "notice", historyGap: { start, end } };
  }

  async function loadEarlier(offset?: number, gap?: HistoryGap, retry = true): Promise<boolean> {
    if (historyLoadingMore() || !historyHasMore()) return false;
    const session = selectedSession();
    if (!session) return false;
    const archive = session.backend === "acp" ? session.archivePath : undefined;
    if (offset !== undefined && offset >= historyStart()) {
      gap = timeline().find(({ historyGap: g }) => g && offset >= g.start && offset < g.end)?.historyGap;
      if (!gap) return false;
    }
    const start = gap?.start ?? 0;
    const end = gap?.end ?? historyStart();
    if (end <= start) return false;
    let before = end;
    let limit = Math.min(end - start, HISTORY_PAGE_SIZE);
    const index = historyTurns();
    const target = offset === undefined ? -1 : index.findIndex((turn) => turn.offset === offset);
    if (offset !== undefined) {
      if (target < 0) return false;
      // 直接读取目标及其附近的完整轮次，跳过中间区域，保留正在接收增量的尾部。
      before = Math.min(end, offset + 1000);
      for (let i = target + 1; i <= target + HISTORY_TURNS; i++) {
        const next = Math.min(index[i]?.offset ?? end, end);
        if (next - offset > HISTORY_PAGE_SIZE) {
          before = i === target + 1 ? Math.min(before, next) : index[i - 1].offset;
          break;
        }
        before = next;
        if (before === end) break;
      }
      limit = before - offset;
    }
    const seq = historySeq;
    historyLoadingMore.set(true);
    try {
      const initial = timeline();
      const pos = gap ? initial.findIndex(row => row.historyGap === gap) : 0;
      if (pos < 0) return false;
      const rightId = initial[pos + (gap ? 1 : 0)]?.id;
      const boundaryId = before === end ? rightId : index.find(turn => turn.offset === before)?.id;
      const revision = branchRevision;
      const valid = () => seq === historySeq && selectedSessionId() === session.id
        && index === historyTurns() && revision === branchRevision;
      const res = await api.history(session.filePath, limit, archive || undefined, before,
        offset === undefined ? HISTORY_TURNS : undefined, boundaryId);
      if (!valid()) return false;
      const current = timeline();
      const at = gap ? current.findIndex((row) => row.historyGap === gap) : 0;
      if (at < 0 || (!gap && end !== historyStart())) return false;
      const from = Math.max(start, res.start);
      const page = res.items.slice(from - res.start);
      const existing = new Set(current.map(row => row.id));
      const duplicate = page.some(({ id }) => {
        if (existing.has(id)) return true;
        existing.add(id);
        return false;
      });
      if (res.cursorMismatch || page.length !== before - from || !page.length
        || (target >= 0 && page[0].id !== index[target].id)
        || (boundaryId && res.boundaryId !== boundaryId)
        || (revision && revision !== res.branchRevision)
        || duplicate) {
        // 切分支或重写历史时，旧索引与缺口一起失效。不能覆盖正在追加的实时回复。
        const idle = () => !chat.streaming() && !chat.sending() && !chat.preparing();
        if (!retry || !idle()) throw new Error(tr("会话正在更新，请稍后重试"));
        const fresh = await api.history(session.filePath, HISTORY_PAGE_SIZE, archive || undefined, undefined, HISTORY_TURNS);
        if (!valid() || current !== timeline() || !idle()) return false;
        applyHistory(fresh, true);
        const wanted = target >= 0 ? index[target].id : rightId;
        const relocated = fresh.earlierTurns?.find(turn => turn.id === wanted);
        if (relocated || (target < 0 && fresh.hasMore && fresh.items[0]?.id === wanted)) {
          historyLoadingMore.set(false);
          return await loadEarlier(relocated?.offset, undefined, false);
        }
        showToast(tr("会话内容已更新，已重新加载最新消息"), "info");
        return true;
      }
      const rows = page.map(toUiMessage);
      if (gap && from > start) rows.unshift(gapRow(start, from));
      if (before < end) rows.push(gapRow(before, end));
      const next = [...current.slice(0, at), ...rows, ...current.slice(at + (gap ? 1 : 0))];
      if (!gap) historyStart.set(from);
      timeline.set(next);
      historyHasMore.set(historyStart() > 0 || next.some((row) => !!row.historyGap));
      return true;
    } catch (e) {
      if (seq === historySeq) showToast(tr("加载更早消息失败：%{error}", { error: errorMessage(e) }), "danger");
      return false;
    } finally {
      if (seq === historySeq) historyLoadingMore.set(false);
    }
  }

  /** 从侧边栏项目树或全局搜索直接进入指定会话：必要时切换项目，但不闪回项目总览页。 */
  function openSession(session: Session) {
    rememberSessions([session]);
    ensureProjectExpanded(session.projectId, false);
    const projectChanged = selectedProjectId() !== session.projectId;
    if (projectChanged) {
      stashTerminal(selectedProjectId());
      resetWatchBaseline();
      selectedProjectId.set(session.projectId);
      selectedSessionId.set(null);
      newSessionMode.set(false);
      liveSessionId.set(null);
      resetHistory();
      historyStatus.set("idle");
      detachEngine();
      resetProjectPanels();
      const cached = projectSessions()[session.projectId];
      const seed = cached && cached.length > 0
        ? (cached.some((item) => item.id === session.id) ? cached : [session, ...cached])
        : [session];
      sessions.set(seed);
      sessionTotal.set(seed.length);
      sessionStatus.set("ready");
      void loadSessionsFor(session.projectId, true);
      if (drawerOpen()) refreshProjectPanels();
      void pollWatch();
      if (drawerOpen() && drawerTab() === "terminal") void ensureTerminal();
    } else if (!sessions().some((item) => item.id === session.id)) {
      sessions.set([session, ...sessions()]);
      sessionTotal.set(sessionTotal() + 1);
    }
    persistSidebarState();
    selectSession(session.id);
  }

  /** 从全局搜索结果进入会话：切换并清空搜索词。 */
  function openSearchSession(session: Session) {
    setSearchQuery("");
    openSession(session);
  }

  // ---------- chat actions ----------
  function imageError(model = chat.model(), models = chat.models(), acp = usesAcp(), supportsImages = chat.supportsImages()) {
    // 未启动时先保留附件，握手后与发送前再检查能力。
    if (acp) return supportsImages === false ? tr("当前 ACP 工具未声明支持图片，请切换支持图片的工具") : "";
    const supports = model?.supportsImages ?? models.find((m) => m.id === model?.id && m.provider === model.provider)?.supportsImages;
    return supports === false ? tr("当前模型不支持图片，请切换模型") : "";
  }

  function canSubmit(text: string, attached: ChatImage[]) {
    if (!usesAcp()) {
      const session = selectedSession();
      const provider = modelChoice?.provider || branchModel?.provider || session?.provider || chat.model()?.provider;
      if (provider && unavailableProviders().includes(provider)) {
        showToast(tr("密钥分组已停用或删除，请重新选择模型"), "danger");
        return false;
      }
      if (!modelChoice && (session ? ambiguousHistory : ambiguousDefault)) {
        showToast(tr("存在多个同名模型，请先选择供应商和分组"), "danger");
        return false;
      }
    }
    if (!attached.length) return !!text;
    const error = text.startsWith("/") ? tr("斜杠命令不能携带图片") : imageError();
    if (error) showToast(error, "danger");
    return !error;
  }

  /** 用户开始在输入框键入内容或粘贴图片时触发热加载预启动（同一会话/草稿默认只自动预热一次；显式点击可传 force=true 重试）。 */
  function warmupEngine(force = false) {
    // 新建 ACP 会话只保留草稿选择；真正发送时由 send() 直接 attachEngine。
    if (usesAcp() && view() !== "session" && chat.engineId() === null && !startupSends.has(drafts.key())) return;
    const sessionId = selectedSessionId();
    if (sessionId) keepSessionTab(sessionId);
    if (chat.engineId() !== null || chat.preparing() || startupSends.has(drafts.key())) return;
    const projectId = selectedProjectId();
    if (!projectId || !selectedProjectReady()) return;
    let targetFile: string | null = null;
    let targetAcp: Session | null = null;
    if (view() === "session") {
      if (historyStatus() === "loading") return;
      const session = selectedSession();
      const piOk = !!session && (session.backend === "pi" || session.source === "pi") && !!session.filePath;
      const acpOk = !!session && session.backend === "acp" && !!session.acpResumable;
      if (!piOk && !acpOk) return;
      if (acpOk && session) targetAcp = session;
      else targetFile = session?.filePath ?? null;
    }
    const wKey = `${view()}|${projectId}|${targetAcp?.id ?? targetFile ?? "new"}`;
    if (!force && warmupAttemptedKey === wKey) return;
    warmupAttemptedKey = wKey;
    void attachEngine(projectId, targetFile, targetAcp, selectedHistoryLoadedAt);
  }

  async function handleGoalSlashCommand(goalCmd: GoalSlashCommand) {
    switch (goalCmd.action) {
      case "open":
        openGoalDialog();
        return;
      case "start":
        await startGoal({ goal: goalCmd.goal });
        return;
      case "pause":
        if (!currentGoal()) showToast(tr("当前会话没有正在进行的目标"), "info");
        else await pauseGoal();
        return;
      case "resume":
        if (!currentGoal()) showToast(tr("当前会话尚未设置目标，输入 /goal <目标> 开始"), "info");
        else await resumeGoal();
        return;
      case "restart":
        if (!currentGoal()) showToast(tr("当前会话尚未设置目标"), "info");
        else await restartGoal();
        return;
      case "complete":
        if (!currentGoal()) showToast(tr("当前会话尚未设置目标"), "info");
        else await completeGoal(goalCmd.summary);
        return;
      case "clear":
        if (!currentGoal()) showToast(tr("当前会话尚未设置目标"), "info");
        else await clearGoal();
        return;
      case "status": {
        const g = currentGoal();
        if (!g) showToast(tr("当前会话尚未设置目标"), "info");
        else showToast(tr("目标：%{goal} · 第 %{turns} 轮", { goal: g.goal.slice(0, 40), turns: `${g.turns}${g.maxTurns > 0 ? `/${g.maxTurns}` : ""}` }), "info");
        return;
      }
    }
  }

  async function send(recalled?: string) {
    const keepId = selectedSessionId();
    if (keepId) keepSessionTab(keepId);
    // 普通消息在第一次 await 前就要接管草稿和发送锁，避免重读下一条输入。
    const goalCmd = parseGoalSlashCommand(recalled ?? draft());
    if (goalCmd) {
      if (recalled === undefined) draft.set("");
      return handleGoalSlashCommand(goalCmd);
    }
    const modeCommand = (recalled ?? draft()).trim().toLowerCase();
    if (modeCommand === "/normal" || modeCommand === "/plan") {
      if (recalled === undefined) draft.set("");
      if (usesAcp()) {
        showToast(tr("常规与计划模式仅适用于 pi 会话"), "info");
        return;
      }
      return switchMode(modeCommand === "/plan" ? "plan" : "normal");
    }
    if (view() === "home" && startupSends.has(drafts.key())) void startNewSession();
    if ((chat.streaming() || chat.sending() || chat.compacting()) && !chat.stopping() && !chat.permission()) {
      const original = recalled ?? draft();
      const text = original.trim();
      const attached = recalled === undefined ? images() : [];
      if (!canSubmit(text, attached)) return;
      if (text.startsWith("/")) {
        showToast(chat.compacting() ? tr("命令不能排队，请等压缩结束后再发送") : tr("命令不能排队，请等当前回复结束后再发送"), "info");
        return;
      }
      if (!queued().length) queuePaused.set(turnBlocked);
      drafts.enqueue(original, attached);
      if (recalled === undefined) drafts.clear();
      return;
    }
    await dispatchMessage(undefined, recalled);
  }

  function editQueued(id: number, editingText: string | undefined) {
    const item = queued().find((row) => row.id === id);
    if (!item || item.submitting) return;
    if (interrupt?.id === id) clearInterrupt();
    drafts.updateQueued(id, { editingText });
  }

  function saveQueued(id: number) {
    const item = queued().find((row) => row.id === id);
    if (!item || item.submitting || item.editingText === undefined) return;
    const text = item.editingText.trim();
    if (text.startsWith("/") || (!text && !item.images.length)) {
      showToast(text ? tr("命令不能排队") : tr("消息不能为空"), "info");
      return;
    }
    drafts.updateQueued(id, { text: item.editingText, editingText: undefined });
  }

  const queueTarget = () => usesAcp() ? chat.engineId() : chat.runtimeId();
  const canInterruptQueue = () => chat.streaming() && queueTarget() !== null && !chat.sending() &&
    !chat.preparing() && !chat.stopping() && !chat.compacting() && !chat.permission() && !chat.dialog() &&
    !chat.retry() && !interrupt && !queued().some((row) => row.submitting);

  function setQueueMode(id: number, mode: NonNullable<QueuedMessage["mode"]>) {
    const item = queued().find((row) => row.id === id);
    if (usesAcp() || !item || item.submitting || item.editingText !== undefined) return;
    if (interrupt?.id === id) clearInterrupt();
    drafts.updateQueued(id, { mode });
  }

  const nextSteering = () => usesAcp() ? undefined : queued().find((row) => row.mode === "steer");
  const nextQueued = () => nextSteering() ?? queued()[0];
  const canResumeQueue = () => !interrupt && !chat.stopping() && !chat.permission() && !chat.dialog() && !chat.retry() &&
    !queued().some((row) => row.submitting) && nextQueued()?.editingText === undefined;

  // 仍在生成正文时留在本地可改可撤。工具阶段交给 pi，未经过工具阶段则在正常结算时优先发。
  let steeringWindow: "waiting" | "open" | "sent" = "waiting";
  async function sendSteering() {
    const item = nextSteering();
    const engine = chat.runtimeId();
    if (!item || item.editingText !== undefined || engine === null || !canInterruptQueue() || selectionChange) return;
    const text = item.text.trim();
    if (text.startsWith("/") || !canSubmit(text, item.images)) {
      blockQueue();
      return;
    }
    const seq = openSeq;
    steeringWindow = "sent";
    drafts.updateQueued(item.id, { submitting: true });
    try {
      const result = await api.chatSend(text, item.images.length ? item.images : undefined, engine, "pi", "steer");
      if (!result.ok) throw new Error(tr("插入消息失败"));
      drafts.finishSubmission(item.id, true);
      if (seq !== openSeq) return;
      if (!queuePaused() && !busy() && chat.status() === "ready" && !chat.retry()) void resumeQueue();
    } catch (error) {
      drafts.finishSubmission(item.id, false);
      if (seq !== openSeq) return;
      blockQueue();
      showToast(errorMessage(error), "danger");
    }
  }

  // 停止确认和原轮结算可能乱序。期间仍允许撤回或修改，不能沿用点击时的内容。
  function sendAfterInterrupt() {
    if (!interrupt?.acknowledged || !interrupt.settled) return;
    const id = interrupt.id;
    clearInterrupt();
    const item = queued().find((row) => row.id === id);
    if (item && item.editingText === undefined && !busy() && chat.status() === "ready" && !chat.retry()) void dispatchMessage(item);
  }

  async function interruptQueued(id: number) {
    const item = queued().find((row) => row.id === id);
    const engine = queueTarget();
    if (!item || item.editingText !== undefined || engine === null || !canInterruptQueue()) return;
    const text = item.text.trim();
    if (text.startsWith("/") || !canSubmit(text, item.images)) return;
    const seq = openSeq;
    const request = { id, acknowledged: false, settled: false };
    interrupt = request;
    queuePaused.set(true);
    chat.stopping.set(true);
    try {
      const result = await (usesAcp() ? api.chatAbort(undefined, engine) : api.chatAbort(engine));
      if (seq !== openSeq) return;
      if (!result.ok) throw new Error(tr("未能停止当前回复"));
      if (interrupt !== request) return;
      interrupt.acknowledged = true;
      sendAfterInterrupt();
    } catch (error) {
      if (seq !== openSeq) return;
      chat.stopping.set(false);
      blockQueue();
      showToast(errorMessage(error), "danger");
    }
  }

  async function resumeQueue() {
    const item = nextQueued();
    if (!item || !canResumeQueue()) {
      if (item?.editingText !== undefined) queuePaused.set(true);
      return;
    }
    if (busy()) {
      queuePaused.set(false);
      turnBlocked = false;
      return;
    }
    queuePaused.set(true);
    await dispatchMessage(item);
  }

  async function dispatchMessage(
    item?: QueuedMessage,
    recalled?: string,
    options?: { internalGoal?: boolean },
  ) {
    if (switchingMode()) return;
    const rejectDestination = (reason: string) => {
      const key = goalOwnerKey();
      if (options?.internalGoal && key) pauseGoalWithReason(key, reason);
      else showToast(reason, "danger");
    };
    const original = item?.text ?? recalled ?? draft();
    const attached = item?.images ?? (recalled === undefined ? images() : []);
    const text = original.trim();
    if (!canSubmit(text, attached)) {
      if (item) blockQueue();
      return;
    }
    const compactMatch = text.match(/^\/compact(?:\s+([\s\S]*))?$/);
    if (compactMatch) {
      if (view() === "home") {
        showToast(tr("请先打开一个 pi 会话或直接开始对话，再压缩上下文"), "info");
        return;
      }
      if (usesAcp()) {
        showToast(tr("当前 ACP 会话不支持本地上下文压缩"), "danger");
        return;
      }
    }
    if (!compactMatch && !options?.internalGoal) {
      // 当目标处于阻塞状态时，用户主动发送回复默认视为解除阻塞并继续推进目标。
      const activeKey = goalOwnerKey();
      const blockedGoal = activeKey ? goals()[activeKey] : null;
      if (activeKey && blockedGoal?.status === "blocked") {
        setGoalForKey(activeKey, transitionGoalResume(blockedGoal));
      }
    }
    const projectId = selectedProjectId();
    const selectedProject = projects().find((item) => item.id === projectId);
    if (!projectId || !selectedProject) {
      rejectDestination(view() === "session" ? tr("所属项目已不在当前工作区，当前会话只读") : tr("请先选择项目"));
      return;
    }
    if (selectedProject.exists === false && selectedProject.kind !== "chat") {
      rejectDestination(tr("项目目录不存在，无法发送消息"));
      return;
    }
    if (sendBlocked()) return;
    if (view() === "session" && historyStatus() === "loading") {
      showToast(tr("会话历史正在加载，请稍后再发送"), "info");
      return;
    }
    if (text === "/new") {
      if (recalled === undefined) draft.set("");
      await startNewSession();
      return;
    }
    let targetFile: string | null = null;
    let targetAcp: Session | null = null;
    if (view() === "session") {
      const session = selectedSession();
      const piOk = !!session && (session.backend === "pi" || session.source === "pi") && !!session.filePath;
      const acpOk = !!session && session.backend === "acp" && !!session.acpResumable;
      if (!piOk && !acpOk) {
        rejectDestination(tr("该会话不可续聊，请新建会话"));
        return;
      }
      if (acpOk && session) targetAcp = session;
      else targetFile = session?.filePath ?? null;
    } else if (view() === "home") {
      // 首页直接输入时切到新会话视图；若热加载已在途则直接复用，不打断预热进程。
      draftOwners.delete(projectId);
      ensureSessionTab(draftTabId(projectId));
      newSessionMode.set(true);
      selectedSessionId.set(null);
      chatSearchOpen.set(false);
      liveSessionId.set(null);
      historyStatus.set("ready");
    }

    const owner = drafts.key();
    const destination = { projectId, sessionId: selectedSessionId() };
    if (item) {
      drafts.remove(item.id);
      queuePaused.set(false);
    } else if (recalled === undefined) drafts.clear();
    turnBlocked = false;
    goalTurnError = "";
    if (!compactMatch) {
      clearGoalContinueTimer();
      pendingGoalSettlement = false;
    }
    sendSeq++;
    if (compactMatch) manualCompacting.set(true);
    else chat.sending.set(true);
    if (pollTimer !== undefined) ensurePolling();
    const localId = `local-${sendSeq}-${Date.now()}`;
    const attempt = { localId, owner, original, images: attached, item, confirmed: false };
    const bubble: UiMessage = {
      id: localId, renderKey: localId, kind: "user", text,
      images: attached.length ? attached : undefined,
      imageCount: attached.length || undefined, timestamp: Date.now(),
    };
    if (!compactMatch) {
      pendingSend = attempt;
      chatSearchOpen.set(false);
      timeline.set([...timeline(), bubble]);
      chat.lastSend.set({ seq: sendSeq, key: localId });
    }

    // attachEngine 可能同步开启新一代挂载，必须在调用后、await 前记录它。
    const opening = attachEngine(projectId, targetFile, targetAcp, selectedHistoryLoadedAt);
    let seq = openSeq;
    const job = !compactMatch && !options?.internalGoal ? engineOpening : null;
    const selectionAtSend = engineOpening ? null : selectionChange;
    const key = openKey;
    const acp = usesAcp();
    const first = view() === "new" && !compactMatch ? firstTurn(projectId) : null;
    const messages = timeline();
    const preview = chat.model();
    const desired = acp ? null : modelChoice;
    const thinking = acp ? null : pendingThinkingSelection;
    let cancelled = false;
    let submitted = false;
    const clearPendingBubble = () => {
      if (compactMatch) return;
      if (pendingSend === attempt) pendingSend = null;
      if (chat.lastSend()?.key === localId) chat.lastSend.set(null);
      timeline.set(timeline().filter((m) => m.id !== localId));
    };
    const sendingGoal = currentGoal();
    const restore = (reason = "") => {
      if (attempt.confirmed) return;
      if (cancelPreparingSend === cancelSend) cancelPreparingSend = null;
      if (options?.internalGoal) {
        const key = attempt.owner.replace(/^new:/, "draft:");
        if (sendingGoal && goals()[key]?.resumedAt === sendingGoal.resumedAt && goals()[key]?.id === sendingGoal.id) {
          pauseGoalWithReason(key, reason || (seq === openSeq && chat.error()) || "目标消息未能发送，请检查会话后继续");
        }
      } else if (item) {
        drafts.requeue(attempt.owner, item);
      } else {
        drafts.restore(attempt.owner, original, attached);
      }
      if (seq !== openSeq && pendingSend !== attempt) return;
      if (seq !== openSeq) chat.preparing.set(false);
      blockQueue();
      if (compactMatch) {
        if (submitted) runtimeCompacting.set(false);
        manualCompacting.set(false);
        chat.stopping.set(false);
      } else chat.sending.set(false);
      clearPendingBubble();
    };
    // 暖运行时没有启动 job，也要在首次 await 前保留原会话快照，不能从新前台补读。
    const sessionId = targetFile && !item && !options?.internalGoal && !text.startsWith("/") ? selectedSessionId() : null;
    const backend = acp ? "acp" : "pi";
    const readyRuntime = chat.runtimeId() ?? chat.engineId();
    const readyAtSend: ChatOpenResponse | undefined = sessionId && !job && readyRuntime !== null ? {
      reused: true, engineId: readyRuntime, runtimeId: readyRuntime, cursor: chat.cursor(), events: [], models: chat.models(),
      state: { status: chat.status(), streaming: chat.streaming(), error: chat.error(),
        sessionId, sessionFile: targetFile, model: runtimeModel, thinkingLevel: chat.thinkingLevel() },
    } : undefined;
    let resolveSend!: (sent: boolean) => void;
    const sessionSend: SessionSend | null = sessionId ? {
      bubble, cancel: cancelSend,
      done: new Promise<boolean>((resolve) => { resolveSend = resolve; }),
    } : null;
    if (sessionId && sessionSend) sessionSends.set(new Map(sessionSends()).set(sessionId, sessionSend));
    let accepted = false;
    function finishSubmission(sent: boolean) {
      if (!sessionId || !sessionSend || sessionSends().get(sessionId) !== sessionSend) return;
      const next = new Map(sessionSends());
      next.delete(sessionId);
      sessionSends.set(next);
      resolveSend(sent);
      if (seq !== openSeq && sent) void refreshRuntimes();
    }
    function cancelSend() {
      if (cancelled || attempt.confirmed) return;
      cancelled = true;
      if (job) startupSends.delete(owner);
      restore();
      finishSubmission(false);
    }
    cancelPreparingSend = cancelSend;
    let release: (() => void) | undefined;
    const barrier = job ? new Promise<void>((resolve) => { release = resolve; }) : null;
    if (job) {
      job.committed = true;
      switchingFrom = barrier;
      const history = { branchRevision, start: historyStart(), more: historyHasMore(), turns: historyTurns(), stats: historyStats(), todos: todos() };
      const lastSend = chat.lastSend();
      startupSends.set(owner, () => {
        pendingSend = attempt;
        chat.lastSend.set(lastSend);
        chat.preparing.set(true);
        chat.sending.set(true);
        if (!submitted) cancelPreparingSend = cancelSend;
        timeline.set(messages);
        branchRevision = history.branchRevision;
        historyStart.set(history.start);
        historyHasMore.set(history.more);
        historyTurns.set(history.turns);
        historyStats.set(history.stats);
        todos.set(history.todos);
        chat.model.set(preview);
      });
    }
    const resumeOrigin = () => {
      if (!job?.result || seq === openSeq || pendingSend !== attempt) return;
      // 切回发生在启动或写入期间：复用原游标，不重开、不漏首批事件。
      seq = openSeq;
      if (first) first.seq = seq;
      bindEngine(job.result, acp);
      attachedKey = key;
      attachedProject = projectId;
      chat.preparing.set(false);
      ensurePolling();
    };
    try {
      let opened = await opening;
      // 已预热时，选择请求可能在上面一次 await 中刚好失败，不能自动重试后继续发送。
      if (opened && selectionAtSend) opened = await selectionAtSend;
      while (opened && !cancelled && seq === openSeq && !chat.streaming()) {
        const changing = syncSelection();
        if (!changing) break;
        opened = await changing;
      }
      if (cancelled) return;
      // openSeq 只决定能否写前台；已提交的冷启动消息仍归发起时的运行时。
      if (seq !== openSeq && job?.error) throw new Error(job.error);
      let detached = seq !== openSeq ? job?.result ?? (opened ? readyAtSend : undefined) : undefined;
      if (detached?.state.streaming && !text.startsWith("/")) {
        if (pendingSend !== attempt) {
          drafts.requeue(attempt.owner, item ?? { text: original, images: attached });
          void refreshRuntimes();
          return;
        }
        resumeOrigin();
        blockQueue();
        if (detached.liveMessages) {
          timeline.set(mergeLiveTurnMessages(timeline(), detached.liveMessages));
          reattachedLive = true;
        } else reattachedStreaming = !acp;
        detached = undefined;
        opened = true;
      }
      if (detached) {
        if (detached.state.streaming || detached.state.status !== "ready") {
          throw new Error(detached.state.error || tr("原会话尚未就绪，消息已退回草稿"));
        }
        if (desired && !sameModel(detached.state.model ?? null, desired)) {
          const changed = await api.chatSetModel(desired.provider, desired.id, acp ? undefined : detached.runtimeId ?? detached.engineId);
          detached.state = { ...detached.state, ...checkedModelState(changed, desired) };
        }
        if (!cancelled && thinking && detached.state.thinkingLevel !== thinking) {
          const changed = await api.chatSetThinking(thinking, acp ? undefined : detached.runtimeId ?? detached.engineId);
          if (!changed.ok) throw new Error(changed.state.error || tr("切换思考强度失败"));
          detached.state = { ...detached.state, ...changed.state };
        }
        if (cancelled) return;
        if (!first) draftSelections.delete(owner);
      } else if (!opened || seq !== openSeq || chat.stopping()) {
        restore();
        return;
      }
      if (cancelPreparingSend === cancelSend) cancelPreparingSend = null;
      if (!detached && (chat.streaming() || runtimeCompacting())) {
        if (!compactMatch && !text.startsWith("/") && !chat.permission()) {
          chat.sending.set(false);
          clearPendingBubble();
          if (!item && !queued().length) queuePaused.set(turnBlocked);
          drafts.requeue(attempt.owner, item ?? { text: original, images: attached });
          showToast(runtimeCompacting() ? tr("正在压缩上下文，消息已加入排队") : tr("当前会话正在回复，消息已加入排队"), "info");
          return;
        }
        restore();
        return;
      }
      if (compactMatch) {
        submitted = true;
        const res = await api.chatCompact(compactMatch[1]?.trim() || undefined);
        if (!res.ok) throw new Error(res.state?.error || tr("未完成压缩"));
        if (seq !== openSeq) return;
        if (res.state) applyChatState(res.state);
        else runtimeCompacting.set(false);
        manualCompacting.set(false);
        chat.stopping.set(false);
        showToast(tr("上下文压缩已完成"), "success");
        void reloadSelectedHistory();
        if (!queuePaused() && queued().length) void resumeQueue();
        return true;
      } else {
        const error = attached.length && (detached ? imageError(detached.state.model ?? null, detached.models, acp, detached.state.supportsImages) : imageError());
        if (error) throw new Error(error);
        const targetRuntime = detached ? detached.runtimeId ?? detached.engineId : chat.runtimeId() ?? chat.engineId();
        if (targetRuntime == null) throw new Error(tr("未找到原会话运行时"));
        if (first) {
          first.id = detached ? detached.state.sessionId ?? null : chat.sessionId();
          first.file = detached ? detached.state.sessionFile ?? null : chat.sessionFile();
          first.model = detached ? detached.state.model ?? first.model : chat.model();
          first.runtimeId = acp ? null : targetRuntime;
        }
        const acpId = targetAcp?.id ?? (first?.runtimeId === null ? first.id : null);
        const turn = acpId ? { sessionId: acpId, engineId: targetRuntime, cursor: detached?.cursor ?? chat.cursor(), startedAt: Date.now(), messages } : null;
        submitted = true;
        if (sessionSend) sessionSend.cancel = null;
        const result = await api.chatSend(text, attached.length ? attached : undefined, targetRuntime, backend);
        if (!result.ok) throw new Error(tr("消息未发送"));
        accepted = true;
        if (first && result.disposition !== "handled") draftSelections.delete(owner);
        resumeOrigin();
        if (job && seq !== openSeq) void refreshRuntimes();
        if (result.disposition === "handled") {
          if (seq === openSeq && pendingSend === attempt) {
            clearPendingBubble();
            chat.sending.set(false);
            await pollOnce();
            if (seq === openSeq && !queuePaused() && queued().length) void resumeQueue();
          }
          return;
        }
        if (turn && (job || pendingSend === attempt)) {
          // ACP 成功写入后已产生 agent_start / assistant_start，不会再回送 user_message。
          acpTurn = turn;
          connectedAcpSessions.set(new Map(connectedAcpSessions()).set(turn.sessionId, turn.engineId));
          attempt.confirmed = true;
          if (seq === openSeq) void pollOnce();
        }
        if (first) {
          publishFirstTurn(first);
          if (!turn && (seq === openSeq || !first.id || !first.file)) void syncAndAdoptNewSession(first);
        }
      }
    } catch (e) {
      const stopped = compactMatch && seq === openSeq && chat.stopping();
      if (!cancelled) restore(errorMessage(e));
      if (!cancelled && sessionId && seq !== openSeq && !attempt.confirmed) markSessionFailed(sessionId);
      if (stopped) showToast(tr("已取消上下文压缩"), "info");
      else if (!cancelled && (seq === openSeq || job) && !attempt.confirmed) showToast(compactMatch ? tr("压缩上下文失败：%{error}", { error: errorMessage(e) }) : errorMessage(e), "danger", destination);
    } finally {
      finishSubmission(accepted || attempt.confirmed);
      if (job) {
        if (!cancelled) startupSends.delete(owner);
        if (switchingFrom === barrier) switchingFrom = null;
        release?.();
      }
    }
  }

  function hasLiveAgent(sessionId: string): boolean {
    if (connectedAcpSessions().has(sessionId) || runtimeForSession(sessionId) || sessionSends().has(sessionId)) return true;
    if (selectedSessionId() !== sessionId || view() !== "session") return false;
    return (
      chat.preparing() ||
      chat.engineId() !== null ||
      chat.status() === "ready" ||
      chat.status() === "streaming"
    );
  }

  /** 关闭指定会话的 Agent 运行时；只影响该会话，不波及后台其他会话。 */
  async function closeSessionRuntime(session: Session | null): Promise<void> {
    if (session) sessionSends().get(session.id)?.cancel?.();
    if (session?.backend === "acp") {
      await api.chatClose({ backend: "acp", sessionId: session.id });
      const next = new Map(connectedAcpSessions());
      next.delete(session.id);
      connectedAcpSessions.set(next);
      if (acpTurn?.sessionId === session.id) acpTurn = null;
      return;
    }
    const runtime = session ? runtimeForSession(session.id) : null;
    if (runtime) {
      await api.chatClose({ runtimeId: runtime.runtimeId }).catch(() => undefined);
      return;
    }
    if (session && selectedSessionId() === session.id && view() === "session") {
      if (chat.runtimeId() !== null) {
        await api.chatClose({ runtimeId: chat.runtimeId()! }).catch(() => undefined);
      } else if (chat.engineId() !== null) {
        // ACP 或旧后端单例：关闭当前激活引擎，不触碰 pi 后台运行时。
        await api.chatClose().catch(() => undefined);
      }
    }
  }

  async function stopSession(session: Session): Promise<void> {
    const sessionGoal = goals()[`session:${session.id}`];
    if (sessionGoal?.status === "active") {
      setGoalForKey(`session:${session.id}`, transitionGoalPause(sessionGoal, "已手动停止会话，目标已暂停"));
    }
    if (selectedSessionId() === session.id && view() === "session") {
      await stop(true);
      void refreshRuntimes();
      return;
    }
    const cancel = sessionSends().get(session.id)?.cancel;
    if (cancel) {
      cancel();
      return;
    }
    let runtime = runtimeForSession(session.id);
    if (!runtime) {
      await refreshRuntimes();
      runtime = runtimeForSession(session.id);
    }
    if (!runtime || !runtime.streaming) return;
    try {
      await api.chatAbort(runtime.runtimeId);
      showToast(tr("已向后台会话发送停止指令"), "info");
      void refreshRuntimes();
    } catch (e) {
      showToast(tr("停止后台会话失败：%{error}", { error: errorMessage(e) }), "danger");
    }
  }

  function canRestartAgent(session?: Session | null): boolean {
    const target = session !== undefined ? session : view() === "session" ? selectedSession() : null;
    if (target) {
      if (target.backend === "dsh") return false;
      if (target.backend === "acp" && !target.acpResumable) return false;
      return true;
    }
    return view() === "new" && !!selectedProjectId();
  }

  async function restartAgent(session?: Session | null): Promise<boolean> {
    if (chat.restarting()) return false;
    const explicit = session !== undefined ? session : null;
    const isCurrentSession =
      (!explicit && (view() === "session" || view() === "new")) ||
      (!!explicit && view() === "session" && selectedSessionId() === explicit.id);

    if (!isCurrentSession && explicit) {
      if (!canRestartAgent(explicit)) {
        showToast(tr("该会话为只读归档，不支持重启 Agent"), "info");
        return false;
      }
      keepSessionTab(explicit.id);
      const runtime = runtimeForSession(explicit.id);
      if (runtime?.streaming) {
        await api.chatAbort(runtime.runtimeId).catch(() => undefined);
      }
      await closeSessionRuntime(explicit);
      clearSessionStatus(explicit.id);
      try {
        const isAcp = explicit.backend === "acp";
        if (switchingFrom) await switchingFrom;
        if (isAcp) acpTurn = null;
        await api.chatOpen(explicit.projectId, isAcp ? undefined : explicit.filePath || undefined, isAcp
          ? {
              backend: "acp",
              sessionId: explicit.id,
              ...(explicit.acpToolId ? { acpToolId: explicit.acpToolId } : {}),
            }
          : { backend: "pi" });
        await refreshRuntimes();
        showToast(tr("已重启 Agent"), "success");
        return true;
      } catch (e) {
        markSessionFailed(explicit.id);
        await refreshRuntimes();
        showToast(tr("重启 Agent 失败：%{error}", { error: errorMessage(e) }), "danger");
        return false;
      }
    }

    const active = view() === "session" ? selectedSession() : null;
    const projectId = active?.projectId ?? selectedProjectId();
    if (!projectId) {
      showToast(tr("请先选择项目或会话"), "info");
      return false;
    }
    if (active && !canRestartAgent(active)) {
      showToast(tr("该会话为只读归档，不支持重启 Agent"), "info");
      return false;
    }

    const prevModel = chat.model();
    const prevThinking = chat.thinkingLevel();
    const prevHistoryLoadedAt = selectedHistoryLoadedAt;
    chat.restarting.set(true);
    try {
      if (chat.streaming() || chat.sending()) {
        const targetRuntime = chat.runtimeId() ?? undefined;
        await (targetRuntime !== undefined ? api.chatAbort(targetRuntime) : api.chatAbort()).catch(() => undefined);
      }
      if (active) {
        await closeSessionRuntime(active);
      } else if (chat.runtimeId() !== null) {
        await api.chatClose({ runtimeId: chat.runtimeId()! }).catch(() => undefined);
      } else if (chat.engineId() !== null) {
        await api.chatClose().catch(() => undefined);
      }
      const isAcp = active ? active.backend === "acp" : usesAcp();
      detachEngine(isAcp);
      selectedHistoryLoadedAt = prevHistoryLoadedAt;
      if (prevModel) {
        chat.model.set(prevModel);
        modelChoice = prevModel;
      }
      if (prevThinking) {
        chat.thinkingLevel.set(prevThinking);
        pendingThinkingSelection = prevThinking;
      }
      if (active) {
        clearSessionStatus(active.id);
      } else {
        newSessionCompleted.set(false);
      }
      const ok = await attachEngine(
        projectId,
        active && !isAcp ? active.filePath || null : null,
        isAcp ? active : null,
        active ? prevHistoryLoadedAt : undefined,
      );
      await refreshRuntimes();
      if (ok) {
        showToast(tr("已重启 Agent"), "success");
      } else {
        showToast(tr("重启 Agent 失败：%{error}", { error: chat.error() || tr("引擎未能启动") }), "danger");
      }
      return ok;
    } catch (e) {
      showToast(tr("重启 Agent 失败：%{error}", { error: errorMessage(e) }), "danger");
      return false;
    } finally {
      chat.restarting.set(false);
    }
  }

  async function compactContext(customInstructions?: string): Promise<boolean> {
    const command = customInstructions?.trim() ? `/compact ${customInstructions.trim()}` : "/compact";
    return (await dispatchMessage(undefined, command)) === true;
  }

  async function closeAgent(session: Session): Promise<void> {
    if (!hasLiveAgent(session.id)) return;
    const seq = openSeq;
    await closeSessionRuntime(session);
    if (seq === openSeq && selectedSessionId() === session.id) {
      detachEngine();
      if (liveSessionId() === session.id) liveSessionId.set(null);
    }
    clearSessionStatus(session.id);
    await refreshRuntimes();
    showToast(tr("已关闭 Agent，会话记录保留"), "success");
  }

  async function releaseIdleAgents(keepActive = false): Promise<number> {
    try {
      const res = await api.chatClose({ allIdle: true, keepActive });
      const closed = Array.isArray(res.closed) ? res.closed : [];
      if (chat.runtimeId() !== null && closed.includes(chat.runtimeId()!)) {
        detachEngine();
      }
      const acp = await api.chatClose({ backend: "acp", allIdle: true, keepActive: keepActive && usesAcp() });
      const closedAcp = Array.isArray(acp.closed) ? acp.closed : [];
      connectedAcpSessions.set(new Map([...connectedAcpSessions()].filter(([, id]) => !closedAcp.includes(id))));
      if (usesAcp() && chat.engineId() !== null && closedAcp.includes(chat.engineId()!)) detachEngine();
      await refreshRuntimes();
      const count = closed.length + closedAcp.length;
      if (count > 0) {
        showToast(tr("已释放 %{count} 个空闲后台进程", { count }), "success");
      } else {
        showToast(tr("当前没有可释放的空闲后台进程"), "info");
      }
      return count;
    } catch (e) {
      showToast(tr("释放空闲进程失败：%{error}", { error: errorMessage(e) }), "danger");
      return 0;
    }
  }

  async function stop(skipGoalPause = false) {
    clearGoalContinueTimer();
    if (!skipGoalPause) {
      const key = goalOwnerKey();
      const existing = key ? goals()[key] : null;
      if (key && existing?.status === "active") {
        setGoalForKey(key, transitionGoalPause(existing, "已手动停止，目标模式已暂停"));
      }
    }
    if ((chat.sending() || manualCompacting()) && cancelPreparingSend) {
      cancelPreparingSend();
      return;
    }
    if (chat.preparing() || chat.stopping() || chat.engineId() === null) return;
    const seq = openSeq;
    blockQueue();
    chat.stopping.set(true);
    try {
      await api.chatAbort(chat.runtimeId() ?? undefined);
      void refreshRuntimes();
    } catch (e) {
      if (seq !== openSeq) return;
      chat.stopping.set(false);
      showToast(errorMessage(e), "danger");
    }
  }

  async function answerDialog(id: string, answer: TaskAnswer) {
    const runtime = chat.runtimeId();
    if (runtime === null || chat.dialog()?.id !== id || chat.answering()) return;
    const seq = openSeq;
    chat.answering.set(true);
    try {
      if (answer === null) blockQueue();
      await api.chatAnswer(runtime, id, answer);
      if (seq !== openSeq) return;
      answeredId = id;
      if (chat.dialog()?.id === id) chat.dialog.set(null);
      void pollOnce();
    } catch (e) {
      if (seq === openSeq) showToast(errorMessage(e), "danger");
    } finally {
      if (seq === openSeq) chat.answering.set(false);
    }
  }

  let computerRevision = 0;
  let computerPreview: { id: string; item: LightboxImageItem } | null = null;
  let computerLightbox: LightboxImageItem | null = null;

  function resetComputer() {
    computerRevision++;
    chat.computer.set(null);
    chat.computerSelection.set(null);
    chat.computerBusy.set(null);
    computerPreview = null;
    if (computerLightbox && lightboxImages().includes(computerLightbox)) closeImageLightbox();
    computerLightbox = null;
  }

  async function controlComputer(command: ComputerCommand, inlinePreview?: (src: string) => void) {
    function showPreview(item: LightboxImageItem) {
      if (inlinePreview) return inlinePreview(item.src);
      const state = chat.computer();
      const marker = state?.pending?.clickPreview;
      computerLightbox = marker && !state?.paused && marker.id === state?.previewId ? { ...item, marker } : item;
      openImageLightbox([computerLightbox]);
    }
    const runtime = chat.runtimeId();
    const state = chat.computer();
    const busy = chat.computerBusy();
    const { action } = command;
    if (runtime === null || !state || usesAcp()) return;
    // 停止不排队等待截图或批准请求。
    if (busy && (action !== "disable" || busy === "disable")) return;
    if (action === "revoke" && !state.grant) return;
    if (action === "revokeScroll" && !state.scroll) return;
    if (action === "revokeSession" && !state.sessionAuto) return;
    const tree = action === "allowTree" || action === "allowBrowse";
    if (action === "allow" || tree || action === "allowScroll" || action === "allowSession" || action === "allowAlways" || action === "deny") {
      if (!state.enabled || !command.id || state.pending?.id !== command.id) return;
      if (tree && !state.pending.canAllowTree) return;
      if (action === "allowScroll" && !state.pending.canAllowScroll) return;
    }
    if (action === "preview") {
      if (!command.id || state.previewId !== command.id) return;
      if (computerPreview?.id === command.id) {
        return showPreview(computerPreview.item);
      }
    }
    const revision = ++computerRevision;
    chat.computerBusy.set(action);
    try {
      const result = await api.chatComputer(runtime, command);
      if (revision !== computerRevision || runtime !== chat.runtimeId()) return;
      const current = chat.computer();
      if (!current) return;
      if (action === "preview") {
        if (command.id !== current.previewId) return;
        if (!result.image?.startsWith("data:image/png;base64,")) throw new Error(tr("窗口截图不可用，请重试"));
        computerPreview = { id: command.id, item: { src: result.image, name: tr("最新窗口截图") } };
        showPreview(computerPreview.item);
      } else if (action === "disable") {
        computerPreview = null;
        if (computerLightbox && lightboxImages().includes(computerLightbox)) closeImageLightbox();
        chat.computerSelection.set(null);
        chat.computer.set({ enabled: false });
      } else if (action === "revokeScroll") {
        chat.computer.set({ ...current, scroll: null });
      } else if (action === "revoke") {
        chat.computer.set({ ...current, grant: null, grantedWindows: [], browseRemaining: null });
      } else if (action === "revokeSession") {
        chat.computer.set({ ...current, sessionAuto: false });
      } else if (action === "allowSession" && current.pending?.id === command.id) {
        chat.computerSelection.set(null);
        chat.computer.set({ ...current, pending: null, sessionAuto: true });
      } else if ("id" in command && current.pending?.id === command.id) {
        chat.computerSelection.set(null);
        chat.computer.set({ ...current, pending: null });
      }
    } catch (e) {
      if (revision === computerRevision) showToast(errorMessage(e), "danger");
    } finally {
      if (revision === computerRevision) {
        chat.computerBusy.set(null);
        if (action !== "preview") {
          computerRevision++;
          void pollOnce();
        }
      }
    }
  }

  function resolvePermission(id: string) {
    const index = pendingPermissions.findIndex((item) => item.id === id);
    if (index >= 0) pendingPermissions.splice(index, 1);
    if (chat.permission()?.id !== id) return;
    chat.permission.set(pendingPermissions[0] ?? null);
    chat.permissionSending.set(false);
  }

  async function respondPermission(optionId: string) {
    const current = chat.permission();
    if (!current || chat.permissionSending()) return;
    const seq = openSeq;
    chat.permissionSending.set(true);
    try {
      await api.chatPermission(current.id, optionId);
      if (seq === openSeq) resolvePermission(current.id);
    } catch (e) {
      if (seq === openSeq) showToast(errorMessage(e), "danger");
    } finally {
      // resolved 事件可能已放行下一条审批，旧 RPC 不能解除它的提交锁。
      if (seq === openSeq && chat.permission()?.id === current.id) chat.permissionSending.set(false);
    }
  }

  function sameModel(actual: ModelInfo | null, desired: ModelInfo) {
    return actual?.provider === desired.provider && actual.id === desired.id;
  }

  function rememberDraftSelection() {
    if (!usesAcp() && (view() !== "session" || chat.engineId() === null || chat.preparing())) {
      const owner = drafts.key();
      const previous = draftSelections.get(owner);
      draftSelections.set(owner, { model: modelChoice, thinking: pendingThinkingSelection ?? previous?.thinking ?? null });
    }
  }

  function restoreDraftSelection() {
    if (usesAcp()) {
      previewAcp();
      return;
    }
    const saved = draftSelections.get(drafts.key());
    if (!saved) return;
    modelChoice = saved.model;
    pendingThinkingSelection = saved.thinking;
    if (modelChoice) chat.model.set(modelChoice);
    previewThinking(chat.model());
  }

  const pendingConfigOptions = new Map<string, string | boolean>();
  const acpPreviews = new Map<string, NonNullable<AcpToolInfo["sessionPreview"]>>();
  let acpPreviewTool = "";

  function previewAcp() {
    // 工具目录只用于新草稿，归档只能从自身快照或已连接的运行时恢复。
    if (view() === "session" || chat.engineId() !== null) return;
    const toolId = draftToolId();
    const tool = settings()?.acp.tools.find((item) => item.id === toolId);
    if (!tool) return;
    const preview = acpPreviews.get(tool.id) ?? tool.sessionPreview ?? { models: [], configOptions: [] };
    if (!acpPreviewTool) {
      if (!modelChoice) chat.model.set(null);
      if (!pendingThinkingSelection) chat.thinkingLevel.set("");
    }
    if (acpPreviewTool && acpPreviewTool !== tool.id) {
      modelChoice = null;
      pendingThinkingSelection = null;
      pendingConfigOptions.clear();
      chat.model.set(null);
      chat.thinkingLevel.set("");
    }
    acpPreviewTool = tool.id;
    chat.models.set(preview.models);
    if (!modelChoice) {
      const selected = acpDefaultModel(tool, preview);
      if (selected) {
        chat.model.set(selected);
        if (tool.defaultModelId) modelChoice = selected;
      }
    }
    const defaults = tool.sessionPreview?.configOptions ?? [];
    const permissionNames: Record<string, string> = {
      ask: tr("默认"), default: tr("默认"), "read-only": tr("只读"), auto: tr("自动"),
      "accept-edits": tr("接受编辑"), acceptEdits: tr("接受编辑"), bypass: tr("跳过审批"), bypassPermissions: tr("跳过审批"),
    };
    chat.configOptions.set(preview.configOptions.filter((opt) => opt.type === "select").map((opt) => {
      const baseline = defaults.find((item) => item.id === opt.id);
      const currentValue = pendingConfigOptions.get(opt.id) ?? baseline?.currentValue ?? "";
      const choices = (opt.options ?? []).filter((item) => item.value !== "");
      return {
        ...opt, currentValue, lockedReason: undefined,
        options: baseline?.currentValue
          ? choices.map((item) => ({ ...item, name: permissionNames[item.name] ?? item.name }))
          : [{ value: "", name: tr("默认") }, ...choices],
      };
    }));
  }

  function syncSelection(): Promise<boolean> | null {
    if (selectionChange) return selectionChange;
    if (
      !pendingThinkingSelection &&
      pendingConfigOptions.size === 0 &&
      (!modelChoice || sameModel(runtimeModel, modelChoice))
    ) {
      return null;
    }
    selectionChange = applySelection(openSeq);
    return selectionChange;
  }

  function checkedModelState(res: { ok: boolean; state: ChatState }, desired: ModelInfo) {
    if (!res.ok || (!res.state.model ? !usesAcp() : !sameModel(res.state.model, desired))) {
      throw new Error(res.state.error || tr("运行时未切换到所选模型"));
    }
    return { ...res.state, model: res.state.model ?? desired };
  }

  async function applySelection(seq: number): Promise<boolean> {
    try {
      // 切模型会重置思考档位。模型、思考与 ACP 预设共用一条串行链，发送也等待最后一次选择生效。
      while (seq === openSeq) {
        const nextConfigEntry = pendingConfigOptions.entries().next().value;
        const desired = !nextConfigEntry && modelChoice && !sameModel(runtimeModel, modelChoice) ? modelChoice : null;
        const thinking = !nextConfigEntry && !desired ? pendingThinkingSelection : null;
        const job = engineOpening;
        const runtimeId = usesAcp() ? undefined : chat.runtimeId() ?? undefined;
        try {
          let state: ChatState;
          let updatedModels: ModelInfo[] | undefined;
          if (desired) {
            const res = await api.chatSetModel(desired.provider, desired.id, runtimeId);
            state = checkedModelState(res, desired);
            updatedModels = res.models;
          } else if (thinking) {
            const res = await api.chatSetThinking(thinking, runtimeId);
            if (!res.ok) throw new Error(res.state.error || tr("运行时未切换到所选思考强度"));
            state = res.state;
            updatedModels = res.models;
          } else if (nextConfigEntry) {
            const [configId, value] = nextConfigEntry;
            if (!api.chatSetConfigOption) {
              pendingConfigOptions.delete(configId);
              continue;
            }
            const res = await api.chatSetConfigOption(configId, value);
            if (!res.ok) throw new Error(res.state.error || tr("运行时未切换到所选预设参数"));
            state = res.state;
            updatedModels = res.models;
          } else {
            if (view() === "session") draftSelections.delete(drafts.key());
            return true;
          }
          if (job?.result) job.result.state = { ...job.result.state, ...state };
          if (seq !== openSeq) return true;
          if (!usesAcp() && (desired || thinking)) selectionRevision++;
          if (desired) {
            needsModelConfirmation = false;
            runtimeModel = state.model ?? desired;
            if (modelChoice !== desired) continue;
            chat.model.set(runtimeModel);
          } else if (thinking) {
            if (pendingThinkingSelection === thinking) pendingThinkingSelection = null;
          } else if (nextConfigEntry) {
            const [configId, value] = nextConfigEntry;
            if (pendingConfigOptions.get(configId) === value) pendingConfigOptions.delete(configId);
            if (state.model) {
              runtimeModel = state.model;
              if (!modelChoice) chat.model.set(state.model);
            }
          }
          if (usesAcp() && Array.isArray(updatedModels)) {
            chat.models.set(updatedModels);
          }
          if (Array.isArray(state.configOptions)) {
            chat.configOptions.set(
              pendingConfigOptions.size === 0
                ? state.configOptions
                : state.configOptions.map((opt) =>
                    pendingConfigOptions.has(opt.id)
                      ? { ...opt, currentValue: pendingConfigOptions.get(opt.id)! }
                      : opt,
                  ),
            );
          }
          if (!pendingThinkingSelection) {
            if (state.thinkingLevel) chat.thinkingLevel.set(state.thinkingLevel);
            else if (usesAcp() && state.thinkingLevel !== undefined) chat.thinkingLevel.set("");
          }
        } catch (e) {
          if (seq !== openSeq) return false;
          if (desired) {
            // pi may have applied the change even when confirmation failed. Polls can still
            // contain the old snapshot; reselecting the old group also needs a fresh RPC.
            if (!usesAcp()) {
              needsModelConfirmation = true;
              runtimeModel = null;
            }
            if (modelChoice !== desired) continue;
            showToast(tr("切换模型失败：%{error}", { error: errorMessage(e) }), "danger");
            return false;
          }
          if (thinking) {
            if (pendingThinkingSelection !== thinking) continue;
            showToast(tr("切换思考强度失败：%{error}", { error: errorMessage(e) }), "danger");
            return false;
          }
          if (nextConfigEntry) {
            const [configId, value] = nextConfigEntry;
            if (pendingConfigOptions.get(configId) !== value) continue;
            pendingConfigOptions.delete(configId);
            const optName = chat.configOptions().find((o) => o.id === configId)?.name || configId;
            showToast(tr("切换 %{option} 失败：%{error}", { option: optName, error: errorMessage(e) }), "danger");
            return false;
          }
          return false;
        }
      }
      return false;
    } finally {
      if (seq === openSeq) selectionChange = null;
    }
  }

  function previewThinking(model: ModelInfo | null) {
    const preferred = pendingThinkingSelection ?? model?.defaultThinkingLevel ?? catalogDefaultThinking();
    const level = clampLevel(preferred, supportedLevels(model, thinkingLevels()));
    if (pendingThinkingSelection) pendingThinkingSelection = level;
    chat.thinkingLevel.set(level);
  }

  async function setModel(provider: string, modelId: string): Promise<void> {
    const matched =
      chat.models().find((m) => m.provider === provider && m.id === modelId) ??
      (usesAcp() ? undefined : catalogModels().find((m) => m.provider === provider && m.id === modelId));
    const choice = matched ?? { provider, id: modelId, name: modelId };
    modelChoice = choice;
    chat.model.set(choice);
    if (chat.engineId() === null || chat.preparing()) {
      if (!usesAcp()) previewThinking(choice);
      else if (view() === "session" && !chat.preparing()) warmupEngine(true);
      rememberDraftSelection();
      showToast(tr("已选择模型"), "success");
      return;
    }
    rememberDraftSelection();
    const seq = openSeq;
    const changing = syncSelection();
    if (changing && !(await changing)) return;
    if (seq !== openSeq || modelChoice !== choice) return;
    showToast(!usesAcp() && chat.streaming()
      ? tr("已切换到 %{model}，下次调用生效", { model: chat.model()?.name || modelId })
      : tr("已切换模型"), "success");
  }

  async function setThinking(level: string): Promise<void> {
    if (!usesAcp()) level = clampLevel(level, supportedLevels(chat.model(), thinkingLevels()));
    chat.thinkingLevel.set(level);
    pendingThinkingSelection = level;
    rememberDraftSelection();
    if (chat.engineId() === null || chat.preparing()) {
      if (level && usesAcp() && view() === "session" && !chat.preparing()) warmupEngine(true);
      return;
    }
    const seq = openSeq;
    const changed = await syncSelection();
    if (seq !== openSeq || !changed || usesAcp() || !chat.thinkingLevel()) return;
    const actual = chat.thinkingLevel();
    showToast(tr(chat.streaming() ? "思考强度：%{level}，下次调用生效" : "思考强度：%{level}", { level: actual }), "success");
  }

  async function setConfigOption(configId: string, value: string | boolean): Promise<void> {
    if (!usesAcp() || !configId) return;
    const prev = chat.configOptions();
    chat.configOptions.set(
      prev.map((opt) => (opt.id === configId ? { ...opt, currentValue: value } : opt)),
    );
    if (value === "" && (chat.engineId() === null || chat.preparing())) {
      pendingConfigOptions.delete(configId);
      return;
    }
    pendingConfigOptions.set(configId, value);
    if (chat.engineId() === null || chat.preparing()) {
      if (!chat.preparing() && view() === "session") warmupEngine(true);
      return;
    }
    const ok = await syncSelection();
    if (ok === false) {
      // 失败时回退到上一次已知的选项值（若后续没有更新快照覆盖）
      const current = chat.configOptions();
      const target = current.find((opt) => opt.id === configId);
      const prevOpt = prev.find((opt) => opt.id === configId);
      if (target && prevOpt && target.currentValue === value) {
        chat.configOptions.set(prev);
      }
    }
  }

  async function toggleFavoriteModel(provider: string, modelId: string): Promise<void> {
    const key = `${provider}/${modelId}`;
    const prev = favoriteModels();
    const exists = prev.includes(key);
    const next = exists ? prev.filter((item) => item !== key) : [...prev, key];
    favoriteModels.set(next);
    const currentSettings = settings();
    if (currentSettings) {
      settings.set({
        ...currentSettings,
        settings: { ...currentSettings.settings, favoriteModels: next },
      });
    }
    try {
      await api.settingsUpdate({ favoriteModels: next });
    } catch (e) {
      favoriteModels.set(prev);
      if (currentSettings) {
        settings.set({
          ...currentSettings,
          settings: { ...currentSettings.settings, favoriteModels: prev },
        });
      }
      showToast(tr("更新模型收藏失败：%{error}", { error: errorMessage(e) }), "danger");
    }
  }

  function toggleDrawer() {
    const next = !drawerOpen();
    if (!next) plugins.extensions.close("panel");
    drawerOpen.set(next);
    if (next && selectedProjectId()) {
      if (!files.tree()[""]) void loadDir("");
      if (!git.status()) void refreshGit();
      if (drawerTab() === "terminal") void ensureTerminal();
    }
  }

  function setDrawerTab(tab: DrawerTab) {
    plugins.extensions.close("panel");
    drawerTab.set(tab);
    terminal.shellPickerOpen.set(false);
    if (!selectedProjectId()) return;
    if (tab === "files" && !files.tree()[""]) void loadDir("");
    if (tab === "git" && !git.status()) void refreshGit();
    if (tab === "terminal") void ensureTerminal();
  }

  async function refreshEditors(options?: { silent?: boolean }): Promise<DetectedEditor[]> {
    if (!api.detectEditors) {
      editorsLoaded.set(true);
      return editorsList();
    }
    editorsLoading.set(true);
    editorsError.set("");
    try {
      const res = await api.detectEditors();
      const list = (Array.isArray(res?.editors) ? res.editors : []).map(editor =>
        editor.isSystem ? { ...editor, get name() { return tr(editor.name); } } : editor);
      editorsList.set(list);
      editorsLoaded.set(true);
      if (!options?.silent) {
        showToast(tr("已检测到 %{count} 个可用打开方式", { count: list.length }), "info");
      }
      return list;
    } catch (e) {
      const msg = errorMessage(e);
      editorsError.set(msg);
      editorsLoaded.set(true);
      if (!options?.silent) showToast(tr("检测编辑器失败：%{error}", { error: msg }), "danger");
      return editorsList();
    } finally {
      editorsLoading.set(false);
    }
  }

  async function setDefaultEditorId(editorId: string): Promise<void> {
    const trimmed = editorId.trim();
    const prev = defaultEditorIdSig();
    defaultEditorIdSig.set(trimmed);
    const currentSettings = settings();
    if (currentSettings) {
      settings.set({
        ...currentSettings,
        settings: { ...currentSettings.settings, defaultEditorId: trimmed },
      });
    }
    try {
      await api.settingsUpdate({ defaultEditorId: trimmed });
      const found = editorsList().find((item) => item.id === trimmed);
      showToast(found ? tr("默认编辑器已设为 %{name}", { name: found.name }) : tr("已更新默认编辑器"), "success");
    } catch (e) {
      defaultEditorIdSig.set(prev);
      if (currentSettings) {
        settings.set({
          ...currentSettings,
          settings: { ...currentSettings.settings, defaultEditorId: prev },
        });
      }
      showToast(tr("保存默认编辑器失败：%{error}", { error: errorMessage(e) }), "danger");
    }
  }

  async function setEditorOpenMode(mode: EditorOpenMode): Promise<void> {
    const normalized: EditorOpenMode = mode === "ask" ? "ask" : mode === "default" ? "default" : "builtin";
    const prev = editorOpenModeSig();
    editorOpenModeSig.set(normalized);
    const currentSettings = settings();
    if (currentSettings) {
      settings.set({
        ...currentSettings,
        settings: { ...currentSettings.settings, editorOpenMode: normalized },
      });
    }
    try {
      await api.settingsUpdate({ editorOpenMode: normalized });
      const msg =
        normalized === "builtin"
          ? tr("已设为在内置分屏编辑器中打开")
          : normalized === "ask"
            ? tr("已设为每次打开时选择编辑器")
            : tr("已设为使用默认编辑器直接打开");
      showToast(msg, "success");
    } catch (e) {
      editorOpenModeSig.set(prev);
      if (currentSettings) {
        settings.set({
          ...currentSettings,
          settings: { ...currentSettings.settings, editorOpenMode: prev },
        });
      }
      showToast(tr("保存打开方式失败：%{error}", { error: errorMessage(e) }), "danger");
    }
  }

  function closeEditorPicker() {
    editorPickerRequest.set(null);
  }

  function openFileInDrawer(relativePath: string) {
    const clean = relativePath.replace(/^[\\/]+/, "").replace(/\\/g, "/");
    if (!clean) return;
    drawerOpen.set(true);
    plugins.extensions.close("panel");
    drawerTab.set("files");
    if (!files.tree()[""]) void loadDir("");
    void openFile(clean);
  }

  let editorJumpSeq = 0;

  function normalizeEditorTabKey(path: string): string {
    const normalized = path.trim().replace(/\\/g, "/");
    return platform.os === "windows" ? normalized.toLowerCase() : normalized;
  }

  function patchEditorTab(id: string, updater: (tab: EditorPaneTab) => EditorPaneTab) {
    editorPaneTabs.set(editorPaneTabs().map((tab) => (!tab.kind && tab.id === id ? updater(tab) : tab)));
  }

  async function loadEditorTabData(tabId: string, requestPath: string, relativeHint?: string): Promise<boolean> {
    const projectId = selectedProjectId() ?? undefined;
    const isImg = isImageFilePath(requestPath);
    if (isImg) {
      const data = await readLocalImage(requestPath, false);
      if (data) {
        const resolvedAbs = data.path || requestPath;
        patchEditorTab(tabId, (tab) => ({
          ...tab,
          absolutePath: resolvedAbs,
          displayPath: tab.relativePath || resolvedAbs,
          name: data.name || tab.name,
          size: data.size,
          binary: true,
          truncated: false,
          writable: false,
          imageData: data,
          loading: false,
          error: "",
        }));
        return true;
      }
    }
    try {
      let file: FileContent;
      if (api.fileReadPath) {
        file = await api.fileReadPath({ ...(projectId ? { projectId } : {}), path: requestPath });
      } else if (projectId && relativeHint) {
        file = await api.fileRead(projectId, relativeHint);
      } else {
        throw new Error(tr("当前环境不支持直接读取该文件路径"));
      }
      const resolvedAbs = file.absolutePath || requestPath;
      const resolvedRel = file.relativePath ?? relativeHint;
      const isDoc = !file.binary && /\.(?:md|markdown|mdx|html?)$/i.test(file.name);
      patchEditorTab(tabId, (tab) => ({
        ...tab,
        requestPath: resolvedAbs,
        absolutePath: resolvedAbs,
        relativePath: resolvedRel,
        displayPath: resolvedRel || file.path || resolvedAbs,
        name: file.name || tab.name,
        size: file.size,
        binary: file.binary,
        truncated: file.truncated,
        writable: file.writable ?? (!file.binary && !file.truncated && !!api.fileWritePath),
        savedContent: file.content,
        content: file.content,
        loading: false,
        error: "",
        imageData: null,
        previewMode: tab.targetLine !== undefined ? false : tab.previewMode && isDoc,
      }));
      return true;
    } catch (e) {
      const msg = errorMessage(e);
      patchEditorTab(tabId, (tab) => ({
        ...tab,
        loading: false,
        error: msg,
      }));
      return false;
    }
  }

  async function openInEditorPane(target: EditorPaneOpenTarget): Promise<boolean> {
    const raw = (target.rawPath || target.path || "").trim();
    const absHint = (target.path || raw).trim();
    if (!raw && !absHint) {
      showToast(tr("缺少目标文件路径"), "danger");
      return false;
    }
    // 优先把原始相对路径或 ~/ 路径传给后端，让后端 resolve_readable_path 支持 git a/b 前缀与索引唯一匹配；
    // 否则传绝对路径。
    const requestPath =
      raw && (raw.startsWith("~") || (!/^[A-Za-z]:[\\/]/.test(raw) && !raw.startsWith("/") && !raw.startsWith("\\\\")))
        ? raw
        : absHint;
    const key = normalizeEditorTabKey(absHint || raw);
    const existing = editorPaneTabs().find(
      (tab): tab is EditorPaneTab => !tab.kind && (
        normalizeEditorTabKey(tab.absolutePath) === key ||
        normalizeEditorTabKey(tab.requestPath) === normalizeEditorTabKey(requestPath) ||
        (!!target.relativePath && tab.relativePath === target.relativePath)
      ),
    );
    editorPaneOpen.set(true);
    editorJumpSeq += 1;
    const seq = editorJumpSeq;
    if (existing) {
      editorPaneActiveId.set(existing.id);
      if (target.line !== undefined || target.previewMode !== undefined) {
        patchEditorTab(existing.id, (tab) => ({
          ...tab,
          targetLine: target.line ?? tab.targetLine,
          targetColumn: target.column ?? tab.targetColumn,
          jumpSeq: target.line !== undefined ? seq : tab.jumpSeq,
          previewMode:
            target.line !== undefined
              ? false
              : target.previewMode !== undefined
                ? target.previewMode
                : tab.previewMode,
        }));
      }
      if (existing.error) {
        patchEditorTab(existing.id, (tab) => ({ ...tab, loading: true, error: "" }));
        return await loadEditorTabData(existing.id, requestPath, target.relativePath);
      }
      return true;
    }
    const baseName =
      (target.label || absHint || raw)
        .replace(/:\d+(?::\d+)?$/, "")
        .split(/[\\/]/)
        .pop() || raw;
    const isDoc = /\.(?:md|markdown|mdx|html?)$/i.test(baseName);
    const newId = `ed-${Date.now()}-${seq}`;
    const placeholderTab: EditorPaneTab = {
      id: newId,
      requestPath,
      displayPath: target.relativePath || absHint || raw,
      absolutePath: absHint || raw,
      relativePath: target.relativePath,
      name: baseName,
      size: 0,
      binary: false,
      truncated: false,
      writable: false,
      savedContent: "",
      content: "",
      loading: true,
      saving: false,
      error: "",
      imageData: null,
      targetLine: target.line,
      targetColumn: target.column,
      jumpSeq: target.line !== undefined ? seq : 0,
      previewMode: target.previewMode ?? (isDoc && target.line === undefined),
    };
    editorPaneTabs.set([...editorPaneTabs(), placeholderTab]);
    editorPaneActiveId.set(newId);
    const ok = await loadEditorTabData(newId, requestPath, target.relativePath);
    // 读取完成后按真实绝对路径去重（比如先通过裸文件名打开、后通过完整路径打开同一文件）。
    if (ok) {
      const loaded = editorPaneTabs().find((t) => t.id === newId);
      if (loaded && !loaded.kind) {
        const dup = editorPaneTabs().find(
          (t) => !t.kind && t.id !== newId && normalizeEditorTabKey(t.absolutePath) === normalizeEditorTabKey(loaded.absolutePath),
        );
        if (dup) {
          editorPaneTabs.set(editorPaneTabs().filter((t) => t.id !== newId));
          editorPaneActiveId.set(dup.id);
          if (target.line !== undefined) {
            patchEditorTab(dup.id, (tab) => ({
              ...tab,
              targetLine: target.line,
              targetColumn: target.column,
              jumpSeq: seq,
              previewMode: false,
            }));
          }
        }
      }
    }
    return ok;
  }

  function selectEditorTab(id: string) {
    if (!editorPaneTabs().some((tab) => tab.id === id)) return;
    editorPaneActiveId.set(id);
    editorPaneOpen.set(true);
  }

  function closeEditorTab(id: string) {
    const tabs = editorPaneTabs();
    const idx = tabs.findIndex((tab) => tab.id === id);
    if (idx < 0) return;
    const next = tabs.filter((tab) => tab.id !== id);
    editorPaneTabs.set(next);
    if (editorPaneActiveId() === id) {
      const fallback = next[Math.min(idx, next.length - 1)] ?? null;
      editorPaneActiveId.set(fallback?.id ?? null);
    }
    if (next.length === 0) {
      editorPaneOpen.set(false);
    }
  }

  function closeEditorPane() {
    editorPaneOpen.set(false);
  }

  function toggleEditorPane() {
    editorPaneOpen.set(!editorPaneOpen());
  }

  function updateEditorTabContent(id: string, content: string) {
    patchEditorTab(id, (tab) => (tab.content === content ? tab : { ...tab, content }));
  }

  function setEditorTabPreviewMode(id: string, previewMode: boolean) {
    patchEditorTab(id, (tab) => (tab.previewMode === previewMode ? tab : { ...tab, previewMode }));
  }

  async function saveEditorTab(id?: string): Promise<boolean> {
    const tab = id ? editorPaneTabs().find((t) => t.id === id) ?? null : editorPaneActiveTab();
    if (!tab || tab.kind || tab.loading || tab.saving || tab.binary || !tab.writable) return false;
    if (tab.content === tab.savedContent) {
      showToast(tr("文件无未保存修改"), "info");
      return true;
    }
    if (!api.fileWritePath) {
      showToast(tr("当前环境不支持保存文件"), "danger");
      return false;
    }
    const projectId = selectedProjectId() ?? undefined;
    patchEditorTab(tab.id, (t) => ({ ...t, saving: true }));
    try {
      const res = await api.fileWritePath({
        ...(projectId ? { projectId } : {}),
        path: tab.absolutePath || tab.requestPath,
        content: tab.content,
      });
      patchEditorTab(tab.id, (t) => ({
        ...t,
        saving: false,
        savedContent: t.content,
        size: res.size,
      }));
      showToast(tr("已保存 %{name}", { name: tab.name }), "success");
      if (drawerOpen() && drawerTab() === "git") void refreshGit();
      return true;
    } catch (e) {
      patchEditorTab(tab.id, (t) => ({ ...t, saving: false }));
      showToast(tr("保存失败：%{error}", { error: errorMessage(e) }), "danger");
      return false;
    }
  }

  async function reloadEditorTab(id?: string): Promise<void> {
    const tab = id ? editorPaneTabs().find((t) => t.id === id) ?? null : editorPaneActiveTab();
    if (!tab || tab.kind || tab.loading) return;
    patchEditorTab(tab.id, (t) => ({ ...t, loading: true, error: "" }));
    await loadEditorTabData(tab.id, tab.absolutePath || tab.requestPath, tab.relativePath);
  }

  async function openAppDir(kind: AppDirectoryKind): Promise<boolean> {
    const labelMap: Record<AppDirectoryKind, string> = {
      data: "数据目录",
      install: "安装目录",
      legacyData: "旧版数据目录",
      piAgent: "pi 配置目录",
    };
    const label = tr(labelMap[kind] ?? "目录");
    const fallbackPath = (): string => {
      if (kind === "data") return settings()?.paths.stateDir || info()?.stateDir || "";
      if (kind === "install") return settings()?.paths.installDir || info()?.installDir || "";
      if (kind === "legacyData") return settings()?.paths.legacyDataDir || info()?.dataDir || "";
      if (kind === "piAgent") return settings()?.paths.piAgentDir || info()?.piAgentDir || "";
      return "";
    };
    if (api.openAppDir) {
      try {
        await api.openAppDir(kind);
        return true;
      } catch (e) {
        const msg = errorMessage(e);
        if (!msg.includes("未知 route")) {
          showToast(tr("打开%{directory}失败：%{error}", { directory: label, error: msg }), "danger");
          return false;
        }
      }
    }
    const targetPath = fallbackPath().trim();
    if (targetPath && api.openInEditor) {
      try {
        await api.openInEditor({ editorId: "file-manager", path: targetPath });
        return true;
      } catch (e) {
        showToast(tr("打开%{directory}失败：%{error}", { directory: label, error: errorMessage(e) }), "danger");
        return false;
      }
    }
    showToast(tr("当前运行基座暂不支持打开%{directory}，请先更新或重建基座", { directory: label }), "danger");
    return false;
  }

  async function openTargetInEditor(
    target: EditorOpenTarget,
    options?: { editorId?: string; forceAsk?: boolean },
  ): Promise<boolean> {
    if (!target.path.trim()) {
      showToast(tr("缺少目标路径，无法打开"), "danger");
      return false;
    }
    const explicitId = options?.editorId?.trim();
    if (!explicitId && !editorsLoaded()) {
      await refreshEditors({ silent: true });
    }
    if (!explicitId && (options?.forceAsk || editorOpenModeSig() === "ask")) {
      editorPickerRequest.set({
        target,
        canPreviewInDrawer: target.kind !== "directory",
      });
      return false;
    }
    if (!api.openInEditor) {
      showToast(tr("当前环境不支持调用外部编辑器"), "danger");
      return false;
    }
    const chosenId = explicitId || preferredEditor()?.id || "system";
    try {
      const res = await api.openInEditor({
        path: target.path,
        editorId: chosenId,
        ...(target.line !== undefined ? { line: target.line } : {}),
        ...(target.column !== undefined ? { column: target.column } : {}),
      });
      const label = target.label || target.path;
      const message = chosenId === "file-manager"
        ? tr("已%{action}", { action: fileManagerAction(target.kind, label) })
        : tr("已在 %{editor} 中打开 %{name}", { editor: chosenId === "system" ? tr(res.editorName) : res.editorName, name: label });
      showToast(message, "success");
      return true;
    } catch (e) {
      showToast(tr("打开失败：%{error}", { error: errorMessage(e) }), "danger");
      return false;
    }
  }

  async function openFileLink(rawUrl: string): Promise<void> {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    if (trimmed.startsWith("#")) return;
    if (isExternalWebUrl(trimmed)) {
      try {
        const result = await openUrl(trimmed);
        if (!result.opened) {
          await copyText(trimmed, tr("未能唤起外部程序，已复制链接"));
        }
      } catch {
        await copyText(trimmed, tr("已复制链接"));
      }
      return;
    }
    const projectRoot = selectedProject()?.path ?? "";
    const parsed = parseFileLinkTarget(trimmed, projectRoot);
    if (!parsed) {
      showToast(tr("链接：%{url}", { url: trimmed }), "info");
      return;
    }
    if (parsed.isImage) {
      const data = await readLocalImage(trimmed);
      if (data) {
        openImageLightbox([{ src: data.dataUrl, rawSrc: trimmed, path: data.path, name: data.name }]);
        return;
      }
    }
    if (editorOpenModeSig() === "builtin") {
      await openInEditorPane({
        path: parsed.absolutePath,
        rawPath: parsed.path,
        relativePath: parsed.relativePath,
        label: parsed.displayName,
        line: parsed.line,
        column: parsed.column,
      });
      return;
    }
    await openTargetInEditor({
      path: parsed.absolutePath,
      rawPath: parsed.path,
      relativePath: parsed.relativePath,
      line: parsed.line,
      column: parsed.column,
      label: parsed.displayName,
      kind: "file",
    });
  }

  let lightboxHostCount = 0;

  function hasLightboxHost(): boolean {
    return lightboxHostCount > 0;
  }

  function registerLightboxHost(): () => void {
    lightboxHostCount += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      lightboxHostCount = Math.max(0, lightboxHostCount - 1);
    };
  }

  function openImageLightbox(items: LightboxImageItem[], startIndex = 0) {
    if (!items.length) return;
    const clamped = Math.max(0, Math.min(items.length - 1, startIndex));
    lightboxImages.set(items);
    lightboxIndex.set(clamped);
  }

  function closeImageLightbox() {
    computerLightbox = null;
    lightboxImages.set([]);
    lightboxIndex.set(0);
  }

  async function readLocalImage(rawPath: string, projectOnly = false): Promise<LocalImageData | null> {
    const trimmed = rawPath.trim();
    if (!trimmed || !api.readLocalImage) return null;
    const projectRoot = selectedProject()?.path ?? "";
    const parsed = parseFileLinkTarget(trimmed, projectRoot);
    if (!parsed?.isImage) return null;
    const projectId = selectedProjectId();
    const scoped = projectId && parsed.relativePath ? { projectId, path: parsed.relativePath } : null;
    if (projectOnly && !scoped) return null;
    const isRawRelativeOrHome =
      parsed.path.startsWith("~") ||
      (!/^[A-Za-z]:[\\/]/.test(parsed.path) && !parsed.path.startsWith("/") && !parsed.path.startsWith("\\\\"));
    const payload = projectOnly
      ? scoped!
      : isRawRelativeOrHome && projectId
        ? { projectId, path: parsed.path, projectOnly: false }
        : scoped ?? { path: parsed.absolutePath, projectOnly: false };
    // 项目文档和普通消息可能引用同一路径，只复用读取范围相同的请求。
    const key = JSON.stringify(payload);
    const cached = localImageCache.get(key);
    if (cached) {
      localImageCache.delete(key);
      localImageCache.set(key, cached);
      return cached;
    }
    const pending = localImageReads.get(key);
    if (pending) return pending.catch(() => null);
    try {
      const request = api.readLocalImage(payload);
      localImageReads.set(key, request);
      const data = await request;
      localImageCache.set(key, data);
      if (localImageCache.size > 8) localImageCache.delete(localImageCache.keys().next().value!);
      return data;
    } catch {
      return null;
    } finally {
      localImageReads.delete(key);
    }
  }

  async function openImageExternal(item: LightboxImageItem): Promise<void> {
    if (item.path && api.openInEditor) {
      try {
        await api.openInEditor({ path: item.path, editorId: "system" });
        showToast(tr("已打开原图 %{name}", { name: item.name || "" }).trim(), "success");
        return;
      } catch (e) {
        showToast(tr("打开原图失败：%{error}", { error: errorMessage(e) }), "danger");
        return;
      }
    }
    if (item.src.startsWith("data:") && api.openImageData) {
      try {
        await api.openImageData({ dataUrl: item.src, name: item.name || item.alt });
        showToast(tr("已用系统查看器打开原图"), "success");
        return;
      } catch (e) {
        showToast(tr("打开原图失败：%{error}", { error: errorMessage(e) }), "danger");
        return;
      }
    }
    const externalUrl = item.rawSrc || item.src;
    if (isExternalWebUrl(externalUrl)) {
      try {
        const res = await openUrl(externalUrl);
        if (!res.opened) await copyText(externalUrl, tr("已复制图片链接"));
      } catch {
        await copyText(externalUrl, tr("已复制图片链接"));
      }
      return;
    }
    showToast(tr("当前图片无法直接打开原图"), "info");
  }

  const wb: Workbench = {
    api,
    plugins,
    theme: plugins.theme,
    setTheme: plugins.setTheme,
    scheme: plugins.scheme,
    toggleTheme: plugins.toggleTheme,
    info,
    status,
    error,
    projects,
    groups,
    chatProjectId,
    chatProject,
    chatSessions,
    chatSessionTotal,
    chatSessionsLoadingMore,
    chatSessionsHasMore,
    chatSessionsCanCollapse,
    loadMoreChatSessions,
    collapseChatSessions,
    pinnedSessionIds,
    pinnedSessions,
    knownSessions,
    device,
    scope,
    setScope,
    globalSessions,
    globalSessionTotal,
    globalSessionsLoadingMore,
    globalSessionsHasMore,
    globalSessionsCanCollapse,
    loadMoreGlobalSessions,
    collapseGlobalSessions,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchStatus,
    indexState,
    refreshIndex: () => refreshIndexStatus(),
    rebuildIndex: () => void refreshIndex(true),
    openSearchSession,
    pinSession,
    archivedSessions,
    archivedSessionTotal,
    archivedLoading,
    archivedLoadingMore,
    archivedSessionsHasMore,
    archivedSessionsCanCollapse,
    loadMoreArchivedSessions,
    collapseArchivedSessions,
    archivedOpen,
    toggleArchived,
    sessionDialog,
    openSessionDialog,
    closeSessionDialog,
    renameSession,
    archiveSession,
    deleteSession,
    sessionAction,
    chatSearchOpen,
    copySession,
    exportSession,
    exportSessionMarkdown,
    forkSessionAt,
    copyText,
    runtimes,
    acpRuntimes,
    runtimeForSession,
    sessionIndicator,
    activeViewIndicator,
    hasLiveAgent,
    canRestartAgent,
    stopSession,
    closeAgent,
    releaseIdleAgents,
    restartAgent,
    compactContext,
    addLocalProject,
    removeProjectById,
    projectDialog,
    openProjectDialog,
    closeProjectDialog,
    renameProject,
    pinProject,
    createGroup,
    updateGroup,
    deleteGroup,
    toggleGroupCollapsed,
    startNewChat,
    selectedProjectId,
    selectedProject,
    expandedProjectIds,
    projectSessions,
    projectSessionTotals,
    projectSessionsLoading,
    projectSessionsLoadingMore,
    projectSessionsHasMore,
    projectSessionsCanCollapse,
    projectSessionsRemaining,
    loadMoreProjectSessions,
    collapseProjectSessions,
    toggleProjectExpanded,
    openSession,
    startNewSessionFor,
    sessions,
    sessionTotal,
    sessionStatus,
    sessionGroups,
    selectedSession,
    selectedSessionId,
    sessionById,
    sessionTabIds,
    pinnedSessionTabIds,
    previewSessionTabId,
    keepSessionTab,
    closableSessionTabIds,
    closeSessionTabsByState,
    sessionTabEntries,
    sessionTabDisplayOrder,
    hasSessionDraft: drafts.hasDraft,
    activateSessionTab,
    closeSessionTab,
    closeOtherSessionTabs,
    closeAllSessionTabs,
    closeNewSessionTab,
    togglePinSessionTab,
    reorderSessionTab,
    cycleSessionTab,
    closeActiveSessionTab,
    view,
    newSessionTitle,
    canChooseBackend,
    defaultToolId,
    draftToolId,
    chooseBackend,
    usesAcp,
    presentedModel,
    refresh: () => void refreshShell(),
    selectProject,
    selectSession,
    startNewSession,
    goHome,
    timeline,
    todos,
    historyStatus,
    historyError,
    historyHasMore,
    historyStart,
    historyLoadingMore,
    historyTurns,
    loadEarlier,
    readImages,
    draft,
    images,
    setImages,
    beginImageRead: drafts.beginImageRead,
    imageError,
    chat,
    sessionMetrics,
    busy,
    queued,
    queuePaused,
    cancelQueued: (id) => {
      if (interrupt?.id === id) clearInterrupt();
      drafts.remove(id);
    },
    setQueueMode,
    canResumeQueue,
    editQueued,
    saveQueued,
    canInterruptQueue,
    interruptQueued,
    resumeQueue,
    send,
    warmupEngine,
    stop,
    answerDialog,
    respondPermission,
    resetComputer,
    controlComputer,
    setModel,
    setThinking,
    setConfigOption,
    favoriteModels,
    toggleFavoriteModel,
    thinkingLevels,
    catalogSyncing,
    catalogSyncedAt,
    syncModelCatalog,
    aiModelOptions: catalogModels,
    applyModelCatalog,
    goals,
    switchingMode,
    switchMode,
    planCommand,
    currentGoal,
    goalForSession,
    goalDialog,
    openGoalDialog,
    closeGoalDialog,
    startGoal,
    updateGoal,
    pauseGoal,
    resumeGoal,
    restartGoal,
    completeGoal,
    clearGoal,
    toggleGoalStep,
    addGoalStep,
    removeGoalStep,
    drawerOpen,
    drawerTab,
    toggleDrawer,
    setDrawerTab,
    files,
    refreshFiles,
    toggleDir,
    openFile,
    closePreview,
    git,
    refreshGit: () => void refreshGit(),
    setGitViewMode,
    toggleGitTreeDir,
    loadGitLog: (reset = true) => loadGitLog(reset),
    openGitCommit,
    closeGitCommit,
    stageFiles,
    unstageFiles,
    commitStaged,
    checkoutBranch,
    createBranch,
    pushBranch,
    pullBranch,
    discardFiles,
    discardAllChanges,
    watch: watchState,
    terminal,
    terminalTabs,
    activeTerminal,
    ensureTerminal,
    newTerminal,
    selectTerminal,
    sendTerminal,
    resizeTerminal,
    stopTerminal,
    restartTerminal,
    closeTerminal,
    clearTerminal,
    toggleTerminalShellPicker,
    paletteOpen,
    picker,
    notifications,
    openNotification,
    toast: notifications.latest,
    showToast,
    pi,
    piDiscovery,
    piScanStarted,
    scanPiPaths,
    filePanelOpen,
    settings,
    settingsOpen,
    settingsCategory,
    openSettings,
    reloadSettings,
    updater,
    checkUpdate,
    downloadUpdate,
    cancelUpdateDownload,
    installUpdate,
    runningSessionCount,
    installUpdateOnQuit,
    resetUpdate,
    updateUpdaterPrefs,
    editors,
    refreshEditors,
    setDefaultEditorId,
    setEditorOpenMode,
    openTargetInEditor,
    openAppDir,
    openFileLink,
    openFileInDrawer,
    closeEditorPicker,
    editorPane,
    openInEditorPane,
    selectEditorTab,
    closeEditorTab,
    closeEditorPane,
    toggleEditorPane,
    updateEditorTabContent,
    setEditorTabPreviewMode,
    saveEditorTab,
    reloadEditorTab,
    lightbox,
    hasLightboxHost,
    registerLightboxHost,
    openImageLightbox,
    closeImageLightbox,
    readLocalImage,
    openImageExternal,
  };
  return wb;
}
