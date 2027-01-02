import { expect, test } from "nsh/test";
import { coreApi, type ChatPollResponse, type PideckApi, type Session } from "./ui/api";
import { applyLanguage } from "./ui/i18n";
import { formatRetryStatus } from "./ui/Timeline";
import { createWorkbench } from "./ui/workbench";

applyLanguage("zh-CN");

// 手动控制 RPC 完成顺序，模拟切换后旧会话才返回，不依赖真实 pi 进程。
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function session(id: string): Session {
  return {
    id, title: id, projectId: "p", source: "pi", backend: "pi", filePath: `${id}.jsonl`,
    archivePath: "", status: "ready", updatedAt: 1, model: "", provider: "",
  };
}

const ready = { status: "ready", streaming: false };
const emptyPoll: ChatPollResponse = { events: [], cursor: 0, skipped: false, state: ready, models: [] };

function setup(overrides: Partial<PideckApi> = {}) {
  const api = {
    ...coreApi,
    chatRuntimes: async () => ({ runtimes: [], activeRuntimeId: null, maxRuntimes: 4 }),
  };
  const wb = createWorkbench({
    ...api,
    history: async (file) => ({ sessionId: file, items: [], cwd: "", total: 0, start: 0, hasMore: false }),
    chatOpen: async (_, file) => ({
      reused: false, engineId: file === "a.jsonl" ? 1 : 2, cursor: 0, models: [], events: [],
      state: { ...ready, sessionFile: file },
    }),
    chatPoll: async () => emptyPoll,
    chatClose: async () => ({ ok: true }),
    chatSend: async () => ({ ok: true }),
    ...overrides,
  });
  wb.drawerOpen.set(false);
  wb.projects.set([{
    id: "p", name: "p", kind: "local", path: "p", environment: "local", exists: true, pinned: false,
    sortOrder: 0, lastOpenedAt: null, sessionCount: 2, activeSessionCount: 0,
  }]);
  wb.selectedProjectId.set("p");
  wb.sessions.set([session("a"), session("b")]);
  async function select(id: string) {
    wb.selectSession(id);
    await Promise.resolve();
    await Promise.resolve();
    wb.warmupEngine();
    await Promise.resolve();
    await Promise.resolve();
    expect(wb.chat.sessionFile()).toBe(`${id}.jsonl`);
  }
  return { wb, select };
}

test("远处刻度一次定向读取，保留最新消息，空缺可按页补齐", async () => {
  const calls: number[] = [];
  const items = Array.from({ length: 502 }, (_, offset) => ({ id: String(offset), kind: "user" as const, text: String(offset) }));
  const { wb, select } = setup({
    async history(file, limit, _archive, before) {
      const end = before ?? items.length;
      calls.push(end);
      const start = before === undefined ? 500 : Math.max(0, end - (limit ?? 200));
      return { sessionId: file, cwd: "", total: items.length, start, hasMore: start > 0,
        boundaryId: items[end]?.id ?? null,
        items: items.slice(start, end), earlierTurns: before === undefined
          ? items.slice(0, start).map(({ id, text }, offset) => ({ id, offset, preview: text })) : undefined };
    },
  });
  try {
    await select("a");
    await wb.loadEarlier(0);
    expect(calls.length).toBe(2);
    expect(calls[1] <= 200).toBe(true);
    expect(wb.timeline()[0].id).toBe("0");
    expect(wb.timeline().at(-1)?.id).toBe("501");
    expect(wb.historyStart()).toBe(0);
    expect(wb.historyHasMore()).toBe(true);
    expect(await wb.loadEarlier(250)).toBe(true);
    expect(wb.timeline().filter((row) => row.historyGap).length).toBe(2);
    while (wb.historyHasMore() && calls.length < 10) {
      const gap = wb.timeline().find((row) => row.historyGap)?.historyGap;
      if (!gap) break;
      await wb.loadEarlier(undefined, gap);
    }
    expect(wb.timeline().map((row) => row.id)).toEqual(items.map((row) => row.id));
    expect(wb.historyHasMore()).toBe(false);
    await select("b");
    expect(wb.timeline().length).toBe(2);
  } finally { wb.goHome(); }
});

test("分页边界移动后按稳定 ID 重新定位，不把旧页拼到新分支", async () => {
  const calls: (string | undefined)[] = [];
  const { wb, select } = setup({
    async history(file, limit, _archive, before, _turns, beforeId) {
      calls.push(beforeId);
      const ids = calls.length === 1 ? ["anchor", "old"] : ["added", "anchor", "new"];
      const start = before === undefined ? ids.length - 1 : Math.max(0, before - (limit ?? 200));
      return { sessionId: file, cwd: "", total: ids.length, start, hasMore: !!start,
        branchRevision: ids.at(-1), boundaryId: ids[before ?? ids.length],
        cursorMismatch: before !== undefined && beforeId !== ids[before],
        items: ids.slice(start, before).map(id => ({id, kind: "user", text: id})),
        earlierTurns: ids.slice(0, start).map((id, offset) => ({id, offset, preview: id})) };
    },
  });
  try {
    await select("a");
    expect(await wb.loadEarlier(0)).toBe(true);
    expect(calls).toEqual([undefined, "old", undefined, "new"]);
    expect(wb.timeline().map(r => r.id)).toEqual(["anchor", "new"]);
    expect(wb.historyStart()).toBe(1);
    expect(await wb.loadEarlier()).toBe(true);
    expect(wb.timeline().map(r => r.id)).toEqual(["added", "anchor", "new"]);
  } finally { wb.goHome(); }
});

test("同一边界下分支变化只刷新一次，连续失配保留可读内容", async () => {
  let calls = 0;
  const { wb, select } = setup({
    async history(file, _limit, _archive, before) {
      calls++;
      const start = before === undefined ? 1 : 0;
      return { sessionId: file, cwd: "", total: 2, start, hasMore: !!start,
        branchRevision: String(calls), boundaryId: "tail",
        items: [{id: start ? "tail" : "wrong", kind: "user", text: String(calls)}] };
    },
  });
  try {
    await select("a");
    expect(await wb.loadEarlier()).toBe(false);
    expect(calls).toBe(4);
    expect(wb.timeline().map(r => r.id)).toEqual(["tail"]);
    expect(wb.timeline()[0].text).toBe("3");
    expect(wb.historyLoadingMore()).toBe(false);
  } finally { wb.goHome(); }
});

test("旧会话的分页返回不会覆盖新会话或解除新会话的加载状态", async () => {
  const a = deferred<void>();
  const b = deferred<void>();
  const { wb, select } = setup({
    async history(file, _limit, _archive, before) {
      const start = before === undefined ? 1 : 0;
      if (!start) await (file === "a.jsonl" ? a : b).promise;
      return { sessionId: file, cwd: "", total: 2, start, hasMore: !!start,
        boundaryId: before === undefined ? null : file + before,
        items: [{ id: file + start, kind: "user", text: file }],
        earlierTurns: [{ id: file + 0, offset: 0, preview: file }] };
    },
  });
  try {
    await select("a");
    const old = wb.loadEarlier(0);
    await select("b");
    const current = wb.loadEarlier();
    a.resolve();
    expect(await old).toBe(false);
    expect(wb.historyLoadingMore()).toBe(true);
    expect(wb.historyTurns()[0].id).toBe("b.jsonl0");
    expect(wb.timeline().map((row) => row.id)).toEqual(["b.jsonl1"]);
    b.resolve();
    expect(await current).toBe(true);
    expect(wb.historyLoadingMore()).toBe(false);
    expect(wb.timeline().map((row) => row.id)).toEqual(["b.jsonl0", "b.jsonl1"]);
  } finally { wb.goHome(); }
});

// 只放行一次真实轮询；每个用例结束时都卸载引擎，避免定时器串入后续测试。
test("搜索索引就绪时复用输入防抖，不重复发起同一查询", async () => {
  const queries: string[] = [];
  const { wb } = setup({
    indexStatus: async () => ({ ready: true, indexing: false, total: 0, indexed: 0, errors: 0, startedAt: 0, finishedAt: 1 }),
    searchSessions: async (query) => {
      queries.push(query);
      return { total: 0, results: [], indexing: false, indexed: 0, totalDocs: 0 };
    },
  });
  wb.setSearchQuery("旧");
  wb.setSearchQuery("新");
  wb.refreshIndex();
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(queries).toEqual(["新"]);
  expect(wb.searchStatus()).toBe("ready");
});

test("空闲聊天降低轮询频率，发送后立即恢复快速轮询", async () => {
  let calls = 0;
  const first = deferred<void>();
  const { wb, select } = setup({
    chatPoll: async () => {
      calls++;
      first.resolve();
      return emptyPoll;
    },
  });
  try {
    await select("a");
    await first.promise;
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(calls).toBe(1);
    wb.draft.set("继续");
    await wb.send();
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(calls > 1).toBe(true);
  } finally { wb.goHome(); }
}, 3000);

test("只有前台终端在持续输出时补拉，隐藏后与后台标签一起恢复常规轮询", async () => {
  const tab = { projectId: "p", shell: "sh", shellLabel: "sh", title: "sh", cwd: "p", startedAt: 1, running: true, exitCode: null };
  const calls: string[] = [];
  const extra = deferred<void>();
  const next = deferred<void>();
  const { wb } = setup({
    terminalShells: async () => ({ shells: [], default: "sh" }),
    terminalList: async () => ({ tabs: ["front", "back"].map((id) => ({ ...tab, id })) }),
    terminalPoll: async (id, since) => {
      calls.push(id);
      if (id === "front" && since === 1) extra.resolve();
      if (id === "back" && since === 2) next.resolve();
      return { id, cursor: since + 1, data: "A", dropped: false, running: true, exitCode: null };
    },
  });
  try {
    wb.drawerTab.set("terminal");
    wb.drawerOpen.set(true);
    await wb.ensureTerminal();
    await extra.promise;
    expect(calls).toEqual(["front", "back", "front"]);
    wb.drawerOpen.set(false);
    await next.promise;
    expect(calls.slice(3)).toEqual(["front", "back", "front", "back"]);
  } finally {
    wb.terminal.tabs.set([]);
    wb.goHome();
  }
}, 3000);

test("终端空轮询保留标签引用，停止时串行补拉尾部输出", async () => {
  const tab = { id: "t", projectId: "p", shell: "sh", shellLabel: "sh", title: "sh", cwd: "p", startedAt: 1, running: true, exitCode: null };
  const empty = { id: "t", cursor: 0, data: "", dropped: false, running: true, exitCode: null };
  const initial = deferred<typeof empty>();
  const pending = deferred<typeof empty>();
  const started = deferred<void>();
  const cursors: number[] = [];
  const { wb } = setup({
    terminalShells: async () => ({ shells: [], default: "sh" }),
    terminalList: async () => ({ tabs: [tab] }),
    terminalPoll: async (_, since) => {
      cursors.push(since);
      if (cursors.length === 1) return initial.promise;
      if (cursors.length === 2) {
        started.resolve();
        return pending.promise;
      }
      return { ...empty, data: since === 0 ? "AB" : "B", cursor: 2, running: false, exitCode: 0 };
    },
    terminalStop: async () => ({ ok: true, tab: { ...tab, running: false, exitCode: 0 } }),
  });
  try {
    await wb.ensureTerminal();
    const tabs = wb.terminal.tabs();
    initial.resolve(empty);
    await started.promise;
    const unchanged = wb.terminal.tabs() === tabs;
    const stopping = wb.stopTerminal();
    await Promise.resolve();
    const count = cursors.length;
    pending.resolve({ ...empty, data: "A", cursor: 1 });
    await stopping;
    expect(count).toBe(2);
    expect(unchanged).toBe(true);
    expect(wb.activeTerminal()?.output).toBe(tabs[0].output + "AB");
    expect(wb.activeTerminal()?.running).toBe(false);
  } finally { wb.goHome(); }
}, 3000);

function controlledPoll() {
  const started = deferred<void>();
  const result = deferred<ChatPollResponse>();
  return {
    started,
    chatPoll: () => { started.resolve(); return result.promise; },
    async deliver(response: Partial<ChatPollResponse>) {
      await started.promise;
      result.resolve({ ...emptyPoll, ...response });
      await Promise.resolve();
    },
  };
}

function queueSetup(overrides: Partial<PideckApi> = {}) {
  const poll = controlledPoll();
  const sent: string[] = [];
  const { wb, select } = setup({
    chatPoll: poll.chatPoll,
    chatAbort: async () => ({ ok: true }),
    chatSync: async () => ({ state: ready }),
    chatSend: async (text) => { sent.push(text); return { ok: true }; },
    sessions: async () => ({ sessions: [session("a"), session("b")], total: 2 }),
    ...overrides,
  });
  async function start() {
    await select("a");
    wb.chat.streaming.set(true);
    for (const text of ["第二条", "第三条"]) {
      wb.draft.set(text);
      await wb.send();
      expect(wb.draft()).toBe("");
    }
    wb.draft.set("写到一半");
  }
  return { wb, select, start, sent, poll };
}

