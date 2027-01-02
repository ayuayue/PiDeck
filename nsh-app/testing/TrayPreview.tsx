import { mount, signal, Text, View, type Bounds } from "nsh";
import { Application, currentWindow, Window, type Display, type TrayClickEvent, type TrayOptions } from "nsh/desktop";
import type { ChatRuntime, Project, Session, SettingsResponse } from "../ui/api";
import { installDesktopTray, TRAY_POPOVER_WINDOW_ID } from "../ui/desktopTray";
import { windowTransition } from "../ui/plugins/motion";
import { GAP, SPACE } from "../ui/theme";
import { TrayPopover } from "../ui/TrayPopover";
import { createWorkbench } from "../ui/workbench";
import { applyLanguage } from "../ui/i18n";

const NOW = Date.now();

const MOCK_PROJECTS: Project[] = [
  {
    id: "chat",
    name: "聊天",
    kind: "chat",
    path: "C:\\work\\.chat",
    environment: "native",
    pinned: false,
    sortOrder: 0,
    lastOpenedAt: NOW - 10_000,
    exists: true,
    sessionCount: 1,
    activeSessionCount: 0,
  },
  {
    id: "pideck",
    name: "PiDeck",
    kind: "git",
    path: "D:\\project\\pideck",
    environment: "native",
    pinned: true,
    sortOrder: 1,
    lastOpenedAt: NOW - 60_000,
    exists: true,
    sessionCount: 8,
    activeSessionCount: 1,
  },
  {
    id: "kernel",
    name: "nsh-runtime",
    kind: "git",
    path: "D:\\project\\nsh-runtime",
    environment: "native",
    pinned: false,
    sortOrder: 2,
    lastOpenedAt: NOW - 300_000,
    exists: true,
    sessionCount: 4,
    activeSessionCount: 0,
  },
  {
    id: "docs",
    name: "design-tokens",
    kind: "folder",
    path: "D:\\project\\design-tokens",
    environment: "native",
    pinned: false,
    sortOrder: 3,
    lastOpenedAt: NOW - 600_000,
    exists: true,
    sessionCount: 2,
    activeSessionCount: 0,
  },
];

const MOCK_SESSIONS: Session[] = [
  {
    id: "s-run",
    projectId: "pideck",
    title: "实现系统托盘速控浮窗与 4pt 间距体系",
    source: "pi",
    status: "active",
    updatedAt: NOW - 20_000,
    model: "claude-sonnet-4",
    provider: "anthropic",
    filePath: "D:\\sessions\\s-run.jsonl",
    backend: "pi",
    archivePath: "",
  },
  {
    id: "s-recent",
    projectId: "kernel",
    title: "排查 Windows 托盘图标 DPI 缩放模糊问题",
    source: "pi",
    status: "idle",
    updatedAt: NOW - 420_000,
    model: "deepseek-v4",
    provider: "deepseek",
    filePath: "D:\\sessions\\s-recent.jsonl",
    backend: "pi",
    archivePath: "",
  },
  {
    id: "s-done",
    projectId: "docs",
    title: "核对设置页格式塔间距规范",
    source: "pi",
    status: "idle",
    updatedAt: NOW - 3_900_000,
    model: "deepseek-v4",
    provider: "deepseek",
    filePath: "D:\\sessions\\s-done.jsonl",
    backend: "pi",
    archivePath: "",
  },
];

const MOCK_RUNTIMES: ChatRuntime[] = [
  {
    runtimeId: 1,
    backend: "pi",
    projectId: "pideck",
    sessionId: "s-run",
    status: "streaming",
    streaming: true,
  },
  {
    runtimeId: 2,
    backend: "pi",
    projectId: "kernel",
    sessionId: "s-recent",
    status: "ready",
    streaming: false,
  },
];

