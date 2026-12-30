import { expect, open, test } from "nsh/test";
import {
  coreApi,
  type ChatEvent,
  type ChatPollResponse,
  type ChatState,
  type HistoryItem,
  type ModelCatalogResponse,
  type PideckApi,
  type Project,
  type ProjectsResponse,
  type Session,
  type SettingsResponse,
} from "./ui/api";
import {
  addGoalStep,
  buildGoalPrompt,
  computeGoalProgress,
  createSessionGoal,
  extractLastAssistantText,
  formatStepsText,
  goalElapsedMs,
  hydrateLoadedGoal,
  parseGoalOutcome,
  parseGoalSlashCommand,
  parseStepsText,
  removeGoalStep,
  stripFencedCodeBlocks,
  toggleGoalStep,
  transitionGoalComplete,
  transitionGoalOnTurnComplete,
  transitionGoalPause,
  transitionGoalRestart,
  transitionGoalResume,
  updateSessionGoalConfig,
  type SessionGoal,
} from "./ui/goalMode";
import { createWorkbench, type Workbench } from "./ui/workbench";

function makeProject(id = "p1", name = "Alpha"): Project {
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
    sessionCount: 1,
    activeSessionCount: 0,
  };
}

function makeSession(id = "s1", projectId = "p1"): Session {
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
    model: "deepseek-v4",
    provider: "deepseek",
  };
}

