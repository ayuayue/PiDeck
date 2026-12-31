import { mount, signal, Text, View } from "nsh";
import { Composer } from "../ui/Composer";
import { BRIGHT_WHITE, CONTROL, DARK, FONT_SANS, GAP, RADIUS, SPACE, TYPE } from "../ui/theme";
import { makeAcpWorkbench } from "./acpDefaults";

let finish!: () => void;
const gate = new Promise<void>((resolve) => { finish = resolve; });
const { wb, calls } = makeAcpWorkbench(true, gate);
const cached = wb.settings()!;
const cold = { ...cached, acp: { ...cached.acp, tools: cached.acp.tools.map((tool) => tool.id === "buddy"
  ? { ...tool, sessionPreview: { models: [], configOptions: [tool.sessionPreview!.configOptions[0]] } } : tool) } };
const choose = (id: string, useCache = false) => {
  wb.settings.set(useCache ? cached : cold);
  wb.chooseBackend("");
  wb.chooseBackend(id);
};
choose("buddy");
const dark = signal(false);

function Preview() {
  const p = () => dark() ? DARK : BRIGHT_WHITE;
  const buttons = [
    { label: "CodeBuddy", run: () => choose("buddy") },
    { label: "使用缓存", run: () => choose("buddy", true) },
    { label: "Codex", run: () => choose("codex") },
    { label: "自定义 ACP", run: () => choose("custom") },
    { label: "切换主题", run: () => dark.set(!dark()) },
    { label: "启动完成", run: finish },
  ];
  return (
    <View style={{ flex: 1, backgroundColor: p().canvas, padding: SPACE.xl, gap: GAP.group }}>
      <View style={{ flexDirection: "row", gap: GAP.related, flexWrap: "wrap" }}>
        {buttons.map((button) => <View role="button" accessible accessibilityLabel={button.label} onPress={button.run}
          style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, borderRadius: RADIUS.control,
            justifyContent: "center", backgroundColor: p().ash }}>
          <Text style={{ fontSize: TYPE.caption, fontFamily: FONT_SANS, color: p().ink }}>{button.label}</Text>
        </View>)}
      </View>
      <Text style={{ fontSize: TYPE.title, fontFamily: FONT_SANS, color: p().ink }}>新建 ACP 会话</Text>
      <Text testID="launch-count" style={{ fontSize: TYPE.caption, color: p().graphite }}>
        {() => { wb.chat.status(); wb.chat.preparing(); return String(calls.filter((call) => call === "open").length); }}
      </Text>
      <View style={{ flex: 1 }} />
      <If when={!dark()} else={<Composer wb={wb} p={DARK} scheme="dark" />}>
        <Composer wb={wb} p={BRIGHT_WHITE} scheme="light" />
      </If>
    </View>
  );
}
mount(Preview);
