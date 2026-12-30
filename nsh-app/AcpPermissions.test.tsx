import { expect, test } from "nsh/test";
import { coreApi, type ChatPollResponse, type PideckApi, type Session } from "./ui/api";
import { createWorkbench } from "./ui/workbench";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const ready = { status: "ready", streaming: false, sessionId: "acp-session" };
const request = (id: string) => ({
  kind: "permission_request", id, title: id,
  options: [{ optionId: "allow", name: "允许本次", kind: "allow_once" }],
});

async function setup(overrides: Partial<PideckApi> = {}) {
  let cursor = 0;
  let response = deferred<ChatPollResponse>();
  let started = deferred<void>();
  const session: Session = {
    id: "acp-session", title: "ACP", projectId: "p", source: "acp", backend: "acp",
    acpResumable: true, acpToolId: "test", archivePath: "fixture.json", filePath: "",
    status: "ready", updatedAt: 1, model: "", provider: "",
  };
  const wb = createWorkbench({
    ...coreApi,
    history: async () => ({ sessionId: session.id, items: [], cwd: "", total: 0, start: 0, hasMore: false }),
    chatOpen: async () => ({ reused: false, engineId: 1, cursor: 0, models: [], events: [], state: ready }),
    chatPoll: () => { started.resolve(); return response.promise; },
    chatPermission: async () => ({ ok: true }),
    chatRuntimes: async () => ({ runtimes: [] }),
    ...overrides,
  });
  wb.drawerOpen.set(false);
  wb.projects.set([{
    id: "p", name: "p", kind: "local", path: "p", environment: "local", exists: true,
    pinned: false, sortOrder: 0, lastOpenedAt: null, sessionCount: 1, activeSessionCount: 0,
  }]);
  wb.selectedProjectId.set("p");
  wb.sessions.set([session]);
  wb.selectSession(session.id);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  wb.warmupEngine();
  await started.promise;
  return {
    wb,
    async deliver(events: ChatPollResponse["events"]) {
      await started.promise;
      const current = response;
      response = deferred<ChatPollResponse>();
      started = deferred<void>();
      const state = events.some((event) => event.kind === "settled") ? ready : { ...ready, status: "streaming", streaming: true };
      current.resolve({ events, cursor: ++cursor, skipped: false, models: [], state });
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

test("ACP 并行审批按接收顺序逐个处理，重复通知不重复入队", async () => {
  const sent: string[] = [];
  const { wb, deliver } = await setup({ chatPermission: async (id) => { sent.push(id); return { ok: true }; } });
  try {
    await deliver([request("first"), request("second"), request("second")]);
    expect(wb.chat.permission()?.id).toBe("first");
    await wb.respondPermission("allow");
    expect(wb.chat.permission()?.id).toBe("second");
    await wb.respondPermission("allow");
    expect(wb.chat.permission()).toBe(null);
    expect(sent).toEqual(["first", "second"]);
  } finally { wb.goHome(); }
}, 3000);

test("ACP 已解决和迟到审批通知不会解锁另一条仍在提交的审批", async () => {
  const first = deferred<{ ok: boolean }>();
  const second = deferred<{ ok: boolean }>();
  let calls = 0;
  const { wb, deliver } = await setup({ chatPermission: () => (++calls === 1 ? first : second).promise });
  try {
    await deliver([request("first"), request("second")]);
    const firstReply = wb.respondPermission("allow");
    await deliver([{ kind: "permission_resolved", id: "first" }]);
    expect(wb.chat.permission()?.id).toBe("second");
    const secondReply = wb.respondPermission("allow");
    expect(wb.chat.permissionSending()).toBe(true);
    first.resolve({ ok: true });
    await firstReply;
    await deliver([{ kind: "permission_resolved", id: "first" }]);
    expect(wb.chat.permission()?.id).toBe("second");
    expect(wb.chat.permissionSending()).toBe(true);
    second.resolve({ ok: true });
    await secondReply;
    expect(wb.chat.permission()).toBe(null);
  } finally { wb.goHome(); }
}, 3000);

test("ACP 非当前请求的结算不影响当前审批，切换会话清空旧队列", async () => {
  const reply = deferred<{ ok: boolean }>();
  let calls = 0;
  const { wb, deliver } = await setup({ chatPermission: async () => {
    if (++calls === 1) return reply.promise;
    return { ok: true };
  } });
  try {
    await deliver([request("first"), request("second"), { kind: "permission_resolved", id: "second" }]);
    expect(wb.chat.permission()?.id).toBe("first");
    const sending = wb.respondPermission("allow");
    wb.goHome();
    wb.selectSession("acp-session");
    await deliver([request("third")]);
    expect(wb.chat.permission()?.id).toBe("third");
    reply.resolve({ ok: true });
    await sending;
    expect(wb.chat.permission()?.id).toBe("third");
    await wb.respondPermission("allow");
    expect(wb.chat.permission()).toBe(null);
  } finally { wb.goHome(); }
}, 3000);

test("ACP 审批失败保留当前请求，回合结算清空所有待审批请求", async () => {
  let fails = true;
  const { wb, deliver } = await setup({ chatPermission: async () => {
    if (fails) throw new Error("fixture failure");
    return { ok: true };
  } });
  try {
    await deliver([request("first"), request("second")]);
    await wb.respondPermission("allow");
    expect(wb.chat.permission()?.id).toBe("first");
    expect(wb.chat.permissionSending()).toBe(false);
    fails = false;
    await deliver([{ kind: "settled" }]);
    expect(wb.chat.permission()).toBe(null);
    await deliver([request("third")]);
    await wb.respondPermission("allow");
    expect(wb.chat.permission()).toBe(null);
  } finally { wb.goHome(); }
}, 3000);
