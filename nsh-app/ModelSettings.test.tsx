import { expect, open, test } from "nsh/test";
import { completeModel, mergeFetchedModels, parseModelsEndpointResponse } from "./ui/modelPresets";
import { clampLevel, editLevel, supportedLevels } from "./ui/modelThinking";
import { serializeModel } from "./ui/ModelCapabilityEditor";

const flash = { id: "deepseek-v4.1-flash-1214", type: "chat", api: "", name: "", input: [] };
const rates = { input: 0.25, output: 1.1, cacheRead: 0.02, cacheWrite: 0 };

test("按模型补全四档思考，显式映射、禁用推理与手动价格优先", () => {
  const result = completeModel(flash, "relay", []);
  expect(result.input).toEqual(["text", "image"]);
  expect(result.thinkingLevelMap?.off).toBe("none");
  expect(supportedLevels(result)).toEqual(["off", "low", "high", "max"]);
  expect(clampLevel("medium", supportedLevels(result))).toBe("high");
  expect(clampLevel("xhigh", supportedLevels(result))).toBe("max");
  expect(supportedLevels({ reasoning: true })).toEqual(["off", "minimal", "low", "medium", "high"]);
  expect(supportedLevels({ ...result, reasoning: false })).toEqual(["off"]);
  const changed = editLevel({ ...result, defaultThinkingLevel: "max" }, "max", null);
  expect(changed.defaultThinkingLevel).toBe(null);
  expect(supportedLevels(changed)).toEqual(["off", "low", "high"]);
  const [manual] = mergeFetchedModels([{ ...flash, reasoning: false, input: ["text"], cost: rates,
    contextWindow: 32000, thinkingLevelMap: { high: "custom" } }], [result]);
  expect(manual.reasoning).toBe(false);
  expect(manual.input).toEqual(["text"]);
  expect(manual.cost).toEqual(rates);
  expect(manual.thinkingLevelMap).toEqual({ high: "custom" });
  expect(manual.contextWindow).toBe(32000);
});

test("自动补全不跨供应商套价、不混用日期版容量；同 ID 可用确定值，远端显式值优先", () => {
  const reference = { ...flash, provider: "source", reasoning: true, cost: rates, contextWindow: 1000000, maxTokens: 384000 };
  const series = completeModel(flash, "relay", [{ ...reference, id: "deepseek-v4.1-flash-1017" }]);
  expect(series.contextWindow).toBe(null);
  expect(series.maxTokens).toBe(null);
  expect(series.cost).toBe(null);
  const exact = completeModel(flash, "relay", [reference]);
  expect(exact.contextWindow).toBe(1000000);
  expect(exact.maxTokens).toBe(384000);
  expect(exact.cost).toBe(null);
  expect(completeModel(flash, "source", [reference]).cost).toEqual(rates);
  expect(completeModel(flash, "relay", [reference, { ...reference, provider: "other", maxTokens: 32768 }]).maxTokens).toBe(null);
  const cost = { ...rates, tiers: [{ ...rates, inputTokensAbove: 200000, input: 0.5 }] };
  const [remote] = parseModelsEndpointResponse({ data: [{ id: flash.id, context_length: 512000, max_output_tokens: 50000,
    input: ["text"], thinking_level_map: { medium: null, max: "deep" }, cost }] }, "openai-completions", "source", [reference]);
  expect(remote.contextWindow).toBe(512000);
  expect(remote.maxTokens).toBe(50000);
  expect(remote.input).toEqual(["text"]);
  expect(remote.thinkingLevelMap).toEqual({ medium: null, max: "deep" });
  expect(remote.cost).toEqual(cost);
  const saved = serializeModel({ ...remote, optionText: { inputLimits: '{"maxRequestBytes":8000}', compat: "" } });
  expect(saved.inputLimits).toEqual({ maxRequestBytes: 8000 });
  expect(saved.compat).toBe(null);
  expect(saved.cost).toEqual(cost);
});

