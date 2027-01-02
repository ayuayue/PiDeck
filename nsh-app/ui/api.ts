import { searchPiMarket, type MarketResult } from "./piMarket";
import type { NetworkApi, NetworkReply } from "./network";
import { randomBytes } from "crypto";
import { FileDialog } from "nsh/desktop";
import { tr } from "./i18n";
import { Core } from "pideck-core";
import type { SessionGoal } from "./goalMode";
import type { ScheduleAction, ScheduledTask } from "./schedules";
import type { UpdateSourcePrefs } from "./updateSources";

export type LoadStatus = "idle" | "loading" | "ready" | "error";

export type AppDirectoryKind = "data" | "install" | "legacyData" | "piAgent";

export interface AppInfo {
  name: string;
  mode: string;
  version: string;
  dataDir: string;
  stateDir?: string;
  installDir?: string;
  piAgentDir?: string;
  projectsFile: string;
  catalogFile: string;
  workspaceFile?: string;
  indexFile?: string;
  updateFile?: string;
}

export interface UpdateRelease {
  version: string;
  notes: string[];
  size: number;
  releasedAt: number;
  phase: "available" | "downloading" | "ready";
  progress: number;
  /** 真实 NSH 更新类型：package=代码热更 (.nshpkg)，shell=外壳整包更新。 */
  kind?: "package" | "shell";
  /** 热更包目标 build 号（package 更新时有效）。 */
  build?: number;
  /** 外壳更新是否支持应用内直接替换安装。 */
  canInstall?: boolean;
  /** true 表示当前热更代码包已覆盖该版本，仅外壳需要更新。 */
  shellOnly?: boolean;
  /** 真实下载过程中已接收的字节数。 */
  receivedBytes?: number;
  /** 真实下载过程中服务端给出的总字节数（走增量补丁时为补丁大小）。 */
  totalBytes?: number | null;
  /** 下载完成后实际传输的总字节数（用于与全量包大小对比展示增量节省）。 */
  transferredBytes?: number;
}

export interface UpdateRunningPackage {
  version: string;
  build: number;
}

export interface UpdateStatus extends UpdateSourcePrefs {
  simulated: boolean;
  mode?: "native" | "simulated";
  feed: string;
  customFeedUrl?: string;
  currentVersion: string;
  actualVersion: string;
  build: number;
  shellVersion?: string;
  shellBuild?: number;
  runningPackage?: UpdateRunningPackage | null;
  nshVersion?: string;
  packagesSupported?: boolean;
  channel: "stable" | "beta";
  autoCheck: boolean;
  autoDownload: boolean;
  lastCheckAt: number;
  lastCheckResult: string;
  latestVersion: string;
  downloadMs: number;
  release: UpdateRelease | null;
}

export interface Project {
  id: string;
  name: string;
  kind: string;
  path: string;
  environment: string;
  pinned: boolean;
  sortOrder: number;
  lastOpenedAt: number | null;
  exists: boolean;
  sessionCount: number;
  activeSessionCount: number;
  /** legacy：旧版 PiDeck projects.json；local：NSH 工作区新增的本地目录。 */
  origin?: "legacy" | "local" | string;
  groupId?: string | null;
}

export interface ProjectGroup {
  id: string;
  name: string;
  projectIds: string[];
  collapsed: boolean;
  sortOrder: number;
}

export interface WorkspaceDevice {
  id: string;
  name: string;
  kind: string;
}

export interface Session {
  id: string;
  projectId: string;
  title: string;
  source: string;
  status: string;
  updatedAt: number;
  model: string;
  provider: string;
  filePath: string;
  /** 会话后端：pi（JSONL 会话文件）/ acp（旧版 PiDeck 归档）/ dsh 等。 */
  backend: string;
  /** ACP 归档路径（仅 backend 为 acp 且归档存在时非空）。 */
  archivePath: string;
  /** ACP 外部会话 ID。 */
  acpSessionId?: string;
  /** ACP 实际使用的工具 id（仅 backend 为 acp 时非空）。 */
  acpToolId?: string;
  /** true：NSH 管理的 ACP 会话可继续对话；false：旧版只读归档。 */
  acpResumable?: boolean;
  /** 是否在聊天区固定。 */
  pinned?: boolean;
  /** 子代理父会话文件路径。 */
  parentSessionPath?: string;
  /** 子代理父会话 ID。 */
  parentSessionId?: string;
  /** 是否为子代理会话。 */
  isSubagent?: boolean;
}

export interface SessionCopyResponse {
  ok: boolean;
  sessionId: string;
  projectId: string;
  filePath: string;
  title: string;
}

export interface SessionExportResponse {
  ok: boolean;
  path: string;
  title: string;
  count: number;
  truncated?: boolean;
  format?: string;
}

export interface SessionForkResponse extends SessionCopyResponse {
  forkedFrom: string;
}

export interface ProjectsResponse {
  schemaVersion: number;
  revision: number;
  sessionTotal: number;
  projects: Project[];
  groups?: ProjectGroup[];
  chatProjectId?: string;
  pinnedSessions?: string[];
  device?: WorkspaceDevice;
  lastSelectedProjectId?: string | null;
  expandedProjectIds?: string[];
  stateFile?: string;
}

export interface SessionsResponse {
  total: number;
  sessions: Session[];
}

export interface IndexStatus {
  ready: boolean;
  indexing: boolean;
  total: number;
  indexed: number;
  errors: number;
  startedAt: number;
  finishedAt: number;
}

export interface SearchResult extends Session {
  snippet?: string;
  matchIn?: "content" | "title" | "metadata" | string;
  score?: number;
}

export interface SearchResponse {
  total: number;
  results: SearchResult[];
  indexing: boolean;
  indexed: number;
  totalDocs: number;
}

export interface ProjectMutation {
  ok: boolean;
  added?: boolean;
  id?: string;
}

export interface SessionsQuery {
  projectId?: string;
  query?: string;
  limit?: number;
  archived?: boolean;
}

export interface ToolBlock {
  type: "tool";
  id: string;
  name: string;
  args?: unknown;
  summary?: string;
  done?: boolean;
  isError?: boolean;
  result?: string;
  durationMs?: number | null;
}

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ThinkingBlock {
  type: "thinking";
  text: string;
}

export type MessageBlock = TextBlock | ThinkingBlock | ToolBlock;

export interface HistoryItem {
  id: string;
  imageCount?: number;
  kind: "user" | "assistant" | "notice";
  text?: string;
  blocks?: MessageBlock[];
  streaming?: boolean;
  timestamp?: number;
  stopReason?: string | null;
  errorMessage?: string | null;
  model?: string;
  tone?: string;
}

export interface HistoryTurn {
  id: string;
  offset: number;
  preview: string;
  timestamp?: number;
}

export interface SessionStats {
  turns?: number | null;
  modelCalls?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
  cacheTotal?: number | null;
  totalTokens?: number | null;
  requestTokens?: number | null;
  contextTokens?: number | null;
  contextWindow?: number | null;
  contextPercent?: number | null;
  contextMessageTokens?: number | null;
  cacheHitPercent?: number | null;
  cacheHitAveragePercent?: number | null;
  cacheHitSampleCount?: number | null;
  cost?: number | null;
  ttftMs?: number | null;
  totalMs?: number | null;
  tps?: number | null;
  endToEndTps?: number | null;
  sessionTps?: number | null;
}

export interface TodoItem {
  id: string;
  text: string;
  status: "pending" | "running" | "completed";
}

export interface AcpModelRate {
  rate: number;
  was?: number;
  free?: boolean;
}

export interface AcpConfigOptionValue {
  value: string;
  name: string;
  description?: string;
  group?: string;
  /** magpie 本地倍率（pideck-core 注解，非 ACP wire 字段）。 */
  rate?: AcpModelRate;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: "select" | "boolean" | string;
  currentValue: string | boolean;
  options?: AcpConfigOptionValue[];
  lockedReason?: string;
}

