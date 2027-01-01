import { mount, signal, Text, View, type NotificationPress } from "nsh";
import { currentWindow, Window } from "nsh/desktop";
import { installDesktopNotifications } from "../ui/desktopNotifications";
import { applyLanguage } from "../ui/i18n";
import { NotificationCards } from "../ui/NotificationCards";
import { createWorkbench } from "../ui/workbench";

applyLanguage("zh-CN");

function Preview() {
  const wb = createWorkbench();
  wb.status.set("ready");
  const main = currentWindow();
  const p = wb.plugins.active().palette;
  const opened = signal("");
  wb.openNotification = async target => { opened.set([target.projectId, target.sessionId].join("/")); };
  let press: ((data: NotificationPress) => void) | undefined;
  const permissionAsked = signal(false);
  const sent = signal("未发送系统通知");
  let mode: "granted" | "denied" | "failed" = "granted";
  installDesktopNotifications(wb, {
    on(_, listener) { press = listener; return () => { press = undefined; }; },
    permission: async () => "default",
    requestPermission: async () => {
      permissionAsked.set(true);
      return mode === "denied" ? "denied" : "granted";
    },
    show: async ({ id, title, body }) => {
      sent.set(`系统：${title} · ${body}`);
      if (mode !== "granted") return false;
      setTimeout(() => press?.({ id, action: null }), 30);
      return true;
    },
    close: async () => {},
  });
  type Kind = "ask" | "failed" | "completed";
  const notify = (kind: Kind) => wb.notifications.sync([{
    runtimeId: 1, projectId: "alpha", sessionId: "s1", backend: "pi", streaming: false, status: "ready",
    attention: { kind, id: 12, text: kind === "ask" ? "请选择操作" : kind === "completed" ? null : "模型请求失败\nHTTP 503 · Service unavailable\n请稍后再试\n完整错误编号 123456" },
  }], () => ({ sessionId: "s1", name: "重构 PiDeck" }));
  function background(kind: Kind, result: typeof mode = "granted") {
    mode = result;
    main.minimize();
    setTimeout(() => notify(kind), 300);
  }
  return (
    <View style={{ flex: 1, backgroundColor: p.ash }}>
      <View onPress={() => notify("failed")}><Text>前台失败</Text></View>
      <View onPress={() => background("failed")}><Text>后台失败</Text></View>
      <View onPress={() => background("completed")}><Text>后台完成</Text></View>
      <View onPress={() => background("ask")}><Text>后台提问</Text></View>
      <View onPress={() => background("failed", "denied")}><Text>通知被拒</Text></View>
      <View onPress={() => background("ask", "failed")}><Text>提问发送失败</Text></View>
      <Text>{permissionAsked() ? "已请求通知权限" : "未请求通知权限"}</Text>
      <Text>{sent()}</Text>
      <Text>{opened()}</Text>
      <NotificationCards wb={wb} p={p} />
    </View>
  );
}
mount(() => <Window id="main"><Preview /></Window>);
