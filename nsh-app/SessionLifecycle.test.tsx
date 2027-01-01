import { expect, open, test } from "nsh/test";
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
import { acpProvider } from "./ui/BackendPicker";
import { acpBadgeLabel, buildSessionTree } from "./ui/Sidebar";
import { DEFAULT_THEME, THEME_OPTIONS, normalizeThemeId, paletteFor } from "./ui/theme";
import { TABS_PLUGIN } from "./ui/plugins/registry";
import { draftTabId } from "./ui/sessionTabs";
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
    { id: "gpt-5.4", provider: "openai", name: "GPT-5.4", reasoning: true, supportsImages: true,
      thinkingLevelMap: { medium: null, xhigh: "xhigh" }, defaultThinkingLevel: "low" },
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

test("设置分类在新工作台恢复，失效分类回退，迟到的读取不覆盖用户选择", async () => {
  let saved = "removed";
  const api = makeBaseApi({
    settingsGet: async () => ({ ...baseSettings, settings: { ...baseSettings.settings, lastSettingsCategory: saved } }),
    settingsUpdate: async (patch) => {
      saved = String(patch.lastSettingsCategory);
      return { ok: true, settings: {} };
    },
  });
  const first = createWorkbench(api);
  await first.reloadSettings();
  expect(first.settingsCategory()).toBe("general");
  first.openSettings("memory");
  await Promise.resolve();
  const next = createWorkbench(api);
  await next.reloadSettings();
  next.openSettings();
  expect(next.settingsCategory()).toBe("memory");

  const early = createWorkbench(api);
  const loading = early.reloadSettings();
  early.openSettings("general");
  await loading;
  expect(early.settingsCategory()).toBe("general");
  expect(saved).toBe("general");
});

test("标签打开插件：固定默认、跨项目预览替换、保留与输入提升、切换配置不复活预览", async () => {
  const wb = createWorkbench(makeBaseApi({ settingsUpdate: async () => ({ ok: true, settings: {} }) }));
  try {
    await bootWorkbench(wb);
    const visit = (id: string, projectId = "p1") => wb.openSession(makeSession(id, projectId));
    visit("a1");
    visit("b1", "p2");
    expect(wb.sessionTabIds()).toEqual(["a1", "b1"]);
    expect(wb.previewSessionTabId()).toBeNull();
    wb.closeAllSessionTabs();
    wb.plugins.configure(TABS_PLUGIN, true, "preview");
    visit("a1");
    expect(wb.previewSessionTabId()).toBe("a1");
    visit("b1", "p2");
    expect(wb.sessionTabIds()).toEqual(["b1"]);
    expect(wb.previewSessionTabId()).toBe("b1");
    wb.keepSessionTab("b1");
    visit("a1");
    expect(wb.sessionTabIds()).toEqual(["b1", "a1"]);
    wb.togglePinSessionTab("a1");
    expect(wb.previewSessionTabId()).toBeNull();
    visit("a2");
    wb.draft.set("保留输入草稿");
    wb.warmupEngine();
    expect(wb.previewSessionTabId()).toBeNull();
    visit("b2", "p2");
    expect(wb.sessionTabIds()).toContain("a2");
    expect(wb.previewSessionTabId()).toBe("b2");
    wb.plugins.configure(TABS_PLUGIN, false);
    expect(wb.previewSessionTabId()).toBeNull();
    wb.plugins.configure(TABS_PLUGIN, true);
    expect(wb.previewSessionTabId()).toBeNull();
    visit("b3", "p2");
    expect(wb.sessionTabIds()).toContain("b2");
    wb.closeSessionTab("b3");
    expect(wb.previewSessionTabId()).toBeNull();
    expect(wb.pinnedSessionTabIds()).toEqual(["a1"]);
  } finally {
    wb.closeAllSessionTabs();
    wb.goHome();
  }
});

