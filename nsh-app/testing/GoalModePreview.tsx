import { effect, mount } from "nsh";
import {
  coreApi,
  type ChatEvent,
  type ChatPollResponse,
  type ChatState,
  type HistoryResponse,
  type ModelCatalogResponse,
  type ModelInfo,
  type PideckApi,
  type Project,
  type ProjectsResponse,
  type Session,
  type SettingsResponse,
} from "../ui/api";
import { AppShell } from "../ui/AppShell";
import { createSessionGoal, type SessionGoal } from "../ui/goalMode";
import { createWorkbench } from "../ui/workbench";

const now = Date.now();

const projects: Project[] = [
  {
    id: "alpha",
    name: "Alpha",
    kind: "local",
    path: "C:\\work\\alpha",
    environment: "local",
    exists: true,
    pinned: false,
    sortOrder: 0,
    lastOpenedAt: now,
    sessionCount: 3,
    activeSessionCount: 0,
  },
];

const sessions: Session[] = [
  {
    id: "s-goal-main",
    title: "重构目标模式并补齐测试",
    projectId: "alpha",
    source: "pi",
    backend: "pi",
    filePath: "C:\\fixture\\sessions\\s-goal-main.jsonl",
    archivePath: "",
    status: "ready",
    updatedAt: now - 30_000,
    model: "deepseek-v4",
    provider: "deepseek",
  },
  {
    id: "s-goal-done",
    title: "数据库索引优化",
    projectId: "alpha",
    source: "pi",
    backend: "pi",
    filePath: "C:\\fixture\\sessions\\s-goal-done.jsonl",
    archivePath: "",
    status: "ready",
    updatedAt: now - 300_000,
    model: "deepseek-v4",
    provider: "deepseek",
  },
  {
    id: "s-goal-blocked",
    title: "发布脚本与生产秘钥核对",
    projectId: "alpha",
    source: "pi",
    backend: "pi",
    filePath: "C:\\fixture\\sessions\\s-goal-blocked.jsonl",
    archivePath: "",
    status: "ready",
    updatedAt: now - 600_000,
    model: "deepseek-v4",
    provider: "deepseek",
  },
];

const historyByFile: Record<string, HistoryResponse> = {
  "C:\\fixture\\sessions\\s-goal-main.jsonl": {
    sessionId: "s-goal-main",
    cwd: "C:\\work\\alpha",
    total: 2,
    start: 0,
    hasMore: false,
    items: [
      {
        id: "u1",
        kind: "user",
        text: "请先梳理目标模式的状态流转与持久化结构。",
        timestamp: now - 120_000,
      },
      {
        id: "a1",
        kind: "assistant",
        timestamp: now - 110_000,
        blocks: [
          {
            type: "text",
            text: "已完成状态机拆分：核心状态包含 active / paused / blocked / limit_reached / completed，并接入持久化与会话切换迁移。",
          },
        ],
      },
    ],
  },
  "C:\\fixture\\sessions\\s-goal-done.jsonl": {
    sessionId: "s-goal-done",
    cwd: "C:\\work\\alpha",
    total: 2,
    start: 0,
    hasMore: false,
    items: [
      { id: "u2", kind: "user", text: "优化慢查询并验证执行计划", timestamp: now - 400_000 },
      {
        id: "a2",
        kind: "assistant",
        timestamp: now - 350_000,
        blocks: [{ type: "text", text: "复合索引已创建，P99 从 420ms 降至 18ms，所有回归测试通过。" }],
      },
    ],
  },
  "C:\\fixture\\sessions\\s-goal-blocked.jsonl": {
    sessionId: "s-goal-blocked",
    cwd: "C:\\work\\alpha",
    total: 2,
    start: 0,
    hasMore: false,
    items: [
      { id: "u3", kind: "user", text: "准备正式发布包", timestamp: now - 700_000 },
      {
        id: "a3",
        kind: "assistant",
        timestamp: now - 650_000,
        blocks: [{ type: "text", text: "发布签名证书需要你确认目标渠道后才能继续。" }],
      },
    ],
  },
};

const initialMainGoal = createSessionGoal({
  goal: "完善目标模式的核心状态机、UI 交互展示与自动化测试",
  criteria: "支持暂停、继续、重启、步骤进度更新与自动完成结束",
  steps: [
    "- [x] 设计状态机与结构化进度协议",
    "- [x] 接入 Rust 工作区持久化与重启恢复",
    "- [ ] 完善目标横幅与配置弹窗细节",
    "- [ ] 补齐自动化测试与双主题截图复验",
  ],
  maxTurns: 12,
  startPaused: true,
  now: now - 180_000,
});
initialMainGoal.turns = 2;
initialMainGoal.elapsedMs = 45_000;
initialMainGoal.progressNote = "已完成状态机与持久化，正在优化横幅交互与验收测试";
initialMainGoal.history.push(
  { at: now - 120_000, kind: "turn", note: "第 1 轮 · 已实现核心状态机与协议解析", turn: 1 },
  { at: now - 60_000, kind: "turn", note: "第 2 轮 · 已完成 workspace.rs 持久化层", turn: 2 },
);