function createSettings(trayEnabled: boolean, closeToTray: boolean): SettingsResponse {
  return {
    settings: {
      version: 2,
      defaultBackend: "pi",
      defaultAcpToolId: "",
      acpEnabled: true,
      kimiWorkShareRoot: "",
      customPiSessionDir: "",
      theme: "bright-white",
      idleRuntimeAutoRelease: true,
      idleRuntimeKeepCount: 4,
      idleRuntimeTimeoutMin: 30,
      trayEnabled,
      closeToTray,
      acpToolCount: 0,
    },
    paths: {
      stateDir: "C:\\fixture",
      installDir: "C:\\Program Files\\PiDeck NSH",
      piAgentDir: "C:\\Users\\fixture\\.pi\\agent",
      settingsFile: "C:\\fixture\\settings.json",
      workspaceFile: "C:\\fixture\\workspace.json",
      indexFile: "C:\\fixture\\index.json",
      acpArchiveDir: "C:\\fixture\\acp",
      importCatalogFile: "C:\\fixture\\imports.json",
      importsDir: "C:\\fixture\\imports",
      legacyDataDir: "C:\\fixture\\legacy",
    },
    presets: { presets: [] },
    acp: { enabled: true, defaultBackend: "pi", defaultAcpToolId: "", tools: [] },
  };
}

const MOCK_DISPLAY: Display = {
  id: "1",
  name: "Primary",
  primary: true,
  bounds: { origin: { x: 0, y: 0 }, size: { width: 1440, height: 900 } },
  visibleBounds: { origin: { x: 0, y: 0 }, size: { width: 1440, height: 860 } },
  scaleFactor: 1,
  cutouts: [],
};

const TRAY_ANCHOR: Bounds = {
  origin: { x: 1320, y: 868 },
  size: { width: 24, height: 24 },
};