const sampleCatalog: ModelCatalogResponse = {
  models: [
    { id: "deepseek-v4", provider: "deepseek", name: "DeepSeek V4", reasoning: true, supportsImages: true },
  ],
  thinkingLevels: ["off", "low", "medium", "high"],
  defaultModel: { id: "deepseek-v4", provider: "deepseek", name: "DeepSeek V4", reasoning: true, supportsImages: true },
  defaultThinkingLevel: "medium",
  syncedAt: 1_700_000_000_000,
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

async function waitUntil(predicate: () => boolean, timeoutMs = 4000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function bootWorkbench(wb: Workbench) {
  wb.drawerOpen.set(false);
  wb.refresh();
  await waitUntil(() => wb.projects().length > 0, 2000, "projects loaded");
  await new Promise((resolve) => setTimeout(resolve, 20));
}

interface MockTurnPlan {
  reply?: string;
  hold?: boolean;
  omitSettled?: boolean;
}

function createGoalTestHarness(options: {
  initialGoals?: Record<string, SessionGoal>;
  turnPlans?: MockTurnPlan[];
  openSessionId?: string;
} = {}) {
  const persisted: Record<string, SessionGoal> = { ...(options.initialGoals ?? {}) };
  const setCalls: Array<{ sessionId: string; status: SessionGoal["status"]; turns: number }> = [];
  const deleteCalls: string[] = [];
  const sentMessages: string[] = [];
  const history: HistoryItem[] = [];
  let abortCalls = 0;

  let events: ChatEvent[] = [];
  let state: ChatState = { status: "ready", streaming: false, sessionFile: "s1.jsonl", sessionId: options.openSessionId ?? "s1" };
  let turnIndex = 0;
  let heldTurn: { id: string; resolveAbort: () => void; resolveComplete: (reply: string) => void } | null = null;

  const projectsResponse: ProjectsResponse = {
    schemaVersion: 1,
    revision: 1,
    sessionTotal: 1,
    projects: [makeProject("p1", "Alpha")],
    groups: [],
    pinnedSessions: [],
    lastSelectedProjectId: "p1",
    expandedProjectIds: ["p1"],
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
    sessions: async () => ({ sessions: [makeSession("s1", "p1")], total: 1 }),
    history: async (file) => ({ sessionId: file, cwd: "C:\\work\\p1", items: history.slice(), total: history.length, start: 0, hasMore: false }),
    settingsGet: async () => baseSettings,
    saveSidebarState: async () => ({ ok: true }),
    indexStatus: async () => ({
      ready: true,
      indexing: false,
      total: 1,
      indexed: 1,
      errors: 0,
      startedAt: 900,
      finishedAt: 1000,
    }),
    modelCatalog: async () => sampleCatalog,
    modelCatalogSync: async () => sampleCatalog,
    chatRuntimes: async () => ({ runtimes: [], activeRuntimeId: null, maxRuntimes: 4 }),
    chatOpen: async (_projectId, file) => {
      events = [];
      state = {
        status: "ready",
        streaming: false,
        sessionFile: file ?? `${options.openSessionId ?? "s-new"}.jsonl`,
        sessionId: file ? "s1" : (options.openSessionId ?? "s-new"),
      };
      return {
        reused: false,
        engineId: 1,
        runtimeId: 1,
        cursor: 0,
        models: sampleCatalog.models,
        events: [],
        state: { ...state },
      };
    },
    chatPoll: async (since): Promise<ChatPollResponse> => ({
      cursor: events.length,
      events: events.slice(since),
      skipped: false,
      state: { ...state },
      models: sampleCatalog.models,
    }),
    chatSend: async (message) => {
      sentMessages.push(message);
      const currentIdx = turnIndex++;
      const plan = options.turnPlans?.[currentIdx] ?? { reply: `普通推进第 ${currentIdx + 1} 轮` };
      const msgId = `a-${currentIdx + 1}`;
      if (plan.hold) {
        state = { ...state, status: "streaming", streaming: true };
        events = [
          ...events,
          { kind: "user_message", id: `u-${currentIdx + 1}`, text: message },
          { kind: "assistant_start", id: msgId },
          { kind: "text_delta", delta: "正在执行耗时步骤…" },
        ];
        heldTurn = {
          id: msgId,
          resolveAbort: () => {
            state = { ...state, status: "ready", streaming: false };
            events = [
              ...events,
              { kind: "assistant_end", id: msgId, blocks: [{ type: "text", text: "正在执行耗时步骤…" }], stopReason: "aborted" },
              { kind: "settled", aborted: true },
            ];
            heldTurn = null;
          },
          resolveComplete: (reply: string) => {
            state = { ...state, status: "ready", streaming: false };
            events = [
              ...events,
              { kind: "text_delta", delta: reply },
              { kind: "assistant_end", id: msgId, blocks: [{ type: "text", text: reply }], stopReason: "stop" },
              { kind: "settled", aborted: false },
            ];
            heldTurn = null;
          },
        };
        return { ok: true };
      }

      const reply = plan.reply ?? `第 ${currentIdx + 1} 轮完成`;
      state = { ...state, status: "ready", streaming: false };
      events = [
        ...events,
        { kind: "user_message", id: `u-${currentIdx + 1}`, text: message },
        { kind: "assistant_start", id: msgId },
        { kind: "text_delta", delta: reply },
        { kind: "assistant_end", id: msgId, blocks: [{ type: "text", text: reply }], stopReason: "stop" },
      ];
      if (!plan.omitSettled) events.push({ kind: "settled", aborted: false });
      return { ok: true };
    },
    chatAbort: async () => {
      abortCalls += 1;
      if (heldTurn) {
        const current = heldTurn;
        setTimeout(() => current.resolveAbort(), 10);
      }
      return { ok: true };
    },
    chatClose: async () => ({ ok: true }),
    sessionGoals: async () => ({ goals: { ...persisted } }),
    setSessionGoal: async (sessionId, goal) => {
      persisted[sessionId] = goal;
      setCalls.push({ sessionId, status: goal.status, turns: goal.turns });
      return { ok: true };
    },
    deleteSessionGoal: async (sessionId) => {
      delete persisted[sessionId];
      deleteCalls.push(sessionId);
      return { ok: true };
    },
  };

  const wb = createWorkbench(api);
  return {
    wb,
    persisted,
    setCalls,
    deleteCalls,
    sentMessages,
    history,
    getAbortCalls: () => abortCalls,
    completeHeldTurn: (reply: string) => heldTurn?.resolveComplete(reply),
  };
}

// ── 1. goalMode.ts 纯状态机与协议解析单元测试 ─────────────────────────────────

test("步骤解析与格式化支持勾选标记、序号、去重与空白清理", () => {
  const steps = parseStepsText(
    [
      "- [x] 排查登录接口异常",
      "2. [ ] 补充单元测试",
      "* 排查登录接口异常",
      "• [✓] 更新文档",
      "",
    ].join("\n"),
    1000,
  );
  expect(steps.length).toBe(3);
  expect(steps[0].done).toBe(true);
  expect(steps[0].text).toBe("排查登录接口异常");
  expect(steps[1].done).toBe(false);
  expect(steps[1].text).toBe("补充单元测试");
  expect(steps[2].done).toBe(true);
  expect(steps[2].text).toBe("更新文档");

  expect(formatStepsText(steps)).toBe(
    "- [x] 排查登录接口异常\n- [ ] 补充单元测试\n- [x] 更新文档",
  );
});

test("parseGoalOutcome 解析进度、步骤、完成与阻塞，并忽略代码块内的示例标记", () => {
  const existing = parseStepsText("- [ ] 第一步\n- [ ] 第二步", 1000);

  // 代码块中的 GOAL_COMPLETE / GOAL_BLOCKED 不能误触发
  const codeBlockReply = [
    "下面是协议文档说明：",
    "```md",
    "GOAL_COMPLETE: 不要误触发",
    "GOAL_BLOCKED: 也不要误触发",
    "```",
    "实际仍在推进中。",
    "GOAL_PROGRESS: 已阅读核心模块",
    "GOAL_STEPS:",
    "- [x] 第一步",
    "- [ ] 第二步",
  ].join("\n");
  expect(stripFencedCodeBlocks(codeBlockReply).includes("不要误触发")).toBe(false);
  const progressOut = parseGoalOutcome(codeBlockReply, existing, 2000);
  expect(progressOut.kind).toBe("continue");
  expect(progressOut.progressNote).toBe("已阅读核心模块");
  expect(progressOut.steps?.[0].id).toBe(existing[0].id);
  expect(progressOut.steps?.[0].done).toBe(true);
  expect(progressOut.steps?.[1].done).toBe(false);

  // 正常完成
  const doneOut = parseGoalOutcome("已全部验证通过。\nGOAL_COMPLETE: 核心功能与测试均已通过", progressOut.steps!, 3000);
  expect(doneOut.kind).toBe("complete");
  expect(doneOut.summary).toBe("核心功能与测试均已通过");
  expect(doneOut.steps?.every((s) => s.done)).toBe(true);

  // 正常阻塞
  const blockedOut = parseGoalOutcome("需要生产环境变量。\nGOAL_BLOCKED: 请提供测试环境 API Key", existing, 4000);
  expect(blockedOut.kind).toBe("blocked");
  expect(blockedOut.blockedReason).toBe("请提供测试环境 API Key");
});

test("状态流转覆盖暂停/恢复/重启/上限/完成、耗时冻结及重启降级", () => {
  let goal = createSessionGoal({
    goal: "交付目标模式",
    criteria: "所有测试通过",
    steps: ["- [ ] 实现状态机", "- [ ] 实现界面"],
    maxTurns: 2,
    now: 1_000,
  });
  expect(goal.status).toBe("active");
  expect(computeGoalProgress(goal).percent).toBe(0);
  expect(buildGoalPrompt(goal, "start")).toContain("[目标模式 · 第 1/2 轮]");

  // 第 1 轮推进
  const turn1 = transitionGoalOnTurnComplete(
    goal,
    "已完成状态机。\nGOAL_PROGRESS: 状态机完成\nGOAL_STEPS:\n- [x] 实现状态机\n- [ ] 实现界面",
    11_000,
  );
  goal = turn1.goal;
  expect(goal.status).toBe("active");
  expect(goal.turns).toBe(1);
  expect(computeGoalProgress(goal).percent).toBe(50);
  expect(goalElapsedMs(goal, 16_000)).toBe(15_000);

  // 暂停冻结耗时
  goal = transitionGoalPause(goal, "手动暂停", 16_000);
  expect(goal.status).toBe("paused");
  expect(goal.elapsedMs).toBe(15_000);
  expect(goalElapsedMs(goal, 50_000)).toBe(15_000);

  // 恢复继续
  goal = transitionGoalResume(goal, undefined, 50_000);
  expect(goal.status).toBe("active");
  expect(goalElapsedMs(goal, 55_000)).toBe(20_000);

  // 第 2 轮触发 maxTurns=2 上限
  const turn2 = transitionGoalOnTurnComplete(goal, "仍在优化细节", 60_000);
  goal = turn2.goal;
  expect(goal.status).toBe("limit_reached");
  expect(goal.turns).toBe(2);
  expect(goal.elapsedMs).toBe(25_000);

  // 追加 5 轮并恢复
  goal = transitionGoalResume(goal, 5, 70_000);
  expect(goal.status).toBe("active");
  expect(goal.maxTurns).toBe(7);

  // 应用重启加载持久化：active 自动安全降级为 paused，且保留累计耗时
  const hydrated = hydrateLoadedGoal(
    { ...goal, updatedAt: 80_000 },
    100_000,
  );
  expect(hydrated?.status).toBe("paused");
  expect(hydrated?.elapsedMs).toBe(35_000);
  expect(hydrated?.history.at(-1)?.kind).toBe("paused");

  // 编辑配置、增删改步骤、重新开始与手动完成
  goal = updateSessionGoalConfig(goal, { goal: "交付目标模式 v2", maxTurns: 10 }, 81_000);
  goal = addGoalStep(goal, "运行视觉截图复验", 82_000);
  expect(goal.steps.length).toBe(3);
  const addedId = goal.steps[2].id;
  goal = toggleGoalStep(goal, addedId, 83_000);
  expect(goal.steps[2].done).toBe(true);
  goal = removeGoalStep(goal, addedId, 84_000);
  expect(goal.steps.length).toBe(2);

  goal = transitionGoalRestart(goal, 90_000);
  expect(goal.status).toBe("active");
  expect(goal.turns).toBe(0);
  expect(goal.elapsedMs).toBe(0);
  expect(goal.steps.every((s) => !s.done)).toBe(true);

  goal = transitionGoalComplete(goal, "全部收尾完成", 95_000);
  expect(goal.status).toBe("completed");
  expect(computeGoalProgress(goal).percent).toBe(100);
  expect(goal.steps.every((s) => s.done)).toBe(true);
});

test("parseGoalSlashCommand 与 extractLastAssistantText 兼容中英文与空值", () => {
  expect(parseGoalSlashCommand("/goal")).toEqual({ action: "open" });
  expect(parseGoalSlashCommand("/goal 修复登录问题")).toEqual({ action: "start", goal: "修复登录问题" });
  expect(parseGoalSlashCommand("/goal pause")).toEqual({ action: "pause" });
  expect(parseGoalSlashCommand("/goal 暂停")).toEqual({ action: "pause" });
  expect(parseGoalSlashCommand("/goal resume")).toEqual({ action: "resume" });
  expect(parseGoalSlashCommand("/goal 继续")).toEqual({ action: "resume" });
  expect(parseGoalSlashCommand("/goal restart")).toEqual({ action: "restart" });
  expect(parseGoalSlashCommand("/goal 重新开始")).toEqual({ action: "restart" });
  expect(parseGoalSlashCommand("/goal done 已通过测试")).toEqual({ action: "complete", summary: "已通过测试" });
  expect(parseGoalSlashCommand("/goal 完成")).toEqual({ action: "complete", summary: undefined });
  expect(parseGoalSlashCommand("/goal clear")).toEqual({ action: "clear" });
  expect(parseGoalSlashCommand("/goal 状态")).toEqual({ action: "status" });
  expect(parseGoalSlashCommand("普通消息")).toBe(null);

  expect(
    extractLastAssistantText([
      { kind: "user", text: "hi" },
      { kind: "assistant", blocks: [{ type: "thinking", text: "hmm" }, { type: "text", text: "第一段" }, { type: "text", text: "第二段" }] },
    ]),
  ).toBe("第一段\n第二段");
});

// ── 2. Workbench 端到端编排测试 ──────────────────────────────────────────────

test("目标模式自动推进多轮，并在收到 GOAL_COMPLETE 时自动结束且停止继续发送", async () => {
  const h = createGoalTestHarness({
    turnPlans: [
      {
        reply: [
          "已定位根因。",
          "GOAL_PROGRESS: 已定位根因，准备编写修复",
          "GOAL_STEPS:",
          "- [x] 定位问题根因",
          "- [ ] 实现修复并验证",
        ].join("\n"),
      },
      {
        reply: [
          "修复已完成并通过验证。",
          "GOAL_STEPS:",
          "- [x] 定位问题根因",
          "- [x] 实现修复并验证",
          "GOAL_COMPLETE: 问题已修复且验证全部通过",
        ].join("\n"),
      },
    ],
  });

  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.selectedSessionId() === "s1");

    await h.wb.startGoal({
      goal: "修复核心问题并验证",
      criteria: "测试全绿",
      steps: ["- [ ] 定位问题根因", "- [ ] 实现修复并验证"],
      maxTurns: 5,
    });

    await waitUntil(() => h.wb.currentGoal()?.status === "completed", 5000, "goal auto-completed");

    const goal = h.wb.currentGoal()!;
    expect(goal.turns).toBe(2);
    expect(goal.completionSummary).toBe("问题已修复且验证全部通过");
    expect(goal.steps.every((s) => s.done)).toBe(true);
    expect(h.sentMessages.length).toBe(2);
    expect(h.sentMessages[0]).toContain("[目标模式 · 第 1/5 轮]");
    expect(h.sentMessages[1]).toContain("[目标模式 · 自动继续 · 第 2/5 轮]");
    expect(h.persisted["s1"]?.status).toBe("completed");

    // 确认结束后不会再额外续发第 3 轮
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(h.sentMessages.length).toBe(2);
  } finally {
    h.wb.goHome();
  }
});

