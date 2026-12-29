import { mount, signal, Text, View } from "nsh";
import { coreApi, type ChatRuntime, type Project, type Session } from "../ui/api";
import { Sidebar } from "../ui/Sidebar";
import { paletteFor } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

const NOW = Date.now();

const projects: Project[] = [
  {
    id: "p-short",
    name: "pideck-nsh",
    kind: "local",
    path: "C:\\work\\github\\pideck-nsh",
    exists: true,
    environment: "native",
    pinned: false,
    sortOrder: 0,
    lastOpenedAt: NOW,
    sessionCount: 2,
    activeSessionCount: 2,
    origin: "legacy",
    groupId: null,
  },
  {
    id: "p-local-pinned",
    name: "alpha-local",
    kind: "local",
    path: "C:\\work\\alpha-local",
    exists: true,
    environment: "native",
    pinned: true,
    sortOrder: 1,
    lastOpenedAt: NOW - 60_000,
    sessionCount: 1,
    activeSessionCount: 1,
    origin: "local",
    groupId: null,
  },
  {
    id: "p-long",
    name: "very-long-workspace-repository-name-overflow-check",
    kind: "local",
    path: "C:\\work\\very-long-workspace-repository-name-overflow-check",
    exists: true,
    environment: "native",
    pinned: true,
    sortOrder: 2,
    lastOpenedAt: NOW - 120_000,
    sessionCount: 1,
    activeSessionCount: 1,
    origin: "local",
    groupId: null,
  },
  {
    id: "p-idle",
    name: "idle-repo",
    kind: "local",
    path: "C:\\work\\idle-repo",
    exists: true,
    environment: "native",
    pinned: true,
    sortOrder: 3,
    lastOpenedAt: NOW - 180_000,
    sessionCount: 1,
    activeSessionCount: 1,
    origin: "legacy",
    groupId: null,
  },
];

const sessions: Session[] = [
  {
    id: "s-short-1",
    projectId: "p-short",
    title: "调整项目状态点位置",
    source: "pideck",
    status: "active",
    updatedAt: NOW - 60_000,
    model: "gpt-5.4",
    provider: "openai",
    filePath: "C:\\sessions\\s-short-1.jsonl",
    backend: "pi",
    archivePath: "",
    pinned: false,
    parentSessionId: "",
  },
  {
    id: "s-local-1",
    projectId: "p-local-pinned",
    title: "本地仓库巡检",
    source: "pideck",
    status: "active",
    updatedAt: NOW - 120_000,
    model: "gpt-5.4",
    provider: "openai",
    filePath: "C:\\sessions\\s-local-1.jsonl",
    backend: "pi",
    archivePath: "",
    pinned: false,
    parentSessionId: "",
  },
  {
    id: "s-long-1",
    projectId: "p-long",
    title: "长项目名称截断检查",
    source: "pideck",
    status: "active",
    updatedAt: NOW - 180_000,
    model: "gpt-5.4",
    provider: "openai",
    filePath: "C:\\sessions\\s-long-1.jsonl",
    backend: "pi",
    archivePath: "",
    pinned: false,
    parentSessionId: "",
  },
];

const runtimes: ChatRuntime[] = [
  {
    runtimeId: 101,
    backend: "pi",
    projectId: "p-short",
    cwd: "C:\\work\\github\\pideck-nsh",
    alive: true,
    active: true,
    status: "streaming",
    streaming: true,
    error: null,
    sessionFile: "C:\\sessions\\s-short-1.jsonl",
    sessionId: "s-short-1",
    model: null,
    thinkingLevel: "medium",
    updatedAt: NOW,
    cursor: 0,
    bufferSize: 0,
  },
  {
    runtimeId: 102,
    backend: "pi",
    projectId: "p-local-pinned",
    cwd: "C:\\work\\alpha-local",
    alive: true,
    active: false,
    status: "streaming",
    streaming: true,
    error: null,
    sessionFile: "C:\\sessions\\s-local-1.jsonl",
    sessionId: "s-local-1",
    model: null,
    thinkingLevel: "medium",
    updatedAt: NOW,
    cursor: 0,
    bufferSize: 0,
  },
  {
    runtimeId: 103,
    backend: "pi",
    projectId: "p-long",
    cwd: "C:\\work\\very-long-workspace-repository-name-overflow-check",
    alive: true,
    active: false,
    status: "streaming",
    streaming: true,
    error: null,
    sessionFile: "C:\\sessions\\s-long-1.jsonl",
    sessionId: "s-long-1",
    model: null,
    thinkingLevel: "medium",
    updatedAt: NOW,
    cursor: 0,
    bufferSize: 0,
  },
];