test("按状态批量关闭：保护固定、后台运行/启动及 ACP 标签，未启动与空闲 Agent 区分", async () => {
  const closed: Array<{ runtimeId?: number; onlyIfIdle?: boolean } | undefined> = [];
  const wb = createWorkbench(makeBaseApi({
    chatRuntimes: async () => ({ runtimes: [], acpRuntimes: [{
      runtimeId: 90, backend: "acp", projectId: "p1", sessionId: "acp", alive: true,
      status: "streaming", streaming: true,
    }] }),
    chatClose: async (target) => { closed.push(target); return { ok: true }; },
  }));
  try {
    await bootWorkbench(wb);
    const ids = ["pinned", "running", "starting", "idle", "cold", "dead", "acp"];
    wb.selectProject("p1");
    wb.sessions.set(ids.map((id) => makeSession(id, "p1", id === "acp" ? { backend: "acp" } : {})));
    wb.openSession(makeSession("pinned"));
    wb.sessionTabIds.set([...ids, draftTabId("p2")]);
    wb.pinnedSessionTabIds.set(["pinned"]);
    wb.runtimes.set([
      { runtimeId: 11, backend: "pi", projectId: "p1", sessionId: "running", status: "streaming", streaming: true },
      { runtimeId: 12, backend: "pi", projectId: "p1", sessionId: "starting", status: "starting", streaming: false },
      { runtimeId: 13, backend: "pi", projectId: "p1", sessionId: "idle", status: "ready", streaming: false },
      { runtimeId: 14, backend: "pi", projectId: "p1", sessionId: "dead", status: "stopped", alive: false, streaming: false },
    ]);
    expect(wb.closableSessionTabIds("unstarted")).toEqual(["cold", "dead", draftTabId("p2")]);
    wb.closeSessionTabsByState("unstarted");
    expect(wb.sessionTabIds()).toEqual(["pinned", "running", "starting", "idle", "acp"]);
    expect(wb.closableSessionTabIds("idle")).toEqual(["idle"]);
    // 菜单打开后变为运行中时，执行动作重新核对，不关闭新启动的标签。
    wb.runtimes.set(wb.runtimes().map((rt) => rt.sessionId === "idle" ? { ...rt, streaming: true } : rt));
    wb.closeSessionTabsByState("idle");
    expect(wb.sessionTabIds()).toContain("idle");
    wb.runtimes.set(wb.runtimes().map((rt) => rt.sessionId === "idle" ? { ...rt, streaming: false } : rt));
    wb.closeSessionTabsByState("idle");
    expect(wb.sessionTabIds()).toEqual(["pinned", "running", "starting", "acp"]);
    expect(wb.pinnedSessionTabIds()).toEqual(["pinned"]);
    expect(closed.some((target) => target?.runtimeId === 13 && target.onlyIfIdle === true)).toBe(true);
    expect(closed.some((target) => [11, 12, 90].includes(target?.runtimeId ?? -1))).toBe(false);
  } finally {
    wb.goHome();
  }
});

test("后台预热草稿仍属于已启动标签，非运行中关闭时只回收其空闲运行时", async () => {
  const closed: number[] = [];
  const wb = createWorkbench(makeBaseApi({ chatClose: async (target) => {
    if (target?.onlyIfIdle && target.runtimeId) closed.push(target.runtimeId);
    return { ok: true };
  } }));
  try {
    await bootWorkbench(wb);
    await wb.startNewSessionFor("p1");
    wb.draft.set("未发送的草稿");
    wb.runtimes.set([{ runtimeId: 31, backend: "pi", projectId: "p1", key: "pi:p1:__new__:31",
      sessionId: "not-yet-indexed", sessionFile: "warmup.jsonl", alive: true, status: "ready", streaming: false }]);
    wb.openSession(makeSession("b1", "p2"));
    expect(wb.closableSessionTabIds("unstarted")).not.toContain(draftTabId("p1"));
    expect(wb.closableSessionTabIds("idle")).toContain(draftTabId("p1"));
    wb.closeSessionTabsByState("idle");
    expect(closed).toContain(31);
    await wb.startNewSessionFor("p1");
    expect(wb.draft()).toBe("未发送的草稿");
  } finally { wb.goHome(); }
});