test("拉取模型识别网关的推理参数、输入模态及输出上限，显式禁用优先于名称猜测", () => {
  const [model] = parseModelsEndpointResponse({ data: [{ id: "relay/custom-model",
    architecture: { input_modalities: ["text", "image", "audio"] }, supported_parameters: ["reasoning_effort"],
    context_length: 128000, top_provider: { max_completion_tokens: 8192 } }] }, "openai-completions", "tokendance");
  expect(model.reasoning).toBe(true);
  expect(model.input).toEqual(["text", "image"]);
  expect(model.maxTokens).toBe(8192);
  const [disabled] = parseModelsEndpointResponse([{ id: flash.id, supports_reasoning: false,
    supported_parameters: ["reasoning"], input_modalities: ["text"], thinking_level_map: { high: "high" } }]);
  expect(disabled.reasoning).toBe(false);
  expect(disabled.thinkingLevelMap).toBe(undefined);
  expect(disabled.input).toEqual(["text"]);
});

test("中转站推荐：猫猫API 排在首位，按分类和搜索过滤，配置不带入其他密钥", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("Alpha");
  await app.keyboard.press("mod+,");
  await app.waitFor("label:关闭设置");
  await app.press("label:设置分类 模型与供应商");
  await app.waitFor("label:添加模型供应商");
  await app.press("label:添加模型供应商");
  const cat = "label:预设 猫猫API";
  await app.waitFor(cat);
  expect(app.layout(cat)!.y).toBeLessThan(app.layout("label:预设 TokenDance")!.y);
  expect(app.layout("label:访问 猫猫API 官网")!.clipped).toBe(false);
  await app.press("label:预设分类 官方厂商");
  expect(app.shows(cat)).toBe(false);
  await app.press("label:预设分类 聚合与中转");
  await app.waitFor(cat);
  await app.type("label:搜索供应商预设", "caoayu.eu.org");
  expect(app.shows("label:预设 TokenDance")).toBe(false);
  await app.press(cat);
  await app.waitFor("label:接口地址输入");
  expect(app.value("label:接口地址输入")).toBe("https://api.caoayu.eu.org/v1");
  expect(app.value("label:API 密钥输入")).toBe("");
  expect(app.shows("label:供应商 猫猫API")).toBe(false);
  await app.press("label:返回供应商选择");
  await app.waitFor(cat);
  expect(app.value("label:搜索供应商预设")).toBe("caoayu.eu.org");
  expect(app.shows("label:预设 TokenDance")).toBe(false);
  await app.press("label:返回供应商详情");
  await app.waitFor("label:接口地址输入");
  expect(app.value("label:接口地址输入")).toBe("https://api.deepseek.com/v1");
  expect(app.shows("label:供应商 猫猫API")).toBe(false);
});

test("pi Auth：筛选、取消设备授权、手动 OAuth 和 API Key 登录后刷新供应商", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("Alpha");
  await app.keyboard.press("mod+,");
  await app.waitFor("label:关闭设置");
  await app.press("label:设置分类 模型与供应商");
  await app.waitFor("label:pi Auth · OAuth");
  await app.press("label:pi Auth · OAuth");
  await app.waitFor("label:API Key cerebras");
  await app.type("label:搜索 pi 供应商", "oauth");
  expect(app.shows("label:API Key cerebras")).toBe(false);
  await app.press("label:OAuth github-copilot");
  await app.waitFor("TEST-ONLY");
  await app.press("label:取消登录");
  await app.waitFor("label:OAuth openai-codex");
  expect(app.shows("label:供应商 github-copilot")).toBe(false);
  await app.press("label:OAuth openai-codex");
  await app.waitFor("label:打开授权页面");
  await app.type("label:登录信息", "test-code");
  await app.press("label:继续");
  await app.waitFor("label:供应商 openai-codex");
  expect(app.value("label:API 密钥输入")).toBe("");
  await app.press("label:pi Auth · OAuth");
  await app.waitFor("label:API Key cerebras");
  await app.press("label:API Key cerebras");
  await app.waitFor("label:登录信息");
  await app.type("label:登录信息", "fixture");
  await app.press("label:继续");
  await app.waitFor("label:供应商 cerebras");
});

