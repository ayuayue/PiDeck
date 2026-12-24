// 只给 `nsh test` 用的固定数据外壳：不依赖本机 PiDeck 用户目录，也不拉起真实 pi。
import { mount } from "nsh";
import { AppShell } from "./AppShell";
import type {
  ChatEvent,
  ChatOpenResponse,
  ChatPollResponse,
  ChatState,
  FileEntry,
  GitDiff,
  GitStatus,
  HistoryItem,
  HistoryResponse,
  ModelInfo,
  PideckApi,
  PiStatus,
  Project,
  Session,
} from "./api";
import { createWorkbench } from "./workbench";

const now = Date.now();

const projects: Project[] = [
  {
    id: "p1",
    name: "Alpha",
    kind: "local",
    path: "C:\\work\\alpha",
    environment: "native",
    pinned: false,
    sortOrder: 1,
    lastOpenedAt: 100,
    exists: true,
    sessionCount: 2,
    activeSessionCount: 2,
  },
  {
    id: "p2",
    name: "Beta",
    kind: "local",
    path: "C:\\work\\beta",
    environment: "native",
    pinned: true,
    sortOrder: 0,
    lastOpenedAt: 200,
    exists: true,
    sessionCount: 2,
    activeSessionCount: 1,
  },
];

const sessionsByProject: Record<string, Session[]> = {
  p1: [
    {
      id: "s1",
      projectId: "p1",
      title: "重构 PiDeck",
      source: "pi",
      status: "active",
      updatedAt: now - 5 * 60_000,
      model: "deepseek-v4-flash",
      provider: "deepseek",
      filePath: "C:\\sessions\\s1.jsonl",
      backend: "pi",
      archivePath: "",
    },
    {
      id: "s2",
      projectId: "p1",
      title: "修复登录",
      source: "dsh",
      status: "active",
      updatedAt: now - 3 * 3600_000,
      model: "gpt-5.4",
      provider: "openai",
      filePath: "",
      backend: "dsh",
      archivePath: "",
    },
  ],
  p2: [
    {
      id: "s3",
      projectId: "p2",
      title: "Beta 会话",
      source: "acp",
      status: "active",
      updatedAt: now - 2 * 86400_000,
      model: "claude-sonnet",
      provider: "anthropic",
      filePath: "C:\\sessions\\s3.jsonl",
      backend: "acp",
      archivePath: "",
    },
    {
      id: "s4",
      projectId: "p2",
      title: "Beta 规划",
      source: "pi",
      status: "active",
      updatedAt: now - 45 * 60_000,
      model: "gpt-5.4",
      provider: "openai",
      filePath: "C:\\sessions\\s4.jsonl",
      backend: "pi",
      archivePath: "",
    },
  ],
};

const historyByFile: Record<string, HistoryResponse> = {
  "C:\\sessions\\s1.jsonl": {
    sessionId: "s1",
    cwd: "C:\\work\\alpha",
    total: 4,
    start: 0,
    hasMore: false,
    items: [
      { id: "u1", kind: "user", text: "继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。", timestamp: now - 600_000 },
      {
        id: "a1",
        kind: "assistant",
        timestamp: now - 590_000,
        stopReason: "stop",
        model: "deepseek-v4-flash",
        blocks: [
          { type: "thinking", text: "先确认现有三栏布局，再读取 AppShell.tsx，最后补齐时间线与输入框。" },
          {
            type: "tool",
            id: "t1",
            name: "read",
            args: { path: "ui/AppShell.tsx" },
            summary: "ui/AppShell.tsx",
            done: true,
            isError: false,
            durationMs: 42,
            result: "export function AppShell() {\n  return <Workbench />;\n}",
          },
          {
            type: "tool",
            id: "t2",
            name: "bash",
            args: { command: "nsh check" },
            summary: "nsh check",
            done: true,
            isError: false,
            durationMs: 1280,
            result: "checked 14 files, 0 errors",
          },
          {
            type: "text",
            text: "已读取 `ui/AppShell.tsx`，三栏结构确认完毕。\n\n下一步：\n\n- 补齐 **会话时间线** 与流式渲染\n- 接入右侧文件 / Git 抽屉\n- 保留 `Ctrl+K` 命令面板",
          },
        ],
      },
      { id: "u2", kind: "user", text: "好，继续。", timestamp: now - 520_000 },
      {
        id: "a2",
        kind: "assistant",
        timestamp: now - 500_000,
        stopReason: "stop",
        blocks: [
          {
            type: "tool",
            id: "t3",
            name: "bash",
            args: { command: "nsh test" },
            summary: "nsh test",
            done: true,
            isError: false,
            durationMs: 920,
            result: "7 passed",
          },
          { type: "text", text: "测试全部通过，第一版界面已可上手。" },
        ],
      },
    ],
  },
  "C:\\sessions\\s4.jsonl": {
    sessionId: "s4",
    cwd: "C:\\work\\beta",
    total: 4,
    start: 2,
    hasMore: true,
    items: [
      { id: "u4", kind: "user", text: "梳理 Beta 的发布清单。", timestamp: now - 45 * 60_000 },
      {
        id: "a4",
        kind: "assistant",
        timestamp: now - 44 * 60_000,
        stopReason: "stop",
        blocks: [{ type: "text", text: "发布清单已整理：构建、签名、冒烟测试、回滚预案。" }],
      },
    ],
  },
};

