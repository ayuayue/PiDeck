import { expect, open, test } from "nsh/test";
import { applyLanguage } from "./ui/i18n";
import { notificationId, notificationTarget } from "./ui/desktopNotifications";
import { createNotifications } from "./ui/notifications";
import type { ChatRuntime } from "./ui/api";

applyLanguage("zh-CN");

test("系统通知仅解析本应用的会话标识", () => {
  const target = { projectId: "项目 / A", sessionId: "acp:a/b#?" };
  expect(notificationTarget(notificationId(target))).toEqual(target);
  expect(notificationTarget("other:chat:[]")).toBe(null);
  expect(notificationTarget("pideck:chat:[1,2]")).toBe(null);
  expect(notificationTarget("pideck:chat:{")).toBe(null);
});

test("错误卡片复制完整多行原文，可关闭，前台不创建浮窗", async () => {
  const app = await open("./testing/NotificationPreview.tsx", { platform: "windows" });
  await app.press("text:前台失败");
  await app.press("label:复制通知");
  expect(app.clipboard()).toBe("模型请求失败\nHTTP 503 · Service unavailable\n请稍后再试\n完整错误编号 123456");
  expect(app.window("notification-1").state()).toBe(null);
  await app.press("label:关闭通知");
  expect(app.shows("label:复制通知")).toBe(false);
});

test("Windows 最小化后独立浮窗可见且不抢焦点，回到主窗口后撤回", async () => {
  const app = await open("./testing/NotificationPreview.tsx", { platform: "windows" });
  await app.press("text:后台失败");
  const popup = app.window("notification-1");
  await app.waitUntil(() => !!popup.state()?.visible, { timeout: 2500 });
  expect(popup.state()?.focused).toBe(false);
  expect(app.window("main").state()?.minimized).toBe(true);
  await app.press("id:desktop-notification >> label:复制通知");
  expect(app.clipboard()?.endsWith("完整错误编号 123456")).toBe(true);
  expect(app.window("main").state()?.minimized).toBe(true);
  await app.press("id:desktop-notification >> label:返回对话 重构 PiDeck");
  await app.waitFor("text:alpha/s1");
  expect(app.window("main").state()?.focused).toBe(true);
  await app.waitUntil(() => popup.state() === null, { timeout: 1500 });
});

test("模拟系统授权和点击，通知仅发送会话名称并能从后台恢复", async () => {
  const app = await open("./testing/NotificationPreview.tsx", { platform: "linux" });
  await app.press("text:后台失败");
  await app.waitFor("text:alpha/s1");
  expect(app.window("notification-1").state()).toBe(null);
  expect(app.window("main").state()?.focused).toBe(true);
});

const runtime: ChatRuntime = { runtimeId: 1, backend: "pi", projectId: "p", sessionId: "s", status: "ready", streaming: false };

test("同一失败文案重复提示不重建卡片，失败通知到时会自动消失", async () => {
  const center = createNotifications();
  center.showToast("模型请求失败", "danger");
  const first = center.items()[0];
  center.showToast("模型请求失败", "danger");
  expect(center.items().length).toBe(1);
  expect(center.items()[0].id).toBe(first.id);
  center.clear();
  const app = await open("./testing/NotificationPreview.tsx", { platform: "windows" });
  await app.press("text:前台失败");
  await app.waitFor("id:app-notification");
  await app.waitUntil(() => !app.shows("id:app-notification"), { timeout: 10000 });
}, 20000);

test("同一请求只提醒一次，处理后撤回，完成不因轮询、手动关闭或后端 ID 相同而重放", () => {
  const center = createNotifications();
  const update = (rt: ChatRuntime) => center.sync([rt], () => ({ sessionId: "s", name: "项目 / 对话" }));
  update(runtime);
  expect(center.items().length).toBe(0);
  const ask = { ...runtime, streaming: true, attention: { kind: "ask", id: "q", text: "如何处理？" } } as const;
  update(ask);
  update(ask);
  expect(center.items().length).toBe(1);
  expect(center.latest()?.text).toBe("如何处理？");
  update(runtime);
  expect(center.items().length).toBe(0);
  const done = { ...runtime, attention: { kind: "completed", id: 5 } } as const;
  update(done);
  center.dismiss(center.items()[0].id);
  update(done);
  expect(center.items().length).toBe(0);
  update({ ...done, backend: "acp" });
  expect(center.latest()?.tone).toBe("success");
  center.clear();
});

test("目标先结算时忽略随后的同轮快照，不影响下一轮完成", () => {
  const center = createNotifications();
  const update = (id: number) => center.sync([{ ...runtime, attention: { kind: "completed", id } }],
    () => ({ sessionId: "s", name: "对话" }));
  center.goalSettled("pi", 1, 12);
  update(11);
  expect(center.items().length).toBe(0);
  update(15);
  expect(center.latest()?.title).toBe("任务已完成");
  center.clear();
});

for (const [message, title, body] of [
  ["预览提问", "等待回答 · 重构 PiDeck", "优先调整哪个区域？"],
  ["检测完成通知", "任务已完成", "重构 PiDeck"],
]) test(`${title}可复制，切换标签后点击回到原会话`, async () => {
  const app = await open("./ui/ShellPreview.tsx", { platform: "windows", width: 1040, height: 640 });
  await app.waitFor("label:打开会话 重构 PiDeck");
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitFor("label:更多会话操作");
  await app.type("id:composer-input", message);
  await app.keyboard.press("enter");
  await app.waitFor(`id:app-notification >> text:${title}`);
  await app.press("label:复制通知");
  expect(app.clipboard()).toBe(body);
  await app.press("label:会话 修复登录");
  await app.waitFor("text:Alpha / 修复登录");
  await app.press("label:返回对话 重构 PiDeck");
  await app.waitFor("text:Alpha / 重构 PiDeck");
  expect(app.shows("label:关闭通知")).toBe(false);
});
