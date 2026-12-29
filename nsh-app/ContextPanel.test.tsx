import { expect, open, test } from "nsh/test";
import {
  formatModelDisplay,
  formatSessionFileDisplay,
  formatThinkingLevel,
  resolveContextViewModel,
  type ContextViewModelInput,
} from "./ui/ContextPanel";

function baseInput(overrides: Partial<ContextViewModelInput> = {}): ContextViewModelInput {
  return {
    view: "session",
    project: {
      id: "p1",
      name: "demo-proxy",
      kind: "local",
      path: "D:\\work\\demo-proxy",
      environment: "local",
      exists: true,
      pinned: false,
      sortOrder: 0,
      lastOpenedAt: 0,
      sessionCount: 1,
      activeSessionCount: 0,
    },
    session: {
      id: "s1",
      projectId: "p1",
      title: "检查容器启动脚本",
      source: "pi",
      status: "idle",
      filePath: "C:\\Users\\dev\\.pi\\agent\\sessions\\--D--work--\\2026-12-29T02-05-34-839Z_01a2bf8b-b8f7-75ed-aa8f-a5ab9a515b27.jsonl",
      archivePath: "",
      updatedAt: 2,
      provider: "magpie",
      model: "GPT-6.3 Astra",
      backend: "pi",
    },
    newSessionTitle: "",
    usesAcp: false,
    acpTools: [
      {
        id: "claude-agent",
        presetId: "claude-agent",
        name: "Claude Agent",
        protocol: "acp",
        command: "claude-code-acp",
        args: ["--stdio"],
        permissionLevel: "default",
        createdAt: 1,
        status: "installed",
        enabled: true,
      },
    ],
    draftToolId: "claude-agent",
    chatModel: {
      provider: "magpie",
      id: "gateway/gpt-6.3-astra",
      name: "GPT-6.3 Astra · us-east › gateway-demo",
      reasoning: true,
      contextWindow: 200_000,
    },
    hasModels: true,
    chatThinkingLevel: "high",
    chatStatus: "streaming",
    chatStreaming: true,
    chatPreparing: false,
    chatSending: false,
    chatStopping: false,
    chatCompacting: false,
    chatRetrying: false,
    chatError: "",
    chatSessionFile: null,
    ...overrides,
  };
}

test("ContextPanel formatters localize thinking levels and compact session filenames", () => {
  expect(formatThinkingLevel("high")).toBe("高");
  expect(formatThinkingLevel("xhigh")).toBe("极高");
  expect(formatThinkingLevel("")).toBe("—");

  expect(formatModelDisplay("deepseek/deepseek-v4-flash")).toBe("deepseek-v4-flash");
  expect(formatModelDisplay("GPT-6.3 Astra · us-east › gateway-demo")).toBe(
    "GPT-6.3 Astra · us-east › gateway-demo",
  );

  expect(
    formatSessionFileDisplay(
      "C:\\Users\\dev\\.pi\\agent\\sessions\\--D--work--\\2026-12-29T02-05-34-839Z_01a2bf8b-b8f7-75ed-aa8f-a5ab9a515b27.jsonl",
    ),
  ).toBe("2026-12-29T02-05…515b27.jsonl");
  expect(formatSessionFileDisplay("C:\\sessions\\s1.jsonl")).toBe("s1.jsonl");
});