test("批量关闭保留当前启动中的标签，关闭最后一个未启动标签后回到首页且保留草稿", async () => {
  const wb = createWorkbench(makeBaseApi());
  try {
    await bootWorkbench(wb);
    wb.openSession(makeSession("a1"));
    wb.chat.preparing.set(true);
    expect(wb.closableSessionTabIds("idle")).toEqual([]);
    expect(wb.closableSessionTabIds("unstarted")).toEqual([]);
    wb.chat.preparing.set(false);
    wb.draft.set("下次继续");
    wb.closeSessionTabsByState("unstarted");
    expect(wb.sessionTabIds()).toEqual([]);
    expect(wb.view()).toBe("home");
    wb.openSession(makeSession("a1"));
    expect(wb.draft()).toBe("下次继续");
  } finally {
    wb.goHome();
  }
});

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

function backendSettings(defaultBackend: "pi" | "acp"): SettingsResponse {
  const tools = ["one", "two", "off"].map((id) => ({
    id, name: id, enabled: id !== "off", protocol: "acp", command: id, args: [],
    permissionLevel: "ask", createdAt: 1, status: "installed",
  }));
  return {
    ...baseSettings,
    settings: { ...baseSettings.settings, defaultBackend, defaultAcpToolId: "one" },
    acp: { ...baseSettings.acp, defaultBackend, defaultAcpToolId: "one", tools },
  };
}

test("项目首页可临时选非默认 ACP 工具，首发时启动，正式会话锁定，下一次仍用 pi", async () => {
  const calls: string[] = [];
  const wb = createWorkbench(makeBaseApi({
    settingsGet: async () => backendSettings("pi"),
    chatOpen: async (_, file, options) => {
      calls.push(options?.acpToolId ?? options?.backend ?? "");
      return { reused: false, engineId: 7, cursor: 0, models: [], events: [],
        state: { ...readyState, sessionFile: file, sessionId: "new-acp", supportsImages: false } };
    },
    chatSync: async () => ({ state: readyState }),
  }));
  try {
    await bootWorkbench(wb);
    wb.chooseBackend("off");
    expect(wb.usesAcp()).toBe(false);
    wb.chooseBackend("two");
    expect(wb.usesAcp()).toBe(true);
    expect(wb.chat.supportsImages()).toBe(undefined);
    expect(wb.imageError()).toBe("");
    expect(calls.length).toBe(0);
    wb.draft.set("临时提问");
    wb.warmupEngine();
    expect(calls).toEqual([]);
    await wb.startNewSession();
    await wb.send();
    expect(calls).toEqual(["two"]);
    expect(wb.selectedSession()?.acpToolId).toBe("two");
    expect(wb.imageError()).toContain("ACP");
    expect(wb.canChooseBackend()).toBe(false);
    wb.chooseBackend("");
    expect(wb.usesAcp()).toBe(true);
    await wb.startNewSession();
    expect(wb.usesAcp()).toBe(false);
    expect(wb.imageError()).toBe("");
    wb.warmupEngine();
    expect(calls).toEqual(["two", "pi"]);
    expect(wb.settings()?.settings.defaultAcpToolId).toBe("one");
  } finally {
    wb.goHome();
  }
});

test("ACP 标签优先用预设品牌，未加载配置时按工具 ID 或名称识别", () => {
  expect(acpProvider("custom", "已改名", "codebuddy")).toBe("codebuddy");
  expect(acpProvider("local-acp-codebuddy", "")).toBe("codebuddy");
  expect(acpProvider("acp-claude-agent", "")).toBe("claude-agent");
  expect(acpProvider("", "CodeBuddy")).toBe("CodeBuddy");
  expect(acpProvider("custom", "内部工具")).toBe("acp");
});

