// 用按钮分隔两个渲染帧，让测试能在最终消息到达之前展开工具。
import { mount, Text, View } from "nsh";
import { Timeline } from "../ui/Timeline";
import { LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";
import { coreApi, type ToolBlock } from "../ui/api";
import { applyLanguage } from "../ui/i18n";

applyLanguage("zh-CN");

const longText = "诊断 😀".repeat(1000) + "后半段".repeat(800) + "结尾校验";
let pendingRead = true;
function historyPage(end: number) {
  const start = Math.max(0, end - 48);
  const items = Array.from({ length: end - start }, (_, i) => {
    const n = start + i;
    return n % 2 === 0
      ? { id: String(n), kind: "user" as const, text: `历史问题 ${n}` }
      : { id: String(n), kind: "assistant" as const, blocks: [{ type: "text" as const, text: `历史答复 ${n}` }] };
  });
  return { sessionId: "perf", cwd: "", total: 10000, start, hasMore: start > 0,
    boundaryId: String(end), items };
}

const wb = createWorkbench({
  ...coreApi,
  async history(_file, _limit, _archive, before) {
    return historyPage(before ?? 10000);
  },
  async toolOutput(session, id) {
    if (session !== "long" || id !== "large") throw new Error("未知工具");
    return { text: longText };
  },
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

function longSession() {
  const page = historyPage(10000);
  wb.sessions.set([{ id: "perf", title: "万条历史", projectId: "p", source: "pi", backend: "pi",
    filePath: "perf.jsonl", archivePath: "", status: "ready", updatedAt: 1, model: "", provider: "" }]);
  wb.selectedSessionId.set("perf");
  wb.historyStart.set(page.start);
  wb.historyHasMore.set(true);
  wb.historyStatus.set("ready");
  wb.historyTurns.set(Array.from({ length: page.start / 2 }, (_, i) =>
    ({ id: String(2 * i), offset: 2 * i, preview: `历史问题 ${2 * i}` })));
  wb.timeline.set(page.items);
}

function longOutput() {
  wb.selectedSessionId.set("long");
  wb.timeline.set([{ id: "large-step", kind: "assistant", streaming: true,
    blocks: [{ ...tool, id: "large", done: true, result: "诊断 😀".repeat(1000) + "…" }] }]);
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
      <View role="button" accessible accessibilityLabel="long-output" onPress={longOutput}><Text>long-output</Text></View>
      <View role="button" accessible accessibilityLabel="history-10k" onPress={longSession}>
        <Text>{`history-10k:${wb.historyStart()}`}</Text>
      </View>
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
