import { expect, open, test } from "nsh/test";
import { BRIGHT_WHITE, DARK, LIGHT, PARCHMENT } from "./ui/theme";

const preview = () => open("./testing/MarkdownCodePreview.tsx", { width: 900, height: 700, platform: "windows" });

test("原生语法高亮的背景与明暗主题匹配", () => {
  for (const p of [BRIGHT_WHITE, LIGHT, PARCHMENT]) {
    expect(p.codeSurface).toBe(p.rail);
    expect(p.codeInk).toBe(p.charcoal);
    expect(p.codeSurface).not.toBe(DARK.codeSurface);
  }
});

test("长代码按可用宽度换行，复制保留原文且只更新当前代码块", async () => {
  const app = await preview();
  await app.waitFor("请求示例");
  const code = app.texts().find((text) => text.startsWith("curl -i"))!;
  expect(code.split("\n").length).toBe(6);
  expect(code).toContain("结束");
  const wide = app.layout("响应示例")!;
  await app.setViewport(480, 700);
  await app.wait(250);
  expect(app.layout("响应示例")!.y).toBeGreaterThan(wide.y);
  await app.press("label:复制代码 >> nth=0");
  await app.waitFor("label:已复制代码");
  expect(app.clipboard()).toBe(code);
  expect(app.shows("已复制")).toBe(true);
  await app.press("label:复制代码");
  expect(app.clipboard()).toBe('{"ok": true}');
  await app.wait(2200);
  expect(app.shows("label:已复制代码")).toBe(false);
});

test("流式代码完成后复制最新内容", async () => {
  const app = await preview();
  await app.press("label:流式");
  await app.waitFor("curl");
  await app.press("label:完成");
  await app.waitFor("响应示例");
  await app.press("label:复制代码 >> nth=0");
  await app.waitFor("label:已复制代码");
  expect(app.clipboard()).toContain("结束");
});
