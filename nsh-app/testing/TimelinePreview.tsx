// 用按钮分隔两个渲染帧，让测试能在最终消息到达之前展开工具。
import { mount, Text, View } from "nsh";
import { Timeline } from "../ui/Timeline";
import { LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";
import { applyLanguage } from "../ui/i18n";

applyLanguage("zh-CN");
import type { ToolBlock } from "../ui/api";

const wb = createWorkbench();
const tool: ToolBlock = {
  type: "tool", id: "t", name: "bash", args: { command: "nsh check" },
  summary: "nsh check", done: false, result: "检查中",
};
wb.timeline.set([{ id: "temp", kind: "assistant", streaming: true, blocks: [tool] }]);

function finish() {
  const result = Array.from({ length: 15 }, (_, i) => `诊断 ${i + 1}`).join("\n");
  wb.timeline.set([{
    id: "final", renderKey: "temp", kind: "assistant", streaming: false,
    blocks: [{ ...tool, done: true, isError: true, durationMs: 123, result }],
  }]);
}

function Preview() {
  return (
    <View style={{ flex: 1 }}>
      <View role="button" accessible accessibilityLabel="finish" onPress={finish}><Text>finish</Text></View>
      <Timeline wb={wb} p={LIGHT} />
    </View>
  );
}
mount(Preview);
