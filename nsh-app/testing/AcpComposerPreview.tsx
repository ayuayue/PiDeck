import { effect, mount, signal, Text, View } from "nsh";
import { coreApi, type AcpConfigOption, type ChatState, type ModelInfo } from "../ui/api";
import { Composer } from "../ui/Composer";
import { BRIGHT_WHITE, DARK } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

const acpModels: ModelInfo[] = [
  { provider: "Claude Agent", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", reasoning: true },
  { provider: "Claude Agent", id: "claude-opus-4-6", name: "Claude Opus 4.6", reasoning: true, description: "x0.69 credits", rate: { rate: 0.69, was: 0.99 } },
  { provider: "Claude Agent", id: "claude-haiku-4-5", name: "Claude Haiku 4.5", reasoning: false, rate: { rate: 0, free: true } },
];

const piOnlyModels: ModelInfo[] = [
  { provider: "pi-relay", id: "pi-only-routing-group", name: "公益gpt · routing group", reasoning: true },
];

let currentOptions: AcpConfigOption[] = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "claude-sonnet-4-6",
    options: acpModels.map((m) => ({ value: m.id, name: m.name })),
  },
  {
    id: "thought_level",
    name: "Thinking",
    category: "thought_level",
    type: "select",
    currentValue: "medium",
    options: [
      { value: "off", name: "Off", description: "关闭深度思考" },
      { value: "medium", name: "Medium", description: "平衡思考深度与速度" },
      { value: "max", name: "Max", description: "最大推理预算" },
    ],
  },
  {
    id: "mode",
    name: "Mode",
    description: "选择代理执行模式",
    category: "mode",
    type: "select",
    currentValue: "code",
    options: [
      { value: "code", name: "Code", description: "直接编写与修改代码" },
      { value: "architect", name: "Architect", description: "先做架构规划，不直接落盘" },
      { value: "ask", name: "Ask", description: "只读分析与问答" },
    ],
  },
  {
    id: "permission_mode",
    name: "审批策略",
    description: "命令与文件写入审批方式",
    category: "permission",
    type: "select",
    currentValue: "ask",
    options: [
      { value: "ask", name: "每次询问", description: "危险操作前确认" },
      { value: "auto-edit", name: "自动写文件", description: "写文件自动放行" },
      { value: "bypass", name: "全自动", description: "无需人工审批" },
    ],
  },
  {
    id: "multitask",
    name: "多任务",
    type: "boolean",
    currentValue: false,
  },
  {
    id: "auto_approve_reads",
    name: "自动放行只读工具",
    description: "读取文件与搜索不弹窗确认",
    category: "safety",
    type: "boolean",
    currentValue: true,
    options: [],
  },
  {
    id: "codeMode",
    name: "工具调用模式",
    type: "select",
    currentValue: "off",
    options: [{ value: "off", name: "关闭" }, { value: "all", name: "全部" }],
    lockedReason: "首轮后不可修改",
  },
];

function makeState(): ChatState {
  const modelId = String(currentOptions.find((o) => o.id === "model")?.currentValue ?? "claude-sonnet-4-6");
  const model = acpModels.find((m) => m.id === modelId) ?? acpModels[0];
  const thinkingLevel = String(currentOptions.find((o) => o.id === "thought_level")?.currentValue ?? "");
  return {
    status: "ready",
    streaming: false,
    sessionFile: null,
    sessionId: "acp-demo-1",
    model,
    thinkingLevel,
    configOptions: currentOptions.map((o) => ({ ...o })),
  };
}