test("压缩失败恢复指令、暂停队列，迟到的压缩事件不会留下重复提示", async () => {
  const compact = deferred<{ ok: boolean }>();
  const started = deferred<void>();
  const { wb, select, poll, sent } = queueSetup({
    chatCompact: (focus) => {
      expect(focus).toBe("测试记录");
      started.resolve();
      return compact.promise;
    },
  });
  try {
    await select("a");
    wb.draft.set("/compact 测试记录");
    const task = wb.send();
    await started.promise;
    expect(wb.chat.sending()).toBe(false);
    expect(wb.chat.compacting()).toBe(true);
    expect(await wb.compactContext()).toBe(false);
    wb.draft.set("请继续");
    await wb.send();
    compact.reject(new Error("上下文太短"));
    await task;
    await poll.deliver({ events: [
      { kind: "notice", compacting: true, text: "正在压缩上下文…" },
      { kind: "notice", manualCompaction: true, compacted: false, text: "压缩失败" },
    ] });
    expect(wb.chat.compacting()).toBe(false);
    expect(wb.draft()).toBe("/compact 测试记录");
    expect(wb.queuePaused()).toBe(true);
    expect(wb.queued()[0].text).toBe("请继续");
    expect(sent.length).toBe(0);
    expect(wb.timeline().length).toBe(0);
  } finally { wb.goHome(); }
}, 3000);

test("切换会话后旧压缩返回，不清除新会话的压缩状态", async () => {
  const first = deferred<{ ok: boolean }>();
  const second = deferred<{ ok: boolean }>();
  const started = deferred<void>();
  const { wb, select } = queueSetup({ chatCompact: (focus) => {
    if (focus === "A") { started.resolve(); return first.promise; }
    return second.promise;
  } });
  try {
    await select("a");
    const a = wb.compactContext("A");
    await started.promise;
    await select("b");
    expect(wb.chat.compacting()).toBe(false);
    const b = wb.compactContext("B");
    first.resolve({ ok: true });
    await a;
    expect(wb.chat.compacting()).toBe(true);
    second.resolve({ ok: true });
    expect(await b).toBe(true);
    expect(wb.chat.compacting()).toBe(false);
  } finally { wb.goHome(); }
}, 3000);