const wb = createWorkbench({
  ...coreApi,
  info: async () => ({
    name: "PiDeck",
    version: "0.0.0-test",
    mode: "fixture",
    dataDir: "C:\\fixture\\data",
    stateDir: "C:\\fixture\\state",
    projectsFile: "C:\\fixture\\projects.json",
    catalogFile: "C:\\fixture\\catalog.json",
  }),
  piStatus: async () => ({
    available: true,
    version: "0.0.0",
    command: "pi",
    agentDir: "C:\\fixture\\agent",
    error: null,
  }),
  projects: async () => ({
    schemaVersion: 1,
    revision: 1,
    sessionTotal: sessions.length,
    projects,
    groups: [],
    chatProjectId: undefined,
    pinnedSessions: [],
    device: { id: "dev-1", name: "FIXTURE-PC", kind: "desktop" },
    lastSelectedProjectId: "p-short",
    expandedProjectIds: ["p-short"],
  }),
  sessions: async (query = {}) => {
    if (query.archived) return { total: 0, sessions: [] };
    const list = query.projectId ? sessions.filter((s) => s.projectId === query.projectId) : sessions;
    return { total: list.length, sessions: list };
  },
  sessionsByIds: async () => ({ total: 0, sessions: [] }),
  history: async (file) => ({ sessionId: file, cwd: "", items: [], total: 0, start: 0, hasMore: false }),
  saveSidebarState: async () => ({ ok: true }),
  indexStatus: async () => ({
    ready: true,
    indexing: false,
    total: sessions.length,
    indexed: sessions.length,
    errors: 0,
    startedAt: NOW,
    finishedAt: NOW,
  }),
  modelCatalog: async () => ({
    models: [],
    thinkingLevels: ["off", "low", "medium", "high"],
    defaultModel: null,
    defaultThinkingLevel: "medium",
    syncedAt: NOW,
    syncing: false,
    error: null,
  }),
  settingsGet: async () => ({
    settings: {
      version: 1,
      defaultBackend: "pi",
      defaultAcpToolId: "",
      acpEnabled: false,
      kimiWorkShareRoot: "",
      customPiSessionDir: "",
      theme: "bright-white",
      acpToolCount: 0,
    },
    providers: [],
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
    acp: { enabled: false, defaultBackend: "pi", defaultAcpToolId: "", tools: [] },
  }),
  chatRuntimes: async () => ({ runtimes }),
  updaterStatus: async () => ({
    simulated: true,
    feed: "",
    currentVersion: "0.0.0-test",
    actualVersion: "0.0.0-test",
    build: 1,
    channel: "stable",
    autoCheck: false,
    autoDownload: false,
    lastCheckAt: 0,
    lastCheckResult: "",
    latestVersion: "0.0.0-test",
    downloadMs: 0,
    release: null,
  }),
  projectWatch: async () => ({
    filesKey: "",
    gitKey: "",
    sessionsKey: "",
    fileCount: 0,
    truncated: false,
  }),
});

void wb.refresh();

const dark = signal(false);
const railWidth = signal(256);

function Preview() {
  return (
    <Each of={[dark() ? "dark" : "bright-white"] as const} key={(id) => id}>
      {(themeId) => {
        const p = paletteFor(themeId());
        const scheme = themeId() === "dark" ? "dark" : "light";
        return (
          <View style={{ flex: 1, flexDirection: "row", backgroundColor: p.paper }}>
            <View style={{ width: railWidth(), height: "100%", backgroundColor: p.rail, borderRightWidth: 1, borderRightColor: p.hairline }}>
              <Sidebar wb={wb} p={p} scheme={scheme} />
            </View>
            <View style={{ flex: 1, backgroundColor: p.canvas, padding: 16, gap: 8, alignItems: "flex-start" }}>
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel="预览切换深浅色"
                onPress={() => dark.set(!dark())}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: p.hairline,
                  backgroundColor: p.ash,
                }}
              >
                <Text style={{ fontSize: 12, color: p.inkStrong }}>{dark() ? "切换浅色" : "切换深色"}</Text>
              </View>
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel="预览切换窄侧栏"
                onPress={() => railWidth.set(railWidth() === 256 ? 204 : 256)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: p.hairline,
                  backgroundColor: p.ash,
                }}
              >
                <Text style={{ fontSize: 12, color: p.inkStrong }}>{railWidth() === 256 ? "窄侧栏 204" : "默认侧栏 256"}</Text>
              </View>
            </View>
          </View>
        );
      }}
    </Each>
  );
}

mount(Preview);
