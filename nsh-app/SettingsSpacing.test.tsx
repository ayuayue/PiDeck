import { expect, open, test } from "nsh/test";
import { GAP, SPACE } from "./ui/spacing";

// 只容忍 Windows 分数缩放的坐标浮点尾差。
function expectPoints(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThan(0.001);
}

test("设置左右标题对齐，四边留白一致，组内间距小于分区间距", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:新建会话");
  await app.keyboard.press("mod+,");
  await app.waitFor("label:默认使用 pi 后端");
  for (const [width, height] of [[1040, 640], [1440, 900], [1040, 640]]) {
    await app.setViewport(width, height);
    const panel = app.layout("id:settings-dialog-panel")!;
    const navTitle = app.layout("text:设置")!;
    const nav = app.layout("label:设置分类 通用")!;
    const footer = app.layout("text:Esc 关闭设置")!;
    const heading = app.layout("text:默认聊天后端、外部编辑器与全局偏好")!;
    const close = app.layout("label:关闭设置")!;
    const section = app.layout("text:聊天后端")!;
    const hint = app.layout("text:新建会话时默认使用哪个运行时；已有会话仍按各自来源打开")!;
    const pi = app.layout("label:默认使用 pi 后端")!;
    const acp = app.layout("label:默认使用 ACP 后端")!;
    // 电脑操作卡片会按平台插入，取固定相邻的语言与聊天后端两区。
    const language = app.layout("id:language-section")!;
    expectPoints(navTitle.y - panel.y, SPACE.xl);
    expectPoints(heading.y, navTitle.y + navTitle.height + GAP.tight);
    expectPoints(nav.x - panel.x, SPACE.lg);
    expectPoints(footer.x - panel.x, SPACE.xl);
    expectPoints(panel.y + panel.height - footer.y - footer.height, SPACE.xl);
    expectPoints(panel.x + panel.width - close.x - close.width, SPACE.xl);
    expectPoints(heading.x, section.x);
    expectPoints(section.x, pi.x);
    expectPoints(panel.x + panel.width - acp.x - acp.width, SPACE.xl);
    expectPoints(hint.y - section.y - section.height, GAP.tight);
    expectPoints(pi.y - hint.y - hint.height, GAP.group);
    expectPoints(acp.x - pi.x - pi.width, GAP.group);
    expectPoints(section.y - language.y - language.height, GAP.region);
  }
  // 安装路径异步插入会改变滚动范围，等候选列表就绪后再检查末尾。
  await app.waitFor("text:pnpm 全局");
  await app.scroll("label:默认使用 pi 后端", 7000);
  const panel = app.layout("id:settings-dialog-panel")!;
  const lastTheme = app.layout("label:主题：暗色")!;
  expect(lastTheme.clipped).toBe(false);
  // 主题卡下还有会话背景；按整个外观区域的底边检查，分数缩放时边框按整点核对。
  const appearance = app.layout("id:appearance-options")!;
  const background = app.layout("label:选择背景图片")!;
  expect(background.clipped).toBe(false);
  expect(background.y - lastTheme.y - lastTheme.height).toBeGreaterThanOrEqual(GAP.group);
  expect(Math.round(panel.y + panel.height - appearance.y - appearance.height)).toBe(SPACE.xl + 1);
  await app.press("label:设置分类 模型与供应商");
  await app.waitFor("label:从接口拉取模型列表");
  const fetchModels = app.layout("label:从接口拉取模型列表")!;
  expect(fetchModels.clipped).toBe(false);
  expect(panel.y + panel.height - fetchModels.y - fetchModels.height).toBeGreaterThanOrEqual(GAP.related);
});

test("ACP 工具：新增、编辑都可分行输入参数，保存时按空白分隔", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.press("label:打开设置");
  await app.press("label:设置分类 ACP 工具");
  await app.press("label:添加自定义工具 >> nth=0");
  expect(app.shows("text:还没有添加 ACP 工具")).toBe(false);
  await app.type("text:例如：本地 ACP Mock", "Fixture");
  await app.type("text:例如：node 或 npx", "fixture");
  const args = "--mode local\n--profile demo\n--verbose";
  await app.paste("id:custom-acp-args", { text: args });
  expect(app.value("id:custom-acp-args")).toBe(args);
  expect(app.layout("id:custom-acp-args")!.height).toBeGreaterThanOrEqual(60);
  expect(app.layout("label:添加")!.clipped).toBe(false);
  await app.press("label:添加");
  await app.waitFor("label:编辑");
  await app.press("label:编辑");
  expect(app.value("id:edit-acp-args")).toBe("--mode local --profile demo --verbose");
  expect(app.layout("id:edit-acp-args")!.height).toBeGreaterThanOrEqual(60);
  await app.clear("id:edit-acp-args");
  await app.paste("id:edit-acp-args", { text: "--profile dev\n--verbose" });
  expect(app.value("id:edit-acp-args")).toBe("--profile dev\n--verbose");
  await app.press("label:保存");
  await app.waitFor("label:编辑");
  await app.press("label:编辑");
  expect(app.value("id:edit-acp-args")).toBe("--profile dev --verbose");
});
