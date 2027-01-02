import { mount, View } from "nsh";
import { coreApi, type Project, type Session } from "../ui/api";
import { Sidebar } from "../ui/Sidebar";
import { LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

const NOW = Date.now();

function makeSession(
  id: string,
  projectId: string,
  title: string,
  minsAgo: number,
  archived = false,
): Session {
  return {
    id,
    projectId,
    title,
    source: "pideck",
    status: archived ? "archived" : "idle",
    updatedAt: NOW - minsAgo * 60_000,
    model: "deepseek-v4-flash",
    provider: "deepseek",
    filePath: `C:\\sessions\\${id}.jsonl`,
    backend: "pi",
    archivePath: "",
    pinned: false,
    parentSessionId: "",
  };
}

const alphaSessions = Array.from({ length: 24 }, (_, i) =>
  makeSession(`alpha-${i + 1}`, "alpha", `项目会话 ${i + 1}`, i + 1, false),
);
const alphaArchived = Array.from({ length: 18 }, (_, i) =>
  makeSession(`arch-${i + 1}`, "alpha", `归档会话 ${i + 1}`, 200 + i, true),
);
const chatSessions = Array.from({ length: 20 }, (_, i) =>
  makeSession(`chat-${i + 1}`, "chat", `聊天会话 ${i + 1}`, i + 2, false),
);

const allActive = [...alphaSessions, ...chatSessions].sort((a, b) => b.updatedAt - a.updatedAt);

const projects: Project[] = [
  {
    id: "alpha",
    name: "Alpha",
    kind: "local",
    path: "C:\\work\\alpha",
    exists: true,
    environment: "local",
    pinned: false,
    sortOrder: 0,
    lastOpenedAt: NOW,
    sessionCount: alphaSessions.length,
    activeSessionCount: alphaSessions.length,
  },
  {
    id: "chat",
    name: "PiDeck Chat",
    kind: "chat",
    path: "",
    exists: true,
    environment: "local",
    pinned: false,
    sortOrder: 1,
    lastOpenedAt: NOW - 60_000,
    sessionCount: chatSessions.length,
    activeSessionCount: chatSessions.length,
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
    sessionTotal: allActive.length,
    projects,
    groups: [],
    chatProjectId: "chat",
    pinnedSessions: [],
    device: { id: "dev-1", name: "FIXTURE-PC", kind: "desktop" },
    lastSelectedProjectId: "alpha",
    expandedProjectIds: ["alpha"],
  }),
  sessions: async (query = {}) => {
    const base = query.archived
      ? query.projectId === "alpha"
        ? alphaArchived
        : []
      : query.projectId === "alpha"
        ? alphaSessions
        : query.projectId === "chat"
          ? chatSessions
          : allActive;
    const total = base.length;
    const limit = typeof query.limit === "number" && query.limit > 0 ? Math.floor(query.limit) : total;
    return { total, sessions: base.slice(0, limit) };
  },
  sessionsByIds: async () => ({ total: 0, sessions: [] }),
  saveSidebarState: async () => ({ ok: true }),
  indexStatus: async () => ({
    ready: true,
    indexing: false,
    total: allActive.length,
    indexed: allActive.length,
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
      language: "zh-CN",
      defaultBackend: "pi",
      defaultAcpToolId: "",
      acpEnabled: false,
      kimiWorkShareRoot: "",
      customPiSessionDir: "",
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
  chatRuntimes: async () => ({ runtimes: [] }),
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

function Preview() {
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: LIGHT.paper }}>
      <Sidebar wb={wb} p={LIGHT} scheme="light" />
      <View style={{ flex: 1, backgroundColor: LIGHT.canvas }} />
    </View>
  );
}

mount(Preview);