test("模型设置：默认偏好切换、预设添加供应商、模型能力编辑与连通性测试", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  // 打开设置 → 切换到「模型与供应商」
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"));
  await app.press("设置分类 模型与供应商");
  await app.waitUntil(() => app.shows("label:选择默认模型"));
  expect(app.texts()).toContain("DeepSeek");
  expect(app.texts()).toContain("DeepSeek V4");
  expect(app.texts()).toContain("已保存");

  // 顶部默认模型切换 + 默认思考强度切换
  await app.press("label:选择默认模型");
  await app.waitUntil(() => app.shows("label:搜索默认模型"));
  await app.press("label:设默认模型 anthropic/claude-sonnet-4-6");
  await app.waitUntil(() => !app.shows("label:搜索默认模型"));
  expect(app.texts().some((t) => t.includes("claude-sonnet-4-6"))).toBe(true);

  await app.press("label:选择默认思考强度");
  await app.waitUntil(() => app.shows("label:默认思考强度 高"));
  await app.press("label:默认思考强度 高");
  await app.waitUntil(() => !app.shows("label:默认思考强度 高"));

  // 连通性测试探针
  await app.press("label:测试模型 deepseek-v4");
  await app.waitUntil(() => app.texts().some((t) => t.includes("142ms")), { timeout: 4000 });

  // 展开模型高级参数编辑 + 一键切换视觉能力 → 保存按钮激活
  await app.press("label:切换视觉能力 deepseek-v4");
  await app.waitUntil(() => app.texts().includes("保存"));
  await app.press("label:编辑模型 deepseek-v4");
  await app.waitUntil(() => app.shows("label:模型显示名称"));
  await app.press("label:思考档位 max");
  await app.press("label:模型默认 max");
  await app.press("label:添加阶梯");
  await app.waitUntil(() => app.shows("label:阶梯 1 阈值"));
  await app.type("label:阶梯 1 阈值", "200000");
  await app.press("label:高级参数 · JSON");
  for (const label of ["缓存有效期", "请求与图片限制", "采样参数", "分档采样", "协议兼容性"]) {
    expect(app.layout(`label:${label}`)!.height).toBeGreaterThanOrEqual(80);
  }
  const cacheDraft = '{\n    "short":300\n}';
  await app.paste("label:缓存有效期", { text: cacheDraft });
  expect(app.value("label:缓存有效期")).toBe(cacheDraft);
  await app.press("label:保存供应商配置");
  await app.waitUntil(() => app.texts().includes("已保存"), { timeout: 4000 });

  expect(app.shows("label:模型默认 max")).toBe(true);
  expect(app.shows("label:阶梯 1 阈值")).toBe(true);
  await app.press("label:编辑模型 deepseek-v4");
  await app.waitUntil(() => !app.shows("label:模型显示名称"));

  await app.press("label:编辑模型 deepseek-v4");
  await app.press("label:高级参数 · JSON");
  expect(app.value("label:缓存有效期")).toBe('{\n  "short": 300\n}');
  await app.press("label:编辑模型 deepseek-v4");

  // 手动添加模型并设为默认
  await app.press("label:手动添加模型");
  await app.waitUntil(() => app.shows("label:新模型 ID"));
  await app.type("label:新模型 ID", "deepseek-coder-v3");
  await app.type("label:新模型显示名称", "DeepSeek Coder V3");
  await app.press("添加");
  await app.waitUntil(() => app.texts().includes("DeepSeek Coder V3"));
  await app.press("label:保存供应商配置");
  await app.waitUntil(() => app.texts().includes("已保存"), { timeout: 4000 });
  await app.press("label:设为默认模型 deepseek-coder-v3");
  await app.waitUntil(() => app.texts().some((t) => t.includes("deepseek-coder-v3")), { timeout: 4000 });

  // 打开预设画廊 → 分类筛选 → 添加 Ollama 本地供应商并保存 → 两步确认删除
  await app.press("label:添加模型供应商");
  await app.waitUntil(() => app.texts().includes("选择模型供应商"));
  await app.press("label:预设分类 本地引擎");
  await app.waitUntil(() => app.shows("label:预设 Ollama"));
  await app.press("label:预设 Ollama");
  await app.waitUntil(() => app.shows("label:接口地址输入"));
  await app.press("label:保存供应商配置");
  await app.waitUntil(() => app.shows("label:供应商 Ollama"), { timeout: 4000 });

  // 两步确认删除刚添加的 Ollama
  await app.press("label:删除供应商");
  await app.waitUntil(() => app.texts().includes("确认删除"));
  await app.press("确认删除");
  await app.waitUntil(() => !app.shows("label:供应商 Ollama"), { timeout: 4000 });
});