test("后台完成后切回，从历史补结算一次，忽略旧目标和未结束的回复", async () => {
  const h = createGoalTestHarness({ turnPlans: [{ hold: true }] });
  try {
    await bootWorkbench(h.wb);
    const reopen = async () => {
      h.wb.goHome();
      h.wb.selectSession("s1");
      await waitUntil(() => h.wb.historyStatus() === "ready");
    };
    await reopen();
    await h.wb.startGoal({ goal: "做一下快捷回复功能" });
    await waitUntil(() => h.wb.chat.streaming());
    h.wb.goHome();
    const started = h.persisted.s1.startedAt;
    const reply = "验证通过。\nGOAL_COMPLETE: 快捷回复已实现";
    h.completeHeldTurn(reply);
    h.history.push(
      { kind: "user", id: "u1", text: h.sentMessages[0], timestamp: started - 5000 },
      { kind: "assistant", id: "a1", blocks: [{ type: "text", text: reply }], stopReason: "stop" },
    );
    await reopen();
    expect(h.wb.currentGoal()?.status).toBe("active");
    h.history[0].timestamp = started + 1;
    h.history[1].stopReason = "toolUse";
    await reopen();
    expect(h.wb.currentGoal()?.status).toBe("active");
    h.history[1].stopReason = "stop";
    await reopen();
    expect(h.wb.currentGoal()?.status).toBe("completed");
    expect(h.persisted.s1.completionSummary).toBe("快捷回复已实现");
    await reopen();
    expect(h.wb.currentGoal()?.turns).toBe(1);
    expect(h.setCalls.filter((call) => call.status === "completed").length).toBe(1);
    expect(h.sentMessages.length).toBe(1);
  } finally {
    h.wb.goHome();
  }
});

