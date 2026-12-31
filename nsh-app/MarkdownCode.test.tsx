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

const large = Array.from({ length: 1200 }, (_, i) => `const value${i} = ${i};`).join("\n");

for (const kind of ["长代码", "长日志"]) {
  test(`${kind}先排版首尾，复制保留中段，按需展开全文`, async () => {
    const app = await preview();
    await app.press(`label:${kind}`);
    if (kind === "长日志") {
      await app.press("label:执行过程 运行命令 1");
      await app.press("label:运行命令 构建日志");
      expect(app.texts().some((s) => s.includes("value12 ="))).toBe(false);
      await app.press("label:展开工具结果");
    }
    const has = (i: number) => app.texts().some((s) => s.includes(`const value${i} = ${i};`));
    expect(has(0) && has(1199)).toBe(true);
    expect(has(600)).toBe(false);
    expect(app.layout("id:timeline-column")!.height).toBeLessThan(5000);
    await app.press(kind === "长代码" ? "label:复制代码" : "label:复制工具结果");
    expect(app.clipboard()).toBe(large);
    await app.press("label:展开中间内容");
    await app.waitUntil(() => has(600));
    expect(app.texts().includes(large)).toBe(true);
    if (kind === "长日志") {
      await app.press("label:收起工具结果");
      await app.press("label:展开工具结果");
      expect(has(600)).toBe(false);
    }
  });
}

test("超长单行工具结果不因为没有换行而整段排版", async () => {
  const app = await preview();
  await app.press("label:单行");
  await app.press("label:执行过程 运行命令 1");
  await app.press("label:运行命令 构建日志");
  expect(Math.max(...app.texts().map((s) => s.length))).toBeLessThan(3000);
  await app.press("label:展开工具结果");
  expect(app.texts().some((s) => s.endsWith("末尾"))).toBe(true);
  expect(app.shows("label:展开中间内容")).toBe(true);
  await app.press("label:复制工具结果");
  expect(app.clipboard()).toBe("开头" + "界".repeat(40000) + "末尾");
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