const wb = createWorkbench({
  ...coreApi,
  async info() {
    return {
      name: "PiDeck",
      version: "0.0.0-test",
      mode: "fixture",
      dataDir: "C:\\fixture\\data",
      stateDir: "C:\\fixture\\state",
      projectsFile: "C:\\fixture\\projects.json",
      catalogFile: "C:\\fixture\\catalog.json",
    };
  },
  async piStatus() {
    return {
      available: true,
      version: "0.0.0",
      command: "pi",
      agentDir: "C:\\fixture\\agent",
      error: null,
    };
  },
  async indexStatus() {
    return {
      ready: true,
      indexing: false,
      total: 1,
      indexed: 1,
      errors: 0,
      startedAt: Date.now(),
      finishedAt: Date.now(),
    };
  },
  async sessionsByIds() {
    return { total: 0, sessions: [] };
  },
  async saveSidebarState() {
    return { ok: true };
  },
  async chatRuntimes() {
    return { runtimes: [] };
  },
  async sessionGoals() {
    return { goals: {} };
  },
  async projectWatch() {
    return { filesKey: "", gitKey: "", sessionsKey: "", fileCount: 0, truncated: false };
  },
  async modelCatalog() {
    return {
      models: piOnlyModels,
      defaultModel: piOnlyModels[0],
      defaultThinkingLevel: "high",
      thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"],
      source: "fixture",
      syncedAt: Date.now(),
    };
  },
  async settingsGet() {
    return {
      settings: {
        language: "zh-CN",
        version: 1,
        defaultBackend: "pi",
        defaultAcpToolId: "acp-claude-agent",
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
        favoriteModels: [],
        defaultEditorId: "",
        editorOpenMode: "builtin",
        acpToolCount: 1,
        remoteControl: { enabled: false, port: 18790, lanAccess: false, token: "" },
        updateChannel: "stable",
        autoCheckUpdate: false,
        autoDownloadUpdate: false,
        customUpdateFeedUrl: "",
      },
      paths: {
        stateDir: "C:\\fixture",
        settingsFile: "C:\\fixture\\settings.json",
        workspaceFile: "C:\\fixture\\workspaces.json",
        indexFile: "C:\\fixture\\index.json",
        acpArchiveDir: "C:\\fixture\\acp",
        importCatalogFile: "C:\\fixture\\imports.json",
        importsDir: "C:\\fixture\\imports",
        legacyDataDir: "C:\\fixture\\legacy",
      },
      acp: {
        enabled: true,
        defaultBackend: "pi",
        defaultAcpToolId: "acp-claude-agent",
        tools: [
          {
            id: "acp-claude-agent",
            name: "Claude Agent",
            presetId: "claude-agent",
            enabled: true,
            protocol: "acp",
            command: "npx",
            args: ["-y", "@agentclientprotocol/claude-agent-acp"],
            permissionLevel: "ask",
            createdAt: 1,
            status: "installed",
            isDefault: true,
          },
        ],
      },
      presets: { presets: [] },
    };
  },
  async projects() {
    return {
      schemaVersion: 1,
      revision: 1,
      sessionTotal: 1,
      projects: [
        {
          id: "p1",
          name: "t6-front-proxy",
          kind: "local",
          path: "C:\\work\\t6-front-proxy",
          exists: true,
          environment: "native",
          pinned: false,
          sortOrder: 0,
          lastOpenedAt: Date.now(),
          sessionCount: 1,
          activeSessionCount: 1,
        },
      ],
      groups: [],
      pinnedSessions: [],
      lastSelectedProjectId: "p1",
      expandedProjectIds: ["p1"],
    };
  },
  async sessions() {
    return {
      sessions: [
        {
          id: "acp-demo-1",
          projectId: "p1",
          title: "ACP 模型与预设演示",
          source: "acp",
          status: "active",
          updatedAt: Date.now(),
          model: "claude-sonnet-4-6",
          provider: "Claude Agent",
          filePath: "",
          backend: "acp",
          archivePath: "C:\\fixture\\acp\\acp-demo-1.json",
          acpToolId: "acp-claude-agent",
          acpResumable: true,
        },
      ],
      total: 1,
      hasMore: false,
      offset: 0,
      limit: 50,
    };
  },
  async history() {
    const state = makeState();
    return {
      sessionId: "acp-demo-1",
      cwd: "C:\\work\\t6-front-proxy",
      total: 2,
      start: 0,
      hasMore: false,
      items: [
        { id: "u1", kind: "user", text: "帮我检查代理配置并切换架构模式", timestamp: Date.now() - 120_000 },
        { id: "a1", kind: "assistant", blocks: [{ type: "text", text: "已读取配置，等待下一步指示。" }], timestamp: Date.now() - 60_000 },
      ],
      acpState: {
        model: state.model ?? null,
        models: acpModels,
        thinkingLevel: state.thinkingLevel,
        configOptions: state.configOptions ?? [],
      },
    };
  },
  async chatOpen() {
    return {
      reused: false,
      engineId: 42,
      cursor: 0,
      models: acpModels,
      commands: [],
      events: [],
      state: makeState(),
    };
  },
  async chatPoll() {
    return { engineId: 42, cursor: 0, skipped: false, events: [], models: acpModels, state: makeState() };
  },
  async chatSetModel(_provider, modelId) {
    currentOptions = currentOptions.map((o) => (o.id === "model" ? { ...o, currentValue: modelId } : o));
    return { ok: true, state: makeState(), models: acpModels };
  },
  async chatSetThinking(level) {
    currentOptions = currentOptions.map((o) => (o.id === "thought_level" ? { ...o, currentValue: level } : o));
    return { ok: true, state: makeState(), models: acpModels };
  },
  async chatSetConfigOption(configId, value) {
    currentOptions = currentOptions.map((o) => (o.id === configId ? { ...o, currentValue: value } : o));
    return { ok: true, state: makeState(), models: acpModels };
  },
});