test("后台运行时转为就绪时直接结束对应目标，不用切回或再次发送", async () => {
  const h = createGoalTestHarness({ turnPlans: [{ hold: true }] });
  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.historyStatus() === "ready");
    let streaming = true;
    h.wb.api.chatRuntimes = async () => ({ runtimes: [{
      runtimeId: 1, backend: "pi", projectId: "p1", sessionId: "s1", sessionFile: "s1.jsonl",
      status: streaming ? "streaming" : "ready", streaming,
    }] });
    await h.wb.startGoal({ goal: "做一下快捷回复功能" });
    await waitUntil(() => h.wb.chat.streaming() && !!h.wb.runtimes()[0]?.streaming);
    h.wb.goHome();
    const reply = "GOAL_COMPLETE: 快捷回复已实现";
    h.completeHeldTurn(reply);
    h.history.push(
      { kind: "user", id: "u1", text: h.sentMessages[0], timestamp: Date.now() },
      { kind: "assistant", id: "a1", blocks: [{ type: "text", text: reply }], stopReason: "stop" },
    );
    streaming = false;
    await waitUntil(() => h.wb.goalForSession("s1")?.status === "completed", 2200, "background completion");
    expect(h.wb.view()).toBe("home");
    expect(h.wb.toast()?.target).toEqual({ projectId: "p1", sessionId: "s1" });
    expect(h.wb.toast()?.tone).toBe("success");
    expect(h.persisted.s1.turns).toBe(1);
    expect(h.sentMessages.length).toBe(1);
  } finally {
    h.wb.api.chatRuntimes = async () => ({ runtimes: [] });
    h.wb.goHome();
  }
});

