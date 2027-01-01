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
  expect(app.shows("text:未请求通知权限")).toBe(true);
  expect(app.shows("text:未发送系统通知")).toBe(true);
  expect(app.window("notification-1").state()).toBe(null);
  await app.press("label:关闭通知");
  expect(app.shows("label:复制通知")).toBe(false);
});

test("Windows 通知权限被拒后浮窗不抢焦点，回到主窗口后撤回", async () => {
  const app = await open("./testing/NotificationPreview.tsx", { platform: "windows" });
  await app.press("text:通知被拒");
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
  expect(app.shows("text:已请求通知权限")).toBe(true);
  expect(app.shows("text:未发送系统通知")).toBe(true);
});

for (const [platform, action, title] of [
  ["windows", "后台失败", "任务失败"],
  ["windows", "后台完成", "任务已完成"],
  ["linux", "后台失败", "任务失败"],
] as const) test(`${platform} ${action}优先发系统通知，仅含事件和会话名，点击恢复会话`, async () => {
  const app = await open("./testing/NotificationPreview.tsx", { platform });
  await app.press(`text:${action}`);
  await app.waitFor(`text:系统：${title} · 重构 PiDeck`);
  await app.waitFor("text:alpha/s1");
  expect(app.window("notification-1").state()).toBe(null);
  expect(app.window("main").state()?.focused).toBe(true);
});

test("Windows 提问系统通知发送失败后退回浮窗", async () => {
  const app = await open("./testing/NotificationPreview.tsx", { platform: "windows" });
  await app.press("text:提问发送失败");
  await app.waitFor("id:desktop-notification");
  await app.press("id:desktop-notification >> label:返回对话 重构 PiDeck");
  await app.waitFor("text:alpha/s1");
  expect(app.shows("text:系统：等待回答 · 重构 PiDeck")).toBe(true);
  expect(app.shows("id:app-notification >> text:请选择操作")).toBe(true);
});

for (const platform of ["windows", "linux"] as const) test(`${platform} 后台提问点击后主窗口保留提醒，手动关闭不重放`, async () => {
  const app = await open("./testing/NotificationPreview.tsx", { platform });
  await app.press("text:后台提问");
  await app.waitFor("text:系统：等待回答 · 重构 PiDeck");
  await app.waitFor("text:alpha/s1");
  await app.waitFor("id:app-notification >> text:请选择操作");
  await app.press("label:关闭通知");
  await app.press("text:后台提问");
  await app.wait(500);
  expect(app.shows("id:app-notification")).toBe(false);
  expect(app.shows("id:desktop-notification")).toBe(false);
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

test("提问不被普通提示挤掉，超出三条后依次补位，已处理的排队提问不再弹出", () => {
  const center = createNotifications();
  const asks = [1, 2, 3, 4, 5].map(runtimeId => ({
    ...runtime, runtimeId, sessionId: String(runtimeId), attention: { kind: "ask" as const, id: "q" },
  }));
  const sync = (list: ChatRuntime[]) => center.sync(list, rt => ({ sessionId: rt.sessionId!, name: String(rt.runtimeId) }));
  sync(asks.slice(0, 1));
  for (const msg of ["a", "b", "c"]) center.showToast(msg);
  expect(center.items().some(item => item.name === "1")).toBe(true);
  sync(asks);
  center.showToast("d");
  expect(center.items().map(item => item.name)).toEqual(["3", "2", "1"]);
  sync(asks.filter(rt => rt.runtimeId !== 4));
  center.dismiss(center.items()[0].id);
  expect(center.items().map(item => item.name)).toEqual(["5", "2", "1"]);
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

test("提问悬停移出后超过原 15 秒仍保留，提交回答后撤回", async () => {
  const app = await open("./ui/ShellPreview.tsx", { platform: "windows", width: 1040, height: 640 });
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitFor("label:更多会话操作");
  await app.type("id:composer-input", "预览提问");
  await app.keyboard.press("enter");
  const toast = "id:app-notification >> text:等待回答 · 重构 PiDeck";
  await app.waitFor(toast);
  await app.press("label:返回对话 重构 PiDeck");
  await app.hover("label:复制通知");
  await app.hover("label:会话区");
  await app.wait(15500);
  expect(app.shows(toast)).toBe(true);
  await app.press("label:会话区");
  await app.press("label:问题 2：需要保留哪些操作？");
  await app.press("label:快捷键");
  await app.press("label:提交回答");
  await app.waitFor(toast, { state: "gone" });
}, 45000);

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
  // ShellPreview 切换会话会结束旧运行时，已失效的提问也要撤回。
  expect(app.shows("label:关闭通知")).toBe(false);
});
