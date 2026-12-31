import { mount, signal, Text, View } from "nsh";
import { coreApi, type ChatState } from "../ui/api";
import { Composer } from "../ui/Composer";
import { applyLanguage } from "../ui/i18n";
import { LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

applyLanguage("zh-CN");
const sent = signal("");
const state: ChatState = { status: "ready", streaming: false, sessionId: "images", supportsImages: true };
const wb = createWorkbench({
  ...coreApi,
  history: async () => ({ sessionId: "images", cwd: "", total: 0, start: 0, hasMore: false, items: [] }),
  chatOpen: async () => ({ reused: false, backend: "acp", engineId: 42, cursor: 0, events: [], models: [], state }),
  chatPoll: async (cursor) => ({ cursor, skipped: false, events: [], models: [], state }),
  chatSync: async () => ({ state }),
  chatRuntimes: async () => ({ runtimes: [] }),
  chatClose: async () => ({ ok: true }),
  chatSend: async (text, images, runtimeId, backend) => {
    sent.set(`${backend}:${runtimeId}:${images?.length ?? 0}:${text}`);
    return { ok: true };
  },
});
wb.drawerOpen.set(false);
wb.projects.set([{
  id: "fixture", name: "ACP 图片测试", kind: "local", path: "C:\\work\\fixture", environment: "local", exists: true,
  pinned: false, sortOrder: 0, lastOpenedAt: null, sessionCount: 1, activeSessionCount: 0,
}]);
wb.selectedProjectId.set("fixture");
wb.sessions.set([{
  id: "images", title: "ACP 图片测试", projectId: "fixture", backend: "acp", source: "acp", filePath: "", archivePath: "images.json",
  acpResumable: true, acpToolId: "fixture", status: "ready", updatedAt: 1, model: "", provider: "",
}]);
wb.selectSession("images");

function Preview() {
  return (
    <View style={{ flex: 1, backgroundColor: LIGHT.canvas }}>
      <Text style={{ color: LIGHT.ink }}>ACP 图片附件</Text>
      <Text testID="sent" style={{ color: LIGHT.ink }}>{sent()}</Text>
      <View style={{ flex: 1 }} />
      <Composer wb={wb} p={LIGHT} scheme="light" />
      <Text testID="notice" style={{ color: LIGHT.danger }}>{wb.toast()?.text ?? ""}</Text>
    </View>
  );
}
mount(Preview);