test("缺少 settled 时按最终回复续跑，迟到的结算不重复计轮，阻塞原因仍可见", async () => {
  const h = createGoalTestHarness({ turnPlans: [
    { reply: "GOAL_PROGRESS: 已定位", omitSettled: true },
    { reply: "GOAL_BLOCKED: 请确认发布渠道", omitSettled: true },
  ] });
  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.historyStatus() === "ready");
    await h.wb.startGoal({ goal: "发布新版", maxTurns: 2 });
    await waitUntil(() => h.wb.currentGoal()?.turns === 1, 1500, "first reply");
    const poll = h.wb.api.chatPoll;
    h.wb.api.chatPoll = async (...args) => {
      h.wb.api.chatPoll = poll;
      const res = await poll(...args);
      res.events.push({ kind: "settled", aborted: false });
      return res;
    };
    await waitUntil(() => h.wb.currentGoal()?.status === "blocked", 2000, "second reply");
    expect(h.persisted.s1.blockedReason).toBe("请确认发布渠道");
    expect(h.persisted.s1.turns).toBe(2);
    expect(h.sentMessages.length).toBe(2);
  } finally {
    h.wb.goHome();
  }
});

test("结算时仍在压缩，恢复就绪后只续发一次", async () => {
  const h = createGoalTestHarness({ turnPlans: [{ reply: "已检查" }, { reply: "GOAL_COMPLETE: 已修复" }] });
  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.historyStatus() === "ready");
    let compacting = true;
    const poll = h.wb.api.chatPoll;
    h.wb.api.chatPoll = async (...args) => {
      const res = await poll(...args);
      res.state.compacting = compacting;
      return res;
    };
    await h.wb.startGoal({ goal: "修复登录" });
    await waitUntil(() => h.wb.chat.compacting());
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(h.sentMessages.length).toBe(1);
    compacting = false;
    await waitUntil(() => h.wb.currentGoal()?.status === "completed", 2200, "continue after compact");
    expect(h.sentMessages.length).toBe(2);
  } finally {
    h.wb.goHome();
  }
});

