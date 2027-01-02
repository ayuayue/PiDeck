import { expect, open, test } from "nsh/test";
import type { ModelInfo } from "./ui/api";
import {
  buildModelSections,
  extraAcpConfigOptions,
  findAcpModelOption,
  findAcpThoughtOption,
  formatAcpConfigOptionValue,
  formatModelRate,
  modelFavoriteKey,
  modelDetails,
  providerMark,
  shortAcpOptionLabel,
  shortModelName,
  thinkingSliderIndex,
  THINKING_LEVELS,
} from "./ui/ComposerPickers";
import {
  buildTimelineEntries,
  computeTimelinePaddingRight,
  type AssistantTurnEntry,
  type ProcessGroupSegment,
} from "./ui/timelineModel";
import { applyLanguage } from "./ui/i18n";

applyLanguage("zh-CN");

const sampleModels: ModelInfo[] = [
  { provider: "deepseek", id: "deepseek-v4", name: "DeepSeek V4", reasoning: true },
  { provider: "openai", id: "gpt-5.4", name: "GPT-5.4", reasoning: true },
  { provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet", reasoning: false },
];

test("同名模型按分组检索、收藏，完整提示保留名称与原始模型 ID", () => {
  const paired = [
    { ...sampleModels[1], providerName: "接口", groupName: "默认分组" },
    { ...sampleModels[1], provider: "pd-test", providerName: "接口", groupName: "轻享", name: "Long/Name-That-Is-Longer-Than-The-Button" },
    { ...sampleModels[1], provider: "pd-old", groupDisabled: true },
  ];
  const favorites = [modelFavoriteKey("pd-test", "gpt-5.4")];
  const sections = buildModelSections(paired, favorites, "", false);
  expect(sections.map(s => s.title)).toEqual(["已收藏", "接口 · 默认分组"]);
  expect(sections[0].items.map(m => m.provider)).toEqual(["pd-test"]);
  expect(buildModelSections(paired, [], "接口 轻享 gpt", false).map(s => s.title)).toEqual(["接口 · 轻享"]);
  expect(modelDetails(paired[1])).toBe("Long/Name-That-Is-Longer-Than-The-Button\ngpt-5.4\n接口 · 轻享");
});

test("buildModelSections 置顶已收藏模型并保持收藏顺序，支持搜索与仅看收藏", () => {
  const favorites = [
    modelFavoriteKey("anthropic", "claude-sonnet"),
    modelFavoriteKey("openai", "gpt-5.4"),
  ];

  const all = buildModelSections(sampleModels, favorites, "", false);
  expect(all.map((s) => s.title)).toEqual(["已收藏", "deepseek"]);
  expect(all[0].items.map((m) => m.id)).toEqual(["claude-sonnet", "gpt-5.4"]);
  expect(all[1].items.map((m) => m.id)).toEqual(["deepseek-v4"]);

  const favOnly = buildModelSections(sampleModels, favorites, "", true);
  expect(favOnly.map((s) => s.title)).toEqual(["已收藏"]);
  expect(favOnly[0].items.map((m) => m.id)).toEqual(["claude-sonnet", "gpt-5.4"]);

  const searched = buildModelSections(sampleModels, favorites, "openai 推理", false);
  expect(searched.map((s) => s.title)).toEqual(["已收藏"]);
  expect(searched[0].items.map((m) => m.id)).toEqual(["gpt-5.4"]);

  expect(shortModelName("provider/very-long-model-name-that-exceeds-limit")).toBe(
    "very-long-model-name-that…",
  );

  const rich: ModelInfo[] = [
    { provider: "CodeBuddy", id: "glm-5.3", name: "GLM-5.3", description: "x0.69 credits", rate: { rate: 0.69, was: 0.99 } },
    { provider: "CodeBuddy", id: "hy3", name: "Hy3", rate: { rate: 0, free: true } },
  ];
  expect(buildModelSections(rich, [], "credits", false)[0].items.map((m) => m.id)).toEqual(["glm-5.3"]);
  expect(buildModelSections(rich, [], "免费", false)[0].items.map((m) => m.id)).toEqual(["hy3"]);
  expect(buildModelSections(rich, [], "0.99", false)[0].items.map((m) => m.id)).toEqual(["glm-5.3"]);
  expect(formatModelRate({ rate: 0.69, was: 0.99 })).toBe("0.69×");
  expect(formatModelRate({ rate: 0, free: true })).toBe("免费");
  expect(formatModelRate(null)).toBeNull();
});

test("providerMark 识别厂商与 ACP 通道，未知名称用首字母", () => {
  expect(providerMark("OpenAI").logo).toBeTruthy();
  expect(providerMark("anthropic").logo).toBeTruthy();
  expect(providerMark("acp").acp).toBe(true);
  expect(providerMark("acp").logo).toBeTruthy();
  const omp = providerMark("omp").logo;
  expect(omp).toBeTruthy();
  for (const key of ["acp", "agy", "antigravity", "claude-agent", "gemini", "mimo", "cline", "copilot", "qoder", "qoder-cn", "kilo"]) {
    expect(providerMark(key, key).logo).toBeTruthy();
    expect(providerMark(key, key).logo === omp).toBe(false);
  }
  expect(providerMark("claude-code").logo).toBe(providerMark("anthropic").logo);
  expect(providerMark("github-copilot").logo).toBe(providerMark("copilot").logo);
  expect(providerMark("google-gemini-cli").logo).toBe(providerMark("google").logo);
  const codebuddy = providerMark("codebuddy", "codebuddy");
  expect(codebuddy.logo).toBeTruthy();
  expect(codebuddy.logo === providerMark("acp").logo).toBe(false);
  expect(providerMark("CodeBuddy").logo).toBe(codebuddy.logo);
  expect(codebuddy.acp).toBe(true);
  expect(providerMark("cursor-agent").acp).toBe(true);
  expect(providerMark("unknown").letter).toBe("UN");
  expect(providerMark("unknown").logo).toBeUndefined();
  expect(providerMark("unknown").acp).toBe(false);
});

test("中转模型按 ID、显示名和供应商依次识别品牌，避免误认短词", () => {
  expect(providerMark("api.example", "gpt-6.3-astra").logo).toBe(providerMark("openai").logo);
  expect(providerMark("magpie", "remote/relay/auto/gemini-4-neon").logo).toBe(providerMark("google").logo);
  expect(providerMark("xai").logo).toBeTruthy();
  expect(providerMark("magpie", "sub2api/grok-4.7").logo).toBe(providerMark("xai").logo);
  expect(providerMark("magpie", "route-2", "Claude Sonnet").logo).toBe(providerMark("anthropic").logo);
  expect(providerMark("openai", "deepseek-v4", "GPT compatible").logo).toBe(providerMark("deepseek").logo);
  expect(providerMark("magpie", "auto", "中转ds · remote").logo).toBe(providerMark("deepseek").logo);
  expect(providerMark("magpie", "tools/mygptserver").letter).toBe("MA");
});

test("中转模型：收藏、供应商分组和切换后的当前模型不再误用中转站缩写", async () => {
  const app = await open("./testing/RelayModelsPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.press("label:切换模型");
  await app.waitUntil(() => app.texts().includes("已收藏"));
  expect(app.texts()).not.toContain("AP");
  expect(app.texts()).not.toContain("MA");
  await app.press("label:Grok 4.7");
  await app.waitUntil(() => !app.texts().includes("已收藏") && app.texts().includes("Grok 4.7"));
  expect(app.texts()).not.toContain("MA");
});

test("thinkingSliderIndex 把当前级别映射到可见档位", () => {
  expect(thinkingSliderIndex("high", THINKING_LEVELS)).toBe(4);
  expect(thinkingSliderIndex("missing", THINKING_LEVELS)).toBe(3);
  const visible = THINKING_LEVELS.filter((item) => ["off", "low", "high"].includes(item.level));
  expect(thinkingSliderIndex("low", visible)).toBe(1);
  expect(thinkingSliderIndex("max", visible)).toBe(2);
});

test("buildTimelineEntries 在流式思考末尾展示实时思考状态", () => {
  const firstProcess = (entries: ReturnType<typeof buildTimelineEntries>): ProcessGroupSegment => {
    const turn = entries[0] as AssistantTurnEntry;
    return turn.segments[0] as ProcessGroupSegment;
  };

  const livePure = buildTimelineEntries([
    {
      id: "m1",
      kind: "assistant",
      streaming: true,
      blocks: [{ type: "thinking", text: "分析中" }],
    },
  ]);
  expect(firstProcess(livePure).summary).toBe("正在思考");

  const donePure = buildTimelineEntries([
    {
      id: "m1",
      kind: "assistant",
      streaming: false,
      blocks: [{ type: "thinking", text: "分析完成" }],
    },
  ]);
  expect(firstProcess(donePure).summary).toBe("思考过程");

  const liveMixed = buildTimelineEntries([
    {
      id: "m2",
      kind: "assistant",
      streaming: true,
      blocks: [
        { type: "thinking", text: "先查文件" },
        { type: "tool", id: "t1", name: "read", summary: "README.md", done: true },
        { type: "thinking", text: "继续分析" },
      ],
    },
  ]);
  expect(firstProcess(liveMixed).summary).toBe("已思考 · 读取文件 1 · 思考中…");

  const doneMixed = buildTimelineEntries([
    {
      id: "m2",
      kind: "assistant",
      streaming: false,
      blocks: [
        { type: "thinking", text: "先查文件" },
        { type: "tool", id: "t1", name: "read", summary: "README.md", done: true },
        { type: "thinking", text: "继续分析" },
      ],
    },
  ]);
  expect(firstProcess(doneMixed).summary).toBe("已思考 · 读取文件 1");
});

test("buildTimelineEntries 在多步工具空窗期保持末尾过程组为 live，并按视口宽度计算对称右边距", () => {
  const firstProcess = (entries: ReturnType<typeof buildTimelineEntries>): ProcessGroupSegment => {
    const turn = entries[0] as AssistantTurnEntry;
    return turn.segments[0] as ProcessGroupSegment;
  };

  // 工具刚结束、尚未收到下一步 assistant_start 时，单条消息 streaming=false 且 runningTool=null，
  // 但整轮 activeTurn=true 时末尾过程组必须保持 live，不能闪折后再展开。
  const toolGap = buildTimelineEntries(
    [
      {
        id: "m-gap",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "thinking", text: "先读取配置" },
          { type: "tool", id: "t1", name: "read", summary: "config.json", done: true },
        ],
      },
    ],
    { activeTurn: true },
  );
  expect(firstProcess(toolGap).live).toBe(true);
  expect(firstProcess(toolGap).summary).toBe("已思考 · 读取文件 1 · 思考中…");

  // 正文到达后，前面的过程组不再是末尾段，即使整轮仍在 activeTurn 也会收口为非 live。
  const withText = buildTimelineEntries(
    [
      {
        id: "m-gap",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "thinking", text: "先读取配置" },
          { type: "tool", id: "t1", name: "read", summary: "config.json", done: true },
          { type: "text", text: "已经检查完毕。" },
        ],
      },
    ],
    { activeTurn: true },
  );
  expect(firstProcess(withText).live).toBe(false);
  expect(firstProcess(withText).summary).toBe("已思考 · 读取文件 1");

  // 宽屏（>= 832）保持对称 28px 与输入框光学对齐；中屏按 4 点网格向上取整；窄屏留足 56px 避让刻度条。
  expect(computeTimelinePaddingRight(1100, true)).toBe(28);
  expect(computeTimelinePaddingRight(864, true)).toBe(28);
  expect(computeTimelinePaddingRight(832, true)).toBe(28);
  expect(computeTimelinePaddingRight(818, true)).toBe(44);
  expect(computeTimelinePaddingRight(804, true)).toBe(56);
  expect(computeTimelinePaddingRight(640, true)).toBe(56);
  expect(computeTimelinePaddingRight(640, false)).toBe(28);
});

