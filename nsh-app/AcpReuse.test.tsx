import { expect, test } from "nsh/test";
import { coreApi, type ChatImage, type ChatOpenResponse, type ChatState, type HistoryItem, type PideckApi, type Session } from "./ui/api";
import { createWorkbench } from "./ui/workbench";
import { applyLanguage } from "./ui/i18n";

applyLanguage("zh-CN");

const screenshot: ChatImage = {
  type: "image", mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=",
};

for (const text of ["看图", ""]) {
  test(`ACP 未启动时可提交${text ? "图文" : "纯图"}，握手确认能力后发往原运行时`, async () => {
    const gate = deferred<void>();
    const { wb, sends } = setup(gate.promise, { images: { a: true } });
    try {
      wb.selectSession("a");
      await flush();
      wb.draft.set(text);
      wb.setImages([screenshot]);
      const sending = wb.send();
      expect(wb.chat.preparing()).toBe(true);
      expect(sends).toEqual([]);
      gate.resolve();
      await sending;
      expect(sends).toEqual([{ text, id: 10, backend: "acp", images: [screenshot] }]);
      expect(wb.images()).toEqual([]);
      expect(wb.timeline()[0].images).toEqual([screenshot]);
    } finally { gate.resolve(); wb.goHome(); }
  }, 3000);
}

for (const failSend of [false, true]) {
  test(`ACP ${failSend ? "图片发送失败" : "未声明图片能力"}时保留原图文，不产生已发送消息`, async () => {
    const { wb, sends } = setup(undefined, { images: { a: failSend }, sendError: failSend ? "fixture send failed" : undefined });
    try {
      wb.selectSession("a");
      await flush();
      wb.draft.set("保留说明");
      wb.setImages([screenshot]);
      await wb.send();
      expect(sends).toEqual([]);
      expect(wb.draft()).toBe("保留说明");
      expect(wb.images()).toEqual([screenshot]);
      expect(wb.timeline().length).toBe(0);
      expect(wb.toast()?.text.includes(failSend ? "fixture send failed" : "未声明支持图片")).toBe(true);
    } finally { wb.goHome(); }
  }, 3000);
}

