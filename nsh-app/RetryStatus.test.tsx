import { expect, open, test } from "nsh/test";
import { coreApi, type ChatPollResponse } from "./ui/api";
import { formatRetryReason, formatRetryStatus } from "./ui/Timeline";
import { buildTimelineEntries, extractTurnAnchors } from "./ui/timelineModel";
import { createWorkbench } from "./ui/workbench";

test("formatRetryReason 清理 ANSI 与空白并区分可展开长错误", () => {
  expect(formatRetryReason("")).toBe(null);
  expect(formatRetryReason("   \n\t  ")).toBe(null);

  const short = formatRetryReason("\u001b[31m429 Too Many Requests\u001b[0m  rate limit");
  expect(short).toEqual({
    summary: "429 Too Many Requests rate limit",
    full: "429 Too Many Requests  rate limit",
    expandable: false,
  });

  const multiline = formatRetryReason("HTTP 503\r\nupstream timeout");
  expect(multiline?.summary).toBe("HTTP 503 upstream timeout");
  expect(multiline?.full).toBe("HTTP 503\nupstream timeout");
  expect(multiline?.expandable).toBe(true);

  const longSingle = formatRetryReason("x".repeat(115));
  expect(longSingle?.expandable).toBe(true);
});

test("后续重试事件未携带 errorMessage 时保留上一次失败原因", async () => {
  const polls: ChatPollResponse[] = [
    {
      cursor: 1,
      skipped: false,
      models: [],
      events: [
        {
          kind: "retry",
          attempt: 1,
          maxAttempts: 5,
          delayMs: 5000,
          errorMessage: "503 Service Unavailable",
          startedAt: 1000,
        },
      ],
      state: {
        status: "streaming",
        streaming: true,
        retry: {
          attempt: 1,
          maxAttempts: 5,
          delayMs: 5000,
          errorMessage: "503 Service Unavailable",
          startedAt: 1000,
        },
      },
    },
    {
      cursor: 2,
      skipped: false,
      models: [],
      events: [
        {
          kind: "retry",
          attempt: 2,
          maxAttempts: 5,
          delayMs: 10000,
          errorMessage: "",
          startedAt: 6000,
        },
      ],
      state: {
        status: "streaming",
        streaming: true,
        retry: {
          attempt: 2,
          maxAttempts: 5,
          delayMs: 10000,
          errorMessage: "",
          startedAt: 6000,
        },
      },
    },
  ];
  let idx = 0;
  let releaseHold!: () => void;
  const hold = new Promise<void>((r) => {
    releaseHold = r;
  });

  const wb = createWorkbench({
    ...coreApi,
    chatRuntimes: async () => ({ runtimes: [], activeRuntimeId: null, maxRuntimes: 4 }),
    history: async (file) => ({ sessionId: file, items: [], cwd: "", total: 0, start: 0, hasMore: false }),
    chatOpen: async (_, file) => ({
      reused: false,
      engineId: 1,
      cursor: 0,
      models: [],
      events: [],
      state: { status: "ready", streaming: false, sessionFile: file, retry: null },
    }),
    chatPoll: async () => {
      if (idx < polls.length) return polls[idx++];
      await hold;
      return { cursor: 2, skipped: false, models: [], events: [], state: { status: "streaming", streaming: true, retry: null } };
    },
    chatClose: async () => ({ ok: true }),
    chatSync: async () => ({ state: { status: "ready", streaming: false, retry: null } }),
  });
  wb.drawerOpen.set(false);
  wb.projects.set([
    {
      id: "p1",
      name: "p1",
      kind: "local",
      path: "p1",
      environment: "local",
      exists: true,
      pinned: false,
      sortOrder: 0,
      lastOpenedAt: null,
      sessionCount: 1,
      activeSessionCount: 0,
    },
  ]);
  wb.selectedProjectId.set("p1");
  wb.sessions.set([
    {
      id: "s1",
      projectId: "p1",
      title: "重试测试",
      source: "pi",
      status: "ready",
      updatedAt: 1,
      model: "gpt-5.4",
      provider: "openai",
      filePath: "s1.jsonl",
      backend: "pi",
      archivePath: "",
    },
  ]);

  try {
    wb.selectSession("s1");
    await Promise.resolve();
    await Promise.resolve();
    wb.warmupEngine();
    await Promise.resolve();
    await Promise.resolve();

    const deadline = Date.now() + 2000;
    while ((wb.chat.retry()?.attempt ?? 0) < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }

    expect(wb.chat.retry()?.attempt).toBe(2);
    expect(wb.chat.retry()?.errorMessage).toBe("503 Service Unavailable");
    expect(formatRetryStatus(wb.chat.retry()!, 7000)).toBe("连接异常，9 秒后重试（2/5）");
  } finally {
    releaseHold();
    wb.goHome();
  }
});