test("三栏窄窗口：工具栏不挤压发送按钮，建议菜单在输入框上方", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:切换模型");
  await app.press("文件");
  await app.waitFor("label:文件 index.html");
  await app.type("id:composer-input", "/");
  await app.waitFor("label:使用命令 normal");
  const card = app.layout("id:composer-card");
  const menu = app.layout("id:composer-suggestions");
  const send = app.layout("label:发送消息");
  const thinking = app.layout("label:切换思考强度");
  const model = app.layout("label:切换模型");
  if (!card || !menu || !send || !thinking || !model) throw new Error("缺少输入区布局");
  expect(menu.y).toBeGreaterThan(0);
  expect(menu.y + menu.height).toBeLessThan(card.y);
  expect(Math.abs(menu.width - card.width)).toBeLessThan(3);
  expect(model.x + model.width).toBeLessThan(thinking.x);
  expect(thinking.x + thinking.width).toBeLessThan(send.x);
  expect(send.x + send.width).toBeLessThan(card.x + card.width);
  expect(model.height).toBe(send.height);
});

test("模型下拉可直接打开模型与供应商设置", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitUntil(() => app.shows("label:切换模型"));
  await app.press("label:切换模型");
  await app.waitUntil(() => app.shows("label:管理模型与供应商"));
  const search = app.layout("label:搜索模型");
  const filter = app.layout("label:仅看收藏模型");
  if (!search || !filter) throw new Error("缺少模型搜索栏");
  expect(search.x + search.width).toBeLessThan(filter.x);
  expect(Math.abs(search.y + search.height / 2 - filter.y - filter.height / 2)).toBeLessThan(1);
  expect(filter.height).toBeGreaterThan(24);
  await app.press("label:管理模型与供应商");
  await app.waitUntil(() => app.shows("label:选择默认模型"));
  expect(app.shows("label:添加模型供应商")).toBe(true);
});

