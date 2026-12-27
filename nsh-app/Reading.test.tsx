import { expect, open, test } from "nsh/test";
import { computeRulerTickVisual, RULER_TICK_ACTIVE_SCALE, RULER_TICK_BASE_SCALE } from "./ui/timelineModel";

function visible(app: Awaited<ReturnType<typeof preview>>, n: number) {
  const row = app.layout(`消息 ${n}`);
  const viewport = app.layout("id:reader")!;
  return !!row && row.y >= viewport.y && row.y + row.height <= viewport.y + viewport.height;
}

const preview = () => open("./testing/ReadingPreview.tsx", { width: 640, height: 380, platform: "windows" });

test("上翻后打开历史会话，消息加载、换行和视口变矮后仍对齐底部", async () => {
  const app = await preview();
  await app.waitUntil(() => visible(app, 18));
  await app.wheel("id:reader", { y: -325 });
  await app.waitUntil(() => app.shows("回到最新"));
  await app.press("label:history");
  await app.waitUntil(() => visible(app, 36) && !app.shows("回到最新"));
  const bottomGap = () => {
    const viewport = app.layout("id:reader")!;
    const last = app.layout("消息 36")!;
    return viewport.y + viewport.height - last.y - last.height;
  };
  const gap = bottomGap();
  await app.setViewport(460, 380);
  await app.waitUntil(() => visible(app, 36) && Math.abs(bottomGap() - gap) < 1);
  await app.setViewport(460, 260);
  await app.waitUntil(() => visible(app, 36) && Math.abs(bottomGap() - gap) < 1);
  await app.wheel("id:reader", { y: -325 });
  await app.waitUntil(() => app.shows("回到最新"));
  await app.setViewport(460, 220);
  await app.wait(60);
  expect(visible(app, 36)).toBe(false);
  await app.press("label:history");
  await app.waitUntil(() => visible(app, 36) && !app.shows("回到最新"));
});

test("上翻后追加消息不打断阅读，回到最新后继续跟随", async () => {
  const app = await preview();
  await app.waitUntil(() => visible(app, 18));
  await app.wheel("id:reader", { y: -325 });
  await app.waitUntil(() => app.shows("回到最新"));
  const anchor = "消息 14";
  expect(visible(app, 14)).toBe(true);
  const before = app.layout(anchor)!.y;
  await app.press("label:append");
  await app.wait(60);
  expect(app.layout(anchor)?.y).toBe(before);
  expect(visible(app, 22)).toBe(false);
  await app.press("label:回到最新消息");
  await app.waitUntil(() => visible(app, 22) && !app.shows("回到最新"));
  await app.press("label:append");
  await app.waitUntil(() => visible(app, 26));
});

test("搜索定位到视口外的消息，关闭搜索后保留阅读位置", async () => {
  const app = await preview();
  await app.waitUntil(() => visible(app, 18));
  expect(visible(app, 4)).toBe(false);
  await app.press("label:find");
  await app.waitUntil(() => visible(app, 4));
  await app.press("label:close");
  await app.press("label:append");
  await app.wait(60);
  expect(visible(app, 4)).toBe(true);
  expect(app.shows("回到最新")).toBe(true);
});

test("思考过程手动折叠后不被增量重开，手动展开后保留至结束", async () => {
  const app = await preview();
  await app.press("label:think");
  await app.waitUntil(() => app.shows("思路一"));
  await app.press("label:思考过程");
  await app.press("label:delta");
  expect(app.shows("思路二")).toBe(false);
  await app.press("label:思考过程");
  await app.waitUntil(() => app.shows("思路二"));
  await app.press("label:done");
  await app.waitUntil(() => app.shows("结果"));
  expect(app.shows("思路三")).toBe(true);
});

test("最后一轮失败后可重新编辑，不覆盖草稿、不触发发送", async () => {
  const app = await preview();
  await app.press("label:fail");
  await app.press("label:重新编辑");
  expect(app.texts("id:draft")).toContain("消息 2");
  expect(app.shows("部分回复")).toBe(true);
  expect(app.shows("label:重新编辑")).toBe(false);
});

test("失败提示仅在可编辑且空闲时提供重新编辑，后续消息使其失效", async () => {
  const app = await preview();
  await app.press("label:notice");
  for (const action of ["lock", "busy"]) {
    await app.press(`label:${action}`);
    expect(app.shows("label:重新编辑")).toBe(false);
    await app.press(`label:${action}`);
    expect(app.shows("label:重新编辑")).toBe(true);
  }
  await app.press("label:append");
  expect(app.shows("label:重新编辑")).toBe(false);
  await app.press("label:draft");
  await app.press("label:fail");
  expect(app.shows("label:重新编辑")).toBe(false);
  expect(app.texts("id:draft")).toContain("未发送的草稿");
});

test("历史图片点开后读取，可预览并重新编辑带图消息", async () => {
  const app = await preview();
  await app.press("label:historyImages");
  expect(app.shows("label:查看历史图片 1 张")).toBe(true);
  expect(app.shows("label:查看图片 1")).toBe(false);
  await app.press("label:查看历史图片 1 张");
  await app.waitFor("label:查看图片 1");
  await app.press("label:查看图片 1");
  await app.waitFor("label:关闭图片预览");
  await app.press("label:关闭图片预览");
  await app.press("label:重新编辑");
  await app.waitUntil(() => app.texts("id:draft").join("") === "看图");
  expect(app.texts("id:images")).toContain("1");
});

