import { expect, test } from "nsh/test";
import { coreApi, type ChatPollResponse, type PideckApi, type Session } from "./ui/api";
import { createWorkbench } from "./ui/workbench";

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
    expect(wb.chat.sessionFile()).toBe(`${id}.jsonl`);
  }
  return { wb, select };
}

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

test("切换发生在发送前时，不把原文提交到新挂载的引擎", async () => {
  const sent: string[] = [];
  const { wb, select } = setup({ chatSend: async (text) => { sent.push(text); return { ok: true }; } });
  await select("a");
  wb.draft.set("A");
  const sending = wb.send();
  await select("b");
  await sending;
  expect(sent.length).toBe(0);
  expect(wb.draft()).toBe("");
  await select("a");
  expect(wb.draft()).toBe("A");
  wb.goHome();
});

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
