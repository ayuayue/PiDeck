import { expect, open, test } from "nsh/test";
import { createActivityClock, formatElapsed } from "./ui/activityClock";
import { applyLanguage } from "./ui/i18n";
import { coreApi } from "./ui/api";
import { progressEvents } from "./ui/sessionProgress";
import {
  buildTimelineEntries,
  buildTurnFileDiffLines,
  collectTurnFileChanges,
  computeRulerTickVisual,
  rulerTickTransform,
  computeSendPinSpacer,
  createMessageSearch,
  createTurnProjection,
  findMessageEntry,
  deriveLiveActivity,
  extractTurnAnchors,
  fitOneRow,
  RULER_TICK_ACTIVE_SCALE,
  RULER_TICK_BASE_SCALE,
  SEND_PIN_TOP_GAP,
  type AssistantTurnEntry,
} from "./ui/timelineModel";
import { createWorkbench, type UiMessage } from "./ui/workbench";

applyLanguage("zh-CN");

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

test("从长会话切到较短溢出会话时，不会因原生夹紧误判上翻，仍落在最新消息", async () => {
  const app = await preview();
  await app.press("label:switchLong");
  await app.waitUntil(() => visible(app, 60) && !app.shows("回到最新"));

  await app.press("label:switchShort");
  await app.waitUntil(() => visible(app, 116) && !app.shows("回到最新"));
  await app.wait(80);
  expect(visible(app, 116)).toBe(true);
  expect(app.shows("回到最新")).toBe(false);
});

async function revisit(app: Awaited<ReturnType<typeof preview>>, target: "switchLong" | "mixed" | "switchPage" | "brief" | "verbose") {
  await app.press("label:switchShort");
  await app.waitUntil(() => visible(app, 116));
  const before = app.workCounts();
  await app.press(`label:${target}`);
  const atEnd = target === "brief" || target === "verbose"
    ? () => app.layout("label:复制回复 16")?.clipped === false
    : () => visible(app, { switchLong: 60, mixed: 32, switchPage: 24 }[target]);
  await app.waitUntil(() => atEnd() && !app.shows("回到最新"));
  const { height, y } = app.layout("id:timeline-column")!;
  const after = app.workCounts();
  return { height, y, layouts: after.layouts - before.layouts, ops: after.ops - before.ops };
}

test("回访长会话复用实测行高，保持总高度和跟底位置", async () => {
  const app = await preview();
  const first = await revisit(app, "switchLong");
  const again = await revisit(app, "switchLong");
  expect(again.height).toBe(first.height);
  expect(again.y).toBe(first.y);
  expect(again.layouts).toBeLessThan(first.layouts * 0.8);
});

test("回访恰好 24 轮的历史首页时复用行高，首尾跳转保留操作栏与位置", async () => {
  const app = await preview();
  const first = await revisit(app, "switchPage");
  const again = await revisit(app, "switchPage");
  expect(again.layouts).toBeLessThan(first.layouts * 0.8);
  expect(again.height).toBe(first.height);
  expect(again.y).toBe(first.y);
  expect(app.shows("label:复制回复 2")).toBe(false);
  await app.press("label:跳到第 1 轮：消息 1");
  await app.waitUntil(() => visible(app, 1) && app.layout("label:复制回复 2")?.clipped === false);
  await app.press("回到最新");
  await app.waitUntil(() => app.layout("label:复制回复 48")?.clipped === false && !app.shows("回到最新"));
  expect(app.layout("id:timeline-column")!.y).toBe(first.y);
});

test("回访不足一页的会话按实测高度复用离屏行，不影响相同轮数的短正文", async () => {
  const app = await preview();
  await app.setViewport(640, 440);
  const first = await revisit(app, "verbose");
  const again = await revisit(app, "verbose");
  expect(again.layouts).toBeLessThan(first.layouts * 0.85);
  expect(again.height).toBe(first.height);
  expect(again.y).toBe(first.y);
  expect(app.shows("回答 1")).toBe(false);
  await app.press("label:跳到第 1 轮：消息 1");
  await app.waitUntil(() => visible(app, 1) && app.shows("回答 1"));
  expect(app.layout("id:timeline-column")!.height).toBe(first.height);
  const brief = await revisit(app, "brief");
  // 5ms 的历史读取可能与加载态合帧；比较不受合帧影响的操作数和实际挂载内容。
  const shortAgain = await revisit(app, "brief");
  expect(shortAgain.ops).toBe(brief.ops);
  expect(shortAgain.height).toBe(brief.height);
  expect(app.texts().filter(text => /^回答 \d+$/.test(text))).toHaveLength(8);
});