function TrayHarness() {
  applyLanguage("zh-CN");
  const wb = createWorkbench();
  wb.status.set("ready");
  wb.projects.set(MOCK_PROJECTS);
  wb.chatProjectId.set("chat");
  wb.selectedProjectId.set("pideck");
  wb.globalSessions.set(MOCK_SESSIONS);
  wb.sessions.set(MOCK_SESSIONS);
  wb.runtimes.set(MOCK_RUNTIMES);
  wb.settings.set(createSettings(true, true));
  wb.plugins.load({ settings: { theme: "bright-white" } });
  wb.updater.status.set({
    simulated: true,
    feed: "",
    currentVersion: "0.1.0",
    actualVersion: "0.1.0",
    build: 1,
    channel: "stable",
    autoCheck: true,
    autoDownload: false,
    lastCheckAt: NOW,
    lastCheckResult: "available",
    latestVersion: "0.2.0",
    downloadMs: 0,
    release: {
      version: "0.2.0",
      notes: ["新增系统托盘速控浮窗"],
      size: 1024,
      releasedAt: NOW,
      phase: "available",
      progress: 0,
    },
  });

  const actionLog = signal("ready");
  const quitModeLog = signal("platform");
  const quitCount = signal(0);
  const trayActive = signal(false);
  const trayTooltip = signal("");
  const inlinePreview = signal(false);

  let latestTrayOptions: TrayOptions | null = null;

  wb.startNewChat = async () => {
    actionLog.set("new-chat");
    return true;
  };
  wb.startNewSessionFor = async (projectId: string) => {
    actionLog.set(`new-session:${projectId}`);
    return true;
  };
  wb.openSession = (session: Session) => {
    actionLog.set(`open-session:${session.id}`);
  };
  wb.stopSession = async (session: Session) => {
    wb.runtimes.set(wb.runtimes().filter((rt) => rt.sessionId !== session.id));
    actionLog.set(`stop-session:${session.id}`);
  };
  wb.releaseIdleAgents = async () => {
    const before = wb.runtimes().length;
    const kept = wb.runtimes().filter((rt) => rt.streaming);
    wb.runtimes.set(kept);
    actionLog.set("release-idle");
    return before - kept.length;
  };
  wb.checkUpdate = async () => {
    actionLog.set("check-update");
  };
  wb.goHome = () => {
    actionLog.set("go-home");
  };
  wb.openAppDir = async (kind) => {
    actionLog.set(`open-dir:${kind}`);
    return true;
  };

  const main = currentWindow();
  const controller = installDesktopTray(wb, {
    tray: {
      set(options) {
        latestTrayOptions = options;
        queueMicrotask(() => {
          trayActive.set(options !== null);
          trayTooltip.set(options?.tooltip ?? "");
        });
      },
    },
    app: {
      quit() {
        quitCount.set(quitCount() + 1);
        actionLog.set(`quit:${quitCount()}`);
      },
      setQuitMode(mode) {
        queueMicrotask(() => quitModeLog.set(mode));
      },
      on: Application.on.bind(Application),
    } as typeof Application,
    winApi: Window,
    mainWindow: main,
    getDisplays: () => [MOCK_DISPLAY],
    os: "windows",
  });

  const opacity = windowTransition(wb, {
    shouldHideOnClose: () => controller.shouldHideOnClose(),
    onHide: () => {
      controller.hideMainWindow();
      actionLog.set("hidden-to-tray");
    },
  });

  const p = () => wb.plugins.active().palette;

  return (
    <View
      testID="tray-harness"
      style={{
        flex: 1,
        opacity,
        backgroundColor: p().ash,
        padding: SPACE.xl,
        gap: GAP.block,
        flexDirection: "row",
      }}
    >
      <View style={{ width: 260, gap: GAP.related }}>
        <Text testID="harness-log">{actionLog()}</Text>
        <Text testID="harness-quit-mode">{`quitMode:${quitModeLog()}`}</Text>
        <Text testID="harness-tray-active">{`tray:${trayActive() ? "on" : "off"}`}</Text>
        <Text testID="harness-tooltip">{trayTooltip()}</Text>
        <Text testID="harness-theme">{`theme:${wb.theme()}`}</Text>
        <Text testID="harness-palette">{`palette:${wb.paletteOpen() ? "open" : "closed"}`}</Text>
        <Text testID="harness-settings">{`settings:${wb.settingsOpen() ? wb.settingsCategory() : "closed"}`}</Text>
        <Text testID="harness-popover-open">{`popover:${Window.get(TRAY_POPOVER_WINDOW_ID) ? "open" : "closed"}`}</Text>

        <View
          role="button"
          focusable
          accessible
          accessibilityLabel="模拟左键点击托盘"
          onPress={() => latestTrayOptions?.onClick?.({ bounds: TRAY_ANCHOR } as TrayClickEvent)}
          style={{ padding: SPACE.sm, backgroundColor: p().paper, borderRadius: 8 }}
        >
          <Text>模拟左键点击托盘</Text>
        </View>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel="模拟切换托盘内联预览"
          onPress={() => inlinePreview.set(!inlinePreview())}
          style={{ padding: SPACE.sm, backgroundColor: p().paper, borderRadius: 8 }}
        >
          <Text>模拟切换托盘内联预览</Text>
        </View>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel="模拟关闭托盘开关"
          onPress={() => wb.settings.set(createSettings(false, true))}
          style={{ padding: SPACE.sm, backgroundColor: p().paper, borderRadius: 8 }}
        >
          <Text>模拟关闭托盘开关</Text>
        </View>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel="模拟关闭最小化到托盘"
          onPress={() => wb.settings.set(createSettings(true, false))}
          style={{ padding: SPACE.sm, backgroundColor: p().paper, borderRadius: 8 }}
        >
          <Text>模拟关闭最小化到托盘</Text>
        </View>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel="模拟切换暗色主题"
          onPress={() => wb.setTheme("dark")}
          style={{ padding: SPACE.sm, backgroundColor: p().paper, borderRadius: 8 }}
        >
          <Text>模拟切换暗色主题</Text>
        </View>
      </View>

      <If when={inlinePreview()}>
        {() => (
          <View
            testID="tray-inline-stage"
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              padding: SPACE.xl,
            }}
          >
            <TrayPopover
              wb={wb}
              actions={{
                isWindowVisible: controller.isWindowVisible,
                showMainWindow: controller.showMainWindow,
                hideMainWindow: controller.hideMainWindow,
                toggleMainWindow: controller.toggleMainWindow,
                closePopover: controller.closePopover,
                quitApp: controller.quitApp,
              }}
            />
          </View>
        )}
      </If>
    </View>
  );
}

Application.setQuitMode("explicit");
mount(() => (
  <Window id="main" activate={false} closeOnPress={false} defaultSize={{ width: 760, height: 740 }}>
    <TrayHarness />
  </Window>
));
