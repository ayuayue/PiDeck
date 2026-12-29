import { mount, signal, Text, View } from "nsh";
import { Timeline } from "../ui/Timeline";
import { DARK, LIGHT } from "../ui/theme";
import { createWorkbench, type UiMessage } from "../ui/workbench";

const wb = createWorkbench();
const dark = signal(false);

const LONG_ERROR = [
  "HTTP 503 Service Unavailable: upstream gateway overloaded while streaming response",
  '{"error":{"code":"overloaded_error","message":"The server is temporarily overloaded. Please retry shortly.","request_id":"req_01J9X7K2M8N4P6Q"}}',
  "retry-after: 5s",
].join("\n");

const failedAttempt: UiMessage[] = [
  { id: "u1", kind: "user", text: "帮我检查一下依赖锁文件并重新运行类型检查", timestamp: Date.now() - 30_000 },
  {
    id: "a1",
    kind: "assistant",
    streaming: false,
    stopReason: "error",
    errorMessage: "429 Too Many Requests: rate limit exceeded",
    blocks: [
      { type: "thinking", text: "先查看锁文件差异，再触发类型检查确认状态。" },
      { type: "tool", id: "t1", name: "read", summary: "package.json", done: true, durationMs: 42 },
    ],
  },
];
wb.timeline.set(failedAttempt);
wb.chat.streaming.set(true);
wb.chat.status.set("streaming");
wb.chat.retry.set({
  attempt: 1,
  maxAttempts: 5,
  delayMs: 5000,
  errorMessage: "429 Too Many Requests: rate limit exceeded",
  startedAt: Date.now(),
  inFlight: false,
});

function setShortError() {
  wb.chat.retry.set({
    attempt: 1,
    maxAttempts: 5,
    delayMs: 5000,
    errorMessage: "429 Too Many Requests: rate limit exceeded",
    startedAt: Date.now(),
    inFlight: false,
  });
}

function setLongError() {
  wb.chat.retry.set({
    attempt: 2,
    maxAttempts: 5,
    delayMs: 8000,
    errorMessage: LONG_ERROR,
    startedAt: Date.now(),
    inFlight: false,
  });
}

function setInFlight() {
  wb.chat.retry.set({
    attempt: 2,
    maxAttempts: 5,
    delayMs: 8000,
    errorMessage: LONG_ERROR,
    startedAt: Date.now() - 8000,
    inFlight: true,
  });
}

function setEmptyReason() {
  wb.chat.retry.set({
    attempt: 3,
    maxAttempts: 5,
    delayMs: 4000,
    errorMessage: "",
    startedAt: Date.now(),
    inFlight: false,
  });
}

function resumeTools() {
  wb.chat.retry.set(null);
  wb.timeline.set([
    ...failedAttempt,
    {
      id: "a2",
      kind: "assistant",
      streaming: true,
      blocks: [{ type: "tool", id: "t2", name: "read", summary: "package-lock.json", done: false }],
    },
  ]);
}

function Preview() {
  const p = () => (dark() ? DARK : LIGHT);
  return (
    <View style={{ flex: 1, backgroundColor: p().canvas }}>
      <View
        style={{
          flexDirection: "row",
          gap: 8,
          paddingHorizontal: 16,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: p().hairline,
          backgroundColor: p().paper,
        }}
      >
        <View role="button" accessible accessibilityLabel="切换短错误" onPress={setShortError}>
          <Text style={{ fontSize: 12, color: p().charcoal }}>短错误</Text>
        </View>
        <View role="button" accessible accessibilityLabel="切换长错误" onPress={setLongError}>
          <Text style={{ fontSize: 12, color: p().charcoal }}>长错误</Text>
        </View>
        <View role="button" accessible accessibilityLabel="切换重试中" onPress={setInFlight}>
          <Text style={{ fontSize: 12, color: p().charcoal }}>重试中</Text>
        </View>
        <View role="button" accessible accessibilityLabel="切换无原因" onPress={setEmptyReason}>
          <Text style={{ fontSize: 12, color: p().charcoal }}>无原因</Text>
        </View>
        <View role="button" accessible accessibilityLabel="恢复工具调用" onPress={resumeTools}>
          <Text style={{ fontSize: 12, color: p().charcoal }}>恢复工具调用</Text>
        </View>
        <View role="button" accessible accessibilityLabel="切换暗色主题" onPress={() => dark.set(!dark())}>
          <Text style={{ fontSize: 12, color: p().charcoal }}>暗色主题</Text>
        </View>
      </View>
      <If when={dark()} else={<Timeline wb={wb} p={LIGHT} />}>
        {() => <Timeline wb={wb} p={DARK} />}
      </If>
    </View>
  );
}

mount(Preview);