test("ACP 图片能力不串到另一会话，斜杠命令仍不能携图", async () => {
  const { wb, sends } = setup(undefined, { images: { a: true, b: false } });
  try {
    wb.selectSession("a");
    await flush();
    wb.warmupEngine();
    await flush();
    expect(wb.imageError()).toBe("");
    wb.draft.set("/help");
    wb.setImages([screenshot]);
    await wb.send();
    expect(wb.toast()?.text).toBe("斜杠命令不能携带图片");
    wb.selectSession("b");
    await flush();
    wb.draft.set("另一会话");
    wb.setImages([screenshot]);
    await wb.send();
    expect(sends).toEqual([]);
    expect(wb.imageError().includes("未声明支持图片")).toBe(true);
    expect(wb.images()).toEqual([screenshot]);
  } finally { wb.goHome(); }
}, 3000);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => { resolve = ok; });
  return { promise, resolve };
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function setup(gate?: Promise<void>, scenario: { images?: Record<string, boolean>; sendError?: string } = {}) {
  const opens: string[] = [];
  const reuseOnlyOpens: string[] = [];
  const sends: Array<{ text: string; id?: number; backend?: string; images?: ChatImage[] }> = [];
  const polls: number[] = [];
  const closes: unknown[] = [];
  const engines = new Map<string, number>();
  const states = new Map<string, ChatState>();
  const snapshots = new Map<string, HistoryItem[]>();
  const records: Session[] = ["a", "b", "pi"].map((id) => ({
    id, title: id, projectId: "p", source: id === "pi" ? "pi" : "acp", backend: id === "pi" ? "pi" : "acp",
    filePath: id === "pi" ? "pi.jsonl" : "", archivePath: id === "pi" ? "" : `${id}.json`,
    acpResumable: id !== "pi", acpToolId: "fixture", status: "ready", updatedAt: 1, model: "", provider: "",
  }));
  let active = "";
  let openEvents: ChatOpenResponse["events"] = [];
  let listedAcp: import("./ui/api").ChatRuntime | undefined;
  const api: PideckApi = {
    ...coreApi,
    history: async (file, _limit, archive) => ({ sessionId: file || archive || "", cwd: "", total: 0, start: 0, hasMore: false,
      items: [], acpState: { configOptions: [{ id: "mode", name: "Mode", type: "select", currentValue: "ask", options: [] }] } }),
    chatOpen: async (_, file, options): Promise<ChatOpenResponse> => {
      const key = options?.sessionId || (file ? "pi" : "a");
      opens.push(key);
      await gate;
      const reused = engines.has(key);
      if (options?.reuseOnly) {
        reuseOnlyOpens.push(key);
        if (!reused && !snapshots.has(key)) throw new Error("原 ACP 会话已关闭");
      }
      if (!reused) engines.set(key, engines.size + 10);
      active = key;
      const liveMessages = snapshots.get(key) || [];
      return { reused: reused || liveMessages.length > 0, backend: options?.backend, engineId: engines.get(key)!, cursor: 5000, events: openEvents, models: [],
        liveMessages, state: states.get(key) || { status: liveMessages.length ? "streaming" : "ready", streaming: liveMessages.length > 0, sessionId: key, supportsImages: scenario.images?.[key] ?? false } };
    },
    chatSend: async (text, images, id, backend) => {
      if (scenario.sendError) throw new Error(scenario.sendError);
      sends.push({ text, id, backend, ...(images?.length ? { images } : {}) });
      states.set(active, { status: "streaming", streaming: true, sessionId: active, supportsImages: scenario.images?.[active] ?? false });
      snapshots.set(active, [
        { id: `user-${active}`, kind: "user", text },
        { id: `answer-${active}`, kind: "assistant", streaming: true, blocks: [{ type: "text", text: `后台回复 ${active}` }] },
      ]);
      return { ok: true };
    },
    chatPoll: async (since) => { polls.push(since); return { cursor: 5000, skipped: false, events: [], models: [],
      state: states.get(active) || { status: snapshots.get(active)?.length ? "streaming" : "ready", streaming: !!snapshots.get(active)?.length, sessionId: active } }; },
    chatSync: async () => ({ state: states.get(active) || { status: "ready", streaming: false, sessionId: active } }),
    chatRuntimes: async () => ({ runtimes: [], acpRuntimes: listedAcp ? [listedAcp] : [] }),
    chatClose: async (target) => { closes.push(target); return { ok: true }; },
  };
  const wb = createWorkbench(api);
  wb.drawerOpen.set(false);
  wb.projects.set([{ id: "p", name: "p", kind: "local", path: "p", environment: "local", exists: true,
    pinned: false, sortOrder: 0, lastOpenedAt: null, sessionCount: records.length, activeSessionCount: 0 }]);
  wb.selectedProjectId.set("p");
  wb.sessions.set(records);
  return { wb, opens, reuseOnlyOpens, sends, polls, closes, engines, snapshots,
    setOpenEvents: (events: ChatOpenResponse["events"]) => { openEvents = events; },
    setListedAcp: (runtime: import("./ui/api").ChatRuntime) => { listedAcp = runtime; },
  };
}

for (const warmup of [false, true]) {
  test(`ACP ${warmup ? "预热中" : "未手动启动"}直接发送，启动完成后自动发出一次`, async () => {
    const gate = deferred<void>();
    const { wb, opens, sends } = setup(gate.promise);
    try {
      wb.selectSession("a");
      await flush();
      if (warmup) wb.warmupEngine();
      wb.draft.set("直接发送");
      const sending = wb.send();
      expect(wb.draft()).toBe("");
      expect(wb.chat.preparing()).toBe(true);
      expect(sends).toEqual([]);
      expect(opens).toEqual(["a"]);
      gate.resolve();
      await sending;
      expect(opens).toEqual(["a"]);
      expect(sends).toEqual([{ text: "直接发送", id: 10, backend: "acp" }]);
    } finally { gate.resolve(); wb.goHome(); }
  }, 3000);
}