test("ACP 等待启动只发一次，确认后立即显示增量，首轮归档前切回标签仍能接收回复", async () => {
  const gate = deferred<void>();
  const sent: string[] = [];
  const state = { ...readyState, sessionFile: null, sessionId: "first-acp" };
  const events: ChatPollResponse["events"] = [];
  let opened = false;
  let settled = false;
  const wb = createWorkbench(makeBaseApi({
    settingsGet: async () => backendSettings("acp"),
    chatOpen: async () => {
      await gate.promise;
      const reused = opened;
      opened = true;
      return { ...emptyPoll, reused, engineId: 9, cursor: events.length, state: { ...state, streaming: reused && !settled } };
    },
    chatSync: async () => ({ state }),
    chatRuntimes: async () => ({ runtimes: [], acpRuntimes: [{
      runtimeId: 9, backend: "acp", projectId: "p1", sessionId: state.sessionId,
      alive: true, status: "ready", streaming: false, updatedAt: 1,
    }] }),
    chatSend: async (text) => {
      sent.push(text);
      events.push({ kind: "agent_start" }, { kind: "assistant_start", id: "answer" }, { kind: "text_delta", delta: "已收到" });
      return { ok: true };
    },
    chatPoll: async (since) => ({ ...emptyPoll, cursor: events.length, events: events.slice(since),
      state: { ...state, streaming: !settled, status: settled ? "ready" : "streaming" } }),
  }));
  try {
    await bootWorkbench(wb);
    await wb.startNewSession();
    wb.draft.set("你好");
    wb.warmupEngine();
    const sending = wb.send();
    expect(wb.chat.preparing()).toBe(true);
    expect(sent).toEqual([]);
    gate.resolve();
    await sending;
    expect(sent).toEqual(["你好"]);
    expect(wb.chat.preparing()).toBe(false);
    expect(wb.timeline()[1]?.blocks).toEqual([{ type: "text", text: "已收到" }]);
    wb.selectSession("a1");
    // 后台快照仍为发送前的 ready，也不能将已提交的 ACP 轮次误判为空闲。
    expect(wb.closableSessionTabIds("idle")).not.toContain(state.sessionId);
    events.push({ kind: "text_delta", delta: "！" }, { kind: "settled" });
    settled = true;
    wb.activateSessionTab(state.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(wb.timeline().map((row) => row.kind)).toEqual(["user", "assistant"]);
    expect(wb.timeline()[1]?.blocks).toEqual([{ type: "text", text: "已收到！" }]);
    expect(wb.busy()).toBe(false);
    expect(sent).toEqual(["你好"]);
  } finally {
    wb.goHome();
  }
});

test("预热未完成时连续换工具，旧 pi 只释放空闲运行时，消息只送给最后选中的 ACP", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const events: string[] = [];
  const wb = createWorkbench(makeBaseApi({
    settingsGet: async () => backendSettings("pi"),
    chatOpen: async (_, file, opts) => {
      events.push(opts?.acpToolId ?? "pi");
      if (opts?.backend === "pi") return gate.promise;
      return { reused: false, engineId: 22, cursor: 0, events: [], models: [], state: { ...readyState, sessionId: "acp-22" } };
    },
    chatClose: async (target) => {
      events.push(`close:${target?.runtimeId}:${target?.onlyIfIdle}`);
      return { ok: true };
    },
    chatSend: async (text, _, id) => {
      events.push(`send:${id}:${text}`);
      return { ok: true };
    },
    chatSync: async () => ({ state: readyState }),
  }));
  try {
    await bootWorkbench(wb);
    wb.draft.set("测试");
    wb.warmupEngine();
    wb.chooseBackend("one");
    wb.chooseBackend("two");
    const sending = wb.send();
    expect(events).toEqual(["pi"]);
    gate.resolve({ reused: false, runtimeId: 11, engineId: 11, events: [], cursor: 0, models: [], state: readyState });
    await sending;
    expect(events).toEqual(["pi", "close:11:true", "two", "send:22:测试"]);
  } finally {
    wb.goHome();
  }
});