test("resolveContextViewModel isolates home state and handles ACP archives", () => {
  const home = resolveContextViewModel(
    baseInput({
      view: "home",
      chatError: "上一会话残留错误",
      chatSessionFile: "C:\\sessions\\stale.jsonl",
    }),
  );
  expect(home.title).toBe("未选择会话");
  expect(home.engineBadge).toEqual({ label: "未选会话", tone: "neutral" });
  expect(home.modelDisplay).toBe("—");
  expect(home.showThinking).toBe(false);
  expect(home.sessionFilePath).toBe("");
  expect(home.chatError).toBe("");

  const streaming = resolveContextViewModel(baseInput());
  expect(streaming.engineBadge).toEqual({ label: "正在生成", tone: "running", pulse: true });
  expect(streaming.thinkingLabel).toBe("高");
  expect(streaming.canPickModel).toBe(true);
  expect(streaming.canPickThinking).toBe(true);

  const nonReasoning = resolveContextViewModel(
    baseInput({
      chatModel: { provider: "openai", id: "gpt-4o", name: "GPT-4o", reasoning: false },
      chatStreaming: false,
      chatStatus: "ready",
      chatRetrying: true,
      hasModels: false,
    }),
  );
  expect(nonReasoning.engineBadge).toEqual({ label: "重试中", tone: "warning", pulse: true });
  expect(nonReasoning.thinkingLabel).toBe("不支持");
  expect(nonReasoning.canPickThinking).toBe(false);
  expect(nonReasoning.canPickModel).toBe(false);

  const acp = resolveContextViewModel(
    baseInput({
      session: {
        id: "s-acp",
        projectId: "p1",
        title: "ACP 归档",
        source: "acp",
        status: "idle",
        filePath: "",
        archivePath: "C:\\archives\\acp.json",
        updatedAt: 2,
        provider: "claude-agent",
        model: "claude-sonnet-4.6",
        backend: "acp",
        acpToolId: "claude-agent",
        acpResumable: false,
      },
      chatStatus: "idle",
      chatStreaming: false,
    }),
  );
  expect(acp.backendKind).toBe("acp");
  expect(acp.backendLabel).toBe("ACP · Claude Agent");
  expect(acp.engineBadge).toEqual({ label: "只读归档", tone: "neutral" });
  expect(acp.showThinking).toBe(false);
  expect(acp.sessionFileLabel).toBe("归档文件");
  expect(acp.sessionFilePath).toBe("C:\\archives\\acp.json");
});

test("ContextPanel keeps session context and metrics without runtime or application sections", async () => {
  const app = await open("./testing/ContextPanelPreview.tsx", {
    width: 264,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });

  await app.waitUntil(() => app.texts().includes("正在生成"));
  expect(app.texts()).toContain("高");
  expect(app.texts()).toContain("66%");
  expect(app.texts()).toContain("当前上下文");
  expect(app.texts()).toContain("上下文用量");
  for (const text of ["pi 运行时", "运行时", "应用", "PiDeck 0.2.4", "热更新", "Agent 目录", "数据目录", "设置", "关于"]) {
    expect(app.texts()).not.toContain(text);
  }
  expect(app.texts()).not.toContain("streaming");
  expect(app.texts()).not.toContain("high");

  await app.press("label:复制会话文件");
  expect(app.clipboard()).toContain("2026-12-29T02-05-34-839Z_01a2bf8b-b8f7-75ed-aa8f-a5ab9a515b27.jsonl");

  await app.press("label:切换模型");
  await app.waitUntil(() => app.texts().some((t) => t.includes("picker=model")));

  await app.press("label:场景 acp");
  await app.waitUntil(() => app.texts().includes("只读归档"));
  expect(app.texts()).toContain("ACP · Claude Agent");
  expect(app.texts()).toContain("归档文件");
  expect(app.texts()).toContain("2026-12-28_claude-review.json");
  expect(app.texts()).not.toContain("2026-12-29T02-05…515b27.jsonl");
  expect(app.texts()).not.toContain("运行时");
  expect(app.texts()).not.toContain("应用");
  expect(app.texts()).not.toContain("思考强度");

  await app.press("label:场景 error");
  await app.waitUntil(() => app.texts().includes("出错"));
  expect(app.texts()).toContain("不支持");
  expect(app.texts()).toContain("模型网关返回 429 Too Many Requests，请稍后重试或切换其他模型线路。");
  for (const text of ["pi 运行时", "应用", "WSL", "未找到 pi CLI", "命令", "Agent 目录", "数据目录"]) {
    expect(app.texts()).not.toContain(text);
  }

  await app.press("label:切换暗色");
  await app.waitUntil(() => app.texts().includes("暗"));
  expect(app.texts()).toContain("当前上下文");
  expect(app.texts()).toContain("上下文用量");
  expect(app.texts()).toContain("出错");
  expect(app.texts()).not.toContain("pi 运行时");
  expect(app.texts()).not.toContain("应用");
});
