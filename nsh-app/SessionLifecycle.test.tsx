import { expect, test } from "nsh/test";
import {
  coreApi,
  type ChatPollResponse,
  type ModelCatalogResponse,
  type PideckApi,
  type Project,
  type ProjectsResponse,
  type Session,
  type SettingsResponse,
} from "./ui/api";
import { acpBadgeLabel, buildSessionTree } from "./ui/Sidebar";
import { DEFAULT_THEME, THEME_OPTIONS, normalizeThemeId, paletteFor } from "./ui/theme";
import { createWorkbench, type Workbench } from "./ui/workbench";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function makeProject(id: string, name: string): Project {
  return {
    id,
    name,
    kind: "local",
    path: `C:\\work\\${id}`,
    environment: "local",
    exists: true,
    pinned: false,
    sortOrder: 0,
    lastOpenedAt: null,
    sessionCount: 2,
    activeSessionCount: 0,
  };
}

function makeSession(id: string, projectId = "p1", overrides: Partial<Session> = {}): Session {
  return {
    id,
    title: `会话 ${id}`,
    projectId,
    source: "pi",
    backend: "pi",
    filePath: `${id}.jsonl`,
    archivePath: "",
    status: "ready",
    updatedAt: 1000,
    model: "",
    provider: "",
    ...overrides,
  };
}

const readyState = { status: "ready", streaming: false };
const emptyPoll: ChatPollResponse = { events: [], cursor: 0, skipped: false, state: readyState, models: [] };

const sampleCatalog: ModelCatalogResponse = {
  models: [
    { id: "deepseek-v4", provider: "deepseek", name: "DeepSeek V4", reasoning: true, supportsImages: true },
    { id: "gpt-5.4", provider: "openai", name: "GPT-5.4", reasoning: true, supportsImages: true },
  ],
  thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"],
  defaultModel: { id: "deepseek-v4", provider: "deepseek", name: "DeepSeek V4", reasoning: true, supportsImages: true },
  defaultThinkingLevel: "medium",
  syncedAt: 1_700_000_000_000,
};

const baseSettings: SettingsResponse = {
  settings: {
    version: 1,
    acpEnabled: true,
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
  acp: { enabled: true, defaultBackend: "pi", defaultAcpToolId: "", tools: [] },
};

function makeProjectsResponse(overrides: Partial<ProjectsResponse> = {}): ProjectsResponse {
  return {
    schemaVersion: 1,
    revision: 1,
    sessionTotal: 2,
    projects: [makeProject("p1", "Alpha"), makeProject("p2", "Beta")],
    groups: [],
    pinnedSessions: [],
    lastSelectedProjectId: null,
    expandedProjectIds: [],
    ...overrides,
  };
}

function makeBaseApi(overrides: Partial<PideckApi> = {}): PideckApi {
  return {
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
    projects: async () => makeProjectsResponse(),
    sessions: async (opts) => ({
      sessions: opts?.projectId === "p2" ? [makeSession("b1", "p2")] : [makeSession("a1", "p1")],
      total: 1,
    }),
    history: async (file) => ({
      sessionId: file,
      cwd: "",
      items: [{ id: "h1", kind: "user", text: "历史消息" }],
      total: 1,
      start: 0,
      hasMore: false,
    }),
    chatRuntimes: async () => ({ runtimes: [], activeRuntimeId: null, maxRuntimes: 4 }),
    chatOpen: async (_, file) => ({
      reused: false,
      engineId: 1,
      runtimeId: 1,
      cursor: 0,
      models: sampleCatalog.models,
      events: [],
      state: { ...readyState, sessionFile: file ?? "new.jsonl", sessionId: "a1" },
    }),
    chatPoll: async () => emptyPoll,
    chatClose: async () => ({ ok: true }),
    chatSend: async () => ({ ok: true }),
    chatSetModel: async (provider, modelId) => ({
      ok: true,
      state: { ...readyState, model: { id: modelId, provider, name: modelId, reasoning: true } },
    }),
    chatSetThinking: async (level) => ({
      ok: true,
      state: { ...readyState, thinkingLevel: level },
    }),
    settingsGet: async () => baseSettings,
    indexStatus: async () => ({
      ready: true,
      indexing: false,
      total: 2,
      indexed: 2,
      errors: 0,
      startedAt: 900,
      finishedAt: 1000,
    }),
    saveSidebarState: async () => ({ ok: true }),
    modelCatalog: async () => sampleCatalog,
    modelCatalogSync: async () => sampleCatalog,
    ...overrides,
  };
}

async function bootWorkbench(wb: Workbench) {
  wb.drawerOpen.set(false);
  wb.refresh();
  for (let i = 0; i < 12; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 15));
}

