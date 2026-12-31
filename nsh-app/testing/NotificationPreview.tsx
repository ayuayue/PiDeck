import { mount, platform, signal, Text, View, type NotificationPress } from "nsh";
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
  installDesktopNotifications(wb, platform.os === "linux" ? {
    on(_, listener) { press = listener; return () => { press = undefined; }; },
    permission: async () => "default",
    requestPermission: async () => "granted",
    show: async ({ id, title, body }) => {
      if ((title !== "任务失败" && title !== "等待回答") || body !== "重构 PiDeck") return false;
      setTimeout(() => press?.({ id, action: null }), 30);
      return true;
    },
    close: async () => {},
  } : undefined);
  const notify = (kind: "ask" | "failed") => wb.notifications.sync([{
    runtimeId: 1, projectId: "alpha", sessionId: "s1", backend: "pi", streaming: false, status: "ready",
    attention: { kind, id: 12, text: kind === "ask" ? "请选择操作" : "模型请求失败\nHTTP 503 · Service unavailable\n请稍后再试\n完整错误编号 123456" },
  }], () => ({ sessionId: "s1", name: "重构 PiDeck" }));
  return (
    <View style={{ flex: 1, backgroundColor: p.ash }}>
      <View onPress={() => notify("failed")}><Text>前台失败</Text></View>
      <View onPress={() => { main.minimize(); setTimeout(() => notify("failed"), 300); }}><Text>后台失败</Text></View>
      <View onPress={() => { main.minimize(); setTimeout(() => notify("ask"), 300); }}><Text>后台提问</Text></View>
      <Text>{opened()}</Text>
      <NotificationCards wb={wb} p={p} />
    </View>
  );
}
mount(() => <Window id="main"><Preview /></Window>);
