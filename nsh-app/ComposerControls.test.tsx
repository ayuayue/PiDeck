import { expect, open, test } from "nsh/test";
import { computeMetricsSnapshot, mergeSessionStats } from "./ui/sessionMetrics";

test("实测值缺失不回填旧调用，零命中与未知分开，圆环按真实占比告警", () => {
  const previous = { cacheHitPercent: 80, ttftMs: 120, tps: 50, totalMs: 1000 };
  const latest = mergeSessionStats(previous, { cacheHitPercent: null, ttftMs: null, tps: null, totalMs: null });
  expect(latest?.cacheHitPercent).toBe(null);
  expect(latest?.ttftMs).toBe(null);
  expect(latest?.tps).toBe(null);
  expect(latest?.totalMs).toBe(null);
  expect(mergeSessionStats(previous, { cacheHitPercent: 0 })?.cacheHitPercent).toBe(0);
  expect(mergeSessionStats(previous, { turns: 1 })?.cacheHitPercent).toBe(80);
  const snapshot = (contextTokens: number | null) => computeMetricsSnapshot({ contextTokens, contextWindow: 100 }, null);
  expect(snapshot(null).contextPercent).toBe(null);
  expect(snapshot(0).contextPercent).toBe(0);
  expect(snapshot(69).tone).toBe("normal");
  expect(snapshot(70).tone).toBe("warn");
  expect(snapshot(90).tone).toBe("danger");
});

test("模式选择器通过 pi 只读命令切换，不发送草稿，批准后回到常规", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.waitFor("label:打开会话 重构 PiDeck");
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitFor("label:展开会话进度");
  await app.type("id:composer-input", "预览计划");
  for (const name of ["计划", "常规", "计划"]) {
    await app.press("id:composer-mode");
    await app.press(`label:${name}模式`);
    await app.waitFor(`label:切换模式：${name}`);
    expect(app.value("id:composer-input")).toBe("预览计划");
    expect(app.texts().some(text => text.includes("只读规划中"))).toBe(name === "计划");
  }
  await app.press("label:发送消息");
  await app.waitFor("label:批准并执行");
  await app.press("label:批准并执行");
  await app.waitFor("label:切换模式：常规");
  await app.press("id:composer-mode");
  await app.press("label:目标模式");
  await app.waitFor("label:开启目标模式");
}, 60000);

test("会话用量：常驻指标跨会话保留，数值不串会话，窄栏往返保留选择", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.waitFor("label:打开会话 重构 PiDeck");
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitFor("label:展开会话进度");
  await app.press("id:composer-usage");
  await app.waitFor("label:设置常驻指标");
  for (const text of ["41k / 128k   32%", "92.0%", "420ms", "86.5 tok/s", "4.42s"]) expect(app.texts()).toContain(text);
  await app.press("label:设置常驻指标");
  await app.press("label:常驻：首字延迟");
  await app.waitFor("label:设置常驻指标");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.texts().includes("首字 420ms"));
  await app.setViewport(1040, 640);
  expect(app.shows("id:composer-usage")).toBe(true);
  await app.setViewport(1440, 900);
  await app.waitUntil(() => app.texts().includes("首字 420ms"));
  await app.press("label:会话 修复登录");
  await app.waitUntil(() => app.texts().includes("首字 —"));
  expect(app.texts().includes("首字 420ms")).toBe(false);
}, 60000);