test("结算与重试状态重叠，下一次就绪快照仍会续跑", async () => {
  const h = createGoalTestHarness({ turnPlans: [{ reply: "已检查" }, { reply: "GOAL_COMPLETE: 已修复" }] });
  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.historyStatus() === "ready");
    const poll = h.wb.api.chatPoll;
    h.wb.api.chatPoll = async (...args) => {
      const res = await poll(...args);
      if (res.events.length && h.sentMessages.length === 1) {
        res.state.retry = { attempt: 1, maxAttempts: 2, delayMs: 50, errorMessage: "稍后重试" };
      }
      return res;
    };
    await h.wb.startGoal({ goal: "修复登录" });
    await waitUntil(() => h.wb.currentGoal()?.status === "completed", 2400, "ready after retry");
    expect(h.sentMessages.length).toBe(2);
  } finally {
    h.wb.goHome();
  }
});

test("续发前切走，原目标保留暂停原因且不向其他会话发送", async () => {
  const h = createGoalTestHarness();
  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.historyStatus() === "ready");
    await h.wb.startGoal({ goal: "修复登录" });
    await waitUntil(() => h.wb.currentGoal()?.turns === 1);
    h.wb.goHome();
    expect(h.persisted.s1.status).toBe("paused");
    expect(h.persisted.s1.progressNote).toContain("切换会话");
    expect(h.sentMessages.length).toBe(1);
  } finally {
    h.wb.goHome();
  }
});

test("流式错误的具体原因保留在暂停提示与目标历史", async () => {
  const h = createGoalTestHarness();
  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.historyStatus() === "ready");
    const poll = h.wb.api.chatPoll;
    h.wb.api.chatPoll = async (...args) => {
      const res = await poll(...args);
      if (res.events.length) res.events = [{ kind: "stream_error", error: "模型额度不足" }, { kind: "settled", aborted: true }];
      return res;
    };
    await h.wb.startGoal({ goal: "修复登录" });
    await waitUntil(() => h.wb.currentGoal()?.status === "paused");
    expect(h.persisted.s1.progressNote).toContain("模型额度不足");
    expect(h.persisted.s1.history.slice(-1)[0].note).toContain("模型额度不足");
    expect(h.sentMessages.length).toBe(1);
  } finally {
    h.wb.goHome();
  }
});

test("收到最终回复且运行时已就绪，缺少 settled 也停止目标，不续发", async () => {
  const h = createGoalTestHarness({ turnPlans: [{ reply: "GOAL_COMPLETE: 快捷回复已实现", omitSettled: true }] });
  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.historyStatus() === "ready");
    await h.wb.startGoal({ goal: "做一下快捷回复功能" });
    await waitUntil(() => h.wb.timeline().some((m) => m.kind === "assistant" && !m.streaming));
    expect(h.wb.currentGoal()?.status).toBe("completed");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(h.sentMessages.length).toBe(1);
    expect(h.persisted.s1.turns).toBe(1);
  } finally {
    h.wb.goHome();
  }
});