const initialDoneGoal = createSessionGoal({
  goal: "优化订单查询慢 SQL 并补齐压测报告",
  criteria: "P99 < 30ms 且零回归",
  steps: [
    "- [x] 定位全表扫描语句",
    "- [x] 新增联合索引并验证执行计划",
    "- [x] 跑通压测与回归测试",
  ],
  maxTurns: 8,
  now: now - 500_000,
});
initialDoneGoal.status = "completed";
initialDoneGoal.turns = 3;
initialDoneGoal.elapsedMs = 112_000;
initialDoneGoal.completedAt = now - 310_000;
initialDoneGoal.completionSummary = "联合索引已上线，P99 稳定在 18ms，全部测试通过。";

const initialBlockedGoal = createSessionGoal({
  goal: "构建并校验正式版发布产物",
  criteria: "签名验证通过并生成校验清单",
  steps: ["- [x] 构建 release 产物", "- [ ] 确认发布渠道与签名证书"],
  maxTurns: 6,
  now: now - 720_000,
});
initialBlockedGoal.status = "blocked";
initialBlockedGoal.turns = 1;
initialBlockedGoal.elapsedMs = 28_000;
initialBlockedGoal.blockedReason = "需要确认本次发布目标是 Canary 还是 Stable 渠道";

let persistedGoals: Record<string, SessionGoal> = {
  "s-goal-main": initialMainGoal,
  "s-goal-done": initialDoneGoal,
  "s-goal-blocked": initialBlockedGoal,
};

const models: ModelInfo[] = [
  { provider: "deepseek", id: "deepseek-v4", name: "DeepSeek V4", reasoning: true },
];

const sampleCatalog: ModelCatalogResponse = {
  models: models.map((m) => ({ ...m, supportsImages: true })),
  thinkingLevels: ["off", "low", "medium", "high"],
  defaultModel: { ...models[0], supportsImages: true },
  defaultThinkingLevel: "medium",
  syncedAt: now,
};

const baseSettings: SettingsResponse = {
  settings: {
    version: 1,
    acpEnabled: false,
    defaultBackend: "pi",
    defaultAcpToolId: "",
    kimiWorkShareRoot: "",
    customPiSessionDir: "",
    theme: "bright-white",
    acpToolCount: 0,
  },
  paths: {
    stateDir: "C:\\state",
    settingsFile: "C:\\state\\settings.json",
    workspaceFile: "C:\\state\\workspace.json",
    indexFile: "C:\\state\\index.json",
    acpArchiveDir: "C:\\state\\acp",
    importCatalogFile: "C:\\state\\imports.json",
    importsDir: "C:\\state\\imports",
    legacyDataDir: "C:\\legacy",
  },
  presets: { presets: [] },
  acp: { enabled: false, defaultBackend: "pi", defaultAcpToolId: "", tools: [] },
};

const projectsResponse: ProjectsResponse = {
  schemaVersion: 1,
  revision: 1,
  sessionTotal: sessions.length,
  projects,
  groups: [],
  pinnedSessions: [],
  lastSelectedProjectId: "alpha",
  expandedProjectIds: ["alpha"],
};

let engineId = 0;
let chatEvents: ChatEvent[] = [];
let sendCount = 0;
let liveState: ChatState = {
  status: "ready",
  streaming: false,
  error: null,
  sessionFile: null,
  sessionId: null,
  model: models[0],
  thinkingLevel: "medium",
  retry: null,
  updatedAt: now,
};