const dark = signal(false);

void wb.refresh();
let didAutoSelect = false;
effect(() => {
  if (didAutoSelect) return;
  if (wb.sessions().some((s) => s.id === "acp-demo-1")) {
    didAutoSelect = true;
    queueMicrotask(() => wb.selectSession("acp-demo-1"));
  }
});

function Preview() {
  const p = () => (dark() ? DARK : BRIGHT_WHITE);
  return (
    <View style={{ flex: 1, backgroundColor: p().canvas, flexDirection: "row" }}>
      <View style={{ flex: 1, padding: 20, justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View
            role="button"
            accessible
            accessibilityLabel="切换主题"
            onPress={() => dark.set(!dark())}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: p().ash,
            }}
          >
            <Text style={{ fontSize: 12, color: p().ink }}>切换主题</Text>
          </View>
          <Text testID="acp-model-id" style={{ fontSize: 11, color: p().graphite }}>
            {wb.chat.model()?.id ?? "none"}
          </Text>
          <Text testID="acp-thinking" style={{ fontSize: 11, color: p().graphite }}>
            {wb.chat.thinkingLevel() || "none"}
          </Text>
          <Text testID="acp-mode" style={{ fontSize: 11, color: p().graphite }}>
            {String(wb.chat.configOptions().find((o) => o.id === "mode")?.currentValue ?? "")}
          </Text>
          <Text testID="acp-perm" style={{ fontSize: 11, color: p().graphite }}>
            {String(wb.chat.configOptions().find((o) => o.id === "permission_mode")?.currentValue ?? "")}
          </Text>
          <Text testID="acp-multitask" style={{ fontSize: 11, color: p().graphite }}>
            {String(wb.chat.configOptions().find((o) => o.id === "multitask")?.currentValue ?? "")}
          </Text>
          <Text testID="acp-bool" style={{ fontSize: 11, color: p().graphite }}>
            {String(wb.chat.configOptions().find((o) => o.id === "auto_approve_reads")?.currentValue ?? "")}
          </Text>
        </View>
        <View style={{ flex: 1 }} />
        <If when={!dark()}>
          <Composer wb={wb} p={BRIGHT_WHITE} scheme="light" />
        </If>
        <If when={dark()}>
          <Composer wb={wb} p={DARK} scheme="dark" />
        </If>
      </View>
    </View>
  );
}

mount(Preview);