test("代码块只复制代码，不包含正文或 Markdown 围栏", async () => {
  const app = await preview();
  await app.press("label:done");
  await app.hover("const n = 42;");
  await app.press("label:复制代码");
  expect(app.clipboard()?.trim()).toBe("const n = 42;");
});

test("多步思考与工具调用合并为一个可折叠过程组，展开后可查看明细", async () => {
  const app = await preview();
  await app.press("label:process");
  await app.waitUntil(() => app.shows("配置已修改完成。"));
  // 完成后过程组默认收起，合并摘要可见但步骤正文默认隐藏
  expect(app.shows("已思考 · 读取文件 1 · 编辑文件 1")).toBe(true);
  expect(app.shows("第一步先读配置。")).toBe(false);
  expect(app.shows("第二步修改字段。")).toBe(false);
  await app.press("label:执行过程 已思考 · 读取文件 1 · 编辑文件 1");
  await app.waitUntil(() => app.shows("第一步先读配置。") && app.shows("第二步修改字段。"));
});

test("顶部只点一次，新旧轮次同时可见，刻度总数保持不变", async () => {
  const app = await preview();
  await app.press("label:paged");
  await app.waitUntil(() => visible(app, 98));
  await app.wheel("id:reader", { y: -3000 });
  await app.waitUntil(() => visible(app, 81));
  await app.press("label:加载更早消息");
  await app.waitUntil(() => visible(app, 80) && visible(app, 81));
  expect(app.shows("80/98") || app.shows("81/98")).toBe(true);
});

test("首屏刻度包含未加载的历史，点第一轮一次即可定位并返回最新", async () => {
  const app = await preview();
  await app.press("label:paged");
  await app.waitUntil(() => visible(app, 98));
  expect(app.shows("98/98")).toBe(true);
  expect(app.texts()).not.toContain("消息 1");
  await app.press("label:跳到第 1 轮：消息 1");
  await app.waitUntil(() => visible(app, 1));
  expect(app.shows("1/98")).toBe(true);
  await app.press("label:会话刻度目录");
  await app.waitUntil(() => app.shows("会话刻度 · 98 轮"));
  await app.press("label:关闭会话目录");
  await app.press("label:回到最新消息");
  await app.waitUntil(() => visible(app, 98) && app.shows("98/98"));
});

test("目录可跨页跳到未加载的轮次，点中间加载后保留两边正文", async () => {
  const app = await preview();
  await app.press("label:paged");
  await app.waitUntil(() => visible(app, 98));
  await app.press("label:会话刻度目录");
  await app.wheel("id:turn-directory", { y: -5000 });
  await app.press("label:目录跳到第 3 轮：消息 3");
  await app.waitUntil(() => visible(app, 3) && !app.shows("会话刻度 · 98 轮"));
  expect(app.shows("3/98")).toBe(true);
  const gap = "label:加载中间消息（还剩 54 条）";
  const viewport = app.layout("id:reader")!;
  await app.wheel("id:reader", { y: app.layout(gap)!.y - viewport.y - 60 });
  await app.press(gap);
  await app.waitUntil(() => visible(app, 80) && visible(app, 81));
  expect(app.shows("加载中间消息（还剩 30 条）")).toBe(true);
  expect(app.texts().filter((item) => item === "消息 3").length).toBe(1);
  expect(app.texts().filter((item) => item === "消息 98").length).toBe(1);
});

test("右侧会话刻度可点击跳转，也可打开会话目录定位轮次", async () => {
  const app = await preview();
  await app.waitUntil(() => visible(app, 18));
  expect(visible(app, 1)).toBe(false);
  await app.press("label:跳到第 1 轮：消息 1");
  await app.waitUntil(() => visible(app, 1));
  await app.press("label:会话刻度目录");
  await app.waitUntil(() => app.shows("会话刻度 · 18 轮"));
  await app.wheel("id:turn-directory", { y: 900 });
  await app.press("label:目录跳到第 18 轮：消息 18");
  await app.waitUntil(() => visible(app, 18));
  expect(app.shows("会话刻度 · 18 轮")).toBe(false);
});

test("右侧刻度在悬停移动与静息态下按距离平滑变长变短", () => {
  const idleActive = computeRulerTickVisual(5, 5, null);
  const idleNear = computeRulerTickVisual(4, 5, null);
  const idleFar = computeRulerTickVisual(1, 5, null);
  expect(idleActive.scaleX).toBe(RULER_TICK_ACTIVE_SCALE);
  expect(idleNear.scaleX).toBeGreaterThan(idleFar.scaleX);
  expect(idleFar.scaleX).toBe(RULER_TICK_BASE_SCALE);

  const center = computeRulerTickVisual(8, 17, 8);
  const neighbor1 = computeRulerTickVisual(9, 17, 8);
  const neighbor2 = computeRulerTickVisual(10, 17, 8);
  const far = computeRulerTickVisual(14, 17, 8);
  const pinnedActive = computeRulerTickVisual(17, 17, 8);
  expect(center.scaleX).toBe(1);
  expect(center.tone).toBe(2);
  expect(neighbor1.scaleX).toBeGreaterThan(neighbor2.scaleX);
  expect(neighbor1.tone).toBe(1);
  expect(neighbor2.scaleX).toBeGreaterThan(far.scaleX);
  expect(far.scaleX).toBe(RULER_TICK_BASE_SCALE);
  expect(pinnedActive.scaleX).toBeGreaterThan(far.scaleX);
  expect(pinnedActive.tone).toBe(2);
});