const olderBetaItems: HistoryItem[] = [
  { id: "u0", kind: "user", text: "先看 Git 状态与未提交文件。", timestamp: now - 50 * 60_000 },
  {
    id: "a0",
    kind: "assistant",
    timestamp: now - 49 * 60_000,
    stopReason: "stop",
    blocks: [{ type: "text", text: "当前分支 nsh，有 2 项未提交改动。" }],
  },
];

const treeByDir: Record<string, FileEntry[]> = {
  "": [
    { name: "src", path: "src", isDir: true, size: 0 },
    { name: "README.md", path: "README.md", isDir: false, size: 1840 },
    { name: "package.json", path: "package.json", isDir: false, size: 620 },
  ],
  src: [
    { name: "main.ts", path: "src/main.ts", isDir: false, size: 320 },
    { name: "App.tsx", path: "src/App.tsx", isDir: false, size: 1240 },
  ],
};

const fileContents: Record<string, string> = {
  "README.md": "# Alpha\n\nPiDeck NSH 重构夹具项目。\n\n- 三栏工作台\n- 会话时间线\n- 文件与 Git 抽屉\n",
  "package.json": '{\n  "name": "alpha-fixture",\n  "version": "0.1.0",\n  "private": true\n}\n',
  "src/main.ts": 'import { mount } from "nsh";\nimport { App } from "./App";\n\nmount(App);\n',
  "src/App.tsx": 'export function App() {\n  return <main>Hello Alpha</main>;\n}\n',
};

