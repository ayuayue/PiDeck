import { expect, open, test } from "nsh/test";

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
  await app.press("label:保存供应商配置");
  await app.waitUntil(() => app.texts().includes("已保存"), { timeout: 4000 });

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

test("拉取远端模型：capabilities.network 放行 GET /models 并支持勾选导入", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    colorScheme: "light",
    network: {
      "GET https://api.deepseek.com/v1/models": {
        status: 200,
        body: {
          object: "list",
          data: [
            { id: "deepseek-v4", owned_by: "deepseek" },
            { id: "deepseek-r2-preview", owned_by: "deepseek" },
          ],
        },
      },
    },
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"));
  await app.press("设置分类 模型与供应商");
  await app.waitUntil(() => app.shows("label:从接口拉取模型列表"));

  await app.press("label:从接口拉取模型列表");
  await app.waitUntil(() => app.shows("label:选择远端模型 deepseek-r2-preview"), { timeout: 4000 });
  expect(app.texts().some((t) => t.includes("capabilities.network") || t.includes("not granted"))).toBe(false);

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
  // 外层 Dialog 为 1220×820 含 1px 边框，内层内容区为 1218×818
  expect(wideDialog!.width).toBe(1218);
  expect(wideDialog!.height).toBe(818);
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
  // 1040×640 下外层自适应为 960×576（含 1px 边框），内层内容区为 958×574
  expect(compactDialog!.width).toBe(958);
  expect(compactDialog!.height).toBe(574);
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