const api: PideckApi = {
  ...coreApi,
  info: async () => ({
    name: "PiDeck",
    mode: "mock",
    version: "0.1.0",
    dataDir: "C:\\state",
    stateDir: "C:\\state",
    projectsFile: "C:\\state\\projects.json",
    catalogFile: "C:\\state\\catalog.json",
  }),
  piStatus: async () => ({ available: true, command: "pi", version: "0.1.0", agentDir: "C:\\agent" }),
  projects: async () => projectsResponse,
  sessions: async () => ({ sessions, total: sessions.length }),
  history: async (file) =>
    historyByFile[file] ?? { sessionId: file, cwd: "C:\\work\\alpha", total: 0, start: 0, hasMore: false, items: [] },
  gitStatus: async () => ({
    isRepo: true,
    branch: "dev",
    ahead: 0,
    behind: 0,
    dirty: 0,
    files: [],
    clean: true,
    staged: [],
    unstaged: [],
    untracked: [],
  }),
  modelCatalog: async () => sampleCatalog,
  modelCatalogSync: async () => sampleCatalog,
  settingsGet: async () => baseSettings,
  settingsUpdate: async (patch) => ({
    ok: true,
    settings: {
      ...baseSettings.settings,
      ...(typeof patch.theme === "string" ? { theme: patch.theme } : {}),
    },
  }),
  saveSidebarState: async () => ({ ok: true }),
  indexStatus: async () => ({
    ready: true,
    indexing: false,
    total: sessions.length,
    indexed: sessions.length,
    errors: 0,
    startedAt: now - 5_000,
    finishedAt: now - 4_000,
  }),
  chatRuntimes: async () => ({ runtimes: [], activeRuntimeId: null, maxRuntimes: 4 }),
  chatOpen: async (_projectId, sessionFile) => {
    engineId += 1;
    chatEvents = [];
    const matched = sessions.find((item) => item.filePath === sessionFile);
    liveState = {
      ...liveState,
      status: "ready",
      streaming: false,
      sessionFile: sessionFile ?? `C:\\fixture\\sessions\\live-${engineId}.jsonl`,
      sessionId: matched?.id ?? `live-${engineId}`,
      updatedAt: Date.now(),
    };
    return {
      reused: false,
      engineId,
      runtimeId: engineId,
      cursor: 0,
      events: [],
      models,
      commands: [],
      state: { ...liveState },
    };
  },
  chatPoll: async (since): Promise<ChatPollResponse> => ({
    cursor: chatEvents.length,
    events: chatEvents.slice(since),
    skipped: false,
    state: { ...liveState },
    models,
    commands: [],
  }),
  chatSend: async (message) => {
    sendCount += 1;
    const turnId = sendCount;
    let reply = `已收到消息并推进第 ${turnId} 轮。`;
    if (message.includes("[目标模式 ·")) {
      if (turnId === 1) {
        reply = [
          "已完成横幅交互与步骤切换优化。",
          "GOAL_PROGRESS: 已完成横幅交互与配置弹窗细节，下一步补齐自动化测试",
          "GOAL_STEPS:",
          "- [x] 设计状态机与结构化进度协议",
          "- [x] 接入 Rust 工作区持久化与重启恢复",
          "- [x] 完善目标横幅与配置弹窗细节",
          "- [ ] 补齐自动化测试与双主题截图复验",
        ].join("\n");
      } else {
        reply = [
          "全部自动化测试与双主题视觉复验均已通过。",
          "GOAL_PROGRESS: 全部步骤已完成并通过验证",
          "GOAL_STEPS:",
          "- [x] 设计状态机与结构化进度协议",
          "- [x] 接入 Rust 工作区持久化与重启恢复",
          "- [x] 完善目标横幅与配置弹窗细节",
          "- [x] 补齐自动化测试与双主题截图复验",
          "GOAL_COMPLETE: 目标模式核心状态机、UI 展示与自动化测试已全部完成。",
        ].join("\n");
      }
    }
    chatEvents = [
      ...chatEvents,
      { kind: "user_message", id: `u-goal-${turnId}`, text: message },
      { kind: "assistant_start", id: `a-goal-${turnId}` },
      { kind: "text_delta", delta: reply },
      { kind: "assistant_end", id: `a-goal-${turnId}`, blocks: [{ type: "text", text: reply }], stopReason: "stop" },
      { kind: "settled", aborted: false },
    ];
    return { ok: true };
  },
  chatAbort: async () => ({ ok: true }),
  chatClose: async () => ({ ok: true }),
  sessionGoals: async () => ({ goals: { ...persistedGoals } }),
  setSessionGoal: async (sessionId, goal) => {
    persistedGoals = { ...persistedGoals, [sessionId]: goal };
    return { ok: true };
  },
  deleteSessionGoal: async (sessionId) => {
    const next = { ...persistedGoals };
    delete next[sessionId];
    persistedGoals = next;
    return { ok: true };
  },
};

const wb = createWorkbench(api);
wb.drawerOpen.set(false);
wb.refresh();
let didAutoSelect = false;
effect(() => {
  if (didAutoSelect) return;
  if (wb.sessions().some((s) => s.id === "s-goal-main")) {
    didAutoSelect = true;
    queueMicrotask(() => wb.selectSession("s-goal-main"));
  }
});

function GoalModePreview() {
  return <AppShell wb={wb} />;
}

mount(GoalModePreview);
