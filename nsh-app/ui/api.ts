import { Core } from "pideck-core";

export type LoadStatus = "idle" | "loading" | "ready" | "error";

export interface AppInfo {
  name: string;
  mode: string;
  version: string;
  dataDir: string;
  stateDir?: string;
  projectsFile: string;
  catalogFile: string;
  workspaceFile?: string;
  indexFile?: string;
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
  /** 是否在聊天区固定。 */
  pinned?: boolean;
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
  kind: "user" | "assistant" | "notice";
  text?: string;
  blocks?: MessageBlock[];
  timestamp?: number;
  stopReason?: string | null;
  errorMessage?: string | null;
  model?: string;
  tone?: string;
}

export interface HistoryResponse {
  sessionId: string;
  cwd: string;
  items: HistoryItem[];
  total: number;
  /** 本页第一条消息在活动分支中的绝对索引。 */
  start: number;
  hasMore: boolean;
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

export interface FileContent {
  path: string;
  name: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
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
  files: GitFile[];
  clean: boolean;
}

export interface GitDiff {
  diff: string;
  truncated: boolean;
}

export interface PiStatus {
  available: boolean;
  command: string;
  version: string;
  agentDir: string;
}

export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
}

export interface ChatState {
  status: string;
  streaming: boolean;
  error?: string | null;
  sessionFile?: string | null;
  sessionId?: string | null;
  model?: ModelInfo | null;
  thinkingLevel?: string | null;
  retry?: {
    attempt: number;
    maxAttempts: number;
    delayMs: number;
    errorMessage: string;
  } | null;
  updatedAt?: number;
}

export interface ChatEvent {
  kind: string;
  [key: string]: unknown;
}

export interface ChatOpenResponse {
  reused: boolean;
  engineId: number;
  cursor: number;
  events: ChatEvent[];
  state: ChatState;
  models: ModelInfo[];
}

export interface ChatPollResponse {
  cursor: number;
  events: ChatEvent[];
  skipped: boolean;
  state: ChatState;
  models: ModelInfo[];
}

export interface PideckApi {
  info(): Promise<AppInfo>;
  projects(): Promise<ProjectsResponse>;
  sessions(query?: SessionsQuery): Promise<SessionsResponse>;
  sessionsByIds(ids: string[]): Promise<SessionsResponse>;
  searchSessions(query: string, limit?: number, projectId?: string): Promise<SearchResponse>;
  indexStatus(): Promise<IndexStatus>;
  indexRebuild(): Promise<IndexStatus>;
  addProject(path: string, name?: string): Promise<ProjectMutation>;
  removeProject(id: string): Promise<{ ok: boolean }>;
  pinProject(id: string, pinned: boolean): Promise<{ ok: boolean }>;
  createProjectGroup(name: string, projectIds: string[]): Promise<{ ok: boolean; id: string }>;
  updateProjectGroup(
    id: string,
    patch: { name?: string; projectIds?: string[]; collapsed?: boolean },
  ): Promise<{ ok: boolean }>;
  deleteProjectGroup(id: string): Promise<{ ok: boolean }>;
  pinSession(sessionId: string, pinned: boolean): Promise<{ ok: boolean }>;
  history(filePath: string, limit?: number, archivePath?: string, beforeIndex?: number): Promise<HistoryResponse>;
  fileTree(projectId: string, path?: string): Promise<FileTreeResponse>;
  fileRead(projectId: string, path: string): Promise<FileContent>;
  gitStatus(projectId: string): Promise<GitStatus>;
  gitDiff(projectId: string, path?: string): Promise<GitDiff>;
  piStatus(): Promise<PiStatus>;
  chatOpen(projectId: string, sessionFile?: string): Promise<ChatOpenResponse>;
  chatPoll(since: number): Promise<ChatPollResponse>;
  chatSend(message: string): Promise<{ ok: boolean; disposition?: unknown }>;
  chatAbort(): Promise<{ ok: boolean }>;
  chatSetModel(provider: string, modelId: string): Promise<{ ok: boolean; state: ChatState }>;
  chatSetThinking(level: string): Promise<{ ok: boolean; state: ChatState }>;
  chatSync(): Promise<{ state: ChatState }>;
  chatClose(): Promise<{ ok: boolean }>;
}

async function request<T>(route: string, body: Record<string, unknown> = {}): Promise<T> {
  const raw = await Core.request(route, JSON.stringify(body));
  return JSON.parse(raw) as T;
}

/** 真实实现：所有调用都落到 ext/pideck-core 的 Rust 模块。 */
export const coreApi: PideckApi = {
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
  pinProject: (id, pinned) => request<{ ok: boolean }>("projects.pin", { id, pinned }),
  createProjectGroup: (name, projectIds) =>
    request<{ ok: boolean; id: string }>("projectGroups.create", { name, projectIds }),
  updateProjectGroup: (id, patch) =>
    request<{ ok: boolean }>("projectGroups.update", { id, ...patch }),
  deleteProjectGroup: (id) => request<{ ok: boolean }>("projectGroups.delete", { id }),
  pinSession: (sessionId, pinned) => request<{ ok: boolean }>("sessions.pin", { sessionId, pinned }),
  history: (filePath, limit, archivePath, beforeIndex) =>
    request<HistoryResponse>("sessions.history", {
      filePath,
      ...(limit ? { limit } : {}),
      ...(archivePath ? { archivePath } : {}),
      ...(beforeIndex !== undefined ? { beforeIndex } : {}),
    }),
  fileTree: (projectId, path = "") => request<FileTreeResponse>("files.tree", { projectId, path }),
  fileRead: (projectId, path) => request<FileContent>("files.read", { projectId, path }),
  gitStatus: (projectId) => request<GitStatus>("git.status", { projectId }),
  gitDiff: (projectId, path) => request<GitDiff>("git.diff", { projectId, ...(path ? { path } : {}) }),
  piStatus: () => request<PiStatus>("pi.status"),
  chatOpen: (projectId, sessionFile) =>
    request<ChatOpenResponse>("chat.open", { projectId, ...(sessionFile ? { sessionFile } : {}) }),
  chatPoll: (since) => request<ChatPollResponse>("chat.poll", { since }),
  chatSend: (message) => request<{ ok: boolean; disposition?: unknown }>("chat.send", { message }),
  chatAbort: () => request<{ ok: boolean }>("chat.abort"),
  chatSetModel: (provider, modelId) =>
    request<{ ok: boolean; state: ChatState }>("chat.set_model", { provider, modelId }),
  chatSetThinking: (level) => request<{ ok: boolean; state: ChatState }>("chat.set_thinking", { level }),
  chatSync: () => request<{ state: ChatState }>("chat.sync"),
  chatClose: () => request<{ ok: boolean }>("chat.close"),
};