test("侧栏项目展开与选中状态记忆：启动时恢复上次打开的项目而非默认第一个，变更时自动持久化", async () => {
  const savedStates: Array<{ selectedProjectId?: string | null; expandedProjectIds?: string[] }> = [];
  const loadedProjects: string[] = [];
  const wb = createWorkbench(makeBaseApi({
    projects: async () => makeProjectsResponse({
      lastSelectedProjectId: "p2",
      expandedProjectIds: ["p2"],
    }),
    saveSidebarState: async (patch) => {
      savedStates.push(patch);
      return { ok: true };
    },
    sessions: async (opts) => {
      if (opts?.projectId) loadedProjects.push(opts.projectId);
      return {
        sessions: opts?.projectId === "p2" ? [makeSession("b1", "p2")] : [makeSession("a1", "p1")],
        total: 1,
      };
    },
  }));
  try {
    await bootWorkbench(wb);
    expect(wb.selectedProjectId()).toBe("p2");
    expect(wb.expandedProjectIds().p2).toBe(true);
    expect(wb.expandedProjectIds().p1).not.toBe(true);
    expect(loadedProjects).toContain("p2");

    // 展开 p1 后自动持久化最新展开列表
    wb.toggleProjectExpanded("p1");
    await Promise.resolve();
    const last = savedStates.at(-1);
    expect(last?.expandedProjectIds).toContain("p1");
    expect(last?.expandedProjectIds).toContain("p2");
  } finally {
    wb.goHome();
  }
});

test("按需热启动：打开历史会话与新建会话不启动后端，输入触发预加载且只启动一次", async () => {
  let chatOpens = 0;
  const wb = createWorkbench(makeBaseApi({
    chatOpen: async (_, file) => {
      chatOpens += 1;
      return {
        reused: false,
        engineId: chatOpens,
        runtimeId: chatOpens,
        cursor: 0,
        models: sampleCatalog.models,
        events: [],
        state: { ...readyState, sessionFile: file ?? "new.jsonl", sessionId: file ? "a1" : "new-1" },
      };
    },
  }));
  try {
    await bootWorkbench(wb);
    wb.selectSession("a1");
    await Promise.resolve();
    await Promise.resolve();
    // 只加载历史，不启动后端进程
    expect(wb.timeline().length).toBe(1);
    expect(chatOpens).toBe(0);
    expect(wb.sessionIndicator("a1")).toBe("none");

    // 输入内容后热启动，重复触发不重复启动
    wb.draft.set("继续分析");
    wb.warmupEngine();
    wb.warmupEngine();
    await Promise.resolve();
    await Promise.resolve();
    expect(chatOpens).toBe(1);
    expect(wb.sessionIndicator("a1")).toBe("completed");

    // 新建会话同样不立即启动后端
    await wb.startNewSession();
    expect(chatOpens).toBe(1);
    expect(wb.activeViewIndicator()).toBe("none");

    // 输入时才预加载新会话进程
    wb.draft.set("新问题");
    wb.warmupEngine();
    await Promise.resolve();
    await Promise.resolve();
    expect(chatOpens).toBe(2);
  } finally {
    wb.goHome();
  }
});

test("启动预加载模型与思考级别：未启动后端即可筛选，预选值在热启动后自动同步到运行时", async () => {
  const modelCalls: Array<[string, string]> = [];
  const thinkingCalls: string[] = [];
  let syncCalls = 0;
  const wb = createWorkbench(makeBaseApi({
    chatSetModel: async (provider, modelId) => {
      modelCalls.push([provider, modelId]);
      return { ok: true, state: { ...readyState, model: { id: modelId, provider, name: modelId, reasoning: true } } };
    },
    chatSetThinking: async (level) => {
      thinkingCalls.push(level);
      return { ok: true, state: { ...readyState, thinkingLevel: level } };
    },
    modelCatalogSync: async () => {
      syncCalls += 1;
      return sampleCatalog;
    },
  }));
  try {
    await bootWorkbench(wb);
    expect(wb.chat.runtimeId()).toBe(null);
    expect(wb.chat.models().map((m) => m.id)).toEqual(["deepseek-v4", "gpt-5.4"]);
    expect(wb.thinkingLevels()).toEqual(["off", "minimal", "low", "medium", "high", "xhigh"]);
    expect(wb.chat.model()?.id).toBe("deepseek-v4");
    expect(wb.chat.thinkingLevel()).toBe("medium");

    // 启动前在未启动的新会话里预选模型和思考级别，不触发 chatSetModel/chatSetThinking
    await wb.startNewSession();
    await wb.setModel("openai", "gpt-5.4");
    await wb.setThinking("xhigh");
    expect(wb.chat.model()?.id).toBe("gpt-5.4");
    expect(wb.chat.thinkingLevel()).toBe("xhigh");
    expect(modelCalls.length).toBe(0);
    expect(thinkingCalls.length).toBe(0);

    // 触发热启动后，自动把预选值同步到新建运行时
    wb.warmupEngine();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(modelCalls).toEqual([["openai", "gpt-5.4"]]);
    expect(thinkingCalls).toEqual(["xhigh"]);

    // 保存设置后调用 reloadSettings({ syncCatalog: true }) 触发后台模型目录同步
    await wb.reloadSettings({ syncCatalog: true });
    await Promise.resolve();
    expect(syncCalls).toBeGreaterThanOrEqual(1);
  } finally {
    wb.goHome();
  }
});

