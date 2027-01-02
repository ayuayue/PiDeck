// 只给 `nsh test` 用的固定数据外壳：不依赖本机 PiDeck 用户目录，也不拉起真实 pi。
import { mount } from "nsh";
import { fixtureMemory } from "../testing/fixtureMemory";
import { fixtureSchedules } from "../testing/fixtureSchedules";
import promptLibrary from "../examples/ui-plugins/prompts.json";
import projectNotes from "../examples/ui-plugins/project-notes.json";
import workOverview from "../examples/ui-plugins/work-overview.json";
import issueTemplate from "../examples/ui-plugins/issue-template.json";
import type { PluginRecords, PluginRecordScope } from "./api";
import { AppShell } from "./AppShell";
import type {
  AcpPresetInfo,
  AcpToolInfo,
  AgentApiDelegation,
  AgentApiRequest,
  AgentApiStatus,
  AppSettings,
  ChatCloseTarget,
  ChatCommandInfo,
  ChatEvent,
  ChatOpenResponse,
  ChatPollResponse,
  ComputerDriver,
  ComputerPolicy,
  ComputerPreference,
  ComputerState,
  ChatRuntime,
  ChatRuntimesResponse,
  ChatState,
  DetectedEditor,
  FileEntry,
  GitBranches,
  GitCommitDetail,
  GitCommitFile,
  GitCommitSummary,
  GitDiff,
  GitFile,
  GitLogResponse,
  GitStatus,
  HistoryItem,
  HistoryResponse,
  ModelCatalogResponse,
  ModelConfigItem,
  ModelConfigProvider,
  ModelConfigResponse,
  ModelInfo,
  PideckApi,
  PiStatus,
  Project,
  ProjectGroup,
  Session,
  SettingsResponse,
  TerminalCreateResponse,
  TerminalPollResponse,
  TerminalShellInfo,
  TerminalTabInfo,
  UpdateRelease,
  UpdateStatus,
} from "./api";
import type { SessionGoal } from "./goalMode";
import { createWorkbench } from "./workbench";
import { fixtureConfigSync } from "./configSyncFixture";

const now = Date.now();

let projects: Project[] = [
  {
    id: "p1",
    name: "Alpha",
    kind: "local",
    path: "C:\\work\\alpha",
    environment: "native",
    pinned: false,
    sortOrder: 1,
    lastOpenedAt: 100,
    exists: true,
    sessionCount: 2,
    activeSessionCount: 2,
    origin: "legacy",
    groupId: null,
  },
  {
    id: "p2",
    name: "Beta",
    kind: "local",
    path: "C:\\work\\beta",
    environment: "native",
    pinned: true,
    sortOrder: 0,
    lastOpenedAt: 200,
    exists: true,
    sessionCount: 2,
    activeSessionCount: 1,
    origin: "legacy",
    groupId: "g-client",
  },
  {
    id: "chat",
    name: "Chat",
    kind: "chat",
    path: "C:\\work\\chat",
    environment: "native",
    pinned: true,
    sortOrder: -1,
    lastOpenedAt: 300,
    exists: true,
    sessionCount: 1,
    activeSessionCount: 1,
    origin: "legacy",
    groupId: null,
  },
];

let projectGroups: ProjectGroup[] = [
  { id: "g-client", name: "客户端", projectIds: ["p2"], collapsed: false, sortOrder: 1 },
];
let pinnedIds: string[] = [];
let fixtureGoals: Record<string, SessionGoal> = {};
let groupSeq = 1;
let projectSeq = 0;

const sessionsByProject: Record<string, Session[]> = {
  p1: [
    {
      id: "s1",
      projectId: "p1",
      title: "重构 PiDeck",
      source: "pi",
      status: "active",
      updatedAt: now - 5 * 60_000,
      model: "deepseek-v4-flash",
      provider: "deepseek",
      filePath: "C:\\sessions\\s1.jsonl",
      backend: "pi",
      archivePath: "",
    },
    {
      id: "s2",
      projectId: "p1",
      title: "修复登录",
      source: "dsh",
      status: "active",
      updatedAt: now - 3 * 3600_000,
      model: "gpt-5.4",
      provider: "openai",
      filePath: "",
      backend: "dsh",
      archivePath: "",
    },
  ],
  p2: [
    {
      id: "s3",
      projectId: "p2",
      title: "Beta 会话",
      source: "acp",
      status: "active",
      updatedAt: now - 2 * 86400_000,
      model: "claude-sonnet",
      provider: "anthropic",
      filePath: "C:\\sessions\\s3.jsonl",
      backend: "acp",
      archivePath: "",
    },
    {
      id: "s4",
      projectId: "p2",
      title: "Beta 规划",
      source: "pi",
      status: "active",
      updatedAt: now - 45 * 60_000,
      model: "gpt-5.4",
      provider: "openai",
      filePath: "C:\\sessions\\s4.jsonl",
      backend: "pi",
      archivePath: "",
    },
  ],
  chat: [
    {
      id: "c1",
      projectId: "chat",
      title: "每日聊天",
      source: "pi",
      status: "active",
      updatedAt: now - 12 * 60_000,
      model: "deepseek-v4",
      provider: "deepseek",
      filePath: "C:\\sessions\\c1.jsonl",
      backend: "pi",
      archivePath: "",
    },
  ],
};

// 夹具里的“内容索引”：用于验证按会话内容搜索与片段展示。
const sessionContent: Record<string, string> = {
  s1: "继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。补齐三栏布局与文件树抽屉。",
  s2: "修复登录 token 过期与刷新逻辑，补充单元测试。",
  s3: "旧版 ACP 归档只读会话，不支持续聊。",
  s4: "Beta 发布清单：构建、代码签名、冒烟测试、回滚预案。",
  c1: "今天天气不错，聊聊周末的安排。",
};

const historyByFile: Record<string, HistoryResponse> = {
  "C:\\sessions\\s1.jsonl": {
    sessionId: "s1",
    stats: { contextTokens: 40960, contextWindow: 128000, inputTokens: 8000, outputTokens: 2000,
      cacheRead: 92000, cacheWrite: 0, cacheHitPercent: 92, cacheHitAveragePercent: 78.5, cacheHitSampleCount: 2,
      cost: 0.36, ttftMs: 420, totalMs: 4420, tps: 86.5 },
    todos: [
      { id: "1", status: "completed", text: "补齐会话时间线" },
      { id: "2", status: "running", text: "接入文件抽屉" },
      { id: "3", status: "pending", text: "验证命令面板快捷键" },
    ],
    cwd: "C:\\work\\alpha",
    total: 4,
    start: 0,
    hasMore: false,
    items: [
      { id: "u1", kind: "user", text: "继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。", timestamp: now - 600_000 },
      {
        id: "a1",
        kind: "assistant",
        timestamp: now - 590_000,
        stopReason: "stop",
        model: "deepseek-v4-flash",
        blocks: [
          { type: "thinking", text: "先确认现有三栏布局，再读取 AppShell.tsx，最后补齐时间线与输入框。" },
          {
            type: "tool",
            id: "t1",
            name: "read",
            args: { path: "ui/AppShell.tsx" },
            summary: "ui/AppShell.tsx",
            done: true,
            isError: false,
            durationMs: 42,
            result: "export function AppShell() {\n  return <Workbench />;\n}",
          },
          {
            type: "tool",
            id: "t2",
            name: "bash",
            args: { command: "nsh check" },
            summary: "nsh check",
            done: true,
            isError: false,
            durationMs: 1280,
            result: "checked 14 files, 0 errors",
          },
          {
            type: "text",
            text: "已读取 `ui/AppShell.tsx`，三栏结构确认完毕。\n\n下一步：\n\n- 补齐 **会话时间线** 与流式渲染\n- 接入右侧文件 / Git 抽屉\n- 保留 `Ctrl+K` 命令面板",
          },
        ],
      },
      { id: "u2", kind: "user", text: "好，继续。", timestamp: now - 520_000 },
      {
        id: "a2",
        kind: "assistant",
        timestamp: now - 500_000,
        stopReason: "stop",
        blocks: [
          {
            type: "tool",
            id: "t3",
            name: "bash",
            args: { command: "nsh test" },
            summary: "nsh test",
            done: true,
            isError: false,
            durationMs: 920,
            result: "7 passed",
          },
          {
            type: "tool", id: "t4", name: "todo", done: true,
            args: { action: "list" },
            result: "Todo plan #1: 1 completed, 0 in progress, 0 pending (1 items)\n[completed] #1: 补齐会话时间线",
          },
          {
            type: "tool", id: "t5", name: "Agent", done: true,
            args: { subagent_type: "Explore", description: "核对文件树交互", run_in_background: false },
            result: "已核对文件树交互。",
          },
          { type: "text", text: "测试全部通过，第一版界面已可上手。" },
        ],
      },
    ],
  },
  "C:\\sessions\\s4.jsonl": {
    sessionId: "s4",
    cwd: "C:\\work\\beta",
    total: 4,
    start: 2,
    hasMore: true,
    items: [
      { id: "u4", kind: "user", text: "梳理 Beta 的发布清单。", timestamp: now - 45 * 60_000 },
      {
        id: "a4",
        kind: "assistant",
        timestamp: now - 44 * 60_000,
        stopReason: "stop",
        blocks: [{ type: "text", text: "发布清单已整理：构建、签名、冒烟测试、回滚预案。" }],
      },
    ],
  },
};

const olderBetaItems: HistoryItem[] = [
  { id: "u0", kind: "user", text: "先看 Git 状态与未提交文件。", timestamp: now - 50 * 60_000 },
  {
    id: "a0",
    kind: "assistant",
    timestamp: now - 49 * 60_000,
    stopReason: "stop",
    blocks: [{ type: "text", text: "当前分支 nsh，有 2 项未提交改动。" }],
  },
];

historyByFile["C:\\sessions\\s1.jsonl"].hasMore = false;
historyByFile["C:\\sessions\\c1.jsonl"] = {
  sessionId: "c1",
  cwd: "C:\\work\\chat",
  total: 1,
  start: 0,
  hasMore: false,
  items: [{ id: "c1u", kind: "user", text: "今天天气不错，聊聊周末的安排。", timestamp: now - 12 * 60_000 }],
};

const treeByDir: Record<string, FileEntry[]> = {
  "": [
    { name: "src", path: "src", isDir: true, size: 0 },
    { name: "README.md", path: "README.md", isDir: false, size: 1840 },
    { name: "package.json", path: "package.json", isDir: false, size: 620 },
    { name: "index.html", path: "index.html", isDir: false, size: 180 },
    { name: "logo.png", path: "logo.png", isDir: false, size: 157 },
    { name: "archive.zip", path: "archive.zip", isDir: false, size: 4096 },
  ],
  src: [
    { name: "main.ts", path: "src/main.ts", isDir: false, size: 320 },
    { name: "App.tsx", path: "src/App.tsx", isDir: false, size: 1240 },
  ],
};

const fileContents: Record<string, string> = {
  "index.html": '<head><style>body { color: red }</style></head><h1>Alpha 文档</h1><p>查看 <a href="./README.md">项目说明</a> &amp; 示例。</p><script>hiddenScript()</script>',
  "logo.png": "PNG · 32 × 32\n0000  89 50 4e 47 0d 0a 1a 0a",
  "archive.zip": "ZIP\n0000  50 4b 03 04 00 00 00 00  PK......",
  "README.md": "# Alpha\n\nPiDeck NSH 重构夹具项目。\n\n- 三栏工作台\n- 会话时间线\n- 文件与 Git 抽屉\n",
  "package.json": '{\n  "name": "alpha-fixture",\n  "version": "0.1.0",\n  "private": true\n}\n',
  "src/main.ts": 'import { mount } from "nsh";\nimport { App } from "./App";\n\nmount(App);\n',
  "src/App.tsx": 'export function App() {\n  return <main>Hello Alpha</main>;\n}\n',
};

