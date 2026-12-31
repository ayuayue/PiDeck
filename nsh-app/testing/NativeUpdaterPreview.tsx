import { colorScheme, mount, setColorScheme, signal, Text, View } from "nsh";
import { coreApi, type PideckApi, type UpdateStatus } from "../ui/api";
import type { NativeUpdaterDriver } from "../ui/nativeUpdater";
import type { UpdateSourcePrefs } from "../ui/updateSources";
import { SettingsModal } from "../ui/SettingsModal";
import { DARK, LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

let storedChannel: "stable" | "beta" = "stable";
let storedAutoCheck = false;
let storedAutoDownload = false;
let storedCustomFeedUrl = "";
let storedSourcePrefs: UpdateSourcePrefs = { updateSource: "github", cnbRepo: "", autoFallback: true };

const scenario = signal<"package" | "shell">("package");
const lastCheckedUrl = signal("");
const restartPackageCount = signal(0);
const runningSessions = signal(0);
const installRestartCount = signal(0);
const installOnQuitCount = signal(0);
const failureMode = signal("none");
const checkedFeeds = signal<string[]>([]);
const downloadedFeeds = signal<string[]>([]);
const defaultChecks = signal(0);
let finishPackageDownload: (() => void) | null = null;

function recordFeed(url: string) {
  lastCheckedUrl.set(url);
  checkedFeeds.set([...checkedFeeds(), url]);
  if (failureMode() === "check" && url.includes("github.com")) throw new Error("HTTP 429 Too Many Requests");
  if (failureMode() === "all") throw new Error("HTTP 503 Service Unavailable");
  if (failureMode() === "signature") throw new Error("invalid signature");
}

function recordDownload() {
  downloadedFeeds.set([...downloadedFeeds(), lastCheckedUrl()]);
  if ((failureMode() === "download" || failureMode() === "stale") && lastCheckedUrl().includes("github.com")) throw new Error("HTTP 429 Too Many Requests");
}

const mockApi: PideckApi = {
  ...coreApi,
  info: async () => ({
    name: "PiDeck",
    version: "0.1.0",
    mode: "nsh",
    platform: "windows",
    arch: "x86_64",
    pid: 1001,
    debug: false,
    dataDir: "C:/mock/data",
    projectsFile: "C:/mock/data/projects.json",
    catalogFile: "C:/mock/data/catalog.json",
    projectsCount: 0,
  }),
  projects: async () => ({ schemaVersion: 1, revision: 1, sessionTotal: 0, projects: [], groups: [], pinnedSessions: [] }),
  sessions: async () => ({ sessions: [], total: 0 }),
  sessionsByIds: async () => ({ sessions: [], total: 0 }),
  chatRuntimes: async () => ({
    runtimes: Array.from({ length: runningSessions() }, (_, index) => ({
      runtimeId: index + 1,
      backend: "pi",
      projectId: "p1",
      status: "ready",
      streaming: true,
      sessionId: `running-${index + 1}`,
    })),
  }),
  detectEditors: async () => ({ editors: [] }),
  modelCatalog: async () => ({ models: [], thinkingLevels: [], syncedAt: 0 }),
  indexStatus: async () => ({
    ready: true,
    indexing: false,
    total: 0,
    indexed: 0,
    errors: 0,
    startedAt: 0,
    finishedAt: 0,
  }),
  settingsGet: async () => ({
    settings: {
      version: 1,
      defaultBackend: "pi",
      defaultAcpToolId: "",
      acpEnabled: false,
      kimiWorkShareRoot: "",
      customPiSessionDir: "",
      theme: "light",
      language: "zh-CN",
      acpToolCount: 0,
    },
    acp: { enabled: false, defaultBackend: "pi", defaultAcpToolId: "", tools: [] },
    presets: { presets: [], counts: { total: 0, builtin: 0, custom: 0 } },
    paths: {
      stateDir: "C:/mock/state",
      settingsFile: "C:/mock/settings.json",
      workspaceFile: "C:/mock/workspace.json",
      indexFile: "C:/mock/index.json",
      acpArchiveDir: "C:/mock/acp",
      importCatalogFile: "C:/mock/imports.json",
      importsDir: "C:/mock/imports",
      legacyDataDir: "C:/mock/legacy",
    },
  }),
  updaterStatus: async (): Promise<UpdateStatus> => ({
    currentVersion: "0.1.0",
    actualVersion: "0.1.0",
    build: 1,
    channel: storedChannel,
    autoCheck: storedAutoCheck,
    autoDownload: storedAutoDownload,
    customFeedUrl: storedCustomFeedUrl,
    ...storedSourcePrefs,
    simulated: true,
    feed: "mock",
    lastCheckAt: 0,
    lastCheckResult: "",
    latestVersion: "0.1.0",
    downloadMs: 0,
    release: null,
  }),
  updaterUpdatePrefs: async (patch) => {
    if (patch.channel) storedChannel = patch.channel;
    if (patch.autoCheck !== undefined) storedAutoCheck = patch.autoCheck;
    if (patch.autoDownload !== undefined) storedAutoDownload = patch.autoDownload;
    if (patch.customFeedUrl !== undefined) storedCustomFeedUrl = patch.customFeedUrl;
    if (patch.updateSource !== undefined) storedSourcePrefs.updateSource = patch.updateSource;
    if (patch.cnbRepo !== undefined) storedSourcePrefs.cnbRepo = patch.cnbRepo;
    if (patch.autoFallback !== undefined) storedSourcePrefs.autoFallback = patch.autoFallback;
    return mockApi.updaterStatus();
  },
};

const mockDriver: NativeUpdaterDriver = {
  shellInfo: () => ({ version: "0.1.0", build: 1, nshVersion: "0.11.0", packages: true }),
  runningPackage: () => ({ version: "0.1.0", build: 1, hash: "99c64b3ac32f" }),
  async checkForPackage(options) {
    if (!options?.url) defaultChecks.set(defaultChecks() + 1);
    recordFeed(options?.url ?? "https://github.com/ayuayue/PiDeck/releases/download/nsh-latest/latest.json");
    if (scenario() !== "package") return null;
    return {
      version: "0.1.0",
      build: failureMode() === "stale" && lastCheckedUrl().includes("atomgit.com") ? 1 : 2,
      notes: "- 修复设置面板对齐\n- 支持 .nshpatch 二进制增量补丁",
      size: 15_728_640,
    };
  },
  async downloadPackage(onProgress) {
    recordDownload();
    if (failureMode().startsWith("slow-package") && lastCheckedUrl().includes("github.com")) {
      await new Promise<void>((resolve) => { finishPackageDownload = resolve; });
      if (failureMode() === "slow-package-fail") throw new Error("HTTP 503 Service Unavailable");
    }
    onProgress?.({ received: 1024, total: 2048 });
    await new Promise((r) => setTimeout(r, 30));
    onProgress?.({ received: 2048, total: 2048 });
  },
  async restartToPackage() {
    restartPackageCount.set(restartPackageCount() + 1);
    // 首次模拟宿主拒绝重启：NSH 既不退出，也不 reject。
    if (restartPackageCount() === 1) await new Promise<void>(() => {});
  },
  async checkForUpdate(options) {
    recordFeed(options?.url ?? "https://github.com/ayuayue/PiDeck/releases/download/nsh-latest/latest.json");
    if (scenario() !== "shell") return null;
    return {
      version: "0.2.0",
      notes: "- 升级 pideck-core 原生引擎\n- 性能优化与内存缩减",
      url: "https://github.com/ayuayue/PiDeck/releases/download/nsh-v0.2.0/PiDeck-0.2.0-windows-x86_64.zip",
      shell: true,
      canInstall: true,
      shellOnly: false,
    };
  },
  async downloadUpdate(onProgress, options) {
    recordDownload();
    if (failureMode() === "slow-shell" && lastCheckedUrl().includes("github.com")) {
      await new Promise<void>((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new Error("AbortError")), { once: true });
      });
    }
    onProgress?.({ received: 400_000, total: 1_200_000 });
    await new Promise((r) => setTimeout(r, 40));
    if (options?.signal?.aborted) {
      throw new Error("AbortError");
    }
    onProgress?.({ received: 1_200_000, total: 1_200_000 });
  },
  async installAndRestart() {
    installRestartCount.set(installRestartCount() + 1);
  },
  async installOnQuit() {
    installOnQuitCount.set(installOnQuitCount() + 1);
  },
};