test("输入框模型与思考强度改为普通下拉，支持搜索、收藏与切换", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("重构 PiDeck"));

  // 1. 打开模型下拉，收藏 GPT-5.4，验证置顶「已收藏」分组
  await app.press("label:切换模型");
  await app.waitUntil(() => app.texts().includes("GPT-5.4"));
  await app.press("label:收藏 GPT-5.4");
  await app.waitUntil(() => app.texts().includes("已收藏"));
  expect(app.texts()).toContain("已收藏");

  // 2. 搜索过滤模型，再清空搜索
  await app.type("label:搜索模型", "claude");
  await app.waitUntil(() => !app.texts().includes("GPT-5.4"), { timeout: 2000 });
  expect(app.texts()).toContain("Claude Sonnet 4.6");
  await app.press("label:清空模型搜索");
  await app.waitUntil(() => app.texts().includes("GPT-5.4"));

  // 3. 切换「仅看收藏」筛选，只保留已收藏模型
  await app.press("label:仅看收藏模型");
  await app.waitUntil(() => !app.texts().includes("Claude Sonnet 4.6"), { timeout: 2000 });
  expect(app.texts()).toContain("GPT-5.4");

  // 4. 点选已收藏模型，下拉关闭并生效
  await app.press("label:GPT-5.4");
  await app.waitUntil(() => !app.texts().includes("已收藏"), { timeout: 2000 });
  await app.waitUntil(() => app.texts().includes("GPT-5.4"));

  // 5. 打开思考强度滑块并点选高强度
  await app.press("label:切换思考强度");
  await app.waitUntil(() => app.texts().includes("平衡速度与质量"));
  const checkThumb = (level: string) => {
    // NSH 返回绘制变换前的布局：滑块 x 是档位锚点，绘制时向左平移半个滑块。
    const thumb = app.layout("label:思考强度");
    const label = app.layout("label:" + level);
    if (!thumb || !label) throw new Error("缺少思考滑块或档位：" + level);
    expect(Math.abs(thumb.x - label.x - label.width / 2)).toBeLessThan(1);
  };
  checkThumb("中（medium）");
  await app.press("label:高（high）");
  await app.waitUntil(() => app.texts().includes("更充分的推理"));
  expect(app.texts()).toContain("高 · high");
  checkThumb("高（high）");
  await app.press("label:关闭（off）");
  await app.waitUntil(() => app.texts().includes("不做显式推理"));
  checkThumb("关闭（off）");
});

