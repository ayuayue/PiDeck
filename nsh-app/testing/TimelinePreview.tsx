// 用按钮分隔两个渲染帧，让测试能在最终消息到达之前展开工具。
import { mount, Text, View } from "nsh";
import { Timeline } from "../ui/Timeline";
import { LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";
import { coreApi, type ToolBlock } from "../ui/api";
import { applyLanguage } from "../ui/i18n";

applyLanguage("zh-CN");

let pendingRead = true;
const wb = createWorkbench({
  ...coreApi,
  async toolImages(sessionId, toolCallId) {
    if (sessionId !== "pictures" || !["pic", "delayed"].includes(toolCallId)) throw new Error("图片不可用");
    if (toolCallId === "delayed" && pendingRead) {
      pendingRead = false;
      throw new Error("当前分支未找到该消息");
    }
    return [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAACVBMVEUZGBftZjD//PR+5Ut9AAAAT0lEQVR4nOXQORIAIAgDwMj/H21jgSSSGUtNy3oE4KFEigXShBMVkCCgf7JRW6kBuAEjRb4hgL2hAarFOorjHhjAgNq8AlpNATTPgIc/ZAKQ4gGRh/75sQAAAABJRU5ErkJggg==" }];
  },
});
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

function picture(done: boolean, id = "pic") {
  const path = id === "delayed" ? ".nsh/aux-night-term-review.png" : "C:/Temp/preview.png";
  wb.selectedSessionId.set("pictures");
  wb.timeline.set([{
    id: "image-step", kind: "assistant", streaming: true,
    blocks: [{ type: "tool", id, name: "read", args: { limit: null, offset: null, path }, summary: path,
      done, result: done ? `Read image file ${path} [image/png]\n[图片]` : "" }],
  }]);
}

function Preview() {
  return (
    <View style={{ flex: 1 }}>
      <View role="button" accessible accessibilityLabel="finish" onPress={finish}><Text>finish</Text></View>
      <View style={{ flexDirection: "row" }}>
        <View role="button" accessible accessibilityLabel="read-start" onPress={() => picture(false)}><Text>read-start</Text></View>
        <View role="button" accessible accessibilityLabel="read-done" onPress={() => picture(true)}><Text>read-done</Text></View>
        <View role="button" accessible accessibilityLabel="read-delayed" onPress={() => picture(true, "delayed")}><Text>read-delayed</Text></View>
        <View role="button" accessible accessibilityLabel="read-missing" onPress={() => picture(true, "missing")}><Text>read-missing</Text></View>
      </View>
      <Timeline wb={wb} p={LIGHT} />
    </View>
  );
}
mount(Preview);
