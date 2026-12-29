import { mount, signal, Text, View } from "nsh";
import { coreApi, type AcpToolInfo, type AppInfo, type ModelInfo, type PiStatus, type Project, type Session } from "../ui/api";
import { Drawer } from "../ui/Drawer";
import { BRIGHT_WHITE, DARK } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

const demoProject: Project = {
  id: "p-proxy",
  name: "demo-front-proxy",
  kind: "local",
  path: "D:\\work\\services\\demo-front-proxy",
  environment: "local",
  exists: true,
  pinned: false,
  sortOrder: 0,
  lastOpenedAt: Date.now(),
  sessionCount: 2,
  activeSessionCount: 1,
};

const piSession: Session = {
  id: "s-pi",
  projectId: "p-proxy",
  title: "梳理容器启动脚本与统一运维命令，排查镜像健康检查超时和端口映射配置",
  source: "pi",
  status: "running",
  filePath:
    "C:\\Users\\dev\\.pi\\agent\\sessions\\--D--work-services-demo-front-proxy--\\2026-12-29T02-05-34-839Z_01a2bf8b-b8f7-75ed-aa8f-a5ab9a515b27.jsonl",
  archivePath: "",
  updatedAt: Date.now() - 60_000,
  provider: "magpie",
  model: "GPT-6.3 Astra · us-east › gateway-demo",
  backend: "pi",
};

const acpSession: Session = {
  id: "s-acp",
  projectId: "p-proxy",
  title: "旧版 Claude Agent 归档会话审查记录",
  source: "acp",
  status: "idle",
  filePath: "",
  archivePath: "C:\\Users\\dev\\.pideck\\archives\\acp\\2026-12-28_claude-review.json",
  updatedAt: Date.now() - 43_200_000,
  provider: "claude-agent",
  model: "claude-sonnet-4.6",
  backend: "acp",
  acpToolId: "claude-agent",
  acpResumable: false,
};

const acpTool: AcpToolInfo = {
  id: "claude-agent",
  presetId: "claude-agent",
  name: "Claude Agent",
  protocol: "acp",
  command: "C:\\Users\\dev\\AppData\\Roaming\\npm\\claude-code-acp.cmd",
  args: ["--stdio"],
  permissionLevel: "default",
  createdAt: 1,
  status: "installed",
  enabled: true,
};

const piModel: ModelInfo = {
  provider: "magpie",
  id: "gateway-demo/gpt-6.3-astra",
  name: "GPT-6.3 Astra · us-east › gateway-demo",
  reasoning: true,
  contextWindow: 200_000,
  maxTokens: 16_384,
};

const normalPi: PiStatus = {
  available: true,
  command: "D:\\mise-data\\installs\\node\\24.13.0\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js",
  version: "1.11.0",
  agentDir: "C:\\Users\\dev\\.pi\\agent",
  sourceLabel: "mise (Node 24.13.0)",
};

const wslErrorPi: PiStatus = {
  available: false,
  command: "wsl -d Ubuntu-24.04 /home/dev/.local/bin/pi",
  version: "",
  agentDir: "\\\\wsl.localhost\\Ubuntu-24.04\\home\\dev\\.pi\\agent",
  wsl: true,
  wslDistro: "Ubuntu-24.04",
  sourceLabel: "WSL (Ubuntu-24.04)",
  error: "WSL 中的 pi CLI 启动失败：ENOENT /home/dev/.local/bin/pi",
};

const appInfo: AppInfo = {
  name: "PiDeck",
  mode: "nsh",
  version: "0.1.0",
  dataDir: "C:\\Users\\dev\\AppData\\Roaming\\PiDeck",
  projectsFile: "C:\\Users\\dev\\AppData\\Roaming\\PiDeck\\projects.json",
  catalogFile: "C:\\Users\\dev\\AppData\\Roaming\\PiDeck\\catalog.json",
};

const openedTargets: string[] = [];

const wb = createWorkbench({
  ...coreApi,
  openInEditor: async (req) => {
    openedTargets.push(`${req.editorId}:${req.path}`);
    return { ok: true, editorId: req.editorId, editorName: "资源管理器", path: req.path };
  },
});

wb.projects.set([demoProject]);
wb.selectedProjectId.set(demoProject.id);
wb.sessions.set([piSession, acpSession]);
wb.info.set(appInfo);
wb.drawerTab.set("context");
wb.chat.models.set([piModel]);
wb.settings.set({
  settings: {} as never,
  paths: {
    stateDir: "",
    settingsFile: "",
    workspaceFile: "",
    indexFile: "",
    acpArchiveDir: "",
    importCatalogFile: "",
    importsDir: "",
    legacyDataDir: "",
  },
  presets: { presets: [] },
  acp: {
    enabled: true,
    defaultBackend: "pi",
    defaultAcpToolId: "claude-agent",
    tools: [acpTool],
  },
});

