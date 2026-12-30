import { expect, open, test } from "nsh/test";
import { GAP, SPACE } from "./ui/spacing";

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
    const next = app.layout("text:pi 运行时与路径")!;
    expect(navTitle.y - panel.y).toBe(SPACE.xl);
    expect(heading.y).toBe(navTitle.y + navTitle.height + GAP.tight);
    expect(nav.x - panel.x).toBe(SPACE.lg);
    expect(footer.x - panel.x).toBe(SPACE.xl);
    expect(panel.y + panel.height - footer.y - footer.height).toBe(SPACE.xl);
    expect(panel.x + panel.width - close.x - close.width).toBe(SPACE.xl);
    expect(heading.x).toBe(section.x);
    expect(section.x).toBe(pi.x);
    expect(panel.x + panel.width - acp.x - acp.width).toBe(SPACE.xl);
    expect(hint.y - section.y - section.height).toBe(GAP.tight);
    expect(pi.y - hint.y - hint.height).toBe(GAP.group);
    expect(acp.x - pi.x - pi.width).toBe(GAP.group);
    expect(next.y - pi.y - pi.height).toBe(GAP.region);
  }
  // 安装路径异步插入会改变滚动范围，等候选列表就绪后再检查末尾。
  await app.waitFor("text:pnpm 全局");
  await app.scroll("label:默认使用 pi 后端", 7000);
  const panel = app.layout("id:settings-dialog-panel")!;
  const lastTheme = app.layout("label:主题：暗色")!;
  expect(lastTheme.clipped).toBe(false);
  // 最后一张主题卡与底边之间还有行内边距和 1 点边框。
  expect(panel.y + panel.height - lastTheme.y - lastTheme.height).toBe(SPACE.xl + SPACE.md + 1);
  await app.press("label:设置分类 模型与供应商");
  await app.waitFor("label:从接口拉取模型列表");
  const fetchModels = app.layout("label:从接口拉取模型列表")!;
  expect(fetchModels.clipped).toBe(false);
  expect(panel.y + panel.height - fetchModels.y - fetchModels.height).toBeGreaterThanOrEqual(GAP.related);
});
