import { coreApi, type AcpConfigOption, type AcpToolInfo, type ChatState, type ModelInfo, type SettingsResponse } from "../ui/api";
import { applyLanguage } from "../ui/i18n";
import { createWorkbench } from "../ui/workbench";

export function makeAcpWorkbench(cached = true, gate?: Promise<void>) {
  applyLanguage("zh-CN");
  const calls: string[] = [];
  const models: ModelInfo[] = [
    { provider: "CodeBuddy", id: "m1", name: "Sonnet", reasoning: true },
    { provider: "CodeBuddy", id: "m2", name: "Opus", reasoning: true },
  ];
  const select = (id: string, name: string, values: string[], currentValue: string, category = id): AcpConfigOption => ({
    id, name, category, type: "select", currentValue, options: values.map((value) => ({ value, name: value })),
  });
  const permissions = select("mode", "审批策略", ["default", "acceptEdits", "bypassPermissions"], "default");
  const thought = select("thought_level", "思考强度", ["low", "high"], "");
  const tools: AcpToolInfo[] = [
    { id: "buddy", name: "CodeBuddy", presetId: "codebuddy", command: "fixture", args: [], protocol: "acp",
      enabled: true, createdAt: 1, status: "installed", permissionLevel: "ask",
      sessionPreview: { models: cached ? models : [], configOptions: cached ? [permissions, thought] : [permissions] } },
    { id: "codex", name: "Codex", presetId: "codex-app-server", command: "fixture", args: [], protocol: "codex-app-server",
      enabled: true, createdAt: 2, status: "installed", permissionLevel: "ask",
      sessionPreview: { models: [], configOptions: [select("mode", "审批策略", ["read-only", "ask", "bypass"], "ask")] } },
    { id: "custom", name: "Custom Agent", command: "fixture", args: [], protocol: "acp",
      enabled: true, createdAt: 3, status: "installed", permissionLevel: "ask", sessionPreview: { models: [], configOptions: [] } },
  ];
  const settings: SettingsResponse = {
    settings: { version: 1, defaultBackend: "pi", defaultAcpToolId: "buddy", acpEnabled: true,
      kimiWorkShareRoot: "", customPiSessionDir: "", acpToolCount: tools.length },
    paths: { stateDir: "fixture", settingsFile: "", workspaceFile: "", indexFile: "", acpArchiveDir: "",
      importCatalogFile: "", importsDir: "", legacyDataDir: "" },
    presets: { presets: [] },
    acp: { enabled: true, defaultBackend: "pi", defaultAcpToolId: "buddy", tools },
  };
  let state: ChatState = { status: "ready", streaming: false, sessionId: "fixture-session",
    model: models[0], thinkingLevel: "low", configOptions: [permissions, { ...thought, currentValue: "low" }] };
  const response = () => ({ ok: true, state, models });
  const wb = createWorkbench({
    ...coreApi,
    settingsGet: async () => settings,
    history: async () => ({ sessionId: "history", cwd: "", total: 0, start: 0, hasMore: false, items: [],
      acpState: { models, model: models[1], thinkingLevel: "high", configOptions: [{ ...permissions, currentValue: "acceptEdits" }] } }),
    chatOpen: async () => {
      calls.push("open");
      await gate;
      return { reused: false, backend: "acp", engineId: 42, cursor: 0, events: [], state, models };
    },
    chatSetConfigOption: async (id, value) => {
      calls.push(`config:${id}:${value}`);
      state = { ...state, model: models[0], thinkingLevel: "low",
        configOptions: state.configOptions?.map((opt) => opt.id === id ? { ...opt, currentValue: value } : opt) };
      return response();
    },
    chatSetModel: async (_, id) => {
      calls.push(`model:${id}`);
      if (!models.some((model) => model.id === id)) throw new Error("模型已不可用");
      state = { ...state, model: models.find((model) => model.id === id), thinkingLevel: "low" };
      return response();
    },
    chatSetThinking: async (level) => {
      calls.push(`thinking:${level}`);
      state = { ...state, thinkingLevel: level };
      return response();
    },
    chatPoll: async (cursor) => ({ cursor, skipped: false, events: [], state, models }),
    chatSync: async () => ({ state }),
    chatRuntimes: async () => ({ runtimes: [] }),
    chatSend: async () => { calls.push(`send:${state.model?.id}:${state.thinkingLevel}`); return { ok: true }; },
  });
  wb.drawerOpen.set(false);
  wb.settings.set(settings);
  wb.projects.set([{ id: "p", name: "ACP 工作区", kind: "local", path: "C:/fixture", environment: "local", exists: true,
    pinned: false, sortOrder: 0, lastOpenedAt: null, sessionCount: 0, activeSessionCount: 0 }]);
  wb.selectedProjectId.set("p");
  wb.chooseBackend("buddy");
  return { wb, calls, models, state: () => state };
}