test("回访混合会话不复用改写前或旧列宽下的离屏回答高度", async () => {
  const app = await preview();
  const height = () => app.layout("id:timeline-column")!.height;
  const first = await revisit(app, "mixed");
  const again = await revisit(app, "mixed");
  expect(again.layouts).toBeLessThan(first.layouts * 0.8);
  expect(again.height).toBe(first.height);
  await app.press("label:revise");
  await app.waitUntil(() => height() > first.height && visible(app, 32));
  expect((await revisit(app, "mixed")).height).toBe(first.height);
  await app.setViewport(440, 490);
  await app.waitUntil(() => height() > first.height && visible(app, 32));
  const narrow = height();
  expect((await revisit(app, "mixed")).height).toBe(narrow);
  await app.press("label:跳到第 1 轮：消息 1");
  await app.waitUntil(() => visible(app, 1) && app.layout("回答 1")?.clipped === false);
  expect(height()).toBe(narrow);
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

test("搜索收窄、回删及流式修订只重读变化的正文，保持原消息顺序", () => {
  const search = createMessageSearch();
  let reads = 0;
  const messages: UiMessage[] = [
    { id: "1", kind: "user", text: "Alpha" },
    { id: "2", kind: "notice", text: "Alpha" },
    { id: "3", kind: "assistant", blocks: [
      { type: "thinking", text: "Alpha" },
      { type: "text", get text() { reads++; return "Alpine"; } },
      { type: "text", text: "第二段" },
    ] },
    { id: "4", kind: "assistant", streaming: true, blocks: [{ type: "text", text: "beta" }] },
  ];
  expect(search(messages, "  ALP ")).toEqual([0, 2]);
  expect(search(messages, "Alpha")).toEqual([0]);
  expect(search(messages, "Alpha!")).toEqual([]);
  expect(search(messages, "al")).toEqual([0, 2]);
  expect(search(messages, "ine\n第二")).toEqual([2]);
  const updated = messages.slice();
  updated[3] = { ...messages[3], blocks: [{ type: "text", text: "ine\n第二" }] };
  expect(search(updated, "ine\n第二")).toEqual([2, 3]);
  expect(search([messages[0], ...updated], "ine\n第二")).toEqual([3, 4]);
  expect(search(messages, "   ")).toEqual([]);
  expect(reads).toBe(1);
});

test("搜索按消息下标定位合并的助手轮次，首尾和通知不偏移", () => {
  const entries = buildTimelineEntries([
    { id: "a", kind: "assistant" }, { id: "b", kind: "assistant" },
    { id: "gap", kind: "notice" }, { id: "u", kind: "user" },
    { id: "c", kind: "assistant" }, { id: "d", kind: "assistant" },
  ]);
  expect([-1, 0, 1, 2, 3, 4, 5, 6].map(i => findMessageEntry(entries, i)))
    .toEqual([null, 0, 0, 1, 2, 3, 3, null]);
  expect(findMessageEntry([], 0)).toBe(null);
});

test("同一助手轮次的下一条搜索命中也会把滚离视口的回复带回", async () => {
  const app = await preview();
  await app.press("label:pair");
  await app.waitUntil(() => visible(app, 300));
  await app.press("label:find");
  await app.waitUntil(() => app.layout("命中第一段")?.clipped === false);
  await app.wheel("id:reader", { y: 30000 });
  await app.waitUntil(() => visible(app, 95));
  expect(app.layout("命中第二段")?.clipped === false).toBe(false);
  await app.press("label:find");
  await app.waitUntil(() => app.layout("命中第二段")?.clipped === false);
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

test("长错误提示首次显示即换行，缩窄后增高，恢复宽度后回到原高度", async () => {
  const app = await preview();
  await app.press("label:longNotice");
  const message = app.texts().find((text) => text.startsWith("API error (403)"))!;
  const bounds = () => app.layout(message)!;
  const initial = bounds();
  expect(initial.width).toBeLessThan(app.layout("id:reader")!.width);
  expect(initial.height).toBeGreaterThan(19);
  await app.setViewport(420, 380);
  expect(bounds().width).toBeLessThan(initial.width);
  expect(bounds().height).toBeGreaterThan(initial.height);
  await app.setViewport(640, 380);
  expect(bounds().height).toBe(initial.height);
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

test("长图片会话仅加载附近的图片，跳转往返保持行高和预览目标", async () => {
  const app = await preview();
  await app.setViewport(640, 520);
  await app.press("label:imageHistory");
  const image = (i: number) => app.layout(`label:预览图片 示意图 ${i}`);
  const height = () => app.layout("id:timeline-column")!.height;
  const reads = () => Number(app.texts("id:reads")[0]);
  await app.waitUntil(() => image(32)?.clipped === false);
  const initial = height();
  const y = image(32)!.y;
  expect(reads()).toBeLessThan(12);
  expect(image(16)).toBeNull();
  await app.press("label:跳到第 1 轮：消息 1");
  await app.waitUntil(() => visible(app, 1) && image(1)?.clipped === false && !image(32));
  expect(height()).toBe(initial);
  await app.press("label:预览图片 示意图 1");
  await app.waitUntil(() => app.texts("id:previewPath").includes("images/chart-1.png"));
  await app.press("回到最新");
  await app.waitUntil(() => image(32)?.clipped === false && !image(1));
  expect(height()).toBe(initial);
  expect(image(32)!.y).toBe(y);
  expect(reads()).toBeLessThan(24);
});

test("长工具会话只挂载附近的历史卡片，跳转往返保留已展开的结果和文件", async () => {
  const app = await preview();
  const before = app.workCounts();
  await app.press("label:toolHistory");
  await app.waitUntil(() => app.layout("module-32-0.ts")?.clipped === false);
  const height = () => app.layout("id:timeline-column")!.height;
  const initial = height();
  expect(app.workCounts().mountItems - before.mountItems).toBeLessThan(8000);
  expect(app.shows("module-1-0.ts")).toBe(false);
  const jumpToFirst = async () => {
    await app.press("label:跳到第 1 轮：消息 1");
    await app.waitUntil(() => visible(app, 1));
  };
  await jumpToFirst();
  await app.waitUntil(() => app.layout("module-1-0.ts")?.clipped === false);
  expect(height()).toBe(initial);
  // 分别操作两轮，避免一种卡片的常驻掩盖另一种卡片的状态丢失。
  await app.press("label:展开更多修改的文件，剩余 6 个");
  await app.wheel("id:reader", { y: app.layout("消息 2")!.y - app.layout("消息 1")!.y });
  await app.waitUntil(() => visible(app, 2));
  await app.press("label:执行过程 读取文件 1 · 编辑文件 7");
  await app.press("label:读取文件 input-2.ts");
  await app.waitUntil(() => app.shows("读取结果 2") && app.shows("module-1-7.ts"));
  const expanded = height();
  expect(expanded).toBeGreaterThan(initial);
  await app.press("回到最新");
  await app.waitUntil(() => app.layout("module-32-0.ts")?.clipped === false && !app.shows("module-3-0.ts"));
  await jumpToFirst();
  expect(app.shows("读取结果 2")).toBe(true);
  expect(app.shows("module-1-7.ts")).toBe(true);
  expect(height()).toBe(expanded);
});

test("长执行过程先展示最近 24 步，按批补齐更早的步骤", async () => {
  const app = await preview();
  await app.press("label:manySteps");
  await app.press("label:执行过程 读取文件 50");
  const has = (i: number) => !!app.layout(`label:读取文件 step-${i}.ts`);
  expect(has(49) && has(26)).toBe(true);
  expect(has(25)).toBe(false);
  await app.press("label:显示更早的执行步骤");
  expect(has(2)).toBe(true);
  expect(has(1)).toBe(false);
  await app.press("label:显示更早的执行步骤");
  expect(has(0)).toBe(true);
  expect(app.layout("label:显示更早的执行步骤")).toBeNull();
});

test("多步工具往返空窗期保持过程卡片稳定展开，不闪折且不重复冒出等待行", async () => {
  const app = await preview();
  await app.press("label:toolGap");
  await app.waitUntil(() => app.shows("第一步先读配置。"));
  expect(app.shows("已思考 · 读取文件 1 · 思考中…")).toBe(true);
  // 过程卡片已处于 live 展开态，不应额外在底部弹出重复的「思考中…」等待行
  expect(app.texts().filter((t) => t === "思考中…").length).toBe(0);

  await app.press("label:toolNext");
  await app.waitUntil(() => app.shows("第二步继续分析。"));
  expect(app.shows("第一步先读配置。")).toBe(true);

  await app.press("label:toolDone");
  await app.waitUntil(() => app.shows("全部更新完成。"));
  expect(app.shows("第一步先读配置。")).toBe(false);
});

test("长会话只保留视口附近的消息正文，滚回同一行不改变位置", async () => {
  const app = await preview();
  await app.press("label:many");
  await app.waitUntil(() => visible(app, 300));
  const y = app.layout("消息 300")!.y;
  const mounted = () => app.texts().filter((s) => /^消息 \d+$/.test(s)).length;
  await app.wait(80);
  expect(mounted()).toBeLessThan(32);
  expect(app.texts()).not.toContain("消息 250");
  await app.wheel("id:reader", { y: -30000 });
  await app.waitUntil(() => visible(app, 205));
  expect(app.texts()).not.toContain("消息 300");
  await app.press("label:回到最新消息");
  await app.waitUntil(() => visible(app, 300));
  expect(app.layout("消息 300")!.y).toBe(y);
});

test("长会话首屏只挂载附近的操作按钮，滚回历史后仍能选择分享", async () => {
  const app = await preview();
  const before = app.workCounts();
  await app.press("label:many");
  await app.waitUntil(() => visible(app, 300));
  await app.waitFor("label:复制消息 300");
  // 统计到跟底完成，避免仅把 96 行按钮的挂载推到下一帧。
  expect(app.workCounts().mountItems - before.mountItems).toBeLessThan(6000);
  await app.press("label:分享消息 300");
  await app.press("label:多选分享");
  await app.wheel("id:reader", { y: -30000 });
  await app.waitUntil(() => visible(app, 205));
  await app.press("label:加入分享 205");
  await app.waitFor("label:取消选择 205");
  await app.press("label:回到最新消息");
  await app.waitUntil(() => visible(app, 300));
  await app.waitFor("label:取消选择 300");
});

test("长会话在预渲染边界小幅折返时复用消息正文，点击刻度仍定位到当前轮", async () => {
  const app = await preview();
  await app.press("label:many");
  await app.waitUntil(() => visible(app, 300));
  const mounted = () => app.texts().filter((s) => /^消息 \d+$/.test(s));
  const current = () => Number(app.texts().find((s) => /^\d+\n300$/.test(s))?.split("\n")[0]);
  await app.wheel("id:reader", { y: -1110 });
  await app.waitUntil(() => app.shows("回到最新"));
  await app.wheel("id:reader", { y: -160 });
  const start = current();
  await app.wheel("id:reader", { y: -160 });
  await app.waitUntil(() => current() < start);
  const rows = mounted();
  await app.wheel("id:reader", { y: 160 });
  await app.waitUntil(() => current() === start);
  expect(mounted()).toEqual(rows);
  expect(visible(app, start)).toBe(false);
  await app.press(`label:跳到第 ${start} 轮：消息 ${start}`);
  await app.waitUntil(() => visible(app, start));
});

test("长会话变窄后重新测量离屏回答，跳转和发送仍对齐", async () => {
  const app = await preview();
  await app.press("label:mixed");
  await app.waitUntil(() => visible(app, 32));
  await app.waitUntil(() => !app.texts().includes("回答 1"));
  await app.setViewport(440, 490);
  await app.waitUntil(() => visible(app, 32));
  await app.press("label:跳到第 1 轮：消息 1");
  await app.waitUntil(() => visible(app, 1) && app.layout("回答 1")?.clipped === false);
  expect(app.texts()).not.toContain("回答 16");
  await app.waitFor("label:复制回复 2");
  await app.waitFor("label:分享消息 2");
  await app.press("label:send");
  await app.waitUntil(() => {
    const sent = app.layout("新发消息 1");
    return !!sent && Math.abs(sent.y - app.layout("id:reader")!.y - SEND_PIN_TOP_GAP) <= 18;
  });
});

test("流式更新复用未变轮次，历史修订与活跃尾轮变化仍重新计算", () => {
  const history: UiMessage[] = [
    { kind: "user", id: "u", text: "问题" },
    { kind: "assistant", id: "a", blocks: [{ type: "text", text: "正文" }] },
    { kind: "assistant", id: "b", blocks: [{ type: "thinking", text: "思路" }] },
    { kind: "user", id: "v", text: "继续" },
  ];
  const first = buildTimelineEntries([...history, { kind: "assistant", id: "c", errorMessage: "中断" }], { activeTurn: true });
  const messages = [...history, { kind: "assistant" as const, id: "c", errorMessage: "失败" }];
  const next = buildTimelineEntries(messages, { activeTurn: true, previous: first });
  expect(next[0]).toBe(first[0]);
  expect(next[1]).toBe(first[1]);
  expect(next[3]).not.toBe(first[3]);
  expect(buildTimelineEntries(messages, { previous: next })).toEqual(buildTimelineEntries(messages));
  const revised = messages.map((m) => m.id === "b" ? { ...m, blocks: [{ type: "text" as const, text: "修订" }] } : m);
  expect(buildTimelineEntries(revised, { previous: next })).toEqual(buildTimelineEntries(revised));
  expect(buildTimelineEntries(messages.slice(1), { previous: next })).toEqual(buildTimelineEntries(messages.slice(1)));
});

test("同轮续写只更新尾段，工具修订和流式结束仍刷新对应段", () => {
  const intro = { type: "text" as const, text: "检查配置" };
  const tool = { type: "tool" as const, id: "r", name: "read", done: true };
  const tail = { type: "text" as const, text: "已读取" };
  const message: UiMessage = { kind: "assistant", id: "a", streaming: true, blocks: [intro, tool, tail] };
  const first = buildTimelineEntries([message])[0] as AssistantTurnEntry;
  const updated = { ...message, blocks: [intro, tool, { ...tail, text: "已读取配置" }] };
  const next = buildTimelineEntries([updated], { previous: [first] })[0] as AssistantTurnEntry;
  expect(next.segments[0]).toBe(first.segments[0]);
  expect(next.segments[1]).toBe(first.segments[1]);
  expect(next.segments[2]).not.toBe(first.segments[2]);
  for (const revision of [
    { ...updated, streaming: false },
    { ...updated, blocks: [intro, { ...tool, isError: true }, updated.blocks[2]] },
    { ...updated, blocks: [intro, tool] },
    { ...updated, id: "confirmed", renderKey: "a" },
  ]) {
    expect(buildTimelineEntries([revision], { previous: [next] })).toEqual(buildTimelineEntries([revision]));
  }
});

test("流式追加复用历史刻度和进度，修订、前插和截断后仍与全量一致", () => {
  const anchors = createTurnProjection(extractTurnAnchors);
  const scanned: number[] = [];
  const events = createTurnProjection((rows: readonly UiMessage[]) => {
    scanned.push(rows.length);
    return progressEvents(rows);
  });
  const history: UiMessage[] = [
    { kind: "user", id: "u", text: "第一问" },
    { kind: "assistant", id: "a", blocks: [{ type: "tool", id: "t", name: "todo", done: true }] },
    { kind: "user", id: "v", text: "继续" },
  ];
  let previous = buildTimelineEntries(history);
  const first = anchors(previous);
  const verify = (messages: UiMessage[]) => {
    previous = buildTimelineEntries(messages, { previous });
    const next = anchors(previous);
    expect(next).toEqual(extractTurnAnchors(previous));
    expect(events(messages)).toEqual(progressEvents(messages));
    return next;
  };
  const live: UiMessage = { kind: "assistant", id: "b", streaming: true, blocks: [{ type: "text", text: "回复" }] };
  expect(verify([...history, live])[0]).toBe(first[0]);
  const done: UiMessage = { ...live, streaming: false, blocks: [{ type: "tool", id: "b1", name: "Agent", done: true }] };
  const rows: UiMessage[] = [...history, done, { kind: "notice", id: "n", tone: "danger", text: "失败" }];
  scanned.length = 0;
  expect(verify(rows)[1].hasError).toBe(true);
  expect(scanned).toEqual([3]);
  const revised = [{ ...history[0], text: "修订问题" }, { ...history[1], blocks: [] }, ...rows.slice(2)];
  verify(revised);
  verify([{ kind: "user", id: "older", text: "更早" }, ...revised]);
  verify(history);
  verify([done]);
  verify([]);
});

test("长会话只挂载相邻两页，前后翻页保留交界消息", async () => {
  const app = await preview();
  await app.press("label:many");
  await app.waitUntil(() => visible(app, 300));
  expect(app.texts()).not.toContain("消息 204");
  await app.wheel("id:reader", { y: -30000 });
  await app.waitUntil(() => visible(app, 205));
  await app.press("label:加载更早消息");
  await app.waitUntil(() => visible(app, 204) && visible(app, 205));
  expect(app.texts()).not.toContain("消息 300");
  await app.wheel("id:reader", { y: 30000 });
  await app.waitUntil(() => visible(app, 252));
  await app.press("label:加载较新消息");
  await app.waitUntil(() => visible(app, 252) && visible(app, 253));
  await app.press("label:回到最新消息");
  await app.waitUntil(() => visible(app, 300));
});

test("长会话刻度与搜索可跨窗口定位，关闭搜索和新消息不抢走位置", async () => {
  const app = await preview();
  await app.press("label:many");
  await app.waitUntil(() => visible(app, 300));
  await app.press("label:跳到第 1 轮：消息 1");
  await app.waitUntil(() => visible(app, 1));
  expect(app.texts()).not.toContain("消息 300");
  await app.press("label:回到最新消息");
  await app.waitUntil(() => visible(app, 300));
  await app.press("label:find");
  await app.waitUntil(() => visible(app, 4));
  await app.press("label:close");
  await app.press("label:append");
  await app.wait(80);
  expect(visible(app, 4)).toBe(true);
  await app.press("label:回到最新消息");
  await app.waitUntil(() => visible(app, 304));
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
  await app.wheel("id:reader", { y: -30000 });
  await app.waitUntil(() => visible(app, 3));
  expect(app.texts().filter((item) => item === "消息 3").length).toBe(1);
  await app.wheel("id:reader", { y: 30000 });
  await app.waitUntil(() => visible(app, 98));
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
  expect(rulerTickTransform(idleFar)).toBe(undefined);
  expect(rulerTickTransform(idleActive)).toBe(`scaleX(${idleActive.scaleX / RULER_TICK_BASE_SCALE}) scaleY(${idleActive.scaleY})`);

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

test("computeSendPinSpacer 仅在长会话溢出时撑出顶部对齐留白，并随回复增高归零", () => {
  expect(computeSendPinSpacer({ rowTop: 180, naturalHeight: 300, viewportHeight: 380 })).toBe(0);
  expect(computeSendPinSpacer({ rowTop: 180, naturalHeight: 388, viewportHeight: 380 })).toBe(0);
  const initial = computeSendPinSpacer({ rowTop: 900, naturalHeight: 980, viewportHeight: 380 });
  expect(initial).toBe(900 - SEND_PIN_TOP_GAP + 380 - 980);
  const mid = computeSendPinSpacer({ rowTop: 900, naturalHeight: 1120, viewportHeight: 380 });
  expect(mid).toBe(initial - 140);
  expect(computeSendPinSpacer({ rowTop: 900, naturalHeight: 1320, viewportHeight: 380 })).toBe(0);
});

test("长会话发送新消息后顶到视口顶部，确认换 ID 不闪烁，流式回复占满后自然恢复跟底", async () => {
  const app = await preview();
  await app.waitUntil(() => visible(app, 18));

  await app.press("label:send");
  await app.waitUntil(() => {
    const viewport = app.layout("id:reader")!;
    const sent = app.layout("新发消息 1");
    const spacer = app.layout("id:send-scroll-spacer");
    return !!sent && !!spacer && spacer.height > 100 && Math.abs(sent.y - viewport.y - SEND_PIN_TOP_GAP) <= 18;
  });
  const topAfterSend = app.layout("新发消息 1")!.y;

  // 后端确认替换乐观 id：消息保持在顶部不跳动
  await app.press("label:confirm");
  await app.wait(80);
  expect(Math.abs(app.layout("新发消息 1")!.y - topAfterSend)).toBeLessThanOrEqual(4);

  // 短回复到达：留白收缩但用户消息仍稳稳停在顶部
  const spacerBeforeReply = app.layout("id:send-scroll-spacer")!.height;
  await app.press("label:replyShort");
  await app.waitUntil(() => app.texts().some((text) => text.includes("收到，正在处理这条新消息。")));
  await app.wait(80);
  expect(Math.abs(app.layout("新发消息 1")!.y - topAfterSend)).toBeLessThanOrEqual(6);
  expect(app.layout("id:send-scroll-spacer")!.height).toBeLessThan(spacerBeforeReply);

  // 连续发送第二条消息：新发消息 2 再次顶到视口顶部
  await app.press("label:send");
  await app.waitUntil(() => {
    const viewport = app.layout("id:reader")!;
    const sent2 = app.layout("新发消息 2");
    const spacer = app.layout("id:send-scroll-spacer");
    return !!sent2 && !!spacer && spacer.height > 100 && Math.abs(sent2.y - viewport.y - SEND_PIN_TOP_GAP) <= 18;
  });

  // 长回复占满视口后：留白归零并自动跟随到回复结尾
  await app.press("label:replyLong");
  await app.waitUntil(() => {
    const viewport = app.layout("id:reader")!;
    const end = app.layout("回复结尾标记");
    const spacer = app.layout("id:send-scroll-spacer");
    return !!end && (!spacer || spacer.height === 0) && end.y + end.height <= viewport.y + viewport.height + 2;
  });
});

test("上翻阅读历史时发送新消息，自动回到最新并将新消息顶到视口顶部", async () => {
  const app = await preview();
  await app.waitUntil(() => visible(app, 18));
  await app.wheel("id:reader", { y: -325 });
  await app.waitUntil(() => app.shows("回到最新"));

  await app.press("label:send");
  await app.waitUntil(() => {
    const viewport = app.layout("id:reader")!;
    const sent = app.layout("新发消息 1");
    return !!sent && !app.shows("回到最新") && Math.abs(sent.y - viewport.y - SEND_PIN_TOP_GAP) <= 18;
  });
});

test("多行输入框发送收缩撑大视口时，新消息仍稳定顶到视口顶部且不误显回到最新", async () => {
  const app = await preview();
  await app.waitUntil(() => visible(app, 18));
  await app.press("label:tallComposer");
  await app.waitUntil(() => visible(app, 18));

  await app.press("label:sendShrink");
  await app.waitUntil(() => {
    const viewport = app.layout("id:reader")!;
    const sent = app.layout("新发消息 1");
    const spacer = app.layout("id:send-scroll-spacer");
    return !!sent && !!spacer && spacer.height > 80 && !app.shows("回到最新") && Math.abs(sent.y - viewport.y - SEND_PIN_TOP_GAP) <= 18;
  });
  await app.wait(120);
  const viewport = app.layout("id:reader")!;
  const sent = app.layout("新发消息 1")!;
  expect(app.shows("回到最新")).toBe(false);
  expect(Math.abs(sent.y - viewport.y - SEND_PIN_TOP_GAP)).toBeLessThanOrEqual(18);
});

test("新会话就地落盘改名（new -> session）时保留发送置顶状态与留白", async () => {
  const app = await preview();
  await app.press("label:newSessionLong");
  await app.waitUntil(() => visible(app, 16));

  await app.press("label:send");
  await app.waitUntil(() => {
    const viewport = app.layout("id:reader")!;
    const sent = app.layout("新发消息 1");
    const spacer = app.layout("id:send-scroll-spacer");
    return !!sent && !!spacer && spacer.height > 80 && Math.abs(sent.y - viewport.y - SEND_PIN_TOP_GAP) <= 18;
  });
  const spacerBefore = app.layout("id:send-scroll-spacer")!.height;

  await app.press("label:adoptNew");
  await app.wait(100);
  const viewport = app.layout("id:reader")!;
  const sent = app.layout("新发消息 1")!;
  expect(app.layout("id:send-scroll-spacer")!.height).toBe(spacerBefore);
  expect(Math.abs(sent.y - viewport.y - SEND_PIN_TOP_GAP)).toBeLessThanOrEqual(18);
});

test("短会话发送新消息不撑出多余空白，后续长回复不突然插入空白跳动", async () => {
  const app = await preview();
  await app.press("label:shortSession");
  await app.waitUntil(() => app.shows("短会话首条消息"));

  await app.press("label:send");
  await app.waitUntil(() => app.shows("新发消息 1"));
  await app.wait(80);
  expect(app.layout("id:send-scroll-spacer")?.height ?? 0).toBe(0);

  await app.press("label:replyLong");
  await app.waitUntil(() => {
    const viewport = app.layout("id:reader")!;
    const end = app.layout("回复结尾标记");
    return !!end && end.y + end.height <= viewport.y + viewport.height + 2;
  });
  expect(app.layout("id:send-scroll-spacer")?.height ?? 0).toBe(0);
});

test("workbench.send 记录发送置顶键，关闭会话内搜索，并在确认换 ID 保留 renderKey、失败回滚时清理", async () => {
  let shouldFailSend = false;
  let pollEvents: Array<{ kind: string; id?: string; text?: string }> = [];
  const wb = createWorkbench({
    ...coreApi,
    chatRuntimes: async () => ({ runtimes: [], activeRuntimeId: null, maxRuntimes: 4 }),
    history: async (file) => ({ sessionId: file, items: [], cwd: "", total: 0, start: 0, hasMore: false }),
    chatOpen: async (_, file) => ({
      reused: false,
      engineId: 1,
      cursor: 0,
      models: [],
      events: [],
      state: { status: "ready", streaming: false, sessionFile: file },
    }),
    chatPoll: async () => {
      const events = pollEvents;
      pollEvents = [];
      return { events, cursor: events.length, skipped: false, state: { status: "ready", streaming: false }, models: [] };
    },
    chatClose: async () => ({ ok: true }),
    chatSend: async () => {
      if (shouldFailSend) throw new Error("send failed");
      return { ok: true };
    },
  });
  wb.drawerOpen.set(false);
  wb.projects.set([{
    id: "p1", name: "p1", kind: "local", path: "p1", environment: "local", exists: true, pinned: false,
    sortOrder: 0, lastOpenedAt: null, sessionCount: 1, activeSessionCount: 0,
  }]);
  wb.selectedProjectId.set("p1");
  wb.sessions.set([{
    id: "s1", title: "s1", projectId: "p1", source: "pi", backend: "pi", filePath: "s1.jsonl",
    archivePath: "", status: "ready", updatedAt: 1, model: "", provider: "",
  }]);
  try {
    wb.selectSession("s1");
    await Promise.resolve();
    await Promise.resolve();
    wb.chatSearchOpen.set(true);
    wb.draft.set("请帮我看看这个问题");
    await wb.send();

    const firstPin = wb.chat.lastSend();
    expect(firstPin).not.toBeNull();
    expect(wb.chatSearchOpen()).toBe(false);
    const optimistic = wb.timeline().at(-1);
    expect(optimistic?.id).toBe(firstPin!.key);
    expect(optimistic?.renderKey).toBe(firstPin!.key);

    // 后端确认替换真实 id 时保留 renderKey，置顶追踪键不变
    pollEvents = [{ kind: "user_message", id: "real-msg-1", text: "请帮我看看这个问题" }];
    await new Promise((r) => setTimeout(r, 90));
    const confirmed = wb.timeline().at(-1);
    expect(confirmed?.id).toBe("real-msg-1");
    expect(confirmed?.renderKey).toBe(firstPin!.key);
    expect(wb.chat.lastSend()).toEqual(firstPin);

    // 发送失败回滚：移除乐观消息并清掉 lastSend
    shouldFailSend = true;
    wb.draft.set("会被回滚的消息");
    await wb.send();
    expect(wb.chat.lastSend()).toBeNull();
    expect(wb.timeline().some((m) => m.text === "会被回滚的消息")).toBe(false);
  } finally {
    wb.goHome();
  }
});

test("过程摘要合并同类「调用工具」计数，单步工具失败不把整轮标记为会话错误", () => {
  const entries = buildTimelineEntries([
    { id: "u1", kind: "user", text: "检查一下" },
    {
      id: "a1",
      kind: "assistant",
      blocks: [
        { type: "thinking", text: "先排查" },
        { type: "tool", id: "t1", name: "mcp_custom", done: true, isError: false },
        { type: "tool", id: "t2", name: "codemode", done: true, isError: true },
        { type: "tool", id: "t3", name: "bash", done: true, isError: true },
        { type: "text", text: "已经处理完成。" },
      ],
    },
  ]);

  const turn = entries.find((e) => e.kind === "assistant-turn");
  expect(turn?.kind).toBe("assistant-turn");
  if (turn?.kind !== "assistant-turn") return;
  const pg = turn.segments.find((s) => s.kind === "process-group");
  expect(pg?.kind).toBe("process-group");
  if (pg?.kind !== "process-group") return;
  expect(pg.failedCount).toBe(2);
  expect(pg.summary).toBe("思考 1 步 · 调用工具 2 · 运行命令 1");

  const anchors = extractTurnAnchors(entries);
  expect(anchors).toHaveLength(1);
  expect(anchors[0].hasError).toBe(false);
});

test("deriveLiveActivity 准确提取运行中工具、并行计数、工具空窗期、思考预览与流式正文状态", () => {
  const base = { streaming: true, sending: false, preparing: false, stopping: false, retry: null };

  const runningEntries = buildTimelineEntries(
    [
      { id: "u1", kind: "user", text: "跑测试" },
      {
        id: "a1",
        kind: "assistant",
        streaming: true,
        blocks: [
          { type: "tool", id: "t1", name: "read", summary: "Timeline.tsx", done: true },
          { type: "tool", id: "t2", name: "bash", summary: "npm test", done: false },
          { type: "tool", id: "t3", name: "grep", summary: "deriveLiveActivity", done: false },
        ],
      },
    ],
    { activeTurn: true },
  );
  expect(deriveLiveActivity({ ...base, entries: runningEntries })).toEqual({
    kind: "tool",
    label: "正在搜索内容",
    runningToolIds: ["t2", "t3"],
    detail: "deriveLiveActivity",
    progress: "2 项运行中 · 已完成 1 步",
    tone: "info",
    hiddenAboveTail: false,
  });

  const gapEntries = buildTimelineEntries(
    [
      { id: "u1", kind: "user", text: "跑测试" },
      {
        id: "a1",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "tool", id: "t1", name: "read", summary: "Timeline.tsx", done: true },
          { type: "tool", id: "t2", name: "bash", summary: "npm test", done: true },
        ],
      },
    ],
    { activeTurn: true },
  );
  expect(deriveLiveActivity({ ...base, entries: gapEntries })).toEqual({
    kind: "thinking",
    label: "正在思考下一步…",
    progress: "已完成 2 步",
    tone: "thinking",
  });

  const thinkingEntries = buildTimelineEntries(
    [
      { id: "u1", kind: "user", text: "分析架构" },
      {
        id: "a1",
        kind: "assistant",
        streaming: true,
        blocks: [{ type: "thinking", text: "第一行思路\n第二行最新思考重点" }],
      },
    ],
    { activeTurn: true },
  );
  expect(deriveLiveActivity({ ...base, entries: thinkingEntries })).toEqual({
    kind: "thinking",
    label: "正在思考…",
    detail: "第二行最新思考重点",
    progress: undefined,
    tone: "thinking",
  });

  const afterTextGapEntries = buildTimelineEntries(
    [
      { id: "u1", kind: "user", text: "继续" },
      { id: "a1", kind: "assistant", streaming: false, blocks: [{ type: "text", text: "先给第一段结论。" }] },
      { id: "a2", kind: "assistant", streaming: true, blocks: [] },
    ],
    { activeTurn: true },
  );
  const firstTurn = afterTextGapEntries[1];
  expect(firstTurn?.kind).toBe("assistant-turn");
  if (firstTurn?.kind === "assistant-turn") {
    const seg = firstTurn.segments[0];
    expect(seg?.kind).toBe("text");
    if (seg?.kind === "text") expect(seg.live).toBe(false);
  }
  expect(deriveLiveActivity({ ...base, entries: afterTextGapEntries })).toEqual({
    kind: "thinking",
    label: "正在继续处理…",
    progress: undefined,
    tone: "thinking",
  });

  expect(deriveLiveActivity({ ...base, streaming: false, entries: gapEntries })).toBe(null);
});

test("已完成步数包含思考与工具，且不包含当前活动中的思考", () => {
  const blocks = [
    ...Array.from({ length: 445 }, (_, index) => ({
      type: "tool" as const,
      id: `tool-${index}`,
      name: "read",
      summary: `file-${index}.ts`,
      done: true,
    })),
    ...Array.from({ length: 167 }, (_, index) => ({
      type: "thinking" as const,
      text: `thinking-${index}`,
    })),
  ];
  const entries = buildTimelineEntries([
    { id: "u1", kind: "user", text: "长任务" },
    { id: "a1", kind: "assistant", streaming: false, blocks },
  ], { activeTurn: false });
  const live = deriveLiveActivity({
    streaming: true, sending: false, preparing: false, stopping: false, retry: null, entries,
  });
  expect(live?.progress).toBe("已完成 612 步");

  const withActiveThought = buildTimelineEntries([
    { id: "u1", kind: "user", text: "长任务" },
    { id: "a1", kind: "assistant", streaming: true, blocks },
  ], { activeTurn: false });
  const active = deriveLiveActivity({
    streaming: true, sending: false, preparing: false, stopping: false, retry: null, entries: withActiveThought,
  });
  expect(active?.progress).toBe("已完成 611 步");
});

test("整轮计时跨步骤连续，流式更新不重置当前计时，并行工具各自计时", () => {
  expect(formatElapsed(-20)).toBe("0秒");
  expect(formatElapsed(59999)).toBe("59秒");
  expect(formatElapsed(60000)).toBe("1分0秒");
  expect(formatElapsed(3723000)).toBe("1小时2分3秒");
  const clock = createActivityClock();
  const t = 1_800_000_000_000;
  const entries = buildTimelineEntries([{ id: "a", kind: "user", timestamp: t }]);
  const thinking = { kind: "thinking", label: "思考", tone: "thinking" } as const;
  const tool = { kind: "tool", label: "搜索", tone: "info" } as const;
  const tick = (ms: number, ...runningToolIds: string[]) => clock("s", entries,
    runningToolIds.length ? { ...tool, runningToolIds } : thinking, null, t + ms);
  expect(tick(1000)).toEqual({ totalStart: t, stepStart: t + 1000 });
  expect(tick(3000)?.stepStart).toBe(t + 1000);
  expect(tick(4000, "1")?.stepStart).toBe(t + 4000);
  expect(tick(7000, "1", "2")?.stepStart).toBe(t + 7000);
  expect(tick(10000, "1", "2")?.stepStart).toBe(t + 7000);
  expect(tick(12000, "1")).toEqual({ totalStart: t, stepStart: t + 4000 });
  expect(tick(15000)).toEqual({ totalStart: t, stepStart: t + 15000 });
  expect(clock("s", entries, null, null, t + 16000)).toBeNull();
  expect(clock("next", [], thinking, null, t + 17000)).toEqual({ totalStart: t + 17000, stepStart: t + 17000 });
});

test("恢复长回合时从本轮首个有效时间计时，迟到的发送时间只修正总计", () => {
  const clock = createActivityClock();
  const t = 1_800_000_000_000;
  const thinking = { kind: "thinking", label: "思考", tone: "thinking" } as const;
  const messages: UiMessage[] = [
    { id: "old", kind: "assistant", timestamp: t - 600_000 },
    { id: "u", kind: "user" },
    { id: "a1", kind: "assistant", timestamp: (t - 310_000) / 1000 },
    { id: "a2", kind: "assistant", timestamp: t - 19_000 },
  ];
  const tick = (now: number) => clock("s", buildTimelineEntries(messages), thinking, null, now);
  expect(tick(t)).toEqual({ totalStart: t - 310_000, stepStart: t });
  messages[1].timestamp = t - 320_000;
  expect(tick(t + 1000)).toEqual({ totalStart: t - 320_000, stepStart: t });
  messages[1].timestamp = t - 10_000;
  expect(tick(t + 2000)?.totalStart).toBe(t - 320_000);
  messages.push({ id: "next", kind: "user", timestamp: t + 60_000 },
    { id: "a3", kind: "assistant", timestamp: t + 3000 });
  expect(tick(t + 4000)?.totalStart).toBe(t + 3000);
});

test("长回复运行中时底部常驻显示当前步骤，上翻阅览时合并回到最新入口，结束后自动收起", async () => {
  const app = await preview();
  // 短会话工具空窗期不重复弹出底部常驻条
  await app.press("label:toolGap");
  await app.waitUntil(() => app.shows("思考 1 步 · 读取文件 1 · 思考中…"));
  expect(app.layout("id:timeline-live-activity-bar")).toBeNull();

  expect(app.shows("当前 0秒")).toBe(true);
  await app.waitUntil(() => app.shows("总计 1秒"), { timeout: 2500 });
  expect(app.shows("当前 1秒")).toBe(true);

  // 长回复运行工具：底部常驻条固定在视口最下方且展示当前步骤与已完成步数
  await app.press("label:longTool");
  await app.waitUntil(() => !!app.layout("id:timeline-live-activity-bar"));
  expect(app.shows("正在运行命令")).toBe(true);
  expect(app.shows("已完成 2 步")).toBe(true);
  expect(app.shows("回到最新")).toBe(false);
  const viewport = app.layout("id:reader")!;
  const bar = app.layout("id:timeline-live-activity-bar")!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(viewport.y + viewport.height + 2);

  // 上翻阅览历史正文时，底部常驻条继续显示运行步骤并合并「回到最新」按钮（不出现重复浮钮）
  await app.wheel("id:reader", { y: -360 });
  await app.waitUntil(() => app.shows("回到最新"));
  expect(app.texts().filter((t) => t === "回到最新").length).toBe(1);
  expect(app.shows("正在运行命令")).toBe(true);

  // 工具结束进入思考空窗期，底部仍清楚提示「正在思考下一步…」
  await app.press("label:longGap");
  await app.waitUntil(() => app.shows("正在思考下一步…"));
  expect(app.shows("已完成 3 步")).toBe(true);

  // 中栏收窄时，计时和回到最新入口仍与当前步骤同行。
  await app.setViewport(420, 380);
  await app.waitUntil(() => !app.shows("回到最新") && !!app.layout("label:回到最新消息"));
  const dock = app.layout("id:timeline-status-dock")!;
  expect(dock.height).toBeLessThanOrEqual(30);
  for (const selector of ["正在思考下一步…", "已完成 3 步", "id:timeline-live-timing", "label:回到最新消息"]) {
    const item = app.layout(selector)!;
    expect(item.clipped).toBe(false);
    expect(item.y).toBeGreaterThanOrEqual(dock.y);
    expect(item.y + item.height).toBeLessThanOrEqual(dock.y + dock.height);
  }

  // 点底部「回到最新」恢复跟底，按钮隐藏但运行条保留
  await app.press("label:回到最新消息");
  await app.waitUntil(() => !app.layout("label:回到最新消息"));
  expect(app.shows("正在思考下一步…")).toBe(true);

  // 整轮结束后底部运行条自动消失
  await app.press("label:longDone");
  await app.waitUntil(() => !app.layout("id:timeline-live-activity-bar"));
  expect(app.layout("id:timeline-live-timing")).toBeNull();

  await app.press("label:restoredGap");
  await app.waitUntil(() => app.texts().some(text => text.startsWith("总计 5分")));
});

test("工具之后续写正文跟底，上翻后继续追加不抢回滚动位置", async () => {
  const app = await preview();
  await app.press("label:longGap");
  await app.waitUntil(() => app.shows("正在思考下一步…"));
  await app.press("label:extendReply");
  // TextView 用对象占位符表示行内光标，结束后只应留下正文。
  const liveText = (n: number) => app.layout("继续。".repeat(n) + "\uFFFC");
  await app.waitUntil(() => liveText(1)?.clipped === false);
  expect(app.shows("正在生成回复…")).toBe(true);
  const first = liveText(1)!;
  for (let i = 1; i < 32; i++) await app.press("label:extendReply");
  await app.waitUntil(() => {
    const wrapped = liveText(32);
    return !!wrapped && !wrapped.clipped && wrapped.height > first.height &&
      Math.abs(wrapped.y + wrapped.height - first.y - first.height) < 1;
  });
  await app.wheel("id:reader", { y: -360 });
  await app.waitUntil(() => app.shows("回到最新"));
  const y = app.layout("id:timeline-column")!.y;
  await app.press("label:extendReply");
  await app.wait(60);
  expect(app.layout("id:timeline-column")!.y).toBe(y);
  await app.press("label:回到最新消息");
  await app.press("label:longDone");
  await app.waitUntil(() => app.layout("继续。".repeat(33))?.clipped === false);
  expect(app.layout("id:timeline-live-activity-bar")).toBeNull();
});

test("已有正文后开启下一条空 assistant 消息时，末尾立即显示等待思考提示", async () => {
  const app = await preview();
  await app.press("label:textGap");
  await app.waitUntil(() => app.shows("第一段阶段性结论已输出。"));
  expect(app.shows("正在思考…")).toBe(true);
});

test("collectTurnFileChanges 正确聚合本轮修改文件、去重计数、真实增删行数、重名消歧与 apply_patch", () => {
  const entries = buildTimelineEntries([
    { id: "u1", kind: "user", text: "改一下代码" },
    {
      id: "a1",
      kind: "assistant",
      blocks: [
        {
          type: "tool",
          id: "t1",
          name: "edit",
          args: {
            path: "D:\\repo\\src\\Timeline.tsx",
            oldText: "line1\nold2\nline3",
            newText: "line1\nnew2a\nnew2b\nline3",
          },
          done: true,
        },
        {
          type: "tool",
          id: "t2",
          name: "edit",
          args: {
            path: "src/Timeline.tsx",
            edits: [
              { oldText: "foo", newText: "bar" },
              { oldText: "baz", newText: "qux\nquux" },
            ],
          },
          done: true,
        },
        {
          type: "tool",
          id: "t3",
          name: "write",
          args: { path: "src/newFile.ts", content: "const a = 1;\nconst b = 2;" },
          done: true,
        },
        {
          type: "tool",
          id: "t3b",
          name: "write",
          args: { path: "src/newFile.ts", content: "const a = 1;\nconst b = 2;\nconst c = 3;" },
          done: true,
        },
        {
          type: "tool",
          id: "t4",
          name: "apply_patch",
          args: {
            patch: [
              "*** Begin Patch",
              "*** Update File: src/a/index.ts",
              "@@",
              " keep",
              "-oldA",
              "+newA",
              "*** Add File: src/b/index.ts",
              "+export const b = 1;",
              "*** End Patch",
            ].join("\n"),
          },
          done: true,
        },
        {
          type: "tool",
          id: "t5",
          name: "edit",
          args: { file_path: "src/acpOnly.ts" },
          done: true,
        },
        {
          type: "tool",
          id: "t6",
          name: "edit",
          args: { path: "src/failed.ts", oldText: "x", newText: "y" },
          done: true,
          isError: true,
        },
        {
          type: "tool",
          id: "t7",
          name: "read",
          args: { path: "src/onlyRead.ts" },
          done: true,
        },
      ],
    },
  ]);

  const turn = entries[1] as AssistantTurnEntry;
  const files = collectTurnFileChanges(turn, "D:\\repo");
  expect(files.map((f) => f.path)).toEqual([
    "src/Timeline.tsx",
    "src/newFile.ts",
    "src/a/index.ts",
    "src/b/index.ts",
    "src/acpOnly.ts",
  ]);

  const timeline = files[0];
  expect(timeline.count).toBe(2);
  expect(timeline.label).toBe("Timeline.tsx");
  // t1: +2 -1 (line1/line3 为未改动上下文不计入); t2: (+1 -1) + (+2 -1) => +5 -3
  expect(timeline.added).toBe(5);
  expect(timeline.removed).toBe(3);
  const diffLines = buildTurnFileDiffLines(timeline);
  expect(diffLines.some((l) => l.type === "separator")).toBe(true);
  expect(diffLines.some((l) => l.type === "context" && l.content === "line1")).toBe(true);

  const newFile = files[1];
  expect(newFile.count).toBe(2);
  expect(newFile.isNew).toBe(true);
  expect(newFile.added).toBe(3);
  expect(newFile.removed).toBe(0);

  // 同轮重名文件自动带上级目录消歧
  expect(files[2].label).toBe("a/index.ts");
  expect(files[3].label).toBe("b/index.ts");
  expect(files[3].isNew).toBe(true);

  // 仅路径 ACP 编辑保留在清单中但无 payload
  expect(files[4].hasPayload).toBe(false);
  expect(files[4].added).toBe(0);

  // 单行装箱边界
  expect(fitOneRow([100, 100, 100], 6, 320, () => 48)).toBe(3);
  expect(fitOneRow([100, 100, 100, 100], 6, 280, () => 48)).toBe(2);
});

test("轮次结束后展示本轮修改的文件，支持在分屏编辑器查看变更和完整文件", async () => {
  const app = await preview();

  // 运行中不提前渲染轮末修改文件条
  await app.press("label:filesLive");
  await app.wait(40);
  expect(app.layout("id:turn-file-changes")).toBeNull();

  // 轮次完成后展示去重后的 8 个修改文件（忽略失败工具）
  await app.press("label:filesDone");
  await app.waitUntil(() => !!app.layout("id:turn-file-changes"));
  expect(app.shows("本轮修改 · 8 个文件")).toBe(true);
  expect(app.shows("Timeline.tsx")).toBe(true);
  expect(app.shows("×2")).toBe(true);
  expect(app.shows("ignoredFailed.ts")).toBe(false);

  // 窄容器下超出单行自动折叠进 +N，点击展开全部并切换为「收起」
  expect(app.layout("id:turn-file-changes-more")).not.toBeNull();
  expect(app.shows("modelDelta.ts")).toBe(false);
  await app.press("id:turn-file-changes-more");
  await app.waitUntil(() => app.shows("modelDelta.ts"));
  expect(app.shows("a/index.ts")).toBe(true);
  expect(app.shows("b/index.ts")).toBe(true);
  expect(app.shows("收起")).toBe(true);

  // 分屏查看本轮快照，消息仍在原处，完整文件使用独立标签。
  await app.press("label:查看修改的文件 Timeline.tsx");
  await app.waitFor("id:turn-file-diff");
  expect(app.shows("id:split-editor-pane")).toBe(true);
  expect(app.shows("id:turn-file-changes")).toBe(true);
  expect(app.shows("const nextVal = 2;")).toBe(true);
  expect(app.shows("const oldVal = 1;")).toBe(true);
  await app.press("label:切换到 NewHelper.ts");
  await app.waitUntil(() => app.shows("export const VERSION = 1;"));
  await app.press("label:查看完整文件");
  await app.waitFor("label:代码编辑器 NewHelper.ts");
  await app.press("label:切换编辑器标签 NewHelper.ts · 本轮");
  await app.waitUntil(() => app.shows("export const VERSION = 1;"));
  await app.press("label:查看修改的文件 modelDelta.ts");
  await app.waitFor("label:代码编辑器 modelDelta.ts");
  await app.press("label:关闭全部编辑器标签");
  await app.waitUntil(() => !app.layout("id:split-editor-pane"));

  // 再次点「收起」恢复单行折叠
  await app.press("id:turn-file-changes-more");
  await app.waitUntil(() => !app.shows("modelDelta.ts"));
});