test("新增日期版只补全能力，选择同系列容量不覆盖手填的输出上限", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.waitUntil(() => app.shows("label:新建会话"));
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"));
  await app.press("设置分类 模型与供应商");
  await app.waitUntil(() => app.shows("label:手动添加模型"));
  await app.press("label:手动添加模型");
  await app.type("label:新模型 ID", flash.id);
  await app.press("添加");
  await app.waitUntil(() => app.shows("label:编辑模型 " + flash.id));
  await app.press("label:编辑模型 " + flash.id);
  await app.waitUntil(() => app.shows("label:模型默认 max"));
  expect(app.shows("label:模型默认 medium")).toBe(false);
  await app.type("label:最大输出", "64000");
  await app.press("label:参考同系列容量");
  await app.press("label:参考同系列容量 radius/deepseek-v4.1-flash");
  await app.waitUntil(() => app.texts().some((text) => text.includes("1M 上下文 · 64K 输出")));
  expect(app.shows("label:参考同系列容量")).toBe(false);
});

test("命令面板可直接跳转到模型与供应商设置", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "dark",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  await app.keyboard.press("mod+k");
  await app.waitUntil(() => app.texts().includes("切换到活动"));
  await app.type("text:搜索会话、项目或命令…", "供应商");
  await app.waitUntil(() => app.texts().includes("管理模型与供应商"));
  await app.press("管理模型与供应商");
  await app.waitUntil(() => app.shows("label:选择默认模型"));
  expect(app.texts()).toContain("模型与供应商");
});

async function openProviderModels() {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"));
  await app.press("设置分类 模型与供应商");
  await app.waitUntil(() => app.shows("label:从接口拉取模型列表"));
  return app;
}

test("批量删除模型：按筛选全选、取消、逐行勾选，确认后只移除已选项", async () => {
  const app = await openProviderModels();
  await app.press("label:批量删除");
  await app.press("label:选择模型 deepseek-reasoner");
  await app.type("label:筛选当前供应商模型", "V4");
  await app.waitUntil(() => app.shows("label:全选匹配项"));
  await app.press("label:全选匹配项");
  await app.waitUntil(() => app.shows("label:删除所选 (3)"));
  await app.press("label:取消全选");
  await app.waitUntil(() => app.shows("label:删除所选 (1)"));
  await app.press("label:选择模型 codebuddy/deepseek-v4.1-flash-experimental-long-model-id");
  await app.press("label:删除所选 (2)");
  await app.waitUntil(() => app.shows("删除选中的 2 个模型？保存后生效。"));
  await app.press("label:取消移除模型");
  await app.press("label:删除所选 (2)");
  await app.press("label:确认删除");
  await app.waitUntil(() => app.shows("label:还原未保存修改"));
  expect(app.shows("label:删除模型 deepseek-v4")).toBe(true);
  expect(app.shows("label:删除模型 deepseek-reasoner")).toBe(false);
  expect(app.shows("label:删除模型 codebuddy/deepseek-v4.1-flash-experimental-long-model-id")).toBe(false);
  await app.press("label:还原未保存修改");
  await app.waitUntil(() => app.shows("label:删除模型 deepseek-reasoner"));
});

test("清空模型：包含筛选隐藏项，可取消，保存后只清空当前供应商", async () => {
  const app = await openProviderModels();
  await app.type("label:筛选当前供应商模型", "reasoner");
  await app.press("label:清空模型");
  await app.waitUntil(() => app.shows("清空当前列表的全部 3 个模型？保存后生效。"));
  await app.press("label:取消移除模型");
  expect(app.shows("label:还原未保存修改")).toBe(false);
  await app.press("label:清空模型");
  await app.press("label:确认清空");
  await app.waitUntil(() => app.shows("还没有配置模型"));
  expect(app.shows("label:清空模型")).toBe(false);
  await app.press("label:保存供应商配置");
  await app.waitUntil(() => app.texts().includes("已保存"));
  await app.press("label:供应商 Anthropic");
  await app.waitUntil(() => app.shows("label:删除模型 claude-sonnet-4-6"));
  await app.press("label:批量删除");
  await app.press("label:全选");
  await app.press("label:供应商 OpenAI");
  await app.waitUntil(() => app.texts().includes("GPT-5.4 Mini"));
  expect(app.shows("label:清空模型")).toBe(false);
  await app.press("label:供应商 Anthropic");
  await app.waitUntil(() => app.shows("label:批量删除"));
  await app.press("label:供应商 DeepSeek");
  await app.waitUntil(() => app.shows("还没有配置模型"));
});

