import { mount, setColorScheme, signal, Text, View } from "nsh";
import { coreApi } from "../ui/api";
import { Composer } from "../ui/Composer";
import { Timeline } from "../ui/Timeline";
import { applyLanguage } from "../ui/i18n";
import { DARK, LIGHT, TYPE } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

let resolveOpen: ((value: Awaited<ReturnType<typeof coreApi.chatOpen>>) => void) | null = null;
let finishCompact: ((ok: boolean) => void) | null = null;
let compacting = false;
const sentMessages = signal<string[]>([]);
const darkMode = signal(false);
const readOnly = signal(false);

applyLanguage("zh-CN");

const wb = createWorkbench({
  ...coreApi,
  chatRuntimes: async () => ({ runtimes: [], activeRuntimeId: null, maxRuntimes: 4 }),
  history: async (file) => ({ sessionId: file, items: [], cwd: "C:\\work\\alpha", total: 0, start: 0, hasMore: false }),
  chatOpen: () =>
    new Promise((resolve) => {
      resolveOpen = resolve;
    }),
  chatPoll: async (cursor) => ({
    events: compacting && !cursor ? [{ kind: "notice", compacting: true, text: "正在压缩上下文…" }] : [],
    cursor: compacting ? 1 : cursor,
    skipped: false,
    state: { status: "ready", streaming: false, compacting, sessionFile: "a.jsonl" },
    models: [],
  }),
  chatCompact: () => new Promise((resolve) => {
    compacting = true;
    finishCompact = (ok) => {
      compacting = false;
      finishCompact = null;
      resolve({ ok });
    };
  }),
  chatAbort: async () => {
    finishCompact?.(false);
    return { ok: true };
  },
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
  const p = () => (darkMode() ? DARK : LIGHT);
  return (
    <View style={{ flex: 1, backgroundColor: p().canvas }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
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
          accessibilityLabel="加载回复"
          onPress={() => wb.timeline.set([
            { id: "question", kind: "user", text: "帮我调整一下列表间距。" },
            { id: "answer", kind: "assistant", blocks: [{ type: "text", text: "已修改列表间距，测试通过。要我提交这些改动吗？" }] },
          ])}
        >
          <Text style={{ fontSize: 12, color: p().ink }}>加载回复</Text>
        </View>
        <View role="button" accessible accessibilityLabel="加载待办" onPress={() => wb.todos.set([
          { id: "check", text: "核查上下文压缩", status: "running" },
        ])}>
          <Text style={{ fontSize: 12, color: p().ink }}>加载待办</Text>
        </View>
        <View role="button" accessible accessibilityLabel="运行工具" onPress={() => {
          wb.chat.streaming.set(true);
          wb.timeline.set([
            { id: "question", kind: "user", text: "检查会话进度", timestamp: Date.now() - 83000 },
            { id: "answer", kind: "assistant", streaming: true, blocks: [
              { type: "text", text: "检查会话进度和长回复的布局。\n\n".repeat(24) },
              { type: "tool", id: "agent", name: "Agent", args: { description: "核对布局" }, done: true, result: "agentId: preview" },
              { type: "tool", id: "code", name: "codemode", summary: "检查时间线、输入框与会话进度之间的间距", done: false },
            ] },
          ]);
        }}>
          <Text style={{ fontSize: TYPE.caption, color: p().ink }}>运行工具</Text>
        </View>
        <View role="button" accessible accessibilityLabel="完成压缩" onPress={() => finishCompact?.(true)}>
          <Text style={{ fontSize: 12, color: p().ink }}>完成压缩</Text>
        </View>
        <View role="button" accessible accessibilityLabel="只读" onPress={() => readOnly.set(!readOnly())}>
          <Text style={{ fontSize: 12, color: p().ink }}>只读</Text>
        </View>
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
          onPress={() => {
            setColorScheme(darkMode() ? "light" : "dark");
            darkMode.set(!darkMode());
          }}
          style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: p().ash }}
        >
          <Text style={{ fontSize: 12, color: p().ink }}>切换暗色</Text>
        </View>
      </View>
      <If when={darkMode()} else={<Chat dark={false} />}>
        {() => <Chat dark />}
      </If>
    </View>
  );
}

function Chat(props: { dark: boolean }) {
  const p = props.dark ? DARK : LIGHT;
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Timeline wb={wb} p={p} readOnly={readOnly()} />
      <Composer wb={wb} p={p} scheme={props.dark ? "dark" : "light"} />
    </View>
  );
}

mount(Preview);