for (const other of ["pi", "b"]) {
  test(`ACP A 切到 ${other} 再切回，复用进程并采用最新快照，不重放过期游标`, async () => {
    const { wb, opens, sends, polls, closes, engines } = setup();
    try {
      wb.selectSession("a");
      await flush();
      wb.draft.set("问题 a");
      await wb.send();
      const id = sends[0].id;
      wb.selectSession(other);
      await flush();
      wb.draft.set(`问题 ${other}`);
      await wb.send();
      wb.selectSession("a");
      await flush();
      expect(wb.chat.status()).toBe("streaming");
      expect(engines.get("a")).toBe(id);
      expect(polls.at(-1)).toBe(5000);
      expect(wb.timeline().filter((row) => row.kind === "user").map((row) => row.text)).toEqual(["问题 a"]);
      expect(wb.timeline().find((row) => row.kind === "assistant")?.blocks).toEqual([{ type: "text", text: "后台回复 a" }]);
      expect(opens).toEqual(["a", other, "a"]);
      expect(engines.size).toBe(2);
      expect(sends.length).toBe(2);
      expect(closes).toEqual([]);
    } finally { wb.goHome(); }
  }, 3000);
}

test("ACP 重新挂载恢复快照中的待审批卡片", async () => {
  const { wb, setOpenEvents } = setup();
  try {
    wb.selectSession("a");
    await flush();
    wb.draft.set("问题 a");
    await wb.send();
    wb.selectSession("pi");
    await flush();
    setOpenEvents([{ kind: "permission_request", id: "pending", title: "待确认工具", options: [{ optionId: "allow", name: "允许本次" }] }]);
    wb.selectSession("a");
    await flush();
    expect(wb.chat.permission()?.id).toBe("pending");
    expect(wb.timeline().find((row) => row.kind === "assistant")?.blocks?.length).toBe(1);
  } finally { wb.goHome(); }
}, 3000);

test("无本地发送记录的 ACP 根据后台运行时重新挂载，接收快照而非等待结束", async () => {
  const { wb, setListedAcp, snapshots } = setup();
  try {
    snapshots.set("a", [{ id: "external-user", kind: "user", text: "其他入口发送" },
      { id: "external-answer", kind: "assistant", streaming: true, blocks: [{ type: "text", text: "正在后台回复" }] }]);
    setListedAcp({ runtimeId: 10, backend: "acp", projectId: "p", sessionId: "a", status: "streaming", streaming: true, alive: true });
    await wb.releaseIdleAgents(true);
    wb.selectSession("a");
    await flush();
    expect(wb.chat.status()).toBe("streaming");
    expect(wb.timeline().find((row) => row.kind === "assistant")?.blocks).toEqual([{ type: "text", text: "正在后台回复" }]);
  } finally { wb.goHome(); }
}, 3000);

test("ACP 后台进程已退出时切回只浏览历史，不自动重新启动", async () => {
  const { wb, opens, reuseOnlyOpens, engines, snapshots } = setup();
  try {
    wb.selectSession("a");
    await flush();
    wb.draft.set("首次问题");
    await wb.send();
    wb.selectSession("pi");
    await flush();
    engines.delete("a");
    snapshots.delete("a");
    wb.selectSession("a");
    await flush();
    expect(reuseOnlyOpens).toEqual(["a"]);
    expect(engines.has("a")).toBe(false);
    expect(wb.chat.status()).toBe("idle");
    wb.selectSession("pi");
    await flush();
    wb.selectSession("a");
    await flush();
    expect(opens).toEqual(["a", "a"]);
    wb.draft.set("重新连接后发送");
    await wb.send();
    expect(engines.has("a")).toBe(true);
    expect(opens).toEqual(["a", "a", "a"]);
  } finally { wb.goHome(); }
}, 3000);

test("释放空闲进程分别定向 pi 和 ACP，不混用两类数字 ID", async () => {
  const { wb, closes } = setup();
  try {
    wb.selectSession("pi");
    await flush();
    await wb.releaseIdleAgents(true);
    expect(closes).toEqual([{ allIdle: true, keepActive: true }, { backend: "acp", allIdle: true, keepActive: false }]);
  } finally { wb.goHome(); }
}, 3000);

test("关闭后台 ACP 按会话定向，不关闭前台的另一个 ACP", async () => {
  const { wb, closes } = setup();
  try {
    for (const id of ["a", "b"]) {
      wb.selectSession(id);
      await flush();
      wb.draft.set(id);
      await wb.send();
    }
    await wb.closeAgent(wb.sessions().find((row) => row.id === "a")!);
    expect(closes).toEqual([{ backend: "acp", sessionId: "a" }]);
    expect(wb.chat.status()).toBe("streaming");
    expect(wb.selectedSessionId()).toBe("b");
  } finally { wb.goHome(); }
}, 3000);