test("默认 ACP 时切回 pi 保留草稿，不影响其他项目、历史会话或关闭后的新草稿", async () => {
  const calls: string[] = [];
  const api = makeBaseApi();
  const piOpened = deferred<void>();
  const wb = createWorkbench(makeBaseApi({
    settingsGet: async () => backendSettings("acp"),
    chatOpen: (id, file, options) => {
      calls.push(file || options?.acpToolId || options?.backend || "");
      if (!file && options?.backend === "pi") piOpened.resolve();
      return api.chatOpen(id, file, options);
    },
  }));
  try {
    await bootWorkbench(wb);
    await wb.startNewSession();
    wb.draft.set("未发送");
    wb.warmupEngine();
    expect(calls).toEqual([]);
    wb.chooseBackend("");
    expect(wb.draft()).toBe("未发送");
    expect(wb.usesAcp()).toBe(false);
    expect(wb.settings()?.settings.defaultBackend).toBe("acp");
    await piOpened.promise;
    wb.selectProject("p2");
    expect(wb.draftToolId()).toBe("one");
    await wb.startNewSessionFor("p1");
    expect(wb.usesAcp()).toBe(false);
    wb.closeNewSessionTab();
    expect(wb.draftToolId()).toBe("one");
    wb.selectSession("a1");
    await Promise.resolve();
    await Promise.resolve();
    expect(wb.canChooseBackend()).toBe(false);
    wb.warmupEngine();
    expect(calls).toEqual(["pi", "a1.jsonl"]);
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
    expect(wb.chat.thinkingLevel()).toBe("low");
    await wb.setThinking("medium");
    expect(wb.chat.thinkingLevel()).toBe("high");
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

test("侧栏 ACP 会话显示工具图标，名称仅作为无障碍标签", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1040, height: 640, platform: "windows", colorScheme: "light",
  });
  await app.waitFor("label:项目 Beta");
  await app.press("label:项目 Beta");
  const row = "label:会话 Beta 会话";
  await app.waitFor(row);
  expect(app.shows(`${row} >> text:anthropic`)).toBe(false);
  expect(app.shows(`${row} >> label:anthropic`)).toBe(true);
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

test("5 套内置主题：默认亮白色、调色板区分及明暗记忆切换", () => {
  expect(DEFAULT_THEME).toBe("bright-white");
  expect(THEME_OPTIONS.map((t) => t.id)).toEqual(["bright-white", "light", "parchment", "spring-red", "dark"]);
  expect(normalizeThemeId(undefined)).toBe("bright-white");
  expect(normalizeThemeId("unknown")).toBe("bright-white");
  expect(normalizeThemeId("parchment")).toBe("parchment");

  const bright = paletteFor("bright-white");
  const light = paletteFor("light");
  const parchment = paletteFor("parchment");
  const dark = paletteFor("dark");
  expect(normalizeThemeId("spring-red")).toBe("spring-red");
  expect(paletteFor("spring-red").brand).not.toBe(parchment.brand);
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

test("大量子代理每次展开十条，折起父会话后恢复首批", async () => {
  const app = await open("./testing/SidebarSubagentPaginationPreview.tsx", {
    width: 340, height: 900, platform: "windows", colorScheme: "light",
  });
  await app.waitFor("label:展开 35 个子代理");
  await app.press("label:展开 35 个子代理");
  await app.waitFor("label:会话 并行任务 10");
  expect(app.shows("label:会话 并行任务 11")).toBe(false);
  await app.press("label:加载更多子代理 项目会话 2");
  await app.waitFor("label:会话 并行任务 20");
  expect(app.shows("label:会话 并行任务 21")).toBe(false);
  await app.press("label:收起 35 个子代理");
  await app.press("label:展开 35 个子代理");
  await app.waitFor("label:会话 并行任务 10");
  expect(app.shows("label:会话 并行任务 11")).toBe(false);
});

test("侧栏子代理默认折叠可展开收起，且加载更多后支持收起到首页", async () => {
  const app = await open("./testing/SidebarSubagentPaginationPreview.tsx", {
    width: 340,
    height: 760,
    platform: "windows",
    colorScheme: "light",
  });
  // 1. 项目会话默认展示前 10 条主会话，子代理会话默认折叠隐藏
  await app.waitUntil(() => app.shows("label:会话 项目会话 1"), { timeout: 4000 });
  expect(app.shows("label:会话 项目会话 10")).toBe(true);
  expect(app.shows("label:会话 项目会话 11")).toBe(false);
  expect(app.shows("label:会话 研究子代理")).toBe(false);
  expect(app.shows("label:会话 代码审查子代理")).toBe(false);
  expect(app.shows("label:展开 2 个子代理")).toBe(true);
  expect(app.shows("label:加载更多会话 Alpha")).toBe(true);
  expect(app.shows("label:收起会话 Alpha")).toBe(false);

  // 点击子代理折叠徽章展开，再点一次恢复折叠
  await app.press("label:展开 2 个子代理");
  await app.waitUntil(() => app.shows("label:会话 研究子代理"), { timeout: 3000 });
  expect(app.shows("label:会话 代码审查子代理")).toBe(true);
  expect(app.shows("label:收起 2 个子代理")).toBe(true);

  await app.press("label:收起 2 个子代理");
  await app.waitUntil(() => !app.shows("label:会话 研究子代理"), { timeout: 3000 });
  expect(app.shows("label:展开 2 个子代理")).toBe(true);

  // 2. 项目会话：第一次加载更多（10 -> 30）同时展示「加载更多」与「收起」；第 12 条的子代理同样默认折叠
  await app.press("label:加载更多会话 Alpha");
  await app.waitUntil(() => app.shows("label:会话 项目会话 30"), { timeout: 4000 });
  expect(app.shows("label:会话 项目会话 31")).toBe(false);
  expect(app.shows("label:会话 分页内子代理")).toBe(false);
  expect(app.shows("label:展开 1 个子代理")).toBe(true);
  expect(app.shows("label:加载更多会话 Alpha")).toBe(true);
  expect(app.shows("label:收起会话 Alpha")).toBe(true);

  // 第二次加载更多（30 -> 34）全部加载后只保留「收起」
  await app.press("label:加载更多会话 Alpha");
  await app.waitUntil(() => app.shows("label:会话 项目会话 34"), { timeout: 4000 });
  expect(app.shows("label:加载更多会话 Alpha")).toBe(false);
  expect(app.shows("label:收起会话 Alpha")).toBe(true);

  // 点击「收起」回到首页前 10 条主会话，恢复「加载更多」并隐藏「收起」
  await app.press("label:收起会话 Alpha");
  await app.waitUntil(() => !app.shows("label:会话 项目会话 11"), { timeout: 4000 });
  expect(app.shows("label:会话 项目会话 10")).toBe(true);
  expect(app.shows("label:加载更多会话 Alpha")).toBe(true);
  expect(app.shows("label:收起会话 Alpha")).toBe(false);

  // 3. 已归档会话：子代理默认折叠，加载更多后支持收起
  await app.press("label:已归档会话");
  await app.waitUntil(() => app.shows("label:会话 归档会话 1"), { timeout: 4000 });
  expect(app.shows("label:会话 归档子代理")).toBe(false);
  expect(app.shows("label:加载更多已归档会话")).toBe(true);
  expect(app.shows("label:收起已归档会话")).toBe(false);
  await app.press("label:加载更多已归档会话");
  await app.waitUntil(() => app.shows("label:会话 归档会话 18"), { timeout: 4000 });
  expect(app.shows("label:加载更多已归档会话")).toBe(false);
  expect(app.shows("label:收起已归档会话")).toBe(true);
  await app.press("label:收起已归档会话");
  await app.waitUntil(() => !app.shows("label:会话 归档会话 16"), { timeout: 4000 });
  expect(app.shows("label:加载更多已归档会话")).toBe(true);
  expect(app.shows("label:收起已归档会话")).toBe(false);

  // 4. 活动（最近历史）：子代理默认折叠，多页加载后支持收起
  await app.press("label:活动");
  await app.waitUntil(() => app.shows("label:加载更多最近历史"), { timeout: 4000 });
  expect(app.shows("label:会话 研究子代理")).toBe(false);
  expect(app.shows("label:收起最近历史")).toBe(false);
  await app.press("label:加载更多最近历史");
  await app.waitUntil(() => app.shows("label:收起最近历史"), { timeout: 4000 });
  expect(app.shows("label:加载更多最近历史")).toBe(true);
  await app.press("label:收起最近历史");
  await app.waitUntil(() => !app.shows("label:收起最近历史"), { timeout: 4000 });
  expect(app.shows("label:加载更多最近历史")).toBe(true);

  // 5. 聊天列表：子代理默认折叠，加载更多后支持收起
  await app.press("label:聊天");
  await app.waitUntil(() => app.shows("label:会话 聊天会话 1"), { timeout: 4000 });
  expect(app.shows("label:会话 聊天子代理")).toBe(false);
  expect(app.shows("label:加载更多聊天会话")).toBe(true);
  expect(app.shows("label:收起聊天会话")).toBe(false);
  await app.press("label:加载更多聊天会话");
  await app.waitUntil(() => app.shows("label:会话 聊天会话 20"), { timeout: 4000 });
  expect(app.shows("label:加载更多聊天会话")).toBe(false);
  expect(app.shows("label:收起聊天会话")).toBe(true);
  await app.press("label:收起聊天会话");
  await app.waitUntil(() => !app.shows("label:会话 聊天会话 16"), { timeout: 4000 });
  expect(app.shows("label:加载更多聊天会话")).toBe(true);
  expect(app.shows("label:收起聊天会话")).toBe(false);
});

test("打开 ACP 归档恢复自身模型/思考/预设，不因旧归档缺少快照而启动进程", async () => {
  const acpModels = [
    { provider: "Claude Agent", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", reasoning: true },
    { provider: "Claude Agent", id: "claude-opus-4-6", name: "Claude Opus 4.6", reasoning: true },
  ];
  const archivedOptions = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select" as const,
      currentValue: "claude-sonnet-4-6",
      options: acpModels.map((m) => ({ value: m.id, name: m.name })),
    },
    {
      id: "thought_level",
      name: "Thinking",
      category: "thought_level",
      type: "select" as const,
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select" as const,
      currentValue: "code",
      options: [
        { value: "code", name: "Code" },
        { value: "plan", name: "Plan" },
      ],
    },
  ];
  const chatOpenCalls: string[] = [];
  const configCalls: Array<{ id: string; value: string | boolean }> = [];
  const acpHydrated = makeSession("acp-hydrated", "p1", {
    title: "新归档 ACP",
    backend: "acp",
    source: "acp",
    provider: "Claude Agent",
    model: "claude-sonnet-4-6",
    filePath: "",
    archivePath: "C:\\state\\acp\\acp-hydrated.json",
    acpToolId: "one",
    acpResumable: true,
  });
  const acpLegacy = makeSession("acp-legacy", "p1", {
    title: "旧归档 ACP",
    backend: "acp",
    source: "acp",
    provider: "Claude Agent",
    model: "claude-sonnet-4-6",
    filePath: "",
    archivePath: "C:\\state\\acp\\acp-legacy.json",
    acpToolId: "one",
    acpResumable: true,
  });
  const piSession = makeSession("pi-1", "p1", { title: "普通 pi 会话", filePath: "pi-1.jsonl" });

  let liveOptions: import("./ui/api").AcpConfigOption[] = archivedOptions.map((o) => ({ ...o }));
  const api = makeBaseApi({
    settingsGet: async () => backendSettings("pi"),
    sessions: async () => ({ sessions: [acpHydrated, acpLegacy, piSession], total: 3, hasMore: false, offset: 0, limit: 50 }),
    history: async (_file, _limit, archive) => {
      if (archive?.includes("acp-hydrated")) {
        return {
          sessionId: "acp-hydrated",
          cwd: "C:\\work\\alpha",
          items: [{ id: "u1", kind: "user", text: "你好" }],
          total: 1,
          start: 0,
          hasMore: false,
          acpState: {
            model: acpModels[0],
            models: acpModels,
            thinkingLevel: "high",
            configOptions: archivedOptions,
          },
        };
      }
      return {
        sessionId: archive ? "acp-legacy" : "pi-1",
        cwd: "C:\\work\\alpha",
        items: [{ id: "u1", kind: "user", text: "旧会话" }],
        total: 1,
        start: 0,
        hasMore: false,
      };
    },
    chatOpen: async (_projectId, _file, options) => {
      chatOpenCalls.push(options?.sessionId ?? options?.acpToolId ?? options?.backend ?? "");
      return {
        reused: false,
        engineId: 77,
        cursor: 0,
        models: acpModels,
        events: [],
        state: {
          status: "ready",
          streaming: false,
          sessionFile: null,
          sessionId: options?.sessionId ?? "acp-live",
          model: acpModels[0],
          thinkingLevel: "high",
          configOptions: liveOptions,
        },
      };
    },
    chatSetConfigOption: async (configId, value) => {
      configCalls.push({ id: configId, value });
      liveOptions = liveOptions.map((o) => (o.id === configId ? { ...o, currentValue: value } : o));
      return {
        ok: true,
        models: acpModels,
        state: {
          status: "ready",
          streaming: false,
          sessionFile: null,
          sessionId: "acp-hydrated",
          model: acpModels[0],
          thinkingLevel: "high",
          configOptions: liveOptions,
        },
      };
    },
  });

  const wb = createWorkbench(api);
  try {
    await bootWorkbench(wb);
    // 初始在 pi 首页，使用 pi 目录
    expect(wb.chat.models().map((m) => m.id)).toEqual(["deepseek-v4", "gpt-5.4"]);

    // 1. 切到带 acpState 的 ACP 会话：无需启动进程即可还原自身模型、思考和预设，且不出现 pi 模型
    wb.selectSession("acp-hydrated");
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(chatOpenCalls).toEqual([]);
    expect(wb.chat.model()?.id).toBe("claude-sonnet-4-6");
    expect(wb.chat.models().map((m) => m.id)).toEqual(["claude-sonnet-4-6", "claude-opus-4-6"]);
    expect(wb.chat.thinkingLevel()).toBe("high");
    expect(wb.chat.configOptions().find((o) => o.id === "mode")?.currentValue).toBe("code");

    // 2. 在未启动运行时修改预设：先乐观更新，自动启动 ACP 运行时并把修改同步给后端
    await wb.setConfigOption("mode", "plan");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(chatOpenCalls).toEqual(["acp-hydrated"]);
    expect(configCalls).toEqual([{ id: "mode", value: "plan" }]);
    expect(wb.chat.configOptions().find((o) => o.id === "mode")?.currentValue).toBe("plan");

    // 3. 切回 pi 会话：恢复 pi 模型目录并清空 ACP configOptions
    wb.selectSession("pi-1");
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(wb.chat.models().map((m) => m.id)).toEqual(["deepseek-v4", "gpt-5.4"]);
    expect(wb.chat.configOptions()).toEqual([]);

    // 4. 缺少 acpState 的旧归档也只读浏览；用户输入时才启动并补齐模型与预设。
    wb.selectSession("acp-legacy");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(chatOpenCalls).toEqual(["acp-hydrated"]);
    expect(wb.chat.model()?.id).toBe(acpLegacy.model);
    expect(wb.chat.models()).toEqual([]);
    expect(wb.chat.thinkingLevel()).toBe("");
    expect(wb.chat.configOptions()).toEqual([]);
    wb.warmupEngine();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(chatOpenCalls).toEqual(["acp-hydrated", "acp-legacy"]);
    expect(wb.chat.models().map((m) => m.id)).toEqual(["claude-sonnet-4-6", "claude-opus-4-6"]);
    expect(wb.chat.configOptions().some((o) => o.id === "mode")).toBe(true);
  } finally {
    wb.goHome();
  }
});

test("项目行运行状态点紧跟项目名称右侧，长名称截断时仍可见且不遮挡操作按钮", async () => {
  const app = await open("./testing/SidebarProjectStatusPreview.tsx", {
    width: 380,
    height: 520,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitFor("id:project-live-dot-p-short");
  await app.waitFor("id:project-live-dot-p-local-pinned");
  await app.waitFor("id:project-live-dot-p-long");

  const shortName = app.layout("pideck-nsh")!;
  const shortDot = app.layout("id:project-live-dot-p-short")!;
  const shortPlus = app.layout("label:在 pideck-nsh 新建会话")!;
  expect(shortDot.x).toBeGreaterThanOrEqual(shortName.x + shortName.width);
  expect(shortDot.x - (shortName.x + shortName.width)).toBeLessThanOrEqual(10);
  expect(shortPlus.x - (shortDot.x + shortDot.width)).toBeGreaterThan(24);

  const localName = app.layout("alpha-local")!;
  const localDot = app.layout("id:project-live-dot-p-local-pinned")!;
  const localPlus = app.layout("label:在 alpha-local 新建会话")!;
  expect(localDot.x).toBeGreaterThanOrEqual(localName.x + localName.width);
  expect(localDot.x - (localName.x + localName.width)).toBeLessThanOrEqual(10);
  expect(localDot.x + localDot.width).toBeLessThan(localPlus.x);

  const longName = app.layout("very-long-workspace-repository-name-overflow-check")!;
  const longDot = app.layout("id:project-live-dot-p-long")!;
  const longPlus = app.layout("label:在 very-long-workspace-repository-name-overflow-check 新建会话")!;
  expect(longDot.width).toBeGreaterThanOrEqual(5);
  expect(longDot.x).toBeGreaterThanOrEqual(longName.x + longName.width - 1);
  expect(longDot.x + longDot.width).toBeLessThan(longPlus.x);
});