const wb = createWorkbench(mockApi, { nativeUpdater: mockDriver });
wb.settingsOpen.set(true);
wb.settingsCategory.set("update");
void wb.refresh();

function NativeUpdaterPreview() {
  return (
    <View style={{ flex: 1, width: "100%", height: "100%", backgroundColor: LIGHT.canvas }}>
      <If when={wb.settingsOpen()}>
        {() => <SettingsModal wb={wb} p={colorScheme() === "dark" ? DARK : LIGHT} scheme={colorScheme()} />}
      </If>
      <View
        role="button"
        focusable
        accessible
        accessibilityLabel="打开设置"
        onPress={() => {
          wb.settingsCategory.set("update");
          wb.settingsOpen.set(true);
        }}
        style={{ position: "absolute", left: 12, top: 8, zIndex: 10000, padding: 6, backgroundColor: LIGHT.paper }}
      >
        <Text style={{ fontSize: 11, color: LIGHT.charcoal }}>打开设置</Text>
      </View>
      <View
        style={{
          position: "absolute",
          left: 12,
          bottom: 10,
          zIndex: 9999,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 8,
          backgroundColor: LIGHT.paper,
          borderWidth: 1,
          borderColor: LIGHT.hairline,
        }}
      >
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel="切换外壳更新场景"
          onPress={() => {
            scenario.set("shell");
            const cur = wb.updater.status();
            if (cur) wb.updater.status.set({ ...cur, release: null });
            wb.settingsCategory.set("update");
            wb.settingsOpen.set(true);
          }}
          style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 5, backgroundColor: LIGHT.ash }}
        >
          <Text style={{ fontSize: 11, color: LIGHT.charcoal }}>外壳场景</Text>
        </View>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel="模拟两个运行中的会话"
          onPress={() => {
            runningSessions.set(2);
            wb.runtimes.set([
              { runtimeId: 1, backend: "pi", projectId: "p1", status: "ready", streaming: true, sessionId: "running-1" },
              { runtimeId: 2, backend: "pi", projectId: "p1", status: "ready", streaming: true, sessionId: "running-2" },
            ]);
          }}
          style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 5, backgroundColor: LIGHT.ash }}
        >
          <Text style={{ fontSize: 11, color: LIGHT.charcoal }}>运行中会话</Text>
        </View>
        <View role="button" accessible accessibilityLabel="切换暗色" onPress={() => setColorScheme("dark")}>
          <Text style={{ fontSize: 11, color: LIGHT.charcoal }}>暗色</Text>
        </View>
        <Each of={["check", "download", "all", "stale", "signature", "slow-package", "slow-package-fail", "slow-shell"]} key={(mode) => mode}>
          {(getMode) => (
            <View role="button" accessible accessibilityLabel={`模拟更新失败 ${getMode()}`} onPress={() => failureMode.set(getMode())}>
              <Text style={{ fontSize: 11, color: LIGHT.charcoal }}>{getMode()}</Text>
            </View>
          )}
        </Each>
        <View role="button" accessible accessibilityLabel="结束当前更新下载" onPress={() => finishPackageDownload?.()}>
          <Text style={{ fontSize: 11, color: LIGHT.charcoal }}>结束下载</Text>
        </View>
        <Text style={{ fontSize: 11, color: LIGHT.graphite }}>
          {`url=${lastCheckedUrl()} pkgRestart=${restartPackageCount()} shellRestart=${installRestartCount()} shellQuit=${installOnQuitCount()}`}
        </Text>
        <Text accessibilityLabel="更新源调用记录" style={{ fontSize: 11, color: LIGHT.graphite }}>
          {`checks=${checkedFeeds().length} defaultChecks=${defaultChecks()} downloads=${downloadedFeeds().map((url) => url.includes("atomgit.com") ? "atomgit" : "github").join(",")}`}
        </Text>
      </View>
    </View>
  );
}

mount(() => <NativeUpdaterPreview />);