test("拉取远端模型：传递供应商和 /models 地址给桌面路由，只导入勾选的新模型", async () => {
  const app = await openProviderModels();

  await app.press("label:从接口拉取模型列表");
  await app.waitUntil(() => app.shows("label:选择远端模型 deepseek-r2-preview"), { timeout: 4000 });
  expect(app.texts()).toContain("https://api.deepseek.com/v1/models");
  expect(app.shows("label:选择远端模型 deepseek-v4")).toBe(true);

  await app.press("导入所选 (1)");
  await app.waitUntil(() => app.shows("label:删除模型 deepseek-r2-preview"), { timeout: 4000 });
  expect(app.texts()).toContain("deepseek-r2-preview");
});

test("设置弹窗尺寸随窗口自适应且长模型 ID 不与能力胶囊重叠", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"));
  await app.press("设置分类 模型与供应商");
  await app.waitUntil(() => app.shows("label:切换推理能力 codebuddy/deepseek-v4.1-flash-experimental-long-model-id"));

  const wideDialog = app.layout("id:settings-dialog-panel");
  expect(wideDialog).not.toBeNull();
  // 原生窗口的每条 1pt 边框独立吸附到设备像素；125% 时边框为 1px（0.8pt）。
  const scale = app.window("main").state()?.scaleFactor ?? 1;
  const expectInner = (actual: number, outer: number) => {
    expect(Math.round(actual * scale)).toBe(Math.round(outer * scale) - 2 * Math.round(scale));
  };
  expectInner(wideDialog!.width, 1220);
  expectInner(wideDialog!.height, 820);
  expect(wideDialog!.x).toBeGreaterThanOrEqual(0);
  expect(wideDialog!.y).toBeGreaterThanOrEqual(0);

  const wideId = app.layout("text:codebuddy/deepseek-v4.1-flash-experimental-long-model-id");
  const wideCap = app.layout("text:1M 上下文 · 128K 输出");
  const widePill = app.layout("label:切换推理能力 codebuddy/deepseek-v4.1-flash-experimental-long-model-id");
  expect(wideId).not.toBeNull();
  expect(wideCap).not.toBeNull();
  expect(widePill).not.toBeNull();
  expect(wideId!.x + wideId!.width).toBeLessThanOrEqual(widePill!.x);
  expect(wideCap!.x + wideCap!.width).toBeLessThanOrEqual(widePill!.x);

  await app.setViewport(1040, 640);
  await app.waitUntil(() => {
    const box = app.layout("id:settings-dialog-panel");
    return box !== null && box.width <= 1040 && box.height <= 640;
  });

  const compactDialog = app.layout("id:settings-dialog-panel");
  expect(compactDialog).not.toBeNull();
  expectInner(compactDialog!.width, 960);
  expectInner(compactDialog!.height, 576);
  expect(compactDialog!.x).toBeGreaterThanOrEqual(0);
  expect(compactDialog!.y).toBeGreaterThanOrEqual(0);

  const compactId = app.layout("text:codebuddy/deepseek-v4.1-flash-experimental-long-model-id");
  const compactCap = app.layout("text:1M 上下文 · 128K 输出");
  const compactPill = app.layout("label:切换推理能力 codebuddy/deepseek-v4.1-flash-experimental-long-model-id");
  expect(compactId).not.toBeNull();
  expect(compactCap).not.toBeNull();
  expect(compactPill).not.toBeNull();
  expect(compactId!.x + compactId!.width).toBeLessThanOrEqual(compactPill!.x);
  expect(compactCap!.x + compactCap!.width).toBeLessThanOrEqual(compactPill!.x);
});
