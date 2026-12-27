import { mount, signal, Text, View } from "nsh";
import { coreApi } from "../ui/api";
import { Composer } from "../ui/Composer";
import { Timeline } from "../ui/Timeline";
import { DARK, LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

let resolveOpen: ((value: Awaited<ReturnType<typeof coreApi.chatOpen>>) => void) | null = null;
const sentMessages = signal<string[]>([]);
const darkMode = signal(false);

const wb = createWorkbench({
  ...coreApi,
  chatRuntimes: async () => ({ runtimes: [], activeRuntimeId: null, maxRuntimes: 4 }),
  history: async (file) => ({ sessionId: file, items: [], cwd: "C:\\work\\alpha", total: 0, start: 0, hasMore: false }),
  chatOpen: () =>
    new Promise((resolve) => {
      resolveOpen = resolve;
    }),
  chatPoll: async () => ({
    events: [],
    cursor: 0,
    skipped: false,
    state: { status: "ready", streaming: false, sessionFile: "a.jsonl" },
    models: [],
  }),
  chatSend: async (text) => {
    sentMessages.set([...sentMessages(), text]);
    return { ok: true };
  },
  chatClose: async () => ({ ok: true }),
});

wb.drawerOpen.set(false);
wb.projects.set([{
  id: "alpha",
  name: "Alpha",
  kind: "local",
  path: "C:\\work\\alpha",
  exists: true,
  environment: "local",
  pinned: false,
  sortOrder: 0,
  lastOpenedAt: null,
  sessionCount: 1,
  activeSessionCount: 0,
}]);
wb.selectedProjectId.set("alpha");
wb.sessions.set([{
  id: "a",
  title: "启动前发送测试",
  projectId: "alpha",
  source: "pi",
  backend: "pi",
  filePath: "a.jsonl",
  archivePath: "",
  status: "ready",
  updatedAt: 1,
  model: "claude-sonnet-4",
  provider: "anthropic",
}]);
wb.selectedSessionId.set("a");
wb.historyStatus.set("ready");

function Preview() {
  const scheme = () => (darkMode() ? "dark" : "light");
  const p = () => (darkMode() ? DARK : LIGHT);
  return (
    <View style={{ flex: 1, backgroundColor: p().canvas }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: p().hairline,
        }}
      >
        <Text testID="sent-count" style={{ fontSize: 12, color: p().graphite }}>
          sent:{sentMessages().length}
        </Text>
        <Text testID="preparing-flag" style={{ fontSize: 12, color: p().graphite }}>
          prep:{wb.chat.preparing() ? "1" : "0"}
        </Text>
        <View
          role="button"
          accessible
          accessibilityLabel="完成启动"
          onPress={() => {
            resolveOpen?.({
              reused: false,
              engineId: 9,
              runtimeId: 9,
              cursor: 0,
              models: [],
              events: [],
              state: { status: "ready", streaming: false, sessionFile: "a.jsonl" },
            });
            resolveOpen = null;
          }}
          style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: p().ash }}
        >
          <Text style={{ fontSize: 12, color: p().ink }}>完成启动</Text>
        </View>
        <View
          role="button"
          accessible
          accessibilityLabel="切换暗色"
          onPress={() => darkMode.set(!darkMode())}
          style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: p().ash }}
        >
          <Text style={{ fontSize: 12, color: p().ink }}>切换暗色</Text>
        </View>
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>
        <Timeline wb={wb} p={p()} />
      </View>
      <Composer wb={wb} p={p()} scheme={scheme()} />
    </View>
  );
}

mount(Preview);