const models: ModelInfo[] = [
  { provider: "deepseek", id: "deepseek-v4", name: "DeepSeek V4", reasoning: true },
  { provider: "openai", id: "gpt-5.4", name: "GPT-5.4", reasoning: true },
  { provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet", reasoning: false },
];

let engineId = 0;
let chatEvents: ChatEvent[] = [];
let liveState: ChatState = {
  status: "ready",
  streaming: false,
  error: null,
  sessionFile: null,
  sessionId: null,
  model: models[0],
  thinkingLevel: "high",
  retry: null,
  updatedAt: now,
};

function snapshot(): ChatState {
  return { ...liveState, retry: null };
}

const piStatus: PiStatus = {
  available: true,
  command: "C:\\fixture\\node.exe",
  version: "1.10.0",
  agentDir: "C:\\fixture\\agent",
};

const api: PideckApi = {
  info: async () => ({
    name: "PiDeck",
    mode: "nsh",
    version: "0.1.0",
    dataDir: "C:\\fixture",
    projectsFile: "C:\\fixture\\projects.json",
    catalogFile: "C:\\fixture\\session-catalog.json",
  }),
  projects: async () => ({ schemaVersion: 2, revision: 1, sessionTotal: 4, projects }),
  sessions: async (query = {}) => {
    const list = query.projectId
      ? sessionsByProject[query.projectId] ?? []
      : Object.values(sessionsByProject)
          .flat()
          .sort((a, b) => b.updatedAt - a.updatedAt);
    const needle = query.query?.trim().toLowerCase() ?? "";
    const filtered = needle
      ? list.filter(
          (session) =>
            session.title.toLowerCase().includes(needle) ||
            session.model.toLowerCase().includes(needle) ||
            session.provider.toLowerCase().includes(needle),
        )
      : list;
    return { total: filtered.length, sessions: filtered };
  },
  history: async (filePath, _limit, _archivePath, beforeIndex) => {
    const res = historyByFile[filePath];
    if (!res) throw new Error(`fixture 中没有历史：${filePath}`);
    if (filePath === "C:\\sessions\\s4.jsonl" && beforeIndex !== undefined) {
      return { sessionId: "s4", cwd: "C:\\work\\beta", total: 4, start: 0, hasMore: false, items: olderBetaItems };
    }
    return res;
  },
  fileTree: async (_projectId, path = "") => {
    const entries = treeByDir[path] ?? [];
    return { path, entries, total: entries.length, truncated: false };
  },
  fileRead: async (_projectId, path) => {
    const text = fileContents[path];
    if (text === undefined) throw new Error(`fixture 中没有文件：${path}`);
    return {
      path,
      name: path.split("/").pop() ?? path,
      size: text.length,
      binary: false,
      truncated: false,
      content: text,
    };
  },
  gitStatus: async (projectId): Promise<GitStatus> => {
    if (projectId !== "p1") {
      return { isRepo: false, branch: "", files: [], clean: true };
    }
    return {
      isRepo: true,
      branch: "nsh",
      clean: false,
      files: [
        { path: "ui/AppShell.tsx", index: " ", worktree: "M", status: "M" },
        { path: "README.md", index: " ", worktree: "?", status: "?" },
      ],
    };
  },
  gitDiff: async (_projectId, path = ""): Promise<GitDiff> => {
    if (path === "README.md") {
      return {
        diff: "diff --git a/README.md b/README.md\nnew file mode 100644\n@@ -0,0 +1,2 @@\n+# Alpha\n+PiDeck fixture",
        truncated: false,
      };
    }
    return {
      diff: "diff --git a/ui/AppShell.tsx b/ui/AppShell.tsx\nindex 1111111..2222222 100644\n@@ -1,3 +1,4 @@\n export function AppShell() {\n-  return <Old />;\n+  return <Workbench />;\n }\n",
      truncated: false,
    };
  },
  piStatus: async () => piStatus,
  chatOpen: async (_projectId, sessionFile): Promise<ChatOpenResponse> => {
    engineId += 1;
    chatEvents = [];
    const file = sessionFile ?? "C:\\fixture\\sessions\\live.jsonl";
    liveState = {
      ...liveState,
      status: "ready",
      streaming: false,
      error: null,
      sessionFile: file,
      sessionId: sessionFile ? `live-${sessionFile}` : "live-new",
      retry: null,
    };
    return {
      reused: false,
      engineId,
      cursor: 0,
      events: [],
      state: snapshot(),
      models,
    };
  },
  chatPoll: async (since): Promise<ChatPollResponse> => {
    const events = chatEvents.slice(since);
    return {
      cursor: chatEvents.length,
      events,
      skipped: false,
      state: snapshot(),
      models,
    };
  },
  chatSend: async (message) => {
    const reply = `已收到：${message}。\n\n- 工具读取完成\n- 步骤已记录`;
    chatEvents = [
      { kind: "user_message", id: "u-live", text: message },
      { kind: "assistant_start", id: "a-live" },
      { kind: "thinking_delta", delta: "先检查文件，再给出结论。" },
      { kind: "text_delta", delta: "已收到：" },
      { kind: "text_delta", delta: `${message}。` },
      {
        kind: "tool_start",
        toolCallId: "tl1",
        toolName: "read",
        args: { path: "README.md" },
        summary: "README.md",
      },
      {
        kind: "tool_end",
        toolCallId: "tl1",
        toolName: "read",
        isError: false,
        durationMs: 18,
        preview: "# Alpha\n\nPiDeck NSH 重构夹具项目。",
      },
      { kind: "text_delta", delta: "\n\n- 工具读取完成\n- 步骤已记录" },
      {
        kind: "assistant_end",
        id: "a-live",
        blocks: [
          { type: "thinking", text: "先检查文件，再给出结论。" },
          { type: "text", text: reply },
          { type: "tool", id: "tl1", name: "read", args: { path: "README.md" }, summary: "README.md", done: true, isError: false, durationMs: 18, result: "# Alpha\n\nPiDeck NSH 重构夹具项目。" },
        ],
        stopReason: "stop",
      },
      { kind: "settled", aborted: false },
    ];
    return { ok: true };
  },
  chatAbort: async () => ({ ok: true }),
  chatSetModel: async (provider, modelId) => {
    const found = models.find((m) => m.provider === provider && m.id === modelId);
    if (found) liveState = { ...liveState, model: found };
    return { ok: true, state: snapshot() };
  },
  chatSetThinking: async (level) => {
    liveState = { ...liveState, thinkingLevel: level };
    return { ok: true, state: snapshot() };
  },
  chatSync: async () => ({ state: snapshot() }),
  chatClose: async () => {
    chatEvents = [];
    return { ok: true };
  },
};

const wb = createWorkbench(api);
wb.refresh();

function Preview() {
  return <AppShell wb={wb} />;
}

mount(Preview);