test("运行中暂停、继续与流式期间重新开始（含中止竞态）均正常工作", async () => {
  const h = createGoalTestHarness({
    turnPlans: [
      { hold: true }, // 第 1 轮卡住，用于测试运行中 pauseGoal
      { hold: true }, // resumeGoal 后卡住，用于测试流式期间 restartGoal 竞态
      { reply: "重新从头执行并完成。\nGOAL_COMPLETE: 重启后顺利达成目标" },
    ],
  });

  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.selectedSessionId() === "s1");

    await h.wb.startGoal({ goal: "测试暂停与重启", maxTurns: 6 });
    await waitUntil(() => h.wb.chat.streaming(), 3000, "turn 1 streaming");

    // 1) 运行中暂停：应触发 abort 并将状态置为 paused
    await h.wb.pauseGoal();
    await waitUntil(() => !h.wb.chat.streaming() && h.wb.currentGoal()?.status === "paused", 3000, "paused");
    expect(h.getAbortCalls()).toBe(1);

    // 2) 恢复继续：启动第 2 次发送
    await h.wb.resumeGoal();
    await waitUntil(() => h.sentMessages.length === 2 && h.wb.chat.streaming(), 3000, "turn 2 streaming");

    // 3) 流式期间直接重新开始：应先 abort，然后在 settled 后自动以 restart 模式启动新的一轮并完成
    await h.wb.restartGoal();
    await waitUntil(() => h.wb.currentGoal()?.status === "completed", 5000, "completed after mid-stream restart");

    expect(h.getAbortCalls()).toBe(2);
    expect(h.sentMessages.length).toBe(3);
    expect(h.sentMessages[2]).toContain("[目标模式 · 重新开始 · 第 1/6 轮]");
    expect(h.wb.currentGoal()?.turns).toBe(1);
    expect(h.wb.currentGoal()?.completionSummary).toBe("重启后顺利达成目标");
  } finally {
    h.wb.goHome();
  }
});

test("GOAL_BLOCKED 暂停等待用户输入，用户手动回复后自动恢复并推进到完成", async () => {
  const h = createGoalTestHarness({
    turnPlans: [
      { reply: "需要先确认部署区域。\nGOAL_BLOCKED: 请确认目标是 staging 还是 prod" },
      { reply: "收到，按 staging 执行并全部完成。\nGOAL_COMPLETE: 已完成 staging 部署验证" },
    ],
  });

  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.selectedSessionId() === "s1");

    await h.wb.startGoal({ goal: "完成环境部署", maxTurns: 5 });
    await waitUntil(() => h.wb.currentGoal()?.status === "blocked", 4000, "goal blocked");
    expect(h.wb.currentGoal()?.blockedReason).toBe("请确认目标是 staging 还是 prod");
    expect(h.wb.toast()?.target?.sessionId).toBe("s1");
    expect(h.wb.toast()?.tone).toBe("danger");

    // 用户直接回复解除阻塞
    h.wb.draft.set("使用 staging 环境继续");
    await h.wb.send();

    await waitUntil(() => h.wb.currentGoal()?.status === "completed", 4000, "goal completed after unblock");
    expect(h.wb.currentGoal()?.completionSummary).toBe("已完成 staging 部署验证");
    expect(h.sentMessages.length).toBe(2);
  } finally {
    h.wb.goHome();
  }
});

test("触达轮次上限后自动暂停，追加轮数继续推进，且支持 /goal 斜杠命令全链路", async () => {
  const h = createGoalTestHarness({
    turnPlans: [
      { reply: "先完成前半部分。\nGOAL_PROGRESS: 完成 50%" },
      { reply: "已全部完成。\nGOAL_COMPLETE: 追加轮数后完成" },
    ],
  });

  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.selectedSessionId() === "s1");

    await h.wb.startGoal({ goal: "受限轮次验证", maxTurns: 1 });
    await waitUntil(() => h.wb.currentGoal()?.status === "limit_reached", 4000, "limit reached");
    expect(h.wb.currentGoal()?.turns).toBe(1);

    // 追加 3 轮继续
    await h.wb.resumeGoal(3);
    await waitUntil(() => h.wb.currentGoal()?.status === "completed", 4000, "completed after extending limit");
    expect(h.wb.currentGoal()?.maxTurns).toBe(4);
    expect(h.wb.currentGoal()?.turns).toBe(2);

    // /goal clear 清除目标
    h.wb.draft.set("/goal clear");
    await h.wb.send();
    expect(h.wb.currentGoal()).toBe(null);
    expect(h.deleteCalls).toContain("s1");

    // /goal <文本> 直接开启 + /goal pause + /goal done
    h.wb.draft.set("/goal 用斜杠命令新建目标");
    await h.wb.send();
    await waitUntil(() => h.wb.currentGoal()?.goal === "用斜杠命令新建目标", 3000, "slash goal started");

    h.wb.draft.set("/goal pause");
    await h.wb.send();
    expect(h.wb.currentGoal()?.status).toBe("paused");

    h.wb.draft.set("/goal done 斜杠手动收尾");
    await h.wb.send();
    expect(h.wb.currentGoal()?.status).toBe("completed");
    expect(h.wb.currentGoal()?.completionSummary).toBe("斜杠手动收尾");
  } finally {
    h.wb.goHome();
  }
});

