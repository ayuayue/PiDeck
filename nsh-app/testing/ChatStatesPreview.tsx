import { mount, signal, Text, View } from "nsh";
import { ChatView } from "../ui/ChatView";
import { applyLanguage } from "../ui/i18n";
import { DARK, LIGHT, SPACE, TYPE } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

applyLanguage("zh-CN");
const wb = createWorkbench();
wb.view = () => "new";
wb.projects.set([{
  id: "alpha", name: "Alpha", kind: "local", path: "C:\\work\\workspace\\desktop-application-with-a-long-directory-name",
  exists: true, environment: "local", pinned: false, sortOrder: 0, lastOpenedAt: null, sessionCount: 0, activeSessionCount: 0,
}]);
wb.selectedProjectId.set("alpha");
wb.chat.preparing.set(true);
const dark = signal(false);

function fail() {
  wb.chat.preparing.set(false);
  wb.chat.error.set("连接失败：无法连接到本地服务，请检查服务是否正在运行。\nECONNREFUSED 127.0.0.1:8080");
}

function request() {
  wb.chat.preparing.set(false);
  wb.chat.error.set("");
  wb.timeline.set([{ id: "1", kind: "user", text: "核对工作区修改" }]);
  wb.chat.permission.set({
    id: "request", title: "修改工作区下的应用程序配置和本地工具运行参数", toolName: "edit",
    options: [
      { optionId: "once", kind: "allow_once" },
      { optionId: "custom", name: "仅允许本次在当前项目目录内修改应用程序配置文件及本地工具运行参数，不允许修改用户级配置、其他工作区或当前目录之外的任何文件" },
      { optionId: "no", kind: "reject_once" },
    ],
  });
}

function Preview() {
  const p = () => dark() ? DARK : LIGHT;
  const button = (label: string, onPress: () => void) => (
    <View role="button" accessible accessibilityLabel={label} onPress={onPress} style={{ padding: SPACE.sm }}>
      <Text style={{ color: p().ink, fontSize: TYPE.control }}>{label}</Text>
    </View>
  );
  return (
    <View style={{ flex: 1, backgroundColor: p().paper }}>
      <View style={{ flexDirection: "row" }}>
        {button("连接失败", fail)}
        {button("权限请求", request)}
        {button("切换暗色", () => dark.set(!dark()))}
      </View>
      <If when={dark()} else={<ChatView wb={wb} p={LIGHT} scheme="light" />}>
        {() => <ChatView wb={wb} p={DARK} scheme="dark" />}
      </If>
    </View>
  );
}

mount(Preview);