export interface AcpHistoryState {
  model?: ModelInfo | null;
  thinkingLevel?: string | null;
  configOptions?: AcpConfigOption[];
  models?: ModelInfo[];
}

export interface HistoryResponse {
  /** pi 当前分支的最后一次选模或回复，不受分页影响。 */
  branchModel?: Pick<ModelInfo, "provider" | "id">;
  /** ACP 归档最近一次记录的模型、思考与预设参数快照。 */
  acpState?: AcpHistoryState | null;
  /** 未提供时按工具记录推算；空数组表示计划已清空。 */
  todos?: TodoItem[];
  /** 首屏之前的用户发言索引，不包含工具结果或原图。 */
  earlierTurns?: HistoryTurn[];
  sessionId: string;
  cwd: string;
  items: HistoryItem[];
  total: number;
  /** 本页右侧相邻消息的稳定 ID，用于校验翻页期间分支是否错位。 */
  boundaryId?: string | null;
  branchRevision?: string;
  cursorMismatch?: boolean;
  /** 本页第一条消息在活动分支中的绝对索引。 */
  start: number;
  hasMore: boolean;
  stats?: SessionStats | null;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export interface FileTreeResponse {
  path: string;
  entries: FileEntry[];
  total: number;
  truncated: boolean;
}

export interface FileSearchResponse {
  query: string;
  items: FileEntry[];
}

export interface FileContent {
  path: string;
  name: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
  absolutePath?: string;
  relativePath?: string;
  writable?: boolean;
}

export interface FileWriteResult {
  ok: boolean;
  path: string;
  absolutePath: string;
  relativePath?: string | null;
  size: number;
}

export interface GitFile {
  path: string;
  index: string;
  worktree: string;
  status: string;
}

export interface GitStatus {
  isRepo: boolean;
  branch: string;
  upstream?: string;
  upstreamGone?: boolean;
  ahead?: number;
  behind?: number;
  files: GitFile[];
  clean: boolean;
}

export interface GitDiff {
  diff: string;
  truncated: boolean;
}

export interface GitBranches {
  isRepo: boolean;
  current: string;
  branches: string[];
}

export interface GitCommitSummary {
  hash: string;
  shortHash: string;
  authorName: string;
  authorEmail: string;
  committedAt: number;
  refs: string[];
  parents: string[];
  subject: string;
  body: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export interface GitCommitFile {
  path: string;
  oldPath?: string;
  status: string;
  insertions: number;
  deletions: number;
  binary: boolean;
}

export interface GitLogResponse {
  isRepo: boolean;
  commits: GitCommitSummary[];
  hasMore: boolean;
}

export interface GitCommitDetail {
  commit: GitCommitSummary;
  files: GitCommitFile[];
}

export type PiRuntimeMode = "auto" | "native" | "wsl";

export interface PiCandidate {
  mode: "native" | "wsl" | string;
  source: string;
  sourceLabel: string;
  command: string;
  program: string;
  args: string[];
  wslDistro?: string | null;
  wslCommand?: string | null;
  version?: string | null;
  available: boolean;
  error?: string | null;
}

export interface PiDetectInput {
  piRuntimeMode?: PiRuntimeMode | string;
  piExecutablePath?: string;
  piNodePath?: string;
  piCliPath?: string;
  piWslDistro?: string;
  piWslExecutablePath?: string;
  scanCandidates?: boolean;
}

export interface PiStatus {
  available: boolean;
  command: string;
  version: string;
  agentDir: string;
  mode?: PiRuntimeMode | string;
  resolvedMode?: "native" | "wsl" | string;
  source?: string;
  sourceLabel?: string;
  program?: string;
  args?: string[];
  wslDistro?: string | null;
  wsl?: boolean;
  error?: string | null;
  wslAvailable?: boolean;
  wslDistros?: string[];
  platform?: string;
  candidates?: PiCandidate[];
}

export interface ChatImage {
  type: "image";
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  data: string;
}

export interface ModelInfo {
  providerName?: string;
  groupName?: string;
  groupDisabled?: boolean;
  supportsImages?: boolean | null;
  provider: string;
  id: string;
  name: string;
  description?: string | null;
  rate?: AcpModelRate | null;
  reasoning?: boolean;
  contextWindow?: number | null;
  maxTokens?: number | null;
  thinkingLevelMap?: ThinkingLevelMap | null;
  defaultThinkingLevel?: string | null;
  cost?: ModelCostConfig | null;
}

export interface ChatRetryState {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  errorMessage: string;
  startedAt?: number;
  inFlight?: boolean;
}

export type TaskDialog = { id: string } & (
  | { kind: "ask"; questions: { question: string; options: string[]; multiple: boolean }[] }
  | { kind: "plan"; title: string; steps: string[] }
);
export type TaskAnswer = string[][] | true | null;

export interface ChatState {
  compacting?: boolean;
  dialog?: TaskDialog | null;
  planning?: boolean;
  todos?: TodoItem[] | null;
  status: string;
  streaming: boolean;
  error?: string | null;
  sessionFile?: string | null;
  sessionId?: string | null;
  model?: ModelInfo | null;
  thinkingLevel?: string | null;
  configOptions?: AcpConfigOption[];
  /** ACP initialize 协商的图片输入能力；pi 仍使用模型能力。 */
  supportsImages?: boolean;
  retry?: ChatRetryState | null;
  updatedAt?: number;
  stats?: SessionStats | null;
}

export interface ChatEvent {
  kind: string;
  [key: string]: unknown;
}

export interface ChatCommandInfo {
  name: string;
  description: string;
  source: string;
}

export interface ChatOpenResponse {
  reused: boolean;
  backend?: "pi" | "acp" | string;
  engineId: number;
  runtimeId?: number;
  staleHistory?: boolean;
  cursor: number;
  events: ChatEvent[];
  liveMessages?: HistoryItem[];
  state: ChatState;
  models: ModelInfo[];
  commands?: ChatCommandInfo[];
}

export interface ChatRuntime {
  attention?: import("./notifications").Attention | null;
  runtimeId: number;
  backend: "pi" | string;
  key?: string;
  projectId: string;
  cwd?: string;
  pid?: number;
  alive?: boolean;
  active?: boolean;
  status: string;
  streaming: boolean;
  error?: string | null;
  sessionFile?: string | null;
  sessionId?: string | null;
  model?: ModelInfo | null;
  thinkingLevel?: string | null;
  updatedAt?: number;
  cursor?: number;
  bufferSize?: number;
}

export interface IdleRuntimePolicy {
  autoRelease: boolean;
  keepCount: number;
  timeoutMin: number;
}

export function supportsChatAcpProtocol(protocol: string): boolean {
  return protocol === "acp" || protocol === "codex-app-server";
}

export interface ChatRuntimesResponse {
  acpRuntimes?: ChatRuntime[];
  runtimes: ChatRuntime[];
  activeRuntimeId?: number | null;
  maxRuntimes?: number;
  streamingCount?: number;
  idleCount?: number;
  idlePolicy?: IdleRuntimePolicy;
}

export interface ChatCloseTarget {
  runtimeId?: number;
  projectId?: string;
  sessionFile?: string;
  sessionId?: string;
  backend?: string;
  onlyIfIdle?: boolean;
  allIdle?: boolean;
  keepActive?: boolean;
}

export interface AcpPreview {
  revision?: string;
  defaultModelId?: string | null;
  models: ModelInfo[];
  configOptions: AcpConfigOption[];
}

export interface AcpToolInfo {
  id: string;
  name: string;
  command: string;
  args: string[];
  protocol: string;
  env?: Record<string, string>;
  permissionLevel: string;
  enabled: boolean;
  presetId?: string | null;
  homepage?: string | null;
  createdAt: number;
  status: "installed" | "missing" | "npx-ready" | "unknown" | string;
  statusDetail?: string;
  isDefault?: boolean;
  defaultModelId?: string;
  sessionPreview?: AcpPreview;
}

export interface AcpToolState {
  enabled: boolean;
  defaultBackend: string;
  defaultAcpToolId: string;
  tools: AcpToolInfo[];
}

export interface AcpPresetInfo {
  id: string;
  name: string;
  command: string;
  args: string[];
  protocol: string;
  homepage: string;
  installKind: "npx" | "npm" | "manual" | string;
  installPackage: string;
  permissionLevel: string;
  description: string;
  status: "installed" | "missing" | "npx-ready" | "unknown" | string;
  statusDetail: string;
  added: boolean;
}

export interface ModelCatalogResponse {
  unavailableProviders?: string[];
  ambiguousDefault?: boolean;
  models: ModelInfo[];
  thinkingLevels: string[];
  defaultModel?: ModelInfo | null;
  defaultThinkingLevel?: string;
  syncedAt: number;
  source?: string;
}

export type ThinkingLevelMap = Record<string, string | null>;

export interface ModelRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelCostConfig extends ModelRates {
  tiers?: (ModelRates & { inputTokensAbove: number })[];
  imageOutput?: number;
}

export interface ModelConfigItem {
  id: string;
  name: string;
  type: "chat" | "image" | "classifier" | string;
  api: string;
  reasoning?: boolean | null;
  thinkingLevelMap?: ThinkingLevelMap | null;
  defaultThinkingLevel?: string | null;
  promptCache?: Record<string, unknown> | null;
  inputLimits?: Record<string, unknown> | null;
  samplingParams?: Record<string, unknown> | null;
  samplingParamsByThinkingLevel?: Record<string, unknown> | null;
  compat?: Record<string, unknown> | null;
  input: Array<"text" | "image">;
  contextWindow?: number | null;
  maxTokens?: number | null;
  cost?: ModelCostConfig | null;
}

export interface ProviderGroup {
  parentId: string;
  name: string;
  disabled?: boolean;
  inheritBaseUrl?: boolean;
  inheritApi?: boolean;
  inheritHeaders?: boolean;
}

export interface ModelConfigProvider {
  group?: ProviderGroup;
  id: string;
  source: "both" | "models" | "auth" | string;
  baseUrl: string;
  api: string;
  apiKey: string;
  apiKeySource: "auth" | "oauth" | "models" | "none" | string;
  apiKeyMode: "key" | "env" | string;
  authType: string;
  headers: Record<string, string>;
  authHeader?: boolean | null;
  models: ModelConfigItem[];
  discoveredModels: ModelInfo[];
}

export interface ModelConfigDiagnostic {
  file: string;
  message: string;
}

export interface PiAuthProvider {
  id: string;
  name: string;
  apiKey: boolean;
  oauth?: string;
}

export interface PiAuthState {
  done: boolean;
  browser?: { url: string; code?: string; instructions?: string };
  prompt?: {
    id: number;
    type: "select" | "text" | "secret" | "manual_code";
    message: string;
    placeholder?: string;
    options?: { id: string; label: string }[];
  } | null;
}

export interface PiAuthApi {
  list(): Promise<PiAuthProvider[]>;
  start(provider: string, method: "api_key" | "oauth"): Promise<{ ticket: string }>;
  poll(ticket: string): Promise<PiAuthState>;
  answer(ticket: string, id: number, value: string): Promise<void>;
  cancel(ticket: string): Promise<void>;
}

export interface ModelConfigResponse {
  agentDir: string;
  defaultProvider: string;
  defaultModel: string;
  defaultThinkingLevel: string;
  capabilityReferences?: ModelInfo[];
  providers: ModelConfigProvider[];
  diagnostics: ModelConfigDiagnostic[];
}

export interface SaveProviderInput {
  group?: ProviderGroup | null;
  id: string;
  originalId?: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  apiKeyMode?: "key" | "env";
  localPlaceholderKey?: string;
  syncAuthOnly?: boolean;
  authHeader?: boolean | null;
  headers?: Record<string, string>;
  models: ModelConfigItem[];
}

export interface ModelConfigMutationResponse {
  ok: boolean;
  providerId?: string;
  config: ModelConfigResponse;
  catalog: ModelCatalogResponse;
}

export interface SetModelDefaultsInput {
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: string;
}

export interface TestModelInput {
  providerId: string;
  modelId: string;
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  apiKeyMode?: "key" | "env";
  localPlaceholderKey?: string;
  headers?: Record<string, string>;
  model?: ModelConfigItem;
}

export interface TestModelResponse {
  success: boolean;
  latencyMs: number;
  model?: string | null;
  snippet?: string | null;
  error?: string | null;
}

export interface AppSettings {
  language?: import("./i18n/format").Language;
  uiPluginPrefs?: import("./plugins/registry").PluginPrefs;
  workspaceProfiles?: import("./plugins/profiles").WorkspaceProfiles;
  uiPluginValues?: import("./plugins/pluginValues").PluginValues;
  aiPluginPrefs?: import("./plugins/aiWorkflows").AiPluginPrefs;
  aiPluginDefaults?: Partial<Record<import("./plugins/aiWorkflows").AiPluginId, string>>;
  version: number;
  defaultBackend: "pi" | "acp" | string;
  defaultAcpToolId: string;
  acpEnabled: boolean;
  kimiWorkShareRoot: string;
  customPiSessionDir: string;
  piRuntimeMode?: PiRuntimeMode | string;
  piExecutablePath?: string;
  piNodePath?: string;
  piCliPath?: string;
  piWslDistro?: string;
  piWslExecutablePath?: string;
  theme?: string;
  lastSettingsCategory?: string | null;
  favoriteModels?: string[];
  composerMetric?: "context" | "used" | "total" | "cache" | "speed" | "ttft" | "cost" | "ring";
  defaultEditorId?: string;
  editorOpenMode?: EditorOpenMode;
  idleRuntimeAutoRelease?: boolean;
  idleRuntimeKeepCount?: number;
  idleRuntimeTimeoutMin?: number;
  trayEnabled?: boolean;
  closeToTray?: boolean;
  acpToolCount: number;
}

export type EditorOpenMode = "builtin" | "default" | "ask";

export interface DetectedEditor {
  id: string;
  name: string;
  command: string;
  platform: string;
  isSystem?: boolean;
}

export interface OpenInEditorInput {
  path: string;
  editorId: string;
  line?: number;
  column?: number;
}

export interface LocalImageData {
  dataUrl: string;
  mimeType: string;
  path: string;
  name: string;
  size: number;
}

export interface SettingsPaths {
  stateDir: string;
  installDir?: string;
  piAgentDir?: string;
  settingsFile: string;
  workspaceFile: string;
  indexFile: string;
  acpArchiveDir: string;
  importCatalogFile: string;
  importsDir: string;
  legacyDataDir: string;
}

export interface SettingsResponse {
  uiPlugins?: import("./plugins/registry").PluginFiles;
  settings: AppSettings;
  paths: SettingsPaths;
  presets: { presets: AcpPresetInfo[] };
  acp: AcpToolState;
}

export interface ImportSourceInfo {
  id: string;
  name: string;
  description: string;
  root: string;
  available: boolean;
  note: string;
  imported: number;
}

export interface ImportsSourcesResponse {
  sources: ImportSourceInfo[];
  importedSessions: number;
  catalogFile: string;
  importDir: string;
}

export interface ImportSessionSummary {
  source: string;
  sessionId: string;
  sourcePath: string;
  title: string;
  preview: string;
  cwd: string;
  updatedAt: number;
  messageCount: number;
  status: "new" | "current" | "outdated" | string;
  importedSessionId?: string | null;
}

export interface ImportScanResponse {
  source: string;
  projectId: string;
  total: number;
  sessions: ImportSessionSummary[];
}

export interface ImportReport {
  imported: number;
  skipped: number;
  failed: Array<{ sourcePath: string; title: string; error: string }>;
  results: Array<{ sourceSessionId: string; importedSessionId: string; title: string; messageCount: number }>;
}

export interface AcpDiscoveredSession {
  sessionId: string;
  cwd: string;
  title: string;
  createdAt?: number | null;
  updatedAt?: number | null;
  toolId: string;
  toolName: string;
  imported: boolean;
  pideckId?: string;
}

export interface AcpDiscoveryResponse {
  projectId: string;
  sessions: AcpDiscoveredSession[];
  errors: Array<{ toolId: string; toolName: string; message: string }>;
}

export interface AcpImportReport {
  ok: boolean;
  imported: number;
  skipped: number;
  failed: number;
  errors: Array<{ sessionId: string; error: string }>;
}

type ComputerWindow = { window: number; title: string };

type ComputerPoint = { x: number; y: number };
export type ClickPreview = { id: string; u: number; v: number };

export interface ComputerState {
  pauseId?: number | null;
  paused?: boolean;
  finishing?: boolean;
  point?: ComputerPoint | null;
  enabled: boolean;
  pending?: { id: string; title: string; target?: string | null; detail: string; disturb: boolean; background?: boolean; clickPreview?: ClickPreview; level?: string; canAllowScroll?: boolean; canAllowTree?: boolean; otherWindows?: ComputerWindow[]; appBundle?: string | null } | null;
  sessionAuto?: boolean;
  running?: boolean;
  hotkey?: boolean;
  overlay?: boolean | null;
  operation?: string | null;
  operationTarget?: string | null;
  scroll?: { target: string; window: number; remaining: number; step: string } | null;
  progress?: string | null;
  grant?: string | null;
  grantedWindows?: ComputerWindow[];
  browseRemaining?: number | null;
  recent?: { id: string; title: string; target?: string | null; point?: ComputerPoint | null; outcome: string; hint?: string | null }[];
  previewId?: string | null;
}

export interface ComputerPolicy {
  autoRead: boolean;
  rules: Record<string, "ask" | "block" | "allow">;
}

export interface ComputerDriver {
  version: string;
  state: "missing" | "installed" | "ready" | "invalid" | "unreadable" | "installFailed" | "startFailed";
  reason?: "osVersion" | "dependencies" | "session" | "locked" | "accessibility" | "recording";
}

export interface ComputerPreference {
  platform?: "windows" | "macos" | "linux";
  policy: ComputerPolicy;
  policyError: boolean;
  supported: boolean;
  enabled: boolean;
  hotkey: boolean;
  saveFailed: boolean;
}

export type ComputerCommand =
  | { action: "pause" | "resume"; id: number }
  | { action: "disable" | "revoke" | "revokeScroll" | "revokeSession" }
  | { action: "allowTree" | "allowBrowse"; id: string; extraWindows?: number[] }
  | { action: "allowScroll"; id: string; flexible?: boolean }
  | { action: "allowSession" | "allowAlways" | "allow" | "deny" | "preview"; id: string };

export interface ChatPollResponse {
  computer?: ComputerState;
  cursor: number;
  events: ChatEvent[];
  skipped: boolean;
  state: ChatState;
  models: ModelInfo[];
  commands?: ChatCommandInfo[];
}

export interface ProjectWatchSignature {
  filesKey: string;
  gitKey: string;
  sessionsKey: string;
  fileCount: number;
  truncated: boolean;
}

export interface TerminalShellInfo {
  id: string;
  label: string;
  available: boolean;
  default?: boolean;
}

export interface TerminalTabInfo {
  id: string;
  projectId: string;
  title: string;
  shell: string;
  shellLabel: string;
  cwd: string;
  running: boolean;
  exitCode: number | null;
  startedAt: number;
}

export interface TerminalCreateResponse {
  tab: TerminalTabInfo;
  cursor: number;
}

export interface TerminalPollResponse {
  id: string;
  cursor: number;
  data: string;
  running: boolean;
  exitCode: number | null;
  dropped: boolean;
}

export type AgentApiAction =
  | { op: "status" | "start" | "stop" }
  | { op: "grant"; name: string; projectIds: string[]; readHistory?: boolean; includeToolOutput?: boolean; sendMessages?: boolean; delegateTasks?: boolean; messageLimit?: number }
  | { op: "revoke" | "activity"; id: string }
  | { op: "cancelRequest" | "approveDelegation" | "rejectDelegation" | "cancelDelegation"; id: string; requestId: string };
export interface AgentApiRequest {
  projectId: string;
  requestId: string;
  status: "running" | "done" | "failed" | "cancelled";
  elapsedMs: number;
}
export interface AgentApiDelegation {
  requestId: string;
  projectId: string;
  projectName: string;
  projectPath: string;
  status: AgentApiRequest["status"] | "pending" | "rejected";
  message?: string;
}
export interface AgentApiGrant {
  id: string;
  name: string;
  projectIds: string[];
  readHistory: boolean;
  includeToolOutput: boolean;
  sendMessages: boolean;
  delegateTasks: boolean;
  restProjectsSeen: boolean;
  mcpToolsSeen: boolean;
  pendingCount?: number;
  delegations?: AgentApiDelegation[];
  messageLimit?: number;
  messageCount?: number;
  requests?: AgentApiRequest[];
}
export interface AgentApiPending {
  pendingCount: number;
  grantId?: string;
}
export interface AgentApiStatus {
  running: boolean;
  origin: string;
  projects: { id: string; name: string }[];
  grants: AgentApiGrant[];
}

export type PiResourceKind = "mcp" | "extensions" | "skills" | "prompts";
export interface PiResource { id: string; name: string; detail: string; enabled?: boolean | null; package?: boolean; reference?: boolean; identity?: string; installed?: boolean; updatable?: boolean; skillOrigin?: "shared" | "link" }
export interface SkillHubResult { id: string; source: string; skillId: string; name: string; installs: number }
export interface SkillHubReply { status: number; text: string }
export type PackageChange = { source: string; action: "install" | "update" | "remove"; version: string };
export type ResourceList = { items: PiResource[]; version: string };
export type PiResourceAction = {
  kind: PiResourceKind; action: "list" | "toggle" | "add" | "read" | "edit" | "remove" | "installHub";
  version?: string; id?: string; source?: string; skillId?: string; enabled?: boolean; content?: string; description?: string; revision?: string;
};
export type PiResourceReply = ResourceList | { content: string; revision?: string };

export interface MemoryReviewConfig {
  enabled: boolean;
  time: string;
  model: { provider: string; id: string } | null;
}
export interface MemoryReview extends MemoryReviewConfig {
  pending: number;
  running: boolean;
  nextAt: number | null;
  lastAt: number | null;
  lastResult: "learned" | "empty" | "failed" | null;
  added: number;
  error: string | null;
}
export interface LegacyMemoryPreview {
  entries: { id: string; project: string; file: string; content: string }[];
  duplicates: number; invalid: number; unmatched: number; imported: number;
}
export interface MemoryPageRequest { index: number; term: string; projects: string[] }
export interface MemoryPage { index: number; pages: number; total: number; matched: number }
export type MemoryAction =
  | { action: "previewLegacy" }
  | { action: "importLegacy"; ids: string[] }
  | { action: "list" }
  | { action: "configure"; enabled: boolean; learn: boolean }
  | ({ action: "configureReview" } & MemoryReviewConfig)
  | { action: "runReview" }
  | { action: "save"; id?: number; project: string; content: string; temporary: boolean; pinned: boolean }
  | { action: "delete"; id: number };
export interface MemoryItem {
  id: number; project: string; content: string; pinned: boolean;
  source: string; session?: string | null; updated: number; expires: number | null;
}
export interface MemoryState { enabled: boolean; learn: boolean; items: MemoryItem[]; review: MemoryReview; page?: MemoryPage; legacy?: LegacyMemoryPreview }

export interface PaymentTicket {
  ticket: string;
  status: string;
  qr: string;
  canOpen: boolean;
  expiresAt?: number;
}

export interface CommerceApi {
  start(manual: boolean): Promise<{ flow: string; manual?: boolean }>;
  cancel(flow: string): Promise<void>;
  finish(flow: string, code?: string): Promise<{ pending: true } | { count: number }>;
  install(apiKey: string): Promise<{ count: number }>;
  sync(): Promise<{ count: number }>;
  discounts(): Promise<Record<string, number>>;
  balance(): Promise<{ balance: number }>;
  account(): Promise<{ account: string; mask: string }>;
  create(account: string, amount: number): Promise<PaymentTicket>;
  watcha(): Promise<PaymentTicket>;
  status(ticket: string): Promise<{ status: string }>;
  open(ticket: string): Promise<void>;
  close(ticket: string): Promise<void>;
}

export type PluginRecordScope = { pluginId: string; projectId: string; collection: string };
export type PluginRecord = { id: string; title: string; body: string };
export type PluginRecords = { revision: number; items: PluginRecord[] };

export interface ConfigSyncRequest {
  action: "push" | "pull" | "export" | "import";
  token?: string;
  path?: string;
  password: string;
  providers: boolean;
  auth: boolean;
  preferences: boolean;
  revision?: string;
  overwrite?: boolean;
}

export interface ConfigSyncReply {
  revision: string;
  providers: number;
  auth: number;
  preferences: boolean;
  added: string[];
  conflicts: string[];
  remoteExists: boolean;
}

export interface PideckApi {
  configSync(input: ConfigSyncRequest): Promise<ConfigSyncReply>;
  pickConfigPath(action: "export" | "import"): Promise<string | null>;
  pluginRecordsGet(scope: PluginRecordScope): Promise<PluginRecords>;
  pluginRecordsSave(input: PluginRecordScope & PluginRecords): Promise<PluginRecords>;
  commerce?: CommerceApi;
  memory(action: MemoryAction & { page?: MemoryPageRequest }): Promise<MemoryState>;
  schedules(action: ScheduleAction): Promise<ScheduledTask[]>;
  info(): Promise<AppInfo>;
  projects(): Promise<ProjectsResponse>;
  sessions(query?: SessionsQuery): Promise<SessionsResponse>;
  sessionsByIds(ids: string[]): Promise<SessionsResponse>;
  searchSessions(query: string, limit?: number, projectId?: string): Promise<SearchResponse>;
  indexStatus(): Promise<IndexStatus>;
  indexRebuild(): Promise<IndexStatus>;
  addProject(path: string, name?: string): Promise<ProjectMutation>;
  removeProject(id: string): Promise<{ ok: boolean }>;
  renameProject(id: string, name: string): Promise<{ ok: boolean; name: string }>;
  pinProject(id: string, pinned: boolean): Promise<{ ok: boolean }>;
  createProjectGroup(name: string, projectIds: string[]): Promise<{ ok: boolean; id: string }>;
  updateProjectGroup(
    id: string,
    patch: { name?: string; projectIds?: string[]; collapsed?: boolean },
  ): Promise<{ ok: boolean }>;
  deleteProjectGroup(id: string): Promise<{ ok: boolean }>;
  saveSidebarState?(patch: { selectedProjectId?: string | null; expandedProjectIds?: string[] }): Promise<{ ok: boolean }>;
  modelCatalog?(): Promise<ModelCatalogResponse>;
  modelCatalogSync?(): Promise<ModelCatalogResponse>;
  piAuth?: PiAuthApi;
  modelConfigGet?(): Promise<ModelConfigResponse>;
  modelConfigSaveProvider?(input: SaveProviderInput): Promise<ModelConfigMutationResponse>;
  modelConfigDeleteProvider?(id: string): Promise<ModelConfigMutationResponse>;
  modelConfigSetDefaults?(input: SetModelDefaultsInput): Promise<ModelConfigMutationResponse>;
  modelConfigTestModel?(input: TestModelInput): Promise<TestModelResponse>;
  pinSession(sessionId: string, pinned: boolean): Promise<{ ok: boolean }>;
  renameSession(sessionId: string, title: string): Promise<{ ok: boolean; title: string }>;
  archiveSession(sessionId: string, archived: boolean): Promise<{ ok: boolean; archived: boolean }>;
  deleteSession(sessionId: string): Promise<{ ok: boolean }>;
  copySession(sessionId: string): Promise<SessionCopyResponse>;
  exportSessionHtml(sessionId: string): Promise<SessionExportResponse>;
  exportSessionMarkdown(sessionId: string): Promise<SessionExportResponse>;
  forkSession(sessionId: string, messageId: string): Promise<SessionForkResponse>;
  messageImages(sessionId: string, messageId: string): Promise<ChatImage[]>;
  toolImages?(sessionId: string, toolCallId: string): Promise<ChatImage[]>;
  toolOutput?(sessionId: string, toolCallId: string): Promise<{ text: string }>;
  history(filePath: string, limit?: number, archivePath?: string, beforeIndex?: number, turnLimit?: number, beforeId?: string): Promise<HistoryResponse>;
  fileTree(projectId: string, path?: string): Promise<FileTreeResponse>;
  fileRead(projectId: string, path: string): Promise<FileContent>;
  fileReadPath?(input: { projectId?: string; path: string }): Promise<FileContent>;
  fileWritePath?(input: { projectId?: string; path: string; content: string }): Promise<FileWriteResult>;
  savePaste(text: string): Promise<string>;
  fileSearch(projectId: string, query: string, limit?: number): Promise<FileSearchResponse>;
  projectWatch(projectId: string): Promise<ProjectWatchSignature>;
  terminalShells(): Promise<{ shells: TerminalShellInfo[]; default: string }>;
  terminalList(projectId: string): Promise<{ tabs: TerminalTabInfo[] }>;
  terminalCreate(projectId: string, shell?: string): Promise<TerminalCreateResponse>;
  terminalInput(id: string, data: string): Promise<{ ok: boolean }>;
  terminalResize(id: string, cols: number, rows: number): Promise<{ ok: boolean }>;
  terminalPoll(id: string, since: number): Promise<TerminalPollResponse>;
  terminalStop(id: string): Promise<{ ok: boolean; tab: TerminalTabInfo }>;
  terminalRestart(id: string): Promise<TerminalCreateResponse>;
  terminalClose(id: string): Promise<{ ok: boolean }>;
  gitStatus(projectId: string): Promise<GitStatus>;
  gitDiff(projectId: string, path?: string): Promise<GitDiff>;
  gitStage(projectId: string, paths: string[]): Promise<{ ok: boolean; status: GitStatus }>;
  gitUnstage(projectId: string, paths: string[]): Promise<{ ok: boolean; status: GitStatus }>;
  enhanceInput(text: string): Promise<{ text: string }>;
  generateCommitMessage(projectId: string): Promise<{ text: string }>;
  predictNextInput(history: string): Promise<{ text: string }>;
  gitCommit(projectId: string, message: string): Promise<{ ok: boolean; summary: string; status: GitStatus }>;
  gitBranches(projectId: string): Promise<GitBranches>;
  gitCheckout(projectId: string, branch: string): Promise<{ ok: boolean; branch: string; status: GitStatus }>;
  gitCreateBranch(projectId: string, branch: string): Promise<{ ok: boolean; branch: string; status: GitStatus }>;
  gitDiscardAll(projectId: string): Promise<{ ok: boolean; status: GitStatus }>;
  gitPush(projectId: string): Promise<{ ok: boolean; published: boolean; upstream: string; output: string; status: GitStatus }>;
  gitPull(projectId: string): Promise<{ ok: boolean; upstream: string; output: string; status: GitStatus }>;
  gitDiscard(projectId: string, paths: string[]): Promise<{ ok: boolean; status: GitStatus }>;
  gitLog(projectId: string, limit?: number, skip?: number): Promise<GitLogResponse>;
  gitCommitDetail(projectId: string, hash: string): Promise<GitCommitDetail>;
  gitCommitDiff(projectId: string, hash: string, path?: string): Promise<GitDiff>;
  network: NetworkApi;
  searchPiMarket(query: string, refresh?: boolean): Promise<MarketResult>;
  searchSkills(query: string): Promise<SkillHubReply>;
  piPackage(input: PackageChange): Promise<ResourceList>;
  agentApiPending(): Promise<AgentApiPending>;
  agentApi(action: AgentApiAction): Promise<AgentApiStatus & { token?: string }>;
  piResources(input: PiResourceAction): Promise<PiResourceReply>;
  piStatus(): Promise<PiStatus>;
  piDetect?(input?: PiDetectInput): Promise<PiStatus>;
  chatOpen(
    projectId: string,
    sessionFile?: string,
    options?: { backend?: string; provider?: string; sessionId?: string; acpToolId?: string; historyLoadedAt?: number; reuseOnly?: boolean },
  ): Promise<ChatOpenResponse>;
  chatPoll(since: number, runtimeId?: number): Promise<ChatPollResponse>;
  computerDriver(action: "status" | "install" | "test"): Promise<ComputerDriver>;
  computerApps(): Promise<string[]>;
  computerSettings(input: { enabled?: boolean; policy?: ComputerPolicy; palette?: Record<"paper" | "ink" | "danger" | "info" | "running" | "line", string> }): Promise<ComputerPreference>;
  chatComputer(runtimeId: number, command: ComputerCommand): Promise<{ ok: true; image?: string }>;
  chatSend(message: string, images?: ChatImage[], runtimeId?: number, backend?: "pi" | "acp", streamingBehavior?: "steer"): Promise<{ ok: boolean; disposition?: unknown }>;
  chatAbort(runtimeId?: number, acpEngineId?: number): Promise<{ ok: boolean }>;
  chatAnswer(runtimeId: number, id: string, answer: TaskAnswer): Promise<{ ok: boolean }>;
  chatPermission(id: string, optionId: string): Promise<{ ok: boolean }>;
  chatSetModel(provider: string, modelId: string, runtimeId?: number): Promise<{ ok: boolean; state: ChatState; models?: ModelInfo[] }>;
  chatSetThinking(level: string, runtimeId?: number): Promise<{ ok: boolean; state: ChatState; models?: ModelInfo[] }>;
  chatSetConfigOption?(configId: string, value: string | boolean): Promise<{ ok: boolean; state: ChatState; models?: ModelInfo[] }>;
  chatCompact(customInstructions?: string): Promise<{ ok: boolean; compaction?: unknown; state?: ChatState }>;
  chatSync(runtimeId?: number): Promise<{ state: ChatState }>;
  chatRuntimes(): Promise<ChatRuntimesResponse>;
  chatClose(target?: ChatCloseTarget): Promise<{ ok: boolean; closed?: number[] }>;
  settingsGet(): Promise<SettingsResponse>;
  settingsUpdate(patch: Record<string, unknown>): Promise<{ ok: boolean; settings: unknown }>;
  updaterStatus(): Promise<UpdateStatus>;
  updaterCheck(): Promise<UpdateStatus>;
  updaterDownload(): Promise<UpdateStatus>;
  updaterCancelDownload(): Promise<UpdateStatus>;
  updaterInstall(): Promise<UpdateStatus>;
  updaterUpdatePrefs(patch: UpdateSourcePrefs & {
    channel?: "stable" | "beta";
    autoCheck?: boolean;
    autoDownload?: boolean;
    customFeedUrl?: string;
  }): Promise<UpdateStatus>;
  updaterReset(): Promise<UpdateStatus>;
  acpPresets(): Promise<{ presets: AcpPresetInfo[] }>;
  acpTools(): Promise<AcpToolState>;
  acpRefreshModels?(id: string, revision: string): Promise<AcpPreview>;
  acpAddPreset(presetId: string): Promise<{ ok: boolean; tool: AcpToolInfo }>;
  acpAddCustom(input: { name: string; command: string; args: string[]; env?: Record<string, string>; permissionLevel?: string }): Promise<{ ok: boolean; tool: AcpToolInfo }>;
  acpUpdateTool(id: string, patch: Record<string, unknown>): Promise<{ ok: boolean; tool: AcpToolInfo }>;
  acpRemoveTool(id: string): Promise<{ ok: boolean }>;
  importsSources(): Promise<ImportsSourcesResponse>;
  importsScan(input: { source: string; projectId: string; sourcePaths?: string[] }): Promise<ImportScanResponse>;
  importsImport(input: { source: string; projectId: string; sourcePaths?: string[] }): Promise<ImportReport>;
  acpDiscover(input: { projectId: string; toolId?: string }): Promise<AcpDiscoveryResponse>;
  acpImportSessions(input: {
    projectId: string;
    toolId: string;
    sessions: Array<{ sessionId: string; cwd: string; title?: string; createdAt?: number | null; updatedAt?: number | null }>;
  }): Promise<AcpImportReport>;
  detectEditors?(): Promise<{ editors: DetectedEditor[] }>;
  openInEditor?(input: OpenInEditorInput): Promise<{ ok: boolean; editorId: string; editorName: string; path: string }>;
  openAppDir?(kind: AppDirectoryKind): Promise<{ ok: boolean; kind: string; path: string }>;
  openImageData?(input: { dataUrl: string; name?: string }): Promise<{ ok: boolean; path: string }>;
  readLocalImage?(input: { projectId?: string; path: string; projectOnly?: boolean }): Promise<LocalImageData>;
  sessionGoals?(): Promise<{ goals: Record<string, SessionGoal> }>;
  setSessionGoal?(sessionId: string, goal: SessionGoal): Promise<{ ok: boolean }>;
  deleteSessionGoal?(sessionId: string): Promise<{ ok: boolean }>;
}

async function request<T>(route: string, body: Record<string, unknown> = {}): Promise<T> {
  const raw = await Core.request(route, JSON.stringify(body));
  return JSON.parse(raw) as T;
}

/** 真实实现：所有调用都落到 ext/pideck-core 的 Rust 模块。 */
export const coreApi: PideckApi = {
  configSync: input => request<ConfigSyncReply>("configSync", { ...input }),
  pickConfigPath: action => {
    const filters = [{ name: tr("PiDeck 配置"), extensions: ["json"] }];
    return action === "export"
      ? FileDialog.saveFile({ title: tr("导出到新文件"), fileName: "pideck-config.json", filters })
      : FileDialog.openFile({ title: tr("选择配置文件"), filters });
  },
  memory: ({ action, ...args }) => request<MemoryState>("memory." + action, args),
  schedules: (action) => request<ScheduledTask[]>("schedules", action),
  info: () => request<AppInfo>("app.info"),
  projects: () => request<ProjectsResponse>("projects.list"),
  sessions: (query = {}) => request<SessionsResponse>("sessions.list", query as Record<string, unknown>),
  sessionsByIds: (ids) => request<SessionsResponse>("sessions.byIds", { ids }),
  searchSessions: (query, limit = 60, projectId) =>
    request<SearchResponse>("sessions.search", {
      query,
      limit,
      ...(projectId ? { projectId } : {}),
    }),
  indexStatus: () => request<IndexStatus>("index.status"),
  indexRebuild: () => request<IndexStatus>("index.rebuild"),
  addProject: (path, name) => request<ProjectMutation>("projects.add", { path, ...(name ? { name } : {}) }),
  removeProject: (id) => request<{ ok: boolean }>("projects.remove", { id }),
  renameProject: (id, name) => request<{ ok: boolean; name: string }>("projects.rename", { id, name }),
  pinProject: (id, pinned) => request<{ ok: boolean }>("projects.pin", { id, pinned }),
  createProjectGroup: (name, projectIds) =>
    request<{ ok: boolean; id: string }>("projectGroups.create", { name, projectIds }),
  updateProjectGroup: (id, patch) =>
    request<{ ok: boolean }>("projectGroups.update", { id, ...patch }),
  deleteProjectGroup: (id) => request<{ ok: boolean }>("projectGroups.delete", { id }),
  saveSidebarState: (patch) => request<{ ok: boolean }>("workspace.sidebarState", patch),
  modelCatalog: () => request<ModelCatalogResponse>("models.catalog"),
  modelCatalogSync: () => request<ModelCatalogResponse>("models.sync"),
  commerce: {
    start: (manual) => request("commerce.start", { manual }),
    cancel: (flow) => request("commerce.cancel", { flow }),
    finish: (flow, code) => request("commerce.finish", { flow, code }),
    install: (apiKey) => request("commerce.install", { apiKey }),
    sync: () => request("commerce.sync"),
    discounts: () => request("commerce.discounts"),
    balance: () => request("commerce.balance"),
    account: () => request("commerce.account"),
    create: (account, amount) => request("commerce.create", { account, amount }),
    watcha: () => request("commerce.watcha"),
    status: (ticket) => request("commerce.status", { ticket }),
    open: (ticket) => request("commerce.open", { ticket }),
    close: (ticket) => request("commerce.close", { ticket }),
  },
  piAuth: {
    list: () => request("models.auth", { action: "list" }),
    start: (provider, method) => request("models.auth", { action: "start", provider, method }),
    poll: (ticket) => request("models.auth", { action: "poll", ticket }),
    answer: (ticket, id, value) => request("models.auth", { action: "answer", ticket, id, value }),
    cancel: (ticket) => request("models.auth", { action: "cancel", ticket }),
  },
  modelConfigGet: () => request<ModelConfigResponse>("models.config.get"),
  modelConfigSaveProvider: (input) =>
    request<ModelConfigMutationResponse>("models.config.saveProvider", input as unknown as Record<string, unknown>),
  modelConfigDeleteProvider: (id) =>
    request<ModelConfigMutationResponse>("models.config.deleteProvider", { id }),
  modelConfigSetDefaults: (input) =>
    request<ModelConfigMutationResponse>("models.config.setDefaults", input as unknown as Record<string, unknown>),
  modelConfigTestModel: (input) =>
    request<TestModelResponse>("models.config.testModel", input as unknown as Record<string, unknown>),
  pinSession: (sessionId, pinned) => request<{ ok: boolean }>("sessions.pin", { sessionId, pinned }),
  renameSession: (sessionId, title) => request<{ ok: boolean; title: string }>("sessions.rename", { sessionId, title }),
  archiveSession: (sessionId, archived) => request<{ ok: boolean; archived: boolean }>("sessions.archive", { sessionId, archived }),
  deleteSession: (sessionId) => request<{ ok: boolean }>("sessions.delete", { sessionId }),
  copySession: (sessionId) => request<SessionCopyResponse>("sessions.copy", { sessionId }),
  exportSessionHtml: (sessionId) => request<SessionExportResponse>("sessions.exportHtml", { sessionId }),
  exportSessionMarkdown: (sessionId) => request<SessionExportResponse>("sessions.exportMarkdown", { sessionId }),
  forkSession: (sessionId, messageId) => request<SessionForkResponse>("sessions.fork", { sessionId, messageId }),
  messageImages: (sessionId, messageId) => request<ChatImage[]>("sessions.messageImages", { sessionId, messageId }),
  toolImages: (sessionId, toolCallId) => request<ChatImage[]>("sessions.messageImages", { sessionId, toolCallId }),
  toolOutput: (sessionId, toolCallId) => request<{ text: string }>("sessions.toolOutput", { sessionId, toolCallId }),
  history: (filePath, limit, archivePath, beforeIndex, turnLimit, beforeId) =>
    request<HistoryResponse>("sessions.history", {
      filePath,
      ...(limit ? { limit } : {}),
      ...(archivePath ? { archivePath } : {}),
      ...(beforeIndex !== undefined ? { beforeIndex } : {}),
      ...(turnLimit !== undefined ? { turnLimit } : {}),
      ...(beforeId ? { beforeId } : {}),
    }),
  fileTree: (projectId, path = "") => request<FileTreeResponse>("files.tree", { projectId, path }),
  fileRead: (projectId, path) => request<FileContent>("files.read", { projectId, path }),
  fileReadPath: (input) => request<FileContent>("files.readPath", input),
  fileWritePath: (input) => request<FileWriteResult>("files.writePath", input),
  savePaste: (text) => request<string>("paste.save", { id: randomBytes(10).toString("hex"), text }),
  fileSearch: (projectId, query, limit = 12) =>
    request<FileSearchResponse>("files.search", { projectId, query, limit }),
  projectWatch: (projectId) => request<ProjectWatchSignature>("projects.watch", { projectId }),
  terminalShells: () => request<{ shells: TerminalShellInfo[]; default: string }>("terminal.shells"),
  terminalList: (projectId) => request<{ tabs: TerminalTabInfo[] }>("terminal.list", { projectId }),
  terminalCreate: (projectId, shell) =>
    request<TerminalCreateResponse>("terminal.create", { projectId, ...(shell ? { shell } : {}) }),
  terminalInput: (id, data) => request<{ ok: boolean }>("terminal.input", { id, data }),
  terminalResize: (id, cols, rows) => request<{ ok: boolean }>("terminal.resize", { id, cols, rows }),
  terminalPoll: (id, since) => request<TerminalPollResponse>("terminal.poll", { id, since }),
  terminalStop: (id) => request<{ ok: boolean; tab: TerminalTabInfo }>("terminal.stop", { id }),
  terminalRestart: (id) => request<TerminalCreateResponse>("terminal.restart", { id }),
  terminalClose: (id) => request<{ ok: boolean }>("terminal.close", { id }),
  gitStatus: (projectId) => request<GitStatus>("git.status", { projectId }),
  gitDiff: (projectId, path) => request<GitDiff>("git.diff", { projectId, ...(path ? { path } : {}) }),
  gitStage: (projectId, paths) => request<{ ok: boolean; status: GitStatus }>("git.stage", { projectId, paths }),
  gitUnstage: (projectId, paths) => request<{ ok: boolean; status: GitStatus }>("git.unstage", { projectId, paths }),
  enhanceInput: (text) => request<{ text: string }>("plugins.enhanceInput", { text }),
  generateCommitMessage: (projectId) => request<{ text: string }>("plugins.generateCommitMessage", { projectId }),
  predictNextInput: (history) => request<{ text: string }>("plugins.predictNextInput", { history }),
  gitCommit: (projectId, message) => request<{ ok: boolean; summary: string; status: GitStatus }>("git.commit", { projectId, message }),
  gitBranches: (projectId) => request<GitBranches>("git.branches", { projectId }),
  gitCheckout: (projectId, branch) => request<{ ok: boolean; branch: string; status: GitStatus }>("git.checkout", { projectId, branch }),
  gitCreateBranch: (projectId, branch) => request<{ ok: boolean; branch: string; status: GitStatus }>("git.branchCreate", { projectId, branch }),
  gitDiscardAll: (projectId) => request<{ ok: boolean; status: GitStatus }>("git.discardAll", { projectId }),
  gitPush: (projectId) =>
    request<{ ok: boolean; published: boolean; upstream: string; output: string; status: GitStatus }>("git.push", { projectId }),
  gitPull: (projectId) =>
    request<{ ok: boolean; upstream: string; output: string; status: GitStatus }>("git.pull", { projectId }),
  gitDiscard: (projectId, paths) => request<{ ok: boolean; status: GitStatus }>("git.discard", { projectId, paths }),
  gitLog: (projectId, limit = 40, skip = 0) =>
    request<GitLogResponse>("git.log", { projectId, limit, skip }),
  gitCommitDetail: (projectId, hash) =>
    request<GitCommitDetail>("git.commitDetail", { projectId, hash }),
  gitCommitDiff: (projectId, hash, path) =>
    request<GitDiff>("git.commitDiff", { projectId, hash, ...(path ? { path } : {}) }),
  network: {
    get: () => request("network.get"),
    save: config => request("network.save", { config }),
    test: (config, url, scope, direct) => request("network.test", { config, url, scope, direct }),
    models: (url, headers, provider) => request("network.models", { url, headers, provider }),
  },
  searchPiMarket: (query, refresh) => searchPiMarket(url => request<NetworkReply>("network.market", { url }), query, refresh),
  searchSkills: query => request<SkillHubReply>("network.skills", { query }),
  piPackage: input => request<ResourceList>("pi.package", input),
  agentApiPending: () => request("agentApi.pending"),
  agentApi: ({ op, ...body }) => request(`agentApi.${op}`, body),
  piResources: (input) => request<PiResourceReply>("pi.resources", input),
  piStatus: () => request<PiStatus>("pi.status"),
  piDetect: (input = {}) => request<PiStatus>("pi.detect", input as Record<string, unknown>),
  chatOpen: (projectId, sessionFile, options) =>
    request<ChatOpenResponse>("chat.open", {
      projectId,
      ...(sessionFile ? { sessionFile } : {}),
      ...(options?.backend ? { backend: options.backend } : {}),
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options?.acpToolId ? { acpToolId: options.acpToolId } : {}),
      ...(options?.provider ? { provider: options.provider } : {}),
      ...(options?.historyLoadedAt !== undefined ? { historyLoadedAt: options.historyLoadedAt } : {}),
      ...(options?.reuseOnly ? { reuseOnly: true } : {}),
    }),
  computerDriver: (action) => request<ComputerDriver>("settings.computerDriver", { action }),
  computerApps: () => request<string[]>("settings.computerApps"),
  computerSettings: (input) => request<ComputerPreference>("settings.computer", input),
  chatComputer: (runtimeId, command) => request<{ ok: true; image?: string }>("chat.computer", { runtimeId, ...command }),
  chatPoll: (since, runtimeId) =>
    request<ChatPollResponse>("chat.poll", runtimeId !== undefined ? { since, runtimeId } : { since }),
  chatSend: (message, images, runtimeId, backend, streamingBehavior) => request<{ ok: boolean; disposition?: unknown }>("chat.send", {
    message,
    backend,
    ...(streamingBehavior ? { streamingBehavior } : {}),
    ...(images?.length ? { images } : {}),
    ...(runtimeId !== undefined ? { runtimeId } : {}),
  }),
  chatAbort: (runtimeId, acpEngineId) => request<{ ok: boolean }>("chat.abort", acpEngineId !== undefined ? { acpEngineId } : runtimeId !== undefined ? { runtimeId } : {}),
  chatAnswer: (runtimeId, id, answer) => request<{ ok: boolean }>("chat.answer", { runtimeId, id, answer }),
  chatPermission: (id, optionId) => request<{ ok: boolean }>("chat.permission", { id, optionId }),
  chatSetModel: (provider, modelId, runtimeId) =>
    request<{ ok: boolean; state: ChatState; models?: ModelInfo[] }>("chat.set_model", { provider, modelId, runtimeId }),
  chatSetThinking: (level, runtimeId) => request<{ ok: boolean; state: ChatState; models?: ModelInfo[] }>("chat.set_thinking", { level, runtimeId }),
  chatSetConfigOption: (configId, value) =>
    request<{ ok: boolean; state: ChatState; models?: ModelInfo[] }>("chat.set_config_option", { configId, value }),
  chatCompact: (customInstructions) =>
    request<{ ok: boolean; compaction?: unknown; state?: ChatState }>("chat.compact", {
      ...(customInstructions?.trim() ? { customInstructions } : {}),
    }),
  chatSync: (runtimeId) =>
    request<{ state: ChatState }>("chat.sync", runtimeId !== undefined ? { runtimeId } : {}),
  chatRuntimes: () => request<ChatRuntimesResponse>("chat.runtimes"),
  chatClose: (target) => request<{ ok: boolean; closed?: number[] }>("chat.close", (target ?? {}) as Record<string, unknown>),
  pluginRecordsGet: scope => request<PluginRecords>("pluginRecords.get", scope),
  pluginRecordsSave: input => request<PluginRecords>("pluginRecords.save", input),
  settingsGet: () => request<SettingsResponse>("settings.get"),
  settingsUpdate: (patch) => request<{ ok: boolean; settings: unknown }>("settings.update", patch),
  updaterStatus: () => request<UpdateStatus>("updater.status"),
  updaterCheck: () => request<UpdateStatus>("updater.check"),
  updaterDownload: () => request<UpdateStatus>("updater.download"),
  updaterCancelDownload: () => request<UpdateStatus>("updater.cancelDownload"),
  updaterInstall: () => request<UpdateStatus>("updater.install"),
  updaterUpdatePrefs: (patch) => request<UpdateStatus>("updater.updatePrefs", { ...patch }),
  updaterReset: () => request<UpdateStatus>("updater.reset"),
  acpPresets: () => request<{ presets: AcpPresetInfo[] }>("acp.presets"),
  acpTools: () => request<AcpToolState>("acp.tools"),
  acpRefreshModels: (id, revision) => request<AcpPreview>("acp.tools.refreshModels", { id, revision }),
  acpAddPreset: (presetId) => request<{ ok: boolean; tool: AcpToolInfo }>("acp.tools.addPreset", { presetId }),
  acpAddCustom: (input) => request<{ ok: boolean; tool: AcpToolInfo }>("acp.tools.addCustom", input),
  acpUpdateTool: (id, patch) => request<{ ok: boolean; tool: AcpToolInfo }>("acp.tools.update", { id, ...patch }),
  acpRemoveTool: (id) => request<{ ok: boolean }>("acp.tools.remove", { id }),
  importsSources: () => request<ImportsSourcesResponse>("imports.sources"),
  importsScan: (input) => request<ImportScanResponse>("imports.scan", input),
  importsImport: (input) => request<ImportReport>("imports.import", input),
  acpDiscover: (input) => request<AcpDiscoveryResponse>("acp.discover", input),
  acpImportSessions: (input) => request<AcpImportReport>("acp.importSessions", input),
  detectEditors: () => request<{ editors: DetectedEditor[] }>("editors.detect"),
  openInEditor: (input) =>
    request<{ ok: boolean; editorId: string; editorName: string; path: string }>(
      "editors.open",
      { ...input },
    ),
  openAppDir: (kind) => request<{ ok: boolean; kind: string; path: string }>("app.openDir", { kind }),
  openImageData: (input) => request<{ ok: boolean; path: string }>("images.openData", input),
  readLocalImage: (input) => request<LocalImageData>("images.readLocal", input),
  sessionGoals: () => request<{ goals: Record<string, SessionGoal> }>("sessions.goals"),
  setSessionGoal: (sessionId, goal) => request<{ ok: boolean }>("sessions.goalSet", { sessionId, goal }),
  deleteSessionGoal: (sessionId) => request<{ ok: boolean }>("sessions.goalDelete", { sessionId }),
};