let models: ModelInfo[] = [
  { provider: "deepseek", id: "deepseek-v4", name: "DeepSeek V4", reasoning: true },
  { provider: "deepseek", id: "deepseek-reasoner", name: "DeepSeek Reasoner", reasoning: true },
  { provider: "openai", id: "gpt-5.4", name: "GPT-5.4", reasoning: true },
  { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", reasoning: true },
];

let fixtureDefaultProvider = "deepseek";
let fixtureDefaultModel = "deepseek-v4";
let fixtureDefaultThinking = "medium";

let fixtureAuth: { provider: string; method: "api_key" | "oauth"; done: boolean } | undefined;
let fixtureModelProviders: ModelConfigProvider[] = [
  {
    id: "deepseek",
    source: "both",
    baseUrl: "https://api.deepseek.com/v1",
    api: "openai-completions",
    apiKey: "sk-deepseek-demo-9876",
    apiKeyMode: "key",
    apiKeySource: "auth",
    authType: "api_key",
    authHeader: null,
    headers: {},
    models: [
      {
        id: "deepseek-v4",
        name: "DeepSeek V4",
        type: "chat",
        api: "",
        reasoning: true,
        input: ["text"],
        contextWindow: 128000,
        maxTokens: 16384,
        cost: { input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0 },
      },
      {
        id: "deepseek-reasoner",
        name: "DeepSeek Reasoner",
        type: "chat",
        api: "",
        reasoning: true,
        input: ["text"],
        contextWindow: 128000,
        maxTokens: 32768,
        cost: { input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0 },
      },
      {
        id: "codebuddy/deepseek-v4.1-flash-experimental-long-model-id",
        name: "DeepSeek V4.1 Flash · CodeBuddy",
        type: "chat",
        api: "",
        reasoning: true,
        input: ["text", "image"],
        contextWindow: 1000000,
        maxTokens: 128000,
        cost: { input: 0.15, output: 0.6, cacheRead: 0.03, cacheWrite: 0 },
      },
    ],
    discoveredModels: [],
  },
  {
    id: "openai",
    source: "models",
    baseUrl: "",
    api: "",
    apiKey: "OPENAI_API_KEY",
    apiKeyMode: "env",
    apiKeySource: "models",
    authType: "",
    authHeader: null,
    headers: {},
    models: [],
    discoveredModels: [
      { provider: "openai", id: "gpt-5.4", name: "GPT-5.4", reasoning: true },
      { provider: "openai", id: "gpt-5.4-mini", name: "GPT-5.4 Mini", reasoning: true },
    ],
  },
  {
    id: "anthropic",
    source: "both",
    baseUrl: "",
    api: "anthropic-messages",
    apiKey: "sk-ant-demo-1234",
    apiKeyMode: "key",
    apiKeySource: "auth",
    authType: "api_key",
    authHeader: null,
    headers: {},
    models: [
      {
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        type: "chat",
        api: "",
        reasoning: true,
        input: ["text", "image"],
        contextWindow: 200000,
        maxTokens: 16384,
        cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      },
    ],
    discoveredModels: [],
  },
];

function rebuildFixtureModels() {
  const out: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const prov of fixtureModelProviders) {
    for (const m of prov.models) {
      const k = `${prov.id}/${m.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ provider: prov.id, id: m.id, name: m.name || m.id, reasoning: !!m.reasoning,
        thinkingLevelMap: m.thinkingLevelMap, defaultThinkingLevel: m.defaultThinkingLevel,
        contextWindow: m.contextWindow, maxTokens: m.maxTokens, supportsImages: m.input.includes("image") });
    }
    for (const m of prov.discoveredModels) {
      const k = `${prov.id}/${m.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(m);
    }
  }
  for (const m of out) {
    const group = fixtureModelProviders.find((p) => p.id === m.provider)?.group;
    const isChildGroup = !!group && group.parentId !== m.provider;
    if (isChildGroup || fixtureModelProviders.some((p) => p.id !== m.provider && p.group?.parentId === m.provider)) {
      m.providerName = group?.parentId ?? m.provider;
      m.groupName = group?.name ?? "默认分组";
    }
    m.groupDisabled = group?.disabled;
  }
  models = out.filter((m) => !m.groupDisabled);
}

function fixtureModelCatalog(): ModelCatalogResponse {
  rebuildFixtureModels();
  const def =
    models.find((m) => m.provider === fixtureDefaultProvider && m.id === fixtureDefaultModel) ??
    models[0] ??
    null;
  return {
    unavailableProviders: fixtureModelProviders.filter((p) => p.group?.disabled).map((p) => p.id),
    models: models.map((m) => ({ ...m })),
    defaultModel: def ? { ...def } : null,
    defaultThinkingLevel: fixtureDefaultThinking,
    thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    source: "fixture",
    syncedAt: Date.now(),
  };
}

function fixtureModelConfig(): ModelConfigResponse {
  return {
    agentDir: "C:\\fixture\\agent",
    defaultProvider: fixtureDefaultProvider,
    defaultModel: fixtureDefaultModel,
    defaultThinkingLevel: fixtureDefaultThinking,
    capabilityReferences: [
      { provider: "openrouter", id: "deepseek/deepseek-v4.1-flash", name: "Flash", reasoning: true,
        supportsImages: true, contextWindow: 1048576, maxTokens: 943718 },
      { provider: "radius", id: "deepseek-v4.1-flash", name: "Flash", reasoning: true,
        supportsImages: true, contextWindow: 1000000, maxTokens: 32768 },
    ],
    providers: fixtureModelProviders.map((prov) => ({
      ...prov,
      headers: { ...prov.headers },
      models: prov.models.map((m) => ({
        ...m,
        input: [...m.input],
        cost: m.cost ? { ...m.cost } : null,
      })),
      discoveredModels: [...prov.discoveredModels],
    })),
    diagnostics: [],
  };
}

const commands: ChatCommandInfo[] = [
  { name: "plan", description: "进入只读规划模式 · off 退出", source: "extension" },
  { name: "todo", description: "查看待办 · clear 清空 · restore 恢复", source: "extension" },
  { name: "ctx-wrapup", description: "由上下文扩展执行手动压缩", source: "extension" },
  { name: "review", description: "审查当前改动", source: "prompt" },
  { name: "git-commit", description: "生成提交信息", source: "skill" },
];

let engineId = 0;
let chatEvents: ChatEvent[] = [];
let liveState: ChatState = {
  supportsImages: true,
  status: "ready",
  streaming: false,
  error: null,
  sessionFile: null,
  sessionId: null,
  model: models[0],
  thinkingLevel: "high",
  retry: null,
  updatedAt: now,
};

// 夹具里的后台运行时：用于验证切换会话后 Agent 继续运行、活动面板与定向关闭。
let fixtureActiveRuntimeId: number | null = null;
let fixtureActiveProjectId = "";
let fixtureComputerPlatform: ComputerPreference["platform"];
let fixtureDriverFailures: ComputerDriver["reason"][] = [];
let fixtureDriverInstalled = false;
let fixtureComputerEnabled = false;
let fixtureComputerPolicy: ComputerPolicy = { autoRead: true, rules: {} };
let fixtureComputer: ComputerState = { enabled: false };
let fixtureBackgroundRuntime: ChatRuntime | null = null;
let fixtureBackgroundPollTicks = 0;
let fixtureBackgroundSettled = false;

function snapshot(): ChatState {
  return { ...liveState, retry: null };
}

function normalizeFixturePath(path: string): string {
  return path.replace(/\//g, "\\").toLowerCase();
}

function fixtureRuntimesResponse(): ChatRuntimesResponse {
  const list: ChatRuntime[] = [];
  const activeId = fixtureActiveRuntimeId;
  if (fixtureBackgroundRuntime) {
    const meta = fixtureBackgroundRuntime;
    const isActive = activeId === meta.runtimeId;
    if (!isActive || !liveState.sessionFile) {
      list.push({ ...meta, active: isActive });
    } else {
      list.push({
        ...meta,
        active: true,
        streaming: liveState.streaming,
        status: liveState.status,
        error: liveState.error,
        updatedAt: liveState.updatedAt ?? meta.updatedAt,
      });
    }
  }
  if (activeId !== null && liveState.sessionFile && liveState.status !== "idle" && activeId !== fixtureBackgroundRuntime?.runtimeId) {
    list.push({
      runtimeId: activeId,
      backend: "pi",
      projectId: fixtureActiveProjectId,
      cwd: `C:\\work\\${fixtureActiveProjectId}`,
      alive: true,
      active: true,
      status: liveState.status,
      streaming: !!liveState.streaming,
      error: liveState.error ?? null,
      sessionFile: liveState.sessionFile,
      sessionId: liveState.sessionId,
      model: liveState.model ?? null,
      thinkingLevel: liveState.thinkingLevel ?? null,
      updatedAt: liveState.updatedAt ?? Date.now(),
      cursor: chatEvents.length,
      bufferSize: chatEvents.length,
      attention: liveState.dialog ? {
        id: liveState.dialog.id, kind: liveState.dialog.kind,
        text: liveState.dialog.kind === "ask" ? liveState.dialog.questions[0].question : liveState.dialog.title,
      } : chatEvents.at(-1)?.kind === "settled" && !chatEvents.at(-1)?.aborted ? { id: chatEvents.length, kind: "completed" } : null,
    });
  }
  return { runtimes: list, activeRuntimeId: activeId, maxRuntimes: 8 };
}

const fixtureWslDistros = ["Ubuntu-24.04", "Debian"];

const fixturePiCandidates = (): NonNullable<PiStatus["candidates"]> => [
  {
    mode: "native",
    source: "mise",
    sourceLabel: "mise (Node 24.13.0)",
    command: "C:\\Users\\demo\\AppData\\Local\\mise\\installs\\node\\24.13.0\\node.exe C:\\Users\\demo\\AppData\\Local\\mise\\installs\\node\\24.13.0\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js",
    program: "C:\\Users\\demo\\AppData\\Local\\mise\\installs\\node\\24.13.0\\node.exe",
    args: ["C:\\Users\\demo\\AppData\\Local\\mise\\installs\\node\\24.13.0\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js"],
    wslDistro: null,
    wslCommand: null,
    version: "1.10.0",
    available: true,
    error: null,
  },
  {
    mode: "native",
    source: "pnpm",
    sourceLabel: "pnpm 全局",
    command: "C:\\Users\\demo\\AppData\\Local\\pnpm\\pi.cmd",
    program: "C:\\Users\\demo\\AppData\\Local\\pnpm\\pi.cmd",
    args: [],
    wslDistro: null,
    wslCommand: null,
    version: "1.9.4",
    available: true,
    error: null,
  },
  {
    mode: "wsl",
    source: "wsl",
    sourceLabel: "WSL (Ubuntu-24.04)",
    command: "wsl -d Ubuntu-24.04 /home/demo/.local/share/mise/shims/pi",
    program: "wsl.exe",
    args: ["--distribution", "Ubuntu-24.04", "--exec", "/home/demo/.local/share/mise/shims/pi"],
    wslDistro: "Ubuntu-24.04",
    wslCommand: "/home/demo/.local/share/mise/shims/pi",
    version: "1.10.0",
    available: true,
    error: null,
  },
];

function evaluateFixturePi(input?: {
  piRuntimeMode?: string;
  piExecutablePath?: string;
  piNodePath?: string;
  piCliPath?: string;
  piWslDistro?: string;
  piWslExecutablePath?: string;
  scanCandidates?: boolean;
}): PiStatus {
  const mode = (input?.piRuntimeMode ?? fixturePrefs.piRuntimeMode ?? "auto").trim() || "auto";
  const exe = (input?.piExecutablePath ?? fixturePrefs.piExecutablePath ?? "").trim();
  const node = (input?.piNodePath ?? fixturePrefs.piNodePath ?? "").trim();
  const cli = (input?.piCliPath ?? fixturePrefs.piCliPath ?? "").trim();
  const distro = (input?.piWslDistro ?? fixturePrefs.piWslDistro ?? "").trim();
  const wslExe = (input?.piWslExecutablePath ?? fixturePrefs.piWslExecutablePath ?? "").trim();
  const candidates = input?.scanCandidates ? fixturePiCandidates() : undefined;

  const base = {
    agentDir: "C:\\fixture\\agent",
    mode,
    wslAvailable: true,
    wslDistros: [...fixtureWslDistros],
    platform: "windows",
    ...(candidates ? { candidates } : {}),
  };

  if (mode === "wsl") {
    if (distro && !fixtureWslDistros.includes(distro)) {
      return {
        ...base,
        available: false,
        command: "",
        version: "",
        resolvedMode: "wsl",
        source: "wsl",
        sourceLabel: `WSL (${distro})`,
        wslDistro: distro,
        wsl: true,
        error: `未找到 WSL 发行版 ${distro}`,
      };
    }
    if (wslExe && wslExe.includes("missing")) {
      return {
        ...base,
        available: false,
        command: `wsl${distro ? ` -d ${distro}` : ""} ${wslExe}`,
        version: "",
        resolvedMode: "wsl",
        source: "wsl",
        sourceLabel: distro ? `WSL (${distro})` : "WSL 默认发行版",
        wslDistro: distro || "Ubuntu-24.04",
        wsl: true,
        error: `WSL 中未找到可执行文件：${wslExe}`,
      };
    }
    const resolvedDistro = distro || "Ubuntu-24.04";
    const resolvedCmd = wslExe || "/home/demo/.local/share/mise/shims/pi";
    return {
      ...base,
      available: true,
      command: `wsl -d ${resolvedDistro} ${resolvedCmd}`,
      version: "1.10.0",
      resolvedMode: "wsl",
      source: "wsl",
      sourceLabel: `WSL (${resolvedDistro})`,
      program: "wsl.exe",
      args: ["--distribution", resolvedDistro, "--exec", resolvedCmd],
      wslDistro: resolvedDistro,
      wsl: true,
      error: null,
    };
  }

  if (mode === "native") {
    if (!exe && !cli && !node) {
      return {
        ...base,
        available: false,
        command: "",
        version: "",
        resolvedMode: "native",
        source: "custom",
        sourceLabel: "本机自定义",
        wslDistro: null,
        wsl: false,
        error: "请填写本机 pi 可执行文件路径，或填写 Node 与 cli.js 路径",
      };
    }
    const target = exe || cli;
    if (!target || target.includes("missing") || target.includes("not-found")) {
      return {
        ...base,
        available: false,
        command: target,
        version: "",
        resolvedMode: "native",
        source: "custom",
        sourceLabel: "自定义路径",
        wslDistro: null,
        wsl: false,
        error: `指定的 pi 路径不存在：${target || node}`,
      };
    }
    const isJs = /\.(c|m)?js$/i.test(target);
    const program = isJs ? (node || "C:\\fixture\\node.exe") : target;
    const args = isJs ? [target] : [];
    return {
      ...base,
      available: true,
      command: args.length ? `${program} ${args.join(" ")}` : program,
      version: "1.10.0",
      resolvedMode: "native",
      source: "custom",
      sourceLabel: isJs ? "自定义 Node + cli.js" : "自定义路径",
      program,
      args,
      wslDistro: null,
      wsl: false,
      error: null,
    };
  }

  const primary = fixturePiCandidates()[0];
  return {
    ...base,
    available: true,
    command: primary.command,
    version: primary.version ?? "1.10.0",
    resolvedMode: "native",
    source: primary.source,
    sourceLabel: primary.sourceLabel,
    program: primary.program,
    args: primary.args,
    wslDistro: null,
    wsl: false,
    error: null,
  };
}

function withPinned(session: Session): Session {
  return {
    ...session,
    title: fixtureSessionTitles[session.id] ?? session.title,
    pinned: pinnedIds.includes(session.id),
  };
}

function allSessions(archived = false): Session[] {
  return Object.values(sessionsByProject)
    .flat()
    .filter((session) => !fixtureDeletedSessionIds.has(session.id))
    .filter((session) => (archived ? fixtureArchivedSessionIds.has(session.id) : !fixtureArchivedSessionIds.has(session.id)))
    .map(withPinned)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

let fixtureSidebarState: { lastSelectedProjectId: string | null; expandedProjectIds: string[] } = {
  lastSelectedProjectId: null,
  expandedProjectIds: [],
};

function projectsResponse() {
  return {
    schemaVersion: 2,
    revision: 1,
    sessionTotal: allSessions().length,
    projects: projects.map((project) => ({ ...project })),
    groups: projectGroups.map((group) => ({ ...group, projectIds: [...group.projectIds] })),
    chatProjectId: "chat",
    pinnedSessions: [...pinnedIds],
    sidebarState: {
      lastSelectedProjectId: fixtureSidebarState.lastSelectedProjectId,
      expandedProjectIds: [...fixtureSidebarState.expandedProjectIds],
    },
    device: { id: "local", name: "FIXTURE-PC", kind: "local" },
    stateFile: "C:\\fixture\\nsh-state\\nsh-workspace.json",
  };
}

function applyGroupMembership(ids: string[], groupId: string) {
  const set = new Set(ids);
  for (const group of projectGroups) {
    if (group.id !== groupId) group.projectIds = group.projectIds.filter((id) => !set.has(id));
  }
  for (const project of projects) {
    if (set.has(project.id)) project.groupId = groupId;
    else if (project.groupId === groupId) project.groupId = null;
  }
}

const fixturePrefs: AppSettings = {
  version: 1,
  defaultBackend: "pi",
  defaultAcpToolId: "",
  acpEnabled: true,
  kimiWorkShareRoot: "",
  customPiSessionDir: "",
  piRuntimeMode: "auto",
  piExecutablePath: "",
  piNodePath: "",
  piCliPath: "",
  piWslDistro: "",
  piWslExecutablePath: "",
  theme: "bright-white",
  language: "zh-CN",
  favoriteModels: [],
  defaultEditorId: "",
  editorOpenMode: "default",
  idleRuntimeAutoRelease: true,
  idleRuntimeKeepCount: 4,
  idleRuntimeTimeoutMin: 30,
  trayEnabled: true,
  closeToTray: true,
  acpToolCount: 0,
};
const fixtureEditors: DetectedEditor[] = [
  { id: "vscode", name: "VS Code", command: "C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd", platform: "windows" },
  { id: "cursor", name: "Cursor", command: "C:\\Users\\demo\\AppData\\Local\\Programs\\cursor\\resources\\app\\bin\\cursor.cmd", platform: "windows" },
  { id: "zed", name: "Zed", command: "zed", platform: "windows" },
  { id: "idea", name: "IntelliJ IDEA", command: "idea64.exe", platform: "windows" },
  { id: "system", name: "系统默认程序", command: "", platform: "windows", isSystem: true },
];
const FIXTURE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAACVBMVEUZGBftZjD//PR+5Ut9AAAAT0lEQVR4nOXQORIAIAgDwMj/H21jgSSSGUtNy3oE4KFEigXShBMVkCCgf7JRW6kBuAEjRb4hgL2hAarFOorjHhjAgNq8AlpNATTPgIc/ZAKQ4gGRh/75sQAAAABJRU5ErkJggg==";
const fixtureTools: AcpToolInfo[] = [];
const fixturePresetBase: AcpPresetInfo[] = [
  {
    id: "claude-agent",
    name: "Claude Agent",
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp"],
    protocol: "acp",
    homepage: "https://github.com/agentclientprotocol/claude-agent-acp",
    installKind: "npx",
    installPackage: "@agentclientprotocol/claude-agent-acp",
    permissionLevel: "bypass",
    description: "ACP 官方 Claude Code 适配器，按需经 npx 下载",
    status: "npx-ready",
    statusDetail: "npx ready",
    added: false,
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "gemini",
    args: ["--acp"],
    protocol: "acp",
    homepage: "https://github.com/google-gemini/gemini-cli",
    installKind: "npm",
    installPackage: "@google/gemini-cli",
    permissionLevel: "bypass",
    description: "Google Gemini 官方 CLI 的 ACP 模式",
    status: "missing",
    statusDetail: "not found",
    added: false,
  },
];
let importRecords = 0;
const fixtureArchivedSessionIds = new Set<string>();
const fixtureDeletedSessionIds = new Set<string>();
const fixtureSessionTitles: Record<string, string> = {};
let fixtureSessionCopySeq = 0;
const fixtureAcpImported = new Set<string>();
let fixtureBranch = "nsh";
let fixtureBranches = ["main", "nsh"];
let fixtureAhead = 1;
let fixtureBehind = 1;
let fixtureGitFiles: GitFile[] = [
  { path: "ui/AppShell.tsx", index: " ", worktree: "M", status: "M" },
  { path: "README.md", index: " ", worktree: "?", status: "?" },
];
let fixtureCommits: GitCommitSummary[] = [
  {
    hash: "d5b52196f8a4b7e1c209f1a8e4120b9c8f1023aa",
    shortHash: "d5b5219",
    authorName: "PiDeck Maintainer",
    authorEmail: "dev@pideck.local",
    committedAt: now - 18 * 60_000,
    refs: ["HEAD -> nsh", "origin/nsh"],
    parents: ["0b5e30e67c194127a92014c89e821aa7b019c410"],
    subject: "feat(nsh): 优化会话右侧刻度线波浪伸缩动画与间距",
    body: "拉宽相邻刻度间隙，悬停时按高斯核平滑放大邻近刻度。",
    filesChanged: 3,
    insertions: 112,
    deletions: 24,
  },
  {
    hash: "0b5e30e67c194127a92014c89e821aa7b019c410",
    shortHash: "0b5e30e",
    authorName: "PiDeck Maintainer",
    authorEmail: "dev@pideck.local",
    committedAt: now - 4 * 3600_000,
    refs: [],
    parents: ["6370241ba0128f7b5d44091c7c2208f0a341b201"],
    subject: "fix(nsh): 收紧 Markdown 间距并增加输入框平滑光标动画",
    body: "",
    filesChanged: 2,
    insertions: 48,
    deletions: 19,
  },
  {
    hash: "6370241ba0128f7b5d44091c7c2208f0a341b201",
    shortHash: "6370241",
    authorName: "Alice Lin",
    authorEmail: "alice@pideck.local",
    committedAt: now - 26 * 3600_000,
    refs: ["main"],
    parents: [],
    subject: "feat(nsh): 初始化三栏工作台与文件抽屉",
    body: "搭建侧边栏、会话时间线与右侧文件/Git/上下文抽屉。",
    filesChanged: 2,
    insertions: 210,
    deletions: 0,
  },
];
const fixtureCommitFiles: Record<string, GitCommitFile[]> = {
  d5b52196f8a4b7e1c209f1a8e4120b9c8f1023aa: [
    { path: "ui/Timeline.tsx", status: "M", insertions: 56, deletions: 18, binary: false },
    { path: "ui/timelineModel.ts", status: "A", insertions: 42, deletions: 0, binary: false },
    { path: "README.md", status: "M", insertions: 14, deletions: 6, binary: false },
  ],
  "0b5e30e67c194127a92014c89e821aa7b019c410": [
    { path: "ui/Composer.tsx", status: "M", insertions: 31, deletions: 11, binary: false },
    { path: "ui/Markdown.tsx", status: "M", insertions: 17, deletions: 8, binary: false },
  ],
  "6370241ba0128f7b5d44091c7c2208f0a341b201": [
    { path: "ui/AppShell.tsx", status: "A", insertions: 120, deletions: 0, binary: false },
    { path: "ui/Drawer.tsx", status: "A", insertions: 90, deletions: 0, binary: false },
  ],
};
const fixtureImportSession = {
  source: "codex",
  sessionId: "codex-demo-1",
  sourcePath: "C:\\fixture\\.codex\\sessions\\demo.jsonl",
  title: "夹具外部会话",
  preview: "来自 Codex CLI 的演示会话",
  cwd: "C:\\work\\alpha",
  updatedAt: now - 3600_000,
  messageCount: 4,
  status: "new",
  importedSessionId: null,
};

function fixtureSettings(): SettingsResponse {
  return {
    uiPlugins: { manifests: [promptLibrary, projectNotes, workOverview, issueTemplate], errors: [] },
    settings: { ...fixturePrefs, acpToolCount: fixtureTools.length },
    paths: {
      stateDir: "C:\\fixture\\nsh-state",
      installDir: "C:\\Program Files\\PiDeck NSH",
      piAgentDir: "C:\\Users\\fixture\\.pi\\agent",
      settingsFile: "C:\\fixture\\nsh-state\\nsh-settings.json",
      workspaceFile: "C:\\fixture\\nsh-state\\nsh-workspace.json",
      indexFile: "C:\\fixture\\nsh-state\\session-index.nsh.json",
      acpArchiveDir: "C:\\fixture\\nsh-state\\nacp-sessions",
      importCatalogFile: "C:\\fixture\\nsh-state\\nsh-imports.json",
      importsDir: "C:\\fixture\\nsh-state\\nimported-sessions",
      legacyDataDir: "C:\\fixture\\legacy",
    },
    presets: {
      presets: fixturePresetBase.map((preset) => ({
        ...preset,
        added: fixtureTools.some((tool) => tool.presetId === preset.id),
      })),
    },
    acp: {
      enabled: fixturePrefs.acpEnabled,
      defaultBackend: fixturePrefs.defaultBackend,
      defaultAcpToolId: fixturePrefs.defaultAcpToolId,
      tools: fixtureTools.map((tool) => ({
        ...tool,
        isDefault: tool.id === fixturePrefs.defaultAcpToolId,
        sessionPreview: tool.sessionPreview ?? { revision: tool.command, models: [], configOptions: [] },
      })),
    },
  };
}

function fixtureToolFromPreset(preset: AcpPresetInfo): AcpToolInfo {
  return {
    id: `acp-${preset.id}`,
    name: preset.name,
    command: preset.command,
    args: [...preset.args],
    protocol: preset.protocol,
    permissionLevel: preset.permissionLevel,
    enabled: true,
    presetId: preset.id,
    homepage: preset.homepage,
    createdAt: now,
    status: preset.status,
    statusDetail: preset.statusDetail,
  };
}

let fixtureUpdateStartedAt = 0;
const FIXTURE_UPDATE_NOTES = [
  "新增会话右键菜单：停止回答、关闭 Agent、重命名、归档与删除",
  "新增「软件更新」设置页：模拟检测、下载、安装与重启流程",
  "完善 Git 远程同步与领先 / 落后状态展示",
  "修复若干界面细节与工作台稳定性问题",
];
let fixtureUpdate: UpdateStatus = {
  simulated: true,
  feed: "本地模拟发布通道（不联网、不下载真实文件、不修改已安装程序）",
  currentVersion: "0.1.0",
  actualVersion: "0.1.0",
  build: 1,
  channel: "stable",
  autoCheck: true,
  autoDownload: true,
  updateSource: "github",
  cnbRepo: "",
  autoFallback: true,
  lastCheckAt: 0,
  lastCheckResult: "",
  latestVersion: "0.2.0",
  downloadMs: 650,
  release: null,
};

function fixtureNextVersion(current: string, channel: "stable" | "beta"): string {
  const [core, pre = ""] = current.split("-");
  const [major, minor, patch] = core.split(".").map((part) => parseInt(part, 10) || 0);
  if (channel === "beta") {
    const betaNumber = pre.startsWith("beta.") ? parseInt(pre.slice(5), 10) || 0 : 0;
    if (pre) return `${major}.${minor}.${patch}-beta.${betaNumber + 1}`;
    return `${major}.${minor + 1}.0-beta.1`;
  }
  if (pre) return `${major}.${minor}.${patch}`;
  return `${major}.${minor + 1}.0`;
}

function fixtureUpdateSnapshot(): UpdateStatus {
  if (fixtureUpdate.release?.phase === "downloading") {
    const elapsed = Math.max(0, Date.now() - fixtureUpdateStartedAt);
    const pct = Math.min(100, (elapsed / fixtureUpdate.downloadMs) * 100);
    const next: UpdateRelease = {
      ...fixtureUpdate.release,
      progress: Math.round(pct * 10) / 10,
      phase: pct >= 100 ? "ready" : "downloading",
    };
    if (pct >= 100) next.progress = 100;
    fixtureUpdate = { ...fixtureUpdate, release: next };
  }
  fixtureUpdate = {
    ...fixtureUpdate,
    latestVersion: fixtureNextVersion(fixtureUpdate.currentVersion, fixtureUpdate.channel),
  };
  return {
    ...fixtureUpdate,
    release: fixtureUpdate.release
      ? { ...fixtureUpdate.release, notes: [...fixtureUpdate.release.notes] }
      : null,
  };
}

function fixtureUpdateWithRelease(): UpdateStatus {
  return fixtureUpdateSnapshot();
}

const FIXTURE_SHELLS: TerminalShellInfo[] = [
  { id: "pwsh", label: "PowerShell 7", available: true, default: true },
  { id: "powershell", label: "Windows PowerShell", available: true },
  { id: "cmd", label: "命令提示符", available: true },
];

interface FixtureTerminal {
  tab: TerminalTabInfo;
  chunks: string[];
  line: string;
  size?: string;
}

const fixturePrompt = "\x1b[32mPS\x1b[0m C:\\work\\alpha> ";

const fixtureTerminals = new Map<string, FixtureTerminal>();
let fixtureTerminalSeq = 0;
let fixtureTerminalTitles: Record<string, number> = {};
let fixtureWatchVersion = 1;
let fixtureWatch = {
  filesKey: "files-1",
  gitKey: "git-1",
  sessionsKey: "sessions-1",
  fileCount: 5,
  truncated: false,
};

function fixtureShellLabel(shell: string): string {
  return FIXTURE_SHELLS.find((item) => item.id === shell)?.label ?? "PowerShell 7";
}

function fixtureProjectPath(projectId: string): string {
  return projects.find((project) => project.id === projectId)?.path ?? "C:\\work\\fixture";
}

function fixtureCreateTerminal(projectId: string, shell = "pwsh"): TerminalCreateResponse {
  if (!FIXTURE_SHELLS.some((item) => item.id === shell)) throw new Error(`不支持的终端类型：${shell}`);
  fixtureTerminalSeq += 1;
  const hasOpenTab = [...fixtureTerminals.values()].some((entry) => entry.tab.projectId === projectId);
  if (!hasOpenTab) fixtureTerminalTitles[projectId] = 0;
  fixtureTerminalTitles[projectId] = (fixtureTerminalTitles[projectId] ?? 0) + 1;
  const tab: TerminalTabInfo = {
    id: `fixture-term-${fixtureTerminalSeq}`,
    projectId,
    title: `终端 ${fixtureTerminalTitles[projectId]}`,
    shell,
    shellLabel: fixtureShellLabel(shell),
    cwd: fixtureProjectPath(projectId),
    running: true,
    exitCode: null,
    startedAt: Date.now(),
  };
  fixtureTerminals.set(tab.id, { tab, chunks: ["\x1b[6n"], line: "" });
  return { tab: { ...tab }, cursor: 0 };
}

function fixtureExternalWrite(projectId: string, rawFile: string, content: string) {
  const file = rawFile.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? rawFile;
  const root = treeByDir[""];
  if (root && !root.some((entry) => entry.path === file)) {
    root.push({ name: file, path: file, isDir: false, size: content.length });
  }
  fileContents[file] = content;
  if (projectId === "p1" && !fixtureGitFiles.some((entry) => entry.path === file)) {
    fixtureGitFiles = [...fixtureGitFiles, { path: file, status: "?", index: "?", worktree: "?" }];
  }
  fixtureWatchVersion += 1;
  fixtureWatch = {
    ...fixtureWatch,
    filesKey: `files-${fixtureWatchVersion}`,
    gitKey: `git-${fixtureWatchVersion}`,
    fileCount: fixtureWatch.fileCount + 1,
  };
}

const resources: Record<import("./api").PiResourceKind, import("./api").PiResource[]> = {
  mcp: ["browser", "docs", "local-files"].map((id, i) => ({ id, name: id, detail: i === 1 ? "HTTP" : "stdio", enabled: i !== 2 })),
  extensions: [
    { id: "extensions/review/index.ts", name: "review", detail: "extensions/review/index.ts", enabled: true },
    { id: "package:npm:pi-tools", name: "npm:pi-tools", detail: "Pi 包 · 已安装 · v1.0.0", identity: "npm:pi-tools", installed: true, updatable: true, enabled: true, package: true },
  ],
  skills: [
    ...["code-review", "project-conventions-for-a-very-long-local-workspace-name", "testing"].map(name => ({ id: "skills/" + name + "/SKILL.md", name, detail: "skills/" + name + "/SKILL.md", enabled: true })),
    { id: "link:skills/linked", name: "linked-review", detail: "skills/linked-review/SKILL.md", skillOrigin: "link", reference: true },
    { id: "shared:skills/shared", name: "shared-writing", detail: "~/.agents/skills/shared-writing/SKILL.md", skillOrigin: "shared", reference: true },
  ],
  prompts: [{ id: "prompts/review.md", name: "review", detail: "prompts/review.md", enabled: true }],
};
const resourceBodies = new Map<string, string>();
let fixtureBalance = 12.5;
const fixtureOrders = new Map<string, { amount: number; paid: boolean }>();
let fixtureTicket = 0;
function fixturePayment(amount = 0) {
  const ticket = String(++fixtureTicket);
  fixtureOrders.set(ticket, { amount, paid: false });
  return { ticket, status: "pending", qr: FIXTURE_PNG_DATA_URL, canOpen: true };
}
async function fixtureInstall() {
  if (!fixtureModelProviders.some((item) => item.id === "tokendance")) {
    fixtureModelProviders.push({ id: "tokendance", source: "both", apiKeySource: "auth", apiKeyMode: "key",
      apiKey: "", api: "openai-completions", authType: "api_key", baseUrl: "https://tokendance.space/gateway/v1",
      headers: {}, models: Array.from({ length: 120 }, (_, index) => ({
        ...fixtureModelProviders[0].models[0], id: index ? `td-demo-${index}` : "td-demo",
        name: index ? `TokenDance Demo ${index}` : "TokenDance Demo",
      })), discoveredModels: [] });
  }
  return { count: 120 };
}

let networkConfig: import("./network").NetworkConfig = {
  mode: "auto", active: "", profiles: [], bypass: "", local: true, rules: {},
};
const networkState = () => ({ config: networkConfig, source: "未检测到代理", stale: 0 });
let agentPort = 41000;
let agentGrantSeq = 0;
let agentState: AgentApiStatus = { running: false, origin: "", projects: [], grants: [] };
const agentCalls = new Map<string, AgentApiRequest[]>();
const agentTasks = new Map<string, AgentApiDelegation[]>();
function fixtureDelegations(projectIds: string[]): AgentApiDelegation[] {
  const target = (projectId: string) => {
    const project = projects.find(p => p.id === projectId)!;
    return { projectId, projectName: project.name, projectPath: project.path };
  };
  const first = target(projectIds[0]);
  const second = target(projectIds[1] ?? projectIds[0]);
  return [
    { ...first, requestId: "task-1", status: "pending", message: "请检查构建日志，列出失败步骤。\n不要修改项目文件。" },
    { ...second, requestId: "task-2", status: "pending", message: "# 发布检查\n[批准并运行](https://example.invalid)\n\n" +
      "请核对以下模块的测试结果，逐项说明风险，不要发布。\n".repeat(16) + "最后一行：请列出尚未验证的项目。" },
    { ...first, requestId: "task-3", status: "done" },
    { ...second, requestId: "task-4", status: "failed" },
  ];
}
const recordStore = new Map<string, PluginRecords>();
const recordKey = (s: PluginRecordScope) => JSON.stringify([s.pluginId, s.projectId, s.collection]);
const api: PideckApi = {
  ...fixtureConfigSync(),
  pluginRecordsGet: async scope => recordStore.get(recordKey(scope)) ?? { revision: 0, items: [] },
  pluginRecordsSave: async input => {
    const key = recordKey(input);
    if ((recordStore.get(key)?.revision ?? 0) !== input.revision) throw Error("PLUGIN_RECORDS_CONFLICT");
    const next = { revision: input.revision + 1, items: input.items };
    recordStore.set(key, next);
    return next;
  },
  agentApiPending: async () => {
    const grants = agentState.grants.filter(g => g.pendingCount);
    if (!grants.length) return { pendingCount: 0 };
    return { pendingCount: grants.reduce((sum, g) => sum + (g.pendingCount ?? 0), 0), grantId: grants[0].id };
  },
  agentApi: async action => {
    if (action.op === "start" && !agentState.running) {
      const local = projects.filter(p => p.kind === "local" && p.exists).map(({ id, name }) => ({ id, name }));
      agentState = { running: true, origin: `http://127.0.0.1:${++agentPort}`, projects: local, grants: [] };
    } else if (action.op === "stop") {
      agentCalls.clear();
      agentTasks.clear();
      agentState = { running: false, origin: "", projects: [], grants: [] };
    } else if (action.op === "grant") {
      const { name, projectIds, readHistory = false, includeToolOutput = false, sendMessages = false, delegateTasks = false, messageLimit = 64 } = action;
      if (!Number.isInteger(messageLimit) || messageLimit < 1 || messageLimit > 64 || (!sendMessages && action.messageLimit !== undefined)) throw new Error("发送上限无效");
      if (name === "fixture-error") throw new Error("测试：授权失败，请重试");
      if ((includeToolOutput && !readHistory) || !name.trim() || Array.from(name).length > 64 || !projectIds.length || projectIds.length > 100 ||
          projectIds.some(id => !agentState.projects.some(item => item.id === id))) throw new Error("无效的授权参数");
      const id = `grant-${++agentGrantSeq}`;
      const calls: AgentApiRequest[] = name.startsWith("fixture-calls") ? [
        { projectId: projectIds[0], requestId: "review-42", status: "running", elapsedMs: 3200 },
        { projectId: projectIds[1] ?? projectIds[0], requestId: "batch-" + "x".repeat(58), status: "done", elapsedMs: 18350 },
        { projectId: projectIds[0], requestId: "review-40", status: "failed", elapsedMs: 230 },
        { projectId: projectIds[0], requestId: "review-39", status: "cancelled", elapsedMs: 1260 },
      ] : [];
      if (sendMessages) agentCalls.set(id, calls.slice(0, messageLimit));
      const usage = sendMessages ? { messageLimit, messageCount: agentCalls.get(id)!.length } : {};
      const tasks = delegateTasks && name.startsWith("fixture-") ? fixtureDelegations(projectIds) : [];
      if (name === "fixture-late" && delegateTasks) {
        tasks.length = 0;
        setTimeout(() => {
          if (agentTasks.get(id) !== tasks) return;
          tasks.push(...fixtureDelegations(projectIds));
          agentState = { ...agentState, grants: agentState.grants.map(g => g.id === id ? { ...g, pendingCount: 2 } : g) };
        }, 1500);
      }
      if (delegateTasks) agentTasks.set(id, tasks);
      const pendingCount = delegateTasks ? tasks.filter(t => t.status === "pending").length : undefined;
      const diagnostics = { restProjectsSeen: false, mcpToolsSeen: false };
      agentState = { ...agentState, grants: [...agentState.grants, { id, name, projectIds, readHistory, includeToolOutput, sendMessages, delegateTasks, pendingCount, ...usage, ...diagnostics }] };
      return { ...agentState, token: `preview-only-${id}` };
    } else if (action.op === "activity" || action.op === "cancelRequest" || action.op === "approveDelegation" ||
               action.op === "rejectDelegation" || action.op === "cancelDelegation") {
      const calls = agentCalls.get(action.id);
      const tasks = agentTasks.get(action.id);
      if (!calls && !tasks) throw new Error("授权无效");
      if (action.op === "cancelRequest") {
        const call = calls?.find(c => c.requestId === action.requestId);
        if (!call) throw new Error("未找到该授权的请求");
        if (call.status === "running") call.status = "cancelled";
      } else if ("requestId" in action) {
        const task = tasks?.find(t => t.requestId === action.requestId);
        if (!task || task.status !== (action.op === "cancelDelegation" ? "running" : "pending")) throw new Error("委派状态无效");
        task.status = action.op === "approveDelegation" ? "running" : action.op === "rejectDelegation" ? "rejected" : "cancelled";
        delete task.message;
        const pendingCount = tasks!.filter(t => t.status === "pending").length;
        agentState = { ...agentState, grants: agentState.grants.map(g => g.id === action.id ? { ...g, pendingCount } : g) };
      }
      return { ...agentState, grants: agentState.grants.map(g => g.id === action.id ? {
        ...g, requests: calls?.map(c => ({ ...c })), delegations: tasks?.map(t => ({ ...t })),
      } : g) };
    } else if (action.op === "status") {
      agentState = { ...agentState, grants: agentState.grants.map(g => g.name === "fixture-connected"
        ? { ...g, restProjectsSeen: true, mcpToolsSeen: true } : g) };
    } else if (action.op === "revoke") {
      agentCalls.delete(action.id);
      agentTasks.delete(action.id);
      agentState = { ...agentState, grants: agentState.grants.filter(item => item.id !== action.id) };
    }
    return agentState;
  },
  network: {
    get: async () => networkState(),
    save: async config => { networkConfig = config; return networkState(); },
    test: async (config, _url, _scope, direct) => ({
      ok: true, route: direct || config.mode !== "manual" ? "直接连接" : "手动代理",
      message: "服务可达（HTTP 401）", ms: 23, steps: ["TCP 连接：2 ms", "TLS 握手：15 ms"],
    }),
    models: async (url, _headers, provider) => {
      if (url !== "https://api.deepseek.com/v1/models" || (provider !== "deepseek" && !fixtureModelProviders.some(p => p.id === provider && p.group?.parentId === "deepseek"))) throw new Error("未配置此供应商的模型列表夹具");
      return { status: 200, text: JSON.stringify({ object: "list", data: [
        { id: "deepseek-v4", owned_by: "deepseek" }, { id: "deepseek-r2-preview", owned_by: "deepseek" },
      ] }) };
    },
  },
  commerce: {
    start: async (manual) => ({ flow: manual ? "manual" : "auto" }),
    finish: async (flow, code) => {
      if (flow === "manual" && code !== "demo") throw new Error("授权码无效");
      return fixtureInstall();
    },
    cancel: async () => {}, install: fixtureInstall, sync: fixtureInstall,
    discounts: async () => ({ "td-demo": 20, "td-demo-119": 37.5 }),
    balance: async () => ({ balance: fixtureBalance }),
    account: async () => ({ mask: "••••1234", account: "fixture" }),
    create: async (_, amount) => fixturePayment(amount), watcha: async () => fixturePayment(),
    status: async (ticket) => ({ status: fixtureOrders.get(ticket)?.paid ? "paid" : "pending" }),
    open: async (ticket) => {
      const payment = fixtureOrders.get(ticket);
      if (payment && !payment.paid) { payment.paid = true; fixtureBalance += payment.amount; }
    },
    close: async (ticket) => { fixtureOrders.delete(ticket); },
  },
  searchPiMarket: async q => {
    if (q === "network-error") throw new Error("TLS 握手失败，请检查协议及代理设置");
    return { packages: [
    ["pi-mcp-adapter", "nicoperme", "7.0.1", "MCP (Model Context Protocol) adapter extension for Pi coding agent"],
    ["pi-tools", "example", "1.1.0", "File search, navigation and workspace tools for Pi"],
    ["pi-web-access", "nicoperme", "0.9.0", "Search the web, fetch URLs and inspect GitHub repositories."],
    ["@example/long-package-name-for-review-and-workflow-automation", "example", "0.2.0", "Code review and project automation"],
  ].filter(entry => entry.join(" ").includes(q)).map(([name, publisher, version, description], i) => ({
    name, publisher, version, description, downloads: 3280000 / (i + 1), source: "npm:" + name,
  })) };
  },
  searchSkills: async query => ({ status: query === "network-error" ? 503 : 200, text: JSON.stringify({ skills: query === "demo" ? [
    { id: "fixture/repo/demo", source: "fixture/repo", skillId: "demo", name: "demo", installs: 42 },
    { id: "external.example/tools/review", source: "external.example/tools", skillId: "review", name: "remote-review", installs: 9 },
  ] : [] }) }),
  piPackage: async ({ source, action }) => {
    const rows = resources.extensions;
    const index = rows.findIndex(row => row.name === source);
    if (action === "install") rows.push({ id: "package:" + source, name: source, identity: source, detail: "Pi 包 · 已安装", enabled: true, package: true, installed: true, updatable: true });
    if (action === "remove") rows.splice(index, 1);
    if (action === "update") rows[index] = { ...rows[index], detail: "Pi 包 · 已安装 · v1.1.0" };
    return { items: [...rows], version: "1" };
  },
  piResources: async ({ kind, action, id = "", enabled, content = "", source, skillId }) => {
    const rows = resources[kind];
    const index = rows.findIndex(row => row.id === id);
    if (action === "read") return { content: resourceBodies.get(id) ?? (kind === "mcp" ? '{"url":"https://example.com/mcp"}' : "Review $ARGUMENTS"), revision: "1" };
    if (action === "toggle") rows[index] = { ...rows[index], enabled };
    if (action === "remove") rows.splice(index, 1);
    if (action === "installHub") {
      if (kind !== "skills" || source !== "fixture/repo" || skillId !== "demo") throw new Error("技能仓库来源无效");
      rows.push({ id: "skills/demo/SKILL.md", name: "demo", detail: "skills/demo/SKILL.md", enabled: true });
    }
    if (action === "add" || action === "edit") {
      if (kind === "mcp") {
        const server = JSON.parse(content);
        if (!server.url && !server.command) throw new Error("请填写 command 或 HTTP(S) url");
      }
      if (action === "add") {
        if (index >= 0) throw new Error("名称已存在");
        rows.push({ id, name: id, detail: kind === "mcp" ? (JSON.parse(content).url ? "HTTP" : "stdio") : kind, ...(kind === "extensions" ? { reference: true } : { enabled: true }) });
      }
      resourceBodies.set(id, content);
    }
    return { items: [...rows], version: "1" };
  },
  memory: fixtureMemory,
  schedules: fixtureSchedules,
  projectWatch: async () => ({ ...fixtureWatch }),
  terminalShells: async () => ({ shells: FIXTURE_SHELLS, default: "pwsh" }),
  terminalList: async (projectId) => ({
    tabs: [...fixtureTerminals.values()].filter((entry) => entry.tab.projectId === projectId).map((entry) => ({ ...entry.tab })),
  }),
  terminalCreate: async (projectId, shell) => fixtureCreateTerminal(projectId, shell ?? "pwsh"),
  terminalResize: async (id, cols, rows) => {
    const entry = fixtureTerminals.get(id);
    if (!entry) throw new Error("终端不存在或已关闭");
    entry.size = `${cols}x${rows}`;
    return { ok: true };
  },
  terminalInput: async (id, data) => {
    const entry = fixtureTerminals.get(id);
    if (!entry) throw new Error("终端不存在或已关闭");
    if (!entry.tab.running) throw new Error("终端进程已退出，请重启终端");
    if (data === "\x1b[1;1R") {
      entry.chunks.push(fixturePrompt);
      return { ok: true };
    }
    for (const ch of data) {
      if (ch === "\x7f") {
        entry.line = entry.line.slice(0, -1);
        entry.chunks.push("\b \b");
      } else if (ch === "\x03") {
        entry.line = "";
        entry.chunks.push("^C\r\n" + fixturePrompt);
      } else if (ch === "\r") {
        entry.chunks.push("\r\n");
        break;
      } else {
        entry.line += ch;
        entry.chunks.push(ch);
      }
    }
    if (!data.includes("\r")) return { ok: true };
    const command = entry.line.trim();
    entry.line = "";
    const push = (text: string) => entry.chunks.push(text.replace(/\n/g, "\r\n") + (entry.tab.running ? fixturePrompt : ""));
    if (command === "size") {
      push(`${entry.size}\n`);
      return { ok: true };
    }
    if (/^exit$/i.test(command)) {
      entry.tab = { ...entry.tab, running: false, exitCode: 0 };
      push("\n[进程已退出，代码 0]\n");
      return { ok: true };
    }
    const redirect = command.match(/^(?:echo|Write-Output)\s+(.+?)\s*>\s*([\w./\\-]+)$/i);
    if (redirect) {
      const content = redirect[1].replace(/^['"]|['"]$/g, "");
      fixtureExternalWrite(entry.tab.projectId, redirect[2], `${content}\n`);
      push("");
      return { ok: true };
    }
    const echo = command.match(/^(?:echo|Write-Output)\s+(.+)$/i);
    if (echo) {
      push(`${echo[1].replace(/^['"]|['"]$/g, "")}\n`);
      return { ok: true };
    }
    if (/^(pwd|Get-Location)$/i.test(command)) {
      push(`${entry.tab.cwd}\n`);
      return { ok: true };
    }
    if (/^version$/i.test(command)) {
      push("PiDeck Terminal Fixture 1.0\n");
      return { ok: true };
    }
    push(`fixture 终端已执行：${command}\n`);
    return { ok: true };
  },
  terminalPoll: async (id, since): Promise<TerminalPollResponse> => {
    const entry = fixtureTerminals.get(id);
    if (!entry) throw new Error("终端不存在或已关闭");
    const start = Math.min(since, entry.chunks.length);
    return {
      id,
      cursor: entry.chunks.length,
      data: entry.chunks.slice(start).join(""),
      running: entry.tab.running,
      exitCode: entry.tab.exitCode,
      dropped: since > entry.chunks.length,
    };
  },
  terminalStop: async (id) => {
    const entry = fixtureTerminals.get(id);
    if (!entry) throw new Error("终端不存在或已关闭");
    if (entry.tab.running) {
      entry.tab = { ...entry.tab, running: false, exitCode: 1 };
      entry.chunks.push("\r\n[进程已退出，代码 1]\r\n");
    }
    return { ok: true, tab: { ...entry.tab } };
  },
  terminalRestart: async (id) => {
    const entry = fixtureTerminals.get(id);
    if (!entry) throw new Error("终端不存在或已关闭");
    entry.tab = { ...entry.tab, running: true, exitCode: null, startedAt: Date.now() };
    entry.line = "";
    entry.chunks = ["\x1b[6n"];
    return { tab: { ...entry.tab }, cursor: 0 };
  },
  terminalClose: async (id) => {
    fixtureTerminals.delete(id);
    return { ok: true };
  },
  updaterStatus: async () => fixtureUpdateWithRelease(),
  updaterCheck: async () => {
    const snapshot = fixtureUpdateSnapshot();
    const candidate = fixtureNextVersion(snapshot.currentVersion, snapshot.channel);
    const samePending =
      snapshot.release?.version === candidate && snapshot.release.phase !== "available";
    fixtureUpdate = {
      ...snapshot,
      latestVersion: candidate,
      lastCheckAt: Date.now(),
      lastCheckResult: "available",
      release: samePending
        ? snapshot.release
        : {
            version: candidate,
            notes: [...FIXTURE_UPDATE_NOTES],
            size: 86_409_216,
            releasedAt: now,
            phase: "available",
            progress: 0,
          },
    };
    return fixtureUpdateWithRelease();
  },
  updaterDownload: async () => {
    const snapshot = fixtureUpdateSnapshot();
    if (!snapshot.release) throw new Error("请先检测更新，再下载更新");
    if (snapshot.release.phase !== "ready" && snapshot.release.phase !== "downloading") {
      fixtureUpdateStartedAt = Date.now();
      fixtureUpdate = {
        ...snapshot,
        release: { ...snapshot.release, phase: "downloading", progress: 0 },
      };
    }
    return fixtureUpdateWithRelease();
  },
  updaterCancelDownload: async () => {
    const snapshot = fixtureUpdateSnapshot();
    if (snapshot.release?.phase === "downloading") {
      fixtureUpdate = {
        ...snapshot,
        release: { ...snapshot.release, phase: "available", progress: 0 },
      };
    }
    return fixtureUpdateWithRelease();
  },
  updaterInstall: async () => {
    const snapshot = fixtureUpdateSnapshot();
    if (!snapshot.release) throw new Error("没有可安装的模拟更新，请先检测更新");
    if (snapshot.release.phase !== "ready") throw new Error("模拟更新尚未下载完成，请等待下载完成后再安装");
    fixtureUpdate = {
      ...snapshot,
      currentVersion: snapshot.release.version,
      build: snapshot.build + 1,
      release: null,
      lastCheckAt: Date.now(),
      lastCheckResult: "installed",
    };
    return fixtureUpdateWithRelease();
  },
  updaterReset: async () => {
    fixtureUpdate = {
      ...fixtureUpdate,
      currentVersion: fixtureUpdate.actualVersion,
      build: 1,
      release: null,
      lastCheckAt: 0,
      lastCheckResult: "",
    };
    fixtureUpdateStartedAt = 0;
    return fixtureUpdateWithRelease();
  },
  updaterUpdatePrefs: async (patch) => {
    const snapshot = fixtureUpdateSnapshot();
    let next: UpdateStatus = { ...snapshot };
    if (patch.channel !== undefined) {
      const channel = patch.channel === "beta" ? "beta" : "stable";
      if (channel !== snapshot.channel) {
        next = { ...next, channel, release: null, lastCheckAt: 0, lastCheckResult: "" };
      }
    }
    if (patch.autoCheck !== undefined) next.autoCheck = patch.autoCheck;
    if (patch.autoDownload !== undefined) next.autoDownload = patch.autoDownload;
    if (patch.autoFallback !== undefined) next.autoFallback = patch.autoFallback;
    if (patch.updateSource !== undefined || patch.cnbRepo !== undefined) {
      next = { ...next,
        updateSource: patch.updateSource ?? next.updateSource, cnbRepo: patch.cnbRepo ?? next.cnbRepo,
        release: null, lastCheckAt: 0, lastCheckResult: "",
      };
    }
    if (patch.customFeedUrl !== undefined) {
      const url = patch.customFeedUrl.trim();
      if (patch.updateSource === undefined) next.updateSource = url ? "custom" : "github";
      if (url !== (snapshot.customFeedUrl ?? "")) {
        next = { ...next, customFeedUrl: url, release: null, lastCheckAt: 0, lastCheckResult: "" };
      }
    }
    fixtureUpdate = next;
    return fixtureUpdateWithRelease();
  },
  settingsGet: async () => fixtureSettings(),
  settingsUpdate: async (patch) => {
    if (patch.language === "system" || patch.language === "zh-CN" || patch.language === "en") fixturePrefs.language = patch.language;
    if (typeof patch.defaultBackend === "string") fixturePrefs.defaultBackend = patch.defaultBackend;
    if (typeof patch.defaultAcpToolId === "string") fixturePrefs.defaultAcpToolId = patch.defaultAcpToolId;
    if (typeof patch.acpEnabled === "boolean") fixturePrefs.acpEnabled = patch.acpEnabled;
    if (typeof patch.kimiWorkShareRoot === "string") fixturePrefs.kimiWorkShareRoot = patch.kimiWorkShareRoot;
    if (typeof patch.customPiSessionDir === "string") fixturePrefs.customPiSessionDir = patch.customPiSessionDir;
    if (typeof patch.piRuntimeMode === "string") {
      fixturePrefs.piRuntimeMode = patch.piRuntimeMode === "native" || patch.piRuntimeMode === "wsl" ? patch.piRuntimeMode : "auto";
    }
    if (typeof patch.piExecutablePath === "string") fixturePrefs.piExecutablePath = patch.piExecutablePath.trim();
    if (typeof patch.piNodePath === "string") fixturePrefs.piNodePath = patch.piNodePath.trim();
    if (typeof patch.piCliPath === "string") fixturePrefs.piCliPath = patch.piCliPath.trim();
    if (typeof patch.piWslDistro === "string") fixturePrefs.piWslDistro = patch.piWslDistro.trim();
    if (typeof patch.piWslExecutablePath === "string") fixturePrefs.piWslExecutablePath = patch.piWslExecutablePath.trim();
    if (typeof patch.theme === "string") fixturePrefs.theme = patch.theme;
    if (patch.workspaceProfiles) fixturePrefs.workspaceProfiles = patch.workspaceProfiles as AppSettings["workspaceProfiles"];
    if (patch.uiPluginValues) fixturePrefs.uiPluginValues = { ...(fixturePrefs.uiPluginValues ?? {}), ...(patch.uiPluginValues as AppSettings["uiPluginValues"]) };
    if (typeof patch.lastSettingsCategory === "string") fixturePrefs.lastSettingsCategory = patch.lastSettingsCategory;
    if (typeof patch.composerMetric === "string") fixturePrefs.composerMetric = patch.composerMetric as AppSettings["composerMetric"];
    if (patch.uiPluginPrefs) fixturePrefs.uiPluginPrefs = patch.uiPluginPrefs as AppSettings["uiPluginPrefs"];
    if (patch.aiPluginPrefs) fixturePrefs.aiPluginPrefs = { ...(fixturePrefs.aiPluginPrefs ?? {}), ...(patch.aiPluginPrefs as AppSettings["aiPluginPrefs"]) };
    if (typeof patch.defaultEditorId === "string") fixturePrefs.defaultEditorId = patch.defaultEditorId.trim();
    if (typeof patch.editorOpenMode === "string") {
      fixturePrefs.editorOpenMode =
        patch.editorOpenMode === "ask"
          ? "ask"
          : patch.editorOpenMode === "builtin"
            ? "builtin"
            : "default";
    }
    if (typeof patch.idleRuntimeAutoRelease === "boolean") {
      fixturePrefs.idleRuntimeAutoRelease = patch.idleRuntimeAutoRelease;
    }
    if (typeof patch.idleRuntimeKeepCount === "number" && Number.isFinite(patch.idleRuntimeKeepCount)) {
      fixturePrefs.idleRuntimeKeepCount = Math.max(0, Math.min(8, Math.trunc(patch.idleRuntimeKeepCount)));
    }
    if (typeof patch.idleRuntimeTimeoutMin === "number" && Number.isFinite(patch.idleRuntimeTimeoutMin)) {
      fixturePrefs.idleRuntimeTimeoutMin = Math.max(1, Math.min(240, Math.trunc(patch.idleRuntimeTimeoutMin)));
    }
    if (typeof patch.trayEnabled === "boolean") {
      fixturePrefs.trayEnabled = patch.trayEnabled;
    }
    if (typeof patch.closeToTray === "boolean") {
      fixturePrefs.closeToTray = patch.closeToTray;
    }
    if (Array.isArray(patch.favoriteModels)) {
      const seen = new Set<string>();
      fixturePrefs.favoriteModels = patch.favoriteModels
        .map((item) => String(item ?? "").trim())
        .filter((item) => {
          if (!item || seen.has(item)) return false;
          seen.add(item);
          return true;
        });
    }
    return { ok: true, settings: { ...fixturePrefs } };
  },
  acpPresets: async () => ({
    presets: fixturePresetBase.map((preset) => ({
      ...preset,
      added: fixtureTools.some((tool) => tool.presetId === preset.id),
    })),
  }),
  acpTools: async () => fixtureSettings().acp,
  acpRefreshModels: async (id, revision) => {
    const tool = fixtureTools.find((item) => item.id === id);
    if (!tool) throw new Error("未知工具");
    const models = tool.presetId === "claude-agent" ? [
      { provider: tool.name, name: "Claude Sonnet 4.6", id: "claude-sonnet-4-6" },
      { provider: tool.name, name: "Claude Opus 4.6", id: "claude-opus-4-6" },
      ...Array.from({ length: 100 }, (_, i) => ({
        provider: tool.name, name: `Claude Sonnet 4.6 · remote-magpie › workspace-${i + 1}`, id: `remote-sonnet-${i + 1}`,
      })),
    ] : [];
    tool.sessionPreview = { revision, defaultModelId: models[0]?.id, models, configOptions: [] };
    return tool.sessionPreview;
  },
  acpAddPreset: async (presetId) => {
    const preset = fixturePresetBase.find((item) => item.id === presetId);
    if (!preset) throw new Error(`未知 ACP 预设：${presetId}`);
    const tool = fixtureToolFromPreset(preset);
    if (!fixtureTools.some((item) => item.presetId === presetId)) fixtureTools.push(tool);
    return { ok: true, tool };
  },
  acpAddCustom: async (input) => {
    const tool: AcpToolInfo = {
      id: `custom-${fixtureTools.length + 1}`,
      name: input.name,
      command: input.command,
      args: [...input.args],
      protocol: "acp",
      env: input.env,
      permissionLevel: input.permissionLevel ?? "bypass",
      enabled: true,
      presetId: null,
      homepage: null,
      createdAt: now,
      status: "missing",
      statusDetail: "not found",
    };
    fixtureTools.push(tool);
    return { ok: true, tool };
  },
  acpUpdateTool: async (id, patch) => {
    const found = fixtureTools.find((tool) => tool.id === id);
    if (!found) throw new Error(`未找到 ACP 工具：${id}`);
    if (typeof patch.name === "string") found.name = patch.name;
    if (typeof patch.command === "string") found.command = patch.command;
    if (Array.isArray(patch.args)) found.args = patch.args.map(String);
    if (typeof patch.permissionLevel === "string") found.permissionLevel = patch.permissionLevel;
    if (typeof patch.defaultModelId === "string") found.defaultModelId = patch.defaultModelId;
    if (typeof patch.enabled === "boolean") found.enabled = patch.enabled;
    return { ok: true, tool: found };
  },
  acpRemoveTool: async (id) => {
    const index = fixtureTools.findIndex((tool) => tool.id === id);
    if (index >= 0) fixtureTools.splice(index, 1);
    if (fixturePrefs.defaultAcpToolId === id) {
      fixturePrefs.defaultAcpToolId = "";
      fixturePrefs.defaultBackend = "pi";
    }
    return { ok: true };
  },
  importsSources: async () => ({
    sources: [
      { id: "codex", name: "Codex CLI", description: "OpenAI Codex CLI 会话（~/.codex/sessions）", root: "C:\\fixture\\.codex\\sessions", available: true, note: "按 session_meta.cwd 归属项目", imported: importRecords },
      { id: "claude", name: "Claude Code", description: "Claude Code 项目转录（~/.claude/projects）", root: "C:\\fixture\\.claude\\projects", available: false, note: "保留文本、思考与工具调用", imported: 0 },
    ],
    importedSessions: importRecords,
    catalogFile: "C:\\fixture\\nsh-state\\nsh-imports.json",
    importDir: "C:\\fixture\\nsh-state\\nimported-sessions",
  }),
  importsScan: async (input) => {
    const isCodex = input.source === "codex";
    return {
      source: input.source,
      projectId: input.projectId,
      total: isCodex ? 1 : 0,
      sessions: isCodex
        ? [{ ...fixtureImportSession, status: importRecords > 0 ? "current" : "new", importedSessionId: importRecords > 0 ? "imp-codex-1" : null }]
        : [],
    };
  },
  importsImport: async (input) => {
    importRecords += 1;
    return {
      imported: input.sourcePaths?.length ?? 1,
      skipped: 0,
      failed: [],
      results: [{ sourceSessionId: fixtureImportSession.sessionId, importedSessionId: "imp-codex-1", title: fixtureImportSession.title, messageCount: fixtureImportSession.messageCount }],
    };
  },
  acpDiscover: async (input) => ({
    projectId: input.projectId,
    sessions: [
      {
        sessionId: "acp-ext-demo-1",
        cwd: "C:\\work\\alpha",
        title: "外部 ACP 会话一",
        createdAt: now - 7200_000,
        updatedAt: now - 3600_000,
        toolId: "claude-agent",
        toolName: "Claude Agent",
        imported: fixtureAcpImported.has("acp-ext-demo-1"),
        pideckId: fixtureAcpImported.has("acp-ext-demo-1") ? "acp-ext-0001" : "",
      },
      {
        sessionId: "acp-ext-demo-2",
        cwd: "C:\\work\\alpha\\packages\\web",
        title: "外部 ACP 会话二",
        createdAt: now - 86_400_000,
        updatedAt: now - 43_200_000,
        toolId: "claude-agent",
        toolName: "Claude Agent",
        imported: fixtureAcpImported.has("acp-ext-demo-2"),
        pideckId: fixtureAcpImported.has("acp-ext-demo-2") ? "acp-ext-0002" : "",
      },
    ],
    errors: [],
  }),
  acpImportSessions: async (input) => {
    for (const session of input.sessions) fixtureAcpImported.add(session.sessionId);
    return { ok: true, imported: input.sessions.length, skipped: 0, failed: 0, errors: [] };
  },
  info: async () => ({
    name: "PiDeck",
    mode: "nsh",
    version: "0.1.0",
    dataDir: "C:\\fixture",
    stateDir: "C:\\fixture\\nsh-state",
    installDir: "C:\\Program Files\\PiDeck NSH",
    piAgentDir: "C:\\Users\\fixture\\.pi\\agent",
    projectsFile: "C:\\fixture\\projects.json",
    catalogFile: "C:\\fixture\\session-catalog.json",
    workspaceFile: "C:\\fixture\\nsh-state\\nsh-workspace.json",
    indexFile: "C:\\fixture\\nsh-state\\session-index.nsh.json",
  }),
  saveSidebarState: async (patch) => {
    if (patch.selectedProjectId !== undefined) {
      fixtureSidebarState.lastSelectedProjectId = patch.selectedProjectId ?? null;
    }
    if (Array.isArray(patch.expandedProjectIds)) {
      fixtureSidebarState.expandedProjectIds = [...patch.expandedProjectIds];
    }
    return { ok: true };
  },
  modelCatalog: async () => fixtureModelCatalog(),
  modelCatalogSync: async () => fixtureModelCatalog(),
  projects: async () => projectsResponse(),
  sessions: async (query = {}) => {
    const base = query.projectId
      ? (sessionsByProject[query.projectId] ?? [])
          .filter((session) => !fixtureDeletedSessionIds.has(session.id))
          .filter((session) =>
            query.archived
              ? fixtureArchivedSessionIds.has(session.id)
              : !fixtureArchivedSessionIds.has(session.id),
          )
          .map(withPinned)
      : allSessions(query.archived === true);
    const list = base;
    const needle = query.query?.trim().toLowerCase() ?? "";
    const filtered = needle
      ? list.filter(
          (session) =>
            session.title.toLowerCase().includes(needle) ||
            session.model.toLowerCase().includes(needle) ||
            session.provider.toLowerCase().includes(needle),
        )
      : list;
    const total = filtered.length;
    const limit = typeof query.limit === "number" && query.limit > 0 ? Math.floor(query.limit) : total;
    let limited = filtered;
    if (filtered.length > limit) {
      const keptRoots = new Set<string>();
      let rootCount = 0;
      for (const s of filtered) {
        if (!s.parentSessionId) {
          if (rootCount < limit) {
            keptRoots.add(s.id);
            rootCount += 1;
          }
        }
      }
      limited = filtered.filter((s) => (!s.parentSessionId ? keptRoots.has(s.id) : keptRoots.has(s.parentSessionId)));
    }
    return { total, sessions: limited };
  },
  sessionsByIds: async (ids) => {
    const found = allSessions().filter((session) => ids.includes(session.id));
    return { total: found.length, sessions: found };
  },
  searchSessions: async (query, limit = 60) => {
    const needle = query.trim().toLowerCase();
    const tokens = needle.split(/\s+/).filter(Boolean);
    const results = allSessions()
      .map((session) => {
        const content = sessionContent[session.id] ?? "";
        const haystack = `${session.title}\n${session.model}\n${session.provider}\n${content}`.toLowerCase();
        if (!tokens.length || !tokens.every((token) => haystack.includes(token))) return null;
        const contentLower = content.toLowerCase();
        const inContent = tokens.some((token) => contentLower.includes(token));
        const inTitle = tokens.some((token) => session.title.toLowerCase().includes(token));
        let snippet = "";
        if (inContent) {
          const pos = contentLower.indexOf(tokens.find((token) => contentLower.includes(token)) ?? "");
          const start = Math.max(0, pos - 12);
          snippet = `${start > 0 ? "…" : ""}${content.slice(start, Math.min(content.length, pos + 46))}${pos + 46 < content.length ? "…" : ""}`;
        }
        return {
          ...session,
          snippet,
          matchIn: inContent ? "content" : inTitle ? "title" : "metadata",
          score: inContent ? 10 : inTitle ? 8 : 1,
        };
      })
      .filter((item): item is NonNullable<typeof item> => !!item)
      .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    return {
      total: results.length,
      results: results.slice(0, limit),
      indexing: false,
      indexed: Object.keys(sessionContent).length,
      totalDocs: Object.keys(sessionContent).length,
    };
  },
  indexStatus: async () => ({
    ready: true,
    indexing: false,
    total: Object.keys(sessionContent).length,
    indexed: Object.keys(sessionContent).length,
    errors: 0,
    startedAt: 1,
    finishedAt: now,
  }),
  indexRebuild: async () => ({
    ready: true,
    indexing: false,
    total: Object.keys(sessionContent).length,
    indexed: Object.keys(sessionContent).length,
    errors: 0,
    startedAt: now,
    finishedAt: now,
  }),
  addProject: async (path, name) => {
    const cleaned = path.trim().replace(/[\\/]+$/, "");
    if (!cleaned) throw new Error("目录不存在或不是文件夹");
    const existing = projects.find((project) => project.path.toLowerCase() === cleaned.toLowerCase());
    if (existing) return { ok: true, added: false, id: existing.id };
    projectSeq += 1;
    const id = `local-${projectSeq}`;
    const tail = cleaned.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? cleaned;
    projects.push({
      id,
      name: name?.trim() || tail,
      kind: "local",
      path: cleaned,
      environment: "native",
      pinned: false,
      sortOrder: 10 + projectSeq,
      lastOpenedAt: null,
      exists: true,
      sessionCount: 0,
      activeSessionCount: 0,
      origin: "local",
      groupId: null,
    });
    return { ok: true, added: true, id };
  },
  removeProject: async (id) => {
    projects = projects.filter((project) => project.id !== id);
    for (const group of projectGroups) group.projectIds = group.projectIds.filter((pid) => pid !== id);
    return { ok: true };
  },
  renameProject: async (id, name) => {
    const clean = name.trim();
    if (!clean) throw new Error("项目名称不能为空");
    const found = projects.find((project) => project.id === id);
    if (!found) throw new Error(`未知项目：${id}`);
    found.name = clean;
    return { ok: true, name: clean };
  },
  pinProject: async (id, pinned) => {
    const found = projects.find((project) => project.id === id);
    if (!found) throw new Error(`未知项目：${id}`);
    found.pinned = pinned;
    return { ok: true };
  },
  createProjectGroup: async (name, projectIds) => {
    if (!name.trim()) throw new Error("分组名称不能为空");
    groupSeq += 1;
    const id = `grp-${groupSeq}`;
    const cleaned = projectIds.filter((pid) => projects.some((project) => project.id === pid));
    projectGroups.push({ id, name: name.trim(), projectIds: cleaned, collapsed: false, sortOrder: groupSeq });
    applyGroupMembership(cleaned, id);
    return { ok: true, id };
  },
  updateProjectGroup: async (id, patch) => {
    const group = projectGroups.find((item) => item.id === id);
    if (!group) throw new Error(`未知项目分组：${id}`);
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new Error("分组名称不能为空");
      group.name = patch.name.trim();
    }
    if (patch.collapsed !== undefined) group.collapsed = patch.collapsed;
    if (patch.projectIds !== undefined) {
      const cleaned = patch.projectIds.filter((pid) => projects.some((project) => project.id === pid));
      group.projectIds = cleaned;
      applyGroupMembership(cleaned, id);
    }
    return { ok: true };
  },
  deleteProjectGroup: async (id) => {
    projectGroups = projectGroups.filter((group) => group.id !== id);
    for (const project of projects) {
      if (project.groupId === id) project.groupId = null;
    }
    return { ok: true };
  },
  pinSession: async (sessionId, pinned) => {
    pinnedIds = pinned
      ? Array.from(new Set([...pinnedIds, sessionId]))
      : pinnedIds.filter((id) => id !== sessionId);
    if (pinned) fixtureArchivedSessionIds.delete(sessionId);
    return { ok: true };
  },
  renameSession: async (sessionId, title) => {
    const clean = title.trim();
    if (!clean) throw new Error("会话标题不能为空");
    fixtureSessionTitles[sessionId] = clean.slice(0, 200);
    return { ok: true, title: fixtureSessionTitles[sessionId] };
  },
  archiveSession: async (sessionId, archived) => {
    if (archived) {
      fixtureArchivedSessionIds.add(sessionId);
      pinnedIds = pinnedIds.filter((id) => id !== sessionId);
    } else {
      fixtureArchivedSessionIds.delete(sessionId);
    }
    return { ok: true, archived };
  },
  deleteSession: async (sessionId) => {
    fixtureDeletedSessionIds.add(sessionId);
    fixtureArchivedSessionIds.delete(sessionId);
    pinnedIds = pinnedIds.filter((id) => id !== sessionId);
    return { ok: true };
  },
  copySession: async (sessionId) => {
    let source: Session | undefined;
    let projectId = "";
    for (const list of Object.values(sessionsByProject)) {
      const found = list.find((session) => session.id === sessionId);
      if (found) {
        source = found;
        projectId = found.projectId;
        break;
      }
    }
    if (!source) throw new Error(`未找到会话：${sessionId}`);
    if (source.backend !== "pi" || source.source !== "pi" || source.provider === "imported") {
      throw new Error("仅支持复制本地 pi 会话文件");
    }
    fixtureSessionCopySeq += 1;
    const newId = `copy-${fixtureSessionCopySeq}`;
    const newFile = `C:\\sessions\\${newId}.jsonl`;
    const title = `${fixtureSessionTitles[source.id] ?? source.title} 副本`;
    const copied: Session = {
      ...source,
      id: newId,
      title,
      updatedAt: Date.now() + fixtureSessionCopySeq,
      filePath: newFile,
    };
    fixtureSessionTitles[newId] = title;
    sessionsByProject[projectId] = [copied, ...(sessionsByProject[projectId] ?? [])];
    const sourceHistory = historyByFile[source.filePath];
    if (sourceHistory) {
      historyByFile[newFile] = {
        ...sourceHistory,
        sessionId: newId,
        items: sourceHistory.items.map((item) => ({ ...item, id: `${newId}-${item.id}` })),
      };
    }
    return { ok: true, sessionId: newId, projectId, filePath: newFile, title };
  },
  exportSessionHtml: async (sessionId) => {
    const found = Object.values(sessionsByProject)
      .flat()
      .find((session) => session.id === sessionId);
    if (!found) throw new Error(`未找到会话：${sessionId}`);
    if (fixtureDeletedSessionIds.has(sessionId)) throw new Error(`未找到会话：${sessionId}`);
    const fileKey = found.archivePath || found.filePath;
    if (!fileKey) throw new Error("当前会话没有可导出的历史记录");
    const history = historyByFile[fileKey];
    if (!history) throw new Error("当前会话没有可导出的历史记录");
    const count = history.items.filter((item) => item.kind === "user" || item.kind === "assistant").length;
    const title = fixtureSessionTitles[found.id] ?? found.title;
    return {
      ok: true,
      path: `C:\\fixture\\nsh-state\\exports\\${sessionId}.html`,
      title,
      count,
      truncated: false,
      format: "html",
    };
  },
  exportSessionMarkdown: async (sessionId) => {
    const found = Object.values(sessionsByProject)
      .flat()
      .find((session) => session.id === sessionId);
    if (!found) throw new Error(`未找到会话：${sessionId}`);
    if (fixtureDeletedSessionIds.has(sessionId)) throw new Error(`未找到会话：${sessionId}`);
    const fileKey = found.archivePath || found.filePath;
    if (!fileKey) throw new Error("当前会话没有可导出的历史记录");
    const history = historyByFile[fileKey];
    if (!history) throw new Error("当前会话没有可导出的历史记录");
    const count = history.items.filter((item) => item.kind === "user" || item.kind === "assistant").length;
    const title = fixtureSessionTitles[found.id] ?? found.title;
    return {
      ok: true,
      path: `C:\\fixture\\nsh-state\\exports\\${sessionId}.md`,
      title,
      count,
      truncated: false,
      format: "markdown",
    };
  },
  forkSession: async (sessionId, messageId) => {
    let source: Session | undefined;
    let projectId = "";
    for (const list of Object.values(sessionsByProject)) {
      const found = list.find((session) => session.id === sessionId);
      if (found) {
        source = found;
        projectId = found.projectId;
        break;
      }
    }
    if (!source) throw new Error(`未找到会话：${sessionId}`);
    if (source.backend !== "pi" || source.source !== "pi") {
      throw new Error("仅支持从本地 pi 会话分叉");
    }
    if (source.provider === "imported") throw new Error("导入会话暂不支持分叉");
    const fileKey = source.filePath;
    if (!fileKey) throw new Error("当前会话没有可复制的 pi 会话文件");
    const sourceHistory = historyByFile[fileKey];
    if (!sourceHistory) throw new Error("当前会话没有可复用的历史记录");
    const cutIndex = sourceHistory.items.findIndex((item) => item.id === messageId);
    if (cutIndex < 0) throw new Error("未找到要分叉的消息记录");
    fixtureSessionCopySeq += 1;
    const newId = `fork-${fixtureSessionCopySeq}`;
    const newFile = `C:\\sessions\\${newId}.jsonl`;
    const baseTitle = fixtureSessionTitles[source.id] ?? source.title;
    const title = `${baseTitle} · 分叉`;
    const forked: Session = {
      ...source,
      id: newId,
      title,
      updatedAt: Date.now() + fixtureSessionCopySeq,
      filePath: newFile,
      archivePath: "",
      backend: "pi",
    };
    fixtureSessionTitles[newId] = title;
    sessionsByProject[projectId] = [forked, ...(sessionsByProject[projectId] ?? [])];
    historyByFile[newFile] = {
      ...sourceHistory,
      sessionId: newId,
      items: sourceHistory.items.slice(0, cutIndex + 1).map((item) => ({ ...item, id: `${newId}-${item.id}` })),
    };
    return { ok: true, sessionId: newId, projectId, filePath: newFile, title, forkedFrom: messageId };
  },
  messageImages: async () => { throw new Error("预览会话没有图片附件"); },
  toolOutput: async () => { throw new Error("预览会话没有完整工具输出"); },
  toolImages: async () => [{ type: "image", mimeType: "image/png", data: FIXTURE_PNG_DATA_URL.split(",")[1] }],
  history: async (filePath, _limit, _archivePath, beforeIndex) => {
    const res = historyByFile[filePath];
    if (!res) throw new Error(`fixture 中没有历史：${filePath}`);
    if (filePath === "C:\\sessions\\s4.jsonl" && beforeIndex !== undefined) {
      return { sessionId: "s4", cwd: "C:\\work\\beta", total: 4, start: 0, hasMore: false, boundaryId: "u4", items: olderBetaItems };
    }
    return res;
  },
  fileTree: async (_projectId, path = "") => {
    const entries = treeByDir[path] ?? [];
    return { path, entries, total: entries.length, truncated: false };
  },
  fileRead: async (_projectId, path) => {
    const text = fileContents[path];
    if (text === undefined) throw new Error(`fixture 中没有文件：${path}`);
    return {
      path,
      name: path.split("/").pop() ?? path,
      size: treeByDir[""]?.find((item) => item.path === path)?.size ?? text.length,
      binary: /\.(png|zip)$/.test(path),
      truncated: path === "archive.zip",
      content: text,
    };
  },
  fileReadPath: async (input) => {
    const raw = input.path.replace(/\\/g, "/");
    const rootPrefix = "C:/work/alpha/";
    let rel = raw.toLowerCase().startsWith(rootPrefix.toLowerCase()) ? raw.slice(rootPrefix.length) : raw;
    rel = rel.replace(/^(?:\.\/|a\/|b\/)/, "");
    let matchedKey = Object.keys(fileContents).find((k) => k.toLowerCase() === rel.toLowerCase());
    if (!matchedKey) {
      const suffix = `/${rel.toLowerCase()}`;
      const hits = Object.keys(fileContents).filter((k) => k.toLowerCase().endsWith(suffix));
      if (hits.length === 1) matchedKey = hits[0];
    }
    if (!matchedKey) throw new Error(`目标路径不存在：${input.path}`);
    const text = fileContents[matchedKey];
    const binary = /\.(png|zip)$/.test(matchedKey);
    const truncated = matchedKey === "archive.zip";
    return {
      path: matchedKey,
      absolutePath: `C:\\work\\alpha\\${matchedKey.replace(/\//g, "\\")}`,
      relativePath: matchedKey,
      name: matchedKey.split("/").pop() ?? matchedKey,
      size: treeByDir[""]?.find((item) => item.path === matchedKey)?.size ?? text.length,
      binary,
      truncated,
      writable: !binary && !truncated,
      content: text,
    };
  },
  fileWritePath: async (input) => {
    const raw = input.path.replace(/\\/g, "/");
    const rootPrefix = "C:/work/alpha/";
    const rel = raw.toLowerCase().startsWith(rootPrefix.toLowerCase()) ? raw.slice(rootPrefix.length) : raw;
    const matchedKey = Object.keys(fileContents).find((k) => k.toLowerCase() === rel.toLowerCase());
    if (!matchedKey) throw new Error(`目标不是可写文件：${input.path}`);
    fileContents[matchedKey] = input.content;
    return {
      ok: true,
      path: matchedKey,
      absolutePath: `C:\\work\\alpha\\${matchedKey.replace(/\//g, "\\")}`,
      relativePath: matchedKey,
      size: input.content.length,
    };
  },
  savePaste: async () => "paste-0123456789abcdef0123.txt",
  fileSearch: async (_projectId, query, limit = 12) => {
    const needle = query.trim().toLowerCase();
    const items = Object.values(treeByDir)
      .flat()
      .filter((entry) => !entry.isDir && (!needle || entry.path.toLowerCase().includes(needle)))
      .slice(0, limit);
    return { query, items };
  },
  gitStatus: async (projectId): Promise<GitStatus> => {
    if (projectId !== "p1") {
      return { isRepo: false, branch: "", files: [], clean: true };
    }
    return {
      isRepo: true,
      branch: fixtureBranch,
      upstream: `origin/${fixtureBranch}`,
      upstreamGone: false,
      ahead: fixtureAhead,
      behind: fixtureBehind,
      clean: fixtureGitFiles.length === 0,
      files: fixtureGitFiles.map((file) => ({ ...file })),
    };
  },
  gitStage: async (_projectId, paths): Promise<{ ok: boolean; status: GitStatus }> => {
    fixtureGitFiles = fixtureGitFiles.map((file) =>
      paths.includes(file.path) ? { ...file, index: file.status === "?" ? "A" : "M", worktree: " " } : file,
    );
    return { ok: true, status: await api.gitStatus("p1") };
  },
  gitUnstage: async (_projectId, paths): Promise<{ ok: boolean; status: GitStatus }> => {
    fixtureGitFiles = fixtureGitFiles.map((file) =>
      paths.includes(file.path) ? { ...file, index: " ", worktree: file.status === "U" || file.status === "?" ? "?" : "M" } : file,
    );
    return { ok: true, status: await api.gitStatus("p1") };
  },
  enhanceInput: async (text) => ({ text: `${text}（预览增强）` }),
  generateCommitMessage: async () => ({ text: "feat: update staged changes" }),
  predictNextInput: async () => ({ text: "继续检查剩余边界情况" }),
  gitCommit: async (_projectId, message): Promise<{ ok: boolean; summary: string; status: GitStatus }> => {
    const staged = fixtureGitFiles.filter((file) => file.index !== " " && file.index !== "?");
    fixtureGitFiles = fixtureGitFiles.filter((file) => !(file.index !== " " && file.index !== "?"));
    const seq = (fixtureCommits.length + 1).toString(16).padStart(7, "a");
    const hash = `${seq}000000000000000000000000000000000`;
    const prev = fixtureCommits[0];
    const nextCommit: GitCommitSummary = {
      hash,
      shortHash: seq,
      authorName: "PiDeck Maintainer",
      authorEmail: "dev@pideck.local",
      committedAt: Date.now(),
      refs: [`HEAD -> ${fixtureBranch}`],
      parents: prev ? [prev.hash] : [],
      subject: message.trim(),
      body: "",
      filesChanged: staged.length,
      insertions: staged.length * 8,
      deletions: staged.length * 2,
    };
    fixtureCommitFiles[hash] = staged.map((f) => ({
      path: f.path,
      status: f.index === "A" ? "A" : "M",
      insertions: 8,
      deletions: 2,
      binary: false,
    }));
    fixtureCommits = [
      nextCommit,
      ...fixtureCommits.map((c) => ({ ...c, refs: c.refs.filter((r) => !r.startsWith("HEAD ->")) })),
    ];
    return { ok: true, summary: `[nsh fixture] ${message}`, status: await api.gitStatus("p1") };
  },
  gitBranches: async (projectId): Promise<GitBranches> => {
    if (projectId !== "p1") return { isRepo: false, current: "", branches: [] };
    return { isRepo: true, current: fixtureBranch, branches: [...fixtureBranches] };
  },
  gitCheckout: async (_projectId, branch): Promise<{ ok: boolean; branch: string; status: GitStatus }> => {
    if (!fixtureBranches.includes(branch)) throw new Error(`分支不存在：${branch}`);
    fixtureBranch = branch;
    return { ok: true, branch, status: await api.gitStatus("p1") };
  },
  gitCreateBranch: async (_projectId, branch): Promise<{ ok: boolean; branch: string; status: GitStatus }> => {
    const name = branch.trim();
    if (!name) throw new Error("分支名不能为空");
    if (name.startsWith("-") || /\s/.test(name)) throw new Error(`分支名不合法：${name}`);
    if (fixtureBranches.includes(name)) throw new Error(`分支已存在：${name}`);
    fixtureBranches = [...fixtureBranches, name];
    fixtureBranch = name;
    fixtureAhead = 0;
    fixtureBehind = 0;
    return { ok: true, branch: name, status: await api.gitStatus("p1") };
  },
  gitPush: async (_projectId): Promise<{ ok: boolean; published: boolean; upstream: string; output: string; status: GitStatus }> => {
    fixtureAhead = 0;
    return {
      ok: true,
      published: false,
      upstream: `origin/${fixtureBranch}`,
      output: "fixture push",
      status: await api.gitStatus("p1"),
    };
  },
  gitPull: async (_projectId): Promise<{ ok: boolean; upstream: string; output: string; status: GitStatus }> => {
    fixtureBehind = 0;
    return {
      ok: true,
      upstream: `origin/${fixtureBranch}`,
      output: "fixture pull",
      status: await api.gitStatus("p1"),
    };
  },
  gitDiscardAll: async (_projectId): Promise<{ ok: boolean; status: GitStatus }> => {
    if (fixtureGitFiles.length === 0) throw new Error("没有可丢弃的工作区改动");
    fixtureGitFiles = [];
    return { ok: true, status: await api.gitStatus("p1") };
  },
  gitDiscard: async (_projectId, paths): Promise<{ ok: boolean; status: GitStatus }> => {
    fixtureGitFiles = fixtureGitFiles.filter(
      (file) => !paths.includes(file.path) || (file.index !== " " && file.index !== "?" && file.worktree === " "),
    );
    return { ok: true, status: await api.gitStatus("p1") };
  },
  gitDiff: async (_projectId, path = ""): Promise<GitDiff> => {
    if (path === "README.md") {
      return {
        diff: "diff --git a/README.md b/README.md\nnew file mode 100644\n@@ -0,0 +1,2 @@\n+# Alpha\n+PiDeck fixture",
        truncated: false,
      };
    }
    return {
      diff: "diff --git a/ui/AppShell.tsx b/ui/AppShell.tsx\nindex 1111111..2222222 100644\n@@ -1,3 +1,4 @@\n export function AppShell() {\n-  return <Old />;\n+  return <Workbench />;\n }\n",
      truncated: false,
    };
  },
  gitLog: async (projectId, limit = 30, skip = 0): Promise<GitLogResponse> => {
    if (projectId !== "p1") {
      return { isRepo: false, commits: [], hasMore: false };
    }
    const slice = fixtureCommits.slice(skip, skip + limit).map((c) => ({ ...c, refs: [...c.refs], parents: [...c.parents] }));
    return {
      isRepo: true,
      commits: slice,
      hasMore: skip + limit < fixtureCommits.length,
    };
  },
  gitCommitDetail: async (projectId, hash): Promise<GitCommitDetail> => {
    if (projectId !== "p1") throw new Error("当前目录不是 Git 仓库");
    const found = fixtureCommits.find((c) => c.hash === hash || c.shortHash === hash);
    if (!found) throw new Error(`找不到提交：${hash}`);
    const files = (fixtureCommitFiles[found.hash] ?? []).map((f) => ({ ...f }));
    return {
      commit: { ...found, refs: [...found.refs], parents: [...found.parents] },
      files,
    };
  },
  gitCommitDiff: async (_projectId, hash, path = ""): Promise<GitDiff> => {
    const target = path || "ui/Timeline.tsx";
    return {
      diff: `diff --git a/${target} b/${target}\ncommit ${hash}\n@@ -12,4 +12,6 @@\n export function tickScale(distance: number) {\n-  return 1;\n+  return 1 + Math.exp(-(distance * distance) / 2);\n }\n`,
      truncated: false,
    };
  },
  piStatus: async () => evaluateFixturePi(),
  piDetect: async (input) => {
    // 留出在候选扫描期间操作设置、校验草稿的窗口。
    if (input?.scanCandidates) await new Promise((resolve) => setTimeout(resolve, 1500));
    return evaluateFixturePi(input);
  },
  chatOpen: async (projectId, sessionFile): Promise<ChatOpenResponse> => {
    fixtureComputer = { enabled: false };
    if (
      fixtureBackgroundRuntime &&
      sessionFile &&
      fixtureBackgroundRuntime.sessionFile &&
      normalizeFixturePath(fixtureBackgroundRuntime.sessionFile) === normalizeFixturePath(sessionFile)
    ) {
      const bg = fixtureBackgroundRuntime;
      engineId = Math.max(engineId, bg.runtimeId);
      fixtureActiveRuntimeId = bg.runtimeId;
      fixtureActiveProjectId = projectId;
      fixtureBackgroundPollTicks = 0;
      fixtureBackgroundSettled = false;
      chatEvents = [];
      liveState = {
        ...liveState,
        status: "streaming",
        streaming: true,
        error: null,
        sessionFile: bg.sessionFile ?? null,
        sessionId: bg.sessionId ?? null,
        model: bg.model ?? models[0],
        retry: null,
        updatedAt: Date.now(),
      };
      fixtureBackgroundRuntime = { ...bg, status: "streaming", streaming: true, active: true };
      return {
        reused: true,
        runtimeId: bg.runtimeId,
        engineId: bg.runtimeId,
        staleHistory: false,
        cursor: 0,
        events: [],
        liveMessages: [
          { kind: "user", id: "live-u-bg", text: "继续同步 Beta 规划", timestamp: Date.now() },
          {
            kind: "assistant",
            id: "live-a-bg",
            streaming: true,
            timestamp: Date.now(),
            blocks: [
              { type: "thinking", text: "正在核对发布清单。" },
              { type: "tool", id: "bg-t1", name: "read", summary: "README.md", done: true, isError: false, result: "# Beta" },
              { type: "text", text: "后台实时片段：" },
            ],
          },
        ],
        state: snapshot(),
        models,
        commands,
      };
    }
    engineId += 1;
    fixtureActiveRuntimeId = engineId;
    fixtureActiveProjectId = projectId;
    chatEvents = [];
    const file = sessionFile ?? `C:\\fixture\\sessions\\live-${engineId}.jsonl`;
    liveState = {
      ...liveState,
      status: "ready",
      streaming: false,
      error: null,
      sessionFile: file,
      sessionId: sessionFile ? `live-${sessionFile}` : `live-new-${engineId}`,
      planning: false,
      dialog: null,
      todos: sessionFile ? historyByFile[sessionFile]?.todos : undefined,
      retry: null,
      updatedAt: Date.now(),
    };
    return {
      reused: false,
      runtimeId: engineId,
      engineId,
      staleHistory: false,
      cursor: 0,
      events: [],
      state: snapshot(),
      models,
      commands,
    };
  },
  chatRuntimes: async (): Promise<ChatRuntimesResponse> => fixtureRuntimesResponse(),
  computerDriver: async (action) => {
    const linux = fixtureComputerPlatform === "linux";
    if (action === "install") {
      if (linux) throw new Error("AT-SPI 无需安装驱动");
      fixtureDriverInstalled = true;
    }
    const version = linux ? "linux-atspi-v1" : fixtureComputerPlatform === "macos" ? "driver-v9" : "driver-windows-v3";
    const reason = action === "test" ? fixtureDriverFailures.shift() : undefined;
    if (reason) return { version, state: reason === "recording" ? "ready" : "startFailed", reason };
    return { version, state: !fixtureDriverInstalled ? "missing" : action === "test" ? "ready" : "installed" };
  },
  computerApps: async () => ["msedge.exe", "notepad.exe", "very-long-application-name-for-testing-narrow-window-layout-".repeat(2) + ".exe", "多窗口应用.exe"],
  computerSettings: async ({ enabled, policy }) => {
    if (fixtureComputerPlatform && policy?.autoRead) throw new Error("仅支持逐次批准");
    if (enabled === false || (policy && JSON.stringify(policy) !== JSON.stringify(fixtureComputerPolicy))) {
      if (fixtureComputer.pending || fixtureComputer.running || fixtureComputer.grant || fixtureComputer.recent?.length) {
        liveState = { ...liveState, streaming: false, status: "ready" };
        chatEvents.push({ kind: "settled", aborted: false });
      }
      fixtureComputer = { enabled: false };
    }
    if (enabled !== undefined) fixtureComputerEnabled = enabled;
    if (policy) fixtureComputerPolicy = policy;
    return { platform: fixtureComputerPlatform, supported: true, enabled: fixtureComputerEnabled,
      hotkey: !fixtureComputerPlatform && fixtureComputerEnabled, saveFailed: false,
      policy: fixtureComputerPolicy, policyError: false };

  },
  chatComputer: async (runtimeId, command) => {
    if (runtimeId !== fixtureActiveRuntimeId || fixtureActiveProjectId !== "p1") throw new Error("当前会话不支持电脑操作");
    if (command.action === "preview") {
      if (command.id !== fixtureComputer.previewId) throw new Error("截图已过期");
      return { ok: true, image: FIXTURE_PNG_DATA_URL };
    }
    if (command.action === "pause" || command.action === "resume") {
      const paused = command.action === "pause";
      if (fixtureComputer.pauseId !== command.id || !!fixtureComputer.paused === paused) throw new Error("操作已过期");
      const { operation, operationTarget, point } = fixtureComputer;
      fixtureComputer = { ...fixtureComputer, pauseId: command.id + 1, paused,
        finishing: paused && fixtureComputer.running, running: false };
      if (!paused && operation && point) {
        fixtureComputer = { ...fixtureComputer, operation: null, operationTarget: null, point: null, progress: null,
          recent: [{ id: "click", title: operation, target: operationTarget, point, outcome: "已发出" }] };
      }
      return { ok: true };
    }
    if (command.action === "revokeSession") {
      fixtureComputer = { ...fixtureComputer, sessionAuto: false };
      return { ok: true };
    }
    if (command.action === "revokeScroll") fixtureComputer = { ...fixtureComputer, scroll: null, running: false, progress: null };
    else if (command.action === "revoke") fixtureComputer = { ...fixtureComputer, grant: null, grantedWindows: [], browseRemaining: null };
    else {
      const tree = command.action === "allowTree" || command.action === "allowBrowse";
      if (command.action === "allow" || command.action === "deny" || command.action === "allowScroll" || command.action === "allowSession" || command.action === "allowAlways" || tree) {
        if (fixtureComputer.paused && command.action !== "deny") throw new Error("电脑操作已暂停");
        if (command.id !== fixtureComputer.pending?.id) throw new Error("审批已过期");
        if (command.action === "allowAlways") {
          const app = fixtureComputer.pending.appBundle;
          if (!app) throw new Error("此操作没有指定应用，请使用当前会话不再授权");
          fixtureComputerPolicy = { ...fixtureComputerPolicy, rules: { ...fixtureComputerPolicy.rules, [app]: "allow" } };
        }
        if (command.action === "allowSession" || command.action === "allowAlways") {
          const { target, title } = fixtureComputer.pending;
          fixtureComputer = { enabled: true, hotkey: true, pauseId: fixtureComputer.pauseId,
            sessionAuto: command.action === "allowSession" || !!fixtureComputer.sessionAuto,
            recent: [{ id: command.id, title, target, outcome: "已完成" }] };
          liveState = { ...liveState, streaming: false, status: "ready" };
          chatEvents.push({ kind: "settled", aborted: false });
          return { ok: true };
        }
        if (command.action === "allowScroll") {
          if (!fixtureComputer.pending.canAllowScroll) throw new Error("不允许重复滚动");
          const target = "记事本 · 发布清单.txt";
          fixtureComputer = { enabled: true, hotkey: true, pauseId: fixtureComputer.pauseId, running: true, operation: "向下滚动", operationTarget: target,
            progress: "正在等待应用响应", scroll: { target, window: 7, remaining: command.flexible ? 4 : 1, step: command.flexible ? "上下小步滚动" : "向下滚动 96 逻辑点" },
            recent: [{ id: command.id, title: "向下滚动", target, outcome: "已发出" }] };
          return { ok: true };
        }
        if (tree) {
          if (!fixtureComputer.pending.canAllowTree) throw new Error("只能授权读取");
          const target = "记事本 · 发布清单.txt";
          const extras = fixtureComputer.pending.otherWindows?.filter(w => command.extraWindows?.includes(w.window)) ?? [];
          fixtureComputer = { enabled: true, hotkey: true, pauseId: fixtureComputer.pauseId, grant: target,
            browseRemaining: command.action === "allowBrowse" ? 3 : null,
            grantedWindows: [{ window: 7, title: "发布清单.txt" }, ...extras], recent: [
            { id: "auto", title: "读取控件和文本", target, outcome: "自动读取" },
            { id: command.id, title: "读取控件和文本", target, outcome: "已完成" },
            { id: "apps", title: "读取应用列表和窗口标题", outcome: "已完成" },
          ] };
          return { ok: true };
        }
        if (command.action === "allow") {
          const { target, title } = fixtureComputer.pending;
          let recent: ComputerState["recent"];
          if (title === "在记事本中输入文本") {
            recent = fixtureComputerPolicy.autoRead && !fixtureComputerPolicy.rules["notepad.exe"] ? [
              { id: "verify", title: "读取控件和文本", target, outcome: "自动读取" },
              { id: command.id, title, target, outcome: "读回不同", hint: "文字与输入不符，请核对，不要重复输入。" },
            ] : [{ id: command.id, title, target, outcome: "待核对", hint: "暂时无法确认输入内容，请先核对，不要重复输入。" }];
          }
          fixtureComputer = { enabled: true, hotkey: true, recent, pauseId: fixtureComputer.pauseId, running: true,
            ...(fixtureComputer.point ? { point: fixtureComputer.point, operation: fixtureComputer.pending.title,
              operationTarget: fixtureComputer.pending.target, progress: "正在等待应用响应" } : { previewId: `window-${command.id}` }) };
          return { ok: true };
        }
      }
      if (fixtureComputer.pending || fixtureComputer.running || fixtureComputer.recent?.length) {
        liveState = { ...liveState, streaming: false, status: "ready" };
        chatEvents.push({ kind: "settled", aborted: false });
      }
      fixtureComputer = command.action === "deny" && fixtureComputer.pending
        ? { enabled: true, hotkey: true, recent: [{ id: command.id, title: fixtureComputer.pending.title, outcome: "已拒绝" }] }
        : { enabled: false };
    }
    return { ok: true };
  },
  chatPoll: async (since, runtimeId): Promise<ChatPollResponse> => {
    if (
      fixtureBackgroundRuntime &&
      fixtureActiveRuntimeId === fixtureBackgroundRuntime.runtimeId &&
      !fixtureBackgroundSettled
    ) {
      fixtureBackgroundPollTicks += 1;
      let events: ChatEvent[] = [];
      if (fixtureBackgroundPollTicks === 2) {
        events = [{ kind: "text_delta", delta: "已增量同步。" }];
      } else if (fixtureBackgroundPollTicks >= 6) {
        fixtureBackgroundSettled = true;
        events = [
          {
            kind: "assistant_end",
            id: "live-a-bg",
            blocks: [
              { type: "thinking", text: "正在核对发布清单。" },
              { type: "tool", id: "bg-t1", name: "read", summary: "README.md", done: true, isError: false, result: "# Beta" },
              { type: "text", text: "后台实时片段：已增量同步。" },
            ],
            stopReason: "stop",
          },
          { kind: "settled", aborted: false },
        ];
        const updatedAt = Date.now();
        liveState = { ...liveState, status: "ready", streaming: false, updatedAt };
        fixtureBackgroundRuntime = { ...fixtureBackgroundRuntime, status: "ready", streaming: false, updatedAt };
      }
      return {
        cursor: fixtureBackgroundPollTicks,
        events,
        skipped: false,
        state: snapshot(),
        models,
        commands,
      };
    }
    const events = chatEvents.slice(since);
    return {
      computer: runtimeId === fixtureActiveRuntimeId && fixtureActiveProjectId === "p1"
        ? { ...fixtureComputer, overlay: fixtureComputer.enabled } : undefined,
      cursor: chatEvents.length,
      events,
      skipped: false,
      state: snapshot(),
      models,
      commands,
    };
  },
  chatSend: async (message, images, runtimeId, backend, streamingBehavior) => {
    if (streamingBehavior === "steer") {
      if (backend !== "pi" || runtimeId !== fixtureActiveRuntimeId || !liveState.streaming) throw new Error("当前无法插入消息");
      chatEvents.push({ kind: "user_message", id: `steer-${chatEvents.length}`, text: message, imageCount: images?.length });
      return { ok: true, disposition: "queued" };
    }
    if (message === "/plan" || message === "/plan on" || message === "/plan off") {
      liveState = { ...liveState, planning: message !== "/plan off" };
      return { ok: true, disposition: "handled" };
    }
    // 预览不依赖宿主平台，重复检测依次展示各项诊断，最后返回可用。
    if (message === "预览电脑操作 macos" || message === "预览电脑操作 linux") {
      fixtureComputerPlatform = message === "预览电脑操作 macos" ? "macos" : "linux";
      fixtureComputerEnabled = false;
      fixtureComputerPolicy = { autoRead: false, rules: {} };
      fixtureDriverInstalled = fixtureComputerPlatform === "linux";
      fixtureDriverFailures = fixtureDriverInstalled ? ["dependencies", "session", "locked"] : ["osVersion", "accessibility", "recording"];
    }
    const sessionAuto = !!fixtureComputer.sessionAuto;
    fixtureComputer = { enabled: fixtureComputerEnabled && backend !== "acp", hotkey: !fixtureComputerPlatform && fixtureComputerEnabled, sessionAuto };
    const rule = fixtureComputerPolicy.rules["notepad.exe"];
    if (!fixtureComputerPlatform && fixtureComputer.enabled && rule !== "block" && ["在记事本中填写发布清单", "检查记事本窗口", "向下滚动记事本", "点击记事本窗口", "前台点击记事本", "点击过期截图", "检查记事本弹窗", "滚动已最小化的记事本", "等待记事本加载"].includes(message)) {
      const id = `computer-${chatEvents.length}`;
      const read = message === "检查记事本窗口";
      const target = "记事本 · 发布清单.txt";
      if ((!rule && sessionAuto) || rule === "allow") {
        fixtureComputer.recent = [{ id, title: read ? "读取控件和文本" : message.includes("点击") ? "点击坐标" : message.includes("滚动") ? "向下滚动" : "在记事本中输入文本", target, outcome: "已完成" }];
        fixtureComputer.pauseId = chatEvents.length + 1;
        liveState = { ...liveState, status: "ready", streaming: false };
        chatEvents.push({ kind: "user_message", id, text: message }, { kind: "settled", aborted: false });
        return { ok: true };
      }
      const autoRead = !rule && fixtureComputerPolicy.autoRead;
      if (autoRead && (message === "检查记事本弹窗" || message === "滚动已最小化的记事本")) {
        fixtureComputer.recent = [{ id, title: "向下滚动", target, outcome: "失败",
          hint: message === "检查记事本弹窗" ? "应用出现新窗口，未执行操作。请重新列出窗口并确认目标。"
            : "窗口已最小化或不在屏幕上，未执行操作。请手动恢复窗口后重新列出并确认目标。" }];
      } else if (autoRead && message === "等待记事本加载") {
        fixtureComputer = { ...fixtureComputer, running: true, operation: "读取控件和文本",
          operationTarget: target, progress: "正在等待应用加载控件" };
      } else if (autoRead && (read || message === "向下滚动记事本")) {
        fixtureComputer.recent = [{ id, title: read ? "读取控件和文本" : "向下滚动", target,
          outcome: read ? "自动读取" : "自动滚动" }];
      } else if (message === "点击记事本窗口" || message === "前台点击记事本" || message === "点击过期截图") {
        const disturb = message === "前台点击记事本";
        fixtureComputer.previewId = "window-" + id;
        fixtureComputer.point = { x: 128, y: 64 };
        fixtureComputer.pending = { id, title: "点击坐标", level: "逐次确认", disturb, background: !disturb, appBundle: "notepad.exe",
          clickPreview: { id: message === "点击过期截图" ? "expired" : fixtureComputer.previewId, u: 128 / 256, v: 64 / 256 },
          detail: "窗口 #7 · PID 1234\n记事本 · 发布清单.txt\n相对窗口左上角：横坐标 128，纵坐标 64" };
      } else fixtureComputer.pending = read ? {
        id, title: "读取控件和文本", level: "只读", detail: "窗口 #7 · PID 1234\n记事本 · 发布清单.txt", disturb: false, canAllowTree: !rule, appBundle: "notepad.exe",
        otherWindows: [{ window: 8, title: "更新日志.txt" }, { window: 9, title: "内部备忘录.txt" }],
      } : message === "向下滚动记事本" ? {
        id, title: "向下滚动", level: "滚动", disturb: false, background: true, canAllowScroll: !rule, appBundle: "notepad.exe",
        detail: "窗口 #7 · PID 1234\n记事本 · 发布清单.txt\n向下滚动 96 逻辑点",
      } : { id, title: "在记事本中输入文本", level: "逐次确认", disturb: true, appBundle: "notepad.exe",
        detail: "窗口：发布清单.txt · 记事本\n切换到该窗口，在光标处输入以下内容：\n\n发布前检查\n1. 核对版本号和变更记录\n2. 验证全新安装和旧版本升级\n3. 检查深色主题与窄窗口布局\n4. 确认回滚步骤并归档测试报告" };
      fixtureComputer.pauseId = chatEvents.length + 1;
      if (fixtureComputer.pending) fixtureComputer.pending.target = target;
      liveState = { ...liveState, status: "streaming", streaming: true };
      chatEvents.push({ kind: "user_message", id, text: message });
      return { ok: true };
    }
    if (message === "预览提问" || message === "预览计划") {
      const id = "question-" + chatEvents.length;
      const plan = message === "预览计划";
      liveState = { ...liveState, planning: plan || liveState.planning, status: "streaming", streaming: true,
        dialog: plan ? { id, kind: "plan", title: "整理工作台的会话入口", steps: ["核对现有导航入口", "合并重复操作并保留快捷键", "复验宽窄窗口与深色主题"] }
          : { id, kind: "ask", questions: [
            { question: "优先调整哪个区域？", options: ["侧边栏", "会话区", "输入框"], multiple: false },
            { question: "需要保留哪些操作？", options: ["快捷键", "右键菜单"], multiple: true },
          ] },
      };
      chatEvents.push({ kind: "user_message", id, text: message });
      return { ok: true };
    }
    if (message === "/todo clear") {
      liveState = { ...liveState, todos: [] };
      chatEvents.push({ kind: "notice", text: "已清空当前待办计划。" });
      return { ok: true, disposition: "handled" };
    }
    if (message.includes("需要审批")) {
      chatEvents = [
        { kind: "user_message", id: "u-live", text: message },
        { kind: "assistant_start", id: "a-live" },
        { kind: "toolcall_start", id: "t-perm", name: "write_file" },
        {
          kind: "permission_request",
          id: "perm-fixture-1",
          title: "写入 README.md",
          toolCall: { toolCallId: "t-perm", title: "写入 README.md", kind: "edit" },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "always", name: "Always", kind: "allow_always" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      ];
      return { ok: true };
    }
    const reply = message.includes("测试链接操作")
      ? "[项目入口](src/main.ts:12) 和 [官方网站](https://example.com/a?q=1)\n\n[查看标志](logo.png)"
      : message.includes("文件链接与图片")
      ? `请检查 \`src/main.ts:12\` 与 [README.md](file:///C:/work/alpha/README.md#L3)。\n\n![架构图](assets/arch.png)\n\n![截图](${FIXTURE_PNG_DATA_URL})`
      : `已收到：${message}。\n\n- 工具读取完成\n- 步骤已记录`;
    const renamedTitle = message.includes("自动改名") ? "自动总结后的标题" : null;
    if ((message.includes("落盘标题") || renamedTitle) && liveState.sessionId && liveState.sessionFile) {
      const pid = fixtureActiveProjectId;
      const list = sessionsByProject[pid] ?? (sessionsByProject[pid] = []);
      const existing = list.find((item) => item.id === liveState.sessionId);
      if (existing) {
        existing.title = renamedTitle ?? message;
        existing.updatedAt = Date.now();
      } else {
        list.unshift({
          id: liveState.sessionId,
          projectId: pid,
          title: renamedTitle ?? message,
          source: "pi",
          status: "active",
          updatedAt: Date.now(),
          model: liveState.model?.id ?? models[0].id,
          provider: liveState.model?.provider ?? models[0].provider,
          filePath: liveState.sessionFile,
          backend: "pi",
          archivePath: "",
        });
      }
    }
    if (liveState.sessionFile && liveState.sessionId?.startsWith("live-new-")) {
      historyByFile[liveState.sessionFile] = {
        sessionId: liveState.sessionId, cwd: "", total: 2, start: 0, hasMore: false,
        items: [
          { id: "first", kind: "user", text: message, timestamp: Date.now() },
          { id: "reply", kind: "assistant", blocks: [{ type: "text", text: reply }], timestamp: Date.now() },
        ],
      };
    }
    const turnId = chatEvents.length + 1;
    if (message === "预览 ACP 工具") {
      const todos = [
        { id: "7", content: "检查入口", status: "completed" },
        { id: "8", content: "复验构建", status: "in_progress" },
      ];
      const tools = [
        { id: "plan", name: "TodoWrite", args: { todos: todos.slice(0, 1) } },
        { id: "task", name: "TaskCreate", args: { subject: "复验构建", todos } },
        { id: "agent", name: "Agent", args: { subagent_type: "Explore", description: "定位应用入口", run_in_background: false } },
        { id: "edit", name: "Edit", args: { file_path: "src/main.ts", old_string: "start()", new_string: "start(config)" } },
        { id: "skip", name: "Write", args: { file_path: "cancelled.ts", content: "unused" } },
      ];
      chatEvents.push({ kind: "user_message", id: `u-live-${turnId}`, text: message }, { kind: "assistant_start", id: `a-live-${turnId}` });
      for (const { id, name, args } of tools) {
        if (id === "edit") chatEvents.push({ kind: "toolcall", id, name, args: {} });
        chatEvents.push({ kind: "toolcall", id, name, args },
          { kind: "tool_end", toolCallId: id, toolName: name, isError: id === "skip", preview: id === "skip" ? "已取消" : "完成" });
      }
      chatEvents.push({ kind: "assistant_end", id: `a-live-${turnId}`, stopReason: "end_turn", blocks: [] }, { kind: "settled", aborted: false });
      return { ok: true };
    }
    chatEvents = [
      ...chatEvents,
      { kind: "user_message", id: `u-live-${turnId}`, text: message },
      { kind: "assistant_start", id: `a-live-${turnId}` },
      { kind: "thinking_delta", delta: "先检查文件，再给出结论。" },
      { kind: "text_delta", delta: "已收到：" },
      { kind: "text_delta", delta: `${message}。` },
      {
        kind: "tool_start",
        toolCallId: `tl-${turnId}`,
        toolName: "read",
        args: { path: "README.md" },
        summary: "README.md",
      },
      {
        kind: "tool_end",
        toolCallId: `tl-${turnId}`,
        toolName: "read",
        isError: false,
        durationMs: 18,
        preview: "# Alpha\n\nPiDeck NSH 重构夹具项目。",
      },
      { kind: "text_delta", delta: "\n\n- 工具读取完成\n- 步骤已记录" },
      {
        kind: "assistant_end",
        id: `a-live-${turnId}`,
        blocks: [
          { type: "thinking", text: "先检查文件，再给出结论。" },
          { type: "text", text: reply },
          { type: "tool", id: `tl-${turnId}`, name: "read", args: { path: "README.md" }, summary: "README.md", done: true, isError: false, durationMs: 18, result: "# Alpha\n\nPiDeck NSH 重构夹具项目。" },
        ],
        stopReason: "stop",
      },
      ...(renamedTitle ? [{ kind: "session_renamed", name: renamedTitle } as ChatEvent] : []),
      { kind: "settled", aborted: false },
    ];
    // 可选夹具：模拟另一项目的会话仍在后台生成，用于验证活动面板与定向关闭。
    if (message.includes("后台任务") && fixtureActiveRuntimeId !== fixtureBackgroundRuntime?.runtimeId) {
      fixtureBackgroundRuntime = {
        runtimeId: 9100,
        backend: "pi",
        projectId: "p2",
        cwd: "C:\\work\\beta",
        alive: true,
        active: false,
        status: "streaming",
        streaming: true,
        error: null,
        sessionFile: "C:\\sessions\\s4.jsonl",
        sessionId: "s4",
        model: models[1],
        thinkingLevel: "high",
        updatedAt: Date.now(),
        cursor: 0,
        bufferSize: 0,
      };
    }
    return { ok: true };
  },
  chatAbort: async (runtimeId, acpEngineId) => {
    if (acpEngineId !== undefined && acpEngineId !== engineId) throw new Error("原 ACP 会话已关闭，请重新打开");
    if (
      runtimeId !== undefined &&
      fixtureBackgroundRuntime &&
      runtimeId === fixtureBackgroundRuntime.runtimeId
    ) {
      if (fixtureActiveRuntimeId === runtimeId && !fixtureBackgroundSettled) {
        fixtureBackgroundSettled = true;
        const updatedAt = Date.now();
        fixtureBackgroundRuntime = { ...fixtureBackgroundRuntime, status: "ready", streaming: false, updatedAt };
        liveState = { ...liveState, status: "ready", streaming: false, updatedAt };
        chatEvents = [{ kind: "settled", aborted: true }];
      } else {
        fixtureBackgroundRuntime = { ...fixtureBackgroundRuntime, status: "ready", streaming: false, updatedAt: Date.now() };
      }
      return { ok: true };
    }
    chatEvents = [
      ...chatEvents,
      { kind: "permission_resolved", id: "perm-fixture-1", optionId: "reject" },
      { kind: "settled", aborted: true },
    ];
    liveState = { ...liveState, status: "ready", streaming: false, updatedAt: Date.now() };
    return { ok: true };
  },
  chatAnswer: async (_runtime, id, answer) => {
    const dialog = liveState.dialog;
    if (!dialog || dialog.id !== id) throw new Error("提问已过期");
    if (dialog.kind === "plan" && answer === true) {
      liveState.planning = false;
      liveState.todos = dialog.steps.map((text, i) => ({ id: String(i + 1), text, status: "pending" }));
    }
    liveState = { ...liveState, dialog: null, streaming: false, status: "ready" };
    chatEvents.push({ kind: "notice", text: answer === null ? "已取消确认" : answer === true ? "计划已确认" : answer.flat().join("、") },
      { kind: "settled", aborted: false });
    return { ok: true };
  },
  chatPermission: async (id, optionId) => {
    if (id === "perm-fixture-1") {
      chatEvents = [
        ...chatEvents,
        { kind: "permission_resolved", id, optionId },
        { kind: "text_delta", delta: optionId === "reject" ? "审批被拒绝，操作已取消。" : "审批通过，已完成。" },
        {
          kind: "assistant_end",
          id: "a-live",
          blocks: [{ type: "text", text: optionId === "reject" ? "审批被拒绝，操作已取消。" : "审批通过，已完成。" }],
          stopReason: "stop",
        },
        { kind: "settled", aborted: false },
      ];
    }
    return { ok: true };
  },
  chatSetModel: async (provider, modelId) => {
    const found = models.find((m) => m.provider === provider && m.id === modelId);
    if (found) liveState = { ...liveState, model: found };
    return { ok: true, state: snapshot() };
  },
  chatSetThinking: async (level) => {
    liveState = { ...liveState, thinkingLevel: level };
    return { ok: true, state: snapshot() };
  },
  chatCompact: async (customInstructions) => {
    const text = customInstructions?.trim() ? `上下文已压缩（重点：${customInstructions.trim()}）` : "上下文已压缩";
    chatEvents = [...chatEvents, { kind: "notice", tone: "info", text }];
    return { ok: true, compaction: { summary: text } };
  },
  chatSync: async () => ({ state: snapshot() }),
  chatClose: async (target?: ChatCloseTarget) => {
    const rid = target?.runtimeId;
    if (target?.allIdle) {
      const closed: number[] = [];
      if (fixtureBackgroundRuntime && !fixtureBackgroundRuntime.streaming) {
        if (!target.keepActive || fixtureActiveRuntimeId !== fixtureBackgroundRuntime.runtimeId) {
          closed.push(fixtureBackgroundRuntime.runtimeId);
          if (fixtureActiveRuntimeId === fixtureBackgroundRuntime.runtimeId) {
            fixtureActiveRuntimeId = null;
            liveState = { ...liveState, status: "idle", streaming: false, error: null, sessionFile: null, sessionId: null };
            chatEvents = [];
          }
          fixtureBackgroundRuntime = null;
        }
      }
      if (fixtureActiveRuntimeId !== null && !liveState.streaming && !target.keepActive) {
        closed.push(fixtureActiveRuntimeId);
        fixtureActiveRuntimeId = null;
        chatEvents = [];
        liveState = { ...liveState, status: "idle", streaming: false, error: null, sessionFile: null, sessionId: null };
      }
      return { ok: true, closed };
    }
    if (fixtureBackgroundRuntime) {
      const bg = fixtureBackgroundRuntime;
      const matchesBackground =
        rid === bg.runtimeId ||
        (!!target?.sessionFile && !!bg.sessionFile && normalizeFixturePath(target.sessionFile) === normalizeFixturePath(bg.sessionFile)) ||
        (!!target?.sessionId && target.sessionId === bg.sessionId);
      if (matchesBackground) {
        if (target?.onlyIfIdle && bg.streaming) return { ok: true, closed: [] };
        fixtureBackgroundRuntime = null;
        if (fixtureActiveRuntimeId === bg.runtimeId) {
          fixtureActiveRuntimeId = null;
          liveState = { ...liveState, status: "idle", streaming: false, error: null, sessionFile: null, sessionId: null };
          chatEvents = [];
        }
        return { ok: true, closed: [bg.runtimeId] };
      }
    }
    if (rid !== undefined && rid !== fixtureActiveRuntimeId) return { ok: true, closed: [] };
    if (target?.onlyIfIdle && liveState.streaming) return { ok: true, closed: [] };
    fixtureActiveRuntimeId = null;
    chatEvents = [];
    liveState = { ...liveState, status: "idle", streaming: false, error: null, sessionFile: null, sessionId: null };
    return { ok: true, closed: rid !== undefined ? [rid] : [] };
  },
  detectEditors: async () => ({ editors: fixtureEditors }),
  openInEditor: async (input) => {
    if (input.editorId === "file-manager") {
      return { ok: true, editorId: input.editorId, editorName: "文件管理器", path: input.path };
    }
    const editor =
      fixtureEditors.find((item) => item.id === input.editorId) ??
      fixtureEditors.find((item) => item.id === fixturePrefs.defaultEditorId) ??
      fixtureEditors[0];
    return {
      ok: true,
      editorId: editor.id,
      editorName: editor.name,
      path: input.path,
    };
  },
  openAppDir: async (kind) => {
    const map = {
      data: "C:\\fixture\\nsh-state",
      install: "C:\\Program Files\\PiDeck NSH",
      legacyData: "C:\\fixture\\legacy",
      piAgent: "C:\\Users\\fixture\\.pi\\agent",
    };
    return { ok: true, kind, path: map[kind] };
  },
  openImageData: async (input) => ({
    ok: true,
    path: `C:\\Temp\\${input.name || "pideck-image.png"}`,
  }),
  readLocalImage: async (input) => {
    const clean = input.path;
    const name = clean.split(/[\\/]/).pop() || "image.png";
    const resolvedPath =
      /^[A-Za-z]:[\\/]/.test(clean) || clean.startsWith("/")
        ? clean
        : `C:\\work\\alpha\\${clean.replace(/\//g, "\\")}`;
    return {
      dataUrl: FIXTURE_PNG_DATA_URL,
      mimeType: "image/png",
      path: resolvedPath,
      name,
      size: 157,
    };
  },
  sessionGoals: async () => ({
    goals: { ...fixtureGoals },
  }),
  setSessionGoal: async (sessionId, goal) => {
    fixtureGoals = { ...fixtureGoals, [sessionId]: goal };
    return { ok: true };
  },
  deleteSessionGoal: async (sessionId) => {
    const next = { ...fixtureGoals };
    delete next[sessionId];
    fixtureGoals = next;
    return { ok: true };
  },
  piAuth: {
    list: async () => [
      { id: "anthropic", name: "Anthropic", apiKey: true, oauth: "Claude Pro/Max" },
      { id: "github-copilot", name: "GitHub Copilot", apiKey: false, oauth: "GitHub Copilot" },
      { id: "openai-codex", name: "OpenAI Codex", apiKey: false, oauth: "ChatGPT" },
      { id: "deepseek", name: "DeepSeek", apiKey: true },
      { id: "cerebras", name: "Cerebras", apiKey: true },
    ],
    start: async (provider, method) => {
      fixtureAuth = { provider, method, done: false };
      return { ticket: "preview" };
    },
    poll: async () => {
      if (!fixtureAuth || fixtureAuth.done) return { done: true };
      if (fixtureAuth.method === "api_key") return { done: false, prompt: { id: 1, type: "secret", message: "API Key" } };
      const url = "https://example.invalid/authorize";
      if (fixtureAuth.provider === "github-copilot") return { done: false, browser: { url, code: "TEST-ONLY" } };
      return { done: false, browser: { url }, prompt: { id: 1, type: "manual_code", message: "粘贴授权码或回调地址" } };
    },
    answer: async (_ticket, _id, value) => {
      if (!fixtureAuth || !value) throw new Error("登录信息不能为空");
      const { provider: id, method } = fixtureAuth;
      const existing = fixtureModelProviders.find(item => item.id === id);
      const provider: ModelConfigProvider = existing ?? { id, source: "auth", apiKey: "", apiKeyMode: "key", apiKeySource: "none",
        authType: "", baseUrl: "", api: "", headers: {}, models: [], discoveredModels: [] };
      provider.authType = method;
      provider.apiKeySource = method === "oauth" ? "oauth" : "auth";
      if (!existing) fixtureModelProviders.push(provider);
      fixtureAuth.done = true;
    },
    cancel: async () => { fixtureAuth = undefined; },
  },
  modelConfigGet: async () => fixtureModelConfig(),
  modelConfigSaveProvider: async (input) => {
    const id = input.id.trim();
    const originalId = input.originalId?.trim() || id;
    const prev = fixtureModelProviders.find((p) => p.id === originalId);
    const group = input.group === undefined ? prev?.group : input.group ?? undefined;
    if (group) {
      const name = group.name.trim();
      const familyId = group.parentId;
      const siblingNames = fixtureModelProviders
        .filter((p) => p.id !== id && (p.group?.parentId ?? p.id) === familyId)
        .map((p) => p.group?.name ?? "默认分组");
      if (!name || name.length > 64) throw new Error("分组名需为 1–64 个字符");
      if (siblingNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
        throw new Error("同一供应商下的分组名不能重复");
      }
    }
    const parent = fixtureModelProviders.find((p) => p.id === group?.parentId);
    const nextProv: ModelConfigProvider = {
      id, group,
      source: input.syncAuthOnly ? "auth" : input.apiKey && input.apiKeyMode !== "env" ? "both" : "models",
      baseUrl: group?.inheritBaseUrl && parent ? parent.baseUrl : input.baseUrl ?? "",
      api: group?.inheritApi && parent ? parent.api : input.api ?? "",
      apiKey: input.apiKey ?? "",
      apiKeyMode: input.apiKeyMode === "env" ? "env" : "key",
      apiKeySource: input.apiKey ? (input.apiKeyMode === "env" ? "models" : "auth") : "none",
      authType: input.apiKey && input.apiKeyMode !== "env" ? "api_key" : "",
      authHeader: input.authHeader ?? null,
      headers: { ...(group?.inheritHeaders && parent ? parent.headers : input.headers ?? {}) },
      models: (input.models ?? []).map((m: ModelConfigItem) => ({
        ...m,
        input: [...(m.input ?? ["text"])],
        cost: m.cost ? { ...m.cost } : null,
      })),
      discoveredModels: prev?.discoveredModels ?? [],
    };
    const filtered = fixtureModelProviders.filter((p) => p.id !== originalId && p.id !== id);
    for (const p of filtered) {
      if (p.group?.parentId !== id) continue;
      if (p.group.inheritBaseUrl) p.baseUrl = nextProv.baseUrl;
      if (p.group.inheritApi) p.api = nextProv.api;
      if (p.group.inheritHeaders) p.headers = { ...nextProv.headers };
    }
    fixtureModelProviders = [...filtered, nextProv].sort((a, b) => a.id.localeCompare(b.id));
    if (fixtureDefaultProvider === originalId) fixtureDefaultProvider = id;
    return { ok: true, providerId: id, config: fixtureModelConfig(), catalog: fixtureModelCatalog() };
  },
  modelConfigDeleteProvider: async (id) => {
    fixtureModelProviders = fixtureModelProviders.filter((p) => p.id !== id);
    if (fixtureDefaultProvider === id) {
      fixtureDefaultProvider = fixtureModelProviders[0]?.id ?? "";
      fixtureDefaultModel = fixtureModelProviders[0]?.models[0]?.id ?? "";
    }
    return { ok: true, providerId: id, config: fixtureModelConfig(), catalog: fixtureModelCatalog() };
  },
  modelConfigSetDefaults: async (input) => {
    if (input.defaultProvider !== undefined) fixtureDefaultProvider = input.defaultProvider;
    if (input.defaultModel !== undefined) fixtureDefaultModel = input.defaultModel;
    if (input.defaultThinkingLevel !== undefined) fixtureDefaultThinking = input.defaultThinkingLevel;
    return { ok: true, config: fixtureModelConfig(), catalog: fixtureModelCatalog() };
  },
  modelConfigTestModel: async (input) => ({
    success: true,
    latencyMs: 142,
    model: input.modelId,
    snippet: "ok",
    error: null,
  }),
};

const wb = createWorkbench(api);
wb.refresh();

function Preview() {
  return <AppShell wb={wb} />;
}

mount(Preview);