test("ACP configOptions 辅助函数正确区分 model、thought_level 与额外预设", () => {
  const opts = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select" as const,
      currentValue: "claude-sonnet-4-6",
      options: [{ value: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }],
    },
    {
      id: "thought_level",
      name: "Thinking",
      category: "thought_level",
      type: "select" as const,
      currentValue: "medium",
      options: [{ value: "medium", name: "Medium" }],
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select" as const,
      currentValue: "architect",
      options: [{ value: "architect", name: "Architect" }],
    },
    {
      id: "auto_approve",
      name: "自动放行",
      type: "boolean" as const,
      currentValue: true,
      options: [],
    },
  ];
  expect(findAcpModelOption(opts)?.id).toBe("model");
  expect(findAcpThoughtOption(opts)?.id).toBe("thought_level");
  expect(extraAcpConfigOptions(opts).map((o) => o.id)).toEqual(["mode", "auto_approve"]);
  expect(formatAcpConfigOptionValue(opts[2])).toBe("Architect");
  expect(formatAcpConfigOptionValue(opts[3])).toBe("开启");
  expect(shortAcpOptionLabel("这是一个非常长的模式名字测试截断效果", 8)).toBe("这是一个非常长…");
});

test("ACP 输入框加载原模型、思考强度与额外预设，不混入 pi 模型列表", async () => {
  const app = await open("./testing/AcpComposerPreview.tsx", {
    width: 1120,
    height: 700,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts("id:acp-model-id").includes("claude-sonnet-4-6"), { timeout: 4000 });
  expect(app.texts()).not.toContain("公益gpt · routing group");

  // 1. 打开模型下拉：只展示 ACP 自身模型，不包含 pi 目录模型，且可切换
  await app.press("label:切换模型");
  await app.waitUntil(() => app.texts().includes("Claude Opus 4.6"), { timeout: 3000 });
  expect(app.texts()).not.toContain("公益gpt · routing group");
  await app.press("label:Claude Opus 4.6");
  await app.waitUntil(() => app.texts("id:acp-model-id").includes("claude-opus-4-6"), { timeout: 3000 });
  expect(app.texts()).toContain("0.69×");

  // 2. 打开思考强度下拉：仅展示 ACP 定义的档位（off / medium / max），不含 pi 的 xhigh
  await app.press("label:切换思考强度");
  await app.waitUntil(() => app.shows("label:最大（max）"), { timeout: 3000 });
  expect(app.shows("label:超高（xhigh）")).toBe(false);
  await app.press("label:最大（max）");
  await app.waitUntil(() => app.texts("id:acp-thinking").includes("max"), { timeout: 3000 });
  await app.keyboard.press("escape");

  // 3. 切换输入框直出的首个 ACP 预设下拉（Mode）
  await app.press("label:切换 Mode");
  await app.waitUntil(() => app.shows("label:Mode Architect"), { timeout: 3000 });
  await app.press("label:Mode Architect");
  await app.waitUntil(() => app.texts("id:acp-mode").includes("architect"), { timeout: 3000 });

  // 4. 打开「ACP 预设参数」浮层：可切换其余 select 预设与 boolean 开关
  await app.press("label:ACP 预设参数");
  await app.waitUntil(() => app.shows("label:审批策略 全自动"), { timeout: 3000 });
  await app.press("label:审批策略 全自动");
  await app.waitUntil(() => app.texts("id:acp-perm").includes("bypass"), { timeout: 3000 });
  await app.press("label:多任务");
  await app.waitUntil(() => app.texts("id:acp-multitask").includes("true"));
  expect(app.texts("id:acp-perm")).toContain("bypass");
  expect(app.texts()).toContain("首轮后不可修改");
  expect(app.shows("label:工具调用模式 全部")).toBe(false);
  await app.press("label:自动放行只读工具");
  await app.waitUntil(() => app.texts("id:acp-bool").includes("false"), { timeout: 3000 });
});

test("ACP 模型搜索匹配描述与折扣，并展示倍率与免费标记", async () => {
  const app = await open("./testing/AcpComposerPreview.tsx", {
    width: 1120,
    height: 700,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts("id:acp-model-id").includes("claude-sonnet-4-6"), { timeout: 4000 });
  await app.press("label:切换模型");
  await app.waitUntil(() => app.texts().includes("Claude Opus 4.6"), { timeout: 3000 });
  expect(app.texts()).toContain("x0.69 credits");
  expect(app.texts()).toContain("0.69×");
  expect(app.texts()).toContain("0.99×");
  expect(app.texts()).toContain("免费");

  await app.type("label:搜索模型", "credits");
  await app.waitUntil(() => !app.texts().includes("Claude Haiku 4.5"), { timeout: 2000 });
  expect(app.texts()).toContain("Claude Opus 4.6");

  await app.press("label:清空模型搜索");
  await app.waitUntil(() => app.texts().includes("Claude Haiku 4.5"), { timeout: 2000 });
  await app.type("label:搜索模型", "免费");
  await app.waitUntil(() => !app.texts().includes("Claude Opus 4.6"), { timeout: 2000 });
  expect(app.texts()).toContain("Claude Haiku 4.5");

  await app.press("label:清空模型搜索");
  await app.waitUntil(() => app.texts().includes("Claude Opus 4.6"), { timeout: 2000 });
  await app.type("label:搜索模型", "no-such-model");
  await app.waitUntil(() => app.texts().includes("没有匹配的模型"), { timeout: 2000 });
  expect(app.shows("label:立即加载 ACP 模型与预设")).toBe(false);
});

test("模型下拉打开时聚焦并滚动到当前模型", async () => {
  const app = await open("./testing/ModelFocusPreview.tsx", {
    width: 1120,
    height: 700,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.shows("label:切换模型"), { timeout: 3000 });
  await app.press("label:切换模型");
  await app.waitUntil(() => app.shows("label:Beta 17"), { timeout: 3000 });
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts("id:focus-model-name").includes("Alpha 0"), { timeout: 3000 });
  expect(app.texts()).toContain("Alpha 0");
});

for (const backend of ["pi", "ACP"]) {
  test(`${backend} 长模型列表打开后完整显示当前行`, async () => {
    const app = await open("./testing/ModelFocusPreview.tsx", {
      width: 1040, height: 640, platform: "windows", colorScheme: "light",
    });
    await app.press(`label:长列表 ${backend}`);
    await app.press("label:切换模型");
    await app.waitFor("label:搜索模型");
    expect(app.layout("label:Model 251")?.clipped).toBe(false);
    if (backend === "ACP") {
      await app.keyboard.press("f6");
      expect(app.texts("id:focus-model-name")).toContain("Model 412");
      expect(app.layout("label:Model 412")?.clipped).toBe(false);
    }
  });
}