function applyScenario(kind: "streaming" | "acp" | "error") {
  if (kind === "streaming") {
    wb.selectedSessionId.set(piSession.id);
    wb.chat.model.set(piModel);
    wb.chat.thinkingLevel.set("high");
    wb.chat.status.set("streaming");
    wb.chat.streaming.set(true);
    wb.chat.error.set("");
    wb.chat.stats.set({
      turns: 7,
      modelCalls: 14,
      inputTokens: 98_420,
      outputTokens: 12_350,
      cacheRead: 76_100,
      cacheWrite: 14_200,
      totalTokens: 110_770,
      contextTokens: 132_400,
      contextWindow: 200_000,
      contextPercent: 66.2,
      contextMessageTokens: 118_000,
      cacheHitPercent: 77.3,
      cacheHitAveragePercent: 71.5,
      cacheHitSampleCount: 12,
      cost: 0.428,
      tps: 68.4,
      ttftMs: 840,
    });
    wb.pi.set(normalPi);
    wb.updater.status.set({
      simulated: false,
      feed: "stable",
      currentVersion: "0.2.4",
      actualVersion: "0.2.4",
      build: 24,
      runningPackage: { version: "0.2.4", build: 24 },
      channel: "stable",
      autoCheck: true,
      autoDownload: false,
      lastCheckAt: 0,
      lastCheckResult: "ok",
      latestVersion: "0.2.4",
      downloadMs: 0,
      release: null,
    });
    return;
  }
  if (kind === "acp") {
    wb.selectedSessionId.set(acpSession.id);
    wb.chat.model.set(null);
    wb.chat.thinkingLevel.set("");
    wb.chat.status.set("idle");
    wb.chat.streaming.set(false);
    wb.chat.error.set("");
    wb.chat.stats.set(null);
    wb.pi.set(normalPi);
    wb.updater.status.set(null);
    return;
  }
  wb.selectedSessionId.set(piSession.id);
  wb.chat.model.set({ ...piModel, reasoning: false });
  wb.chat.thinkingLevel.set("high");
  wb.chat.status.set("error");
  wb.chat.streaming.set(false);
  wb.chat.error.set("模型网关返回 429 Too Many Requests，请稍后重试或切换其他模型线路。");
  wb.chat.stats.set({
    turns: 12,
    modelCalls: 25,
    totalTokens: 189_200,
    contextTokens: 184_000,
    contextWindow: 200_000,
    contextPercent: 92,
  });
  wb.pi.set(wslErrorPi);
  wb.updater.status.set(null);
}

applyScenario("streaming");

function Preview() {
  const mode = signal<"streaming" | "acp" | "error">("streaming");
  const isDark = () => wb.theme() === "dark";
  const palette = () => (isDark() ? DARK : BRIGHT_WHITE);

  return (
    <View style={{ height: "100%", backgroundColor: palette().canvasRaised }}>
      <View style={{ flexDirection: "row", gap: 4, padding: 6, borderBottomWidth: 1, borderBottomColor: palette().hairline }}>
        {(
          [
            { id: "streaming", label: "S1" },
            { id: "acp", label: "S2" },
            { id: "error", label: "S3" },
          ] as const
        ).map((item) => (
          <View
            role="button"
            accessible
            accessibilityLabel={`场景 ${item.id}`}
            onPress={() => {
              mode.set(item.id);
              applyScenario(item.id);
            }}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: 4,
              backgroundColor: mode() === item.id ? palette().ashActive : palette().ash,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().inkStrong }}>{item.label}</Text>
          </View>
        ))}
        <View
          role="button"
          accessible
          accessibilityLabel="切换暗色"
          onPress={() => wb.toggleTheme()}
          style={{
            marginLeft: "auto",
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: 4,
            backgroundColor: palette().ash,
          }}
        >
          <Text style={{ fontSize: 10, color: palette().inkStrong }}>{isDark() ? "暗" : "亮"}</Text>
        </View>
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>
        <Each of={[wb.theme()]} key={(v) => String(v)}>
          {() => <Drawer wb={wb} p={palette()} />}
        </Each>
      </View>
      <If when={wb.picker() !== null || wb.settingsOpen() || openedTargets.length > 0}>
        {() => (
          <Text style={{ fontSize: 10, color: palette().graphite, paddingHorizontal: 8, paddingVertical: 2 }}>
            {`state:picker=${wb.picker() ?? "none"}|settings=${wb.settingsOpen() ? wb.settingsCategory() : "closed"}|opened=${openedTargets.at(-1) ?? ""}`}
          </Text>
        )}
      </If>
    </View>
  );
}

mount(Preview);