const settled = { kind: "settled", aborted: false };
const screenshot = { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=" } as const;

test("首轮未收录时新建会话使用独立运行时，旧轮询不能回填或混入队列", async () => {
  const poll = controlledPoll();
  let opens = 0;
  const sent: number[] = [];
  const { wb } = setup({
    chatOpen: async () => ({
      reused: false, engineId: ++opens, runtimeId: opens, cursor: 0, models: [], events: [],
      state: { ...ready, sessionId: "live-" + opens, sessionFile: opens + ".jsonl" },
    }),
    chatPoll: (_, id) => id === 1 ? poll.chatPoll() : Promise.resolve(emptyPoll),
    chatSend: async (_, _images, id) => { sent.push(id!); return { ok: true }; },
  });
  try {
    await wb.startNewSession();
    expect(opens).toBe(0);
    wb.draft.set("第一轮");
    wb.warmupEngine();
    await Promise.resolve();
    await Promise.resolve();
    await wb.startNewSessionFor("p");
    expect(opens).toBe(1);
    expect(wb.draft()).toBe("第一轮");
    await wb.send();
    await poll.started.promise;
    wb.chat.streaming.set(true);
    wb.draft.set("旧队列");
    await wb.send();
    wb.draft.set("旧草稿");
    await wb.startNewSession();
    expect(wb.chat.runtimeId()).toBe(null);
    await poll.deliver({ cursor: 1, events: [{ kind: "text_delta", delta: "旧响应" }] });
    expect(wb.timeline()).toEqual([]);
    expect(wb.queued()).toEqual([]);
    expect(wb.draft()).toBe("");
    expect(wb.busy()).toBe(false);
    wb.draft.set("第二轮");
    await wb.send();
    expect(wb.chat.runtimeId()).toBe(2);
    expect(sent).toEqual([1, 2]);
    wb.sessions.set([session("live-1")]);
    wb.selectSession("live-1");
    expect(wb.draft()).toBe("旧草稿");
    expect(wb.queued()[0].text).toBe("旧队列");
  } finally { wb.goHome(); }
});

test("目标项目不存在时新建失败，不切走当前对话", async () => {
  const { wb, select } = setup();
  try {
    await select("a");
    expect(await wb.startNewSessionFor("missing")).toBe(false);
    expect(wb.selectedProjectId()).toBe("p");
    expect(wb.selectedSessionId()).toBe("a");
    expect(wb.chat.sessionFile()).toBe("a.jsonl");
  } finally { wb.goHome(); }
});

test("读取图片期间切换会话或恢复其他附件，不覆盖当前草稿", async () => {
  const { wb, select } = setup();
  try {
    await select("a");
    const first = wb.beginImageRead();
    await select("b");
    first.apply([screenshot]);
    expect(wb.images().length).toBe(0);
    await select("a");
    expect(wb.images().length).toBe(0);
    const second = wb.beginImageRead();
    wb.setImages([screenshot, screenshot]);
    second.apply([screenshot]);
    expect(wb.images().length).toBe(2);
  } finally { wb.goHome(); }
});

test("图文发送失败时保留新草稿，原图文进入暂停队列", async () => {
  const send = deferred<{ ok: boolean }>();
  const { wb, select } = setup({ chatSend: () => send.promise });
  try {
    await select("a");
    wb.draft.set("看图");
    wb.setImages([screenshot]);
    const result = wb.send();
    await Promise.resolve();
    wb.draft.set("下一条");
    send.reject(new Error("offline"));
    await result;
    expect(wb.draft()).toBe("下一条");
    expect(wb.images().length).toBe(0);
    expect(wb.queuePaused()).toBe(true);
    expect(wb.queued()[0].text).toBe("看图");
    expect(wb.queued()[0].images[0].data).toBe(screenshot.data);
    expect(wb.timeline().length).toBe(0);
  } finally { wb.goHome(); }
});

test("图文回显只更新消息 ID，保留原图且不重复显示占位符", async () => {
  const { wb, select, poll } = queueSetup();
  try {
    await select("a");
    wb.draft.set("看图");
    wb.setImages([screenshot]);
    await wb.send();
    await poll.deliver({ events: [{ kind: "user_message", id: "echo", text: "看图\n[图片]", imageCount: 1 }] });
    expect(wb.timeline().length).toBe(1);
    expect(wb.timeline()[0].id).toBe("echo");
    expect(wb.timeline()[0].text).toBe("看图");
    expect(wb.timeline()[0].images?.[0].data).toBe(screenshot.data);
  } finally { wb.goHome(); }
}, 3000);

test("纯图片排队后按原图发送，不带入新草稿", async () => {
  let sent = "";
  const { wb, select, poll } = queueSetup({ chatSend: async (_, images) => {
    sent = images?.[0]?.data ?? "";
    return { ok: true };
  } });
  try {
    await select("a");
    wb.chat.streaming.set(true);
    wb.setImages([screenshot]);
    await wb.send();
    expect(wb.images().length).toBe(0);
    expect(wb.queued()[0].images.length).toBe(1);
    wb.draft.set("下一条");
    await poll.deliver({ events: [settled] });
    await Promise.resolve();
    expect(sent).toBe(screenshot.data);
    expect(wb.draft()).toBe("下一条");
    expect(wb.timeline()[0].images?.length).toBe(1);
  } finally { wb.goHome(); }
}, 3000);

test("图片发送失败只恢复到原会话，纯文本模型不会丢图发送", async () => {
  let sends = 0;
  const { wb, select } = setup({ chatSend: async () => { sends++; throw new Error("offline"); } });
  try {
    await select("a");
    wb.draft.set("看图");
    wb.setImages([screenshot]);
    await wb.send();
    expect(sends).toBe(1);
    await select("b");
    expect(wb.images().length).toBe(0);
    await select("a");
    expect(wb.draft()).toBe("看图");
    expect(wb.images()[0].data).toBe(screenshot.data);
    wb.chat.model.set({ id: "txt", provider: "mock", name: "txt", reasoning: false, supportsImages: false });
    await wb.send();
    expect(sends).toBe(1);
    expect(wb.images().length).toBe(1);
    expect(wb.toast()?.text).toContain("不支持图片");
  } finally { wb.goHome(); }
});

const toolBatch = { state: { ...ready, streaming: true }, events: [{ kind: "tool_start", toolCallId: "t", toolName: "read" }] };

test("pi 下次调用只提交所选图文，确认前不重复发送，保留其余队列与草稿", async () => {
  const gate = deferred<{ ok: boolean }>();
  const calls: string[] = [];
  const { wb, start, poll } = queueSetup({ chatSend: async (text, images, id, backend, mode) => {
    calls.push(`${backend}:${id}:${mode}:${text}:${images?.length}`);
    return gate.promise;
  } });
  try {
    await start();
    wb.setImages([screenshot]);
    await wb.send();
    wb.draft.set("草稿");
    const id = wb.queued()[2].id;
    wb.editQueued(id, "看图");
    wb.saveQueued(id);
    wb.setQueueMode(id, "steer");
    expect(calls).toEqual([]);
    await poll.deliver(toolBatch);
    await wb.interruptQueued(id);
    wb.cancelQueued(id);
    expect(wb.queued().length).toBe(3);
    expect(calls).toEqual(["pi:1:steer:看图:1"]);
    gate.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(wb.queued().map(row => row.text)).toEqual(["第二条", "第三条"]);
    expect(wb.chat.streaming()).toBe(true);
    expect(wb.draft()).toBe("草稿");
  } finally { wb.goHome(); }
});

for (const scenario of ["先结算", "先确认", "撤回", "编辑", "真实错误"]) {
  test("pi 打断并发送：" + scenario, async () => {
    const ack = deferred<{ ok: boolean }>();
    const calls: string[] = [];
    const { wb, start, poll } = queueSetup({
      chatAbort: async (id, acp) => { calls.push(`stop:${id}:${acp}`); return ack.promise; },
      chatSend: async (text) => { calls.push(text); return { ok: true }; },
    });
    try {
      await start();
      const id = wb.queued()[1].id;
      const sending = wb.interruptQueued(id);
      if (scenario === "撤回") wb.cancelQueued(id);
      if (scenario === "编辑") wb.editQueued(id, "修改中");
      if (scenario !== "先结算") {
        ack.resolve({ ok: true });
        await sending;
      }
      expect(calls).toEqual(["stop:1:undefined"]);
      await poll.deliver({ events: [
        { kind: "stream_error", reason: "aborted" },
        { kind: "assistant_end", stopReason: scenario === "真实错误" ? "error" : "aborted", errorMessage: "aborted" },
        { kind: "settled", aborted: true },
      ] });
      if (scenario === "先结算") {
        expect(calls.length).toBe(1);
        ack.resolve({ ok: true });
        await sending;
      }
      await Promise.resolve();
      await Promise.resolve();
      const sent = scenario === "先结算" || scenario === "先确认";
      expect(calls.slice(1)).toEqual(sent ? ["第三条"] : []);
      expect(wb.queued().length).toBe(sent || scenario === "撤回" ? 1 : 2);
      expect(wb.draft()).toBe("写到一半");
    } finally { wb.goHome(); }
  }, 3000);
}

test("切换发送时机不提交，结算时优先发送未撤回的下次调用", async () => {
  const { wb, start, poll, sent } = queueSetup();
  try {
    await start();
    const [first, second] = wb.queued();
    wb.setQueueMode(first.id, "steer");
    wb.setQueueMode(first.id, "followUp");
    wb.setQueueMode(second.id, "steer");
    wb.editQueued(second.id, "改后");
    wb.saveQueued(second.id);
    expect(sent).toEqual([]);
    await poll.deliver({ events: [settled] });
    await Promise.resolve();
    expect(sent).toEqual(["改后"]);
    expect(wb.queued()[0].text).toBe("第二条");
  } finally { wb.goHome(); }
}, 3000);

test("同一批多个工具只消费一条下次调用，下一次回复才再消费", async () => {
  const polls = [controlledPoll(), controlledPoll(), controlledPoll()];
  let index = 0;
  const { wb, start, sent } = queueSetup({ chatPoll: () => polls[index++].chatPoll() });
  try {
    await start();
    for (const row of wb.queued()) wb.setQueueMode(row.id, "steer");
    await polls[0].deliver(toolBatch);
    await polls[1].deliver({ ...toolBatch, events: [{ kind: "tool_start", toolCallId: "u", toolName: "read" }] });
    expect(sent).toEqual(["第二条"]);
    await polls[2].deliver({ ...toolBatch, events: [{ kind: "assistant_start" }, ...toolBatch.events] });
    expect(sent).toEqual(["第二条", "第三条"]);
  } finally { wb.goHome(); }
}, 3000);

test("pi 插入失败后原位保留，编辑中的队首不自动发送", async () => {
  const { wb, start, poll } = queueSetup({ chatSend: async () => { throw new Error("插入失败"); } });
  try {
    await start();
    const id = wb.queued()[0].id;
    wb.editQueued(id, "/new");
    wb.saveQueued(id);
    expect(wb.queued()[0].text).toBe("第二条");
    wb.editQueued(id, undefined);
    wb.setQueueMode(id, "steer");
    await poll.deliver(toolBatch);
    await Promise.resolve();
    expect(wb.queuePaused()).toBe(true);
    expect(wb.queued()[0].submitting).toBe(false);
    wb.editQueued(id, "修改中");
    await wb.resumeQueue();
    expect(wb.queued()[0].editingText).toBe("修改中");
    expect(wb.draft()).toBe("写到一半");
  } finally { wb.goHome(); }
}, 3000);

for (const scenario of ["先确认", "先结算", "漏事件", "停止失败", "切换会话"]) {
  test("ACP 打断并发送：" + scenario, async () => {
    const ack = deferred<{ ok: boolean }>();
    const calls: string[] = [];
    const a: Session = { ...session("a"), source: "acp", backend: "acp", filePath: "", acpResumable: true };
    const { wb, poll } = queueSetup({
      chatOpen: async () => ({ ...emptyPoll, reused: false, engineId: 8, state: { ...ready, sessionId: "a" } }),
      chatAbort: async (pi, engine) => { calls.push(`stop:${pi}:${engine}`); return ack.promise; },
      chatSend: async (text, _, engine, backend) => { calls.push(`${backend}:${engine}:${text}`); return { ok: true }; },
      sessions: async () => ({ sessions: [a, session("b")], total: 2 }),
    });
    try {
      wb.sessions.set([a, session("b")]);
      wb.selectSession("a");
      await Promise.resolve();
      await Promise.resolve();
      wb.warmupEngine();
      await poll.started.promise;
      wb.chat.streaming.set(true);
      await wb.send("保留");
      await wb.send("优先");
      wb.draft.set("草稿");
      const sending = wb.interruptQueued(wb.queued()[1].id);
      expect(calls).toEqual(["stop:undefined:8"]);
      if (scenario === "切换会话") wb.selectSession("b");
      if (scenario !== "先结算") {
        ack.resolve({ ok: scenario !== "停止失败" });
        await sending;
      }
      expect(calls.length).toBe(1);
      await poll.deliver({ skipped: scenario === "漏事件", events: [
        { kind: "assistant_end", stopReason: "cancelled" }, { kind: "settled", aborted: true },
      ] });
      if (scenario === "先结算") {
        expect(calls.length).toBe(1);
        ack.resolve({ ok: true });
        await sending;
      }
      await Promise.resolve();
      await Promise.resolve();
      if (scenario === "先确认" || scenario === "先结算") {
        expect(calls).toEqual(["stop:undefined:8", "acp:8:优先"]);
        expect(wb.queued().map(row => row.text)).toEqual(["保留"]);
        expect(wb.draft()).toBe("草稿");
      } else {
        expect(calls.length).toBe(1);
        if (scenario !== "切换会话") {
          expect(wb.queuePaused()).toBe(true);
          expect(wb.queued().length).toBe(2);
          expect(!!wb.queued()[1].submitting).toBe(false);
        }
      }
    } finally { wb.goHome(); }
  }, 3000);
}

test("正常结算只发送队首，不覆盖输入框；允许取消剩余消息", async () => {
  const { wb, start, poll, sent } = queueSetup();
  try {
    await start();
    expect(sent.length).toBe(0);
    await poll.deliver({ events: [settled] });
    await Promise.resolve();
    expect(sent.join()).toBe("第二条");
    expect(wb.draft()).toBe("写到一半");
    expect(wb.queued()[0].text).toBe("第三条");
    wb.cancelQueued(wb.queued()[0].id);
    expect(wb.queued().length).toBe(0);
  } finally { wb.goHome(); }
}, 3000);

for (const reason of ["主动停止", "后端取消", "生成失败", "漏事件", "切换会话"]) {
  test(reason + "后不自动发送，队列仍留在原会话", async () => {
    const { wb, start, select, poll, sent } = queueSetup();
    try {
      await start();
      if (reason === "主动停止") await wb.stop();
      if (reason === "切换会话") {
        await select("b");
        expect(wb.queued().length).toBe(0);
        await select("a");
      }
      await poll.deliver({
        skipped: reason === "漏事件",
        events: [
          ...(reason === "生成失败" ? [{ kind: "assistant_end", stopReason: "error" }] : []),
          { kind: "settled", aborted: reason === "后端取消" },
        ],
      });
      await Promise.resolve();
      expect(sent.length).toBe(0);
      expect(wb.queuePaused()).toBe(true);
      expect(wb.queued().length).toBe(2);
      await wb.resumeQueue();
      expect(sent.join()).toBe("第二条");
      expect(wb.draft()).toBe("写到一半");
    } finally { wb.goHome(); }
  }, 3000);
}

test("自动发送失败把原文放回队首，暂停后续项，不吞新草稿", async () => {
  const { wb, start, poll } = queueSetup({ chatSend: async () => { throw new Error("发送失败"); } });
  try {
    await start();
    await poll.deliver({ events: [settled] });
    await Promise.resolve();
    expect(wb.queued().map((item) => item.text).join()).toBe("第二条,第三条");
    expect(wb.queuePaused()).toBe(true);
    expect(wb.draft()).toBe("写到一半");
  } finally { wb.goHome(); }
}, 3000);

test("上一轮迟到的同步快照不会覆盖队首发送后的生成状态", async () => {
  const sync = deferred<{ state: typeof ready }>();
  const { wb, start, poll } = queueSetup({ chatSync: () => sync.promise });
  try {
    await start();
    await poll.deliver({ events: [settled] });
    wb.chat.streaming.set(true);
    sync.resolve({ state: ready });
    await Promise.resolve();
    expect(wb.chat.streaming()).toBe(true);
  } finally { wb.goHome(); }
}, 3000);

const exited = { status: "error", streaming: false, error: "pi 进程已意外退出" };

test("首次发送未收到回显就退出：恢复原稿，手动重发时重新打开引擎", async () => {
  const poll = controlledPoll();
  const sent: string[] = [];
  let opens = 0;
  const { wb, select } = setup({
    chatPoll: poll.chatPoll,
    chatOpen: async (_, file) => ({ ...emptyPoll, reused: false, engineId: ++opens, state: { ...ready, sessionFile: file } }),
    chatSend: async (text) => { sent.push(text); return { ok: true }; },
  });
  try {
    await select("a");
    wb.draft.set("  重新发送\n");
    await wb.send();
    await poll.deliver({ state: exited, events: [{ kind: "notice", text: exited.error, tone: "danger" }] });
    expect(wb.busy()).toBe(false);
    expect(wb.draft()).toBe("  重新发送\n");
    expect(wb.timeline().filter((item) => item.kind === "user").length).toBe(0);
    expect(wb.timeline().filter((item) => item.text === exited.error).length).toBe(1);
    expect(sent.length).toBe(1);
    await wb.send();
    expect(opens).toBe(2);
    expect(sent.join(",")).toBe("重新发送,重新发送");
  } finally { wb.goHome(); }
}, 3000);

test("停止期间进程退出：保留部分回复，结束工具与重试状态，不重发已确认消息", async () => {
  const poll = controlledPoll();
  const { wb, select } = setup({ chatPoll: poll.chatPoll, chatAbort: async () => ({ ok: true }) });
  try {
    await select("a");
    wb.draft.set("问题");
    await wb.send();
    await wb.stop();
    await poll.deliver({
      state: { ...exited, retry: { attempt: 1, maxAttempts: 2, delayMs: 200, errorMessage: "重试" } },
      events: [
        { kind: "user_message", text: "问题", id: "user-1" },
        { kind: "text_delta", delta: "半条回复" },
        { kind: "tool_start", toolCallId: "t", toolName: "read" },
      ],
    });
    expect(wb.busy()).toBe(false);
    expect(wb.chat.retry()).toBe(null);
    expect(wb.draft()).toBe("");
    const answer = wb.timeline().find((item) => item.kind === "assistant");
    expect(answer?.streaming).toBe(false);
    const [text, tool] = answer?.blocks ?? [];
    expect(text?.type === "text" && text.text).toBe("半条回复");
    expect(tool?.type === "tool" && tool.done && tool.isError).toBe(true);
  } finally { wb.goHome(); }
}, 3000);

test("同一轮轮询合并连续增量，不跨思考、工具和正文边界", async () => {
  const poll = controlledPoll();
  const { wb, select } = setup({ chatPoll: poll.chatPoll });
  try {
    await select("a");
    await poll.deliver({
      state: { status: "streaming", streaming: true },
      events: [
        { kind: "assistant_start", id: "a1" },
        { kind: "thinking_delta", delta: "先" }, { kind: "thinking_delta", delta: "检查" },
        ...Array.from({ length: 120 }, () => ({ kind: "text_delta", delta: "甲" })),
        { kind: "tool_start", toolCallId: "t", toolName: "read" },
        { kind: "text_delta", delta: "乙" }, { kind: "text_delta", delta: "丙" },
      ],
    });
    const blocks = wb.timeline().find((row) => row.kind === "assistant")?.blocks ?? [];
    expect(blocks.map((block) => block.type)).toEqual(["thinking", "text", "tool", "text"]);
    expect(blocks.map((block) => block.type === "tool" ? block.id : block.text)).toEqual(["先检查", "甲".repeat(120), "t", "乙丙"]);
  } finally { wb.goHome(); }
}, 3000);

test("ACP 最终工具结果覆盖短预览，保留已上报的耗时和失败状态", async () => {
  const poll = controlledPoll();
  const { wb, select } = setup({ chatPoll: poll.chatPoll });
  try {
    await select("a");
    await poll.deliver({ events: [
      { kind: "assistant_start", id: "temp" },
      { kind: "tool_update", toolCallId: "t", preview: "片段" },
      { kind: "tool_end", toolCallId: "u", toolName: "read", preview: "找不到文件", durationMs: 35, isError: true },
      { kind: "assistant_end", id: "a1", blocks: [
        { type: "tool", id: "t", name: "bash", result: "片段和后续输出", done: true, isError: true, durationMs: 61 },
        { type: "tool", id: "u", name: "read", args: { path: "a.txt" }, durationMs: null },
      ] },
    ] });
    expect(wb.timeline()[0].id).toBe("a1");
    expect(wb.timeline()[0].renderKey).toBe("temp");
    const [first, second] = wb.timeline()[0].blocks ?? [];
    expect(first.type === "tool" && first.result).toBe("片段和后续输出");
    expect(first.type === "tool" && first.done && first.isError && first.durationMs).toBe(61);
    expect(second.type === "tool" && second.done && second.isError && second.durationMs).toBe(35);
    expect(second.type === "tool" && second.result).toBe("找不到文件");
  } finally { wb.goHome(); }
}, 3000);

test("pi 文字结束后工具仍在执行：退出时结束工具，保留输出和已完成的调用", async () => {
  const poll = controlledPoll();
  const { wb, select } = setup({ chatPoll: poll.chatPoll });
  try {
    await select("a");
    await poll.deliver({ state: exited, events: [
      { kind: "assistant_start", id: "a1" },
      { kind: "assistant_end", id: "a1", blocks: [
        { type: "tool", id: "t", name: "bash" }, { type: "tool", id: "u", name: "read" },
      ] },
      { kind: "tool_start", toolCallId: "t", toolName: "bash" },
      { kind: "tool_update", toolCallId: "t", preview: "部分输出" },
      { kind: "tool_end", toolCallId: "u", toolName: "read", preview: "成功", durationMs: 12 },
    ] });
    const [first, second] = wb.timeline()[0].blocks ?? [];
    expect(first.type === "tool" && first.done && first.isError).toBe(true);
    expect(first.type === "tool" && first.result).toBe("部分输出");
    expect(second.type === "tool" && !second.isError && second.durationMs).toBe(12);
  } finally { wb.goHome(); }
}, 3000);

test("结束事件缺少输出或工具块时，不丢执行记录，也不写回上一轮同名调用", async () => {
  const poll = controlledPoll();
  const { wb, select } = setup({ chatPoll: poll.chatPoll });
  try {
    await select("a");
    await poll.deliver({ events: [
      { kind: "assistant_end", id: "a1", blocks: [{ type: "tool", id: "t", name: "read", done: true, result: "旧输出" }] },
      { kind: "user_message", id: "u2", text: "再查一次" },
      { kind: "assistant_start", id: "a2" },
      { kind: "tool_start", toolCallId: "t", toolName: "read", args: { path: "a.txt" } },
      { kind: "tool_update", toolCallId: "t", preview: "新输出" },
      { kind: "tool_end", toolCallId: "t", preview: "", durationMs: 9 },
      { kind: "assistant_end", id: "a2", blocks: [{ type: "text", text: "已读" }] },
    ] });
    const tools = wb.timeline().flatMap((m) => m.blocks ?? []).filter((b) => b.type === "tool");
    expect(tools.map((b) => b.result).join(",")).toBe("旧输出,新输出");
    expect(tools[1].durationMs).toBe(9);
    expect(tools[1].summary).toBe("a.txt");
  } finally { wb.goHome(); }
}, 3000);

test("重新挂载的会话丢失 settled 时仍补齐历史，后续增量不再被忽略", async () => {
  const poll = controlledPoll();
  const next = controlledPoll();
  let calls = 0;
  let reads = 0;
  const { wb, select } = setup({
    chatOpen: async (_, file) => ({ ...emptyPoll, reused: true, engineId: 1, state: { status: "streaming", streaming: true, sessionFile: file } }),
    history: async () => ({
      sessionId: "a", cwd: "", start: 0, hasMore: false, total: 1,
      items: [{ id: "reply", kind: "assistant", blocks: [{ type: "text", text: ++reads === 1 ? "前半" : "完整回复" }] }],
    }),
    chatPoll: () => ++calls === 1 ? poll.chatPoll() : next.chatPoll(),
  });
  try {
    await select("a");
    await poll.deliver({ skipped: true, cursor: 20, state: ready });
    await next.deliver({ cursor: 21, events: [{ kind: "text_delta", delta: "新回复" }], state: { status: "streaming", streaming: true } });
    expect(reads).toBe(2);
    const texts = wb.timeline().flatMap((item) => item.blocks ?? []).map((block) => block.type === "text" ? block.text : "");
    expect(texts.join(",")).toBe("完整回复,新回复");
  } finally { wb.goHome(); }
}, 3000);

test("重新挂载带 liveMessages 快照时直接实时续流，不重复历史并实时接收增量", async () => {
  const poll = controlledPoll();
  const next = controlledPoll();
  let calls = 0;
  let reads = 0;
  const { wb, select } = setup({
    chatOpen: async (_, file) => ({
      ...emptyPoll,
      reused: true,
      engineId: 2,
      runtimeId: 2,
      cursor: 5,
      state: { status: "streaming", streaming: true, sessionFile: file },
      liveMessages: [
        { id: "live-u1", kind: "user", text: "帮我检查" },
        {
          id: "live-a1",
          kind: "assistant",
          streaming: true,
          blocks: [
            { type: "thinking", text: "先读文件" },
            { type: "text", text: "第一段" },
          ],
        },
      ],
    }),
    history: async () => ({
      sessionId: "a",
      cwd: "",
      start: 0,
      hasMore: false,
      total: 2,
      items: ++reads === 1
        ? [
            { id: "h-u0", kind: "user", text: "历史提问" },
            { id: "h-u1", kind: "user", text: "帮我检查" },
          ]
        : [
            { id: "h-u0", kind: "user", text: "历史提问" },
            { id: "h-u1", kind: "user", text: "帮我检查" },
            { id: "h-a1", kind: "assistant", blocks: [{ type: "text", text: "第一段后续内容" }] },
          ],
    }),
    chatPoll: () => (++calls === 1 ? poll.chatPoll() : next.chatPoll()),
  });
  try {
    await select("a");
    // 磁盘里已有的本轮用户消息应去重，且无“完成后会自动刷新”提示
    expect(wb.timeline().filter((m) => m.kind === "notice").length).toBe(0);
    expect(wb.timeline().filter((m) => m.kind === "user").length).toBe(2);
    await poll.deliver({
      cursor: 6,
      state: { status: "streaming", streaming: true },
      events: [
        { kind: "toolcall_start", id: "tc-1", name: "read" },
        { kind: "text_delta", delta: "后续内容" },
      ],
    });
    const liveAssistant = wb.timeline()[wb.timeline().length - 1];
    expect(liveAssistant.kind).toBe("assistant");
    expect(liveAssistant.blocks?.some((b) => b.type === "tool" && b.id === "tc-1" && b.done === false)).toBe(true);
    expect(liveAssistant.blocks?.some((b) => b.type === "text" && b.text.includes("后续内容"))).toBe(true);
    await next.deliver({ cursor: 7, state: ready, events: [{ kind: "settled", aborted: false }] });
    await Promise.resolve();
    expect(reads).toBe(2);
    expect(wb.timeline()[wb.timeline().length - 1].id).toBe("h-a1");
  } finally { wb.goHome(); }
}, 3000);

test("消息已回显后 RPC 才报错，不将已发送的原文放回草稿", async () => {
  const poll = controlledPoll();
  const send = deferred<{ ok: boolean }>();
  const { wb, select } = setup({ chatPoll: poll.chatPoll, chatSend: () => send.promise });
  try {
    await select("a");
    wb.draft.set("已送达");
    const done = wb.send();
    await poll.deliver({
      state: { status: "streaming", streaming: true },
      events: [{ kind: "notice", text: "正在处理" }, { kind: "user_message", id: "confirmed", text: "已送达" }],
    });
    send.reject(new Error("请求超时"));
    await done;
    expect(wb.draft()).toBe("");
    expect(wb.timeline().filter((m) => m.kind === "user").length).toBe(1);
    expect(wb.timeline()[0].id).toBe("confirmed");
  } finally { wb.goHome(); }
}, 3000);

test("自动重试期间的 stream_error 不是进程退出", async () => {
  const poll = controlledPoll();
  const { wb, select } = setup({ chatPoll: poll.chatPoll });
  try {
    await select("a");
    await poll.deliver({
      events: [{ kind: "stream_error", error: "暂时不可用" }],
      state: { status: "streaming", streaming: true, retry: { attempt: 1, maxAttempts: 2, delayMs: 200, errorMessage: "重试" } },
    });
    expect(wb.busy()).toBe(true);
    expect(wb.chat.retry()?.attempt).toBe(1);
  } finally { wb.goHome(); }
}, 3000);

test("切换会话分别保留输入中的草稿", async () => {
  const { wb, select } = setup();
  await select("a");
  wb.draft.set("只发给 A");
  await select("b");
  expect(wb.draft()).toBe("");
  wb.draft.set("只发给 B");
  await select("a");
  expect(wb.draft()).toBe("只发给 A");
  wb.goHome();
});

test("A 发送失败只恢复到 A，不解除 B 的发送锁", async () => {
  const first = deferred<{ ok: boolean }>();
  const { wb, select } = setup({ chatSend: (text) => text === "A" ? first.promise : Promise.resolve({ ok: true }) });
  await select("a");
  wb.draft.set("A");
  const sending = wb.send();
  await Promise.resolve();
  await select("b");
  wb.draft.set("B");
  await wb.send();
  first.reject(new Error("A 失败"));
  await sending;
  expect(wb.chat.sending()).toBe(true);
  expect(wb.draft()).toBe("");
  await select("a");
  expect(wb.draft()).toBe("A");
  wb.goHome();
});

test("已就绪时提交后立即切换，消息只发给原会话的运行时", async () => {
  const sent: unknown[] = [];
  const { wb, select } = setup({ chatSend: async (text, _, id) => { sent.push([text, id]); return { ok: true }; } });
  await select("a");
  wb.draft.set("A");
  const sending = wb.send();
  await select("b");
  await sending;
  expect(sent).toEqual([["A", 1]]);
  expect(wb.draft()).toBe("");
  await select("a");
  expect(wb.draft()).toBe("");
  wb.goHome();
});

for (const success of [false, true]) {
  test(`暖运行时选择仍在途时提交并切走：${success ? "成功后定向发送" : "失败不偷发"}`, async () => {
    const change = deferred<Awaited<ReturnType<PideckApi["chatSetThinking"]>>>();
    const calls: unknown[] = [];
    const { wb, select } = setup({
      chatSetThinking: (level, runtime) => {
        calls.push([level, runtime]);
        return calls.length === 1 ? change.promise : Promise.resolve({ ok: true, state: { ...ready, thinkingLevel: level } });
      },
      chatSend: async (text, _, runtime, backend) => { calls.push([text, runtime, backend]); return { ok: true }; },
    });
    try {
      await select("a");
      const changing = wb.setThinking("low");
      wb.draft.set("原消息");
      const sending = wb.send();
      await select("b");
      wb.draft.set("B 草稿");
      change.resolve({ ok: success, state: { ...ready, thinkingLevel: "low" } });
      await Promise.all([changing, sending]);
      expect(calls).toEqual(success ? [["low", 1], ["原消息", 1, "pi"]] : [["low", 1]]);
      expect(wb.draft()).toBe("B 草稿");
      await select("a");
      expect(wb.draft()).toBe(success ? "" : "原消息");
    } finally { wb.goHome(); }
  });
}

test("暖运行时发送等待回执时切回，复用提交并接回实时回复", async () => {
  const gate = deferred<{ ok: boolean }>();
  const poll = controlledPoll();
  let opens = 0;
  const sent: unknown[] = [];
  const { wb, select } = setup({
    chatOpen: async (_, file) => {
      opens++;
      return { ...emptyPoll, reused: opens > 2, engineId: file === "a.jsonl" ? 1 : 2,
        state: { ...ready, sessionFile: file } };
    },
    chatPoll: poll.chatPoll,
    chatSend: (text, _, id) => { sent.push([text, id]); return gate.promise; },
  });
  try {
    await select("a");
    wb.draft.set("只提交一次");
    const sending = wb.send();
    await Promise.resolve();
    await select("b");
    wb.selectSession("a");
    await Promise.resolve();
    await Promise.resolve();
    expect(wb.chat.sending()).toBe(true);
    gate.resolve({ ok: true });
    await sending;
    await Promise.resolve();
    await poll.deliver({ state: { status: "streaming", streaming: true, sessionFile: "a.jsonl" } });
    expect(sent).toEqual([["只提交一次", 1]]);
    expect(wb.chat.runtimeId()).toBe(1);
    expect(wb.chat.streaming()).toBe(true);
    expect(wb.draft()).toBe("");
  } finally { wb.goHome(); }
});

test("回收后冷启动中提交并切走，仍按原运行时发送图文，不污染新会话", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const sent: unknown[] = [];
  const { wb, select } = setup({
    chatOpen: (_, file) => file === "a.jsonl" ? gate.promise : Promise.resolve({
      ...emptyPoll, reused: false, engineId: 22, state: { ...ready, sessionFile: file },
    }),
    chatSend: async (text, images, id) => { sent.push([text, images, id]); return { ok: true }; },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    wb.warmupEngine();
    wb.draft.set("A 的图文");
    wb.setImages([screenshot]);
    const sending = wb.send();
    wb.selectSession("b");
    await Promise.resolve();
    wb.draft.set("B 的草稿");
    wb.warmupEngine();
    expect(sent).toEqual([]);
    expect(wb.sessionIndicator("a")).toBe("running");
    gate.resolve({ ...emptyPoll, engineId: 10, runtimeId: 11, reused: false, state: { ...ready, sessionFile: "a.jsonl" } });
    await sending;
    expect(sent).toEqual([["A 的图文", [screenshot], 11]]);
    await Promise.resolve();
    expect(wb.chat.runtimeId()).toBe(22);
    expect(wb.chat.sending()).toBe(false);
    expect(wb.timeline()).toEqual([]);
    expect(wb.draft()).toBe("B 的草稿");
    wb.selectSession("a");
    expect(wb.draft()).toBe("");
    expect(wb.images()).toEqual([]);
  } finally { wb.goHome(); }
});

test("冷启动期间切走又切回，复用在途发送，完成后接回原会话的实时回复", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const poll = controlledPoll();
  const sent: unknown[] = [];
  let opens = 0;
  const { wb } = setup({
    chatOpen: () => { opens++; return gate.promise; },
    chatPoll: poll.chatPoll,
    chatSend: async (text, _, id) => { sent.push([text, id]); return { ok: true }; },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    wb.draft.set("提交一次");
    const sending = wb.send();
    wb.selectSession("b");
    wb.selectSession("a");
    await Promise.resolve();
    expect(wb.chat.sending()).toBe(true);
    expect(wb.timeline().map((m) => m.text)).toEqual(["提交一次"]);
    wb.warmupEngine();
    expect(opens).toBe(1);
    gate.resolve({ ...emptyPoll, engineId: 11, reused: false, state: { ...ready, sessionFile: "a.jsonl" } });
    await sending;
    await Promise.resolve();
    expect(sent).toEqual([["提交一次", 11]]);
    await poll.deliver({ state: { status: "streaming", streaming: true, sessionFile: "a.jsonl" } });
    expect(opens).toBe(1);
    expect(wb.chat.streaming()).toBe(true);
    expect(wb.timeline().map((m) => m.text)).toEqual(["提交一次"]);
    expect(wb.draft()).toBe("");
  } finally { wb.goHome(); }
});

test("冷启动切走后按原运行时应用预选模型和思考级别，再发送一次", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const calls: unknown[] = [];
  const { wb } = setup({
    chatOpen: () => gate.promise,
    chatSetModel: async (provider, model, id) => { calls.push([provider, model, id]); return { ok: true, state: { ...ready, model: { provider, id: model, name: model } } }; },
    chatSetThinking: async (level, id) => { calls.push([level, id]); return { ok: true, state: ready }; },
    chatSend: async (text, _, id, backend) => { calls.push([text, id, backend]); return { ok: true }; },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    await wb.setModel("provider", "chosen");
    await wb.setThinking("low");
    wb.draft.set("A");
    const sending = wb.send();
    wb.selectSession("b");
    gate.resolve({ ...emptyPoll, engineId: 9, reused: false });
    await sending;
    expect(calls).toEqual([["provider", "chosen", 9], ["low", 9], ["A", 9, "pi"]]);
    expect(wb.chat.thinkingLevel()).toBe("high");
    expect(wb.chat.model()?.id === "chosen").toBe(false);
  } finally { wb.goHome(); }
});

for (const reason of ["取消", "后台停止", "启动失败", "运行时忙碌"]) {
  test(`冷启动提交后切走，${reason}${reason === "运行时忙碌" ? "保留在原会话暂停队首" : "只还原原会话草稿"}，不误发`, async () => {
    const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
    const sent: string[] = [];
    const { wb } = setup({
      chatOpen: () => gate.promise,
      chatSend: async (text) => { sent.push(text); return { ok: true }; },
    });
    try {
      wb.selectSession("a");
      await Promise.resolve();
      wb.draft.set("原稿");
      const sending = wb.send();
      wb.selectSession("b");
      wb.draft.set("继续编辑");
      if (reason === "后台停止") await wb.stopSession(session("a"));
      if (reason === "取消") {
        wb.selectSession("a");
        await Promise.resolve();
        await wb.stop();
        expect(wb.draft()).toBe("原稿");
        expect(wb.chat.sending()).toBe(false);
        wb.selectSession("b");
      }
      if (reason === "启动失败") gate.reject(new Error("spawn failed"));
      else gate.resolve({ ...emptyPoll, engineId: 7, reused: true,
        state: reason === "运行时忙碌" ? { status: "streaming", streaming: true } : ready });
      await sending;
      expect(sent).toEqual([]);
      expect(wb.draft()).toBe("继续编辑");
      wb.selectSession("a");
      expect(wb.draft()).toBe(reason === "运行时忙碌" ? "" : "原稿");
      expect(wb.queued().map((item) => item.text)).toEqual(reason === "运行时忙碌" ? ["原稿"] : []);
      expect(wb.queuePaused()).toBe(true);
    } finally { wb.goHome(); }
  });
}

test("等待历史期间保留草稿，不抢在历史回填前发送", async () => {
  const history = deferred<Awaited<ReturnType<PideckApi["history"]>>>();
  const { wb } = setup({ history: () => history.promise });
  wb.selectSession("a");
  wb.draft.set("稍后发送");
  await wb.send();
  expect(wb.draft()).toBe("稍后发送");
  expect(wb.timeline().length).toBe(0);
  wb.goHome();
});

test("提交普通消息同步接管草稿，不把紧接着输入的内容当成本次消息", async () => {
  const sent: string[] = [];
  const { wb, select } = setup({ chatSend: async (text) => { sent.push(text); return { ok: true }; } });
  try {
    await select("a");
    wb.draft.set("本次发送");
    const done = wb.send();
    const cleared = wb.draft();
    wb.draft.set("下一条");
    await done;
    expect(sent).toEqual(["本次发送"]);
    expect(cleared).toBe("");
    expect(wb.draft()).toBe("下一条");
  } finally { wb.goHome(); }
});

const picked = { provider: "p", id: "chosen", name: "选择的模型", reasoning: true };
const fallback = { ...picked, id: "default", name: "默认模型" };

test("分组同名模型：切换未获确认后，选回原组也必须重新确认", async () => {
  const calls: string[] = [];
  const { wb, select } = setup({
    chatSetModel: async (provider) => {
      calls.push(provider);
      return { ok: true, state: { ...ready, model: picked } };
    },
  });
  try {
    await select("a");
    await wb.setModel(picked.provider, picked.id);
    await wb.setModel("other", picked.id);
    await wb.setModel(picked.provider, picked.id);
    expect(calls).toEqual([picked.provider, "other", picked.provider]);
  } finally { wb.goHome(); }
}, 3000);

test("分组同名模型：旧历史不能猜账号，明确选择后只向指定分组发送", async () => {
  const first = { ...picked, provider: "a", providerName: "中转", groupName: "默认分组" };
  const other = { ...first, provider: "b", groupName: "轻享" };
  const calls: string[] = [];
  const { wb } = setup({
    chatSetModel: async (provider) => {
      calls.push(provider);
      return { ok: true, state: { ...ready, model: { ...picked, provider } } };
    },
    chatSend: async (text) => { calls.push(text); return { ok: true }; },
  });
  try {
    wb.sessions.set([{ ...session("a"), model: picked.id }]);
    wb.applyModelCatalog({ models: [first, other], thinkingLevels: [], syncedAt: 1 });
    wb.selectSession("a");
    await Promise.resolve();
    await Promise.resolve();
    wb.draft.set("保留草稿");
    await wb.send();
    expect(calls).toEqual([]);
    expect(wb.draft()).toBe("保留草稿");
    await wb.setModel("b", picked.id);
    await wb.send();
    expect(calls).toEqual(["b", "保留草稿"]);
    expect(wb.presentedModel({ ...picked, provider: "b" }).groupName).toBe("轻享");
  } finally { wb.goHome(); }
}, 3000);

test("结算和轮询的旧快照不能覆盖手选模型，下一条发送等待模型切换成功", async () => {
  const change = deferred<Awaited<ReturnType<PideckApi["chatSetModel"]>>>();
  const sync = deferred<{ state: typeof ready & { model: typeof fallback } }>();
  const { wb, select, poll, sent } = queueSetup({ chatSync: () => sync.promise, chatSetModel: () => change.promise });
  try {
    await select("a");
    await poll.deliver({ events: [settled], state: { ...ready, model: fallback } });
    const changing = wb.setModel(picked.provider, picked.id);
    sync.resolve({ state: { ...ready, model: fallback } });
    await Promise.resolve();
    expect(wb.chat.model()?.id).toBe(picked.id);
    wb.draft.set("等切换");
    const done = wb.send();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(sent).toEqual([]);
    change.resolve({ ok: true, state: { ...ready, model: picked } });
    await changing;
    await done;
    expect(sent).toEqual(["等切换"]);
    expect(wb.chat.model()?.id).toBe(picked.id);
  } finally { wb.goHome(); }
}, 3000);

test("结算同步返回旧模型时保留手选值，下一条先校正运行时再发送", async () => {
  const calls: string[] = [];
  const { wb, select, poll } = queueSetup({
    chatSetModel: async (_, id) => {
      calls.push(id);
      return { ok: true, state: { ...ready, model: picked } };
    },
    chatSync: async () => ({ state: { ...ready, model: fallback } }),
    chatSend: async (text) => { calls.push(text); return { ok: true }; },
  });
  try {
    await select("a");
    await wb.setModel(picked.provider, picked.id);
    await poll.deliver({ events: [settled], state: { ...ready, model: picked } });
    await Promise.resolve();
    expect(wb.chat.model()?.id).toBe(picked.id);
    wb.draft.set("下一轮");
    await wb.send();
    expect(calls).toEqual([picked.id, picked.id, "下一轮"]);
  } finally { wb.goHome(); }
}, 3000);

test("连续切换只应用最后一个待选模型，等待期间撤回不再发送", async () => {
  const first = deferred<Awaited<ReturnType<PideckApi["chatSetModel"]>>>();
  const calls: string[] = [];
  const { wb, select, sent } = queueSetup({
    chatSetModel: async (_, id) => {
      calls.push(id);
      if (id === "first") return first.promise;
      return { ok: true, state: { ...ready, model: picked } };
    },
  });
  try {
    await select("a");
    const changes = [wb.setModel("p", "first"), wb.setModel("p", "middle"), wb.setModel("p", picked.id)];
    wb.draft.set("撤回");
    const sending = wb.send();
    await Promise.resolve();
    expect(calls).toEqual(["first"]);
    await wb.stop();
    expect(wb.draft()).toBe("撤回");
    first.resolve({ ok: true, state: { ...ready, model: { ...picked, id: "first" } } });
    await Promise.all([...changes, sending]);
    expect(calls).toEqual(["first", picked.id]);
    expect(wb.chat.model()?.id).toBe(picked.id);
    expect(sent).toEqual([]);
  } finally { wb.goHome(); }
});

test("预热时切换模型失败不偷偷用默认模型发送，保留原文并说明原因", async () => {
  const sent: string[] = [];
  const { wb } = setup({
    chatSetModel: async () => { throw new Error("模型不可用"); },
    chatSend: async (text) => { sent.push(text); return { ok: true }; },
  });
  try {
    await wb.startNewSession();
    await wb.setModel(picked.provider, picked.id);
    wb.draft.set("不要回退");
    await wb.send();
    expect(sent).toEqual([]);
    expect(wb.draft()).toBe("不要回退");
    expect(wb.toast()?.text).toContain("模型不可用");
  } finally { wb.goHome(); }
});

test("切回同一运行时也不能接收上一次挂载的模型响应", async () => {
  const model = deferred<Awaited<ReturnType<PideckApi["chatSetModel"]>>>();
  const { wb, select } = setup({ chatSetModel: () => model.promise });
  await select("a");
  const done = wb.setModel("provider", "model");
  await select("b");
  await select("a");
  model.resolve({ ok: true, state: { ...ready, streaming: true, thinkingLevel: "low" } });
  await done;
  expect(wb.chat.streaming()).toBe(false);
  expect(wb.chat.thinkingLevel()).toBe("high");
  wb.goHome();
});

test("A 的停止失败不能解除 B 的停止状态", async () => {
  const abort = deferred<{ ok: boolean }>();
  let calls = 0;
  const { wb, select } = setup({ chatAbort: async () => ++calls === 1 ? abort.promise : { ok: true } });
  await select("a");
  const done = wb.stop();
  await select("b");
  await wb.stop();
  abort.reject(new Error("A 已关闭"));
  await done;
  expect(wb.chat.stopping()).toBe(true);
  wb.goHome();
});

test("同一会话发送失败时，不覆盖等待期间新输入的草稿", async () => {
  const send = deferred<{ ok: boolean }>();
  const { wb, select } = setup({ chatSend: () => send.promise });
  await select("a");
  wb.draft.set("第一条");
  const done = wb.send();
  await Promise.resolve();
  wb.draft.set("下一条");
  send.reject(new Error("失败"));
  await done;
  expect(wb.draft()).toBe("下一条");
  expect(wb.queued().map((item) => item.text)).toEqual(["第一条"]);
  expect(wb.queuePaused()).toBe(true);
  expect(wb.chat.sending()).toBe(false);
  expect(wb.timeline().length).toBe(0);
  wb.goHome();
});

test("关闭 A 的延迟响应不能卸载 B", async () => {
  const closing = deferred<{ ok: boolean }>();
  const { wb, select } = setup({ chatClose: () => closing.promise });
  await select("a");
  const done = wb.closeAgent(session("a"));
  await select("b");
  closing.resolve({ ok: true });
  await done;
  expect(wb.chat.sessionFile()).toBe("b.jsonl");
  wb.goHome();
});

test("A 的延迟轮询不得写入 B 的消息、游标和状态", async () => {
  const started = deferred<void>();
  const late = deferred<ChatPollResponse>();
  const nextCursor = deferred<number>();
  let first = true;
  const { wb, select } = setup({ chatPoll: async (since) => {
    if (!first) {
      nextCursor.resolve(since);
      return emptyPoll;
    }
    first = false;
    started.resolve();
    return late.promise;
  } });
  await select("a");
  await started.promise;
  await select("b");
  late.resolve({ ...emptyPoll, cursor: 12, events: [{ kind: "user_message", text: "A" }], state: { ...ready, streaming: true } });
  expect(await nextCursor.promise).toBe(0);
  expect(wb.timeline().length).toBe(0);
  expect(wb.chat.streaming()).toBe(false);
  wb.goHome();
}, 3000);

test("首轮身份同步晚于切换时更新原标签，不改变当前会话", async () => {
  const sync = deferred<{ state: typeof ready & { sessionId: string; sessionFile: string } }>();
  const { wb } = setup({ chatSync: () => sync.promise });
  await wb.startNewSession();
  wb.draft.set("延迟同步标题");
  await wb.send();
  wb.selectSession("b");
  sync.resolve({ state: { ...ready, sessionId: "late", sessionFile: "late.jsonl" } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(wb.sessionTabIds()).toEqual(["late", "b"]);
  expect(wb.sessionById("late")?.title).toBe("延迟同步标题");
  expect(wb.selectedSessionId()).toBe("b");
  expect(wb.chat.sessionId()).toBe(null);
  wb.goHome();
});

test("重新打开占位标题的会话，使用完整历史首条用户消息恢复标题", async () => {
  const { wb } = setup({
    history: async (file) => ({ sessionId: file, cwd: "", total: 1, start: 0, hasMore: false,
      items: [{ id: "u", kind: "user", text: "已保存的主题", timestamp: 1 }] }),
  });
  wb.sessions.set([{ ...session("a"), title: "新会话" }]);
  wb.selectSession("a");
  await Promise.resolve();
  await Promise.resolve();
  expect(wb.selectedSession()?.title).toBe("已保存的主题");
  wb.goHome();
});

test("旧目录占位标题从首轮索引恢复，不拿分页尾部追问或替换已有标题", async () => {
  const { wb } = setup({
    history: async (file) => ({ sessionId: file, cwd: "", total: 31, start: 30, hasMore: true,
      earlierTurns: [{ id: "first", offset: 0, preview: "最初的  需求" }],
      items: [{ id: "last", kind: "user", text: "最近的追问" }] }),
  });
  try {
    wb.sessions.set([{ ...session("a"), title: " 未命名会话 " }, { ...session("b"), title: "手动设置的名称" }]);
    wb.selectSession("a");
    await Promise.resolve();
    expect(wb.selectedSession()?.title).toBe("最初的 需求");
    wb.selectSession("b");
    await Promise.resolve();
    expect(wb.selectedSession()?.title).toBe("手动设置的名称");
  } finally { wb.goHome(); }
});

test("首轮正式标题不被迟到的首条消息摘要或未命名目录覆盖", async () => {
  const poll = controlledPoll();
  const persisted = deferred<Session[]>();
  const identity = { ...ready, sessionFile: "first.jsonl", sessionId: "first" };
  const { wb } = setup({
    chatOpen: async () => ({ ...emptyPoll, reused: false, runtimeId: 42, engineId: 42, state: identity }),
    chatSync: async () => ({ state: identity }), chatPoll: poll.chatPoll,
    sessions: async (q) => q?.archived ? { sessions: [], total: 0 } : { sessions: await persisted.promise, total: 2 },
  });
  try {
    await wb.startNewSession();
    wb.draft.set("检查首轮标题");
    await wb.send();
    expect(wb.selectedSession()?.title).toBe("检查首轮标题");
    await poll.deliver({ events: [{ kind: "session_renamed", name: "正式标题" }], state: identity, cursor: 1 });
    expect(wb.selectedSession()?.title).toBe("正式标题");
    persisted.resolve([{ ...session("first"), title: "检查首轮标题", updatedAt: 2 }, session("b")]);
    await Promise.resolve();
    await Promise.resolve();
    expect(wb.selectedSession()?.updatedAt).toBe(2);
    expect(wb.selectedSession()?.title).toBe("正式标题");
    expect(wb.projectSessions().p[0].title).toBe("正式标题");
    expect(wb.globalSessions()[0].title).toBe("正式标题");
  } finally { wb.goHome(); }
});

test("首轮自动改名早于会话身份时保留标题，认领后同步到侧栏", async () => {
  const poll = controlledPoll();
  const sync = deferred<{ state: typeof ready & { sessionId: string; sessionFile: string } }>();
  const { wb } = setup({
    chatPoll: poll.chatPoll, chatSync: () => sync.promise,
    sessions: async () => ({ sessions: [], total: 0 }),
  });
  try {
    await wb.startNewSession();
    wb.draft.set("原始问题");
    await wb.send();
    await poll.deliver({ events: [{ kind: "session_renamed", name: "首轮总结" }], cursor: 1 });
    expect(wb.selectedSessionId()).toBe(null);
    expect(wb.newSessionTitle()).toBe("首轮总结");
    sync.resolve({ state: { ...ready, sessionId: "early", sessionFile: "early.jsonl" } });
    await Promise.resolve();
    await Promise.resolve();
    expect(wb.selectedSession()?.title).toBe("首轮总结");
    expect(wb.projectSessions().p[0].title).toBe("首轮总结");
  } finally { wb.goHome(); }
});

test("手动命名后忽略同会话迟到的自动改名", async () => {
  const poll = controlledPoll();
  const { wb, select } = setup({ chatPoll: poll.chatPoll, renameSession: async (_, title) => ({ ok: true, title }) });
  try {
    await select("a");
    expect(await wb.renameSession(session("a"), "我的标题")).toBe(true);
    await poll.deliver({ events: [{ kind: "session_renamed", name: "自动总结" }], cursor: 1 });
    expect(wb.selectedSession()?.title).toBe("我的标题");
  } finally { wb.goHome(); }
});

test("首轮列表迟到或只有占位标题，切走仍保留标签且不抢焦点", async () => {
  const persisted = deferred<Session[]>();
  const identity = { ...ready, sessionFile: "first.jsonl", sessionId: "first" };
  const { wb } = setup({
    chatOpen: async () => ({ ...emptyPoll, reused: false, engineId: 42, state: identity }),
    chatSync: async () => ({ state: identity }),
    sessions: async (q) => q?.archived ? { sessions: [], total: 0 } : { sessions: await persisted.promise, total: 3 },
  });
  await wb.startNewSession();
  wb.draft.set("首轮  同步");
  await wb.send();
  wb.draft.set("继续追问");
  wb.selectSession("a");
  expect(wb.sessionTabIds()).toContain("first");
  expect(wb.projectSessions().p?.find((s) => s.id === "first")?.title).toBe("首轮 同步");
  persisted.resolve([{ ...session("first"), title: "未命名会话" }, session("a"), session("b")]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(wb.selectedSessionId()).toBe("a");
  expect(wb.sessionById("first")?.title).toBe("首轮 同步");
  expect(wb.sessions().filter((s) => s.id === "first").length).toBe(1);
  wb.activateSessionTab("first");
  expect(wb.draft()).toBe("继续追问");
  wb.goHome();
});

test("新会话首条消息发出后仍在流式生成时即可由列表刷新认领并更新 Tab 标题", async () => {
  const persisted = deferred<Session[]>();
  const syncRuntimeIds: Array<number | undefined> = [];
  const sendRuntimeIds: Array<number | undefined> = [];
  const { wb } = setup({
    chatOpen: async () => ({
      reused: false,
      runtimeId: 42,
      engineId: 42,
      cursor: 0,
      models: [],
      events: [],
      state: { ...ready, sessionFile: "new-live.jsonl", sessionId: "new-live" },
    }),
    chatSend: async (_msg, _images, runtimeId) => {
      sendRuntimeIds.push(runtimeId);
      return { ok: true };
    },
    chatSync: async (runtimeId) => {
      syncRuntimeIds.push(runtimeId);
      return { state: { status: "streaming", streaming: true, sessionFile: "new-live.jsonl", sessionId: "new-live" } };
    },
    chatPoll: async () => ({
      events: [],
      cursor: 0,
      skipped: false,
      state: { status: "streaming", streaming: true, sessionFile: "new-live.jsonl", sessionId: "new-live" },
      models: [],
    }),
    sessions: async () => ({ sessions: await persisted.promise, total: 3 }),
  });

  await wb.startNewSession();
  expect(wb.view()).toBe("new");
  expect(wb.newSessionTitle()).toBe("新会话");

  wb.draft.set("排查 Tab 标题同步问题");
  await wb.send();

  // 磁盘尚未返回前，新会话标签即时展示首条消息标题，且 runtimeId 正确透传。
  expect(wb.newSessionTitle()).toBe("排查 Tab 标题同步问题");
  expect(sendRuntimeIds).toEqual([42]);

  // 仍在流式生成（未收到 settled），会话列表扫描到新会话后立即认领为正式 Tab。
  persisted.resolve([
    { ...session("new-live"), title: "排查 Tab 标题同步问题", filePath: "new-live.jsonl" },
    session("a"),
    session("b"),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 30));

  expect(syncRuntimeIds).toEqual([42]);
  expect(wb.view()).toBe("session");
  expect(wb.selectedSessionId()).toBe("new-live");
  expect(wb.sessionTabIds()).toContain("new-live");
  expect(wb.selectedSession()?.title).toBe("排查 Tab 标题同步问题");
  wb.goHome();
}, 3000);

test("重试发出后切为进行中，收到工具或正文即刻清除重试状态且不插队提示", async () => {
  let pending: ReturnType<typeof deferred<ChatPollResponse>> | null = null;
  let waiting = deferred<void>();
  const deliver = async (response: Partial<ChatPollResponse>) => {
    await waiting.promise;
    const current = pending!;
    pending = null;
    waiting = deferred<void>();
    current.resolve({ ...emptyPoll, ...response });
    await Promise.resolve();
  };
  const { wb, select } = setup({
    chatPoll: () => {
      pending = deferred<ChatPollResponse>();
      waiting.resolve();
      return pending.promise;
    },
  });
  try {
    await select("a");
    const startedAt = Date.now();
    await deliver({
      cursor: 1,
      events: [{ kind: "retry", attempt: 1, maxAttempts: 50, delayMs: 5000, errorMessage: "503", startedAt }],
      state: { status: "streaming", streaming: true, retry: { attempt: 1, maxAttempts: 50, delayMs: 5000, errorMessage: "503", startedAt } },
    });
    expect(wb.chat.retry()?.attempt).toBe(1);
    expect(wb.chat.retry()?.inFlight).toBe(false);
    expect(formatRetryStatus(wb.chat.retry()!, startedAt + 1200)).toBe("连接异常，4 秒后重试（1/50）");
    expect(formatRetryStatus(wb.chat.retry()!, startedAt + 5000)).toBe("正在重试（1/50）…");

    // 退避结束开始新一轮尝试时，标记 inFlight，不再停留于倒计时文案。
    await deliver({
      cursor: 2,
      events: [{ kind: "agent_start" }],
      state: { status: "streaming", streaming: true, retry: { attempt: 1, maxAttempts: 50, delayMs: 5000, errorMessage: "503", startedAt, inFlight: true } },
    });
    expect(wb.chat.retry()?.inFlight).toBe(true);
    expect(formatRetryStatus(wb.chat.retry()!, startedAt + 500)).toBe("正在重试（1/50）…");

    // 重试成功开始执行工具后，即使整轮尚未 settled，也应立即清除重试状态。
    await deliver({
      cursor: 6,
      events: [
        { kind: "assistant_start", id: "a1" },
        { kind: "toolcall", id: "call-1", name: "bash", args: { command: "echo ok" } },
        { kind: "assistant_end", id: "a1", blocks: [], stopReason: "toolUse" },
        { kind: "tool_start", toolCallId: "call-1", toolName: "bash", args: { command: "echo ok" } },
      ],
      state: { status: "streaming", streaming: true, retry: null },
    });
    expect(wb.chat.retry()).toBe(null);
    expect(wb.timeline().filter((m) => m.kind === "notice").length).toBe(0);

    // retry_end(success=true) 静默收尾，不向时间线插入“自动重试成功”通知打断助手轮次。
    await deliver({
      cursor: 7,
      events: [{ kind: "retry", attempt: 2, maxAttempts: 50, delayMs: 5000, errorMessage: "timeout", startedAt }],
      state: { status: "streaming", streaming: true, retry: { attempt: 2, maxAttempts: 50, delayMs: 5000, errorMessage: "timeout", startedAt } },
    });
    expect(wb.chat.retry()?.attempt).toBe(2);
    await deliver({
      cursor: 8,
      events: [{ kind: "retry_end", success: true, attempt: 2 }],
      state: { status: "streaming", streaming: true, retry: null },
    });
    expect(wb.chat.retry()).toBe(null);
    expect(wb.timeline().filter((m) => m.kind === "notice").length).toBe(0);

    // retry_end(success=false) 清除重试态并给出失败提示；Retry cancelled 不弹危险提示。
    await deliver({
      cursor: 9,
      events: [{ kind: "retry_end", success: false, attempt: 2, finalError: "Retry cancelled" }],
      state: { status: "streaming", streaming: true, retry: null },
    });
    expect(wb.timeline().filter((m) => m.kind === "notice").length).toBe(0);

    await deliver({
      cursor: 10,
      events: [{ kind: "retry_end", success: false, attempt: 50, finalError: "503 Service Unavailable" }],
      state: { status: "ready", streaming: false, retry: null },
    });
    const notices = wb.timeline().filter((m) => m.kind === "notice");
    expect(notices.length).toBe(1);
    expect(notices[0].tone).toBe("danger");
    expect(notices[0].text).toBe("重试失败：503 Service Unavailable");
  } finally { wb.goHome(); }
}, 3000);

test("Agent 启动期间可直接发送并排队后续消息，就绪后自动发出且不重复启动", async () => {
  const openGate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  let opens = 0;
  const sent: string[] = [];
  const { wb } = setup({
    chatOpen: () => {
      opens++;
      return openGate.promise;
    },
    chatSend: async (text) => {
      sent.push(text);
      return { ok: true };
    },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    await Promise.resolve();
    wb.warmupEngine();
    expect(wb.chat.preparing()).toBe(true);
    expect(opens).toBe(1);

    // 启动尚未完成即可直接发送：立刻清空草稿并展示乐观用户消息
    wb.draft.set("先发再等启动");
    const sending = wb.send();
    expect(wb.draft()).toBe("");
    expect(wb.chat.sending()).toBe(true);
    expect(wb.timeline().some((m) => m.kind === "user" && m.text === "先发再等启动")).toBe(true);
    expect(opens).toBe(1);
    expect(sent).toEqual([]);

    // 第一条等待启动期间继续输入，可以直接加入排队
    wb.draft.set("紧跟第二条");
    await wb.send();
    expect(wb.draft()).toBe("");
    expect(wb.queued().map((q) => q.text)).toEqual(["紧跟第二条"]);

    // Agent 启动完成：自动把第一条发出，不触发第二次 chatOpen
    openGate.resolve({
      reused: false,
      engineId: 11,
      runtimeId: 11,
      cursor: 0,
      models: [],
      events: [],
      state: { ...ready, sessionFile: "a.jsonl" },
    });
    await sending;
    expect(opens).toBe(1);
    expect(wb.chat.preparing()).toBe(false);
    expect(sent).toEqual(["先发再等启动"]);
  } finally { wb.goHome(); }
});

test("冷启动切到 B 后仍定向发送给 A，等待模型选择，不改 B 的草稿和时间线", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const calls: string[] = [];
  const { wb } = setup({
    chatOpen: (_, file) => {
      calls.push(`open:${file}`);
      return file === "a.jsonl" ? gate.promise : Promise.resolve({ ...emptyPoll, reused: false, engineId: 2, state: { ...ready, sessionFile: file } });
    },
    chatSetModel: async (_, id) => {
      calls.push(`model:${id}`);
      return { ok: true, state: { ...ready, model: picked } };
    },
    chatSend: async (text, images, id) => {
      calls.push(`send:${id}:${text}:${images?.length}`);
      return { ok: true };
    },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    wb.warmupEngine();
    await wb.setModel(picked.provider, picked.id);
    wb.draft.set("给 A");
    wb.setImages([screenshot]);
    const sending = wb.send();
    wb.selectSession("b");
    await Promise.resolve();
    wb.draft.set("B 的输入");
    wb.warmupEngine();
    gate.resolve({ ...emptyPoll, reused: false, engineId: 1, runtimeId: 11, state: { ...ready, model: fallback, sessionFile: "a.jsonl" } });
    await sending;
    await Promise.resolve();
    expect(calls).toEqual(["open:a.jsonl", "model:chosen", "send:11:给 A:1", "open:b.jsonl"]);
    expect(wb.draft()).toBe("B 的输入");
    expect(wb.timeline()).toEqual([]);
    expect(wb.chat.sessionFile()).toBe("b.jsonl");
    wb.activateSessionTab("a");
    expect(wb.draft()).toBe("");
    expect(wb.images()).toEqual([]);
  } finally { wb.goHome(); }
});

for (const cancel of [false, true]) {
  test(`冷启动切走再切回复用在途发送：${cancel ? "可撤回" : "只发一次"}`, async () => {
    const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
    let opens = 0;
    const sent: string[] = [];
    const { wb } = setup({
      chatOpen: () => { opens++; return gate.promise; },
      chatSend: async (text, _, id) => { sent.push(`${id}:${text}`); return { ok: true }; },
    });
    try {
      wb.selectSession("a");
      await Promise.resolve();
      wb.draft.set("第一条");
      const sending = wb.send();
      wb.selectSession("b");
      wb.activateSessionTab("a");
      await Promise.resolve();
      wb.warmupEngine();
      expect(wb.chat.sending()).toBe(true);
      expect(wb.timeline().map((m) => m.text)).toEqual(["第一条"]);
      if (cancel) await wb.stop();
      gate.resolve({ ...emptyPoll, reused: false, engineId: 1, runtimeId: 11, state: { ...ready, sessionFile: "a.jsonl" } });
      await sending;
      expect(sent).toEqual(cancel ? [] : ["11:第一条"]);
      expect(opens).toBe(1);
      expect(wb.draft()).toBe(cancel ? "第一条" : "");
      expect(wb.timeline().length).toBe(cancel ? 0 : 1);
      if (!cancel) expect(wb.chat.runtimeId()).toBe(11);
    } finally { wb.goHome(); }
  });
}

test("新会话启动中切走，首发成功替换原草稿标签且不抢焦点", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const sent: string[] = [];
  const { wb } = setup({
    chatOpen: () => gate.promise,
    chatSend: async (text, _, id) => { sent.push(`${id}:${text}`); return { ok: true }; },
  });
  try {
    await wb.startNewSession();
    wb.draft.set("新话题");
    const sending = wb.send();
    wb.draft.set("第二条");
    await wb.send();
    wb.draft.set("还在写");
    wb.setImages([screenshot]);
    wb.selectSession("b");
    wb.draft.set("B 的输入");
    gate.resolve({ ...emptyPoll, reused: false, engineId: 5, state: { ...ready, sessionId: "first", sessionFile: "first.jsonl" } });
    await sending;
    expect(sent).toEqual(["5:新话题"]);
    expect(wb.sessionTabIds()).toEqual(["first", "b"]);
    expect(wb.sessionById("first")?.title).toBe("新话题");
    expect(wb.selectedSessionId()).toBe("b");
    expect(wb.draft()).toBe("B 的输入");
    wb.activateSessionTab("first");
    expect(wb.draft()).toBe("还在写");
    expect(wb.images()).toEqual([screenshot]);
    expect(wb.queued().map((item) => item.text)).toEqual(["第二条"]);
    expect(wb.queuePaused()).toBe(true);
    await wb.startNewSession();
    expect(wb.draft()).toBe("");
    expect(wb.images()).toEqual([]);
    expect(wb.queued()).toEqual([]);
  } finally { wb.goHome(); }
});

test("冷启动切走后启动失败只退回原标签，不能释放另一个标签的发送锁", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const sent: string[] = [];
  const { wb } = setup({
    chatOpen: (_, file) => file === "a.jsonl" ? gate.promise : Promise.resolve({ ...emptyPoll, reused: false, engineId: 2 }),
    chatSend: async (text, _, id) => { sent.push(`${id}:${text}`); return { ok: true }; },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    wb.draft.set("原文");
    const a = wb.send();
    wb.selectSession("b");
    await Promise.resolve();
    wb.draft.set("第二个会话");
    const b = wb.send();
    gate.reject(new Error("启动失败"));
    await Promise.all([a, b]);
    expect(sent).toEqual(["2:第二个会话"]);
    expect(wb.chat.sending()).toBe(true);
    expect(wb.draft()).toBe("");
    wb.activateSessionTab("a");
    expect(wb.draft()).toBe("原文");
    expect(wb.chat.sending()).toBe(false);
  } finally { wb.goHome(); }
});

test("ACP 冷启动切到 pi 后，首条消息仍先交给原工具，切回从原游标继续", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const calls: string[] = [];
  const state = { ...ready, sessionId: "a" };
  const { wb } = setup({
    chatOpen: (_, file, opts) => {
      calls.push(`open:${opts?.backend}`);
      if (file) return Promise.resolve({ ...emptyPoll, reused: false, engineId: 2 });
      return calls.length === 1 ? gate.promise : Promise.resolve({ ...emptyPoll, reused: true, engineId: 8, cursor: 9, state });
    },
    chatSend: async (text, _, id) => { calls.push(`send:${id}:${text}`); return { ok: true }; },
    chatPoll: async (since) => { calls.push(`poll:${since}`); return { ...emptyPoll, cursor: 9, state }; },
  });
  try {
    wb.sessions.set([{ ...session("a"), source: "acp", backend: "acp", filePath: "", acpResumable: true }, session("b")]);
    wb.selectSession("a");
    wb.draft.set("ACP 首条");
    const sending = wb.send();
    wb.selectSession("b");
    await Promise.resolve();
    wb.warmupEngine();
    gate.resolve({ ...emptyPoll, reused: false, engineId: 8, cursor: 4, state });
    await sending;
    await Promise.resolve();
    expect(calls).toEqual(["open:acp", "send:8:ACP 首条", "open:pi"]);
    wb.activateSessionTab("a");
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toContain("poll:4");
    expect(wb.timeline().filter(m => m.kind === "user").map(m => m.text)).toEqual(["ACP 首条"]);
  } finally { wb.goHome(); }
});

test("历史末轮模型在启动前显示，目录刷新不覆盖，重名优先原供应商", async () => {
  const { wb } = setup({
    history: async (file) => ({ sessionId: file, cwd: "", total: 3, start: 0, hasMore: false,
      branchModel: { provider: picked.provider, id: picked.id },
      items: [{ id: "1", kind: "assistant", model: fallback.id }, { id: "2", kind: "assistant", model: picked.id }, { id: "3", kind: "user", text: "追问" }] }),
  });
  try {
    wb.sessions.set([{ ...session("a"), provider: "p", model: fallback.id }]);
    wb.selectSession("a");
    await Promise.resolve();
    expect(wb.chat.model()?.id).toBe(picked.id);
    wb.applyModelCatalog({ models: [{ ...picked, provider: "other" }, picked, fallback], defaultModel: fallback, thinkingLevels: [], syncedAt: 1 });
    expect(wb.chat.model()).toEqual(picked);
    expect(wb.chat.runtimeId()).toBe(null);
    await wb.setModel(fallback.provider, fallback.id);
    wb.applyModelCatalog({ models: [picked, fallback], defaultModel: picked, thinkingLevels: [], syncedAt: 2 });
    expect(wb.chat.model()?.id).toBe(fallback.id);
  } finally { wb.goHome(); }
});

test("冷启动后台已接收但运行时列表晚于切回，自动接回原会话实时消息", async () => {
  const list = deferred<Awaited<ReturnType<PideckApi["chatRuntimes"]>>>();
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const calls: string[] = [];
  const { wb } = setup({
    chatRuntimes: () => list.promise,
    chatOpen: async (_, file) => {
      calls.push(`open:${file}`);
      if (calls.length === 1) return gate.promise;
      return { ...emptyPoll, reused: true, engineId: 9, runtimeId: 9,
        state: { status: "streaming", streaming: true, sessionFile: file },
        liveMessages: [{ kind: "user", id: "sent", text: "首发" }] };
    },
    chatSend: async (text, _, id) => { calls.push(`send:${id}:${text}`); return { ok: true }; },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    wb.draft.set("首发");
    const sent = wb.send();
    wb.selectSession("b");
    gate.resolve({ ...emptyPoll, reused: false, engineId: 9, runtimeId: 9, state: { ...ready, sessionFile: "a.jsonl" } });
    await sent;
    wb.activateSessionTab("a");
    await Promise.resolve();
    expect(wb.chat.runtimeId()).toBe(null);
    list.resolve({ runtimes: [{ runtimeId: 9, backend: "pi", projectId: "p", sessionFile: "a.jsonl", status: "streaming", streaming: true }] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["open:a.jsonl", "send:9:首发", "open:a.jsonl"]);
    expect(wb.chat.runtimeId()).toBe(9);
    expect(wb.timeline().map((m) => m.text)).toEqual(["首发"]);
  } finally { wb.goHome(); }
});

test("新会话预热就绪但尚未首发，切回仍按预选模型发送，新草稿恢复默认", async () => {
  const calls: string[] = [];
  const { wb } = setup({
    chatOpen: async () => ({ ...emptyPoll, reused: false, engineId: 9,
      state: { ...ready, model: fallback, sessionFile: "first.jsonl", sessionId: "first" } }),
    chatSetModel: async (_, id) => { calls.push(id); return { ok: true, state: { ...ready, model: picked } }; },
    chatSend: async (text) => { calls.push(text); return { ok: true }; },
    chatSync: async () => ({ state: ready }),
    sessions: async () => ({ sessions: [session("a"), session("b")], total: 2 }),
  });
  try {
    wb.applyModelCatalog({ models: [picked, fallback], defaultModel: fallback, thinkingLevels: [], syncedAt: 1 });
    await wb.startNewSession();
    await wb.setModel("p", picked.id);
    wb.draft.set("新话题");
    wb.warmupEngine();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(wb.chat.preparing()).toBe(false);
    wb.selectSession("b");
    await wb.startNewSession();
    expect(wb.chat.model()?.id).toBe(picked.id);
    await wb.send();
    expect(calls).toEqual([picked.id, picked.id, "新话题"]);
    await wb.startNewSession();
    expect(wb.chat.model()?.id).toBe(fallback.id);
  } finally { wb.goHome(); }
});

test("冷启动重连发现仍在生成，首条排在后续输入之前，切走后手动继续也定向发送", async () => {
  const retry = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const sent: string[] = [];
  let opens = 0;
  const { wb } = setup({
    chatOpen: async () => ++opens === 1
      ? { ...emptyPoll, reused: true, engineId: 9, liveMessages: [], state: { status: "streaming", streaming: true } }
      : retry.promise,
    chatSend: async (text, _, id) => { sent.push(`${id}:${text}`); return { ok: true }; },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    wb.draft.set("先发");
    const sending = wb.send();
    wb.draft.set("后发");
    await wb.send();
    await sending;
    expect(wb.queued().map((item) => item.text)).toEqual(["先发", "后发"]);
    wb.selectSession("b");
    wb.activateSessionTab("a");
    await Promise.resolve();
    const resumed = wb.resumeQueue();
    wb.selectSession("b");
    retry.resolve({ ...emptyPoll, reused: true, engineId: 9 });
    await resumed;
    expect(sent).toEqual(["9:先发"]);
    wb.activateSessionTab("a");
    expect(wb.queued().map((item) => item.text)).toEqual(["后发"]);
    expect(wb.queuePaused()).toBe(true);
  } finally { wb.goHome(); }
});

test("预选模型和思考强度跟随未启动的会话与项目草稿，不串到其他标签", async () => {
  const { wb } = setup();
  try {
    wb.applyModelCatalog({ models: [picked, fallback], defaultModel: fallback, thinkingLevels: [], syncedAt: 1 });
    for (const existing of [true, false]) {
      if (existing) wb.selectSession("a");
      else await wb.startNewSession();
      await wb.setModel("p", picked.id);
      await wb.setThinking("low");
      wb.selectSession("b");
      expect(wb.chat.model()?.id).toBe(fallback.id);
      if (existing) wb.activateSessionTab("a");
      else await wb.startNewSession();
      await Promise.resolve();
      expect(wb.chat.model()?.id).toBe(picked.id);
      expect(wb.chat.thinkingLevel()).toBe("low");
      expect(wb.chat.runtimeId()).toBe(null);
    }
  } finally { wb.goHome(); }
});

test("冷启动切走后重连仍在生成，首条图文回到原会话暂停队首，不冒充新草稿", async () => {
  const gate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const sent: string[] = [];
  const { wb } = setup({
    chatOpen: () => gate.promise,
    chatSend: async (text) => { sent.push(text); return { ok: true }; },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    wb.draft.set("看图");
    wb.setImages([screenshot]);
    const sending = wb.send();
    wb.draft.set("第二条");
    await wb.send();
    wb.selectSession("b");
    gate.resolve({ ...emptyPoll, reused: true, engineId: 9, state: { status: "streaming", streaming: true } });
    await sending;
    expect(sent).toEqual([]);
    expect(wb.queued()).toEqual([]);
    wb.activateSessionTab("a");
    expect(wb.draft()).toBe("");
    expect(wb.queued().map((q) => q.text)).toEqual(["看图", "第二条"]);
    expect(wb.queued()[0].images).toEqual([screenshot]);
    expect(wb.queuePaused()).toBe(true);
  } finally { wb.goHome(); }
});

test("生成中模型和思考强度回读后提示下次调用，旧轮询不覆盖实际档位", async () => {
  const { wb, start, poll } = queueSetup({
    chatSetModel: async () => ({ ok: true, state: { ...ready, model: picked, thinkingLevel: "low" } }),
    chatSetThinking: async () => ({ ok: true, state: { ...ready, model: picked, thinkingLevel: "medium" } }),
  });
  try {
    await start();
    await poll.started.promise;
    await wb.setModel(picked.provider, picked.id);
    expect(wb.toast()?.text).toContain("选择的模型，下次调用生效");
    await wb.setThinking("high");
    expect(wb.toast()?.text).toContain("medium，下次调用生效");
    await poll.deliver({ state: { ...ready, streaming: true, thinkingLevel: "low" } });
    expect(wb.chat.thinkingLevel()).toBe("medium");
    expect(wb.chat.streaming()).toBe(true);
  } finally { wb.goHome(); }
}, 3000);

test("思考强度切换失败不得用旧档位偷发，重试成功后只发一次", async () => {
  const calls: string[] = [];
  const { wb, select } = setup({
    chatSetThinking: async (level) => {
      calls.push(level);
      return { ok: calls.length > 1, state: { ...ready, thinkingLevel: level } };
    },
    chatSend: async (text) => { calls.push(text); return { ok: true }; },
  });
  try {
    await select("a");
    const change = wb.setThinking("low");
    wb.draft.set("发送");
    await Promise.all([change, wb.send()]);
    expect(calls).toEqual(["low"]);
    expect(wb.draft()).toBe("发送");
    expect(wb.chat.sending()).toBe(false);
    await wb.send();
    expect(calls).toEqual(["low", "low", "发送"]);
  } finally { wb.goHome(); }
});

test("预热期间再次修改思考强度，旧应答不能覆盖新值或提前发送", async () => {
  const change = deferred<Awaited<ReturnType<PideckApi["chatSetThinking"]>>>();
  const calls: string[] = [];
  const { wb } = setup({
    chatSetThinking: async (level) => {
      calls.push(level);
      return level === "low" ? change.promise : { ok: true, state: { ...ready, thinkingLevel: level } };
    },
    chatSend: async (text) => { calls.push(text); return { ok: true }; },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    await wb.setThinking("low");
    wb.warmupEngine();
    await Promise.resolve();
    expect(calls).toEqual(["low"]);
    await wb.setThinking("high");
    wb.draft.set("发送");
    const sending = wb.send();
    change.resolve({ ok: true, state: { ...ready, thinkingLevel: "low" } });
    await sending;
    expect(calls).toEqual(["low", "high", "发送"]);
    expect(wb.chat.thinkingLevel()).toBe("high");
  } finally { wb.goHome(); }
});

test("历史分支最后换模型但未发言，预览与目录刷新优先精确供应商而非旧回复", async () => {
  const { wb } = setup({ history: async (file) => ({
    sessionId: file, cwd: "", total: 1, start: 0, hasMore: false,
    items: [{ id: "1", kind: "assistant", model: fallback.id }],
    branchModel: { provider: picked.provider, id: picked.id },
  }) });
  try {
    wb.sessions.set([{ ...session("a"), provider: "other", model: fallback.id }]);
    wb.selectSession("a");
    await Promise.resolve();
    expect(wb.chat.model()?.id).toBe(picked.id);
    wb.applyModelCatalog({ models: [{ ...picked, provider: "other" }, picked, fallback], defaultModel: fallback, thinkingLevels: [], syncedAt: 1 });
    expect(wb.chat.model()).toEqual(picked);
    expect(wb.chat.runtimeId()).toBe(null);
  } finally { wb.goHome(); }
});

test("等待启动发送期间点击停止可立即撤回草稿，且启动完成后不再误发", async () => {
  const openGate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const sent: string[] = [];
  const { wb } = setup({
    chatOpen: () => openGate.promise,
    chatSend: async (text) => {
      sent.push(text);
      return { ok: true };
    },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    await Promise.resolve();
    wb.warmupEngine();
    wb.draft.set("临时取消的消息");
    const sending = wb.send();
    expect(wb.chat.preparing()).toBe(true);
    expect(wb.chat.sending()).toBe(true);

    await wb.stop();
    expect(wb.chat.sending()).toBe(false);
    expect(wb.draft()).toBe("临时取消的消息");
    expect(wb.timeline().length).toBe(0);

    openGate.resolve({
      reused: false,
      engineId: 12,
      runtimeId: 12,
      cursor: 0,
      models: [],
      events: [],
      state: { ...ready, sessionFile: "a.jsonl" },
    });
    await sending;
    expect(sent).toEqual([]);
    expect(wb.chat.status()).toBe("ready");
  } finally { wb.goHome(); }
});

test("启动期间发送遇到启动失败时自动恢复草稿并移除乐观消息", async () => {
  const openGate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const { wb } = setup({ chatOpen: () => openGate.promise });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    await Promise.resolve();
    wb.warmupEngine();
    wb.draft.set("失败应回滚");
    const sending = wb.send();
    expect(wb.timeline().length).toBe(1);

    openGate.reject(new Error("spawn failed"));
    await sending;
    expect(wb.chat.sending()).toBe(false);
    expect(wb.chat.preparing()).toBe(false);
    expect(wb.draft()).toBe("失败应回滚");
    expect(wb.timeline().length).toBe(0);
  } finally { wb.goHome(); }
});

test("重连期间提前发送的消息在发现会话仍在流式回复时自动转入排队", async () => {
  const openGate = deferred<Awaited<ReturnType<PideckApi["chatOpen"]>>>();
  const sent: string[] = [];
  const { wb } = setup({
    chatOpen: () => openGate.promise,
    chatSend: async (text) => {
      sent.push(text);
      return { ok: true };
    },
  });
  try {
    wb.selectSession("a");
    await Promise.resolve();
    await Promise.resolve();
    wb.warmupEngine();
    wb.draft.set("等当前回复结束再发");
    const sending = wb.send();

    openGate.resolve({
      reused: true,
      engineId: 13,
      runtimeId: 13,
      cursor: 0,
      models: [],
      events: [],
      liveMessages: [],
      state: { status: "streaming", streaming: true, sessionFile: "a.jsonl" },
    });
    await sending;
    expect(sent).toEqual([]);
    expect(wb.chat.sending()).toBe(false);
    expect(wb.timeline().some((m) => m.text === "等当前回复结束再发")).toBe(false);
    expect(wb.queued().map((q) => q.text)).toEqual(["等当前回复结束再发"]);
    expect(wb.toast()?.text).toContain("加入排队");
  } finally { wb.goHome(); }
});

test("关闭空闲标签页释放对应运行时，流式运行中标签关闭不终止后台进程", async () => {
  const closedTargets: Array<Record<string, unknown>> = [];
  const { wb, select } = setup({
    chatRuntimes: async () => ({
      runtimes: [
        { runtimeId: 11, backend: "pi", projectId: "p1", status: "ready", streaming: false, sessionId: "a", sessionFile: "a.jsonl" },
        { runtimeId: 22, backend: "pi", projectId: "p1", status: "streaming", streaming: true, sessionId: "b", sessionFile: "b.jsonl" },
      ],
      activeRuntimeId: 11,
      maxRuntimes: 8,
    }),
    chatClose: async (target) => {
      closedTargets.push((target ?? {}) as Record<string, unknown>);
      return { ok: true, closed: target?.allIdle && target.backend !== "acp" ? [11] : target?.runtimeId ? [target.runtimeId] : [] };
    },
  });
  try {
    await select("a");
    await select("b");
    await new Promise((resolve) => setTimeout(resolve, 20));

    // 关闭空闲标签 a → 调用 chatClose({ runtimeId: 11, onlyIfIdle: true })
    wb.closeSessionTab("a");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closedTargets).toEqual([{ runtimeId: 11, onlyIfIdle: true }]);

    // 关闭流式运行中的标签 b → 不调用 chatClose
    wb.closeSessionTab("b");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closedTargets).toEqual([{ runtimeId: 11, onlyIfIdle: true }]);

    // 手动释放全部空闲进程 → 调用 chatClose({ allIdle: true, keepActive: false })
    const count = await wb.releaseIdleAgents(false);
    expect(count).toBe(1);
    expect(closedTargets[1]).toEqual({ allIdle: true, keepActive: false });
    expect(closedTargets[2]).toEqual({ backend: "acp", allIdle: true, keepActive: false });
  } finally { wb.goHome(); }
});
