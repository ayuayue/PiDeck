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