test("统一会话状态点：未启动无状态 -> 启动/运行中黄色 -> 完成蓝色 -> 启动失败红色 -> 关闭归零", async () => {
  const openGate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  let shouldFail = false;
  const wb = createWorkbench(makeBaseApi({
    chatOpen: async (_, file) => {
      if (shouldFail) throw new Error("spawn ENOENT");
      return openGate.promise.then((res) => ({ ...res, state: { ...res.state, sessionFile: file ?? "a1.jsonl" } }));
    },
  }));
  try {
    await bootWorkbench(wb);
    wb.selectSession("a1");
    await Promise.resolve();
    await Promise.resolve();
    // 1. 打开历史但未启动 -> none
    expect(wb.sessionIndicator("a1")).toBe("none");

    // 2. 启动中 -> running（黄色）
    wb.warmupEngine();
    expect(wb.sessionIndicator("a1")).toBe("running");

    // 3. 启动完成就绪 -> completed（蓝色）
    openGate.resolve({
      reused: false,
      engineId: 1,
      runtimeId: 1,
      cursor: 0,
      models: sampleCatalog.models,
      events: [],
      state: { ...readyState, sessionId: "a1", sessionFile: "a1.jsonl" },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(wb.sessionIndicator("a1")).toBe("completed");

    // 关闭 Agent 后回到无状态
    await wb.closeAgent(makeSession("a1", "p1"));
    expect(wb.sessionIndicator("a1")).toBe("none");

    // 4. 启动失败 -> failed（红色）
    shouldFail = true;
    wb.warmupEngine();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(wb.sessionIndicator("a1")).toBe("failed");
  } finally {
    wb.goHome();
  }
});

test("子代理会话父子嵌套组装与 ACP 会话标签展示", () => {
  const parent = makeSession("parent-1", "p1", { title: "主会话" });
  const child = makeSession("sub-1", "p1", { title: "研究子代理", parentSessionId: "parent-1", isSubagent: true });
  const orphanSub = makeSession("sub-orphan", "p1", { title: "孤立子代理", parentSessionId: "missing", isSubagent: true });
  const acpClaude = makeSession("acp-1", "p1", { title: "Claude 任务", backend: "acp", source: "acp", provider: "claude-code" });
  const acpGeneric = makeSession("acp-2", "p1", { title: "通用 ACP", backend: "acp", source: "acp", provider: "acp" });

  const tree = buildSessionTree([parent, child, orphanSub, acpClaude, acpGeneric]);
  expect(tree.map((node) => node.session.id)).toEqual(["parent-1", "sub-orphan", "acp-1", "acp-2"]);
  expect(tree[0].children.map((node) => node.session.id)).toEqual(["sub-1"]);

  expect(acpBadgeLabel(acpClaude)).toBe("claude-code");
  expect(acpBadgeLabel(acpGeneric)).toBe("ACP");
  expect(acpBadgeLabel(parent)).toBe("");
});

test("4 套内置主题：默认亮白色、调色板区分及明暗记忆切换", () => {
  expect(DEFAULT_THEME).toBe("bright-white");
  expect(THEME_OPTIONS.map((t) => t.id)).toEqual(["bright-white", "light", "parchment", "dark"]);
  expect(normalizeThemeId(undefined)).toBe("bright-white");
  expect(normalizeThemeId("unknown")).toBe("bright-white");
  expect(normalizeThemeId("parchment")).toBe("parchment");

  const bright = paletteFor("bright-white");
  const light = paletteFor("light");
  const parchment = paletteFor("parchment");
  const dark = paletteFor("dark");
  expect(bright.paper).toBe("#ffffff");
  expect(bright.rail).not.toBe(parchment.rail);
  expect(light.rail).not.toBe(parchment.rail);
  expect(dark.paper).not.toBe(bright.paper);

  const wb = createWorkbench(makeBaseApi());
  expect(wb.theme()).toBe("bright-white");
  wb.setTheme("parchment");
  expect(wb.theme()).toBe("parchment");
  wb.toggleTheme();
  expect(wb.theme()).toBe("dark");
  wb.toggleTheme();
  expect(wb.theme()).toBe("parchment");
});