test("新会话草稿阶段启动目标时，自动从 draft 迁移持久化到真实 sessionId", async () => {
  const h = createGoalTestHarness({
    openSessionId: "s-brand-new",
    turnPlans: [{ reply: "新会话直接完成。\nGOAL_COMPLETE: 新会话目标达成" }],
  });

  try {
    await bootWorkbench(h.wb);
    await h.wb.startNewSession();
    expect(h.wb.view()).toBe("new");
    expect(h.wb.selectedSessionId()).toBe(null);

    await h.wb.startGoal({ goal: "在新会话里直接设置目标", maxTurns: 3 });
    await waitUntil(() => h.wb.currentGoal()?.status === "completed", 4000, "new session goal completed");

    expect(h.wb.selectedSessionId()).toBe("s-brand-new");
    expect(h.wb.newSessionTitle()).toBe("在新会话里直接设置目标");
    expect(h.persisted["s-brand-new"]?.status).toBe("completed");
    expect(h.persisted["__draft__"]).toBe(undefined);
  } finally {
    h.wb.goHome();
  }
});

test("从持久化恢复时，重启前的 active 目标自动安全降级为 paused", async () => {
  const activeBeforeRestart = createSessionGoal({
    goal: "跨重启恢复的目标",
    steps: ["- [x] 已完成步骤", "- [ ] 待继续步骤"],
    now: 1_000,
  });
  activeBeforeRestart.turns = 2;
  activeBeforeRestart.updatedAt = 21_000;

  const h = createGoalTestHarness({
    initialGoals: { s1: activeBeforeRestart },
  });

  try {
    await bootWorkbench(h.wb);
    h.wb.selectSession("s1");
    await waitUntil(() => h.wb.currentGoal() !== null, 2000, "hydrated goal loaded");

    const restored = h.wb.currentGoal()!;
    expect(restored.status).toBe("paused");
    expect(restored.turns).toBe(2);
    expect(restored.steps.length).toBe(2);
    expect(h.sentMessages.length).toBe(0);
  } finally {
    h.wb.goHome();
  }
});

// ── 3. UI 渲染与交互端到端测试 ───────────────────────────────────────────────

test("目标模式完整 UI：目标横幅展示、展开步骤编辑、继续自动完成、重启与编辑弹窗", async () => {
  const app = await open("./testing/GoalModePreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });

  // 初始进入已暂停的 s-goal-main，展示横幅、状态、步骤计数与侧栏徽标
  await app.waitFor("id:goal-banner");
  expect(app.shows("id:goal-session-badge")).toBe(true);
  expect(app.texts()).toContain("目标已暂停");
  expect(app.texts()).toContain("2/4");
  expect(app.texts()).toContain("第 2/12 轮");
  expect(app.texts().some((t) => t.includes("完善目标模式的核心状态机"))).toBe(true);

  // 展开目标详情：显示验收标准、步骤清单与新增步骤输入框
  await app.press("label:展开目标详情");
  await app.waitFor("id:goal-details");
  expect(app.texts().some((t) => t.includes("验收标准：支持暂停、继续、重启"))).toBe(true);
  expect(app.texts().some((t) => t.includes("完善目标横幅与配置弹窗细节"))).toBe(true);

  // 点击步骤手动切换完成状态：2/4 -> 3/4 -> 2/4
  await app.press("label:切换步骤 完善目标横幅与配置弹窗细节");
  await app.waitUntil(() => app.texts().includes("3/4"));
  await app.press("label:切换步骤 完善目标横幅与配置弹窗细节");
  await app.waitUntil(() => app.texts().includes("2/4"));

  // 点击「编辑目标」打开配置弹窗并关闭
  await app.press("label:编辑目标");
  await app.waitUntil(() => app.texts().includes("编辑目标") && app.texts().includes("保存修改"));
  await app.press("label:取消");
  await app.waitUntil(() => !app.texts().includes("保存修改"), { timeout: 2000 });

  // 点击「继续」启动自动推进：2 轮后收到 GOAL_COMPLETE 自动结束
  await app.press("label:继续目标");
  await app.waitUntil(() => app.texts().includes("目标已完成"), { timeout: 6000 });
  expect(app.texts()).toContain("4/4");
  expect(app.texts().some((t) => t.includes("目标模式核心状态机、UI 展示与自动化测试已全部完成"))).toBe(true);

  // 切换到阻塞态会话，验证阻塞提醒横幅
  await app.press("发布脚本与生产秘钥核对");
  await app.waitUntil(() => app.texts().includes("目标已阻塞"), { timeout: 3000 });
  expect(app.texts().some((t) => t.includes("Canary 还是 Stable"))).toBe(true);
});