test("同轮重试只以最终回复标记失败，恢复历史时不串到其他轮次", () => {
  const failed = { id: "a1", kind: "assistant", stopReason: "error", errorMessage: "unexpected EOF" } as const;
  const entries = buildTimelineEntries([
    { id: "u1", kind: "user", text: "检查依赖" },
    failed,
    { id: "a2", kind: "assistant", stopReason: "stop", blocks: [{ type: "text", text: "检查完成" }] },
    { id: "u2", kind: "user", text: "运行测试" },
    { ...failed, id: "a3" },
    { ...failed, id: "a4", errorMessage: "503 Service Unavailable" },
  ]);
  expect(entries.filter((e) => e.kind === "assistant-turn").map((e) => e.errorMessage))
    .toEqual([null, "503 Service Unavailable"]);
  expect(extractTurnAnchors(entries).map((anchor) => anchor.hasError)).toEqual([false, true]);
});

test("重试恢复工具调用后不再把上次失败显示在轮次底部", async () => {
  const app = await open("./testing/RetryPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitUntil(() => app.texts().some((t) => t.includes("上次失败原因：429 Too Many Requests")));
  expect(app.texts()).not.toContain("429 Too Many Requests: rate limit exceeded");
  await app.press("label:恢复工具调用");
  await app.waitUntil(() => app.texts().some((t) => t.includes("package-lock.json")));
  expect(app.texts().some((t) => t.includes("429 Too Many Requests"))).toBe(false);
});

test("重试卡片展示上次失败原因，并支持长错误详情展开与收起", async () => {
  const app = await open("./testing/RetryPreview.tsx", {
    width: 960,
    height: 640,
    platform: "windows",
    colorScheme: "light",
  });

  await app.waitUntil(() => app.texts().some((t) => t.includes("上次失败原因：429 Too Many Requests")));
  expect(app.shows("label:展开重试错误详情")).toBe(false);

  await app.press("label:切换长错误");
  await app.waitFor("label:展开重试错误详情");
  expect(app.texts().some((t) => t.includes("HTTP 503 Service Unavailable"))).toBe(true);

  await app.press("label:展开重试错误详情");
  await app.waitFor("label:复制重试错误信息");
  expect(app.texts()).toContain("上次失败详情");
  expect(app.texts().some((t) => t.includes("req_01J9X7K2M8N4P6Q"))).toBe(true);

  await app.press("label:收起重试错误详情");
  await app.waitUntil(() => !app.texts().includes("上次失败详情"), { timeout: 2000 });

  await app.press("label:切换重试中");
  await app.waitUntil(() => app.texts().some((t) => t.includes("正在重试（2/5）…")));
  expect(app.texts().some((t) => t.includes("上次失败原因：HTTP 503 Service Unavailable"))).toBe(true);

  await app.press("label:切换无原因");
  await app.waitUntil(() => !app.texts().some((t) => t.includes("上次失败原因：")), { timeout: 2000 });
});
