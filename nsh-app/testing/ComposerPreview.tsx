import { mount, Text, View } from "nsh";
import { coreApi } from "../ui/api";
import { Composer } from "../ui/Composer";
import { applyLanguage } from "../ui/i18n";
import { LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

applyLanguage("zh-CN");

const wb = createWorkbench({
  ...coreApi,
  async chatSend(_text, _images, id, backend, mode) {
    return { ok: id === 7 && backend === "pi" && mode === "steer" };
  },
  async savePaste(text) {
    if (text.startsWith("写入失败")) throw new Error("unavailable");
    return "paste-0123456789abcdef0123.txt";
  },
  async fileSearch(_id, query) {
    if (query === "bad") throw new Error("unavailable");
    const path = "src/hello world.ts";
    return { query, items: path.includes(query) ? [{ path, name: "hello world.ts", isDir: false, size: 42 }] : [] };
  },
});
wb.projects.set([{
  id: "alpha", name: "Alpha", kind: "local", path: "C:\\work\\alpha", exists: true, environment: "local",
  pinned: false, sortOrder: 0, lastOpenedAt: null, sessionCount: 1, activeSessionCount: 1,
}]);
wb.selectedProjectId.set("alpha");
wb.selectedSessionId.set("a");
wb.chat.runtimeId.set(7);
wb.chat.streaming.set(true);
wb.timeline.set([
  { id: "1", kind: "user", text: "第一条" },
  { id: "2", kind: "assistant", blocks: [{ type: "text", text: "答复" }] },
  { id: "3", kind: "user", text: "最近的问题" },
]);

function Preview() {
  return (
    <View style={{ flex: 1 }}>
      <Text testID="length">{String(wb.draft().length)}</Text>
      <Text testID="count">{String(wb.queued().length)}</Text>
      <View style={{ flex: 1 }} />
      <Composer wb={wb} p={LIGHT} scheme="light" />
      <Text testID="notice">{wb.toast()?.text ?? ""}</Text>
    </View>
  );
}
mount(Preview);
