import { expect, open, test } from "nsh/test";
import { computeMetricsSnapshot, mergeSessionStats, sessionCacheRate } from "./ui/sessionMetrics";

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

test("累计缓存占比不冒充逐次均值或最近一次命中率", () => {
  const base = { inputTokens: 20, cacheRead: 70, cacheWrite: 10 };
  const totals = computeMetricsSnapshot(base, null);
  expect(totals.cacheHitPercent).toBe(null);
  expect(sessionCacheRate(totals).label).toBe("累计缓存命中率");
  expect(sessionCacheRate(totals).percent).toBe(70);
  expect(sessionCacheRate({ ...totals, cacheHitAveragePercent: 0 }).percent).toBe(0);
  expect(sessionCacheRate({ ...totals, cacheRead: null }).percent).toBe(null);
  expect(sessionCacheRate({ ...totals, inputTokens: null }).percent).toBe(null);
});

test("模式切换收进斜杠命令，不再显示工具栏模式按钮", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.waitFor("label:打开会话 重构 PiDeck");
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitFor("label:展开会话进度");
  expect(app.shows("id:composer-mode")).toBe(false);
  expect(app.shows("label:切换模式：常规")).toBe(false);

  await app.type("id:composer-input", "/");
  await app.waitFor("label:使用命令 normal");
  await app.waitFor("label:使用命令 plan");
  await app.waitFor("label:使用命令 goal");
  await app.press("label:使用命令 plan");
  await app.waitUntil(() => app.texts().some(text => text.includes("只读规划中")));
  expect(app.texts()).toContain("只读规划中 · 输入 /normal 退出计划模式");
  expect(app.value("id:composer-input")).toBe("");
  expect(app.texts().includes("/plan")).toBe(false);

  // 键盘筛选后回车立即切换，无需再按一次回车执行命令。
  await app.type("id:composer-input", "/nor");
  await app.waitFor("label:使用命令 normal");
  await app.keyboard.press("enter");
  await app.waitUntil(() => !app.texts().some(text => text.includes("只读规划中")));
  expect(app.value("id:composer-input")).toBe("");

  await app.type("id:composer-input", "/plan");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some(text => text.includes("只读规划中")));
  await app.type("id:composer-input", "预览计划");
  await app.press("label:发送消息");
  await app.waitFor("label:批准并执行");
  await app.press("label:批准并执行");
  await app.waitUntil(() => !app.texts().some(text => text.includes("只读规划中")));

  await app.type("id:composer-input", "/");
  await app.waitFor("label:使用命令 goal");
  await app.press("label:使用命令 goal");
  await app.waitFor("label:开启目标模式");
}, 60000);

test("会话用量：常驻指标跨会话保留，数值不串会话，窄栏往返保留选择", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.waitFor("label:打开会话 重构 PiDeck");
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitFor("label:展开会话进度");
  await app.press("id:composer-usage");
  await app.waitFor("label:设置常驻指标");
  for (const text of ["41k / 128k   32%", "平均缓存命中率", "78.5%", "缓存命中率", "92.0%", "420ms", "86.5 tok/s", "4.42s"]) expect(app.texts()).toContain(text);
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
