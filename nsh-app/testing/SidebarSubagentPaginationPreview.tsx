import { mount, View } from "nsh";
import { coreApi, type Project, type Session } from "../ui/api";
import { Sidebar } from "../ui/Sidebar";
import { paletteFor } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

const NOW = Date.now();

function makeSession(
  id: string,
  projectId: string,
  title: string,
  minsAgo: number,
  overrides: Partial<Session> = {},
): Session {
  return {
    id,
    projectId,
    title,
    source: "pideck",
    status: "idle",
    updatedAt: NOW - minsAgo * 60_000,
    model: "deepseek-v4-flash",
    provider: "deepseek",
    filePath: `C:\\sessions\\${id}.jsonl`,
    backend: "pi",
    archivePath: "",
    pinned: false,
    parentSessionId: "",
    ...overrides,
  };
}

const alphaRoots = Array.from({ length: 34 }, (_, i) =>
  makeSession(`alpha-${i + 1}`, "alpha", `项目会话 ${i + 1}`, i * 2 + 1),
);
const alphaSubagents = [
  ...Array.from({ length: 35 }, (_, i) => makeSession(`bulk-${i}`, "alpha", `并行任务 ${i + 1}`, 4 + i, {
    parentSessionId: "alpha-2", isSubagent: true,
  })),
  makeSession("alpha-1-sub-1", "alpha", "研究子代理", 2, {
    parentSessionId: "alpha-1",
    isSubagent: true,
  }),
  makeSession("alpha-1-sub-2", "alpha", "代码审查子代理", 3, {
    parentSessionId: "alpha-1",
    isSubagent: true,
  }),
  makeSession("alpha-12-sub-1", "alpha", "分页内子代理", 24, {
    parentSessionId: "alpha-12",
    isSubagent: true,
  }),
];
const alphaSessions = [...alphaRoots, ...alphaSubagents].sort((a, b) => b.updatedAt - a.updatedAt);

const alphaArchived = [
  ...Array.from({ length: 18 }, (_, i) =>
    makeSession(`arch-${i + 1}`, "alpha", `归档会话 ${i + 1}`, 200 + i * 2, { status: "archived" }),
  ),
  makeSession("arch-1-sub-1", "alpha", "归档子代理", 201, {
    status: "archived",
    parentSessionId: "arch-1",
    isSubagent: true,
  }),
].sort((a, b) => b.updatedAt - a.updatedAt);

const chatSessions = [
  ...Array.from({ length: 20 }, (_, i) =>
    makeSession(`chat-${i + 1}`, "chat", `聊天会话 ${i + 1}`, i * 2 + 2),
  ),
  makeSession("chat-1-sub-1", "chat", "聊天子代理", 3, {
    parentSessionId: "chat-1",
    isSubagent: true,
  }),
].sort((a, b) => b.updatedAt - a.updatedAt);

const allActive = [...alphaSessions, ...chatSessions].sort((a, b) => b.updatedAt - a.updatedAt);

function sliceLikeStore(list: Session[], limit: number): Session[] {
  if (list.length <= limit) return list.slice();
  const keptRootIds = new Set<string>();
  for (const s of list) {
    if (!s.parentSessionId && keptRootIds.size < limit) {
      keptRootIds.add(s.id);
    }
  }
  return list.filter((s) => (!s.parentSessionId ? keptRootIds.has(s.id) : keptRootIds.has(s.parentSessionId)));
}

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
    return { total, sessions: sliceLikeStore(base, limit) };
  },
  sessionsByIds: async () => ({ total: 0, sessions: [] }),
  history: async (file) => ({
    sessionId: file,
    cwd: "",
    items: [],
    total: 0,
    start: 0,
    hasMore: false,
  }),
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
  const p = paletteFor("bright-white");
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: p.paper }}>
      <Sidebar wb={wb} p={p} scheme="light" />
      <View style={{ flex: 1, backgroundColor: p.canvas }} />
    </View>
  );
}

mount(Preview);
